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
| `axios` / `follow-redirects` advisories | high | Bump lockfile; confirm `npm audit --omit=dev` is clean | Follow-up issue |
| `react-router` / `react-router-dom` advisories | high | Bump router to a patched 7.x release | Follow-up issue |
| `source-map-js` advisory | high | Transitive bump with Vite | Follow-up |
| `vite` dev-server advisories | high | Bump Vite when a compatible release is available | Follow-up |
| Backend release-manifest proxy absent | medium | `/download` uses the unavailable fallback until the endpoint ships | Follow-up |
| Ad-hoc-only macOS signing | high (distribution) | Provision Developer ID + notarization secrets; see `docs/desktop/release-signing.md` | Release engineering |
| Unsigned Windows builds | high (distribution) | Provision the Authenticode certificate secrets | Release engineering |
| Upstream `spndr` download URLs | high | Removed in this change | Done |
