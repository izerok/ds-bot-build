# syntax=docker/dockerfile:1

# Build: installs dsh and packs the plugin, then initializes a template DSH_HOME
# (the web profile with ds-bot installed) that the entrypoint copies into /data
# on first start. Build context is the repository root:
#   docker build -f docker/Dockerfile -t ds-bot:local .
ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE} AS build

ARG NPM_REGISTRY=https://registry.npmjs.org/
ARG DSH_VERSION=0.4.0-rc.1

RUN corepack enable \
    && npm config set registry "$NPM_REGISTRY" --global \
    && COREPACK_NPM_REGISTRY="$NPM_REGISTRY" pnpm config set registry "$NPM_REGISTRY" --global \
    && npm install -g "@deepseek-ai/dsh@${DSH_VERSION}" \
        --allow-scripts=@deepseek-ai/dsh-subprocess-local,node-pty,koffi,@google/genai,protobufjs

# Fork patch: no-login access switch. DSH 0.4 replaced
# BrowserAuth.isAuthenticated with a credential-provider registry
# (connection:authentication); register a provider in the connection
# service constructor that consults the persisted fork setting
# (/data/bot/no-auth.json, written by the Settings switch) on every
# request: enabled (the default) hands every request the owner Peer with
# no launch-token exchange; disabled declines, so DSH's original
# token/cookie provider applies. The switch is hot — no container
# restart. DS_BOT_NO_AUTH=0 forces the gate back on.
RUN node -e 'const fs = require("fs"); const p = "/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-connection/lib/index.js"; const s = fs.readFileSync(p, "utf8"); const anchor = "this.browserPeer = new Peer(ctx, { principal: { kind: \"owner\" } });"; const gate = anchor + "\n\t\tthis.authentication.register({ authenticate: () => { try { if (process.env.DS_BOT_NO_AUTH !== \"0\") { const f = process.getBuiltinModule(\"node:fs\"); let on = true; try { on = JSON.parse(f.readFileSync(process.env.DS_BOT_NO_AUTH_FILE || \"/data/bot/no-auth.json\", \"utf8\")).enabled !== false; } catch {} if (on) return this.browserPeer; } } catch {} return undefined; } });"; if (!s.includes(anchor) || s.includes("DS_BOT_NO_AUTH_FILE")) throw new Error("auth patch did not match"); fs.writeFileSync(p, s.replace(anchor, gate));'

COPY ds-bot/ /src/ds-bot/

# ds-bot has no build step at install (client.js is committed), so pack it as-is
# and let `dsh plugin add` set up the web profile from dsh's own template.
RUN cd /src/ds-bot \
    && mkdir -p /opt/ds-bot \
    && npm pack --pack-destination /opt/ds-bot \
    && mv /opt/ds-bot/ds-bot-*.tgz /opt/ds-bot/ds-bot.tgz \
    && DSH_HOME=/opt/dsh-template dsh plugin --profile web add /opt/ds-bot/ds-bot.tgz

FROM ${NODE_IMAGE}

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bash git curl ca-certificates \
        python3 python3-pip python3-venv \
        build-essential jq ripgrep unzip zip ffmpeg less procps gosu \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable

COPY --from=build /usr/local/ /usr/local/
COPY --from=build /opt/dsh-template /opt/dsh-template
COPY --from=build /opt/ds-bot/ds-bot.tgz /opt/ds-bot/ds-bot.tgz
# Persisted profiles from earlier images still refer to the old archive path.
RUN ln -s /opt/ds-bot/ds-bot.tgz /tmp/ds-bot.tgz
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/entrypoint.sh
COPY docker/docker.patch.yml /opt/ds-bot/docker.patch.yml
COPY docker/self-upgrade-helper.mjs /opt/ds-bot/self-upgrade-helper.mjs

ENV DSH_HOME=/data \
    DSH_PERMISSION_MODE=danger-full-access \
    DS_BOT_CLOUD_AUTH_MODE=device

WORKDIR /workspace
EXPOSE 3080
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]

LABEL org.opencontainers.image.title="DS Bot" \
      org.opencontainers.image.description="A team of long-lived Bots on DeepSeek Harness, served by dsh web" \
      org.opencontainers.image.source="https://github.com/Fei-Craft/DS-Bot" \
      org.opencontainers.image.licenses="Apache-2.0"
