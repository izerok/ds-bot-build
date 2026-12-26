// Fork addition: the activity bar's expanded last-three-steps panel, split
// out so the eager bundle only carries the collapsed bar (eager JS budget).
import { createElement as h } from 'react'
import { ActivityStepGroup } from './activity-groups.js'
import { t } from './i18n.js'

export function ActivityBarPanel({ model, sessionId, actions, onClose }) {
  return h('div', { className: 'bt-activity-bar-panel' },
    h('div', { className: 'bt-section-title' },
      model.step !== null ? t('Execution · Step {step}', { step: model.step }) : t('Execution')),
    model.steps.length ? h('ol', { className: 'bt-activity-steps' }, model.steps.map(group => h(ActivityStepGroup, { key: group.key, group })))
      : h('p', { className: 'bt-note' }, t('Loading…')),
    h('button', {
      type: 'button', className: 'bt-activity-bar-all',
      onClick: () => { onClose(); actions.showDetails?.(sessionId, 'activity') },
    }, t('View all activity in details')))
}
