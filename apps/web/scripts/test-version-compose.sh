#!/usr/bin/env bash
# Issue #50 (AC7, AC12): build the full compose stack (client AND server) from ONE commit with
# matching build metadata, wait for health, run only the version-paired Playwright spec, then
# tear down its own compose project. Publication is component-scoped, but the e2e pairing is
# not: both sides are always built here, even when only one component is being released.
set -euo pipefail

engine=""

resolve_container_engine() {
    local requested="${CONTAINER_ENGINE:-}"
    if [ -n "$requested" ]; then
        if ! command -v "$requested" >/dev/null 2>&1; then
            echo "No usable container engine found. CONTAINER_ENGINE='$requested' is not available on PATH. Set CONTAINER_ENGINE=docker|podman to a usable engine." >&2
            return 1
        fi
        if ! "$requested" compose version >/dev/null 2>&1; then
            echo "No usable container engine found. CONTAINER_ENGINE='$requested' does not support 'compose version'. Set CONTAINER_ENGINE=docker|podman to a usable engine." >&2
            return 1
        fi
        engine="$requested"
        return 0
    fi

    if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
        engine="docker"
        return 0
    fi

    if command -v podman >/dev/null 2>&1 && podman compose version >/dev/null 2>&1; then
        engine="podman"
        return 0
    fi

    echo "No usable container engine found. Tried 'docker info' and 'podman compose version'. Set CONTAINER_ENGINE=docker|podman to select a usable container engine." >&2
    return 1
}

compose() {
    "${engine}" compose "$@"
}

# Test seam: resolve and print the selected engine without running the compose stack.
if [ "${KANEGROWTH_COMPOSE_ENGINE_ONLY:-}" = "1" ]; then
    resolve_container_engine
    printf '%s\n' "$engine"
    exit 0
fi

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$repo_root"

project="kanegrowth-version-e2e"

resolve_container_engine

cleanup() {
    if [ -n "${engine:-}" ]; then
        compose -p "$project" down -v --remove-orphans >/dev/null 2>&1 || true
    fi
}
trap cleanup EXIT

# Same-commit metadata for both sides. The client's Vite build reports these as release channel
# metadata (KG_BUILD_CHANNEL defaults to release for a production build); the API build script
# bakes them into the binary.
KG_BUILD_COMMIT="$(git rev-parse --short HEAD)"
KG_BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export KG_BUILD_COMMIT KG_BUILD_TIME

VITE_OFFLINE_GRANT_PUBLIC_KEY="$(python3 -c 'import json;print(json.load(open("shared/fixtures/contract/offline-grant-test-keypair.json"))["publicKey"])')"
export VITE_OFFLINE_GRANT_PUBLIC_KEY
KANEGROWTH_OFFLINE_GRANT_PRIVATE_KEY="$(python3 -c 'import json;print(json.load(open("shared/fixtures/contract/offline-grant-test-keypair.json"))["privateKey"])')"
export KANEGROWTH_OFFLINE_GRANT_PRIVATE_KEY

compose -p "$project" up -d --build

for _ in $(seq 1 60); do
    if curl -fsS http://localhost:8080/health >/dev/null 2>&1; then
        break
    fi
    sleep 2
done
curl -fsS http://localhost:8080/health >/dev/null

# The apps/web Playwright project drives the compose stack through the same origin.
PLAYWRIGHT_BASE_URL=http://localhost:8080 pnpm --filter kanegrowth-web run test:e2e version.spec.ts
