# Testing & CI

## What runs in CI

| Job (required check name) | Scope |
|---|---|
| `Frontend Lint, Typecheck, Unit Tests & Build` | version record check, ESLint, `tsc --noEmit`, Vitest (incl. the CI-workflow guard), standalone bundle build |
| `Rust Workspace Check & SQLCipher Tests` | fmt, clippy, `cargo check`, `cargo test --workspace`, architecture tests |
| `Playwright E2E (Desktop & Mobile)` | compose stack + `apps/web/e2e/*.spec.ts` against the real API |
| `Playwright E2E Standalone Suites (Desktop & Mobile)` | every `e2e/*.spec.ts` against the standalone bundle |
| `Container Build (Single Image)` | `docker build` (single image + `api-runtime` server target) |
| `Android APK` (mobile) | `.github/workflows/mobile.yml` builds a signed APK/AAB on `ubuntu-latest`; **not a required check yet** |
| `iOS simulator build` (mobile) | `.github/workflows/mobile.yml` builds the simulator `.app` on `macos-15`; **not a required check yet** |

The frontend job starts with `npm run version:check`: every derived manifest must agree with the
root `VERSION` record (see [docs/versioning.md](versioning.md)) before anything is built.

## Real feature E2E suites

`e2e-standalone` runs `npm run test:e2e`, the root Playwright project (`playwright.config.ts`,
`testDir: './e2e'`) on both the `Desktop` (1280x800) and `Mobile` (390x844, touch) projects:

- `e2e/envelope-budgeting.spec.ts` — envelope/zero-based budgeting and Add Income (TR-44, #13)
- `e2e/branding.spec.ts` — theme-aware logo/wordmark and zero horizontal overflow (#10)
- `e2e/analytics.spec.ts` — analytics suite, drill-down, saved views, light/dark (#3)
- `e2e/standalone-demo-data.spec.ts` — demo data clear/reset (#4)
- `e2e/version.spec.ts` — the standalone About panel reports the exact `VERSION.client` and
  `Server: not connected`, and fails if `/version` is ever requested (#50)

A new `e2e/*.spec.ts` is picked up automatically on both projects; no workflow edit is needed.
CSV/OFX import, recurring bills and offline relaunch smoke specs will therefore join the required
suite as they land.
`apps/web/src/platform/ci/__tests__/e2eWorkflow.test.ts` fails if the job stops running the whole
suite (spec path, `--grep`, `--project`, `continue-on-error`), if the root config stops
discovering `e2e/`, or if the standalone artifact stops being reused.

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
- The suite talks only to `http://127.0.0.1:4173` (`vite preview`). `e2e/analytics.spec.ts` fails
  on any non-localhost request and `e2e/branding.spec.ts` fails on any failed request.
- `CI=true` enables `forbidOnly` and `workers: 1`; the demo dataset is seeded locally
  (OPFS/localStorage), so no external service, fixture server or container is involved.
- Runtime is 21.8 s with 4 workers and 50.5 s with `--workers=1`; no sharding is needed — revisit
  if the job approaches 15 minutes.

## Required status checks (branch protection)

Repository settings → Branches → `main` → *Require status checks to pass before merging*:

- `Playwright E2E (Desktop & Mobile)`
- `Playwright E2E Standalone Suites (Desktop & Mobile)`

Both are emitted by `.github/workflows/ci.yml` on every `pull_request` targeting `main`,
`phase/*` or `feature/*`. There is no auto-tag job anymore (issue #50): releases are
component-scoped `client-v*` / `server-v*` tags, and a red E2E suite still blocks the merge.

## Version-paired e2e

The compose job builds the whole stack from one commit and `apps/web/e2e/version.spec.ts`
asserts the pair at runtime: the About panel's client version, the `/version` server version and
the contract window all match the root `VERSION` record. Locally (or to prove the same-commit
pairing without the full suite) run:

```bash
bash apps/web/scripts/test-version-compose.sh
```

The script builds both sides with the test keypair and matching `KG_BUILD_COMMIT`/`KG_BUILD_TIME`,
waits for health, runs only `apps/web/e2e/version.spec.ts`, and tears down its own compose
project. The standalone equivalent (`npx playwright test e2e/version.spec.ts
--project=Desktop --project=Mobile` after `npm run build`) asserts `Server: not connected` and
that no `/version` request ever leaves the app.

## Running locally

```bash
npm ci
npm --prefix apps/web ci
npx playwright install chromium

npm run build          # standalone bundle -> dist/frontend
npm run test:e2e       # all e2e/*.spec.ts, Desktop + Mobile

# single suite
npx playwright test e2e/envelope-budgeting.spec.ts
```
