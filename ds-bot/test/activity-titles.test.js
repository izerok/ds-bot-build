// Fork addition: AI titles for activity detail rows.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  argumentSummary, createActivityTitler, parseTitles, titleFromAssistantText,
} from '../src/host/activity-titles.js'

const identity = value => value
const tick = () => new Promise(resolve => setImmediate(resolve))

test('title from the Bot own words keeps the first sentence only', () => {
  assert.equal(
    titleFromAssistantText('镜像里确实没有 Chromium，我先核对候选路径再改 Dockerfile。\n然后构建验证。'),
    '镜像里确实没有 Chromium，我先核对候选路径再改 Dockerfile')
  assert.equal(titleFromAssistantText('**Checking** the `Dockerfile` first'), 'Checking the Dockerfile first')
  assert.equal(titleFromAssistantText('好。'), undefined)
  assert.equal(titleFromAssistantText(''), undefined)
})

test('argument summary is bounded, scalar-only and redacted', () => {
  const redact = value => value.replaceAll('hunter2', '[secret]')
  const summary = argumentSummary('bash', JSON.stringify({
    command: 'grep -r hunter2 docker/', nested: { token: 'hunter2' }, count: 3,
  }), redact)
  assert.match(summary, /^bash — command: grep -r \[secret\] docker\//)
  assert.doesNotMatch(summary, /hunter2|nested/)
  assert.equal(argumentSummary('read', undefined, identity), 'read')
  assert.equal(argumentSummary('read', '{"weird":true}', identity), 'read — fields: weird')
})

test('parseTitles requires one usable title per step', () => {
  assert.deepEqual(parseTitles('["grep 搜索面板相关文件", "检查 cells.js 短语表"]', 2),
    ['grep 搜索面板相关文件', '检查 cells.js 短语表'])
  assert.equal(parseTitles('["only one"]', 2), undefined)
  assert.equal(parseTitles('no json here', 1), undefined)
  assert.equal(parseTitles('[""]', 1), undefined)
})

test('titler caches model titles, redacts them and never blocks decorate', async () => {
  const asked = []
  const titler = createActivityTitler({}, async (items) => {
    asked.push(items)
    return items.map(() => 'grep 搜索工作面板名称相关文件 hunter2')
  })
  const redact = value => value.replaceAll('hunter2', '[secret]')
  const row = () => ({ kind: 'tool', name: 'bash', titleKey: 's:1:c1', summary: 'bash — command: grep' })
  const first = [row()]
  titler.decorate(first, redact)
  assert.equal(first[0].title, undefined) // async: placeholder until named
  await tick(); await tick()
  const second = [row()]
  titler.decorate(second, redact)
  assert.equal(second[0].title, 'grep 搜索工作面板名称相关文件 [secret]')
  assert.equal(asked.length, 1) // cached, model asked once
})

test('titler failure leaves rows untitled for the phrase fallback and backs off', async () => {
  let calls = 0
  const titler = createActivityTitler({}, async () => { calls += 1; return undefined })
  const rows = [{ kind: 'tool', name: 'bash', titleKey: 's:1:c2', summary: 'bash' }]
  titler.decorate(rows, identity)
  await tick(); await tick()
  assert.equal(rows[0].title, undefined)
  titler.decorate(rows, identity)
  await tick()
  assert.equal(calls, 1) // retry cooldown, no model hammering
})

test('rows already titled by the Bot words and secret tools are never re-named', async () => {
  let calls = 0
  const titler = createActivityTitler({}, async () => { calls += 1; return ['x'] })
  const rows = [
    { kind: 'tool', name: 'bash', title: '检查 session-follow.js 中的工作短语', titleKey: 's:1:a', summary: 'bash' },
    { kind: 'tool', name: 'request_secret', titleKey: 's:1:b', summary: 'request_secret' },
    { kind: 'output', text: 'done' },
  ]
  titler.decorate(rows, identity)
  await tick()
  assert.equal(calls, 0)
  assert.equal(rows[0].title, '检查 session-follow.js 中的工作短语')
})
