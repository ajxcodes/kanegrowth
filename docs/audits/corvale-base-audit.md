# Corvale base audit (Phase 1)

**Date:** 2026-12-01
**Scope:** provenance, licence inventory, dependency/security scan, and dead legacy references in
the imported Corvale baseline.

This report records the state inherited from upstream Corvale and the deliberate reuse of
pre-rename identifiers. It does not remediate findings; follow-ups are listed in the remediation
table.

## Provenance

From `NOTICE` (lines 9-17) and `README.md` (line 3):

- KaneGrowth is built on **Corvale** (https://github.com/RRI-Atharv37/corvale), originally authored
  by Atharv Dewangan and contributors, licensed **AGPL-3.0-or-later**.
- Imported baseline commit: `ea75abec4774fb749d7a7c4c8f619ce306168595` (Corvale v1.0.4).
- Imported components: `LICENSE`, `shared/src/`, and `frontend/corvale/` (relocated to
  `apps/web/`).
- KaneGrowth itself is AGPL-3.0-or-later; see `LICENSE` and `NOTICE`.

## Licence inventory

### Production JavaScript dependencies (`apps/web/package.json`)

All direct production dependencies are permissive and AGPL-compatible.

| Package | Version | Licence |
|---|---|---|
| `@sqlite.org/sqlite-wasm` | 3.53.0-build1 | Apache-2.0 |
| `@tailwindcss/vite` | 4.1.4 | MIT |
| `@tauri-apps/api` | 2.12.5 | Apache-2.0 OR MIT |
| `@tauri-apps/plugin-dialog` | 2.8.4 | MIT OR Apache-2.0 |
| `@tauri-apps/plugin-log` | 2.10.2 | MIT OR Apache-2.0 |
| `@tauri-apps/plugin-opener` | 2.7.3 | MIT OR Apache-2.0 |
| `@tauri-apps/plugin-process` | 2.4.0 | MIT OR Apache-2.0 |
| `@tauri-apps/plugin-updater` | 2.14.1 | MIT OR Apache-2.0 |
| `axios` | 1.19.0 | MIT |
| `dayjs` | 1.11.13 | MIT |
| `emoji-picker-react` | 4.12.2 | MIT |
| `jose` | 6.2.10 | MIT |
| `react` / `react-dom` | 19.1.0 | MIT |
| `react-hot-toast` | 2.5.2 | MIT |
| `react-icons` | 5.5.0 | MIT |
| `react-router-dom` | 7.18.2 | MIT |
| `recharts` | 2.15.3 | MIT |

### Direct Rust dependencies (`apps/web/src-tauri/Cargo.toml`)

The desktop shell uses the usual Rust dual-licence ecosystem; the workspace itself declares
AGPL-3.0-or-later. Direct crates: `tauri` 2 (Apache-2.0 OR MIT), the official `tauri-plugin-*`
crates (Apache-2.0 OR MIT), `serde`/`serde_json` (Apache-2.0 OR MIT), `rusqlite` (MIT),
`pbkdf2`/`hmac`/`sha2` (MIT OR Apache-2.0), `base64` (MIT OR Apache-2.0), `getrandom`
(MIT OR Apache-2.0), `keyring` (MIT OR Apache-2.0), `log` (MIT OR Apache-2.0), and the in-repo
`analytics-domain` / `analytics-sqlite` crates (AGPL-3.0-or-later).

No copyleft-incompatible production dependency was found in either manifest.

## Dependency and security scan

`npm audit --omit=dev` in `apps/web` on 2026-12-01 reported **6 advisories (5 high, 1 moderate)**:

| Package | Severity | Representative advisories |
|---|---|---|
| `axios` | high | ReDoS in proxy host normalisation; prototype-pollution gadgets; HTTP/2 adapter bypasses; header injection |
| `follow-redirects` | high | Cross-origin credential stripping bypass; `sensitiveHeaders` regex escaping |
| `react-router` | high | Route-manifest expansion DoS; vendored `turbo-stream` prototype pollution; `escapeHtml` XSS in meta refresh |
| `react-router-dom` | moderate | Depends on the vulnerable `react-router` |
| `source-map-js` | high | Event-loop DoS through indexed source-map section offsets |
| `vite` | high | `launch-editor` argument escaping; dev-server file serving and cross-origin script execution |

None of these block distribution of the desktop bundle today (the app does not run a Vite dev
server in production), but they should be resolved with a lockfile refresh
(`npm audit fix` / dependency bump) as a separate change.

## Dead legacy reference sweep

| Pattern | Hits | Classification |
|---|---|---|
| `spndr` asset URLs in `apps/web/src/platform/desktop/releaseManifest.ts` | 6 (`spndr_0.17.0_*`) | **Fixed in this change** — the fallback is now `available: false` with no URLs. |
| `spndr_pin_salt` / `spndr_pin_verifier` / `spndr_pin_attempts` | `apps/web/src/platform/offline/pinStorage.ts`, `bootstrapLocalDb.ts`, tests, `apps/web/src/legal/cookies.md` | **Intentional compatibility.** Pre-rename localStorage keys are copied forward on first run; removing them would strand existing users' PINs. |
| `spndr_export` | `apps/web/src/features/import/types.ts`, `shared/src/csvImport.ts`, tests | **Intentional compatibility.** Accepted import-format spelling for one release (V7.3c). |
| `spndr_session_*` / `spndr_refresh` | Historical comments and the cookies policy | **Documentation only.** The live implementation uses the signed offline grant and `kanegrowth_*` keys. |
| `corvale` | `NOTICE`, `README.md` | **Intentional attribution.** Required by the AGPL provenance. |
| `docs/developers/guides/desktop-app.md`, `docs/desktop/download.md` | `apps/web/src-tauri/scripts/sign-windows.ps1` | **Stale paths.** Repointed to `docs/desktop/release-signing.md`. |
| `docs/desktop/building-the-desktop-app.md` | `apps/web/src-tauri/Cargo.toml` | Previously missing; the document now exists. |

## Remediation table

| Finding | Severity | Action | Owner |
|---|---|---|---|
| `axios` / `follow-redirects` advisories | high | **Resolved (2026-12-06, #82)** - lockfile refreshed, `npm audit --omit=dev` clean | Done |
| `react-router` / `react-router-dom` advisories | high | **Resolved (2026-12-06, #82)** - router bumped to a patched 7.x release | Done |
| `source-map-js` advisory | high | **Resolved (2026-12-06, #82)** - transitive bump with Vite | Done |
| `vite` dev-server advisories | high | **Resolved (2026-12-06, #82)** - Vite bumped to a compatible release | Done |
| `libsqlite3-sys` / `sqlcipher-src` (`RUSTSEC-2026-0459` / `RUSTSEC-2026-0502`) | high (CVSS 6.8) | **Resolved (2026-12-06, #82)** - `rusqlite` 0.43 -> `libsqlite3-sys` 0.40 -> `sqlcipher-src` 420 | Done |
| Backend release-manifest proxy absent | medium | `/download` uses the unavailable fallback until the endpoint ships | Follow-up |
| Ad-hoc-only macOS signing | high (distribution) | Provision Developer ID + notarization secrets; see `docs/desktop/release-signing.md` | Release engineering |
| Unsigned Windows builds | high (distribution) | Provision the Authenticode certificate secrets | Release engineering |
| Upstream `spndr` download URLs | high | Removed in this change | Done |

## Remediation record (issue #82)

**Date:** 2026-12-06
**Scope:** re-audit of the npm trees, the Rust workspace and the container images; remediation of
every production advisory. Commands are run from the repository root.

### npm (root and `apps/web`)

- **Resolved (2026-12-06, #82):** `npm audit fix` (never `--force`) refreshed
  `apps/web/package-lock.json` within the existing `package.json` ranges:
  `axios` 1.19.0 -> 1.22.0, `follow-redirects` 1.16.1 -> 1.16.3, `react-router` /
  `react-router-dom` 7.18.x -> 7.18.7, `source-map-js` 1.2.1 -> 1.3.0, `terser` 5.51.x ->
  5.51.4 and `vite` 6.4.3 -> 6.4.6.
- `npm --prefix apps/web audit --omit=dev` and the root `npm audit` both report
  `found 0 vulnerabilities` (the root tree only contains `@playwright/test`).
- **Accepted risk (dev-only):** 10 advisories remain in the `apps/web` dev tree
  (`npm --prefix apps/web audit`, 2026-12-06: 7 moderate, 1 high, 2 critical). They are
  `vitest` / `@vitest/mocker` / `tinypool` (critical), `happy-dom` (high),
  `@vitest/coverage-v8` / `test-exclude` / `glob` / `minimatch` (moderate) and
  `vite-plugin-pwa` / `workbox-build` (moderate). The only offered fix is the breaking
  `vitest` 5 + `@vitest/coverage-v8` 5 + `happy-dom` 21 upgrade; none of them is imported by a
  shipped bundle. Follow-up: upgrade the test toolchain to `vitest` 5 when the suite is
  migrated.

### Rust workspace

- **Resolved (2026-12-06, #82):** `rusqlite` 0.31.0 -> 0.43.0 (`default-features = false`,
  explicit `cache` feature) in `crates/analytics-sqlite`, `crates/kanegrowth-api` (dependencies
  and dev-dependencies) and `apps/web/src-tauri`; `libsqlite3-sys` 0.28.0 -> 0.40.0;
  `sqlcipher-src` 420.0.0 (SQLCipher 4.20.0 / SQLite 3.54.1).
- `RUSTSEC-2026-0459` (CVE-2026-119375, CVSS 6.8) was `libsqlite3-sys` 0.28.0 via `rusqlite`
  0.31.0; `RUSTSEC-2026-0502` is the same CVE in `sqlcipher-src` 419.0.6. `libsqlite3-sys`
  0.40.0 pins `sqlcipher-src` >= 420.0.0, so no `rusqlite` consumer can resolve the vulnerable
  pair. `cargo audit` exits 0 with no vulnerability report.
- `rusqlite` 0.43 requires Rust 1.89, so `apps/web/src-tauri/Cargo.toml` declares
  `rust-version = "1.89"`; `Statement::column_names` in `apps/web/src-tauri/src/db.rs` now
  returns an iterator, so the one call site drops `.iter()`.
- The stale, unused `apps/web/src-tauri/Cargo.lock` was removed: `cargo metadata` reports the
  repository root as that manifest's workspace root, so the workspace `Cargo.lock` is the only
  effective lockfile.
- Remaining `cargo audit` warnings (not vulnerabilities, no compatible upgrade today):
  `chrono` 0.4.45 `RUSTSEC-2026-0543` (unmaintained), `proc-macro-error` 1.0.4
  `RUSTSEC-2024-0370` (unmaintained), `zbus_names` 3.0.0 / 4.3.5 `RUSTSEC-2026-0371`
  (unmaintained), `zvariant` 4.2.0 / 5.15.1 `RUSTSEC-2026-0370` (unmaintained),
  `zvariant_derive` 4.2.0 / 5.15.1 `RUSTSEC-2026-0372` (unmaintained), `glib` 0.18.5
  `RUSTSEC-2024-0429` (unsound; fixed only in glib >= 0.20), and the yanked
  `pin-project-lite` 0.2.18 / `sha2` 0.11.2. They are library-ecosystem warnings, mostly
  transitive through the Tauri/GTK stack, and `cargo audit` exits 0.

### Container images

- **Accepted risk (images):** no image scanner is part of the repository tooling, so the images
  used by `Dockerfile` and `docker-compose.yml` are inventoried below but not scanned.
  Follow-up: wire an image scanner (e.g. Trivy) into CI.

| Image | Used by | Scan status |
|---|---|---|
| `node:22-alpine` | `Dockerfile` (`frontend-build`) | Not scanned - accepted risk |
| `rust:1-slim` | `Dockerfile` (`backend-build`) | Not scanned - accepted risk |
| `nginxinc/nginx-unprivileged:1.27-alpine` | `Dockerfile` (`runtime`) | Not scanned - accepted risk |
| `alpine:3.20` | `Dockerfile` (`api-runtime`) | Not scanned - accepted risk |
| `binwiederhier/ntfy:v2.38.2` | `docker-compose.yml` (`ntfy`) | Not scanned - accepted risk |


## Tooling migration note (2026-12-06, #83)

The dependency figures above were measured under npm and remain the historical record of that
audit. Issue #83 moved package management to a pnpm workspace (single root `pnpm-lock.yaml`,
`packageManager` pinned in `package.json`); the forward-looking audit command in CI is now
`pnpm audit --prod`. No dependency range or resolved version was changed by the migration.

## Remediation record (issue #93)

**Date:** 2026-12-30
**Scope:** RustSec advisories published 2026-12-26..29 affecting the shared workspace `Cargo.lock`
(server crates and the Tauri desktop/mobile shell). Commands are run from the repository root.

- **Resolved (2026-12-30, #93):** targeted lockfile updates cleared all nine vulnerabilities:
  - `serde_json 1.0.154 -> 1.0.157` clears `RUSTSEC-2026-0649`, `RUSTSEC-2026-0650` and
    `RUSTSEC-2026-0659`.
  - `zbus 5.19.0 -> 5.19.2` and `zvariant 5.15.1 -> 5.15.2` clear `RUSTSEC-2026-0724`,
    `RUSTSEC-2026-0740` and `RUSTSEC-2026-0741`.
- **Resolved (2026-12-30, #93):** `keyring 3.6.3 -> keyring-core 1.1.1`, replacing the old
  wrapper with target-scoped platform stores: `apple-native-keyring-store` (macOS Keychain /
  iOS protected keychain), `windows-native-keyring-store` (Windows Credential Manager) and
  `zbus-secret-service-keyring-store` with `crypto-rust` (Linux/BSD Secret Service). This
  removes the optional `secret-service` 4 / `zbus` 4 / `zvariant` 4 chain that had no patched
  4.x release; the resolved graph uses `secret-service` 5.2.0, `zbus` 5.19.2 and `zvariant`
  5.15.2.
- Remaining `cargo audit` warnings (not vulnerabilities, no compatible upgrade today, not
  ignored): unmaintained `chrono`, `proc-macro-error`, `zbus_names` 4.3.5, `zvariant` 5.15.2
  and `zvariant_derive` 5.15.2 (`RUSTSEC-2026-0370` / `RUSTSEC-2026-0371` /
  `RUSTSEC-2026-0372` / `RUSTSEC-2026-0543`), unsound `glib` 0.18.5 (`RUSTSEC-2024-0429`,
  fixed only in glib >= 0.20), and the yanked `field-offset`, `pin-project-lite`, `serde`,
  `serde_core`, `serde_derive` and `sha2` packages. `cargo audit` exits 0.

## Remediation record (issue #95)

**Date:** 2027-01-01
**Scope:** RustSec advisory `RUSTSEC-2026-0752` affecting `zbus` in the shared workspace
`Cargo.lock` (server crates and the Tauri desktop/mobile shell). Commands are run from the
repository root.

- **Resolved (2027-01-01, #95):** targeted lockfile update cleared `RUSTSEC-2026-0752`
  ("A deadlock can stop a D-Bus service from answering calls", medium, CVSS 5.5, fixed in
  `^5.19.3` or `>= 6.12.0`): `zbus 5.19.2 -> 5.19.3` and
  `zbus_macros 5.19.2 -> 5.19.3`. This is the current remediation; the issue #93 record above
  remains the historical record for `zbus 5.19.0 -> 5.19.2`.
- No other dependency changed: `serde_json` 1.0.157, `zvariant` 5.15.2, `secret-service` 5.2.0
  and `keyring-core` 1.1.1 remain pinned, with no `keyring` 3 / `zbus` 4 / `zvariant` 4 packages.
- `cargo audit` exits 0 with zero vulnerabilities and the same 12 allowed warnings recorded in
  the issue #93 section (unmaintained `chrono`, `proc-macro-error`, `zbus_names`, `zvariant`,
  `zvariant_derive`; unsound `glib` 0.18.5; yanked `field-offset`, `pin-project-lite`, `serde`,
  `serde_core`, `serde_derive`, `sha2`).
