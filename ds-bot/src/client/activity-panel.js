// Fork addition: a read-only activity panel for one Bot, in the details
// drawer. It aggregates what the transcript tail, the group capsule and the
// approval cards each show a piece of — what the Bot is doing now, the
// current step, recent tools, what waits on the user, and where else it is
// at work. Data reuses the live work state plus the host's bounded,
// redacted activity projection (session-page botActivity, the group
// dialog's sibling): each tool row carries an AI-written title for that
// step (the Bot's own words, else a host model call — activity-titles.js),
// never raw arguments, results or reasoning. The hardcoded phrase table is
// only the fallback while a title is still being written or naming is
// unavailable. Read-only by design; stopping and approving stay on the
// existing cards.
import { createElement as h, useEffect, useState } from 'react'
import { call } from './api.js'
import { Elapsed, workPhrase } from './cells.js'
import { t } from './i18n.js'
import { BotMark, botPendingOf } from './mark.js'
import { botGroupWork } from './member-status.js'
import { dayLabel, elapsedLabel } from './text.js'

const STATUS = {
  idle: 'Idle', running: 'Running', input: 'Waiting for your answer',
  approval: 'Waiting for your approval', done: 'Done', stopped: 'Stopped',
  failed: 'Failed', ended: 'Ended',
}
const TOOL_STATUS = { running: 'Running', done: 'Done', failed: 'Failed', ended: 'Ended' }
const LIVE = new Set(['running', 'input', 'approval'])

// Pure model so the panel's reading of work state is testable without React.
export function activityPanelModel({ bot, roster = {}, work = {}, snapshot = null }) {
  const doing = work.bots?.[bot.id]
  const dmDoing = doing && doing.roomId === undefined ? doing : undefined
  const approvals = (work.approvals ?? []).filter(entry => entry.botId === bot.id)
  const pending = botPendingOf(roster, bot)
  const groups = botGroupWork(bot.id, work, roster)
  const status = approvals.length > 0 ? 'approval'
    : snapshot?.status ?? (dmDoing ? 'running' : 'idle')
  const latestTitle = (snapshot?.rows ?? []).findLast(row => row.kind === 'tool' && typeof row.title === 'string')?.title
  return {
    status,
    live: LIVE.has(status) || dmDoing !== undefined,
    phrase: dmDoing ? (latestTitle ?? workPhrase(dmDoing)) : null,
    since: dmDoing?.since ?? snapshot?.startedAt,
    step: Number.isInteger(snapshot?.step) ? snapshot.step : null,
    rows: (snapshot?.rows ?? []).map(row => ({
      seq: row.seq,
      kind: row.kind,
      label: row.kind === 'tool' ? (row.title ?? workPhrase({ tool: row.name })) : null,
      titled: row.kind === 'tool' && typeof row.title === 'string',
      name: row.kind === 'tool' ? row.name : null,
      status: row.status ?? null,
      durationMs: Number.isFinite(row.startedAt) && Number.isFinite(row.endedAt)
        ? Math.max(0, row.endedAt - row.startedAt) : null,
      step: Number.isInteger(row.step) ? row.step : null,
      text: row.kind === 'output' ? row.text : null,
    })),
    truncated: snapshot?.truncated === true,
    recentError: snapshot?.recentError ?? null,
    startedAt: snapshot?.startedAt,
    finishedAt: snapshot?.finishedAt,
    approvals: approvals.map(entry => ({
      id: entry.id,
      roomId: entry.roomId,
      roomName: entry.roomId ? roster.roomsById?.[entry.roomId]?.name : undefined,
      at: entry.at,
    })),
    waitingQuestion: pending.question === true,
    waitingCard: pending.cardApproval === true,
    groups: groups.map(({ room, doing: entry, since }) => ({
      roomId: room.id, roomName: room.name, phrase: workPhrase(entry), since,
    })),
  }
}

function Section({ title, children }) {
  return h('section', { className: 'bt-activity-panel-section' },
    h('div', { className: 'bt-section-title' }, title), children)
}

export function ActivityPanel({ bot, roster, useWork }) {
  const [snapshot, setSnapshot] = useState(null)
  const [error, setError] = useState(null)
  const work = useWork(value => value)
  useEffect(() => {
    const controller = new AbortController()
    let timer
    const load = async () => {
      let live = true
      try {
        const next = await call('session-page', { botActivity: { botId: bot.id } }, controller.signal)
        if (controller.signal.aborted) return
        setSnapshot(next)
        setError(null)
        live = LIVE.has(next.status)
      } catch (failure) {
        if (controller.signal.aborted) return
        setError(failure.message)
        if (failure.code === 'bot/not-found' || failure.code === 'bot/refused') return
      }
      timer = setTimeout(load, document.hidden ? 8000 : live ? 1500 : 8000)
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [bot.id])
  const model = activityPanelModel({ bot, roster, work, snapshot })
  const waiting = model.approvals.length > 0 || model.waitingQuestion || model.waitingCard
  return h('div', { className: 'bt-activity-panel' },
    h('div', { className: 'bt-activity-panel-state' },
      h(BotMark, { bot, size: 24 }),
      h('strong', { role: 'status' }, t(STATUS[model.status] ?? model.status)),
      model.phrase && model.live ? h('span', null, `${model.phrase}…`) : null,
      Number.isFinite(model.since) && model.live
        ? h(Elapsed, { at: model.since, dot: false })
        : Number.isFinite(model.finishedAt) && Number.isFinite(model.startedAt)
          ? h('span', null, elapsedLabel(Math.max(0, model.finishedAt - model.startedAt)))
          : Number.isFinite(model.startedAt)
            ? h('time', { dateTime: new Date(model.startedAt).toISOString() }, dayLabel(model.startedAt))
            : null),
    error ? h('p', { role: 'alert', className: 'bt-activity-panel-error' }, error) : null,
    waiting ? h(Section, { title: t('Waiting for you') },
      h('ul', { className: 'bt-activity-panel-list' },
        model.approvals.map(entry => h('li', { key: entry.id },
          t('Waiting for your approval'),
          entry.roomName ? h('span', null, ` · ${entry.roomName}`) : null)),
        model.waitingQuestion ? h('li', { key: 'question' }, t('Waiting for your answer')) : null,
        model.waitingCard ? h('li', { key: 'card' }, t('A card is waiting for you in the chat')) : null),
      h('p', { className: 'bt-note' }, t('Answer on the card in the chat; this panel only shows status.'))) : null,
    h(Section, {
      title: model.step !== null ? t('Execution · Step {step}', { step: model.step }) : t('Execution'),
    },
      model.truncated ? h('p', { className: 'bt-note' }, t('Showing recent activity only.')) : null,
      model.recentError ? h('p', { className: 'bt-activity-panel-error' }, t('Recent error')) : null,
      model.rows.length ? h('ol', { className: 'bt-activity-panel-log' }, model.rows.map(row => h('li', { key: row.seq },
        h('div', { className: 'bt-activity-panel-title' },
          row.kind === 'tool' ? row.label : t('Bot output')),
        row.kind === 'tool' ? h('div', { className: 'bt-activity-panel-meta' },
          row.name ? h('span', { className: 'bt-activity-panel-tool' }, row.name) : null,
          row.status ? h('span', null, t(TOOL_STATUS[row.status] ?? row.status)) : null,
          row.step !== null ? h('span', null, t('Step {step}', { step: row.step })) : null,
          row.durationMs !== null ? h('span', null, elapsedLabel(row.durationMs)) : null) : null,
        row.text ? h('p', null, row.text) : null)))
        : h('p', { className: 'bt-note' }, snapshot ? t('No execution steps recorded yet.') : t('Loading…'))),
    model.groups.length ? h(Section, { title: t('Also at work in groups') },
      h('ul', { className: 'bt-activity-panel-list' }, model.groups.map(group => h('li', { key: group.roomId },
        h('strong', null, group.roomName),
        h('span', null, ` · ${group.phrase}…`),
        Number.isFinite(group.since) ? h(Elapsed, { at: group.since, dot: false }) : null)))) : null)
}

export const ACTIVITY_PANEL_CSS = `
.bt-activity-panel{display:grid;gap:16px;font-size:13px;line-height:18px;overflow-wrap:anywhere}
.bt-activity-panel-state{display:flex;align-items:center;gap:8px;flex-wrap:wrap;color:var(--bt-ink-2)}
.bt-activity-panel-state strong{color:var(--bt-ink)}
.bt-activity-panel-section .bt-note{margin-top:6px}
.bt-activity-panel-error{margin:0;color:var(--bt-danger)}
.bt-activity-panel-list{display:grid;gap:6px;list-style:none;margin:0;padding:0}
.bt-activity-panel-list li{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.bt-activity-panel-log{display:grid;gap:6px;list-style:none;margin:0;padding:0}
.bt-activity-panel-log li{padding:8px 12px;border:1px solid var(--bt-line-2);border-radius:12px}
.bt-activity-panel-log li>p{margin:4px 0 0;max-height:144px;overflow:auto;white-space:pre-wrap}
.bt-activity-panel-title{font-weight:600;color:var(--bt-ink)}
.bt-activity-panel-meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:2px;color:var(--bt-ink-2);font-size:12px}
.bt-activity-panel-tool{font-family:ui-monospace,Menlo,monospace;font-size:12px}
`
