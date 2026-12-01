# Release signing

KaneGrowth ships signed desktop installers when the release secrets below are configured. When
they are absent the release workflow still builds and publishes the installers, but records the
unsigned state in `SIGNING-STATUS.txt` (see [Unsigned fallback](#unsigned-fallback)).

Signing is performed at build time by Tauri and `apps/web/src-tauri/scripts/sign-windows.ps1`;
nothing in this repository contains a private key or certificate.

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

`WINDOWS_CERTIFICATE_THUMBPRINT` is not a secret: the Windows build job imports the PFX and
exports the certificate thumbprint to the job environment so `sign-windows.ps1` can select it.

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

## Unsigned fallback

`SIGNING-STATUS.txt` is attached to every release with one line per component:

```
macos=signed
windows=unsigned reason=WINDOWS_CERTIFICATE and WINDOWS_CERTIFICATE_PASSWORD are not configured
updater=unsigned reason=TAURI_SIGNING_PRIVATE_KEY is not configured; updater artifacts and latest.json are disabled
```

The smoke checks read this file to decide whether to assert Gatekeeper/notarization or
Authenticode. An unsigned release is still a real release; it is simply not silently presented as
signed.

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
