# Docker self-upgrade (fork build)

Settings → About → **Docker image** checks the fork releases
(`izerok/ds-bot-build`) for a newer build and can upgrade this container in
place, with automatic rollback if the new container does not come up healthy.

## Enable it

Mount the Docker socket into the DS Bot container:

```yaml
services:
  ds-bot:
    image: ghcr.io/izerok/ds-bot:latest
    ports:
      - "13080:3080"
    environment:
      DEEPSEEK_API_KEY: "..."
      DSH_TRUSTED_HOST: "localhost,127.0.0.1"
    volumes:
      - ./data:/data
      - ./workspace:/workspace
      - /var/run/docker.sock:/var/run/docker.sock   # enables self-upgrade
    restart: unless-stopped
```

Without the socket mount the About page still shows the version check, but
the upgrade button stays disabled with a hint. The first upgrade onto an
image that contains this feature is manual (`docker compose pull && docker
compose up -d`); self-upgrade works from then on. Do not set a custom
`hostname:` on the container — the host finds its own container by hostname
(or set `DS_BOT_CONTAINER_NAME` to the container name).

## How it works

1. **Check** — the host compares its own version with the newest
   `v<version>-fork.N` release of `izerok/ds-bot-build` (cached 10 minutes).
2. **Upgrade** — on confirmation the host spawns a throwaway helper
   container from the same image (`docker/self-upgrade-helper.mjs`, Docker
   socket mounted, joined to the container's network). The target image is
   the fixed constant `ghcr.io/izerok/ds-bot:latest`; the endpoint never
   accepts an image name from a request.
3. The helper **pulls first** — a pull failure changes nothing. Then it
   stops the old container, renames it to `<name>-rollback-<timestamp>`
   (kept, not deleted), creates the new container cloned from the old one's
   inspected config (env, mounts, ports, labels, restart policy, networks),
   starts it, and health-probes its HTTP port for up to 120 seconds.
4. **Success** — the rollback container is removed (its image stays, so a
   manual recovery is still possible).
5. **Any failure** after the old container stopped (create/start error,
   container exit, health timeout) — the helper stops and removes the new
   container, renames the old one back, starts it, and verifies it answers
   HTTP again before reporting the rollback.
6. The outcome (`success` / `rolled-back` / `failed`, reason, timestamps) is
   written to `/data/bot/docker-self-upgrade.json` and shown on the About
   page after the restart. Data volumes are never touched.

The relay image (`ghcr.io/izerok/ds-bot-relay`) is not upgraded by this
feature; update it with `docker compose pull` as usual.

## Security

- Mounting `/var/run/docker.sock` gives the container root-equivalent
  control over the host's Docker. Only do it on a host you trust.
- This fork image runs **without a login gate** (see the release notes):
  anyone who can reach the DS Bot port can open the About page and trigger
  an upgrade — but only to the fixed image above, never to an arbitrary
  one. Keep DS Bot on a trusted network (LAN / VPN / authenticated reverse
  proxy); do not expose it directly to the internet.
- The upgrade endpoints refuse remote (relay/phone) callers; they only
  answer the local web UI.
