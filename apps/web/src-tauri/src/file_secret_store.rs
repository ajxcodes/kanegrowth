//! A small, owner-only file store for secrets on platforms whose OS credential store is
//! unavailable.
//!
//! Android is the reason this exists: `keyring` 3.x has no Android backend and silently falls back
//! to its in-memory `mock` store, which loses the SQLCipher key, the refresh token and the demo
//! seed marker on every process restart. Android's per-app sandbox plus file-based encryption
//! protect a `0600` file in the app-private data directory, which is strictly better than an
//! in-memory mock. Wrapping the file in an Android Keystore key is a documented follow-up.
//!
//! The module is compiled on every platform so the invariants below are unit-tested on Linux; only
//! [`crate::secret_store`] decides when Android actually uses it.
//!
//! Invariants:
//! - the root directory is created `0700`;
//! - a value is written atomically (temp file in the root → fsync → rename) with mode `0600`;
//! - account names are restricted to `[a-z0-9_-]{1,64}`, so they cannot escape the root;
//! - a missing file is `Ok(None)`; an empty or unreadable file is an error (never silently "no
//!   key", which would orphan an encrypted database);
//! - delete is idempotent.

use std::fs;
use std::io::Write;
use std::path::PathBuf;

/// A directory of one-file-per-account secrets, rooted at an app-private path.
pub struct FileSecretStore {
    root: PathBuf,
}

impl FileSecretStore {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    fn path(&self, account: &str) -> Result<PathBuf, String> {
        if !is_valid_account(account) {
            return Err(format!("invalid secret account name: {account:?}"));
        }
        Ok(self.root.join(account))
    }

    /// Returns the stored value, or `None` when no such secret exists.
    pub fn read(&self, account: &str) -> Result<Option<String>, String> {
        let path = self.path(account)?;
        match fs::read_to_string(&path) {
            Ok(value) if value.is_empty() => Err(format!(
                "secret {account:?} is empty or corrupt at {}",
                path.display()
            )),
            Ok(value) => Ok(Some(value)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("could not read secret {account:?}: {e}")),
        }
    }

    /// Atomically writes `value`, creating the root with owner-only permissions first.
    pub fn write(&self, account: &str, value: &str) -> Result<(), String> {
        if value.is_empty() {
            return Err(format!("refusing to store an empty secret {account:?}"));
        }
        let path = self.path(account)?;
        create_root(&self.root)?;

        let temp = self
            .root
            .join(format!(".{account}.tmp-{}", std::process::id()));
        // A crashed previous write may have left its temp file behind; a stale file must not block
        // every later write.
        let _ = fs::remove_file(&temp);
        let result = (|| -> Result<(), String> {
            let mut file = open_owner_only(&temp)?;
            file.write_all(value.as_bytes())
                .map_err(|e| format!("could not write secret {account:?}: {e}"))?;
            file.sync_all()
                .map_err(|e| format!("could not flush secret {account:?}: {e}"))?;
            fs::rename(&temp, &path)
                .map_err(|e| format!("could not commit secret {account:?}: {e}"))?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temp);
        }
        result
    }

    /// Removes the secret. Deleting an absent secret is success.
    pub fn delete(&self, account: &str) -> Result<(), String> {
        let path = self.path(account)?;
        match fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("could not delete secret {account:?}: {e}")),
        }
    }
}

/// Account names are fixed lower-case identifiers so they can never traverse out of the root.
fn is_valid_account(account: &str) -> bool {
    !account.is_empty()
        && account.len() <= 64
        && account
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

#[cfg(unix)]
fn create_root(root: &std::path::Path) -> Result<(), String> {
    use std::os::unix::fs::DirBuilderExt;
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true).mode(0o700);
    builder
        .create(root)
        .map_err(|e| format!("could not create secret store at {}: {e}", root.display()))
}

#[cfg(not(unix))]
fn create_root(root: &std::path::Path) -> Result<(), String> {
    fs::create_dir_all(root)
        .map_err(|e| format!("could not create secret store at {}: {e}", root.display()))
}

#[cfg(unix)]
fn open_owner_only(path: &std::path::Path) -> Result<fs::File, String> {
    use std::os::unix::fs::OpenOptionsExt;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(|e| format!("could not create secret file {}: {e}", path.display()))
}

#[cfg(not(unix))]
fn open_owner_only(path: &std::path::Path) -> Result<fs::File, String> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| format!("could not create secret file {}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "kanegrowth-secret-store-test-{label}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            TempDir(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn store(dir: &TempDir) -> FileSecretStore {
        FileSecretStore::new(dir.0.clone())
    }

    #[test]
    fn persists_a_secret_across_store_instances() {
        let dir = TempDir::new("persist");
        let key = "0123456789abcdef".repeat(4);

        store(&dir).write("local-db-key", &key).unwrap();
        // A second store on the same root models a fresh process: nothing is cached in memory.
        let reopened = FileSecretStore::new(dir.0.clone());

        assert_eq!(reopened.read("local-db-key").unwrap(), Some(key));
    }

    #[test]
    fn returns_none_for_an_absent_secret() {
        let dir = TempDir::new("absent");
        create_root(&dir.0).unwrap();

        assert_eq!(store(&dir).read("local-db-key").unwrap(), None);
    }

    #[test]
    fn rejects_account_names_that_escape_the_store_directory() {
        let dir = TempDir::new("accounts");
        let store = store(&dir);

        for account in ["", "..", "../x", "a/b", "a\\b", "LOCAL-DB-KEY"] {
            assert!(
                store.write(account, "value").is_err(),
                "{account:?} must be rejected"
            );
            assert!(store.read(account).is_err(), "{account:?} must be rejected");
            assert!(
                store.delete(account).is_err(),
                "{account:?} must be rejected"
            );
        }
        assert!(store.write(&"a".repeat(65), "value").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn creates_the_store_directory_and_file_owner_only() {
        use std::os::unix::fs::PermissionsExt;

        let dir = TempDir::new("permissions");
        let store = store(&dir);
        store.write("local-db-key", "secret").unwrap();

        let root_mode = fs::metadata(&dir.0).unwrap().permissions().mode() & 0o777;
        let file_mode = fs::metadata(dir.0.join("local-db-key"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(root_mode, 0o700);
        assert_eq!(file_mode, 0o600);
    }

    #[test]
    fn delete_removes_the_secret_and_is_idempotent() {
        let dir = TempDir::new("delete");
        let store = store(&dir);
        store.write("local-db-key", "secret").unwrap();

        store.delete("local-db-key").unwrap();

        assert!(!dir.0.join("local-db-key").exists());
        assert_eq!(store.delete("local-db-key"), Ok(()));
        assert_eq!(store.read("local-db-key").unwrap(), None);
    }
}
