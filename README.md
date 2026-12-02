# KaneGrowth

Local-first household finance and analytics platform built on top of [Corvale](https://github.com/RRI-Atharv37/corvale) (React 19 + Tauri v2 + local SQLCipher/SQLite + shared Web UI) with Hexagonal Architecture.

## Features

- **Cash Flow / Sankey Diagrams:** Income sources flowing into budget categories/envelopes, sinking funds/savings, and unallocated surplus (with explicit deficit balancing), configurable date ranges, internal transfer exclusion toggle (excluded by default), net vs. gross basis toggle, hover tooltips, and click-through transaction drill-down.
- **Category Spending Trends (MoM & YoY):** Month-over-Month bars/lines with trailing rolling average overlay, Year-over-Year deltas, envelope threshold overage and spend anomaly highlighting, and transaction drill-down.
- **Net Worth & Debt Payoff Projections:** Historical Assets vs. Liabilities timeline by account group plus forward-looking net worth and **Snowball vs. Avalanche** debt payoff scenarios with monthly extra-payment and lump-sum what-if controls, estimated debt-free date, and total interest saved.
- **Interactive Cross-Filtering & Saved Views:** Multi-select filtering by Account, Category/Envelope, Tag, Household Member (`all` / `shared` / `individual`), and Date Range, with saved filter presets persisted in local SQLCipher/SQLite and Light/Dark theme support across Desktop, Web UI, and Mobile viewports.

## Repository Structure

- `crates/analytics-domain/` — Pure Rust Hexagonal domain core & ports (zero DB/Tauri/IO deps).
- `crates/analytics-sqlite/` — Driven Rust SQLCipher/SQLite adapter (`rusqlite` with `bundled-sqlcipher-vendored-openssl`).
- `shared/` — Shared TypeScript domain modules and canonical cross-language analytics fixtures (`shared/fixtures/analytics/`).
- `apps/web/` — Offline-first React 19 Web UI + Tauri v2 desktop/mobile shell (`apps/web/src-tauri/`).
- `e2e/` — Playwright end-to-end tests across Desktop (`1280x800`) and Mobile (`390x844`) viewports.

## Development & Verification

```bash
# Install dependencies
npm ci
npm --prefix apps/web ci

# Frontend lint, typecheck, unit tests, and standalone production build
npm run lint
npm run typecheck
npm run test
npm run build

# Rust workspace check and encrypted SQLCipher integration tests
cargo check --workspace
cargo test --workspace

# Playwright E2E (Desktop & Mobile)
npm run test:e2e
```

CI runs the same root suites as a required gate on every PR, alongside the compose-stack
auth-sync spec: see [docs/testing.md](docs/testing.md).

## Self-Hosted Web UI (Docker)

```bash
docker compose up --build
# Served on http://127.0.0.1:8080/analytics
```

### Notifications (ntfy)

The compose stack also starts a self-hosted `ntfy` service on `http://localhost:2586`. Budget,
bill, maintenance and sync events are stored in-app and, when `NTFY_URL`/`NTFY_TOPIC` are set,
published to that topic. See [docs/notifications.md](docs/notifications.md) for setup, auth and
the API.

### Receipts & document attachments

Receipts, invoices, warranties and tax documents attach to transactions. The server owns the
blob behind a `DocumentStore` port with a `local` adapter (default, no extra service) so a
Paperless-ngx adapter can be added later. Metadata syncs; blobs travel through a dedicated upload
queue. See [docs/receipts.md](docs/receipts.md) for the routes, authorization rules, dedupe,
limits and `KANEGROWTH_DOCUMENT_STORE` / `KANEGROWTH_RECEIPTS_DIR`.

### Auth notes for single-container deployments

- **No SMTP transport.** Password-reset and email-verification messages are write-only: the API
  logs the link (`/reset-password?token=…`, `/verify-email?token=…`) instead of sending mail.
- **`KANEGROWTH_DEV_AUTH_TOKENS`** (default off) echoes the raw token as `data.devToken` on the
  reset-request and verification-resend responses. Enable it only on a trusted network.
- **`KANEGROWTH_REQUIRE_EMAIL_VERIFICATION`** (default off) gates login on a verified address.
  While it is off, registrations are marked verified and a startup backfill marks pre-existing
  accounts verified, so existing users are not locked out by the `isEmailVerified` field.
- The legal gate is real: the API publishes `legalVersions` (`2026-08-29` for both documents) and
  every account without a matching `legalAcceptance` is asked to accept once.

## Desktop app & releases

Desktop installers are built by the tag-driven matrix in `.github/workflows/release.yml`
(Windows `.msi` + `.exe`, macOS `.dmg` for Apple Silicon and Intel, Linux `.deb` + `.rpm` +
`.AppImage`) and published with `SHA256SUMS.txt`, `latest.json` and `SIGNING-STATUS.txt`.

- [Building the desktop app](docs/desktop/building-the-desktop-app.md)
- [Releasing](docs/desktop/releasing.md)
- [Release signing](docs/desktop/release-signing.md)

## Mobile apps (Android & iOS)

Android APK/AAB and iOS simulator builds come from the Tauri v2 native projects: the Android
project in `apps/web/src-tauri/gen/android` is committed, and the iOS project under
`gen/apple` follows in #46. `.github/workflows/mobile.yml` builds them (the TestFlight upload is a
manual `workflow_dispatch` step). These jobs are **not required checks yet**.

- [Building the mobile app](docs/mobile/building-the-mobile-app.md)
- [Device smoke checklist](docs/mobile/device-smoke-checklist.md)

Installers are **unsigned** until the Apple Developer ID/notarization and Windows Authenticode
secrets are provisioned; each release records that state in `SIGNING-STATUS.txt`. The `/download`
page shows a coming-soon state until the first KaneGrowth release is published.

## License

Licensed under `AGPL-3.0-or-later`. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
