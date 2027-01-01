# Building the mobile app

KaneGrowth ships native Android (APK/AAB) and iOS (simulator build, Xcode sideload) clients from
the same React + Tauri v2 shell as the desktop installers. The Android project in
`apps/web/src-tauri/gen/android` is committed. The iOS project is not: CI generates
`apps/web/src-tauri/gen/apple` on the macOS runner with `tauri ios init --ci` (locally, the same
command needs a Mac). The build modes are `mobile` (shipping, local-first and empty) and
`mobile-demo` (QA only, seeds the demo household).

Tag publication belongs to `.github/workflows/release.yml`: a `client-v*` tag publishes **one**
GitHub Release containing the signed universal APK (plus the ad-hoc IPA when a development
certificate/profile exists) and every desktop installer. `mobile.yml` is the PR/branch artifact
path and the manual TestFlight entry point; it has no tag trigger and never creates a release. See
[../release-checklist.md](../release-checklist.md) for the release procedure.

CI does this in `.github/workflows/mobile.yml`:

| Job | Runner | Artifact |
|---|---|---|
| `android` | `ubuntu-latest` | `kanegrowth-android-apk` (`*.apk` + `*.aab`) |
| `ios` | `macos-15` | `kanegrowth-ios-simulator` (`kanegrowth-ios-simulator.zip`) and `kanegrowth-ios-launch-screenshot` |
| `ios-testflight` | `xcode-27`, manual `workflow_dispatch` | TestFlight upload (project generated on the runner) |

The mobile jobs are **not a required status check yet** (see [../testing.md](../testing.md)).
A fork PR without the signing secrets still builds, but the APK is unsigned.

## Automated e2e (smoke-first)

Automated native coverage is tracked in [`docs/testing/e2e-matrix.md`](../testing/e2e-matrix.md)
(Tauri desktop/mobile rows). Desktop smoke uses **WebDriver + `tauri-driver`**; mobile smoke uses
**Maestro** (Android emulator first, iOS simulator follow-up). Planned commands:
`pnpm --filter kanegrowth-web run test:e2e:tauri-desktop` (desktop) and
`maestro test apps/mobile-e2e/maestro/smoke-android.yaml` (Android). These jobs are non-required
until stable; this document and the manual smoke checklist remain the fallback. See
[`docs/testing/tauri-e2e-harness.md`](../testing/tauri-e2e-harness.md).

The workflow triggers on `apps/web/**`, `crates/**`, `shared/**`, the Cargo manifests and the
workflow itself. `shared/**` is a deliberate superset of the plan's path list: the web bundle
imports it, so a change there must rebuild the mobile artifacts.

The two iOS jobs deliberately use different runners. The simulator `ios` job stays on `macos-15`
with `/Applications/Xcode_26.3.app` selected, because that pair is proven by the #46 CI runs. The
manual `ios-testflight` upload runs on GitHub's arm64 `xcode-27` image with `Xcode_27.2.app`
selected explicitly, because App Store Connect rejects builds older than its current SDK minimum
and **from April 2027 iOS and iPadOS apps must be built with the iOS 27 SDK or later**; Xcode 26.3
cannot satisfy that. Both labels are pinned (`macos-latest` floats forward and is not used) and both
jobs select their Xcode with `sudo xcode-select -s`, so the toolchain never floats with the image
default: only the machine is chosen by the label, the toolchain stays deterministic. There is no
committed-tree gate: the project is generated on the runner because the tree is absent, not skipped
when it is.

## Prerequisites

### Android (Linux or macOS)

- JDK 17 (the Android Gradle plugin is pinned to it).
- Android SDK: `platforms;android-36`, `build-tools;36.0.0`, NDK `27.0.12077973`, platform-tools.
- Rust targets: `aarch64-linux-android`, `armv7-linux-androideabi`, `i686-linux-android`,
  `x86_64-linux-android`.
- Node 22+ and `pnpm install`.

On the maintainer's Linux host the toolchain is exported by:

```bash
source ~/.config/android/env.sh
```

which sets `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `NDK_HOME`, `JAVA_HOME`, prepends the prefixed
binutils directory and adds `~/.cargo/bin`.

### iOS (macOS only)

- macOS with Xcode (including the command-line tools) and CocoaPods. TestFlight uses Xcode 27.2 on
  the `xcode-27` runner while the simulator build uses Xcode 26.3 on `macos-15`.
- Rust targets `aarch64-apple-ios-sim` (simulator) and `aarch64-apple-ios` (device). Install both
  before `init`; it resolves them via `cargo metadata`.
- Node 22+ and `pnpm install`.

`tauri ios init` cannot run on Linux. On a Mac, generate the project once and build it:

```bash
pnpm install
pnpm --filter kanegrowth-web run tauri:ios init --ci
pnpm --filter kanegrowth-web run tauri:ios build --target aarch64-sim --no-sign
```

CI runs exactly the same `init --ci` and build steps for the simulator on `macos-15`, with Xcode
26.3 selected and both iOS Rust targets installed before `init`; the TestFlight job runs them on
`xcode-27` with Xcode 27.2. CI also asserts that the `identifier` in
`apps/web/src-tauri/tauri.conf.json` is a valid Xcode bundle identifier (no `_`, at least two
dot-separated parts) before generating anything.

### The prefixed binutils `openssl-src` needs

`rusqlite`'s `bundled-sqlcipher-vendored-openssl` compiles OpenSSL from source. `openssl-src`
invokes `<target>-ar` / `<target>-ranlib`, but the NDK only ships `llvm-ar` / `llvm-ranlib`.
Create the prefixed names and prepend them to `PATH` before the Rust build:

```bash
NDKBIN="$ANDROID_HOME/ndk/27.0.12077973/toolchains/llvm/prebuilt/linux-x86_64/bin"
mkdir -p "$RUNNER_TEMP/ndk-binutils"
for p in aarch64-linux-android armv7a-linux-androideabi i686-linux-android x86_64-linux-android; do
  for t in ar ranlib strip nm objcopy; do
    ln -sf "$NDKBIN/llvm-$t" "$RUNNER_TEMP/ndk-binutils/$p-$t"
  done
done
export PATH="$RUNNER_TEMP/ndk-binutils:$PATH"
```

`apps/web/scripts/build-android-debug.sh` performs all of the above automatically (SDK/NDK/JDK
resolution included):

```bash
./apps/web/scripts/build-android-debug.sh
```

The first build compiles SQLCipher + OpenSSL and can take 10-20 minutes.

## Scripts and build modes

| Command | What it does |
|---|---|
| `pnpm --filter kanegrowth-web run build:mobile` | Vite bundle in `mobile` mode (mirrors `.env.desktop`) |
| `pnpm --filter kanegrowth-web run build:mobile:demo` | Vite bundle in `mobile-demo` mode (demo seed, no lock) |
| `pnpm --filter kanegrowth-web run tauri:android dev` | Run on an Android device/emulator |
| `pnpm --filter kanegrowth-web run tauri:android build` | Release APK + AAB |
| `pnpm --filter kanegrowth-web run tauri:ios dev` | Run on an iOS simulator/device |
| `pnpm --filter kanegrowth-web run tauri:ios build --target aarch64-sim --no-sign` | Simulator `.app` |
| `./apps/web/scripts/build-android-debug.sh` | Debug APK with the full stamped version (no hand-exported environment) |

`tauri:android` is implemented by `apps/web/scripts/tauri-android.mjs` (issue #50): it derives
`versionName` from the root `VERSION` record (clean semver for release builds, the
`client+<channel>.<shortSha>.<yyyymmdd>` stamp for debug builds) and allocates a strictly
increasing `yyMMddNN` `versionCode` from the previous generated `tauri.properties`, an explicit
`KG_BUILD_SEQUENCE` (00..99), or UTC midnight rollover. At most 100 builds per UTC day are
allowed and the format is only defined through 2099 — see
[docs/versioning.md](../versioning.md). Both values are written to a temporary merged config, so
no hand-edited file changes.

`tauri.android.conf.json` / `tauri.ios.conf.json` point `beforeBuildCommand` at
`pnpm --filter kanegrowth-web run build:mobile`, so a mobile build never runs the desktop
entrypoint. The demo artefact is built with the extra config file:

```bash
pnpm --filter kanegrowth-web run tauri:android build --config src-tauri/tauri.mobile-demo.conf.json
pnpm --filter kanegrowth-web run tauri:ios build --target aarch64-sim --no-sign --config src-tauri/tauri.mobile-demo.conf.json
```

### Output paths

- APK: `apps/web/src-tauri/gen/android/app/build/outputs/apk/**/*.apk`
- AAB: `apps/web/src-tauri/gen/android/app/build/outputs/bundle/**/*.aab`
- iOS simulator app: `apps/web/src-tauri/gen/apple/build/<arch>/KaneGrowth.app`
- CI staging: `dist/mobile/android`, and `dist/mobile/ios/kanegrowth-ios-simulator.zip` (the
  `ios` job finds the `*.app` under `gen/apple/build` whose path contains `sim`, then zips it with
  `ditto -c -k --keepParent` so executable bits and bundle symlinks survive the artifact upload).

## Android signing

Release signing is provisioned from repository secrets; the keystore never enters the repository.

| Secret | Purpose |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | base64 of the upload `.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | keystore password |
| `ANDROID_KEY_ALIAS` | key alias |
| `ANDROID_KEY_PASSWORD` | key password (optional; defaults to the store password) |

`apps/web/src-tauri/scripts/prepare-android-signing.mjs` decodes the keystore into the runner's
temp dir (mode `0600`), writes `gen/android/keystore.properties` (git-ignored, mode `0600`) and
appends `signed=true|false` to `$GITHUB_OUTPUT`. Gradle's `app/build.gradle.kts` loads that file
when present and applies the `release` signing config; without it, local release builds stay
unsigned. For a local signed build, copy `gen/android/keystore.properties.example` to
`gen/android/keystore.properties` and fill in the four values.

A release with all four `ANDROID_KEYSTORE_*` secrets is strict and publishable without any
macOS or Windows signing secrets: `release.yml` passes `--require-signing` and un-drafts the
release, while missing macOS/Windows artifacts stay unsigned with reasons in
`SIGNING-STATUS.txt`. A partially configured Android keystore fails and names the missing
variables instead of publishing an uninstallable APK. The release page carries
`KaneGrowth_<version>_universal.apk`; the AAB stays a `kanegrowth-android-aab` workflow artifact
and is never a release asset. `apksigner verify` and an install-over (`adb install -r` from the
previous release) are asserted before publishing.

With no Android production secrets the release selects preview mode: `release.yml` passes
`--preview-signing`, which generates an ephemeral PKCS12 key (`CN=KaneGrowth Preview`, alias
`kanegrowth-preview`) in the runner temp dir and writes `keystore.properties` for it. The APK is
`KaneGrowth_<version>_universal-preview.apk`: installable, but explicitly not production-signed
(`SIGNING-STATUS.txt` records `android=preview-signed`). The preview key changes every run, so
uninstall any previous build before installing it. A `workflow_dispatch` may adjust the decision
with `allow_unsigned: true` (preview for a mixed non-partial state; partial groups stay blocked)
or `require_signed: true` (requires all three signing groups: macOS + Windows + Android, or it
blocks).

## iOS release modes

Inside `release.yml`, the `ios-release` job picks one of three modes from the secrets:

- **TestFlight** — all six Apple secrets exist: build `--export-method app-store-connect`, upload
  with `xcrun altool`, attach no IPA.
- **ad-hoc** — `IOS_CERTIFICATE`, `IOS_CERTIFICATE_PASSWORD` and `IOS_MOBILE_PROVISION` exist
  without the App Store Connect trio: attach `KaneGrowth_<version>_ad-hoc.ipa`, installable only
  on devices whose UDIDs are in the profile.
- **unavailable** — any iOS signing secret is missing: build nothing, attach nothing and record
  `ios=unavailable` with the missing names.

TestFlight wins when all six exist; one provisioning profile cannot serve both modes. An unsigned
IPA is never produced or published.

## Installing on a device

Android (debug or signed release APK):

```bash
adb install -r "$(find apps/web/src-tauri/gen/android/app/build/outputs/apk -name '*.apk' -print -quit)"
```

iOS simulator:

```bash
xcrun simctl install booted apps/web/src-tauri/gen/apple/build/arm64-sim/KaneGrowth.app
xcrun simctl launch booted com.kanegrowth.app
```

To install the CI artifact, download `kanegrowth-ios-simulator.zip`, unzip it, then install the
`.app` with `xcrun simctl install` and launch it with `xcrun simctl launch` as above. The `ios` job
also boots a simulator, installs the freshly built `.app`, reads its `CFBundleIdentifier` and
launches it, uploading the result as `kanegrowth-ios-launch-screenshot`.

iOS device sideload: open `apps/web/src-tauri/gen/apple/KaneGrowth.xcodeproj` in Xcode, select your
team under *Signing & Capabilities*, pick the connected device and Run.

## Distribution, keys and data lifetime (issue #42)

- **APK sideload.** A sideloaded APK keeps its own Android Keystore entry for the device secret
  store. The signing key is only used to authenticate the package; it never enters the app bundle
  or the runtime.
- **Reinstall over the same package.** `adb install -r` (same `applicationId` and compatible
  signing identity) preserves the app-private data directory and the Keystore entry, so the same
  SQLCipher key keeps opening the same database.
- **Uninstall.** Uninstalling destroys the Keystore entry and the app-private files. If a recovery
  file was not exported, the local data is unrecoverable by design; the recovery code only survives
  while the Keystore entry exists.
- **Backups disabled.** The Android manifest sets `android:allowBackup="false"`, so the encrypted
  database and wrapped secrets are not restored onto a device whose Keystore key is different.
- **TestFlight / simulator.** Both use the device or simulator Keychain (through `keyring`'s
  `apple-native` backend). A simulator “Erase All Content and Settings” destroys the key just like
  an uninstall; reinstalling over the existing simulator app preserves it.
- **No secrets in the bundle.** `.env.mobile`/`.env.mobile-demo` carry only public halves (captcha
  site key, offline-grant public key). No Android keystore password, Apple private key or
  `keystore.properties` is read at bundle time; those remain CI secrets written to the runner's
  temporary signing material.

## TestFlight

A tagged `client-v*` release uploads to TestFlight automatically when all six Apple secrets exist
(see [iOS release modes](#ios-release-modes)). The manual path is the `ios-testflight` job: run
the **Mobile Builds** workflow manually with `upload_testflight: true`. It runs on the arm64
`xcode-27` image and selects
`/Applications/Xcode_27.2.app` explicitly, because App Store Connect requires the current SDK and
**from April 2027 iOS and iPadOS apps must be built with the iOS 27 SDK or later**; the simulator
`ios` job stays on `macos-15` with Xcode 26.3. The job generates `gen/apple` on the runner with
`init --ci` before signing and building, and requires the `IOS_CERTIFICATE`,
`IOS_CERTIFICATE_PASSWORD`, `IOS_MOBILE_PROVISION`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID` and
`APPLE_API_PRIVATE_KEY` secrets; missing secrets fail with an explicit message naming them. No Apple
secret is referenced on the PR path, so a merge never depends on them. The job writes
`APPLE_API_PRIVATE_KEY` to `~/.appstoreconnect/private_keys/AuthKey_<id>.p8` (mode `0600`) and adds
the signing keychain to the search list, which is what `altool` needs to find the key and the
identity.

Manual alternative: archive in Xcode, then

```bash
xcrun altool --upload-app --type ios --file KaneGrowth.ipa \
  --apiKey "$APPLE_API_KEY_ID" --apiIssuer "$APPLE_API_ISSUER_ID"
```

## Desktop-only features

The auto-updater is not part of the mobile build. `tauri-plugin-updater` is a desktop-target
dependency in `apps/web/src-tauri/Cargo.toml`
(`[target.'cfg(not(any(target_os = "android", target_os = "ios")))'.dependencies]`), its
registration in `lib.rs` is `#[cfg(desktop)]`, and the `updater:default` permission lives in
`capabilities/updater.json` limited to `linux`/`macOS`/`windows`. A mobile build therefore neither
compiles nor initialises the updater: Android/iOS updates ship through the store or a new sideload.

Settings > Updates explains that per shell. On Android it notes that Play Store installs update
through the Play Store and offers a **Check GitHub releases** button for sideloaded APKs: it
compares the installed version with the newest published `client-v*` GitHub Release and links to
the universal APK download (the same asset `release.yml` publishes) and its release notes. iOS
points at the App Store (TestFlight during beta). The check is manual - it never runs on mount -
and the GitHub API host is admitted by both CSP layers (`index.html` and `tauri.conf.json`).

## On-device verification

Follow [device-smoke-checklist.md](device-smoke-checklist.md) to prove the encrypted store, the
one-shot demo seed and the restart behaviour on a real device.
