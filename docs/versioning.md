# Versioning

Issue #50 establishes one honest version story: a single hand-edited record at the repository
root, deterministic derivation of every release manifest, stamped non-release builds, public
build metadata on both sides, and an enforced client/server API contract window.

## The root `VERSION` record

`VERSION` at the repository root is the **only** hand-edited version record:

```
client=0.1.0
server=0.1.0
api=1
```

| Key | Meaning |
|---|---|
| `client` | The web bundle behind web, desktop and mobile (`package.json` files, `tauri.conf.json`, the Tauri crate). Also the installer display version and the Android `versionName`. |
| `server` | `crates/kanegrowth-api` (the Cargo manifest and `Cargo.lock` entry). |
| `api` | The integer API contract revision, independent of both release versions. |

There is deliberately **no repository-wide release number**. A release is described by which
components moved (see [Component-scoped releases](#component-scoped-releases)).

Parsing is strict: exactly the three keys, clean `x.y.z` semver without prerelease or build
metadata, no leading zeros, positive integer `api`. Comments, duplicates, unknown keys and extra
fields are rejected — the record is data, not prose.

## Deriving the consumers

```bash
pnpm run version:check   # read-only; names every drifted file and fails
pnpm run version:sync    # rewrites only the drifted derived fields
```

Both commands are implemented by `apps/web/scripts/version.mjs` and derive:

- root `package.json` (`version` of the record)
- `apps/web/package.json`
- `apps/web/src-tauri/tauri.conf.json` (`version`)
- `apps/web/src-tauri/Cargo.toml` (`[package] version` = `client`)
- `crates/kanegrowth-api/Cargo.toml` (`[package] version` = `server`)
- `Cargo.lock` — only the `kanegrowth` and `kanegrowth-api` package entries
- `apps/web/src-tauri/gen/android/app/build.gradle.kts` — the `versionName` fallback

Only these files are touched; dependency versions and the internal `analytics-*` crates are
never rewritten. The pnpm lockfile is deliberately not a consumer: it records dependency
specifiers per importer, not the workspace package's own version. Edit `VERSION`, run
`pnpm run version:sync`, and commit both together. CI runs `version:check` in the frontend job,
so any drift fails before anything is built.

## Client build stamping

Every build carries one immutable metadata snapshot (`__KG_BUILD_METADATA__`, injected by
`vite.config.ts` and read only through `src/lib/buildMetadata.ts`):

- **Release builds** (`KG_BUILD_CHANNEL=release`, or an ordinary production Vite build) report
  the clean semver: `0.1.0`.
- **Development builds** (Vite dev server) report `0.1.0+dev.<shortSha>.<yyyymmdd>`.
- **Native debug builds** (`TAURI_ENV_DEBUG=true`) report `0.1.0+debug.<shortSha>.<yyyymmdd>`.

The commit comes from `KG_BUILD_COMMIT` / `GITHUB_SHA` / `git rev-parse --short HEAD`, and the
build time from `KG_BUILD_TIME` / `SOURCE_DATE_EPOCH` / current UTC — both stay available as
separate metadata fields for the About panel. A build context without a commit (e.g. Docker
without build args) honestly reports `unknown`; ambiguous explicit input is rejected rather than
silently manufacturing a release value.

Platform/arch come from `TAURI_ENV_PLATFORM` / `TAURI_ENV_ARCH` in native hooks; browser builds
use a runtime navigator fallback and may honestly report an unknown architecture.

## Android version codes

`versionCode` is build metadata, not a `version:sync` input. The format is `yyMMddNN` — the
UTC build date plus a two-digit same-day sequence:

- Successive builds on one UTC day increase the sequence (`26120200` → `26120201`).
- A new UTC day restarts at `00` and never decreases (`26120299` → `26120300`).
- A previous code dated in the future (backward clock) is rejected.
- **The daily cap is 99: at most 100 builds per UTC day.** Sequence `99` on a day fails the
  build instead of silently colliding.
- **The format is supported only through 2099.** Later dates fail rather than wrapping to a
  smaller `yy` value.
- The maximum value `99123199` stays far below Android's 2,100,000,000 `versionCode` ceiling;
  the format is int32-safe for its whole lifetime.

Local builds read the previous generated `apps/web/src-tauri/gen/android/app/tauri.properties`
(git-ignored) so the sequence cannot regress. CI allocates a same-day sequence in a preflight
job (a date-keyed cache counter, never `github.run_number`) and passes it as `KG_BUILD_SEQUENCE`
(00..99).

## Native debug packaging

`node apps/web/scripts/build-desktop-debug.mjs -- --bundles <kind[,kind...]>` builds native
debug bundles with the full display stamp in the client bundle while mapping the version into
each target's grammar:

| Target | Native version |
|---|---|
| deb/rpm | `client+debug.<yyyymmdd>.<NN>.<sha>` — date/sequence ordering, not SHA lexical order |
| macOS dmg | `CFBundleShortVersionString` = clean semver; `CFBundleVersion` = numeric build |
| Windows MSI | `bundle.windows.wix.version` = numeric `major.minor.patch.build` (build ≤ 65 535, first three fields ≤ 255) |

The numeric build sequence comes from the generated state file
`target/.kanegrowth-native-state.json` (ignored, never hand-edited) or an explicit CI
`KG_BUILD_SEQUENCE` (1..65535). `.github/workflows/debug-installers.yml` runs this matrix on
Windows, Linux and macOS, inspects the produced packages and uploads the evidence.

## Public metadata

- **`GET /version`** (server, unauthenticated) returns exactly:

  ```json
  {
    "version": "0.1.0",
    "commit": "9f3cc55",
    "buildTime": "2026-12-02T04:49:05Z",
    "apiVersion": 1,
    "supportedApiVersions": [1]
  }
  ```

  The payload is a closed struct assembled only from compile-time build metadata — never
  environment values, hostnames, paths or secrets. The single-container image proxies
  `/version` explicitly (nginx), and `crates/kanegrowth-api/build.rs` bakes the stamp; Docker
  and CI pass `KG_BUILD_COMMIT` / `KG_BUILD_TIME` as build args.

- **`GET /health`** stays unchanged and always open.

## Client/server compatibility

Clients send two headers on every request:

| Header | Value |
|---|---|
| `X-KG-Client-Version` | The client's `displayVersion` (stamped) |
| `X-KG-Api-Version` | The client's integer contract revision (`VERSION.api`) |

The server enforces the supported window **only on non-auth data routes** (workspaces, sync,
notifications, receipts). Every `/api/v1/auth/*` route — including refresh, logout and account
recovery — stays open, as do `/health` and `/version`, so an outdated client can still refresh
its session, sign out, or recover its account, and local-only mode is never blocked.

| Condition | Server response |
|---|---|
| Client's API version ∈ `supportedApiVersions` | normal |
| Client older than the window | `426`, `reason: "client_too_old"` |
| Client newer than the window | `426`, `reason: "server_too_old"` |
| Malformed (non-integer) API header | `400`, `reason: "invalid_api_version"` |
| Missing headers (legacy clients) | treated as contract `1` — not a rejection during this transition |

Rejection bodies carry `reason`, `message`, `apiVersion` and `supportedApiVersions`. One
structured log line records the (bounded) client version, client API version, reason and route
so the deprecation decision below stays evidence-based. Authorization headers, cookies,
hostnames and environment are never logged.

On the client, a `426` maps to the exact copy `App needs updating` or `Server needs updating`,
publishes the compatibility event for the About panel, and **ends no session**: tokens are not
cleared, no refresh starts, and local data is never wiped. Local-only mode shows
`Server: not connected` without any request.

## Component-scoped releases

- A **client** change edits only `client` in `VERSION`; a `client-v<client>` tag publishes exactly
  one GitHub Release with the desktop installers and the signed universal APK (plus the ad-hoc IPA
  when a development certificate/profile exists). `mobile.yml` is the PR/branch artifact path and
  the manual TestFlight entry point; it never publishes a release.
- A **server** implementation change edits only `server`; a `server-v<server>` tag publishes
  only the API image (`ghcr.io/ajxcodes/kanegrowth-api:<server>` via `server-release.yml`, built
  from the binary-only `api-runtime` Docker target).
- **No GitHub Release exists for the server.** The desktop updater reads
  `releases/latest/download/latest.json`, so GitHub Releases/latest are reserved for client
  artifacts; a server publication must never replace them.
- There is no repository-wide `v*` tag and no auto-tagging job.
- Selecting and pushing the `client-v*` / `server-v*` tags is a **documented manual step**:
  `computeChangedReleaseTags` (in `apps/web/scripts/version.mjs`) is the tested helper an
  operator consults to see which component tags a `VERSION` change warrants, but no workflow
  consumes it to tag automatically.
- Compose-based e2e always builds **both** sides from the same commit, regardless of which
  component is being released (`ci.yml` and `apps/web/scripts/test-version-compose.sh`).

## Contract evolution and deprecation policy

Bump rules:

- **Client-only change:** edit `client` only. The server keeps its version and its artifact.
- **Server-only implementation change:** edit `server` only. The client keeps its version.
- **Contract change:** increment `api` **and** `server`, leaving `client` untouched. The server
  tag is therefore always new, and existing clients can remain on the previous supported
  contract until they update.

Deprecation rules:

- The server serves the current contract plus the previous one (`supportedApiVersions` is
  `[api-1, api]`; contract `1` serves only itself).
- The older contract is dropped only when structured `426` telemetry shows negligible use. The
  observation window and the decision are recorded with the change; the telemetry (client
  version + reason + route) is what makes the decision evidence-based.
- No more than two concurrent contracts are ever served, and no real `v2` routes exist until a
  contract change actually happens.
