// Fork addition: desktop Web/LAN access proxy. The desktop host serves its
// window on a loopback random port; the Settings switches (web-access.json
// in the Bot home, written by ds-bot's host routes) additionally expose the
// Web UI on a fixed port — loopback for Web access, the machine's LAN
// address for LAN access. DSH binds one concrete address and checks the
// Host header, so this is an HTTP/WebSocket proxy that rewrites Host to
// the loopback origin instead of rebinding DSH. Token login still applies
// to browsers; nothing here weakens it. Read once at boot: switch changes
// apply after restarting the desktop app.
import { createServer, request as httpRequest } from 'node:http'
import { connect } from 'node:net'
import { readFileSync } from 'node:fs'
import { homedir, networkInterfaces } from 'node:os'
import { join, resolve } from 'node:path'

export const WEB_ACCESS_PORT = 3080

export function readWebAccess(env = process.env) {
  const dshHome = resolve(env.DSH_HOME?.trim() ? env.DSH_HOME : join(homedir(), '.dsh'))
  try {
    const value = JSON.parse(readFileSync(join(dshHome, 'bot', 'web-access.json'), 'utf8'))
    return {
      web: value.web === true,
      lan: value.lan === true && value.web === true,
      port: Number.isInteger(value.port) && value.port >= 1024 && value.port <= 65535 ? value.port : WEB_ACCESS_PORT,
    }
  } catch {
    return { web: false, lan: false, port: WEB_ACCESS_PORT }
  }
}

export function lanAddress(interfaces = networkInterfaces()) {
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && entry.internal !== true) return entry.address
    }
  }
  return undefined
}

// Bind plan for the proxy listeners; empty when both switches are off.
export function webAccessBinds(settings, address = null) {
  if (address === null) address = lanAddress()
  if (settings.web !== true) return []
  const port = Number.isInteger(settings.port) ? settings.port : WEB_ACCESS_PORT
  const binds = [{ host: '127.0.0.1', port }]
  if (settings.lan === true && typeof address === 'string') binds.push({ host: address, port })
  return binds
}

// Origin gate: DSH checks Host/Origin against its trusted-host allowlist,
// so the proxy rewrites both to the loopback origin — but only for origins
// that are this machine (loopback or the bound LAN address). A stranger
// Origin is refused outright; this never becomes allow-any-origin.
export function originAllowed(origin, binds) {
  if (origin === undefined || origin === '') return true
  let host
  try { host = new URL(origin).hostname.toLowerCase() } catch { return false }
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1') return true
  return binds.some(bind => bind.host === host)
}

export function startWebAccessProxy({ settings, targetPort, log = () => {} }) {
  const binds = webAccessBinds(settings)
  const servers = []
  for (const bind of binds) {
    const server = createServer((req, res) => {
      if (!originAllowed(req.headers.origin, binds)) {
        res.writeHead(403); res.end(); return
      }
      const headers = { ...req.headers, host: `127.0.0.1:${targetPort}` }
      if (headers.origin) headers.origin = `http://127.0.0.1:${targetPort}`
      if (headers.referer) {
        try {
          const referer = new URL(headers.referer)
          referer.protocol = 'http:'; referer.hostname = '127.0.0.1'; referer.port = String(targetPort)
          headers.referer = referer.href
        } catch { delete headers.referer }
      }
      const upstream = httpRequest({
        host: '127.0.0.1', port: targetPort, method: req.method, path: req.url, headers,
      }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers)
        answer.pipe(res)
      })
      upstream.on('error', () => { res.writeHead(502); res.end() })
      req.pipe(upstream)
    })
    server.on('upgrade', (req, socket, head) => {
      if (!originAllowed(req.headers.origin, binds)) { socket.destroy(); return }
      const upstream = connect(targetPort, '127.0.0.1', () => {
        const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`]
        for (const [name, value] of Object.entries(req.headers)) {
          const rewritten = name === 'host' ? `127.0.0.1:${targetPort}`
            : name === 'origin' ? `http://127.0.0.1:${targetPort}` : value
          lines.push(`${name}: ${rewritten}`)
        }
        upstream.write(`${lines.join('\r\n')}\r\n\r\n`)
        if (head?.length) upstream.write(head)
        socket.pipe(upstream).pipe(socket)
      })
      upstream.on('error', () => socket.destroy())
      socket.on('error', () => upstream.destroy())
    })
    server.on('error', error => log(`web access proxy ${bind.host}:${bind.port} failed: ${error.code === 'EADDRINUSE' ? `port ${bind.port} is already in use; pick another port in Settings` : error.message}`))
    server.listen(bind.port, bind.host, () => log(`web access at http://${bind.host}:${bind.port}/`))
    servers.push(server)
  }
  return servers
}
