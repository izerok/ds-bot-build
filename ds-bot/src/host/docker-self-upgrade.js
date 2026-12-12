// Docker self-upgrade for the fork image: check the fork's GitHub releases for a
// newer build and, on request, spawn a helper container (same image, docker.sock
// mounted) that pulls the fixed target image and recreates this container with
// automatic rollback on failure. See docker/SELF-UPGRADE.md.
//
// The target image is a fixed constant. The upgrade endpoint never accepts an
// image name from the request: this image runs without a login gate, so anyone
// who can reach the port can trigger an upgrade, but only to this one image.
import { existsSync, readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { cleanVersion, fetchJson, newer } from './update.js'

const PKG = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))

export const TARGET_IMAGE = 'ghcr.io/izerok/ds-bot:latest'
export const RELEASES_REPO = 'izerok/ds-bot-build'
export const DOCKER_SOCKET = '/var/run/docker.sock'
export const HELPER_LABEL = 'ds-bot.self-upgrade-helper'
export const CHECK_TTL_MS = 10 * 60_000
const HELPER_SCRIPT = '/opt/ds-bot/self-upgrade-helper.mjs'
const RESULT_FILE = 'docker-self-upgrade.json'

/**
 * Version carried by a fork release tag (`v0.4.13-alpha.1-fork.2` -> `0.4.13-alpha.1`),
 * or null when the tag is not a fork build of a DS Bot version.
 */
export function versionOfForkTag(tag) {
  const match = /^v(\d+\.\d+\.\d+(?:-[\w.]+?)?)-fork\.\d+$/.exec(String(tag ?? '').trim())
  return match === null ? null : cleanVersion(match[1])
}

/** Newest fork-build version among GitHub release objects, with its release URL. */
export function newestForkRelease(releases) {
  if (!Array.isArray(releases)) return null
  let best = null
  for (const release of releases) {
    if (!release || release.draft === true) continue
    const version = versionOfForkTag(release.tag_name)
    if (version === null) continue
    const fork = Number(/-fork\.(\d+)$/.exec(release.tag_name)[1])
    if (best === null || newer(version, best.version) || (version === best.version && fork > best.fork)) {
      best = { version, fork, tag: release.tag_name, url: typeof release.html_url === 'string' ? release.html_url : null }
    }
  }
  return best
}

/** Minimal Docker Engine API client over the unix socket. */
export function dockerApi(socketPath = DOCKER_SOCKET) {
  const call = (method, path, body = undefined, timeoutMs = 30_000) => new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body)
    const req = httpRequest({
      socketPath,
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
  return {
    ping: () => call('GET', '/_ping', undefined, 5_000),
    inspect: id => call('GET', `/containers/${encodeURIComponent(id)}/json`),
    list: filters => call('GET', `/containers/json?all=1&filters=${encodeURIComponent(JSON.stringify(filters))}`),
    create: (name, config) => call('POST', `/containers/create?name=${encodeURIComponent(name)}`, config),
    start: id => call('POST', `/containers/${encodeURIComponent(id)}/start`),
    remove: id => call('DELETE', `/containers/${encodeURIComponent(id)}?force=1`),
  }
}

export function install(rt) {
  const docker = dockerApi()
  const resultPath = typeof rt.home === 'string' ? join(rt.home, RESULT_FILE) : null
  let cache = { at: 0, value: null }
  let checking = null
  let starting = false

  const lastResult = () => {
    if (resultPath === null || !existsSync(resultPath)) return null
    try {
      const value = JSON.parse(readFileSync(resultPath, 'utf8'))
      return value !== null && typeof value === 'object' ? value : null
    } catch {
      return null
    }
  }

  async function dockerAvailable() {
    if (!existsSync(DOCKER_SOCKET)) return false
    try {
      await docker.ping()
      return true
    } catch {
      return false
    }
  }

  async function runCheck() {
    const value = {
      current: PKG.version,
      latest: null,
      latestTag: null,
      releaseUrl: null,
      available: false,
      checkedAt: Date.now(),
      error: null,
      image: TARGET_IMAGE,
      dockerAvailable: await dockerAvailable(),
      lastResult: lastResult(),
    }
    try {
      const releases = await fetchJson(`https://api.github.com/repos/${RELEASES_REPO}/releases?per_page=30`, {
        'user-agent': `${PKG.name}/${PKG.version}`,
      })
      const best = newestForkRelease(releases)
      if (best === null) value.error = 'No fork release found'
      else {
        value.latest = best.version
        value.latestTag = best.tag
        value.releaseUrl = best.url
        value.available = newer(best.version, PKG.version)
      }
    } catch (error) {
      value.error = String(error?.message ?? error).slice(0, 300)
      rt.warn?.('ds-bot: docker update check failed: %s', value.error)
    }
    cache = { at: Date.now(), value }
    return value
  }

  async function check({ fresh = false } = {}) {
    if (!fresh && cache.value !== null && Date.now() - cache.at < CHECK_TTL_MS) {
      // Availability and the last result can change without a new release check.
      return { ...cache.value, dockerAvailable: await dockerAvailable(), lastResult: lastResult() }
    }
    checking ??= runCheck().finally(() => { checking = null })
    return checking
  }

  /**
   * Spawn the helper container that performs the upgrade. Returns as soon as the
   * helper is running; this container is stopped and recreated by the helper, so
   * the result is reported through the result file and the version after restart.
   */
  async function startUpgrade() {
    if (starting) throw new Error('A Docker self-upgrade is already starting')
    starting = true
    try {
      if (!(await dockerAvailable())) {
        throw new Error(`Docker self-upgrade needs ${DOCKER_SOCKET} mounted into this container`)
      }
      const running = await docker.list({ label: [`${HELPER_LABEL}=true`], status: ['running'] })
      if (Array.isArray(running) && running.length > 0) {
        throw new Error('A Docker self-upgrade is already in progress')
      }
      const selfId = process.env.DS_BOT_CONTAINER_NAME || hostname()
      const self = await docker.inspect(selfId)
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')
      const binds = [`${DOCKER_SOCKET}:${DOCKER_SOCKET}`]
      // The helper writes the outcome into the data volume so the new container
      // can show it after the restart; without a /data mount it only logs.
      const dataMount = (self.Mounts ?? []).find(mount => mount.Destination === '/data' && mount.Source)
      let helperResultPath = ''
      if (dataMount) {
        binds.push(`${dataMount.Source}:/data`)
        helperResultPath = `/data/bot/${RESULT_FILE}`
      }
      const networks = Object.keys(self.NetworkSettings?.Networks ?? {})
      const helper = await docker.create(`ds-bot-self-upgrade-${stamp}`, {
        Image: self.Config.Image,
        Entrypoint: ['node', HELPER_SCRIPT],
        Cmd: [self.Id, helperResultPath],
        Env: [`DS_BOT_UPGRADE_TARGET_IMAGE=${TARGET_IMAGE}`],
        Labels: { [HELPER_LABEL]: 'true' },
        HostConfig: {
          Binds: binds,
          AutoRemove: true,
          ...(networks.length > 0 ? { NetworkMode: networks[0] } : {}),
        },
      })
      await docker.start(helper.Id)
      rt.warn?.('ds-bot: docker self-upgrade helper %s started (target %s)', helper.Id.slice(0, 12), TARGET_IMAGE)
      return { started: true, image: TARGET_IMAGE, helper: helper.Id.slice(0, 12) }
    } finally {
      starting = false
    }
  }

  Object.assign(rt, { dockerUpdateCheck: check, dockerSelfUpgrade: startUpgrade })
}

/** Channel routes for the About page. Local only: remote callers are refused. */
export function dockerSelfUpgradeRoutes(rt) {
  const refused = () => Object.assign(
    new Error('Docker self-upgrade is only available on this computer'),
    { code: 'bot/refused' },
  )
  return {
    'docker-update-check': {
      readOnly: true,
      handler: async ({ body, remote }) => {
        if (remote) throw refused()
        return rt.dockerUpdateCheck({ fresh: body?.fresh === true })
      },
    },
    'docker-self-upgrade': {
      handler: async ({ remote }) => {
        if (remote) throw refused()
        return rt.dockerSelfUpgrade()
      },
    },
  }
}
