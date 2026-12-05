# Hexagonal Architecture Boundaries

This document defines the enforced dependency matrix for KaneGrowth (issue #64, follow-up to #60 / PR #63). The matrix is enforced by ESLint (`apps/web/eslint.config.js`, fast feedback) and by the Vitest architecture test (`apps/web/src/__tests__/architecture.boundaries.test.ts`, authoritative matrix + allowlist + negative control). Rust boundaries are enforced by `crates/kanegrowth-api/tests/arch_boundaries.rs`.

## Dependency matrix (TypeScript / shared)

| Layer | May import | Must not import |
|---|---|---|
| `domain/` | `domain/`, `shared/` pure types/helpers | React, Tauri, DB, network, storage, `platform/`, `ports/`, `adapters/`, `features/`, `app/`, `ui/`, `lib/` |
| `ports/` | `domain/` only | `lib/`, `shared/`, `adapters/`, `platform/`, `features/`, `app/`, `ui/` |
| `adapters/` | `domain/`, `ports/`, `lib/`, `shared/`, other `adapters/` | `features/`, `app/`, `ui/`, `platform/` |
| `platform/` | `domain/`, `ports/`, `adapters/`, `lib/`, `shared/`, other `platform/` | `features/`, `app/` |
| `features/` | `domain/`, `ports/`, `app/` providers/hooks, `lib/`, `ui/`, `shared/`, other `features/` | `adapters/` direct imports; `platform/` direct imports except explicit allowlisted legacy edges |
| `app/` | all layers (composition root) | — |
| `ui/` | `lib/`, `ui/` only (and external React/types) | `features/`, `app/`, `platform/`, `domain/`, `adapters/`, `ports/`, `shared/` |
| `lib/` | `lib/`, `shared/`, external | `features/`, `app/`, `ui/`, `platform/`, `domain/`, `adapters/`, `ports/` |
| `shared/` | `shared/` only (pure) | `apps/web/src/*`, React, Tauri, DB, network, storage |

Notes:
- `app/` is the composition root; it may wire adapters/platform/providers.
- `adapters/` implement ports and may use lib/platform-agnostic helpers (e.g. currency validation, HTTP). They must not reach into features/app/ui.
- `platform/` contains local-first runtime/application services. It may depend on ports/adapters/lib, but not on features/app.

## Test files

Test files (`__tests__/**`, `*.test.ts(x)`, `*.spec.ts(x)`) are **exempt** from the production matrix. Tests may cross layers to arrange and assert. ESLint disables `import-x/no-restricted-paths` for test globs; the Vitest architecture test scans production files only.

## Allowlist policy

Every exception must be recorded in `docs/architecture/boundary-allowlist.json` with:

- `path`: source file path (repo- or `apps/web/`-relative)
- `import`: the exact imported specifier
- `reason`: why the exception exists
- `owner`: tracking issue/owner (e.g. `#64-followup`)
- `expires`: review/expiry date

No silent exceptions. The Vitest architecture test fails on:
- any non-allowlisted violation of the matrix;
- any stale allowlist entry that no longer matches a real violation (forces cleanup).

The allowlist is for pre-existing debt that is not fixed in this issue (notably `features/ -> platform/` imports). New code must not add allowlisted edges.

## Enforcement split

- **ESLint (`import-x/no-restricted-paths`)**: fast feedback for the clean/static subset. Enforces domain/ports/adapters/platform/ui/lib restrictions and the `features -> adapters` ban. ESLint zones do not support per-import allowlists, so the pre-existing `features -> platform` debt is not hard-failed by ESLint; it is enforced by the Vitest checker against the explicit allowlist.
- **Vitest architecture test**: authoritative. Walks all production TS/TSX files in scope, resolves aliases/relative imports, enforces the full matrix, honors/stales the allowlist, and includes a negative control proving a bad edge is rejected.
- **Rust architecture test**: scans all `analytics-domain/src/*.rs` for forbidden infra tokens, checks `analytics-domain/Cargo.toml` for forbidden dependencies, checks the analytics-sqlite adapter depends on analytics-domain, and scans kanegrowth-api source for SQL outside migrations. Includes a negative control.

## Rust workspace matrix

| Crate / area | May depend on | Must not depend on |
|---|---|---|
| `analytics-domain` | pure Rust crates (serde/thiserror/etc.) | `rusqlite`, `sqlx`, `axum`, `tokio`, `tauri`, `hyper`, `reqwest`, `tower`, DB/HTTP/UI infra |
| `analytics-sqlite` | `analytics-domain`, SQLite/sqlcipher driver | app/HTTP/UI concerns |
| `kanegrowth-api` handlers | domain/adapter services | raw SQL strings in handler/source (migrations excepted) |
