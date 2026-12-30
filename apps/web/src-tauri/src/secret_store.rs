//! Platform selector for the device secret store.
//!
//! On desktop and iOS this is the OS credential store (`keyring-core` plus the platform store
//! crates), exactly as before: Android is the only platform where keyring has no native backend
//! and would fall back to an in-memory mock. There we use [`FileSecretStore`] rooted at
//! `<app_data_dir>/secure`, wrapped by the Android Keystore codec, which survives a process
//! restart (the SQLCipher key, refresh token and demo seed marker all depend on that).
//!
//! The service/account pairs are unchanged, so existing desktop/iOS Keychain entries keep working
//! and `db_key.rs` / `keychain.rs` keep their fixed names, error tags and traits. On Android a
//! pre-#42 plaintext QA install is wrapped exactly once by [`MIGRATION`]; if the Keystore is
//! unreachable the migration is sticky and every read fails closed.
//!
//! Android stores the envelope `KGSE1` + `0x01 || 12-byte IV || AES-256-GCM ciphertext+tag`; the
//! Keystore key has no export API. iOS keeps using the Keychain through
//! `apple-native-keyring-store`'s `protected` store.

#[cfg(target_os = "android")]
use crate::android_keystore::AndroidKeystoreCodec;
#[cfg(target_os = "android")]
use crate::file_secret_store::FileSecretStore;
#[cfg(target_os = "android")]
use std::path::PathBuf;
#[cfg(not(target_os = "android"))]
use std::sync::OnceLock;
#[cfg(target_os = "android")]
use std::sync::{Arc, Mutex, OnceLock};

/// The Android file-store root, set once during app setup. An unset root fails closed rather than
/// inventing a new location (which would orphan the key for an existing encrypted database).
#[cfg(target_os = "android")]
static ROOT: Mutex<Option<PathBuf>> = Mutex::new(None);

/// One-time plaintext -> Keystore migration. `OnceLock` makes a failure sticky for the process, so
/// a later read cannot silently skip the migration and read legacy data as if it were wrapped.
#[cfg(target_os = "android")]
static MIGRATION: OnceLock<Result<(), String>> = OnceLock::new();

/// Every fixed account the app can have written before the envelope existed.
#[cfg(target_os = "android")]
const LEGACY_ACCOUNTS: &[&str] = &[
    "local-db-key",
    "kanegrowth_refresh_token",
    "kanegrowth_offline_grant",
    "kanegrowth_lock_verifier",
    "kanegrowth_lock_config",
];

/// Initialises the Android file-backed store. Called once from `lib.rs` setup.
#[cfg(target_os = "android")]
pub fn init(root: PathBuf) {
    let mut guard = ROOT.lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some(root);
}

#[cfg(target_os = "android")]
fn store() -> Result<FileSecretStore, String> {
    let guard = ROOT.lock().map_err(|_| {
        "SECRET_STORE_UNAVAILABLE: the Android secret store lock is poisoned".to_string()
    })?;
    match guard.as_ref() {
        Some(root) => Ok(FileSecretStore::new(
            root.clone(),
            Arc::new(AndroidKeystoreCodec::new()),
        )),
        None => Err(
            "SECRET_STORE_UNAVAILABLE: the Android secret store root was not initialised"
                .to_string(),
        ),
    }
}

/// Wraps pre-#42 plaintext entries once, before the first read. A failure (missing Keystore,
/// malformed legacy file) is cached and returned on every later call, so the key path fails closed.
#[cfg(target_os = "android")]
fn ensure_migrated() -> Result<(), String> {
    MIGRATION
        .get_or_init(|| store()?.migrate_legacy_plaintext(LEGACY_ACCOUNTS))
        .clone()
}

#[cfg(target_os = "android")]
pub fn read(_service: &str, account: &str) -> Result<Option<String>, String> {
    ensure_migrated()?;
    store()?.read(account)
}

#[cfg(target_os = "android")]
pub fn write(_service: &str, account: &str, value: &str) -> Result<(), String> {
    ensure_migrated()?;
    store()?.write(account, value)
}

#[cfg(target_os = "android")]
pub fn delete(_service: &str, account: &str) -> Result<(), String> {
    ensure_migrated()?;
    store()?.delete(account)
}

#[cfg(not(target_os = "android"))]
static DEFAULT_STORE: OnceLock<Result<(), String>> = OnceLock::new();

#[cfg(not(target_os = "android"))]
fn ensure_store() -> Result<(), String> {
    DEFAULT_STORE.get_or_init(init_store).clone()
}

#[cfg(target_os = "macos")]
fn init_store() -> Result<(), String> {
    let store = apple_native_keyring_store::keychain::Store::new().map_err(|e| e.to_string())?;
    keyring_core::set_default_store(store);
    Ok(())
}

#[cfg(target_os = "ios")]
fn init_store() -> Result<(), String> {
    let store = apple_native_keyring_store::protected::Store::new().map_err(|e| e.to_string())?;
    keyring_core::set_default_store(store);
    Ok(())
}

#[cfg(target_os = "windows")]
fn init_store() -> Result<(), String> {
    let store = windows_native_keyring_store::Store::new().map_err(|e| e.to_string())?;
    keyring_core::set_default_store(store);
    Ok(())
}

#[cfg(all(
    unix,
    not(any(target_os = "macos", target_os = "ios", target_os = "android"))
))]
fn init_store() -> Result<(), String> {
    let store = zbus_secret_service_keyring_store::Store::new().map_err(|e| e.to_string())?;
    keyring_core::set_default_store(store);
    Ok(())
}

#[cfg(not(target_os = "android"))]
pub fn read(service: &str, account: &str) -> Result<Option<String>, String> {
    ensure_store()?;
    match keyring_core::Entry::new(service, account) {
        Ok(entry) => match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        },
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(not(target_os = "android"))]
pub fn write(service: &str, account: &str, value: &str) -> Result<(), String> {
    ensure_store()?;
    keyring_core::Entry::new(service, account)
        .and_then(|entry| entry.set_password(value))
        .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "android"))]
pub fn delete(service: &str, account: &str) -> Result<(), String> {
    ensure_store()?;
    match keyring_core::Entry::new(service, account) {
        Ok(entry) => match entry.delete_credential() {
            Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        },
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    /// TR-5: the Android Keystore contract is pinned in source. The Kotlin object is the only
    /// holder of the key, R8 must keep the JNI target, and Rust resolves the app class through the
    /// class loader rather than a bare `FindClass`.
    #[test]
    fn android_keystore_contract_is_pinned() {
        let kotlin = include_str!(
            "../gen/android/app/src/main/java/com/kanegrowth/app/KeystoreSecretStore.kt"
        );
        for literal in [
            "AndroidKeyStore",
            "AES/GCM/NoPadding",
            "KeyGenParameterSpec",
            "setRandomizedEncryptionRequired(true)",
            "setUserAuthenticationRequired(false)",
        ] {
            assert!(
                kotlin.contains(literal),
                "Kotlin bridge must contain {literal}"
            );
        }

        let proguard = include_str!("../gen/android/app/proguard-rules.pro");
        assert!(proguard.contains("-keep class com.kanegrowth.app.KeystoreSecretStore"));

        let selector = include_str!("secret_store.rs");
        let android_branch = selector
            .split("#[cfg(not(target_os = \"android\"))]")
            .next()
            .expect("the Android branch precedes the keyring branch");
        assert!(android_branch.contains("AndroidKeystoreCodec"));
        let keyring_branch = selector
            .split("#[cfg(not(target_os = \"android\"))]")
            .skip(1)
            .collect::<Vec<_>>()
            .join("\n");
        assert!(!keyring_branch.is_empty(), "the non-Android branch exists");
        assert!(keyring_branch.contains("keyring_core::Entry"));
        assert!(keyring_branch.contains("apple_native_keyring_store::protected"));
        assert!(keyring_branch.contains("zbus_secret_service_keyring_store::Store::new"));

        let codec = include_str!("android_keystore.rs");
        assert!(codec.contains("attach_current_thread"));
        assert!(codec.contains("loadClass"));
        assert!(!codec.contains("FindClass"));
    }
}
