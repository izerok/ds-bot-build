import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newestForkRelease, versionOfForkTag } from '../src/host/docker-self-upgrade.js'
import { cloneContainerConfig, splitImageTag, waitHealthy } from '../../docker/self-upgrade-helper.mjs'

test('versionOfForkTag strips the fork suffix and rejects other tags', () => {
  assert.equal(versionOfForkTag('v0.4.13-alpha.1-fork.2'), '0.4.13-alpha.1')
  assert.equal(versionOfForkTag('v0.4.13-fork.1'), '0.4.13')
  assert.equal(versionOfForkTag('v0.4.13-alpha.1'), null)
  assert.equal(versionOfForkTag('v0.4.13-fork'), null)
  assert.equal(versionOfForkTag('latest'), null)
  assert.equal(versionOfForkTag(null), null)
})

test('newestForkRelease picks the highest version, skipping drafts and foreign tags', () => {
  const best = newestForkRelease([
    { tag_name: 'v0.4.10-fork.1', html_url: 'https://example.test/1' },
    { tag_name: 'v0.4.13-alpha.1-fork.1', html_url: 'https://example.test/2' },
    { tag_name: 'v0.4.13-alpha.1-fork.2', html_url: 'https://example.test/3' },
    { tag_name: 'v9.9.9-fork.1', draft: true },
    { tag_name: 'v9.9.9' },
  ])
  assert.equal(best.version, '0.4.13-alpha.1')
  assert.equal(best.tag, 'v0.4.13-alpha.1-fork.2')
  assert.equal(newestForkRelease([]), null)
  assert.equal(newestForkRelease(null), null)
  // A stable release outranks its own prereleases.
  assert.equal(newestForkRelease([
    { tag_name: 'v0.4.13-alpha.9-fork.1' },
    { tag_name: 'v0.4.13-fork.1' },
  ]).version, '0.4.13')
})

test('splitImageTag handles registries with ports and missing tags', () => {
  assert.deepEqual(splitImageTag('ghcr.io/izerok/ds-bot:latest'), ['ghcr.io/izerok/ds-bot', 'latest'])
  assert.deepEqual(splitImageTag('localhost:5000/ds-bot'), ['localhost:5000/ds-bot', 'latest'])
  assert.deepEqual(splitImageTag('ds-bot'), ['ds-bot', 'latest'])
})

test('cloneContainerConfig clones env, mounts, ports and networks onto the new image', () => {
  const inspect = {
    Id: 'abcdef1234567890',
    Name: '/ds-bot',
    Config: {
      Image: 'ghcr.io/izerok/ds-bot:latest',
      Hostname: 'abcdef123456',
      Env: ['DSH_HOME=/data', 'DEEPSEEK_API_KEY=placeholder'],
      Labels: { 'com.docker.compose.service': 'ds-bot' },
      ExposedPorts: { '3080/tcp': {} },
      OnBuild: ['RUN true'],
    },
    HostConfig: {
      Binds: ['/srv/data:/data', '/var/run/docker.sock:/var/run/docker.sock'],
      PortBindings: { '3080/tcp': [{ HostPort: '13080' }] },
      RestartPolicy: { Name: 'unless-stopped' },
      NetworkMode: 'app_default',
      Links: ['/old:/ds-bot/old'],
    },
    NetworkSettings: {
      Networks: {
        app_default: { IPAddress: '172.20.0.2', Aliases: ['abcdef123456', 'ds-bot'] },
        extra_net: { IPAddress: '172.21.0.2', Aliases: ['ds-bot'] },
      },
    },
  }
  const { body, extraNetworks } = cloneContainerConfig(inspect, 'ghcr.io/izerok/ds-bot:latest')
  assert.equal(body.Image, 'ghcr.io/izerok/ds-bot:latest')
  assert.equal(body.Hostname, undefined)
  assert.equal(body.OnBuild, undefined)
  assert.deepEqual(body.Env, inspect.Config.Env)
  assert.deepEqual(body.HostConfig.Binds, inspect.HostConfig.Binds)
  assert.deepEqual(body.HostConfig.PortBindings, inspect.HostConfig.PortBindings)
  assert.deepEqual(body.HostConfig.RestartPolicy, { Name: 'unless-stopped' })
  assert.equal(body.HostConfig.Links, undefined)
  assert.deepEqual(Object.keys(body.NetworkingConfig.EndpointsConfig), ['app_default'])
  assert.deepEqual(body.NetworkingConfig.EndpointsConfig.app_default.Aliases, ['ds-bot'])
  assert.deepEqual(extraNetworks.map(net => net.name), ['extra_net'])
})

test('waitHealthy resolves on the first HTTP answer and fails fast on exit', async () => {
  const running = {
    State: { Status: 'running', Running: true },
    Config: { Env: ['DSH_LISTEN_PORT=3080'] },
    NetworkSettings: { Networks: { app_default: { IPAddress: '172.20.0.2' } } },
  }
  let probes = 0
  await waitHealthy('x', 10_000, {
    inspect: async () => running,
    probe: async () => { probes += 1; return probes >= 2 },
  })
  assert.equal(probes, 2)
  await assert.rejects(
    waitHealthy('x', 10_000, {
      inspect: async () => ({ State: { Status: 'exited', Running: false, ExitCode: 1 }, Config: {}, NetworkSettings: {} }),
      probe: async () => false,
    }),
    /container exited \(exit code 1\)/,
  )
})

test('no-auth switch defaults on, persists off, and survives re-read', async (t) => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { noAuthEnabled, setNoAuthEnabled } = await import('../src/host/docker-self-upgrade.js')
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-no-auth-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  assert.equal(noAuthEnabled(home), true)
  assert.equal(setNoAuthEnabled(home, false), false)
  assert.equal(noAuthEnabled(home), false)
  assert.equal(setNoAuthEnabled(home, true), true)
  assert.equal(noAuthEnabled(home), true)
})

test('web access settings default off and LAN needs Web plus confirmation', async (t) => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { setWebAccessSettings, webAccessSettings } = await import('../src/host/docker-self-upgrade.js')
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-web-access-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  assert.deepEqual(webAccessSettings(home), { web: false, lan: false, port: 3080 })
  assert.throws(() => setWebAccessSettings(home, { web: false, lan: true, confirmLan: true }), /needs Web access/)
  assert.throws(() => setWebAccessSettings(home, { web: true, lan: true, port: 3080 }), /explicit confirmation/)
  assert.deepEqual(setWebAccessSettings(home, { web: true, lan: true, confirmLan: true }), { web: true, lan: true, port: 3080 })
  assert.deepEqual(webAccessSettings(home), { web: true, lan: true, port: 3080 })
  assert.deepEqual(setWebAccessSettings(home, { web: true, lan: false, port: 3080 }), { web: true, lan: false, port: 3080 })
})

test('web access port validates range and persists custom value', async (t) => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { setWebAccessSettings, webAccessSettings } = await import('../src/host/docker-self-upgrade.js')
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-web-port-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  assert.throws(() => setWebAccessSettings(home, { web: true, lan: false, port: 80 }), /1024 to 65535/)
  assert.throws(() => setWebAccessSettings(home, { web: true, lan: false, port: 70000 }), /1024 to 65535/)
  assert.equal(setWebAccessSettings(home, { web: true, lan: false, port: 18080 }).port, 18080)
  assert.equal(webAccessSettings(home).port, 18080)
})

test('no-auth routes apply on desktop too, not only in Docker', async (t) => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { dockerSelfUpgradeRoutes, install } = await import('../src/host/docker-self-upgrade.js')
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-no-auth-desktop-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const rt = { home }
  install(rt)
  const routes = dockerSelfUpgradeRoutes(rt)
  // This sandbox is not the Docker image, so applicable:true here is the
  // desktop form: the switch shows and persists with default on.
  assert.deepEqual(await routes['docker-no-auth'].handler({ remote: false }), { applicable: true, enabled: true })
  assert.deepEqual(await routes['docker-no-auth-set'].handler({ body: { enabled: false }, remote: false }), { applicable: true, enabled: false })
  assert.deepEqual(await routes['docker-no-auth'].handler({ remote: false }), { applicable: true, enabled: false })
  await assert.rejects(() => routes['docker-no-auth'].handler({ remote: true }), /only available on this computer/)
})
