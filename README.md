# KaneGrowth

Local-first household finance and analytics for web, desktop and mobile - React 19 + Tauri v2 on the frontend, a shared Rust/TypeScript domain core, encrypted local storage (SQLCipher) and optional sync to a self-hosted server.

## Product surfaces

### Server (`crates/kanegrowth-api`)

The self-hostable Rust API (Axum + SQLite/SQLCipher):

- **Auth:** register, login, refresh, logout and logout-all; legal-document acceptance; email verification; password reset.
- **Workspaces:** create/switch workspaces, invite members, accept invites, list members and read the workspace activity feed.
- **Sync:** bootstrap, pull and push for the local-first clients, plus offline grants for signed-in offline use.
- **Notifications:** in-app notifications and preferences, with optional [ntfy](docs/notifications.md) delivery.
- **Receipts & documents:** receipt/invoice/warranty/tax attachments behind a `DocumentStore` port (see [docs/receipts.md](docs/receipts.md)).
- **Ops:** public `/health` and `/version` endpoints (build metadata and the client/server API compatibility window).

### Web app (`apps/web`)

The React 19 SPA (also the UI inside both native shells), with routed modules for: dashboard, analytics, transactions and import/export, accounts, budgets/envelopes, categories and categorization rules, tags, recurring rules, subscriptions, savings goals, reports, forecast, calendar, debt payoff, saver/pushover, workspaces, notifications, Settings, and the public download page.

### Desktop (`apps/web/src-tauri`)

The Tauri v2 desktop shell: automatic updates, an encrypted local SQLCipher database, app lock, and Windows/macOS/Linux installers built by the release workflow.

### Mobile (Android & iOS)

The same UI in Tauri v2 mobile shells: Android Keystore / iOS Keychain-backed app lock with biometric fallback, PR/branch builds from `.github/workflows/mobile.yml`, and a manual TestFlight upload.

### Local-first data, sync & security

Data lives in an encrypted local database and writes go through an outbox; the sync engine reconciles with the server through bootstrap/pull/push, and offline grants let a signed-in client keep working without a connection. App lock and the device-security model are documented in [docs/security/device-security-model.md](docs/security/device-security-model.md).

### Versioning & build metadata

One hand-edited `VERSION` record at the repository root drives the client, server and API contract versions; builds are stamped with commit/date/channel metadata surfaced in the About panel and the public `/version` endpoint. See [docs/versioning.md](docs/versioning.md).

### Analytics & insights

- **Cash Flow / Sankey Diagrams:** Income sources flowing into budget categories/envelopes, sinking funds/savings, and unallocated surplus (with explicit deficit balancing), configurable date ranges, internal transfer exclusion toggle (excluded by default), net vs. gross basis toggle, hover tooltips, and click-through transaction drill-down.
- **Category Spending Trends (MoM & YoY):** Month-over-Month bars/lines with trailing rolling average overlay, Year-over-Year deltas, envelope threshold overage and spend anomaly highlighting, and transaction drill-down.
- **Net Worth & Debt Payoff Projections:** Historical Assets vs. Liabilities timeline by account group plus forward-looking net worth and **Snowball vs. Avalanche** debt payoff scenarios with monthly extra-payment and lump-sum what-if controls, estimated debt-free date, and total interest saved.
- **Interactive Cross-Filtering & Saved Views:** Multi-select filtering by Account, Category/Envelope, Tag, Household Member (`all` / `shared` / `individual`), and Date Range, with saved filter presets persisted in local SQLCipher/SQLite and Light/Dark theme support across Desktop, Web UI, and Mobile viewports.

## Repository structure

- `crates/kanegrowth-api/` - Self-hostable Rust API server (Axum, auth, workspaces, sync, notifications, receipts).
- `crates/analytics-domain/` - Pure Rust Hexagonal domain core & ports (zero DB/Tauri/IO deps).
- `crates/analytics-sqlite/` - Driven Rust SQLCipher/SQLite adapter (`rusqlite` with `bundled-sqlcipher-vendored-openssl`).
- `shared/` - Shared TypeScript domain modules and canonical cross-language analytics fixtures (`shared/fixtures/analytics/`).
- `apps/web/` - Offline-first React 19 Web UI + Tauri v2 desktop/mobile shell (`apps/web/src-tauri/`).
- `e2e/` - Playwright end-to-end tests across Desktop (`1280x800`) and Mobile (`390x844`) viewports.

## Development & verification

The repository is a [pnpm](https://pnpm.io) workspace (`apps/web` is the only package) with one
lockfile at the root. Node 22 is the supported runtime and ships Corepack, which reads the pinned
`packageManager` from `package.json`:

```bash
# Install dependencies (root workspace + apps/web)
corepack enable pnpm
pnpm install

# Frontend lint, typecheck, unit tests, and standalone production build
pnpm run lint
pnpm run typecheck
pnpm run test
pnpm run build

# Version record is in sync with every derived file
pnpm run version:check

# Rust workspace check and encrypted SQLCipher integration tests
cargo check --workspace
cargo test --workspace

# Playwright E2E (Desktop & Mobile)
pnpm run test:e2e
```

Node 25 removed Corepack. Node 22 remains the supported runtime; on Node 25+ install pnpm
yourself first (see <https://pnpm.io/installation>) before running the commands above.

CI runs the same root suites as a required gate on every PR, alongside the compose-stack
auth-sync spec: see [docs/testing.md](docs/testing.md).

## Self-hosted web UI (Docker or Podman)

```bash
docker compose up --build
# or, with Podman:
podman compose up --build
# Served on http://127.0.0.1:8080
```

The compose e2e script auto-detects Docker or Podman; set `CONTAINER_ENGINE=docker|podman` to
force one. See [docs/testing.md](docs/testing.md) for the compose-engine guidance.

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

Download the latest build from <https://github.com/ajxcodes/kanegrowth/releases/latest> (the
`/download` page reads the live release manifest, so it always points at the newest published
release rather than a pinned `client-v*` tag). While no release exists yet, the download page shows
**release coming soon** instead of a dead installer link.

- [Building the desktop app](docs/desktop/building-the-desktop-app.md)
- [Releasing](docs/desktop/releasing.md)
- [Release signing](docs/desktop/release-signing.md)

## Mobile apps (Android & iOS)

Android APK/AAB and iOS simulator builds come from the Tauri v2 native projects: the Android
project in `apps/web/src-tauri/gen/android` is committed, and the iOS project is generated on the
macOS runner by CI (`tauri ios init --ci`) - see
[docs/mobile/building-the-mobile-app.md](docs/mobile/building-the-mobile-app.md).
`.github/workflows/mobile.yml` builds them (the TestFlight upload is a manual `workflow_dispatch`
step). These jobs are **not required checks yet**.

Mobile builds are attached to the same latest GitHub release as the desktop installers
(<https://github.com/ajxcodes/kanegrowth/releases/latest>); until the first release ships, the
download surface shows **release coming soon**.

- [Building the mobile app](docs/mobile/building-the-mobile-app.md)
- [Device smoke checklist](docs/mobile/device-smoke-checklist.md)

Android signing alone publishes a release without requiring macOS or Windows signing secrets;
the macOS and Windows installers remain **unsigned** until the Apple Developer ID/notarization
and Windows Authenticode secrets are provisioned. Each release records the honest state of every
component in `SIGNING-STATUS.txt`.

## Support

KaneGrowth is free and open source. If it saves you time, you can support development on
[Ko-fi](https://ko-fi.com/ajxcodes).

Liberapay and GitHub Sponsors are reserved entries in the support-link registry
(`apps/web/src/lib/supportLinks.ts`) and will appear automatically once their accounts and URLs
are configured - no app changes needed.

## Documentation

- **Testing & QA:** [docs/testing.md](docs/testing.md), [docs/testing/e2e-matrix.md](docs/testing/e2e-matrix.md), [docs/testing/tauri-e2e-harness.md](docs/testing/tauri-e2e-harness.md)
- **Versioning & releases:** [docs/versioning.md](docs/versioning.md), [docs/release-checklist.md](docs/release-checklist.md), [docs/desktop/releasing.md](docs/desktop/releasing.md), [docs/desktop/release-signing.md](docs/desktop/release-signing.md)
- **Desktop & mobile builds:** [docs/desktop/building-the-desktop-app.md](docs/desktop/building-the-desktop-app.md), [docs/mobile/building-the-mobile-app.md](docs/mobile/building-the-mobile-app.md), [docs/mobile/device-smoke-checklist.md](docs/mobile/device-smoke-checklist.md)
- **Security:** [docs/security/device-security-model.md](docs/security/device-security-model.md)
- **Server features:** [docs/notifications.md](docs/notifications.md), [docs/receipts.md](docs/receipts.md), [docs/exchange-rates.md](docs/exchange-rates.md)
- **Architecture:** [docs/architecture/boundaries.md](docs/architecture/boundaries.md)
- **History:** [docs/audits/corvale-base-audit.md](docs/audits/corvale-base-audit.md)

## Attribution

KaneGrowth is built on top of [Corvale](https://github.com/RRI-Atharv37/corvale), the upstream
project it was forked from. Upstream copyright and licence attribution is recorded in
[NOTICE](./NOTICE), and the historical baseline audit is preserved at
[docs/audits/corvale-base-audit.md](docs/audits/corvale-base-audit.md).

## License

Licensed under `AGPL-3.0-or-later`. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
