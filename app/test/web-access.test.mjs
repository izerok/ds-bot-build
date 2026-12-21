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
  assert.deepEqual(readWebAccess({ DSH_HOME: home }), { web: false, lan: false })
  mkdirSync(join(home, 'bot'))
  writeFileSync(join(home, 'bot', 'web-access.json'), JSON.stringify({ web: false, lan: true }))
  assert.deepEqual(readWebAccess({ DSH_HOME: home }), { web: false, lan: false })
  writeFileSync(join(home, 'bot', 'web-access.json'), JSON.stringify({ web: true, lan: true }))
  assert.deepEqual(readWebAccess({ DSH_HOME: home }), { web: true, lan: true })
})

test('bind plan: loopback for Web, plus LAN address only when LAN is on', () => {
  assert.deepEqual(webAccessBinds({ web: false, lan: false }, '192.168.1.8'), [])
  assert.deepEqual(webAccessBinds({ web: true, lan: false }, '192.168.1.8'),
    [{ host: '127.0.0.1', port: 3080 }])
  assert.deepEqual(webAccessBinds({ web: true, lan: true }, '192.168.1.8'),
    [{ host: '127.0.0.1', port: 3080 }, { host: '192.168.1.8', port: 3080 }])
  assert.deepEqual(webAccessBinds({ web: true, lan: true }, false),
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
