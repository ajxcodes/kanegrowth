# Tauri E2E Harness Decision

This document records the harness decision for native Tauri e2e coverage (issue #68).
It complements [`e2e-matrix.md`](e2e-matrix.md), which is the source of truth for scenario coverage.

## Why Playwright alone is not enough

Playwright drives a browser/webview surface. It does **not** exercise the Tauri native shell, IPC
commands, native plugins (SQLCipher store, secure store, biometrics/device credential, deep links,
notifications), or mobile WebView packaging. Native scenarios therefore need a native-capable
harness.

## Tauri desktop

**Decision (smoke-first):** use **WebDriver + `tauri-driver`** for native-shell smoke and critical
flows. Keep Playwright for webview-only UI coverage where it remains useful.

- **Harness:** `tauri-driver` (Tauri's WebDriver proxy) with a WebDriver client (e.g. WebdriverIO or
  a small `selenium-webdriver`/wdio runner) driving the built Tauri app.
- **What it covers:** real app launch, native window, Tauri IPC-backed flows, navigation, local data
  CRUD smoke, lock/unlock smoke, and (server-paired row) auth/sync/workspace/receipts smoke.
- **Prerequisites:** built desktop binary (`pnpm --filter kanegrowth-web run tauri:build` or debug build),
  `tauri-driver` installed (`cargo install tauri-driver`), and a WebDriver-capable runner.
  Linux CI requires WebKitWebDriver (`webkit2gtk-driver`) and a virtual display (`xvfb-run`).
- **Entry point / command (planned):** `pnpm --filter kanegrowth-web run test:e2e:tauri-desktop` for local
  smoke; Linux CI smoke command: `xvfb-run -a pnpm --filter kanegrowth-web run test:e2e:tauri-desktop`.
  Until the scripted runner is wired, run the smoke checklist manually against a built binary.
- **CI job name (planned, non-required):** `Tauri Desktop E2E Smoke` (and
  `Tauri Desktop E2E Smoke (Server)` for the server-paired row).
- **Tradeoffs:** exercises the real native shell but is more environment-sensitive than Playwright
  (display/server/toolchain). macOS/Windows runners are follow-up; Linux is the first CI target.
- **Promotion:** keep non-required until the smoke suite is stable; promotion to a required check is
  a follow-up ops change.

## Tauri mobile (Android / iOS)

**Decision (smoke-first):** use **Maestro** for smoke/critical-path tests on Android emulator first,
then iOS simulator. **Appium** is the heavier alternative when deeper device-farm/control is needed.

- **Harness:** Maestro flows (YAML) for launch/navigation/smoke assertions. Appium reserved for cases
  needing richer native automation or device-farm integration.
- **What it covers:** app launch, first-run local-only flow, navigation, local data CRUD smoke,
  lock/unlock smoke, offline restart, and (server-paired row) auth/sync/workspace/receipts smoke.
- **Prerequisites:** built APK/AAB or simulator app (see `docs/mobile/building-the-mobile-app.md`),
  Android emulator (AVD) / iOS simulator, Maestro CLI installed (`curl -Ls "https://get.maestro.mobile.dev" | bash`).
- **Entry point / command (planned):**
  - Android smoke: `maestro test apps/mobile-e2e/maestro/smoke-android.yaml`
  - iOS smoke: `maestro test apps/mobile-e2e/maestro/smoke-ios.yaml`
  - Server-paired Android smoke (planned): `maestro test apps/mobile-e2e/maestro/smoke-android-server.yaml`
  Until flows are wired, use the manual device smoke checklist.
- **CI job name (planned, non-required):** `Tauri Mobile E2E Smoke (Android)` (and
  `Tauri Mobile E2E Smoke (Android, Server)` for the server-paired row).
- **Tradeoffs:** Maestro is fast to author and good for smoke; it has weaker support for deep native
  introspection than Appium. Appium adds setup cost but fits device farms and richer assertions.
  No Firebase Test Lab / BrowserStack device-farm provisioning is wired in this change.
- **Promotion:** keep non-required until stable on emulator/simulator; device-farm promotion is a
  follow-up.

## Manual fallback

The manual mobile checklist remains the fallback and release-confidence path:
[`docs/mobile/device-smoke-checklist.md`](../mobile/device-smoke-checklist.md).
