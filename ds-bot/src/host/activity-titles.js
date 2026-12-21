// Fork addition: AI titles for activity-panel detail rows. Every row's name
// is written by a model, never by the hardcoded phrase table (that stays a
// last-resort fallback in the client). Sources, in order:
//   1. the Bot's own words — a `description` argument the model wrote for
//      the call, or the assistant text it emitted in the same step before
//      calling the tool;
//   2. a host model call (the team's configured model via DSH's llm
//      service, the same channel approval review uses) naming the step
//      from the tool name plus a redacted argument summary.
// Titles are cached per call in-process and generated asynchronously so
// panel polling never blocks on a model. Only redacted summaries cross to
// the naming model; raw arguments, results and reasoning never leave the
// host, and every title passes vault redaction before it is shown.
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import { splitRef } from './text.js'

const TITLE_MAX = 64
const SUMMARY_MAX = 400
const CACHE_MAX = 1000
const BATCH_MAX = 12
const RETRY_AFTER_MS = 60_000
const NAME_TIMEOUT_MS = 20_000
// Calls whose arguments are withheld everywhere else stay unnamed here too.
const UNNAMED_TOOLS = new Set(['request_secret'])

const clean = value => String(value ?? '')
  .replace(/```[\s\S]*?```/g, ' ')
  .replace(/[#>*_`|]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()

// The Bot's own sentence, trimmed to a title: first line, first sentence.
export function titleFromAssistantText(text) {
  const line = String(text ?? '').split('\n').map(part => part.trim()).find(part => part !== '') ?? ''
  const sentence = clean(line).split(/(?<=[。！？.!?])\s/)[0] ?? ''
  const title = sentence.replace(/[。！？.!?：:，,；;、\s]+$/u, '').trim()
  if (title.length < 4) return undefined
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title
}

const SUMMARY_FIELDS = [
  'description', 'command', 'cmd', 'path', 'file', 'file_path', 'filename',
  'query', 'pattern', 'url', 'name', 'title', 'prompt', 'task', 'action',
  'selector', 'text', 'message', 'cwd', 'branch', 'ref', 'id',
]

// A bounded, redacted digest of the call for the naming model. Scalar
// fields only, each truncated; anything secret-shaped is masked by the
// caller's vault redaction before this summary is used.
export function argumentSummary(name, args, redact) {
  let parsed = args
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed) } catch { parsed = undefined }
  }
  const parts = []
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const field of SUMMARY_FIELDS) {
      const value = parsed[field]
      if (typeof value === 'string' && value.trim() !== '') {
        parts.push(`${field}: ${clean(value).slice(0, 160)}`)
      } else if (typeof value === 'number' || typeof value === 'boolean') {
        parts.push(`${field}: ${value}`)
      }
      if (parts.join(' · ').length > SUMMARY_MAX) break
    }
    if (parts.length === 0) {
      const keys = Object.keys(parsed).slice(0, 8)
      if (keys.length) parts.push(`fields: ${keys.join(', ')}`)
    }
  }
  const summary = redact(parts.join(' · ').slice(0, SUMMARY_MAX))
  return summary === '' ? name : `${name} — ${summary}`
}

export const TITLE_SYSTEM = [
  'You name steps an AI agent is taking, for an activity list a person scans.',
  'For each numbered step, write one short title in the same language as the step description (Chinese steps get Chinese titles), at most 24 characters, saying concretely what this step does — the file, command, search or target involved when named.',
  'No trailing punctuation, no quotes, no numbering inside the title.',
  'Reply with exactly one JSON array of strings, one title per step, in order. Nothing else.',
].join('\n')

export function parseTitles(output, count) {
  const match = String(output ?? '').match(/\[[\s\S]*\]/)
  if (!match) return undefined
  let parsed
  try { parsed = JSON.parse(match[0]) } catch { return undefined }
  if (!Array.isArray(parsed) || parsed.length !== count) return undefined
  const titles = parsed.map(value => {
    const title = clean(value).replace(/[。！？.!?：:，,；;、\s]+$/u, '').trim()
    return title.length >= 2 ? (title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title) : undefined
  })
  return titles.every(title => title !== undefined) ? titles : undefined
}

// One titler per host process. `requestTitles` is injectable for tests; the
// default resolves the team's model and streams one batched naming call.
export function createActivityTitler(rt, requestTitles) {
  const cache = new Map()
  const inflight = new Set()
  const failedAt = new Map()

  const askModel = requestTitles ?? (async (items) => {
    const ref = rt.state?.prefs?.approvalModel || await rt.defaultBotModel?.()
    if (typeof ref !== 'string' || ref === '' || rt.isLocalAgentRef?.(ref)) return undefined
    const route = splitRef(ref)
    const llm = rt.ctx?.llm
    if (!route || typeof llm?.stream !== 'function') return undefined
    const messages = [createUserMessage({
      content: [{ type: 'text', text: items.map((item, index) => `${index + 1}. ${item.summary}`).join('\n') }],
      source: { kind: 'user' },
    })]
    rt.tagUsage?.(messages, { kind: 'other' })
    const assembler = new BlockAssembler()
    for await (const chunk of llm.stream({
      ...route, system: TITLE_SYSTEM, messages, tools: [],
      sessionId: 'activity-titles', maxTokens: 600,
      signal: AbortSignal.timeout(NAME_TIMEOUT_MS),
    })) assembler.push(chunk)
    if (assembler.finish?.kind !== 'stop') return undefined
    const output = assembler.blocks().filter(block => block.type === 'text').map(block => block.text).join('')
    return parseTitles(output, items.length)
  })

  // Attach cached titles to rows; kick off naming for the rest without
  // blocking the caller. Rows carry `titleKey`/`summary` only internally —
  // the caller strips them before responding.
  function decorate(rows, redact) {
    const pending = []
    for (const row of rows) {
      if (row.kind !== 'tool' || row.title !== undefined || row.titleKey === undefined) continue
      if (UNNAMED_TOOLS.has(row.name)) continue
      const cached = cache.get(row.titleKey)
      if (cached !== undefined) { row.title = cached; continue }
      if (inflight.has(row.titleKey)) continue
      if (Date.now() - (failedAt.get(row.titleKey) ?? 0) < RETRY_AFTER_MS) continue
      pending.push(row)
    }
    if (pending.length === 0) return
    const batch = pending.slice(0, BATCH_MAX)
    for (const row of batch) inflight.add(row.titleKey)
    void (async () => {
      try {
        const titles = await askModel(batch.map(row => ({ summary: row.summary })))
        if (titles === undefined) throw new Error('naming unavailable')
        batch.forEach((row, index) => {
          const title = redact(titles[index])
          if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value)
          cache.set(row.titleKey, title)
          failedAt.delete(row.titleKey)
        })
      } catch {
        for (const row of batch) failedAt.set(row.titleKey, Date.now())
      } finally {
        for (const row of batch) inflight.delete(row.titleKey)
      }
    })()
  }

  return { decorate, cache }
}
