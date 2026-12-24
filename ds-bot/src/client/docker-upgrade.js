// Settings → About → Docker image row (fork build): shows the fork release
// version check and, when the Docker socket is mounted, a one-click container
// self-upgrade with automatic rollback. See docker/SELF-UPGRADE.md.
import { createElement as h, useEffect, useRef, useState } from 'react'
import { t } from './i18n.js'
import { Dialog } from './ui/dialog.js'

// The fork endpoints are named here, in the lazy About chunk, rather than as
// named actions in the eager team-core module (eager JS budget).
const forkCall = (actions, endpoint, payload) => (typeof actions?.hostCall === 'function'
  ? actions.hostCall(endpoint, payload)
  : Promise.resolve(null))

function hintOf(state) {
  if (state === null) return t('Checking for updates…')
  if (state.phase === 'upgrading') return t('Upgrading the container… this page reconnects when it is back.')
  const last = state.lastResult
  if (last?.outcome === 'rolled-back') {
    return t('The last upgrade failed and was rolled back: {reason}', { reason: String(last.reason ?? '') })
  }
  if (state.error) return t('Could not check for updates.')
  if (state.available) return t('DS Bot {version} is available', { version: state.latest })
  if (state.latest) return t('Up to date')
  return null
}

export function DockerUpgradeRow({ actions, run, Row }) {
  const [state, setState] = useState(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const timer = useRef(null)
  const refresh = fresh => forkCall(actions, 'docker-update-check', { fresh: fresh === true })
    .then(value => { if (value) setState(previous => ({ ...value, phase: previous?.phase })); return value })
    .catch(() => null)
  useEffect(() => {
    void refresh(false)
    return () => { if (timer.current) clearInterval(timer.current) }
  }, [])
  if (typeof actions?.hostCall !== 'function') return null

  const check = () => {
    setBusy(true)
    void run(refresh(true)).then(() => setBusy(false))
  }
  const upgrade = () => {
    setConfirming(false)
    setBusy(true)
    void run(forkCall(actions, 'docker-self-upgrade')).then((done) => {
      setBusy(false)
      if (!done) return
      setState(previous => ({ ...previous, phase: 'upgrading' }))
      // The container restarts under us; poll until the new version answers.
      const before = state?.current
      let tries = 0
      timer.current = setInterval(() => {
        tries += 1
        void refresh(true).then((value) => {
          if ((value && value.current !== before) || tries > 60) {
            clearInterval(timer.current)
            setState(previous => ({ ...previous, phase: undefined }))
          }
        })
      }, 5000)
    })
  }

  const available = state?.available === true
  const canUpgrade = available && state?.dockerAvailable === true && state?.phase !== 'upgrading'
  const control = canUpgrade
    ? h('button', { type: 'button', className: 'bt-fb-primary', disabled: busy, onClick: () => setConfirming(true) }, t('Upgrade container'))
    : h('button', {
        type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy || state?.phase === 'upgrading',
        'aria-busy': busy || undefined, onClick: check,
      }, busy ? t('Checking…') : t('Check for updates'))
  const sockHint = state !== null && state.dockerAvailable !== true
    ? h('span', { className: 'bt-set-hint' },
        t('Container self-upgrade needs /var/run/docker.sock mounted into this container. See docker/SELF-UPGRADE.md.'))
    : null
  return h(Row, { label: t('Docker image'), hint: hintOf(state) },
    control,
    state?.releaseUrl && available
      ? h('a', { className: 'bt-soft bt-soft-sm bt-about-link', href: state.releaseUrl, target: '_blank', rel: 'noopener noreferrer' }, t("What's new"))
      : null,
    sockHint,
    confirming
      ? h(Dialog, {
          variant: 'modal',
          label: t('Upgrade the DS Bot container?'),
          onClose: () => setConfirming(false),
        },
        h('div', { className: 'bt-docker-upgrade-confirm' },
          h('h2', null, t('Upgrade the DS Bot container?')),
          h('p', null, t('The container restarts on the newest fork image ({image}). Your data volumes are kept. If the new container does not come up healthy, the upgrade rolls back to the current container automatically.', { image: state?.image ?? '' })),
          h('p', null, t('Anyone who can reach this page can trigger this upgrade, but only to that fixed image. Keep DS Bot on a trusted network.')),
          h('div', { className: 'bt-docker-upgrade-actions' },
            h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => setConfirming(false) }, t('Cancel')),
            h('button', { type: 'button', className: 'bt-fb-primary', onClick: upgrade }, t('Upgrade container')))))
      : null)
}

// Fork no-auth switch (Docker image and desktop app): default on —
// anyone who can reach the port is the owner. Turning it off restores
// DSH's token login; the change applies immediately (the gate reads the
// persisted setting per request) and survives restarts.
export function NoAuthRow({ actions, run, Row, Switch }) {
  const [state, setState] = useState(null)
  useEffect(() => {
    let live = true
    forkCall(actions, 'docker-no-auth').then(value => { if (live && value) setState(value) }).catch(() => {})
    return () => { live = false }
  }, [])
  if (state?.applicable !== true || !Switch) return null
  return h(Row, {
    label: t('No-login access'),
    hint: t('On: anyone who can reach this port is the owner, no token needed. Keep DS Bot on a trusted network and never expose it to the public internet. Off: the original token login applies. Takes effect immediately.'),
  }, h(Switch, {
    label: t('No-login access'),
    on: state.enabled === true,
    onChange: on => run(forkCall(actions, 'docker-no-auth-set', { enabled: on === true })).then(done => {
      if (done) setState(previous => ({ ...previous, enabled: on }))
    }),
  }))
}

// The LAN + no-login combination is the dangerous one: on the LAN anyone
// reaching the port is the owner, and no-login defaults on — so the
// warning shows whenever LAN exposure is on, and the off-state hint says
// so too. The combination is never silent.
export const webAccessWarning = state => state?.lan === true

export function WebAccessRows({ actions, run, Row, Switch }) {
  const [state, setState] = useState(null)
  const [confirmLan, setConfirmLan] = useState(false)
  const [port, setPort] = useState('')
  const [portError, setPortError] = useState(false)
  useEffect(() => {
    let live = true
    forkCall(actions, 'web-access').then(value => {
      if (live && value) { setState(value); setPort(String(value.port ?? 3080)) }
    }).catch(() => {})
    return () => { live = false }
  }, [])
  if (state?.applicable !== true || !Switch) return null
  const apply = next => run(forkCall(actions, 'web-access-set', { port: state.port, ...next })).then(done => {
    if (done) setState(previous => ({ ...previous, ...next }))
  })
  const savePort = () => {
    const value = Number(port)
    if (!Number.isInteger(value) || value < 1024 || value > 65535) { setPortError(true); return }
    setPortError(false)
    apply({ web: state.web === true, lan: state.lan === true, confirmLan: true, port: value })
  }
  return [
    h(Row, {
      key: 'web-access',
      label: t('Web access'),
      hint: t('Serve the Web UI on this computer at port {port} so a browser can open it. Applies after restarting the desktop app.', { port: state.port }),
    },
      h('span', { className: 'bt-set-hint' },
        h('input', {
          type: 'number', min: 1024, max: 65535, value: port, 'aria-label': t('Web access port'),
          style: { width: 76 }, onChange: e => setPort(e.target.value),
        }),
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: savePort }, t('Save port')),
        portError ? h('span', { role: 'alert' }, t('Port must be a whole number from 1024 to 65535')) : null),
      h(Switch, {
        label: t('Web access'),
        on: state.web === true,
        onChange: on => apply({ web: on, lan: on ? state.lan === true : false, confirmLan }),
      })),
    h(Row, {
      key: 'lan-access',
      label: t('LAN access'),
      hint: webAccessWarning(state)
        ? t('Warning: anyone on your LAN can open the login page. If no-login access is also on, anyone on the LAN is the owner. Never expose this port to the public internet.')
        : t('Also serve the Web UI on your LAN address. With no-login access on (the default), anyone on your LAN is the owner. Applies after restarting the desktop app.'),
    },
      state.lan !== true
        ? h('label', { className: 'bt-set-hint' },
            h('input', { type: 'checkbox', checked: confirmLan, onChange: e => setConfirmLan(e.target.checked) }),
            t('I understand this exposes DS Bot to my LAN'))
        : null,
      h(Switch, {
        label: t('LAN access'),
        on: state.lan === true,
        disabled: state.web !== true || (state.lan !== true && !confirmLan),
        onChange: on => apply({ web: true, lan: on, confirmLan }),
      })),
  ]
}

export const DOCKER_UPGRADE_CSS = `
.bt-docker-upgrade-confirm{display:flex;flex-direction:column;gap:10px;padding:18px;max-width:440px}
.bt-docker-upgrade-confirm h2{margin:0;font-size:15px;line-height:20px;font-weight:600}
.bt-docker-upgrade-confirm p{margin:0;font-size:13px;line-height:18px;color:var(--bt-ink-2)}
.bt-docker-upgrade-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:4px}
`
