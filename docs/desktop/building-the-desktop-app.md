# Building the desktop app

KaneGrowth's desktop shell is a Tauri v2 app in `apps/web/src-tauri`. Tauri bundles the React
frontend from `dist/frontend` (built by Vite in desktop mode) into native installers.

## Prerequisites

Common:

- Node.js 22
- Rust stable (1.77 or newer) and Cargo
- A checkout of this repository

Linux (Debian/Ubuntu):

```bash
sudo apt-get install -y --no-install-recommends \
  libwebkit2gtk-4.1-dev \
  libayatana-appindicator3-dev \
  librsvg2-dev \
  patchelf \
  rpm
```

macOS: Xcode Command Line Tools. Apple Silicon and Intel are both supported; add the Intel target
with `rustup target add x86_64-apple-darwin` if you cross-build.

Windows: Microsoft Visual C++ Build Tools, WebView2 runtime (preinstalled on current Windows
10/11), and the Windows SDK (for `signtool.exe` if you are signing).

SQLCipher and its OpenSSL are compiled from source by `bundled-sqlcipher-vendored-openssl`, so the
first build is slow and does not depend on a system SQLite/OpenSSL.

## Build

From the repository root:

```bash
corepack enable pnpm
pnpm install
pnpm --filter kanegrowth-web run tauri:build
```

`tauri build` runs `pnpm --filter kanegrowth-web run build:desktop` first (via
`beforeBuildCommand`) and writes the Vite
output to the repository-root `dist/frontend`. Because `apps/web/src-tauri` is a member of the
root Cargo workspace, the installers land under the **repository-root** `target/`:

```
target/release/bundle/deb/          # Linux
target/release/bundle/rpm/
target/release/bundle/appimage/
target/<triple>/release/bundle/dmg/ # macOS target builds
target/release/bundle/dmg/
target/release/bundle/msi/          # Windows
target/release/bundle/nsis/
```

Build one format while iterating:

```bash
pnpm --filter kanegrowth-web run tauri -- build --bundles deb
```

## Debug builds and version stamping (issue #50)

Release builds report the clean `VERSION.client` semver; development and native debug builds
report `client+<channel>.<shortSha>.<yyyymmdd>`. Build a debug bundle with the stamped client
metadata and target-safe native version mapping via:

```bash
node apps/web/scripts/build-desktop-debug.mjs -- --bundles deb,rpm   # Linux
node apps/web/scripts/build-desktop-debug.mjs -- --bundles msi       # Windows
node apps/web/scripts/build-desktop-debug.mjs -- --bundles dmg       # macOS
```

The script derives the version from the root `VERSION` record (see
[docs/versioning.md](../versioning.md)), allocates the numeric build sequence from the generated
`target/.kanegrowth-native-state.json` (or an explicit `KG_BUILD_SEQUENCE`), writes a temporary
merged Tauri config, and exports one shared commit/build time to the Vite child build. Bundles
land in the repository-root `target/debug/bundle/<kind>/` — debug packages install over their
predecessor, but they are never published to any update feed (reinstall-over only).

## Local signing

Local builds use the committed ad-hoc identity `bundle.macOS.signingIdentity: "-"` and the Windows
`sign-windows.ps1` fallback (which warns and leaves the build unsigned when no certificate
thumbprint is configured). That is enough to run the app locally, but it is **not** a release
signature. Release signing is documented in [release-signing.md](release-signing.md).

## Checksums and icons

- `node apps/web/src-tauri/scripts/generate-checksums.mjs --from-dir <dir> --out <dir>/SHA256SUMS.txt`
  hashes a downloaded release-assets directory.
- `pnpm --filter kanegrowth-web run tauri:icon` regenerates `apps/web/src-tauri/icons/` from
  `apps/web/public/icons/kanegrowth_logo_gold_green_transparent.png`. After regenerating, refresh
  the pinned manifest with `node apps/web/src-tauri/scripts/icon-manifest.mjs --write`; the
  `bundleIcons` test fails until you do.

See [releasing.md](releasing.md) for the full CI release flow.
