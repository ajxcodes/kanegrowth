# Mobile device smoke checklist (AC4)

This is the on-device verification for issue #27. Build the **demo** flavour (it seeds the demo
household and disables the app lock), install it, and work through the steps in order.

```bash
npm --prefix apps/web run tauri:android -- build --debug --config src-tauri/tauri.mobile-demo.conf.json
npm --prefix apps/web run tauri:ios -- build --target aarch64-sim --no-sign --config src-tauri/tauri.mobile-demo.conf.json
```

`tauri android build` defaults to a **release** APK, and a release APK is not debuggable, so
`adb shell run-as` (step 4) rejects it with `run-as: package not debuggable: com.kanegrowth.app`.
The `--debug` flag above is required for the encryption proof; the demo `--config` still applies,
so the debug build seeds the demo household and disables the app lock just like the release demo
artefact.

## Install

1. Android:
   `adb install -r "$(find apps/web/src-tauri/gen/android/app/build/outputs/apk -path '*/debug/*' -name '*.apk' -print -quit)"`
2. iOS simulator:
   `xcrun simctl install booted apps/web/src-tauri/gen/apple/build/arm64-sim/KaneGrowth.app`
   Device: open `gen/apple/KaneGrowth.xcodeproj` in Xcode, pick your team, Run on the device.

## Checks

3. **First launch seeds once.** The dashboard shows the canonical demo household: 6 accounts and 62
   transactions.
4. **The store is encrypted.** On Android (debug build), list the app-private data directory first
   so the real file name and location are visible, then read the first 16 bytes of that file:
   `adb shell run-as com.kanegrowth.app ls -la`
   `adb exec-out run-as com.kanegrowth.app cat kanegrowth-local.sqlite3 | head -c 16 | xxd`
   The demo flavour resolves `appMode` to `local` (`VITE_STANDALONE_LOCAL=true`), and
   `resolveLocalDbFilename('local')` is `kanegrowth-local.sqlite3` — not the cloud-mode
   `kanegrowth.sqlite3` an earlier revision of this checklist named. On Android, Tauri's
   `app_data_dir()` resolves to `getDataDir()`, so the store sits at the data-dir root:
   `/data/user/0/com.kanegrowth.app/kanegrowth-local.sqlite3`. The `files/` subdirectory contains
   only Tauri's `profileInstalled` marker, not the database. The first 16 bytes must NOT be the
   ASCII `SQLite format 3`; they are SQLCipher ciphertext, for example the measured header
   `906d 17d1 fdf1 e5a5 e9d8 81fb 9cd8 3522`.
5. **A restart keeps the data and the key.** Force-stop
   (`adb shell am force-stop com.kanegrowth.app`) and relaunch: the same demo data is listed, with
   no recovery screen and no duplicate seed. This is what proves the Android file-backed secret
   store persisted the SQLCipher key across the process restart.
6. **Clear demo data stays cleared.** Settings → Clear demo data, force-stop, relaunch: the app
   stays empty (the `standaloneDemoSeed` marker is `dismissed`; it must not re-seed).
7. **Reset restores exactly once.** Settings → Reset demo data: the canonical household returns
   once, and a further restart still shows one copy.

## Linux-only host: KVM emulator path

No physical device is required. Create/start an x86_64 AVD (for example `kg27`, KVM-accelerated),
then install the x86_64 APK or let `tauri android dev` target it:

```bash
emulator -avd kg27 -no-snapshot -no-boot-anim &
adb wait-for-device
adb install -r "$(find apps/web/src-tauri/gen/android/app/build/outputs/apk -path '*/debug/*' -name '*.apk' -print -quit)"
```

The emulator's app-private files are readable with `adb shell run-as com.kanegrowth.app …`, so the
encryption byte check (step 4) and the restart checks (steps 5-7) work there too.
