# Testing & CI

The source of truth for end-to-end coverage is [`docs/testing/e2e-matrix.md`](testing/e2e-matrix.md).
It defines the scenario × flow matrix, the harness/command for each scenario, and which CI jobs are
required vs non-required.

## What runs in CI

| Job (required check name) | Required? | Scope |
|---|---|---|
| `Frontend Lint, Typecheck, Unit Tests & Build` | Yes | version record check, ESLint, `tsc --noEmit`, Vitest (incl. the CI-workflow guard), standalone bundle build |
| `Rust Workspace Check & SQLCipher Tests` | Yes | fmt, clippy, `cargo check`, `cargo test --workspace`, architecture tests |
| `Playwright E2E Compose (Desktop & Mobile)` | Yes | compose stack + `apps/web/e2e/*.spec.ts` against the real API on Desktop + Mobile viewports |
| `Playwright E2E Standalone Suites (Desktop & Mobile)` | Yes | every `e2e/*.spec.ts` against the standalone bundle on Desktop + Mobile viewports |
| `Container Build (Single Image)` | Yes | `docker build` (single image + `api-runtime` server target) |
| `Android APK` (mobile) | No (not a required check yet) | `.github/workflows/mobile.yml` builds a signed APK/AAB on `ubuntu-latest` |
| `iOS simulator build` (mobile) | No (not a required check yet) | `.github/workflows/mobile.yml` builds the simulator `.app` on `macos-15` |
| `Tauri Desktop E2E Smoke` | No (planned, smoke-first) | Native desktop shell smoke via `tauri-driver` (WebDriver); see matrix/harness docs |
| `Tauri Mobile E2E Smoke (Android)` | No (planned, smoke-first) | Native mobile smoke via Maestro on Android emulator; see matrix/harness docs |

The frontend job starts with `pnpm run version:check`: every derived manifest must agree with the
root `VERSION` record (see [docs/versioning.md](versioning.md)) before anything is built.

## Real feature E2E suites (standalone webapp-only)

`e2e-standalone` runs `pnpm run test:e2e`, the root Playwright project (`playwright.config.ts`,
`testDir: './e2e'`) on both the `Desktop` (1280x800) and `Mobile` (390x844, touch) projects:

- `e2e/analytics.spec.ts` — analytics suite, drill-down, saved views, light/dark (#3)
- `e2e/appearance.spec.ts` — appearance/theming controls
- `e2e/branding.spec.ts` — theme-aware logo/wordmark and zero horizontal overflow (#10)
- `e2e/currency-exchange-rates.spec.ts` — FX rate cache/reload behavior
- `e2e/envelope-budgeting.spec.ts` — envelope/zero-based budgeting and Add Income (TR-44, #13)
- `e2e/import-export.spec.ts` — deterministic export/import round-trip
- `e2e/settings.spec.ts` — settings persistence smoke across reload
- `e2e/standalone-demo-data.spec.ts` — demo data clear/reset (#4)
- `e2e/transactions.spec.ts` — transaction create/edit/delete/filter
- `e2e/version.spec.ts` — the standalone About panel reports the exact `VERSION.client` and
  `Server: not connected`, and fails if `/version` is ever requested (#50)

A new `e2e/*.spec.ts` is picked up automatically on both projects; no workflow edit is needed.
`apps/web/src/platform/ci/__tests__/e2eWorkflow.test.ts` fails if the job stops running the whole
suite (spec path, `--grep`, `--project`, `continue-on-error`), if the root config stops
discovering `e2e/`, or if the standalone artifact stops being reused.

## Compose E2E suites (webapp + server)

The compose job runs `pnpm --filter kanegrowth-web run test:e2e` (`apps/web/playwright.config.ts`,
`testDir: './apps/web/e2e'`) on both the `Desktop` (1280x800) and `Mobile` (390x844, touch)
projects against the real compose stack (`PLAYWRIGHT_BASE_URL=http://localhost:8080`):

- `apps/web/e2e/auth-sync.spec.ts` — register/login/session restore via reload/logout
- `apps/web/e2e/notifications.spec.ts` — notification center + preferences
- `apps/web/e2e/offline-grant.spec.ts` — deterministic offline-grant issuance on register/login (test keypair fixture)
- `apps/web/e2e/receipts-documents.spec.ts` — receipt upload/attach/delete against the real API
- `apps/web/e2e/sync.spec.ts` — authenticated sync flow against the real API
- `apps/web/e2e/version.spec.ts` — About + `/version` match the built VERSION pair
- `apps/web/e2e/workspaces.spec.ts` — create/switch workspace, selection survives reload

The required list is matrix/guard-driven (`apps/web/src/platform/ci/__tests__/e2eWorkflow.test.ts`):
adding a compose spec means updating the matrix and the guard.

## API integration suites (Rust)

`cargo test --workspace` spawns the real `kanegrowth-api` binary per test against its own SQLite
file and receipts directory, then drives it over HTTP:

- `crates/kanegrowth-api/tests/receipts.rs` — issue #25 receipt upload/download/attach/detach/delete,
  workspace isolation, the 409-while-referenced conflict and the size/type verdicts
  (`cargo test -p kanegrowth-api --test receipts`). See [docs/receipts.md](receipts.md).
- `crates/kanegrowth-api/tests/migrations.rs` — migration versions and the tables each one creates.
- `crates/kanegrowth-api/tests/arch_boundaries.rs` — no SQL in `main.rs`, no DB/HTTP deps in the
  domain modules.

## Determinism

- The bundle under test is the artifact built once by the `frontend` job
  (`standalone-frontend-dist`); it is never rebuilt inside the E2E job.
- The standalone suite talks only to `http://127.0.0.1:4173` (`vite preview`). `e2e/analytics.spec.ts`
  fails on any non-localhost request and `e2e/branding.spec.ts` fails on any failed request.
- Compose e2e runs against the real compose stack (`PLAYWRIGHT_BASE_URL=http://localhost:8080`);
  test data is created through the real API with unique suffixes and isolated per test (fresh
  user/workspace), not shared mutable fixtures.
- `CI=true` enables `forbidOnly` and `workers: 1`; the demo dataset is seeded locally
  (OPFS/localStorage), so no external service, fixture server or container is involved for
  standalone specs.
- Runtime is 21.8 s with 4 workers and 50.5 s with `--workers=1`; no sharding is needed — revisit
  if the job approaches 15 minutes.

## Required status checks (branch protection)

Repository settings → Branches → `main` → *Require status checks to pass before merging*:

- `Playwright E2E Compose (Desktop & Mobile)`
- `Playwright E2E Standalone Suites (Desktop & Mobile)`

Both are emitted by `.github/workflows/ci.yml` on every `pull_request` targeting `main`,
`phase/*` or `feature/*`. There is no auto-tag job anymore (issue #50): releases are
component-scoped `client-v*` / `server-v*` tags, and a red E2E suite still blocks the merge.

Non-required (smoke-first, not branch-protection gates until promoted): `Tauri Desktop E2E Smoke`,
`Tauri Desktop E2E Smoke (Server)`, `Tauri Mobile E2E Smoke (Android)`, `Tauri Mobile E2E Smoke
(Android, Server)`. See the matrix for harness decisions and promotion criteria.

## Version-paired e2e

The compose job builds the whole stack from one commit and `apps/web/e2e/version.spec.ts`
asserts the pair at runtime: the About panel's client version, the `/version` server version and
the contract window all match the root `VERSION` record. Locally (or to prove the same-commit
pairing without the full suite) run:

```bash
bash apps/web/scripts/test-version-compose.sh
```

The script supports Docker or Podman for the local compose e2e path. It prefers Docker when the
Docker daemon is usable (`docker info` succeeds), falls back to Podman when Docker is unavailable
but `podman compose` is usable, and fails with a clear message when neither is usable. Set
`CONTAINER_ENGINE=docker|podman` to override auto-detection explicitly (for example
`CONTAINER_ENGINE=podman bash apps/web/scripts/test-version-compose.sh`).

The script builds both sides with the test keypair and matching `KG_BUILD_COMMIT`/`KG_BUILD_TIME`,
waits for health, runs only `apps/web/e2e/version.spec.ts`, and tears down its own compose
project. The standalone equivalent (`pnpm exec playwright test e2e/version.spec.ts
--project=Desktop --project=Mobile` after `pnpm run build`) asserts `Server: not connected` and
that no `/version` request ever leaves the app.

## Quality gate contract for e2e-focused changes (CodeLoop)

- `--list` is discovery-only. It confirms scope/selection but does not satisfy e2e
  execution evidence for an e2e-focused change.
- E2e-focused plans/gates must run the declared Playwright e2e command(s) (actual spec execution)
  for the affected scope, or the script that runs them. Do not mark an e2e-focused gate green on
  `--list` output alone.
- If execution is environment-blocked, record an explicit blocked-skip reason with evidence (the
  command that failed and/or the missing dependency, e.g. no usable container engine or missing
  browser/runtime dependency). A blocked skip is not a silent green pass.
- Gate/review stages must be dispatched via the named gate/reviewer subagent so dispatch metadata is
  recorded. A manual `codeloop` CLI transition is not a substitute for gate/review execution.
  Dispatch metadata consistency is a codeloop-runtime responsibility; this repo contract requires
  dispatch and forbids manual substitution.

## Running locally

```bash
corepack enable pnpm
pnpm install
pnpm exec playwright install chromium

pnpm run build          # standalone bundle -> dist/frontend
pnpm run test:e2e       # all e2e/*.spec.ts, Desktop + Mobile

# single suite
pnpm exec playwright test e2e/envelope-budgeting.spec.ts
```
