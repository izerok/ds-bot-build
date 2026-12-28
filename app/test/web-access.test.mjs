// Fork addition: desktop Web/LAN access settings and proxy bind plan.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { lanAddress, readWebAccess, webAccessBinds } from '../src/web-access.mjs'

test('web access defaults off and LAN requires Web', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-web-access-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  assert.deepEqual(readWebAccess({ DSH_HOME: home }), { web: false, lan: false, port: 3080 })
  mkdirSync(join(home, 'bot'))
  writeFileSync(join(home, 'bot', 'web-access.json'), JSON.stringify({ web: false, lan: true }))
  assert.deepEqual(readWebAccess({ DSH_HOME: home }), { web: false, lan: false, port: 3080 })
  writeFileSync(join(home, 'bot', 'web-access.json'), JSON.stringify({ web: true, lan: true, port: 3080 }))
  assert.deepEqual(readWebAccess({ DSH_HOME: home }), { web: true, lan: true, port: 3080 })
})

test('bind plan: loopback for Web, plus LAN address only when LAN is on', () => {
  assert.deepEqual(webAccessBinds({ web: false, lan: false, port: 3080 }, '192.168.1.8'), [])
  assert.deepEqual(webAccessBinds({ web: true, lan: false, port: 3080 }, '192.168.1.8'),
    [{ host: '127.0.0.1', port: 3080 }])
  assert.deepEqual(webAccessBinds({ web: true, lan: true, port: 3080 }, '192.168.1.8'),
    [{ host: '127.0.0.1', port: 3080 }, { host: '192.168.1.8', port: 3080 }])
  assert.deepEqual(webAccessBinds({ web: true, lan: true, port: 3080 }, false),
    [{ host: '127.0.0.1', port: 3080 }])
})

test('lanAddress picks the first external IPv4', () => {
  assert.equal(lanAddress({
    lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    en0: [{ family: 'IPv6', internal: false, address: 'fe80::1' },
      { family: 'IPv4', internal: false, address: '192.168.1.8' }],
  }), '192.168.1.8')
  assert.equal(lanAddress({ lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }] }), undefined)
})

test('origin gate: loopback and bound LAN allowed, stranger refused', async () => {
  const { originAllowed } = await import('../src/web-access.mjs')
  const binds = [{ host: '127.0.0.1', port: 3080 }, { host: '192.168.1.8', port: 3080 }]
  assert.equal(originAllowed(undefined, binds), true)
  assert.equal(originAllowed('http://127.0.0.1:3080', binds), true)
  assert.equal(originAllowed('http://localhost:3080', binds), true)
  assert.equal(originAllowed('http://192.168.1.8:3080', binds), true)
  assert.equal(originAllowed('http://192.168.1.99:3080', binds), false)
  assert.equal(originAllowed('https://evil.example', binds), false)
  assert.equal(originAllowed('not a url', binds), false)
  // LAN off: the LAN origin is a stranger again.
  assert.equal(originAllowed('http://192.168.1.8:3080', binds.slice(0, 1)), false)
})

test('custom port from settings, invalid falls back to 3080', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-web-port-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(join(home, 'bot'))
  writeFileSync(join(home, 'bot', 'web-access.json'), JSON.stringify({ web: true, lan: false, port: 18080 }))
  assert.equal(readWebAccess({ DSH_HOME: home }).port, 18080)
  assert.deepEqual(webAccessBinds(readWebAccess({ DSH_HOME: home }), false), [{ host: '127.0.0.1', port: 18080 }])
  writeFileSync(join(home, 'bot', 'web-access.json'), JSON.stringify({ web: true, port: 80 }))
  assert.equal(readWebAccess({ DSH_HOME: home }).port, 3080)
})

test('occupied port logs a clear error instead of silently moving', async (t) => {
  const { createServer } = await import('node:http')
  const { startWebAccessProxy } = await import('../src/web-access.mjs')
  const blocker = createServer()
  await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve))
  t.after(() => blocker.close())
  const port = blocker.address().port
  const logs = []
  const servers = startWebAccessProxy({
    settings: { web: true, lan: false, port }, targetPort: 1, log: message => logs.push(message),
  })
  t.after(() => servers.forEach(server => server.close()))
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.match(logs.join('\n'), /already in use; pick another port/)
})

test('no-auth gate: default on, switch off restores token login, hot-effective', async (t) => {
  const { installNoAuthGate, readNoAuth } = await import('../src/web-access.mjs')
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-no-auth-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { DSH_HOME: home }
  // No setting file yet: default on.
  assert.equal(readNoAuth(env), true)
  const auth = { isAuthenticated: () => false }
  const connection = { browserAuth: auth }
  assert.equal(installNoAuthGate(connection, env), true)
  assert.equal(auth.isAuthenticated({}), true)
  // Switch off: persisted setting restores the original token check,
  // without reinstalling the gate (hot-effective).
  mkdirSync(join(home, 'bot'), { recursive: true })
  writeFileSync(join(home, 'bot', 'no-auth.json'), JSON.stringify({ enabled: false }))
  assert.equal(readNoAuth(env), false)
  assert.equal(auth.isAuthenticated({}), false)
  // Switch back on.
  writeFileSync(join(home, 'bot', 'no-auth.json'), JSON.stringify({ enabled: true }))
  assert.equal(auth.isAuthenticated({}), true)
  // DS_BOT_NO_AUTH=0 forces token login even with the switch on.
  assert.equal(readNoAuth({ ...env, DS_BOT_NO_AUTH: '0' }), false)
  // Installing twice does not stack wrappers.
  assert.equal(installNoAuthGate(connection, env), true)
  assert.equal(auth.isAuthenticated({}), true)
})

test('no-auth gate: unexpected connection shape leaves token login untouched', async () => {
  const { installNoAuthGate } = await import('../src/web-access.mjs')
  assert.equal(installNoAuthGate(undefined), false)
  assert.equal(installNoAuthGate({}), false)
  assert.equal(installNoAuthGate({ browserAuth: {} }), false)
  // A genuine token session still passes through the original check.
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-no-auth-'))
  mkdirSync(join(home, 'bot'), { recursive: true })
  writeFileSync(join(home, 'bot', 'no-auth.json'), JSON.stringify({ enabled: false }))
  const auth = { isAuthenticated: request => request?.headers?.cookie === 'ok' }
  assert.equal(installNoAuthGate({ browserAuth: auth }, { DSH_HOME: home }), true)
  assert.equal(auth.isAuthenticated({ headers: { cookie: 'ok' } }), true)
  assert.equal(auth.isAuthenticated({ headers: {} }), false)
  rmSync(home, { recursive: true, force: true })
})

test('no-auth gate: DSH 0.4 provider registry admits owner peer only while on', async (t) => {
  const { installNoAuthGate } = await import('../src/web-access.mjs')
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-no-auth-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { DSH_HOME: home }
  const peer = { principal: { kind: 'owner' } }
  const providers = []
  const authentication = { register: provider => { providers.push(provider); return () => {} } }
  assert.equal(installNoAuthGate({ browserPeer: peer }, env, authentication), true)
  assert.equal(providers.length, 1)
  // Default on: owner peer, no token.
  assert.equal(providers[0].authenticate({}), peer)
  // Switch off: declines so the token provider applies; hot-effective.
  mkdirSync(join(home, 'bot'), { recursive: true })
  writeFileSync(join(home, 'bot', 'no-auth.json'), JSON.stringify({ enabled: false }))
  assert.equal(providers[0].authenticate({}), undefined)
  writeFileSync(join(home, 'bot', 'no-auth.json'), JSON.stringify({ enabled: true }))
  assert.equal(providers[0].authenticate({}), peer)
  // Installing twice registers once.
  assert.equal(installNoAuthGate({ browserPeer: peer }, env, authentication), true)
  assert.equal(providers.length, 1)
  // Unexpected shapes leave token login untouched.
  assert.equal(installNoAuthGate({}, env, { register: () => {} }), false)
  assert.equal(installNoAuthGate({ browserPeer: peer }, env, {}), false)
})
