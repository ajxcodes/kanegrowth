//! SEC-11 / BUG-24: the packaged desktop app is cross-site to `api.kanegrowth.app`, so the
//! `SameSite=Lax` refresh cookie is never sent and the cookie-only refresh path logs the user
//! out at the access-token TTL. Instead the desktop client receives the rotated refresh token in
//! the auth response body and stores it here, in the OS-provided credential store:
//! Windows Credential Manager, macOS Keychain, or the Linux Secret Service.
//!
//! SEC-42: these commands manage exactly two fixed entries — the refresh token and the
//! server-signed offline session grant (issue #18). They take **no caller-supplied key**, so the
//! webview cannot use them as a generic OS-credential-store read/write/delete primitive over the
//! highest-value store on the machine. `db_key.rs` owns a separate, equally fixed entry for the
//! SQLCipher key.
//!
//! The frontend (`src/lib/refreshTokenStore.ts`, `src/lib/offlineGrant.ts`) treats every failure
//! as non-fatal - a locked or unavailable keychain just means the session won't outlive the
//! access-token TTL / won't restore offline on that machine, which is the pre-fix behaviour.
//! Nothing here ever falls back to plaintext storage.

use crate::secret_store;

// NOTE: The keychain service / account were renamed during the rebrand (previous values were the
// pre-rebrand app identifier and `<old-brand>_refresh_token`). Dropping any pre-rebrand sessions on
// upgrade is intentional: KaneGrowth is a new fork with no existing installs, so no migration is provided.

/// Keychain service name. Matches the Tauri bundle identifier so the entry is easy to locate in
/// Credential Manager / Keychain Access when debugging.
const SERVICE: &str = "com.kanegrowth.app";

/// The desktop refresh token entry. Fixed in Rust, never passed from the webview (SEC-42).
const REFRESH_TOKEN_ACCOUNT: &str = "kanegrowth_refresh_token";

/// The offline session grant entry (issue #18). Fixed in Rust, never passed from the webview.
const OFFLINE_GRANT_ACCOUNT: &str = "kanegrowth_offline_grant";

/// Issue #43: the app-lock PIN verifier entry. Fixed in Rust, never passed from the webview.
const LOCK_VERIFIER_ACCOUNT: &str = "kanegrowth_lock_verifier";

/// Issue #43: the app-lock configuration entry (configured flag, inactivity window, PIN flag).
const LOCK_CONFIG_ACCOUNT: &str = "kanegrowth_lock_config";

/// SEC-42: the app-lock entries are addressed by a fixed allow-list, never by a caller-supplied
/// account name. The webview picks a logical kind; Rust decides which fixed entry that names.
fn lock_account(kind: &str) -> Result<&'static str, String> {
    match kind {
        "lock-verifier" => Ok(LOCK_VERIFIER_ACCOUNT),
        "lock-config" => Ok(LOCK_CONFIG_ACCOUNT),
        _ => Err("unsupported secure-store entry".to_string()),
    }
}

/// Store (or overwrite) the desktop refresh token in the OS keychain.
#[tauri::command]
pub fn keychain_set(value: String) -> Result<(), String> {
    secret_store::write(SERVICE, REFRESH_TOKEN_ACCOUNT, &value).map_err(|e| e.to_string())
}

/// Read the stored refresh token, or `None` when there is no such entry.
#[tauri::command]
pub fn keychain_get() -> Result<Option<String>, String> {
    secret_store::read(SERVICE, REFRESH_TOKEN_ACCOUNT).map_err(|e| e.to_string())
}

/// Delete the stored refresh token. A missing entry is treated as success (idempotent).
#[tauri::command]
pub fn keychain_delete() -> Result<(), String> {
    secret_store::delete(SERVICE, REFRESH_TOKEN_ACCOUNT).map_err(|e| e.to_string())
}

/// Store (or overwrite) the server-signed offline session grant in the OS keychain.
#[tauri::command]
pub fn offline_grant_set(value: String) -> Result<(), String> {
    secret_store::write(SERVICE, OFFLINE_GRANT_ACCOUNT, &value).map_err(|e| e.to_string())
}

/// Read the stored offline session grant, or `None` when there is no such entry.
#[tauri::command]
pub fn offline_grant_get() -> Result<Option<String>, String> {
    secret_store::read(SERVICE, OFFLINE_GRANT_ACCOUNT).map_err(|e| e.to_string())
}

/// Delete the stored offline session grant. A missing entry is treated as success (idempotent).
#[tauri::command]
pub fn offline_grant_delete() -> Result<(), String> {
    secret_store::delete(SERVICE, OFFLINE_GRANT_ACCOUNT).map_err(|e| e.to_string())
}

/// Store (or overwrite) one of the fixed app-lock entries in the OS keychain.
#[tauri::command]
pub fn secure_store_set(kind: String, value: String) -> Result<(), String> {
    secret_store::write(SERVICE, lock_account(&kind)?, &value).map_err(|e| e.to_string())
}

/// Read one of the fixed app-lock entries, or `None` when there is no such entry.
#[tauri::command]
pub fn secure_store_get(kind: String) -> Result<Option<String>, String> {
    secret_store::read(SERVICE, lock_account(&kind)?).map_err(|e| e.to_string())
}

/// Delete one of the fixed app-lock entries. A missing entry is treated as success (idempotent).
#[tauri::command]
pub fn secure_store_delete(kind: String) -> Result<(), String> {
    secret_store::delete(SERVICE, lock_account(&kind)?).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn keychain_service_and_fixed_accounts_are_pinned() {
        assert_eq!(super::SERVICE, "com.kanegrowth.app");
        // SEC-42: the account names are Rust constants, not webview-supplied arguments.
        assert_eq!(super::REFRESH_TOKEN_ACCOUNT, "kanegrowth_refresh_token");
        assert_eq!(super::OFFLINE_GRANT_ACCOUNT, "kanegrowth_offline_grant");
        assert_eq!(super::LOCK_VERIFIER_ACCOUNT, "kanegrowth_lock_verifier");
        assert_eq!(super::LOCK_CONFIG_ACCOUNT, "kanegrowth_lock_config");
    }

    /// SEC-42: the secure-store commands accept only the two lock kinds. A webview cannot use
    /// them to read or overwrite the refresh token, the offline grant or the SQLCipher key.
    #[test]
    fn secure_store_accepts_only_the_lock_entries() {
        assert_eq!(
            super::lock_account("lock-verifier"),
            Ok("kanegrowth_lock_verifier")
        );
        assert_eq!(
            super::lock_account("lock-config"),
            Ok("kanegrowth_lock_config")
        );

        for rejected in [
            "local-db-key",
            "refresh-token",
            "offline-grant",
            "kanegrowth_lock_verifier",
            "",
        ] {
            assert!(
                super::lock_account(rejected).is_err(),
                "{rejected:?} must not resolve to a keychain entry"
            );
        }
    }

    /// TR-25: every entry goes through the platform selector, so the refresh token and app-lock
    /// entries persist on Android instead of landing in `keyring`'s in-memory mock.
    #[test]
    fn keychain_entries_go_through_the_platform_secret_store() {
        let source = include_str!("keychain.rs");
        assert!(source.contains("secret_store::"));
        let forbidden = ["keyring", "::", "Entry"].concat();
        assert!(!source.contains(&forbidden));
    }
}
