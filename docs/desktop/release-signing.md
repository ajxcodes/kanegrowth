# Release signing

KaneGrowth ships signed client artifacts when the release secrets below are configured. A
`client-v*` tag selects its policy automatically: a complete macOS/Windows/Android secret set is a
strict signed release, no required secret at all is a preview (kept as a draft), and a mixed or
partial set fails the release while it is still a draft (see
[Signing policy](#signing-policy)). `SIGNING-STATUS.txt` records the honest state of every
component (see [Signing status](#signing-status)).

Signing is performed at build time by Tauri, `apps/web/src-tauri/scripts/sign-windows.ps1` and
`apps/web/src-tauri/scripts/prepare-android-signing.mjs`; nothing in this repository contains a
private key or certificate.

## Required GitHub Actions secrets

| Secret | Used by | Purpose |
|---|---|---|
| `APPLE_CERTIFICATE` | macOS | Base64 of the exported Developer ID Application `.p12`. |
| `APPLE_CERTIFICATE_PASSWORD` | macOS | Password for that `.p12`. |
| `APPLE_SIGNING_IDENTITY` | macOS | Exact codesign identity, e.g. `Developer ID Application: Your Name (TEAMID)`. |
| `APPLE_ID` | macOS | Apple ID used by notarization. |
| `APPLE_PASSWORD` | macOS | App-specific password for that Apple ID. |
| `APPLE_TEAM_ID` | macOS | Apple Developer team identifier. |
| `WINDOWS_CERTIFICATE` | Windows | Base64 of the code-signing `.pfx`. |
| `WINDOWS_CERTIFICATE_PASSWORD` | Windows | Password for that `.pfx`. |
| `TAURI_SIGNING_PRIVATE_KEY` | updater | Minisign private key that signs updater artifacts. |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | updater | Password for the minisign key (empty when generated without one). |
| `ANDROID_KEYSTORE_BASE64` | Android | Base64 of the long-lived release/Play upload `.jks`. |
| `ANDROID_KEYSTORE_PASSWORD` | Android | Keystore password. |
| `ANDROID_KEY_ALIAS` | Android | Release key alias. |
| `ANDROID_KEY_PASSWORD` | Android | Key password (defaults to the store password). |
| `IOS_CERTIFICATE` | iOS | Base64 of the Development/Ad Hoc `.p12`. |
| `IOS_CERTIFICATE_PASSWORD` | iOS | Password for that `.p12`. |
| `IOS_MOBILE_PROVISION` | iOS | Base64 of the provisioning profile (must include the device UDIDs for ad-hoc). |
| `APPLE_API_KEY_ID` | TestFlight | App Store Connect API key id. |
| `APPLE_API_ISSUER_ID` | TestFlight | App Store Connect issuer id. |
| `APPLE_API_PRIVATE_KEY` | TestFlight | App Store Connect `.p8` private key contents. |

`WINDOWS_CERTIFICATE_THUMBPRINT` is not a secret: the Windows build job imports the PFX and
exports the certificate thumbprint to the job environment so `sign-windows.ps1` can select it.

## Signing policy

`apps/web/src-tauri/scripts/release-signing-status.mjs` detects all secret groups in `prepare`
and classifies the required macOS, Windows and Android groups:

| Required-group state | `require_signed` | `allow_unsigned` | Mode |
|---|---|---|---|
| all complete | any | any | `signed` (strict) |
| none configured | false | false | `preview` - the default |
| none configured | false | true | `preview` |
| none configured | true | any | `blocked` |
| some complete, some missing | false | false | `blocked` |
| some complete, some missing | false | true | `preview` |
| any group partially configured | false | false | `blocked` |
| any group partially configured | false | true | `blocked` |
| any group partially configured | true | any | `blocked` |

The updater and iOS secrets are optional and are recorded honestly.

A preview is safe by construction: `publish` only un-drafts and marks `latest` when
`strict=true`, so an unsigned run can never become the public release. Its Android APK is still
installable - see [Android signing](#android-signing).

`--require-signed` wins over `--allow-unsigned` when both are passed; a partially configured
group is always blocked.

## Apple: Developer ID and notarization

1. In the Apple Developer portal create a **Developer ID Application** certificate and export it
   with its private key as a `.p12`.
2. Base64-encode it and store the result as `APPLE_CERTIFICATE`; store the export password as
   `APPLE_CERTIFICATE_PASSWORD`.
3. Store the certificate's common name as `APPLE_SIGNING_IDENTITY`.
4. Create an app-specific password for the Apple ID and store `APPLE_ID`, `APPLE_PASSWORD` and
   `APPLE_TEAM_ID`.

Tauri's notarization integration runs when all six values are present. The committed
`bundle.macOS.signingIdentity: "-"` is **local ad-hoc signing only** and is not accepted as a
release signature; CI overrides it with `APPLE_SIGNING_IDENTITY`.

The release workflow only forwards these secrets when the `prepare` job detects all six, so a
fork without them builds an unsigned macOS bundle instead of failing.

## Windows: Authenticode certificate

1. Obtain a code-signing certificate (OV or EV) and export it as a `.pfx`.
2. Base64-encode it as `WINDOWS_CERTIFICATE`; store the password as
   `WINDOWS_CERTIFICATE_PASSWORD`.
3. The build job writes the PFX to `$RUNNER_TEMP`, imports it with:

   ```powershell
   Import-PfxCertificate -FilePath $pfxPath -CertStoreLocation Cert:\CurrentUser\My -Password $password
   ```

   and appends `WINDOWS_CERTIFICATE_THUMBPRINT=<thumbprint>` to `$GITHUB_ENV`.
4. `tauri.conf.json` runs `scripts/sign-windows.ps1` for every `.exe`, `.msi` and `.dll`. The
   script signs with SHA-256 and the timestamp server in `WINDOWS_TIMESTAMP_URL`
   (default `http://timestamp.digicert.com`).

Without `WINDOWS_CERTIFICATE_THUMBPRINT` the script prints an `UNSIGNED` warning and exits 0,
which is what produces the unsigned Windows fallback.

## Updater signing key

The updater key is independent of the OS code-signing certificates. Generate a minisign keypair
with:

```bash
npm --prefix apps/web run tauri -- signer generate -w ~/.tauri/kanegrowth.key
```

Commit the printed **public** key to `plugins.updater.pubkey` in `tauri.conf.json`; store the
private key file contents as `TAURI_SIGNING_PRIVATE_KEY` and its password as
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.

If the private key is absent the workflow appends
`--config src-tauri/tauri.unsigned.conf.json`, which sets `createUpdaterArtifacts: false`. No
`.sig` files are produced, no `latest.json` is generated, and `SIGNING-STATUS.txt` records
`updater=unsigned`.

### Rotating the updater key

Rotate both halves together or existing clients will reject every update:

1. Generate a new keypair.
2. Replace `plugins.updater.pubkey` in `tauri.conf.json`.
3. Replace the `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` secrets.
4. Publish the next release. Clients older than the release containing the new public key cannot
   verify it; document a manual reinstall for that one release.

## Android signing

The universal release APK is signed with one self-managed, long-lived release key (also the future
Play upload key). The keystore never enters the repository: `prepare-android-signing.mjs` decodes
`ANDROID_KEYSTORE_BASE64` into the runner's temp directory (mode `0600`) and writes the git-ignored
`gen/android/keystore.properties` (mode `0600`). The release job passes `--require-signing` on a
strict release, so a tag without the four Android secrets fails before building instead of
publishing an uninstallable APK. `apksigner verify --print-certs` must pass on the staged APK.

In a preview run without Android production secrets, `release.yml` passes `--preview-signing`
instead: the script generates an ephemeral PKCS12 key (`CN=KaneGrowth Preview`, alias
`kanegrowth-preview`) in `RUNNER_TEMP` and writes `keystore.properties` for it. The staged APK is
`KaneGrowth_<version>_universal-preview.apk` - installable, but explicitly not production-signed.
The preview key changes every run, so uninstall a previous build before installing it.
`--require-signing` still wins when both flags are passed without production secrets.

The AAB is built for a future Play upload but is only a workflow artifact; it is never a release
asset. Changing the key later forces existing sideload users to uninstall and reinstall.

## iOS signing

The `ios-release` job always runs and selects one mode from the secrets:

| Mode | Condition | Result |
|---|---|---|
| `testflight` | `IOS_CERTIFICATE`, `IOS_CERTIFICATE_PASSWORD`, `IOS_MOBILE_PROVISION` **and** `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID`, `APPLE_API_PRIVATE_KEY` | Build `--export-method app-store-connect`, verify, upload with `xcrun altool`. No IPA is attached. |
| `adhoc` | The three iOS signing secrets exist without the App Store Connect trio | Build `--export-method ad-hoc`, verify, attach `KaneGrowth_<version>_ad-hoc.ipa` (installable only on devices whose UDIDs are in the profile). |
| `unavailable` | Any iOS signing secret is missing | Build nothing, attach nothing, record `ios=unavailable` with the missing names. |

TestFlight wins when all six Apple secrets exist: one provisioning profile cannot be both an
ad-hoc and an App Store profile, so an operator never gets both an attached IPA and an upload from
one tag. The job never passes `--no-sign`; an unsigned IPA is never published.

## Signing status

`SIGNING-STATUS.txt` is attached to every release with exactly five component lines:

```
macos=signed
windows=unsigned reason=WINDOWS_CERTIFICATE and WINDOWS_CERTIFICATE_PASSWORD are not configured
updater=unsigned reason=TAURI_SIGNING_PRIVATE_KEY is not configured; updater artifacts and latest.json are disabled
android=unsigned reason=ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS and ANDROID_KEY_PASSWORD are not configured
ios=unavailable reason=IOS_CERTIFICATE, IOS_CERTIFICATE_PASSWORD and IOS_MOBILE_PROVISION are not configured
```

`ios=adhoc` and `ios=testflight` are available states and carry no reason. In preview mode the
Android line is `android=preview-signed reason=<missing names>; signed with an ephemeral preview
key, not for production`. Every `unsigned`, `unavailable` or `preview-signed` value names the
missing secret names, and the verifier rejects a value without `reason=`. A preview is still a real
release; it is simply not silently presented as signed.

## Verifying a published release

macOS:

```bash
codesign --verify --deep --strict --verbose=2 /Applications/KaneGrowth.app
spctl --assess --type execute --verbose=4 /Applications/KaneGrowth.app
xcrun stapler validate /Applications/KaneGrowth.app
```

Windows (PowerShell):

```powershell
Get-AuthenticodeSignature .\KaneGrowth_0.1.0_x64_en-US.msi |
  Format-List Status, StatusMessage, SignerCertificate
```

Updater artifacts:

```bash
node apps/web/src-tauri/scripts/verify-release.mjs \
  --assets-dir <downloaded-assets> \
  --tag v0.1.0 \
  --latest <downloaded-assets>/latest.json \
  --checksums <downloaded-assets>/SHA256SUMS.txt \
  --status <downloaded-assets>/SIGNING-STATUS.txt \
  --expect-updaters
```
