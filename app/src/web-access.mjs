// Fork addition: desktop Web/LAN access proxy. The desktop host serves its
// window on a loopback random port; the Settings switches (web-access.json
// in the Bot home, written by ds-bot's host routes) additionally expose the
// Web UI on a fixed port — loopback for Web access, the machine's LAN
// address for LAN access. DSH binds one concrete address and checks the
// Host header, so this is an HTTP/WebSocket proxy that rewrites Host to
// the loopback origin instead of rebinding DSH. Read once at boot: switch
// changes apply after restarting the desktop app. Authentication is the
// fork no-auth gate below, shared with the desktop window itself.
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

// Fork no-auth gate (desktop): the Settings switch (bot/no-auth.json in
// the Bot home, written by ds-bot's host routes) defaults on — anyone who
// can reach the port is the owner, no token needed, same as the Docker
// image. Turning it off restores DSH's token login; DS_BOT_NO_AUTH=0
// forces it off. Read per request, so the switch is hot-effective.
export function readNoAuth(env = process.env) {
  if (env.DS_BOT_NO_AUTH === '0') return false
  const dshHome = resolve(env.DSH_HOME?.trim() ? env.DSH_HOME : join(homedir(), '.dsh'))
  try {
    return JSON.parse(readFileSync(join(dshHome, 'bot', 'no-auth.json'), 'utf8')).enabled !== false
  } catch {
    return true
  }
}

// Admit the owner Peer without a token while the switch is on, on every
// surface the desktop host serves — the window's loopback origin and the
// Web/LAN proxy, which forwards to the same server. DSH 0.4 replaced
// BrowserAuth.isAuthenticated with a credential-provider registry
// (connection:authentication): register a provider that returns the
// connection's owner Peer while the switch is on and declines (undefined)
// while it is off, so token login applies untouched. This is the runtime
// twin of the Docker image's provider patch. Returns false (token login
// untouched) when neither shape is the expected one.
export function installNoAuthGate(connection, env = process.env, authentication = undefined) {
  if (authentication !== null && typeof authentication === 'object'
    && typeof authentication.register === 'function'
    && connection !== null && typeof connection === 'object'
    && connection.browserPeer !== null && typeof connection.browserPeer === 'object') {
    if (authentication.__dsBotNoAuthGate === true) return true
    try {
      authentication.register({
        authenticate: () => (readNoAuth(env) ? connection.browserPeer : undefined),
      })
    } catch {
      return false
    }
    authentication.__dsBotNoAuthGate = true
    return true
  }
  const auth = connection?.browserAuth
  if (auth === null || typeof auth !== 'object' || typeof auth.isAuthenticated !== 'function') return false
  if (auth.__dsBotNoAuthGate === true) return true
  const original = auth.isAuthenticated.bind(auth)
  auth.isAuthenticated = (request, secure = false) => readNoAuth(env) || original(request, secure)
  auth.__dsBotNoAuthGate = true
  return true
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
