/**
 * Issue #43: gates the app lock. Enabled only in the desktop build (`.env.desktop` sets
 * `VITE_APP_LOCK=true`); the web/demo and standalone Playwright builds leave it unset. It is a
 * separate flag from the dormant `VITE_LOCAL_PIN` (BUG-31) — the app lock never touches the
 * SQLCipher key and never calls `db_set_key`.
 *
 * The lock also requires local-only mode; `AppLockGate` checks both.
 */
export const isAppLockEnabled = (): boolean => import.meta.env.VITE_APP_LOCK === 'true'
