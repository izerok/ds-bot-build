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
    return { web: value.web === true, lan: value.lan === true && value.web === true }
  } catch {
    return { web: false, lan: false }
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
  const binds = [{ host: '127.0.0.1', port: WEB_ACCESS_PORT }]
  if (settings.lan === true && typeof address === 'string') binds.push({ host: address, port: WEB_ACCESS_PORT })
  return binds
}

export function startWebAccessProxy({ settings, targetPort, log = () => {} }) {
  const servers = []
  for (const bind of webAccessBinds(settings)) {
    const server = createServer((req, res) => {
      const upstream = httpRequest({
        host: '127.0.0.1', port: targetPort, method: req.method, path: req.url,
        headers: { ...req.headers, host: `127.0.0.1:${targetPort}` },
      }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers)
        answer.pipe(res)
      })
      upstream.on('error', () => { res.writeHead(502); res.end() })
      req.pipe(upstream)
    })
    server.on('upgrade', (req, socket, head) => {
      const upstream = connect(targetPort, '127.0.0.1', () => {
        const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`]
        for (const [name, value] of Object.entries(req.headers)) {
          lines.push(`${name}: ${name === 'host' ? `127.0.0.1:${targetPort}` : value}`)
        }
        upstream.write(`${lines.join('\r\n')}\r\n\r\n`)
        if (head?.length) upstream.write(head)
        socket.pipe(upstream).pipe(socket)
      })
      upstream.on('error', () => socket.destroy())
      socket.on('error', () => upstream.destroy())
    })
    server.on('error', error => log(`web access proxy ${bind.host}:${bind.port} failed: ${error.message}`))
    server.listen(bind.port, bind.host, () => log(`web access at http://${bind.host}:${bind.port}/`))
    servers.push(server)
  }
  return servers
}
