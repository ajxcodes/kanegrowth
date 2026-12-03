# Releasing KaneGrowth desktop builds

The release pipeline lives in `.github/workflows/release.yml`. It builds real Tauri installers on
three operating systems and publishes them to one GitHub Release.

## Version and tag flow

The version is single-sourced from the root `VERSION` record (issue #50 — see
[docs/versioning.md](../versioning.md)):

```
client=0.1.0
server=0.1.0
api=1
```

`npm run version:sync` derives the root and web `package.json` files, both lockfiles,
`tauri.conf.json`, both component `Cargo.toml` files, the `kanegrowth`/`kanegrowth-api`
`Cargo.lock` entries and the Android `versionName` fallback. `npm run version:check` fails CI on
any drift.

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
manually from **Actions → Desktop Release → Run workflow** with the `tag` input (for example
`client-v0.1.0`); the tag must already exist. A client-only change means only `client` moved in
`VERSION`, so only this workflow (and `mobile.yml`) republishes; the server keeps its version
and image.

## What the pipeline produces

1. **prepare** checks out the tag, validates the version, creates a **draft** GitHub Release (or
   reuses an existing draft), and detects whether the macOS, Windows and updater secrets are set.
2. **build** runs a matrix:
   - `ubuntu-22.04` → `.deb`, `.rpm`, `.AppImage`
   - `macos-15` → `aarch64` `.dmg`
   - `macos-15` → `x86_64` `.dmg` (cross-built on the arm64 `macos-15` host; the Rust matrix
     installs the `x86_64-apple-darwin` target. Use `macos-15-intel` if a native Intel host is
     required.)
   - `windows-latest` → `.msi`, NSIS `-setup.exe`
   Each leg uploads its installers and updater `.sig` files to the draft. The draft stays hidden
   if any leg fails.
3. **publish** downloads the draft assets and generates:
   - `SIGNING-STATUS.txt` — signed/unsigned state for macOS, Windows and the updater
   - `latest.json` — updater manifest (only when updater signing is configured)
   - `SHA256SUMS.txt` — every asset by basename
   It then runs `verify-release.mjs`; only if verification passes are the generated files uploaded
   and the release switched from draft to published (`gh release edit --draft=false --latest`).
4. **smoke-linux** downloads the published `.deb`, installs the previous release if one exists,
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
  --expect-updaters
```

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

## Rollback

- **Before publish:** delete or ignore the draft; fix the build and rerun the workflow. Nothing
  public was created.
- **After publish:** do not reuse or force-push a published tag. Delete the bad release, fix the
  problem, bump the version, and publish a new tag. `latest.json` follows the newest published
  release, so clients stop offering the broken version as soon as the replacement is live.
- If only `latest.json` or a checksum is wrong, re-run the workflow for the same draft tag after
  deleting the generated assets; a published release must be superseded instead.

See [release-signing.md](release-signing.md) for the secrets and signature verification commands.
