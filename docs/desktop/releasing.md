# Releasing KaneGrowth client builds

The release pipeline lives in `.github/workflows/release.yml`. One `client-v*` tag builds the
Android APK (production- or preview-signed), the optional iOS IPA and real Tauri installers on
three operating systems, and publishes them to **one** GitHub Release. Follow
[docs/release-checklist.md](../release-checklist.md) for the end-to-end operator checklist.

## Version and tag flow

The version is single-sourced from the root `VERSION` record (issue #50 — see
[docs/versioning.md](../versioning.md)):

```
client=0.1.0
server=0.1.0
api=1
```

`pnpm run version:sync` derives the root and web `package.json` files, `tauri.conf.json`, both
component `Cargo.toml` files, the `kanegrowth`/`kanegrowth-api` `Cargo.lock` entries and the
Android `versionName` fallback. The pnpm lockfile carries no workspace package version, so it is
not a consumer. `pnpm run version:check` fails CI on any drift.

A desktop release is tagged `client-v<client>` (for example `client-v0.1.0`). There is no
repository-wide `v*` tag and no auto-tag job anymore: a server release is tagged
`server-v<server>` separately (see `.github/workflows/server-release.yml`) and never creates a
GitHub Release — the desktop updater reads `releases/latest/download/latest.json`, so the
GitHub `latest` release belongs to client artifacts only. The `prepare` job fails if the
dispatched tag does not match `VERSION.client`.

Create the tag manually after `version:sync` and pushing:

```bash
git tag -a client-v0.1.0 -m "KaneGrowth client v0.1.0"
git push origin client-v0.1.0
```

The `push: tags: ['client-v*']` trigger then starts the release automatically. You can also dispatch it
manually from **Actions → Client Release → Run workflow** with the `tag` input (for example
`client-v0.1.0`); the tag must already exist. A client-only change means only `client` moved in
`VERSION`, so only this workflow republishes; the mobile legs run inside the same workflow and the
server keeps its version and image.

`mobile.yml` no longer has a tag trigger: it only builds PR/branch artifacts and the manual
TestFlight upload, so a tag can never produce a second Release.

## What the pipeline produces

1. **prepare** checks out the tag, validates the version, creates a **draft** GitHub Release (or
   reuses an existing draft), detects every signing group and allocates the Android build
   sequence. The signing policy is automatic: complete Android signing selects a strict,
   publishable release even when macOS/Windows signing is absent (those artifacts stay unsigned
   with reasons in `SIGNING-STATUS.txt`), none selects a preview (kept as a draft), and a mixed
   or partially configured set fails here, names every missing variable and leaves the draft
   unpublished. A dispatch can force a preview with `allow_unsigned: true` for a mixed
   non-partial state (partial groups stay blocked) or demand the full macOS + Windows + Android
   set with `require_signed: true`.
2. **build** runs a matrix:
   - `ubuntu-22.04` → `.deb`, `.rpm`, `.AppImage`; with `LINUX_GPG_PRIVATE_KEY` configured the
     packages are GPG-signed (detached `.asc` plus an embedded rpm signature) and re-uploaded.
   - `macos-15` → `aarch64` `.dmg`
   - `macos-15` → `x86_64` `.dmg` (cross-built on the arm64 `macos-15` host; the Rust matrix
     installs the `x86_64-apple-darwin` target. Use `macos-15-intel` if a native Intel host is
     required.)
   - `windows-latest` → `.msi`, NSIS `-setup.exe`
     When SignPath Foundation is configured the MSI/NSIS installers are signed through its HSM
     action and the updater `.sig` files are regenerated; otherwise the legacy `.pfx` path signs
     them, or they stay unsigned.
   Each leg uploads its installers and updater `.sig` files to the draft.
3. **android** builds a `KG_BUILD_CHANNEL=release` APK. A strict release signs it with the
   production keystore (`--require-signing`); a preview without Android secrets signs it with an
   ephemeral preview key (`--preview-signing`) and stages
   `KaneGrowth_<version>_universal-preview.apk`. Either way `apksigner` verifies the signature,
   the clean `versionName` is asserted and the APK is uploaded as a workflow artifact. The AAB is
   uploaded separately as a workflow artifact and is never attached to the release.
4. **ios-release** selects `testflight`, `adhoc` or `unavailable` from the secrets. TestFlight
   uploads the App Store build; ad-hoc attaches an IPA to the release; unavailable attaches
   nothing and records `ios=unavailable`. An unsigned IPA is never produced.
5. **smoke-android** always verifies the APK signature, `adb install -r`s it and checks the
   `versionName`. On a production-signed APK it also installs the previous release and proves the
   signing identity is stable; a preview key is ephemeral, so that comparison is skipped.
6. **publish** downloads the draft, removes stale APK/IPA/manifests, copies the workflow-artifact
   mobile assets plus the `prepare`-rendered `SIGNING-STATUS.txt`, then generates:
   - `latest.json` — updater manifest (only when updater signing is configured)
   - `SHA256SUMS.txt` — every asset by basename, including the APK and the IPA when present

   `SIGNING-STATUS.txt` always has six component lines: `macos`, `windows`, `linux`, `updater`,
   `android` and `ios`. When Linux packages are signed it also generates
   `SHA256SUMS.txt.asc` and publishes the Linux public key. It then runs `verify-release.mjs`
   with `--require-android`, `--require-android-signed` (strict), `--require-ipa` (ad-hoc mode)
   and `--require-linux-signed` (when Linux signing is configured). Only if verification passes
   are the generated files uploaded and, on a strict run, the release switched from draft to
   published (`gh release edit --draft=false --latest`). A strict Android-signed release may
   carry unsigned macOS/Windows artifacts; `SIGNING-STATUS.txt` records their honest reasons. A
   preview is verified the same way but stays a draft and never moves the `latest` pointer.
   `publish` depends on every desktop, Android, iOS and Android-smoke leg, so a failed mobile leg
   leaves the release in draft.
7. **smoke-linux** downloads the published `.deb`, installs the previous release if one exists,
   upgrades in place, asserts the installed version increased, and extracts the `.AppImage`.

## Verifying a release

```bash
TAG=client-v0.1.0
mkdir -p /tmp/kanegrowth-assets
gh release download "$TAG" --dir /tmp/kanegrowth-assets
(cd /tmp/kanegrowth-assets && sha256sum -c SHA256SUMS.txt)
node apps/web/src-tauri/scripts/verify-release.mjs \
  --assets-dir /tmp/kanegrowth-assets \
  --tag "$TAG" \
  --checksums /tmp/kanegrowth-assets/SHA256SUMS.txt \
  --status /tmp/kanegrowth-assets/SIGNING-STATUS.txt \
  --require-android --require-android-signed --expect-updaters
```

Add `--require-ipa` when the release carries an ad-hoc IPA and `--require-linux-signed` when
Linux signing is configured. The six `SIGNING-STATUS.txt` lines (`macos=`, `windows=`, `linux=`,
`updater=`, `android=`, `ios=`) record every component; an unsigned or unavailable value always
carries `reason=` with the missing secret names. The verifier rejects a missing APK/IPA, an AAB
on the release, an IPA/status mismatch and Linux signatures that disagree with the status.

Cross-platform fresh-install/upgrade checks are documented in the issue's manual smoke protocol:
`dpkg -i` in an Ubuntu container, `hdiutil`/`spctl` on macOS, and `msiexec`/Authenticode on Windows.

## Fresh install and in-place upgrade checks

Run these after a release is published and before announcing it.

Debian/Ubuntu (automated by `smoke-linux`; reproduce locally with Docker):

```bash
docker run --rm -v "$PWD/artifacts:/artifacts:ro" ubuntu:22.04 bash -c '
  apt-get update
  apt-get install -y --no-install-recommends libwebkit2gtk-4.1-0 libayatana-appindicator3-1
  apt-get install -y /artifacts/previous/*.deb   # if an older release exists
  apt-get install -y /artifacts/current/*.deb
  dpkg -s "$(dpkg-deb -f /artifacts/current/*.deb Package)"
'
```

macOS: mount the previous and current `.dmg`, copy `KaneGrowth.app` to `/Applications` each time,
then verify the version and signature:

```bash
defaults read /Applications/KaneGrowth.app/Contents/Info.plist CFBundleShortVersionString
codesign --verify --deep --strict --verbose=2 /Applications/KaneGrowth.app
spctl --assess --type execute --verbose=4 /Applications/KaneGrowth.app   # signed releases only
xcrun stapler validate /Applications/KaneGrowth.app                      # notarized releases only
```

Windows (PowerShell): install the previous `.msi`, then the current one, and read the registered
version plus the Authenticode status:

```powershell
Start-Process msiexec.exe -Wait -ArgumentList '/i', '.\KaneGrowth-x.y.z-x64_en-US.msi', '/qn'
Get-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' |
  Where-Object DisplayName -like 'KaneGrowth*' | Select-Object DisplayName, DisplayVersion
Get-AuthenticodeSignature .\KaneGrowth-x.y.z-x64_en-US.msi | Format-List Status, SignerCertificate
```

`SIGNING-STATUS.txt` records whether the macOS notarization and Windows Authenticode assertions
apply; skip them only for the explicit unsigned fallback.

Android (automated by `smoke-android`; reproduce locally with an emulator or device):

```bash
apksigner verify --print-certs KaneGrowth_0.1.0_universal.apk
adb install path/to/previous/KaneGrowth_0.0.9_universal.apk
adb install -r KaneGrowth_0.1.0_universal.apk
adb shell dumpsys package com.kanegrowth.app | grep versionName
```

The install-over succeeds only when both APKs share the same signing key; changing the Android
release key later forces existing sideload users to uninstall and reinstall. A preview APK
(`KaneGrowth_<version>_universal-preview.apk`) is signed with the ephemeral preview key:
`apksigner` still verifies it, but uninstall the previous build instead of installing over it.

## Rollback

- **Before publish:** delete or ignore the draft; fix the build and rerun the workflow. Nothing
  public was created.
- **After publish:** do not reuse or force-push a published tag. Delete the bad release, fix the
  problem, bump the version, and publish a new tag. `latest.json` follows the newest published
  release, so clients stop offering the broken version as soon as the replacement is live.
- If only `latest.json` or a checksum is wrong, re-run the workflow for the same draft tag after
  deleting the generated assets; a published release must be superseded instead.

See [release-signing.md](release-signing.md) for the secrets and signature verification commands.
