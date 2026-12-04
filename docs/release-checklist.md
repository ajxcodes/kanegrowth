# Client release checklist

One `client-v*` tag publishes **one** GitHub Release with the complete Phase 1 client set: the
signed universal Android APK, the optional iOS ad-hoc IPA (or a TestFlight upload) and every
desktop installer. Work through this checklist in order; the workflow fails closed, so a missed
step leaves the release in draft instead of publishing a partial artifact set.

## 1. Version bump

1. Edit **only** the root `VERSION` record (`client=x.y.z`). Never hand-edit derived manifests.
2. Run `npm run version:sync` to derive both `package.json` files, both lockfiles,
   `tauri.conf.json`, the component `Cargo.toml` files, the `Cargo.lock` entries and the Android
   `versionName` fallback.
3. Run `npm run version:check`; it must exit 0.
4. Commit `VERSION` and the synced files together.

## 2. Required secrets

A tagged release is **strict**: macOS, Windows and Android signing secrets are mandatory. If any
of the twelve is missing the `prepare` job fails, names every missing variable and leaves the
release in draft.

| Component | Secrets |
|---|---|
| macOS dmg | `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` |
| Windows MSI/NSIS | `WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD` |
| Android APK | `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` |
| iOS ad-hoc IPA | `IOS_CERTIFICATE`, `IOS_CERTIFICATE_PASSWORD`, `IOS_MOBILE_PROVISION` |
| TestFlight | `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID`, `APPLE_API_PRIVATE_KEY` |
| Updater (optional) | `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` |

iOS is optional: with only the three iOS signing secrets the workflow attaches an ad-hoc IPA;
with the App Store Connect trio as well it uploads to TestFlight instead; with neither it attaches
no IPA and records `ios=unavailable`. Never expect an attached IPA and a TestFlight upload from
one provisioning profile: TestFlight wins when all six Apple secrets exist.

The updater key is optional too. Without `TAURI_SIGNING_PRIVATE_KEY` no updater signature or
`latest.json` is produced and `SIGNING-STATUS.txt` records `updater=unsigned`.

## 3. Release PR and tag

1. Open the release PR with `codeloop release phase/1` and merge it once CI is green.
2. Create an annotated tag from the merged commit:

   ```bash
   git tag -a client-v<version> -m "KaneGrowth client v<version>"
   git push origin client-v<version>
   ```

3. The `client-v*` push starts `.github/workflows/release.yml`. `mobile.yml` never publishes a
   release; it only builds PR/branch artifacts and the manual TestFlight upload.
4. For an internal unsigned preview, dispatch the workflow with `allow_unsigned: true` instead of
   pushing a tag. The preview is honest about every unsigned component and is not a public
   release candidate.

## 4. Expected assets

One release must contain exactly:

- `KaneGrowth_<version>_universal.apk` — signed release APK
- `KaneGrowth_<version>_aarch64.dmg` and `KaneGrowth_<version>_x64.dmg` — both macOS dmg builds
- `KaneGrowth_<version>_amd64.deb` — Debian/Ubuntu package
- `KaneGrowth-<version>-1.x86_64.rpm` — Fedora/RHEL package
- `KaneGrowth_<version>_amd64.AppImage` — portable Linux build
- `KaneGrowth_<version>_x64_en-US.msi` — Windows MSI
- `KaneGrowth_<version>_x64-setup.exe` — Windows NSIS installer
- `KaneGrowth_<version>_ad-hoc.ipa` — optional, only when a development certificate and profile exist
- `SHA256SUMS.txt` — every published asset, including the APK and the IPA when present
- `SIGNING-STATUS.txt` — five component lines: `macos`, `windows`, `updater`, `android`, `ios`
- optional `latest.json` and updater `.sig` files when updater signing is configured

The AAB is a **CI artifact only** (`kanegrowth-android-aab`); it is never a release asset.

## 5. Verification

1. Download the assets into an empty directory and check the checksums:
   `sha256sum -c SHA256SUMS.txt`.
2. Run the verifier with the mobile flags:

   ```bash
   node apps/web/src-tauri/scripts/verify-release.mjs \
     --assets-dir <downloaded-assets> \
     --tag client-v<version> \
     --checksums <downloaded-assets>/SHA256SUMS.txt \
     --status <downloaded-assets>/SIGNING-STATUS.txt \
     --require-android --require-android-signed --require-ipa
   ```

   On a release with no IPA, omit `--require-ipa`; the verifier still rejects an attached AAB and
   an IPA/status mismatch.
3. Read all five `SIGNING-STATUS.txt` lines; every `unsigned`/`unavailable` value names the missing
   secret.
4. Verify the APK signature: `apksigner verify --print-certs KaneGrowth_<version>_universal.apk`.
5. Install the previous release, then `adb install -r` the current APK and confirm the signer key
   did not change. The `smoke-android` job does this automatically before `publish`.

## Rollback

- **Before publish:** the release is still a draft. Delete the draft or fix the build and re-run
  the workflow for the same tag. Nothing public was created.
- **After publish:** never reuse or force-push a published tag. Delete the bad release, fix the
  problem, bump the version and publish a new `client-v*` tag. `latest.json` follows the newest
  published release, so clients stop offering the broken version once the replacement is live.
- If only a checksum or manifest is wrong, re-run the workflow for the same draft tag after
  deleting the generated assets; a published release is superseded, never rewritten.
