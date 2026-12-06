# Mobile device smoke checklist (AC4)

This is the on-device verification for issue #27. Build the **demo** flavour (it seeds the demo
household and disables the app lock), install it, and work through the steps in order.

## Automated e2e (smoke-first)

Automated native coverage is tracked in [`docs/testing/e2e-matrix.md`](../testing/e2e-matrix.md)
(Tauri mobile / Tauri mobile+server rows). The chosen harness is **Maestro** for Android emulator
smoke first (iOS simulator follow-up); **Appium** is the heavier alternative for deeper/device-farm
coverage. Planned smoke commands (once flows are wired): `maestro test apps/mobile-e2e/maestro/smoke-android.yaml`
and `maestro test apps/mobile-e2e/maestro/smoke-ios.yaml`. Until then, this manual checklist is the
fallback. See [`docs/testing/tauri-e2e-harness.md`](../testing/tauri-e2e-harness.md) for the decision.

```bash
pnpm --filter kanegrowth-web run tauri:android -- build --debug --config src-tauri/tauri.mobile-demo.conf.json
pnpm --filter kanegrowth-web run tauri:ios -- build --target aarch64-sim --no-sign --config src-tauri/tauri.mobile-demo.conf.json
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

## Shipping flavour and security (issue #42)

The demo checks above prove the seed and the encrypted store. The security slice needs the
**shipping** `mobile` flavour (not the demo), because only that flavour enables the app lock and
starts empty. Build and install it, then run these checks in order.

```bash
./apps/web/scripts/build-android-debug.sh
adb install -r "$(find apps/web/src-tauri/gen/android/app/build/outputs/apk -path '*/debug/*' -name '*.apk' -print -quit)"
adb shell am start -n com.kanegrowth.app/.MainActivity
```

1. **Encrypted DB + Keystore envelope.** The first 16 bytes of `kanegrowth-local.sqlite3` must not
   be the ASCII `SQLite format 3`. The `secure/local-db-key` file must start with `KGSE1`
   (`4b47 5345 31`) and be longer than 64 bytes; a 64-byte ASCII hex file means the Keystore
   envelope was bypassed and the check fails.
   ```bash
   adb shell run-as com.kanegrowth.app ls -la
   adb exec-out run-as com.kanegrowth.app cat kanegrowth-local.sqlite3 | head -c 16 | xxd
   adb exec-out run-as com.kanegrowth.app cat secure/local-db-key | head -c 5 | xxd
   adb exec-out run-as com.kanegrowth.app cat secure/local-db-key | wc -c
   ```
2. **Cold start locks before the dashboard.** Force-stop and relaunch. The lock screen (not the
   dashboard) appears; unlock with biometrics or the device PIN/pattern. Enter a wrong app PIN five
   times and confirm the visible countdown.
3. **Backgrounding locks immediately.** Press Home, wait two seconds, and relaunch. The lock screen
   reappears before any balance or transaction is rendered.
4. **Device-credential fallback.** Remove biometric enrolment (or use a device without it) but keep a
   device screen lock/PIN/pattern/passcode configured, then relaunch. The lock screen must say
   “Biometrics aren’t available…” and offer “Unlock with device PIN or pattern” only when that
   real device credential exists. Tap it, complete the OS credential prompt successfully, and
   confirm the app returns to the dashboard (not “Locked in the background”). On a device with no
   screen lock and no biometrics, the lock screen must not offer device authentication and the app
   PIN (or recovery code) is the only path.
5. **First run works offline and sign-in is optional.** Enable airplane mode, force-stop, relaunch,
   choose “Continue without an account”, complete lock setup (save the recovery code), and confirm
   the local dashboard renders with no server. Re-enable the network and use “Sign in to sync”; then
   switch back to local-only and confirm the original local rows are unchanged.
6. **Missing key fails closed and recovery restores access.** Move `secure/local-db-key` aside,
   relaunch: the app must show the non-destructive `DB_KEY_MISSING` recovery screen, never a
   plaintext dashboard and never an automatic rebuild. Enter the saved recovery code, confirm the
   dashboard returns, then remove the backup file.
   ```bash
   adb shell run-as com.kanegrowth.app mv secure/local-db-key secure/local-db-key.bak
   adb shell am force-stop com.kanegrowth.app
   adb shell am start -n com.kanegrowth.app/.MainActivity
   adb shell run-as com.kanegrowth.app rm -f secure/local-db-key.bak
   ```
7. **iOS simulator: Keychain, Face ID and background lock.** Enrol Face ID
   (Features → Face ID → Enrolled), relaunch, and confirm the prompt appears. Background with
   Cmd+Shift+H and relaunch: the lock reappears. Complete first run with the simulator network
   offline, restart, and confirm the same local data is listed — this proves the simulator Keychain
   retained the SQLCipher key. Physical-device/TestFlight remains issue #27.

## System bars and insets (issue #48)

The Android shell is edge-to-edge, so the app's own header starts at the top of the window. The
native layer measures the status bar, navigation bar and display cutout and publishes them as CSS
pixels; the web layer pads the shell from those values. Check the measurement first:

```bash
adb logcat -s KaneGrowthInsets:I
```

Each changed measurement logs the JSON the web layer receives, for example
`{"top":24,"right":0,"bottom":48,"left":0}`.

1. **Portrait:** the header (hamburger, brand, bell, Docs) is entirely below the status bar and the
   hamburger opens the navigation drawer, whose workspace switcher and user row are also clear.
2. **Landscape:** rotate the device; the header is still below the status bar, and on a cutout
   device no header control is drawn inside the cutout.
3. **3-button navigation:** switch the system navigation mode to 3-button; the last row of a long
   transaction list scrolls clear above the navigation bar.
4. **Gesture navigation:** switch back; the last row stays clear of the gesture area.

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
