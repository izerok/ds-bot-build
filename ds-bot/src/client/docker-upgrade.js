// Settings → About → Docker image row (fork build): shows the fork release
// version check and, when the Docker socket is mounted, a one-click container
// self-upgrade with automatic rollback. See docker/SELF-UPGRADE.md.
import { createElement as h, useEffect, useRef, useState } from 'react'
import { t } from './i18n.js'
import { Dialog } from './ui/dialog.js'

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
  const refresh = fresh => (typeof actions.dockerUpdateCheck === 'function'
    ? actions.dockerUpdateCheck(fresh)
    : Promise.resolve(null))
    .then(value => { if (value) setState(previous => ({ ...value, phase: previous?.phase })); return value })
    .catch(() => null)
  useEffect(() => {
    void refresh(false)
    return () => { if (timer.current) clearInterval(timer.current) }
  }, [])
  if (typeof actions.dockerUpdateCheck !== 'function') return null

  const check = () => {
    setBusy(true)
    void run(refresh(true)).then(() => setBusy(false))
  }
  const upgrade = () => {
    setConfirming(false)
    setBusy(true)
    void run(actions.dockerSelfUpgrade()).then((done) => {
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

export const DOCKER_UPGRADE_CSS = `
.bt-docker-upgrade-confirm{display:flex;flex-direction:column;gap:10px;padding:18px;max-width:440px}
.bt-docker-upgrade-confirm h2{margin:0;font-size:15px;line-height:20px;font-weight:600}
.bt-docker-upgrade-confirm p{margin:0;font-size:13px;line-height:18px;color:var(--bt-ink-2)}
.bt-docker-upgrade-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:4px}
`
