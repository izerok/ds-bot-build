// Fork addition: the activity bar's expanded last-three-steps panel, split
// out so the eager bundle only carries the collapsed bar (eager JS budget).
import { createElement as h, useEffect } from 'react'
import { call } from './api.js'
import { t } from './i18n.js'
import { elapsedLabel } from './text.js'

// The expanded panel's last three tool steps, newest first.
export function activityBarRows(snapshot, workPhrase) {
  return (snapshot?.rows ?? []).filter(row => row.kind === 'tool').slice(-3).reverse().map(row => ({
    seq: row.seq,
    label: row.title ?? workPhrase({ tool: row.name }),
    name: row.name,
    status: row.status,
    step: row.step,
    durationMs: Number.isFinite(row.startedAt) && Number.isFinite(row.endedAt) ? Math.max(0, row.endedAt - row.startedAt) : null,
  }))
}

export function ActivityBarPanel({ model, sessionId, actions, onClose, workPhrase, botId, onSnapshot }) {
  const rows = activityBarRows(model.snapshot, workPhrase)
  useEffect(() => {
    const controller = new AbortController()
    let timer
    const load = async () => {
      try {
        const next = await call('session-page', { botActivity: { botId } }, controller.signal)
        if (!controller.signal.aborted) onSnapshot(next)
      } catch { /* the bar keeps the work-state title; the drawer tab reports errors */ }
      if (!controller.signal.aborted) timer = setTimeout(load, document.hidden ? 8000 : 1500)
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [botId, onSnapshot])
  return h('div', { className: 'bt-activity-bar-panel' },
    h('div', { className: 'bt-section-title' },
      model.step !== null ? t('Execution · Step {step}', { step: model.step }) : t('Execution')),
    rows.length ? h('ol', { className: 'bt-activity-panel-log' }, rows.map(row => h('li', { key: row.seq },
      h('div', { className: 'bt-activity-panel-title' }, row.label),
      h('div', { className: 'bt-activity-panel-meta' },
        row.name ? h('span', { className: 'bt-activity-panel-tool' }, row.name) : null,
        row.status ? h('span', null, t({ running: 'Running', done: 'Done', failed: 'Failed', ended: 'Ended' }[row.status] ?? row.status)) : null,
        Number.isInteger(row.step) ? h('span', null, t('Step {step}', { step: row.step })) : null,
        row.durationMs !== null ? h('span', null, elapsedLabel(row.durationMs)) : null))))
      : h('p', { className: 'bt-note' }, t('Loading…')),
    h('button', {
      type: 'button', className: 'bt-activity-bar-all',
      onClick: () => { onClose(); actions.showDetails?.(sessionId, 'activity') },
    }, t('View all activity in details')))
}
