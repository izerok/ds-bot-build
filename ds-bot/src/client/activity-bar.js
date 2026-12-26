// Fork addition: the resident activity bar under the chat header pill. It
// names the current step at zero clicks — the AI title the host projects
// into work state (activity-titles.js) plus step and elapsed — and expands
// in place to the last three steps from the same redacted projection the
// details drawer's activity tab reads. Read-only: approving and stopping
// stay on the existing cards; the full log stays in the drawer tab. Its CSS
// lives in styles.js SHELL_CSS so the eager JS budget does not carry it.
import { createElement as h, useEffect, useState } from 'react'
import { usableTitleText } from '../shared/activity-title.js'
import { activityStepGroups } from './activity-groups.js'
import { call } from './api.js'
import { Elapsed, workPhrase } from './cells.js'
import { ChevronDownIcon } from './icons.js'
import { t } from './i18n.js'

// Pure model so the bar's reading of work state is testable without React.
export function activityBarModel({ doing = null, approvals = [], snapshot = null }) {
  const waiting = approvals.length > 0
  if (!doing && !waiting) return null
  const step = doing?.step ?? snapshot?.step
  const rows = (snapshot?.rows ?? []).map(row => {
    const titled = row.kind === 'tool' ? usableTitleText(row.title) : undefined
    return {
      seq: row.seq,
      kind: row.kind,
      label: row.kind === 'tool' ? (titled ?? workPhrase({ tool: row.name })) : null,
      titled: titled !== undefined,
      name: row.name,
      status: row.status,
      step: row.step,
      durationMs: Number.isFinite(row.startedAt) && Number.isFinite(row.endedAt) ? Math.max(0, row.endedAt - row.startedAt) : null,
      text: row.kind === 'output' ? row.text : null,
    }
  })
  return {
    waiting,
    title: doing ? workPhrase(doing) : t('Waiting for your approval'),
    step: Number.isInteger(step) ? step : null,
    since: waiting ? Math.min(...approvals.map(entry => entry.at ?? Infinity)) : doing?.since,
    // The last three steps (not tool rows): a step narrating itself before
    // each call used to fill the panel with three copies of one step.
    steps: activityStepGroups(rows).slice(-3).reverse(),
  }
}

export function ActivityBar({ bot, sessionId, useWork, actions }) {
  const [open, setOpen] = useState(false)
  const [snapshot, setSnapshot] = useState(null)
  const [Panel, setPanel] = useState(null)
  useEffect(() => {
    if (open && !Panel) import('./activity-bar-panel.js').then(mod => setPanel(() => mod.ActivityBarPanel), () => {})
  }, [open, Panel])
  const raw = useWork?.(work => JSON.stringify({
    doing: work.bots?.[bot.id]?.roomId === undefined ? work.bots?.[bot.id] ?? null : null,
    approvals: (work.approvals ?? []).filter(entry => entry.botId === bot.id && !entry.roomId),
  })) ?? '{"doing":null,"approvals":[]}'
  useEffect(() => { setOpen(false); setSnapshot(null) }, [bot.id])
  useEffect(() => {
    if (!open) return undefined
    const controller = new AbortController()
    let timer
    const load = async () => {
      try {
        const next = await call('session-page', { botActivity: { botId: bot.id } }, controller.signal)
        if (!controller.signal.aborted) setSnapshot(next)
      } catch { /* the bar keeps the work-state title; the drawer tab reports errors */ }
      if (!controller.signal.aborted) timer = setTimeout(load, document.hidden ? 8000 : 1500)
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [open, bot.id])
  const model = activityBarModel({ ...JSON.parse(raw), snapshot })
  if (!model) return null
  const meta = [
    model.step !== null ? t('Step {step}', { step: model.step }) : null,
    Number.isFinite(model.since) ? h(Elapsed, { key: 'e', at: model.since, dot: false }) : null,
  ].filter(Boolean)
  return h('div', { className: `bt-activity-bar${model.waiting ? ' bt-activity-bar-wait' : ''}` },
    h('button', {
      type: 'button', className: 'bt-activity-bar-row', 'aria-expanded': open,
      'aria-label': t('Bot activity'), onClick: () => setOpen(value => !value),
    },
    h('span', { className: `bt-live-dot${model.waiting ? ' bt-live-dot-wait' : ''}`, 'aria-hidden': true }),
    h('span', { className: 'bt-activity-bar-title' }, model.title),
    model.waiting ? h('span', { className: 'bt-wait-badge' }, t('Awaiting your approval')) : null,
    h('span', { className: 'bt-activity-bar-meta' }, meta.flatMap((part, i) => i ? [' · ', part] : [part])),
    h('span', { className: `bt-activity-bar-chev${open ? ' bt-activity-bar-chev-open' : ''}`, 'aria-hidden': true }, h(ChevronDownIcon))),
    open && Panel ? h(Panel, { model, sessionId, actions, onClose: () => setOpen(false) }) : null)
}
