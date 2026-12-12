// Self-upgrade helper: runs in a throwaway container from the same image, with
// the Docker socket mounted. It pulls the fixed target image, recreates the
// DS Bot container from its own inspected config, health-probes the new
// container, and rolls back to the untouched old container on any failure
// after the old one was stopped. The old container is renamed, never deleted,
// until the new one proves healthy; data volumes are never touched.
//
// Usage: node self-upgrade-helper.mjs <container-id-or-name> [result-file]
// The target image comes from DS_BOT_UPGRADE_TARGET_IMAGE (set by the host to
// a fixed constant; the upgrade endpoint never accepts an image from a request).
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'

const SOCKET = '/var/run/docker.sock'
const HEALTH_TIMEOUT_MS = 120_000
const ROLLBACK_HEALTH_TIMEOUT_MS = 60_000
const PROBE_INTERVAL_MS = 3_000

const log = (...args) => console.log(`[self-upgrade ${new Date().toISOString()}]`, ...args)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function docker(method, path, body = undefined, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body)
    const req = httpRequest({
      socketPath: SOCKET,
      method,
      path,
      headers: payload === null ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let value = null
        try { value = text === '' ? null : JSON.parse(text) } catch { value = text }
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(value)
        else reject(new Error(`Docker API ${method} ${path} failed (${res.statusCode}): ${String(value?.message ?? text).slice(0, 300)}`))
      })
    })
    req.on('timeout', () => req.destroy(new Error(`Docker API ${method} ${path} timed out`)))
    req.on('error', reject)
    if (payload !== null) req.write(payload)
    req.end()
  })
}

// Image pull streams progress lines; an error can arrive inside a 200 stream.
function pullImage(image) {
  const [fromImage, tag] = splitImageTag(image)
  const path = `/images/create?fromImage=${encodeURIComponent(fromImage)}&tag=${encodeURIComponent(tag)}`
  return new Promise((resolve, reject) => {
    const req = httpRequest({ socketPath: SOCKET, method: 'POST', path, timeout: 15 * 60_000 }, (res) => {
      let buffer = ''
      let streamError = null
      res.on('data', (chunk) => {
        buffer += chunk.toString('utf8')
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          if (line.trim() === '') continue
          try {
            const event = JSON.parse(line)
            if (event.error) streamError = event.error
          } catch { /* progress noise */ }
        }
      })
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) reject(new Error(`pull ${image} failed (${res.statusCode})`))
        else if (streamError) reject(new Error(`pull ${image} failed: ${streamError}`))
        else resolve()
      })
    })
    req.on('timeout', () => req.destroy(new Error(`pull ${image} timed out`)))
    req.on('error', reject)
    req.end()
  })
}

export function splitImageTag(image) {
  const slash = image.lastIndexOf('/')
  const colon = image.lastIndexOf(':')
  if (colon > slash) return [image.slice(0, colon), image.slice(colon + 1)]
  return [image, 'latest']
}

/**
 * Build the create-container body that clones `inspect` onto `image`: same env,
 * mounts, ports, labels, restart policy and networks. Pure, for unit tests.
 */
export function cloneContainerConfig(inspect, image) {
  const config = structuredClone(inspect.Config ?? {})
  config.Image = image
  // The default hostname is the old container's short id; a clone must not
  // claim it (the host finds itself by hostname for the next upgrade).
  if (config.Hostname === inspect.Id?.slice(0, 12)) delete config.Hostname
  delete config.OnBuild
  const hostConfig = structuredClone(inspect.HostConfig ?? {})
  delete hostConfig.ContainerIDFile
  delete hostConfig.Links
  const networks = inspect.NetworkSettings?.Networks ?? {}
  const endpoints = {}
  for (const [name, net] of Object.entries(networks)) {
    if (name === 'bridge' || name === 'host' || name === 'none') continue
    endpoints[name] = {
      ...(net.IPAMConfig ? { IPAMConfig: net.IPAMConfig } : {}),
      Aliases: (net.Aliases ?? []).filter(alias => alias !== inspect.Id?.slice(0, 12)),
      ...(net.DriverOpts ? { DriverOpts: net.DriverOpts } : {}),
    }
  }
  const body = { ...config, HostConfig: hostConfig }
  const names = Object.keys(endpoints)
  if (names.length > 0) body.NetworkingConfig = { EndpointsConfig: { [names[0]]: endpoints[names[0]] } }
  return { body, extraNetworks: names.slice(1).map(name => ({ name, config: endpoints[name] })) }
}

function probePort(inspect) {
  const env = inspect.Config?.Env ?? []
  const entry = env.find(item => item.startsWith('DSH_LISTEN_PORT='))
  const port = Number(entry?.slice('DSH_LISTEN_PORT='.length))
  return Number.isInteger(port) && port > 0 ? port : 3080
}

function httpProbe(host, port) {
  return new Promise((resolve) => {
    const req = httpRequest({ host, port, path: '/', method: 'GET', timeout: 3_000 }, (res) => {
      res.resume()
      resolve(true) // any HTTP answer means the web server is up
    })
    req.on('timeout', () => { req.destroy(); resolve(false) })
    req.on('error', () => resolve(false))
    req.end()
  })
}

/** Wait until the container answers HTTP on one of its network addresses. */
export async function waitHealthy(id, timeoutMs, { inspect = id2 => docker('GET', `/containers/${id2}/json`), probe = httpProbe } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastState = 'unknown'
  while (Date.now() < deadline) {
    let info
    try {
      info = await inspect(id)
    } catch (error) {
      lastState = `inspect failed: ${error.message}`
      await sleep(PROBE_INTERVAL_MS)
      continue
    }
    lastState = info.State?.Status ?? 'unknown'
    if (info.State?.Running !== true) {
      // A container that already exited will not come back on its own; fail
      // fast instead of burning the whole health window.
      if (lastState === 'exited' || lastState === 'dead') {
        throw new Error(`container ${lastState} (exit code ${info.State?.ExitCode ?? '?'})`)
      }
      await sleep(PROBE_INTERVAL_MS)
      continue
    }
    const port = probePort(info)
    const addresses = Object.values(info.NetworkSettings?.Networks ?? {})
      .map(net => net.IPAddress)
      .filter(Boolean)
    if (addresses.length === 0) addresses.push('127.0.0.1')
    for (const address of addresses) {
      if (await probe(address, port)) return true
    }
    await sleep(PROBE_INTERVAL_MS)
  }
  throw new Error(`container did not answer HTTP within ${Math.round(timeoutMs / 1000)}s (last state: ${lastState})`)
}

function writeResult(path, result) {
  if (!path) return
  try {
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.tmp-${process.pid}`
    writeFileSync(tmp, `${JSON.stringify(result, null, 2)}\n`)
    renameSync(tmp, path)
  } catch (error) {
    log('could not write result file:', error.message)
  }
}

async function main() {
  const [targetId, resultPath = ''] = process.argv.slice(2)
  const image = process.env.DS_BOT_UPGRADE_TARGET_IMAGE
  if (!targetId || !image) throw new Error('usage: self-upgrade-helper.mjs <container> [result-file], DS_BOT_UPGRADE_TARGET_IMAGE set')
  const startedAt = new Date().toISOString()
  const finish = (outcome, extra = {}) => {
    const result = { outcome, image, startedAt, finishedAt: new Date().toISOString(), ...extra }
    log('result:', JSON.stringify(result))
    writeResult(resultPath, result)
    return result
  }

  const old = await docker('GET', `/containers/${encodeURIComponent(targetId)}/json`)
  const name = String(old.Name ?? '').replace(/^\//, '')
  if (name === '') throw new Error('could not determine the container name')
  const fromImage = old.Config?.Image ?? null
  log(`upgrading container ${name} (${old.Id.slice(0, 12)}) from ${fromImage} to ${image}`)

  // Pull first: a pull failure changes nothing.
  try {
    await pullImage(image)
  } catch (error) {
    finish('failed', { stage: 'pull', fromImage, reason: error.message })
    process.exitCode = 1
    return
  }
  const pulled = await docker('GET', `/images/${encodeURIComponent(image)}/json`).catch(() => null)
  if (pulled !== null && pulled.Id === old.Image) {
    finish('already-current', { fromImage, reason: 'the running container already uses the newest image' })
    return
  }

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')
  const rollbackName = `${name}-rollback-${stamp}`
  const { body, extraNetworks } = cloneContainerConfig(old, image)
  let newId = null
  let oldStopped = false
  try {
    log(`stopping ${name}`)
    await docker('POST', `/containers/${old.Id}/stop?t=20`, undefined, 60_000).catch((error) => {
      if (!/304|not running/i.test(error.message)) throw error
    })
    oldStopped = true
    await docker('POST', `/containers/${old.Id}/rename?name=${encodeURIComponent(rollbackName)}`)
    log(`old container kept as ${rollbackName}`)
    const created = await docker('POST', `/containers/create?name=${encodeURIComponent(name)}`, body)
    newId = created.Id
    for (const extra of extraNetworks) {
      await docker('POST', `/networks/${encodeURIComponent(extra.name)}/connect`, {
        Container: newId,
        EndpointConfig: extra.config,
      })
    }
    await docker('POST', `/containers/${newId}/start`)
    log(`new container ${newId.slice(0, 12)} started, waiting for health`)
    await waitHealthy(newId, HEALTH_TIMEOUT_MS)
  } catch (error) {
    log('upgrade failed after pull:', error.message)
    if (!oldStopped) {
      finish('failed', { stage: 'stop', fromImage, reason: error.message })
      process.exitCode = 1
      return
    }
    // Roll back: remove the new container, restore the old name, start the old
    // container and verify it answers before declaring the rollback done.
    let rollbackVerified = false
    let rollbackError = null
    try {
      if (newId !== null) {
        await docker('POST', `/containers/${newId}/stop?t=10`, undefined, 30_000).catch(() => {})
        await docker('DELETE', `/containers/${newId}?force=1`).catch(() => {})
      }
      await docker('POST', `/containers/${old.Id}/rename?name=${encodeURIComponent(name)}`)
      await docker('POST', `/containers/${old.Id}/start`)
      await waitHealthy(old.Id, ROLLBACK_HEALTH_TIMEOUT_MS)
      rollbackVerified = true
    } catch (rollbackFailure) {
      rollbackError = rollbackFailure.message
      log('ROLLBACK FAILED:', rollbackError)
    }
    finish('rolled-back', { fromImage, reason: error.message, rollbackVerified, ...(rollbackError ? { rollbackError } : {}) })
    process.exitCode = 1
    return
  }

  // Healthy: the rollback container can go (its image stays for manual recovery).
  await docker('DELETE', `/containers/${old.Id}?force=1`).catch(error => log('could not remove rollback container:', error.message))
  finish('success', { fromImage })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('[self-upgrade] fatal:', error)
    process.exitCode = 1
  })
}
