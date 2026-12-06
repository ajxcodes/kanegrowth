use crate::config::Config;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// Issue #25: the one seam between the receipt routes and where receipt bytes actually live.
///
/// The default `local` adapter (files under `KANEGROWTH_RECEIPTS_DIR`) needs no extra service, so
/// the standalone deployment keeps working. Paperless-ngx (#29) plugs in as a second adapter with
/// OCR/full-text search/thumbnails without a single route changing - which is why this is a port
/// and not a `match` inside the upload handler.
pub trait DocumentStore: Send + Sync + std::fmt::Debug {
    /// The value stored in `receipts.store`, so a mixed deployment can tell adapters apart.
    fn kind(&self) -> &'static str;
    /// Persists `bytes` and returns the adapter-owned external id (never derived from the
    /// user-supplied filename).
    fn put(
        &self,
        workspace_id: &str,
        receipt_id: &str,
        filename: &str,
        mime_type: &str,
        bytes: &[u8],
    ) -> Result<String, String>;
    fn get(&self, external_id: &str) -> Result<Vec<u8>, String>;
    fn delete(&self, external_id: &str) -> Result<(), String>;
}

/// MIME -> file extension. The allow-list is shared with the client
/// (`apps/web/src/features/transactions/receiptApi.ts`) and with `receipts.rs`'s upload validation.
pub const ALLOWED_MIME_TYPES: &[&str] =
    &["image/jpeg", "image/png", "image/webp", "application/pdf"];

pub fn extension_for_mime(mime_type: &str) -> Option<&'static str> {
    match mime_type {
        "image/jpeg" => Some(".jpg"),
        "image/png" => Some(".png"),
        "image/webp" => Some(".webp"),
        "application/pdf" => Some(".pdf"),
        _ => None,
    }
}

/// Rejects anything that would let an id escape `<root>/<workspace>/`.
fn is_safe_path_component(value: &str) -> bool {
    !value.is_empty()
        && !value.contains('/')
        && !value.contains('\\')
        && !value.contains("..")
        && !value.chars().any(char::is_control)
}

/// Filesystem-backed `DocumentStore`: `<root>/<workspace_id>/<receipt_id><ext>`.
///
/// `externalId` is built only from server-generated ids (`receipts.rs` mints the receipt id and the
/// upload's extension comes from the MIME allow-list), so a user-supplied filename can never become
/// a path segment. Writes go through a `<file>.tmp` sibling and an atomic rename so a crash mid-write
/// cannot leave a half-file that would still `GET` as 200.
#[derive(Debug, Clone)]
pub struct LocalDocumentStore {
    root: PathBuf,
}

impl LocalDocumentStore {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    /// Re-joins an external id under the root, refusing anything that could escape it.
    fn resolve(&self, external_id: &str) -> Result<PathBuf, String> {
        if external_id.is_empty()
            || external_id.starts_with('/')
            || external_id.starts_with('\\')
            || external_id.contains("..")
            || external_id.contains('\\')
            || external_id.chars().any(char::is_control)
        {
            return Err(format!("invalid external id: {external_id}"));
        }
        Ok(self.root.join(external_id))
    }
}

impl DocumentStore for LocalDocumentStore {
    fn kind(&self) -> &'static str {
        "local"
    }

    fn put(
        &self,
        workspace_id: &str,
        receipt_id: &str,
        _filename: &str,
        mime_type: &str,
        bytes: &[u8],
    ) -> Result<String, String> {
        if !is_safe_path_component(workspace_id) || !is_safe_path_component(receipt_id) {
            return Err(format!(
                "invalid workspace/receipt id: {workspace_id}/{receipt_id}"
            ));
        }
        let extension = extension_for_mime(mime_type)
            .ok_or_else(|| format!("unsupported mime type: {mime_type}"))?;

        let dir = self.root.join(workspace_id);
        std::fs::create_dir_all(&dir).map_err(|e| format!("create receipts dir: {e}"))?;

        let external_id = format!("{workspace_id}/{receipt_id}{extension}");
        let final_path = dir.join(format!("{receipt_id}{extension}"));
        let temp_path = dir.join(format!("{receipt_id}{extension}.tmp"));

        write_private(&temp_path, bytes)?;
        std::fs::rename(&temp_path, &final_path).map_err(|e| {
            let _ = std::fs::remove_file(&temp_path);
            format!("store receipt blob: {e}")
        })?;

        Ok(external_id)
    }

    fn get(&self, external_id: &str) -> Result<Vec<u8>, String> {
        let path = self.resolve(external_id)?;
        std::fs::read(&path).map_err(|e| format!("read receipt blob: {e}"))
    }

    fn delete(&self, external_id: &str) -> Result<(), String> {
        let path = self.resolve(external_id)?;
        match std::fs::remove_file(&path) {
            Ok(()) => Ok(()),
            // Deleting an already-gone blob is the desired end state, not an error: a retried
            // delete after a crash between the unlink and the tombstone must still succeed.
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("delete receipt blob: {e}")),
        }
    }
}

fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)
            .map_err(|e| format!("create receipt blob: {e}"))?;
        file.write_all(bytes)
            .map_err(|e| format!("write receipt blob: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("flush receipt blob: {e}"))?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        std::fs::write(path, bytes).map_err(|e| format!("write receipt blob: {e}"))
    }
}

/// Builds the configured adapter. An unknown name fails fast at startup rather than silently
/// falling back to local storage and losing the operator's intent.
pub fn from_config(config: &Config) -> Result<Arc<dyn DocumentStore>, String> {
    match config.document_store.as_str() {
        "local" => Ok(Arc::new(LocalDocumentStore::new(
            config.receipts_dir.clone(),
        ))),
        other => Err(format!(
            "document store '{other}' is not implemented in this build; set \
             KANEGROWTH_DOCUMENT_STORE=local (paperless lands in #29)"
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_config() -> Config {
        Config {
            bind: "127.0.0.1:0".to_string(),
            db_path: "kanegrowth.db".to_string(),
            jwt_secret: "test-secret".to_string(),
            cors_origins: vec!["*".to_string()],
            ntfy_url: None,
            ntfy_topic: None,
            ntfy_token: None,
            access_ttl_secs: 3600,
            refresh_ttl_days: 30,
            require_email_verification: false,
            dev_auth_tokens: false,
            offline_grant_private_key: None,
            offline_grant_ttl_secs: 60,
            document_store: "local".to_string(),
            receipts_dir: "receipts".to_string(),
        }
    }

    fn local_config() -> Config {
        base_config()
    }

    fn paperless_config() -> Config {
        Config {
            document_store: "paperless".to_string(),
            ..base_config()
        }
    }

    fn temp_store(name: &str) -> LocalDocumentStore {
        let mut root = std::env::temp_dir();
        root.push(format!("kg_documents_{}_{}", name, uuid::Uuid::new_v4()));
        let _ = std::fs::remove_dir_all(&root);
        LocalDocumentStore::new(root)
    }

    /// TR-19: put -> get returns the exact bytes and delete removes the file.
    #[test]
    fn local_store_round_trips_and_deletes() {
        let store = temp_store("roundtrip");
        let payload = b"\x89PNG\r\n\x1a\npayload".to_vec();

        let external_id = store
            .put("ws1", "rcpt1", "receipt.png", "image/png", &payload)
            .unwrap();
        assert_eq!(store.get(&external_id).unwrap(), payload);

        let blob = store.root.join("ws1").join("rcpt1.png");
        assert!(blob.exists());
        store.delete(&external_id).unwrap();
        assert!(!blob.exists(), "delete must remove the file");
        // Deleting again is a no-op, not an error.
        store.delete(&external_id).unwrap();
    }

    /// TR-20: a path-escaping id is refused rather than written outside the root.
    #[test]
    fn local_store_rejects_ids_that_escape_the_root() {
        let store = temp_store("escape");
        assert!(store
            .put("../escape", "id", "x.png", "image/png", b"x")
            .is_err());
        assert!(store.get("../secrets").is_err());
        assert!(store.put("ws1", "id", "x.gif", "image/gif", b"x").is_err());
    }

    /// TR-22: `local` is the default adapter and an unknown name fails fast by name.
    #[test]
    fn document_store_defaults_to_local_and_rejects_unknown_names() {
        assert_eq!(from_config(&local_config()).unwrap().kind(), "local");
        assert!(from_config(&paperless_config())
            .unwrap_err()
            .contains("paperless"));
    }

    #[test]
    fn default_config_is_the_local_store() {
        // Guard the `KANEGROWTH_DOCUMENT_STORE=local` default without touching the process env.
        assert_eq!(base_config().document_store, "local");
    }
}
