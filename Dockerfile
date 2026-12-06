# Single-container KaneGrowth: frontend (nginx) + self-hosted backend (Axum) on :8080.
# nginx serves the built SPA and reverse-proxies /api + /health to the in-container backend.

# ---------- Stage 1: build frontend ----------
FROM node:22-alpine AS frontend-build
WORKDIR /app

# Issue #83: one pnpm workspace, one lockfile. Corepack reads the `packageManager` pin from the
# root package.json, so the Docker build installs the same pnpm version as local and CI.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json ./apps/web/
RUN corepack enable && corepack install \
    && pnpm --filter kanegrowth-web install --frozen-lockfile

# Issue #50: the root VERSION record rides along so the build can stamp the client metadata.
COPY VERSION ./VERSION
COPY apps/web ./apps/web
COPY shared ./shared

ARG VITE_LOCAL_FIRST=true
ARG VITE_STANDALONE_LOCAL=false
ARG VITE_API_ORIGIN=
ARG VITE_API_URL=/api/v1
# Public half of the ES256 offline-grant keypair (issue #18). Baked into the SPA bundle so the
# deployed client can verify the server-signed grant it receives; never the private half.
ARG VITE_OFFLINE_GRANT_PUBLIC_KEY=
# Issue #50: build stamping. CI/compose pass the real values; a bare `docker build` without git
# honestly reports commit "unknown" instead of guessing. The channel is release unless a debug
# wrapper overrides it.
ARG KG_BUILD_CHANNEL=release
ARG KG_BUILD_COMMIT=unknown
ARG KG_BUILD_TIME=
ENV VITE_LOCAL_FIRST=$VITE_LOCAL_FIRST \
    VITE_STANDALONE_LOCAL=$VITE_STANDALONE_LOCAL \
    VITE_API_ORIGIN=$VITE_API_ORIGIN \
    VITE_API_URL=$VITE_API_URL \
    VITE_OFFLINE_GRANT_PUBLIC_KEY="$VITE_OFFLINE_GRANT_PUBLIC_KEY" \
    KG_BUILD_CHANNEL=$KG_BUILD_CHANNEL \
    KG_BUILD_COMMIT=$KG_BUILD_COMMIT \
    KG_BUILD_TIME=$KG_BUILD_TIME

RUN pnpm --filter kanegrowth-web run build

# ---------- Stage 2: build backend (static musl for Alpine runtime) ----------
FROM rust:1-slim AS backend-build
RUN apt-get update && apt-get install -y --no-install-recommends musl-tools && rm -rf /var/lib/apt/lists/*
RUN rustup target add x86_64-unknown-linux-musl
WORKDIR /app

# Issue #50: the API build script validates the root VERSION record against the crate version.
COPY VERSION ./VERSION
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY apps/web/src-tauri ./apps/web/src-tauri
COPY apps/web/src/platform/db/migrations ./apps/web/src/platform/db/migrations

# Issue #50: the server binary carries its commit and build time; git is only a local fallback
# and is never a Docker requirement.
ARG KG_BUILD_COMMIT=unknown
ARG KG_BUILD_TIME=
ENV KG_BUILD_COMMIT=$KG_BUILD_COMMIT \
    KG_BUILD_TIME=$KG_BUILD_TIME

RUN cargo build -p kanegrowth-api --release --target x86_64-unknown-linux-musl

# ---------- Stage 3: runtime ----------
FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime
LABEL org.opencontainers.image.title="KaneGrowth" \
      org.opencontainers.image.description="KaneGrowth — self-hosted personal finance (web + sync server)." \
      org.opencontainers.image.source="https://github.com/ajxcodes/kanegrowth" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later"

USER root
# backend runtime deps
RUN apk add --no-cache ca-certificates curl tini
# backend binary
COPY --from=backend-build /app/target/x86_64-unknown-linux-musl/release/kanegrowth-api /usr/local/bin/kanegrowth-api
# frontend static
COPY --from=frontend-build /app/dist/frontend /usr/share/nginx/html
# nginx config + entrypoint
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
# persistent data dir writable by nginx user
RUN mkdir -p /data && chown -R nginx:nginx /data

ENV KANEGROWTH_BIND=127.0.0.1:5000 \
    KANEGROWTH_DB_PATH=/data/kanegrowth.db \
    KANEGROWTH_JWT_SECRET=change-me-in-production \
    KANEGROWTH_CORS_ORIGINS=http://localhost:8080

EXPOSE 8080

HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=5 \
    CMD curl -sf http://127.0.0.1:8080/health || exit 1

ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]

# ---------- Stage 4: binary-only API runtime (server-only publication, issue #50) ----------
# `server-release.yml` pushes this target to GHCR as ghcr.io/ajxcodes/kanegrowth-api:<server>.
# It contains only the API binary - no nginx, no SPA - so a server release can be published
# without republishing any client artifact. Run with the KANEGROWTH_* variables documented in
# docs/versioning.md; `/health` and `/version` are served on the bind address.
FROM alpine:3.20 AS api-runtime
LABEL org.opencontainers.image.title="KaneGrowth API" \
      org.opencontainers.image.description="KaneGrowth self-hosted API & sync server (binary-only image)." \
      org.opencontainers.image.source="https://github.com/ajxcodes/kanegrowth" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later"
RUN apk add --no-cache ca-certificates curl tini
COPY --from=backend-build /app/target/x86_64-unknown-linux-musl/release/kanegrowth-api /usr/local/bin/kanegrowth-api
RUN mkdir -p /data
ENV KANEGROWTH_BIND=0.0.0.0:8080 \
    KANEGROWTH_DB_PATH=/data/kanegrowth.db \
    KANEGROWTH_JWT_SECRET=change-me-in-production \
    KANEGROWTH_CORS_ORIGINS=*
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=5 \
    CMD curl -sf http://127.0.0.1:8080/health || exit 1
ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/kanegrowth-api"]
