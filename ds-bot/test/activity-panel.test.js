import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/client/activity-panel.js', import.meta.url))],
  bundle: true, format: 'cjs', platform: 'node', write: false,
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
const module = { exports: {} }
runInNewContext(bundle.outputFiles[0].text, {
  module, exports: module.exports, setTimeout, clearTimeout,
  require: (name) => {
    const platform = {
      react: { createContext: (initial) => { const ctx = { value: initial }; ctx.Provider = ({ value, children }) => { ctx.value = value; return children }; return ctx }, useContext: ctx => ctx.value, useMemo: make => make(), useCallback: fn => fn, useId: () => 'dv-id', useSyncExternalStore: (subscribe, getSnapshot) => getSnapshot(), createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }), useState: initial => [initial, () => {}], useEffect: () => {}, useRef: initial => ({ current: initial }), useLayoutEffect: () => {}, Fragment: 'fragment' },
      'react-dom': {},
      '@deepseek-ai/dsh-client-ui-primitives': {},
    }
    if (!(name in platform)) throw new Error(`no platform module ${name}`)
    return platform[name]
  },
})
const { activityPanelModel } = module.exports

const bot = { id: 'b1', name: 'River' }
const roster = { roomsById: { r1: { id: 'r1', name: 'Team' } }, questions: {}, views: {} }

test('idle bot with no snapshot reads idle and empty', () => {
  const model = activityPanelModel({ bot, roster, work: { bots: {}, rooms: {}, approvals: [] } })
  assert.equal(model.status, 'idle')
  assert.equal(model.live, false)
  assert.equal(model.phrase, null)
  assert.equal(model.rows.length, 0)
  assert.equal(model.approvals.length, 0)
  assert.equal(model.groups.length, 0)
})

test('running bot shows the human phrase, step and redacted tool rows', () => {
  const model = activityPanelModel({
    bot, roster,
    work: { bots: { b1: { tool: 'bash', since: 1000 } }, rooms: {}, approvals: [] },
    snapshot: {
      status: 'running', step: 3, startedAt: 1000, truncated: false,
      rows: [
        { seq: 1, kind: 'tool', name: 'read_file', status: 'done', step: 2, title: '检查 session-follow.js 和 cells.js 中的工作短语', startedAt: 1000, endedAt: 2800 },
        { seq: 2, kind: 'output', text: 'checking the image', step: 3 },
        { seq: 3, kind: 'tool', name: 'bash', status: 'running', step: 3 },
      ],
    },
  })
  assert.equal(model.status, 'running')
  assert.equal(model.live, true)
  assert.equal(model.phrase, '检查 session-follow.js 和 cells.js 中的工作短语') // header follows the latest AI title
  assert.equal(model.step, 3)
  assert.equal(model.rows[0].label, '检查 session-follow.js 和 cells.js 中的工作短语')
  assert.equal(model.rows[0].titled, true)
  assert.equal(model.rows[0].durationMs, 1800)
  assert.equal(model.rows[2].label, 'Running shell commands') // phrase fallback only while untitled
  assert.equal(model.rows[2].titled, false)
  assert.equal(model.rows[0].name, 'read_file')
  assert.equal(model.rows[1].text, 'checking the image')
  assert.equal(model.rows[2].status, 'running')
})

test('a pending approval outranks the snapshot status and names its group', () => {
  const model = activityPanelModel({
    bot, roster,
    work: {
      bots: { b1: { tool: 'bash', since: 1000 } }, rooms: {},
      approvals: [{ id: 'a1', botId: 'b1', roomId: 'r1', at: 2000 }, { id: 'a2', botId: 'other' }],
    },
    snapshot: { status: 'running', rows: [] },
  })
  assert.equal(model.status, 'approval')
  assert.equal(model.live, true)
  assert.equal(JSON.stringify(model.approvals), JSON.stringify([{ id: 'a1', roomId: 'r1', roomName: 'Team', at: 2000 }]))
})

test('rows group by step with narration as a note and repeats collapsed', () => {
  const model = activityPanelModel({
    bot, roster,
    work: { bots: {}, rooms: {}, approvals: [] },
    snapshot: {
      status: 'done', step: 2, startedAt: 1000, finishedAt: 5000,
      rows: [
        { seq: 1, kind: 'output', text: '盘点三仓的最新状态。', step: 1 },
        { seq: 2, kind: 'tool', name: 'present', status: 'done', step: 1, title: '盘点三仓的最新状态', startedAt: 1000, endedAt: 1100 },
        { seq: 3, kind: 'tool', name: 'present', status: 'done', step: 1, title: '盘点三仓的最新状态', startedAt: 1200, endedAt: 1300 },
        { seq: 4, kind: 'tool', name: 'bash', status: 'failed', step: 2, title: '在做了', startedAt: 2000, endedAt: 2600 },
      ],
    },
  })
  assert.equal(model.steps.length, 2)
  assert.equal(model.steps[0].title, '盘点三仓的最新状态')
  assert.equal(model.steps[0].note, '盘点三仓的最新状态。')
  assert.equal(model.steps[0].tools.length, 1)
  assert.equal(model.steps[0].tools[0].count, 2)
  assert.equal(model.steps[0].failed, false)
  // A filler title is not a title: the step falls back to the tool phrase.
  assert.equal(model.steps[1].title, 'Running shell commands')
  assert.equal(model.steps[1].tools[0].titled, false)
  assert.equal(model.steps[1].failed, true)
})

test('the header phrase ignores a filler latest title', () => {
  const model = activityPanelModel({
    bot, roster,
    work: { bots: { b1: { tool: 'bash', since: 1000 } }, rooms: {}, approvals: [] },
    snapshot: {
      status: 'running', step: 2,
      rows: [{ seq: 1, kind: 'tool', name: 'bash', status: 'running', step: 2, title: '在做了' }],
    },
  })
  assert.equal(model.phrase, 'Running shell commands')
  assert.equal(model.rows[0].titled, false)
})

test('group work and waiting cards surface without raw arguments', () => {
  const model = activityPanelModel({
    bot,
    roster: { ...roster, questions: { b1: {} } },
    work: {
      bots: {}, approvals: [],
      rooms: { r1: [{ botId: 'b1', tool: 'web_search', since: 500 }] },
    },
    snapshot: { status: 'done', rows: [], startedAt: 100, finishedAt: 900 },
  })
  assert.equal(model.status, 'done')
  assert.equal(model.waitingQuestion, true)
  assert.equal(JSON.stringify(model.groups), JSON.stringify([{ roomId: 'r1', roomName: 'Team', phrase: 'Searching online', since: 500 }]))
})
