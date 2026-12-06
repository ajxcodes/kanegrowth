import { getSecureStore } from './secureStore'

/**
 * Persistence for the desktop client's refresh token (SEC-11 / BUG-24).
 *
 * The packaged Tauri app runs at `tauri://localhost` / `http://tauri.localhost`, which is
 * cross-site to `api.kanegrowth.app`, so the `SameSite=Lax` refresh cookie is never sent back and
 * the cookie-only refresh path logs the user out at the access-token TTL. Instead the desktop
 * client receives the rotated refresh token in the auth response body and holds it in the OS
 * keychain (Windows Credential Manager / macOS Keychain / Linux Secret Service) through the fixed
 * `keychain_*` Rust commands (SEC-42). Issue #43 routes this through the shared `SecureStore` port;
 * on the web the port's fail-closed adapter throws and the fallback below turns that into null.
 *
 * On the web (non-Tauri) every function is a no-op / returns null: there the httpOnly cookie is
 * the carrier and JS must never hold the refresh token (SEC-18).
 *
 * Every call is defensive. A locked or unavailable keychain (e.g. a minimal Linux desktop with
 * no Secret Service provider) must not break sign-in - it just means the session won't outlive
 * the access-token TTL on that machine, the same as before this fix.
 */

export const getStoredRefreshToken = async (): Promise<string | null> => {
    try {
        const value = await getSecureStore().get('refresh-token')
        return value && value.length > 0 ? value : null
    } catch (error) {
        console.error('[refreshTokenStore] keychain read failed:', error)
        return null
    }
}

export const storeRefreshToken = async (token: string | null | undefined): Promise<void> => {
    try {
        if (token) {
            await getSecureStore().set('refresh-token', token)
        } else {
            await getSecureStore().delete('refresh-token')
        }
    } catch (error) {
        console.error('[refreshTokenStore] keychain write failed:', error)
    }
}

export const clearStoredRefreshToken = async (): Promise<void> => {
    try {
        await getSecureStore().delete('refresh-token')
    } catch (error) {
        console.error('[refreshTokenStore] keychain clear failed:', error)
    }
}
