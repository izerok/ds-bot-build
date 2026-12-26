// Shared step grouping for the activity surfaces (details drawer tab, chat
// activity bar panel, group activity dialog). The host projection is a flat
// event-ordered row list; read flat, a step the Bot narrates ("在做了。",
// then three `present` calls) becomes three identical cards interleaved
// with "Bot output" cards. Grouped by step, one heading names the step,
// the Bot's own output sits under it as a note, and the tool calls read as
// the step's working lines. Pure so the models stay unit-testable.
import { createElement as h } from 'react'
import { titleFromStepText } from '../shared/activity-title.js'
import { t } from './i18n.js'
import { elapsedLabel } from './text.js'

// Rows are the models' normalized shape: { seq, kind, label, titled, name,
// status, step, durationMs, text }. `label` is the display title for tool
// rows (AI title or phrase fallback, decided by the caller).
export function activityStepGroups(rows) {
  const groups = []
  for (const row of rows ?? []) {
    const step = Number.isInteger(row.step) ? row.step : null
    let group = groups.at(-1)
    if (!group || (step !== null && group.step !== null && step !== group.step)) {
      group = { key: groups.length, step, title: null, notes: [], tools: [], failed: false, running: false, durationMs: null }
      groups.push(group)
    }
    if (group.step === null && step !== null) group.step = step
    if (row.kind === 'output') {
      const text = typeof row.text === 'string' ? row.text.trim() : ''
      if (text && group.notes.at(-1) !== text) group.notes.push(text)
      continue
    }
    if (row.kind !== 'tool') continue
    // Collapse a run of identical calls (same tool, title and outcome —
    // `present` repeated in one step) into one line with a count.
    const last = group.tools.at(-1)
    if (last && last.name === row.name && last.label === row.label && last.status === row.status) {
      last.count += 1
      continue
    }
    group.tools.push({ ...row, count: 1 })
    if (row.status === 'failed') group.failed = true
    if (row.status === 'running') group.running = true
    if (Number.isFinite(row.durationMs)) group.durationMs = (group.durationMs ?? 0) + row.durationMs
  }
  for (const group of groups) {
    // The step's title is its first AI-named tool row; the Bot's own
    // narration is next (a step may only speak); anything else stays
    // untitled and the renderer falls back to the first tool's label.
    const titled = group.tools.find(tool => tool.titled)
    const noteTitle = !titled && group.tools.length === 0 && group.notes.length
      ? titleFromStepText(group.notes.join('\n')) : undefined
    group.title = titled?.label ?? group.tools[0]?.label ?? noteTitle ?? null
    group.titleFromNote = titled === undefined && group.tools.length === 0 && noteTitle !== undefined
    group.note = group.notes.join('\n') || null
  }
  return groups
}

const TOOL_STATUS = { running: 'Running', done: 'Done', failed: 'Failed', ended: 'Ended' }

// One step, drawn the same way in the drawer tab, the activity bar panel
// and the group dialog: the step's name first, the Bot's narration under
// it, then the working lines (tool, outcome, time). Instant calls carry
// no duration — a column of "0s" said nothing.
export function ActivityStepGroup({ group }) {
  const meta = [
    group.step !== null ? t('Step {step}', { step: group.step }) : null,
    group.durationMs !== null && group.durationMs >= 1000 ? elapsedLabel(group.durationMs) : null,
  ].filter(Boolean)
  return h('li', { className: `bt-activity-step${group.failed ? ' bt-activity-step-failed' : ''}${group.running ? ' bt-activity-step-running' : ''}` },
    h('div', { className: 'bt-activity-step-title' },
      group.running ? h('span', { className: 'bt-activity-step-dot', 'aria-hidden': true }) : null,
      group.title ?? t('Bot output'),
      group.failed ? h('span', { className: 'bt-activity-step-failed-label' }, t('Failed')) : null),
    meta.length ? h('div', { className: 'bt-activity-step-meta' }, meta.flatMap((part, index) => index ? [' · ', part] : [part])) : null,
    group.note && !group.titleFromNote ? h('p', { className: 'bt-activity-step-note' }, group.note) : null,
    group.tools.length ? h('ul', { className: 'bt-activity-step-tools' }, group.tools.map(tool => h('li', { key: tool.seq },
      tool.name ? h('span', { className: 'bt-activity-panel-tool' }, tool.name) : null,
      tool.label && tool.label !== group.title ? h('span', { className: 'bt-activity-step-tool-label' }, tool.label) : null,
      tool.count > 1 ? h('span', null, `×${tool.count}`) : null,
      tool.status ? h('span', null, t(TOOL_STATUS[tool.status] ?? tool.status)) : null,
      Number.isFinite(tool.durationMs) && tool.durationMs >= 1000 ? h('span', null, elapsedLabel(tool.durationMs)) : null))) : null)
}
