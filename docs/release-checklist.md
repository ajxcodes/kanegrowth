# Client release checklist

One `client-v*` tag publishes **one** GitHub Release with the complete Phase 1 client set: the
signed universal Android APK, the optional iOS ad-hoc IPA (or a TestFlight upload) and every
desktop installer. Work through this checklist in order; the workflow fails closed, so a missed
step leaves the release in draft instead of publishing a partial artifact set.

## 1. Version bump

1. Edit **only** the root `VERSION` record (`client=x.y.z`). Never hand-edit derived manifests.
2. Run `pnpm run version:sync` to derive both `package.json` files, `tauri.conf.json`, the
   component `Cargo.toml` files, the `Cargo.lock` entries and the Android `versionName` fallback.
3. Run `pnpm run version:check`; it must exit 0.
4. Commit `VERSION` and the synced files together.

## 2. Required secrets and the signing policy

The `prepare` job classifies the macOS, Windows and Android signing groups before anything is
built. Android signing is required for a publishable release; macOS and Windows signing are
optional signed components:

| Signing state | Mode | Result |
|---|---|---|
| Android complete (macOS/Windows optional) | `signed` (strict) | production-signed Android release, published as `latest`; missing macOS/Windows artifacts remain unsigned with reasons in `SIGNING-STATUS.txt` |
| all 12 macOS/Windows/Android secrets | `signed` (strict) | fully production-signed release, published as `latest` |
| none of them | `preview` (not strict) | unsigned desktop artifacts and an installable preview-signed APK; the release stays a **draft** |
| some groups complete, Android incomplete | `blocked` | `prepare` fails and names every missing variable |
| any group partially configured | `blocked` | a half-written secret set is a misconfiguration, never a policy choice |

Two dispatch inputs adjust the automatic decision (a tag push uses neither):
`allow_unsigned: true` turns a blocked mixed non-partial state into a preview (a partially
configured group stays blocked), and `require_signed: true` forces the full macOS + Windows +
Android signed set (all 12 secrets), blocking an Android-only secret set. A preview is never
published and never moves the GitHub `latest` pointer; the workflow summary and
`SIGNING-STATUS.txt` record exactly which components are signed, unsigned, unavailable or
preview-signed.

| Component | Secrets |
|---|---|
| macOS dmg | `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` |
| Windows MSI/NSIS (pfx fallback) | `WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD` |
| Windows MSI/NSIS (SignPath) | `SIGNPATH_API_TOKEN` secret + `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_SIGNING_POLICY_SLUG` variables |
| Linux deb/rpm/AppImage | `LINUX_GPG_PRIVATE_KEY`, optional `LINUX_GPG_PASSPHRASE` |
| Android APK | `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` |
| iOS ad-hoc IPA | `IOS_CERTIFICATE`, `IOS_CERTIFICATE_PASSWORD`, `IOS_MOBILE_PROVISION` |
| TestFlight | `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID`, `APPLE_API_PRIVATE_KEY` |
| Updater (optional) | `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` |

Windows accepts either complete provider. SignPath wins when both are configured; a half-written
provider is blocked like any partial group. Missing macOS or Windows signing does not block an
Android-signed release: those desktop installers remain unsigned and `SIGNING-STATUS.txt` records
`macos=unsigned reason=...` and `windows=unsigned reason=...`. Linux GPG signing is optional:
without the key the packages are unsigned and the status says so, and it never changes the
strict/preview policy. The committed Linux public key is `keys/linux-release-key.asc` (see
`keys/README.md`).

iOS is optional: with only the three iOS signing secrets the workflow attaches an ad-hoc IPA;
with the App Store Connect trio as well it uploads to TestFlight instead; with neither it attaches
no IPA and records `ios=unavailable`. Never expect an attached IPA and a TestFlight upload from
one provisioning profile: TestFlight wins when all six Apple secrets exist.

The updater key is optional too. Without `TAURI_SIGNING_PRIVATE_KEY` no updater signature or
`latest.json` is produced and `SIGNING-STATUS.txt` records `updater=unsigned`.

In preview mode the Android APK is still **installable**: `prepare-android-signing.mjs` generates
an ephemeral preview key (`CN=KaneGrowth Preview`) in the runner temp directory and points
`keystore.properties` at it. It is clearly not production-signed, and the key changes every run,
so uninstall any previous KaneGrowth build before installing a preview APK.

## 3. Release PR and tag

1. Open the release PR with `codeloop release phase/1` and merge it once CI is green.
2. Create an annotated tag from the merged commit:

   ```bash
   git tag -a client-v<version> -m "KaneGrowth client v<version>"
   git push origin client-v<version>
   ```

3. The `client-v*` push starts `.github/workflows/release.yml`. `mobile.yml` never publishes a
   release; it only builds PR/branch artifacts and the manual TestFlight upload.
4. A preview needs no dispatch: pushing the tag with zero signing secrets selects preview
   automatically and leaves the release as a draft. A tag push with all four Android secrets and
   no macOS/Windows secrets selects strict `signed` and publishes the release with unsigned
   macOS/Windows artifacts. To force a decision against an existing tag, dispatch the workflow
   instead of pushing a second tag: `allow_unsigned: true` for a preview when auto mode is
   blocked by a mixed non-partial state, or `require_signed: true` when all three signing groups
   are mandatory. Do not dispatch while the tag-push run is in flight: concurrency serializes
   them, but the dispatch duplicates the whole matrix.

## 4. Expected assets

One release must contain exactly:

- `KaneGrowth_<version>_universal.apk` (production-signed) or
  `KaneGrowth_<version>_universal-preview.apk` (preview-signed with the ephemeral key) — the
  Android APK is always installable
- `KaneGrowth_<version>_aarch64.dmg` and `KaneGrowth_<version>_x64.dmg` — both macOS dmg builds
- `KaneGrowth_<version>_amd64.deb` — Debian/Ubuntu package
- `KaneGrowth-<version>-1.x86_64.rpm` — Fedora/RHEL package
- `KaneGrowth_<version>_amd64.AppImage` — portable Linux build
- `KaneGrowth_<version>_x64_en-US.msi` — Windows MSI
- `KaneGrowth_<version>_x64-setup.exe` — Windows NSIS installer
- `<linux package>.asc` for every deb/rpm/AppImage, plus `SHA256SUMS.txt.asc` and
  `KaneGrowth-linux-release-key.asc` when Linux signing is configured
- `KaneGrowth_<version>_ad-hoc.ipa` — optional, only when a development certificate and profile exist
- `SHA256SUMS.txt` — every published asset, including the APK and the IPA when present
- `SIGNING-STATUS.txt` — six component lines: `macos`, `windows`, `linux`, `updater`, `android`, `ios`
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
   an IPA/status mismatch. On a preview release keep `--require-android` but omit
   `--require-android-signed`: the status records `android=preview-signed reason=...`.
3. Read all six `SIGNING-STATUS.txt` lines; every `unsigned`/`unavailable`/`preview-signed` value
   names the missing secret.
4. Verify the APK signature: `apksigner verify --print-certs KaneGrowth_<version>_universal.apk`.
5. Install the previous release, then `adb install -r` the current APK and confirm the signer key
   did not change. The `smoke-android` job does this automatically before `publish`. For a preview
   APK the key is ephemeral: uninstall the previous build instead of installing over it.
6. On a Linux-signed release, verify the packages against the published key:

   ```bash
   gpg --import KaneGrowth-linux-release-key.asc
   gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
   gpg --verify KaneGrowth_<version>_amd64.deb.asc KaneGrowth_<version>_amd64.deb
   rpm --import KaneGrowth-linux-release-key.asc
   rpm --checksig KaneGrowth-<version>-1.x86_64.rpm
   ```

## Rollback

- **Before publish:** the release is still a draft. Delete the draft or fix the build and re-run
  the workflow for the same tag. Nothing public was created.
- **After publish:** never reuse or force-push a published tag. Delete the bad release, fix the
  problem, bump the version and publish a new `client-v*` tag. `latest.json` follows the newest
  published release, so clients stop offering the broken version once the replacement is live.
- If only a checksum or manifest is wrong, re-run the workflow for the same draft tag after
  deleting the generated assets; a published release is superseded, never rewritten.
