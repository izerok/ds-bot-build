// Fork addition: the activity bar's expanded last-three-steps panel, split
// out so the eager bundle only carries the collapsed bar (eager JS budget).
import { createElement as h } from 'react'
import { t } from './i18n.js'
import { elapsedLabel } from './text.js'

export function ActivityBarPanel({ model, sessionId, actions, onClose }) {
  return h('div', { className: 'bt-activity-bar-panel' },
    h('div', { className: 'bt-section-title' },
      model.step !== null ? t('Execution · Step {step}', { step: model.step }) : t('Execution')),
    model.rows.length ? h('ol', { className: 'bt-activity-panel-log' }, model.rows.map(row => h('li', { key: row.seq },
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
