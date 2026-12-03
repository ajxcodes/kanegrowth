//! A small, owner-only file store for secrets on platforms whose OS credential store is
//! unavailable.
//!
//! Android is the reason this exists: `keyring` 3.x has no Android backend and silently falls back
//! to its in-memory `mock` store, which loses the SQLCipher key, the refresh token and the demo
//! seed marker on every process restart. Android's per-app sandbox protects the file, and issue #42
//! adds a codec so the stored bytes are wrapped by an Android Keystore key that never leaves the
//! Keystore. The file is never plaintext and there is no "read raw string if the codec fails" path.
//!
//! The module is compiled on every platform so the invariants below are unit-tested on Linux; only
//! [`crate::secret_store`] decides when Android actually uses it.
//!
//! Invariants:
//! - every stored file is `KGSE1` followed by the codec's ciphertext; a file without the magic is
//!   rejected (or migrated exactly once from a pre-#42 plaintext QA install);
//! - the root directory is created `0700`;
//! - a value is written atomically (temp file in the root → fsync → rename) with mode `0600`;
//! - account names are restricted to `[a-z0-9_-]{1,64}`, so they cannot escape the root;
//! - a missing file is `Ok(None)`; an empty, unwrapped, or unreadable file is an error (never
//!   silently "no key", which would orphan an encrypted database);
//! - a codec failure aborts the read or write and never falls back to plaintext;
//! - delete is idempotent.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// Envelope prefix for a wrapped secret. A plain legacy value never begins with these bytes.
pub const ENVELOPE_MAGIC: &[u8] = b"KGSE1";

/// Wraps and unwraps a secret. The Android implementation calls the Keystore through JNI; tests
/// use a tiny reversible codec so the envelope is exercised on every platform.
pub trait SecretCodec: Send + Sync {
    fn encrypt(&self, plaintext: &[u8]) -> Result<Vec<u8>, String>;
    fn decrypt(&self, ciphertext: &[u8]) -> Result<Vec<u8>, String>;
}

/// A directory of one-file-per-account secrets, rooted at an app-private path.
pub struct FileSecretStore {
    root: PathBuf,
    codec: Arc<dyn SecretCodec>,
}

impl FileSecretStore {
    pub fn new(root: PathBuf, codec: Arc<dyn SecretCodec>) -> Self {
        Self { root, codec }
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
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(format!("could not read secret {account:?}: {e}")),
        };
        if bytes.is_empty() {
            return Err(format!(
                "secret {account:?} is empty or corrupt at {}",
                path.display()
            ));
        }
        let payload = bytes.strip_prefix(ENVELOPE_MAGIC).ok_or_else(|| {
            format!(
                "secret {account:?} at {} has no KGSE1 envelope",
                path.display()
            )
        })?;
        if payload.is_empty() {
            return Err(format!(
                "secret {account:?} has an empty KGSE1 payload at {}",
                path.display()
            ));
        }
        let plaintext = self.codec.decrypt(payload)?;
        let value = String::from_utf8(plaintext)
            .map_err(|_| format!("secret {account:?} decrypted to invalid UTF-8"))?;
        if value.is_empty() {
            return Err(format!("secret {account:?} decrypted to an empty value"));
        }
        Ok(Some(value))
    }

    /// Atomically writes `value`, creating the root with owner-only permissions first.
    pub fn write(&self, account: &str, value: &str) -> Result<(), String> {
        if value.is_empty() {
            return Err(format!("refusing to store an empty secret {account:?}"));
        }
        let path = self.path(account)?;
        create_root(&self.root)?;

        // Encrypt before touching the filesystem: a codec failure must leave no partial or
        // plaintext file behind.
        let ciphertext = self.codec.encrypt(value.as_bytes())?;
        if ciphertext.is_empty() {
            return Err(format!(
                "secret codec returned an empty envelope for {account:?}"
            ));
        }
        let mut envelope = Vec::with_capacity(ENVELOPE_MAGIC.len() + ciphertext.len());
        envelope.extend_from_slice(ENVELOPE_MAGIC);
        envelope.extend_from_slice(&ciphertext);

        let temp = self
            .root
            .join(format!(".{account}.tmp-{}", std::process::id()));
        // A crashed previous write may have left its temp file behind; a stale file must not block
        // every later write.
        let _ = fs::remove_file(&temp);
        let result = (|| -> Result<(), String> {
            let mut file = open_owner_only(&temp)?;
            file.write_all(&envelope)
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

    /// Wraps pre-#42 plaintext files exactly once. A file already carrying the envelope is skipped,
    /// so running this on every launch is idempotent. A malformed legacy file fails closed instead
    /// of being read back as a secret.
    pub fn migrate_legacy_plaintext(&self, accounts: &[&str]) -> Result<(), String> {
        if !self.root.exists() {
            return Ok(());
        }
        for account in accounts {
            let path = self.path(account)?;
            let bytes = match fs::read(&path) {
                Ok(bytes) => bytes,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(format!("could not inspect secret {account:?}: {e}")),
            };
            if bytes.starts_with(ENVELOPE_MAGIC) {
                continue;
            }
            if bytes.is_empty() {
                return Err(format!(
                    "legacy secret {account:?} is empty and cannot be migrated"
                ));
            }
            let value = std::str::from_utf8(&bytes).map_err(|_| {
                format!("legacy secret {account:?} is not valid UTF-8; refusing to migrate")
            })?;
            self.write(account, value)?;
        }
        Ok(())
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
fn create_root(root: &Path) -> Result<(), String> {
    use std::os::unix::fs::DirBuilderExt;
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true).mode(0o700);
    builder
        .create(root)
        .map_err(|e| format!("could not create secret store at {}: {e}", root.display()))
}

#[cfg(not(unix))]
fn create_root(root: &Path) -> Result<(), String> {
    fs::create_dir_all(root)
        .map_err(|e| format!("could not create secret store at {}: {e}", root.display()))
}

#[cfg(unix)]
fn open_owner_only(path: &Path) -> Result<fs::File, String> {
    use std::os::unix::fs::OpenOptionsExt;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(|e| format!("could not create secret file {}: {e}", path.display()))
}

#[cfg(not(unix))]
fn open_owner_only(path: &Path) -> Result<fs::File, String> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| format!("could not create secret file {}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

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

    /// Reversible stand-in for the Keystore: XOR keeps the plaintext out of the file while
    /// remaining trivially decryptable on any platform.
    struct XorCodec;

    impl SecretCodec for XorCodec {
        fn encrypt(&self, plaintext: &[u8]) -> Result<Vec<u8>, String> {
            Ok(plaintext.iter().map(|byte| byte ^ 0xa7).collect())
        }

        fn decrypt(&self, ciphertext: &[u8]) -> Result<Vec<u8>, String> {
            Ok(ciphertext.iter().map(|byte| byte ^ 0xa7).collect())
        }
    }

    struct FailingCodec;

    impl SecretCodec for FailingCodec {
        fn encrypt(&self, _plaintext: &[u8]) -> Result<Vec<u8>, String> {
            Err("KEYCHAIN_UNAVAILABLE: codec failure".to_string())
        }

        fn decrypt(&self, _ciphertext: &[u8]) -> Result<Vec<u8>, String> {
            Err("KEYCHAIN_UNAVAILABLE: codec failure".to_string())
        }
    }

    fn store(dir: &TempDir) -> FileSecretStore {
        FileSecretStore::new(dir.0.clone(), Arc::new(XorCodec))
    }

    #[test]
    fn persists_a_secret_across_store_instances() {
        let dir = TempDir::new("persist");
        let key = "0123456789abcdef".repeat(4);

        store(&dir).write("local-db-key", &key).unwrap();
        // A second store on the same root models a fresh process: nothing is cached in memory.
        let reopened = FileSecretStore::new(dir.0.clone(), Arc::new(XorCodec));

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

    /// TR-1: the wrapped bytes must never contain the plaintext.
    #[test]
    fn writes_the_envelope_magic_and_never_the_plaintext() {
        let dir = TempDir::new("envelope");
        let store = store(&dir);
        let plaintext = "super-secret-value";

        store.write("local-db-key", plaintext).unwrap();

        let bytes = fs::read(dir.0.join("local-db-key")).unwrap();
        assert!(bytes.starts_with(ENVELOPE_MAGIC));
        assert!(!bytes
            .windows(plaintext.len())
            .any(|window| window == plaintext.as_bytes()));
        assert_eq!(
            store.read("local-db-key").unwrap(),
            Some(plaintext.to_string())
        );
    }

    /// TR-2: a legacy plaintext file without the envelope is rejected, never read as a secret.
    #[test]
    fn fails_closed_when_the_envelope_magic_is_missing() {
        let dir = TempDir::new("no-magic");
        create_root(&dir.0).unwrap();
        let plaintext = "super-secret-value";
        fs::write(dir.0.join("local-db-key"), plaintext).unwrap();

        let error = store(&dir).read("local-db-key").unwrap_err();

        assert!(!error.is_empty());
        assert!(!error.contains(plaintext), "{error}");
    }

    /// TR-3: a one-time migration wraps legacy plaintext and is idempotent.
    #[test]
    fn migrates_legacy_plaintext_once_and_is_idempotent() {
        let dir = TempDir::new("migrate");
        create_root(&dir.0).unwrap();
        let plaintext = "0123456789abcdef".repeat(4);
        fs::write(dir.0.join("local-db-key"), &plaintext).unwrap();

        let store = store(&dir);
        store
            .migrate_legacy_plaintext(&["local-db-key", "missing-account"])
            .unwrap();

        assert_eq!(store.read("local-db-key").unwrap(), Some(plaintext.clone()));
        let first = fs::read(dir.0.join("local-db-key")).unwrap();
        assert!(first.starts_with(ENVELOPE_MAGIC));

        store.migrate_legacy_plaintext(&["local-db-key"]).unwrap();
        let second = fs::read(dir.0.join("local-db-key")).unwrap();
        assert_eq!(first, second, "a second migration must be a no-op");
    }

    /// TR-4: a codec error aborts both directions and leaves no plaintext file behind.
    #[test]
    fn codec_failure_aborts_reads_and_writes() {
        let dir = TempDir::new("codec-failure");
        store(&dir).write("local-db-key", "secret").unwrap();

        let failing = FileSecretStore::new(dir.0.clone(), Arc::new(FailingCodec));
        assert!(failing.read("local-db-key").is_err());

        let target = dir.0.join("other-key");
        assert!(failing.write("other-key", "secret").is_err());
        assert!(
            !target.exists(),
            "a failed write must leave no plaintext file"
        );
        assert!(failing.read("other-key").unwrap().is_none());
    }
}
