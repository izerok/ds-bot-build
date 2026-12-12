# syntax=docker/dockerfile:1

# DS Bot Relay Server image (fork-only; upstream ships no relay image).
# The Relay Server forwards encrypted phone<->computer frames and cannot
# read them. It speaks plain ws:// on port 8787 — put it behind a TLS
# proxy and give phones the wss:// address. It also serves the
# browser-remote web app at /web/ (built from mobile/ in stage 1).
# Build context is the repository root:
#   docker build -f docker/relay/Dockerfile -t ds-bot-relay:local .
# Runtime env (see link/README.md for the full table):
#   PORT=8787, DSBOT_LINK_DATA=/data/devices.json,
#   DSBOT_LINK_WEB_DIR=/opt/relay/web, DSBOT_LINK_AUTH_MODE=off (default)

# Stage 1: build the browser-remote web app (mobile/ Expo export).
# mobile/app.config.js reads ../ds-bot/package.json for the version, and
# the app imports shared code from ../link, so all three are copied in.
FROM node:24-bookworm-slim AS web
WORKDIR /src
COPY ds-bot/package.json ./ds-bot/package.json
# Metro (mobile/metro.config.js) lists ../ds-bot/src/client and
# ../ds-bot/src/shared as watch folders and stats them at startup, so
# they must exist in the build context even though only package.json's
# version is read by app.config.js.
COPY ds-bot/src/client ./ds-bot/src/client
COPY ds-bot/src/shared ./ds-bot/src/shared
COPY ds-bot/src/deep-view ./ds-bot/src/deep-view
COPY link/package.json link/package-lock.json ./link/
COPY mobile/package.json mobile/package-lock.json ./mobile/
RUN npm ci --no-fund --no-audit --prefix link \
    && npm ci --no-fund --no-audit --prefix mobile
COPY link/ ./link/
COPY mobile/ ./mobile/
RUN cd mobile && npm run export:web
# Output: mobile/dist (served at /web/ by the Relay Server).

# Stage 2: the Relay Server's production dependencies.
# Node 24 runs the server's .ts sources directly (node server/main.ts),
# so no TypeScript build step is needed at runtime.
FROM node:24-bookworm-slim AS deps
WORKDIR /src
COPY link/ ./link/
RUN npm ci --omit=dev --no-fund --no-audit --prefix link

# Stage 3: runtime.
FROM node:24-bookworm-slim
RUN mkdir -p /data && chown node:node /data
COPY --from=deps --chown=node:node /src/link/server /opt/relay/link/server
COPY --from=deps --chown=node:node /src/link/src /opt/relay/link/src
COPY --from=deps --chown=node:node /src/link/package.json /opt/relay/link/package.json
COPY --from=deps --chown=node:node /src/link/node_modules /opt/relay/link/node_modules
COPY --from=web --chown=node:node /src/mobile/dist /opt/relay/web
WORKDIR /opt/relay/link
ENV HOST=0.0.0.0 \
    PORT=8787 \
    DSBOT_LINK_DATA=/data/devices.json \
    DSBOT_LINK_WEB_DIR=/opt/relay/web \
    DSBOT_LINK_AUTH_MODE=off
VOLUME ["/data"]
EXPOSE 8787
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["node", "server/main.ts"]
LABEL org.opencontainers.image.title="DS Bot Relay Server" \
      org.opencontainers.image.description="Relay Server between the DS Bot phone app (or browser remote) and the computer; forwards encrypted frames only" \
      org.opencontainers.image.source="https://github.com/Fei-Craft/DS-Bot" \
      org.opencontainers.image.licenses="Apache-2.0"
