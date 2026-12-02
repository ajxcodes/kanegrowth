//! Platform selector for the device secret store.
//!
//! On desktop and iOS this is the OS credential store (`keyring`), exactly as before: Android is
//! the only platform where `keyring` 3.x has no native backend and falls back to an in-memory
//! mock. There we use [`FileSecretStore`] rooted at `<app_data_dir>/secure`, which survives a
//! process restart (the SQLCipher key, refresh token and demo seed marker all depend on that).
//!
//! The service/account pairs are unchanged, so existing desktop/iOS Keychain entries keep working
//! and `db_key.rs` / `keychain.rs` keep their fixed names, error tags and traits.

#[cfg(target_os = "android")]
use crate::file_secret_store::FileSecretStore;
#[cfg(target_os = "android")]
use std::path::PathBuf;
#[cfg(target_os = "android")]
use std::sync::Mutex;

/// The Android file-store root, set once during app setup. An unset root fails closed rather than
/// inventing a new location (which would orphan the key for an existing encrypted database).
#[cfg(target_os = "android")]
static ROOT: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Initialises the Android file-backed store. Called once from `lib.rs` setup; desktop and iOS
/// keep using the OS credential store and have no root to initialise.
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
        Some(root) => Ok(FileSecretStore::new(root.clone())),
        None => Err(
            "SECRET_STORE_UNAVAILABLE: the Android secret store root was not initialised"
                .to_string(),
        ),
    }
}

#[cfg(target_os = "android")]
pub fn read(_service: &str, account: &str) -> Result<Option<String>, String> {
    store()?.read(account)
}

#[cfg(target_os = "android")]
pub fn write(_service: &str, account: &str, value: &str) -> Result<(), String> {
    store()?.write(account, value)
}

#[cfg(target_os = "android")]
pub fn delete(_service: &str, account: &str) -> Result<(), String> {
    store()?.delete(account)
}

#[cfg(not(target_os = "android"))]
pub fn read(service: &str, account: &str) -> Result<Option<String>, String> {
    match keyring::Entry::new(service, account) {
        Ok(entry) => match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        },
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(not(target_os = "android"))]
pub fn write(service: &str, account: &str, value: &str) -> Result<(), String> {
    keyring::Entry::new(service, account)
        .and_then(|entry| entry.set_password(value))
        .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "android"))]
pub fn delete(service: &str, account: &str) -> Result<(), String> {
    match keyring::Entry::new(service, account) {
        Ok(entry) => match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        },
        Err(e) => Err(e.to_string()),
    }
}
