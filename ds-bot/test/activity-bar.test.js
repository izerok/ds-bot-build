import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/client/activity-bar.js', import.meta.url))],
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
const { activityBarModel } = module.exports

test('idle bot shows no bar', () => {
  assert.equal(activityBarModel({ doing: null, approvals: [] }), null)
})

test('running bot names the current step by its AI title with step and start', () => {
  const model = activityBarModel({
    doing: { tool: 'exec', title: '核对三家供应商的报价单差异', step: 7, since: 1000 },
    approvals: [],
  })
  assert.equal(model.waiting, false)
  assert.equal(model.title, '核对三家供应商的报价单差异')
  assert.equal(model.step, 7)
  assert.equal(model.since, 1000)
})

test('untitled step falls back to the phrase only as a placeholder', () => {
  const model = activityBarModel({ doing: { tool: 'bash', since: 1000 }, approvals: [] })
  assert.equal(model.title, 'Running shell commands')
})

test('waiting approval keeps the step title and the longest wait', () => {
  const model = activityBarModel({
    doing: { tool: 'exec', title: '重启生产环境的网关服务', step: 4, since: 1000 },
    approvals: [{ id: 'a1', at: 5000 }, { id: 'a2', at: 3000 }],
  })
  assert.equal(model.waiting, true)
  assert.equal(model.title, '重启生产环境的网关服务')
  assert.equal(model.since, 3000)
})

test('expanded rows are the last three tool steps, newest first', async () => {
  // Row shaping lives in the lazy panel (eager JS budget); bundle it the same way.
  const panelBundle = await build({
    entryPoints: [fileURLToPath(new URL('../src/client/activity-bar-panel.js', import.meta.url))],
    bundle: true, format: 'cjs', platform: 'node', write: false,
    external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
  })
  const panelModule = { exports: {} }
  runInNewContext(panelBundle.outputFiles[0].text, {
    module: panelModule, exports: panelModule.exports, setTimeout, clearTimeout,
    require: (name) => {
      if (name === 'react') return { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }) }
      throw new Error(`no platform module ${name}`)
    },
  })
  const model = activityBarModel({
    doing: { tool: 'exec', title: '当前步', step: 7, since: 1000 },
    approvals: [],
    snapshot: {
      step: 7,
      rows: [
        { seq: 1, kind: 'tool', name: 'read', status: 'done', step: 4, title: '第一步', startedAt: 0, endedAt: 1000 },
        { seq: 2, kind: 'output', text: '说明', step: 5 },
        { seq: 3, kind: 'tool', name: 'exec', status: 'done', step: 5, title: '第二步', startedAt: 0, endedAt: 2000 },
        { seq: 4, kind: 'tool', name: 'read', status: 'done', step: 6, title: '第三步', startedAt: 0, endedAt: 3000 },
        { seq: 5, kind: 'tool', name: 'exec', status: 'running', step: 7, title: '当前步' },
      ],
    },
  })
  const rows = panelModule.exports.activityBarRows(model.snapshot, doing => doing.tool)
  assert.deepEqual(rows.map(row => row.label), ['当前步', '第三步', '第二步'])
  assert.equal(rows[1].durationMs, 3000)
})
