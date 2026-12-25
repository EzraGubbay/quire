# syntax=docker/dockerfile:1.7
# Build context is the repo root. Produces a small standalone Next.js image for linux/arm64 and amd64.
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@10.18.0 --activate
WORKDIR /repo

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json apps/web/
# apps/desktop is a workspace member (Electron app, built on a Mac — never shipped in this image). Its
# manifest is copied only so `--frozen-lockfile` sees a complete workspace; `--filter web...` then installs
# only web and its deps, so Electron/electron-builder never land in the web image.
COPY apps/desktop/package.json apps/desktop/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter web...

FROM deps AS build
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# CI's "Image build (deploy parity)" job builds this stage on every PR (.github/workflows/ci.yml).
RUN pnpm --filter web build
# pdf.js loads @napi-rs/canvas at runtime by name; Next's file tracer cannot follow that, so bundle the
# package (and its platform binary) with pnpm's symlink layout intact for the runtime stage.
RUN cd /repo/node_modules && tar chf /tmp/canvas.tar $(ls -d .pnpm/@napi-rs+canvas*)
# The root @napi-rs/canvas link must point at the copy apps/web resolves (its package.json range), not at whichever
# version sorts first in .pnpm. Record that copy's path for the runtime stage.
RUN readlink -f apps/web/node_modules/@napi-rs/canvas | sed 's|^/repo/node_modules/||' > /tmp/canvas.link \
  && grep -q '^\.pnpm/@napi-rs+canvas@' /tmp/canvas.link

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/* \
  && groupadd -g 1001 quire && useradd -u 1001 -g quire -m quire \
  && mkdir -p /data/files /data/logs && chown quire:quire /data/files /data/logs
# The `claude` CLI backs the optional "Claude Subscription" generation route (claude -p, all tools disabled).
# It authenticates at runtime from CLAUDE_CODE_OAUTH_TOKEN and is inert when another provider is selected.
RUN npm install -g @anthropic-ai/claude-code@2.1.316 && npm cache clean --force
WORKDIR /app
COPY --from=build --chown=quire:quire /repo/apps/web/.next/standalone ./
COPY --from=build --chown=quire:quire /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=quire:quire /repo/apps/web/public ./apps/web/public
COPY --from=build --chown=quire:quire /repo/apps/web/drizzle ./apps/web/drizzle
COPY --from=build /tmp/canvas.tar /tmp/canvas.tar
COPY --from=build /tmp/canvas.link /tmp/canvas.link
RUN mkdir -p node_modules/@napi-rs && tar xf /tmp/canvas.tar -C node_modules && rm /tmp/canvas.tar \
  && ln -s "../$(cat /tmp/canvas.link)" node_modules/@napi-rs/canvas && rm /tmp/canvas.link \
  && test -f node_modules/@napi-rs/canvas/package.json \
  && chown -R quire:quire node_modules/@napi-rs node_modules/.pnpm
# Last, because it changes with every build. /api/health reports it, so a deploy can tell which version answers.
ARG QUIRE_VERSION=dev
ENV QUIRE_VERSION=$QUIRE_VERSION
USER quire
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD curl -fsS http://localhost:3000/api/health || exit 1
CMD ["node", "apps/web/server.js"]
