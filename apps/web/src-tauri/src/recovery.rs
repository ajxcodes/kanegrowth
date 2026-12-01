//! Issue #43: server-free recovery for the desktop SQLCipher key.
//!
//! At lock setup the app shows a one-time recovery code. Only a verifier is stored on disk; the
//! code itself never is. `recovery.json` in the app-data directory wraps a copy of the 32-byte
//! SQLCipher key with a code-derived KEK (PBKDF2-HMAC-SHA256 → AES-256-GCM) and carries an
//! HMAC-SHA256 verifier plus persisted attempt/backoff metadata.
//!
//! The file lives deliberately *outside* the OS keychain, so removing the `local-db-key` entry
//! (or forgetting the app PIN) stays survivable with the code. Copying the file does not reveal
//! the DB key because the code-derived KEK is still required. Losing both the code and the
//! keychain entry means the data is unrecoverable — stated in the setup UI and the threat model.
//!
//! Every failure is fail-closed: a wrong code never writes a key, an unavailable credential store
//! never reports success, and a malformed/tampered file is rejected before anything is derived.

use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use base64::Engine;
use hmac::{Hmac, Mac};
use pbkdf2::pbkdf2;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::path::{Path, PathBuf};

use crate::db_key::{is_valid_key_hex, DbKeyStore, DB_KEY_MISSING, KEYCHAIN_UNAVAILABLE};

/// File name of the recovery envelope in the app-data directory.
pub const RECOVERY_FILE: &str = "recovery.json";
/// Production KDF cost. Matches the encrypted-backup envelope's 600k PBKDF2 iterations.
pub const RECOVERY_KDF_ITERATIONS: u32 = 600_000;

const RECOVERY_FILE_VERSION: u32 = 1;
const RECOVERY_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH: usize = 20;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;
const WRAPPED_KEY_LEN: usize = 32 + 16; // AES-256-GCM ciphertext + tag
const VERIFIER_LEN: usize = 32; // HMAC-SHA256

const MIN_ITERATIONS: u32 = 1_000;
const MAX_ITERATIONS: u32 = 2_000_000;
const MAX_ATTEMPTS: u32 = 5;
const BASE_LOCKOUT_MS: i64 = 30_000;
const MAX_LOCKOUT_MS: i64 = 900_000;

/// Domain-separation prefix for the AEAD's additional authenticated data. The salt and iteration
/// count are bound into the AAD too, so tampering with the KDF header fails authentication.
const AAD_PREFIX: &str = "kanegrowth-recovery-v1";
/// Domain-separation input for the stored verifier. Never shares material with the wrapped key.
const VERIFIER_CONTEXT: &[u8] = b"kanegrowth-recovery-verifier-v1";
/// Error tag for a structurally invalid or tampered recovery file.
pub const RECOVERY_INVALID_FILE: &str = "RECOVERY_INVALID_FILE";

#[derive(Debug, Serialize, Deserialize)]
struct KdfParams {
    algorithm: String,
    iterations: u32,
    salt: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct CipherParams {
    algorithm: String,
    nonce: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct RecoveryFile {
    version: u32,
    #[serde(rename = "createdAt")]
    created_at: String,
    kdf: KdfParams,
    cipher: CipherParams,
    #[serde(rename = "wrappedKey")]
    wrapped_key: String,
    verifier: String,
    attempts: u32,
    #[serde(rename = "lockedUntilMs")]
    locked_until_ms: i64,
}

/// Serialised result of a restore attempt. The TypeScript union mirrors these tags exactly.
#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum RecoveryOutcome {
    Restored,
    InvalidCode {
        #[serde(rename = "attemptsRemaining")]
        attempts_remaining: u32,
    },
    LockedOut {
        #[serde(rename = "retryAfterMs")]
        retry_after_ms: i64,
    },
    NotConfigured,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryStatus {
    pub configured: bool,
    pub locked_out_until_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryCreated {
    pub code: String,
}

fn recovery_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(RECOVERY_FILE)
}

fn to_base64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn from_base64(value: &str) -> Result<Vec<u8>, String> {
    base64::engine::general_purpose::STANDARD
        .decode(value.as_bytes())
        .map_err(|e| format!("{RECOVERY_INVALID_FILE}: invalid base64 ({e})"))
}

fn decode_fixed(value: &str, len: usize, label: &str) -> Result<Vec<u8>, String> {
    let bytes = from_base64(value)?;
    if bytes.len() != len {
        return Err(format!(
            "{RECOVERY_INVALID_FILE}: recovery {label} must be {len} bytes"
        ));
    }
    Ok(bytes)
}

fn hex_decode(key_hex: &str) -> Result<[u8; 32], String> {
    if !is_valid_key_hex(key_hex) {
        return Err(format!(
            "{DB_KEY_MISSING}: the local database key is malformed"
        ));
    }
    let mut out = [0u8; 32];
    for (i, chunk) in key_hex.as_bytes().chunks(2).enumerate() {
        let text = std::str::from_utf8(chunk)
            .map_err(|_| format!("{DB_KEY_MISSING}: the local database key is malformed"))?;
        out[i] = u8::from_str_radix(text, 16)
            .map_err(|_| format!("{DB_KEY_MISSING}: the local database key is malformed"))?;
    }
    Ok(out)
}

fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The displayed form is 4 groups of 5 characters: `XXXXX-XXXXX-XXXXX-XXXXX`.
fn group_code(chars: &str) -> String {
    chars
        .as_bytes()
        .chunks(5)
        .map(|chunk| String::from_utf8_lossy(chunk).into_owned())
        .collect::<Vec<_>>()
        .join("-")
}

fn generate_recovery_code() -> Result<String, String> {
    let mut bytes = [0u8; CODE_LENGTH];
    getrandom::getrandom(&mut bytes)
        .map_err(|e| format!("could not generate a recovery code: {e}"))?;
    // 32 symbols divides 256 evenly, so `byte % 32` is unbiased.
    let chars: String = bytes
        .iter()
        .map(|b| RECOVERY_ALPHABET[(b % 32) as usize] as char)
        .collect();
    Ok(group_code(&chars))
}

/// Uppercases, strips grouping whitespace/hyphens, maps the Crockford confusables (O→0, I/L→1) and
/// rejects anything outside the 32-symbol alphabet or the wrong length.
pub(crate) fn normalise_recovery_code(raw: &str) -> Result<String, String> {
    let mut normalised = String::with_capacity(CODE_LENGTH);
    for ch in raw.chars() {
        if ch.is_whitespace() || ch == '-' {
            continue;
        }
        let upper = ch.to_ascii_uppercase();
        let mapped = match upper {
            'O' => '0',
            'I' | 'L' => '1',
            other => other,
        };
        if !mapped.is_ascii() || !RECOVERY_ALPHABET.contains(&(mapped as u8)) {
            return Err("recovery code contains an unsupported character".to_string());
        }
        normalised.push(mapped);
    }
    if normalised.len() != CODE_LENGTH {
        return Err(format!("recovery code must be {CODE_LENGTH} characters"));
    }
    Ok(normalised)
}

fn derive_kek(code: &str, salt: &[u8], iterations: u32) -> Result<[u8; 32], String> {
    let mut kek = [0u8; 32];
    pbkdf2::<Hmac<Sha256>>(code.as_bytes(), salt, iterations, &mut kek)
        .map_err(|e| format!("recovery key derivation failed: {e}"))?;
    Ok(kek)
}

fn compute_verifier(kek: &[u8]) -> Result<Vec<u8>, String> {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(kek)
        .map_err(|e| format!("recovery verifier failed: {e}"))?;
    mac.update(VERIFIER_CONTEXT);
    Ok(mac.finalize().into_bytes().to_vec())
}

fn verifier_matches(kek: &[u8], stored: &[u8]) -> Result<bool, String> {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(kek)
        .map_err(|e| format!("recovery verifier failed: {e}"))?;
    mac.update(VERIFIER_CONTEXT);
    Ok(mac.verify_slice(stored).is_ok())
}

fn aad_for(salt_b64: &str, iterations: u32) -> String {
    format!("{AAD_PREFIX}|{salt_b64}|{iterations}")
}

fn read_recovery_file(app_data_dir: &Path) -> Result<Option<RecoveryFile>, String> {
    match std::fs::read(recovery_path(app_data_dir)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|e| format!("{RECOVERY_INVALID_FILE}: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{RECOVERY_INVALID_FILE}: {e}")),
    }
}

/// Atomic write: `<file>.tmp` + rename, with `0600` on Unix. A crash leaves the previous file (or
/// no file), never a half-written envelope.
fn write_recovery_file(app_data_dir: &Path, file: &RecoveryFile) -> Result<(), String> {
    std::fs::create_dir_all(app_data_dir).map_err(|e| e.to_string())?;
    let path = recovery_path(app_data_dir);
    let tmp = app_data_dir.join(format!("{RECOVERY_FILE}.tmp"));
    let json = serde_json::to_vec_pretty(file).map_err(|e| e.to_string())?;

    {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut handle = options.open(&tmp).map_err(|e| e.to_string())?;
        use std::io::Write;
        handle.write_all(&json).map_err(|e| e.to_string())?;
        handle.sync_all().map_err(|e| e.to_string())?;
    }

    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// Generates a fresh code (invalidating any previous one) and writes the recovery envelope.
/// Returns the displayed code — the only time it exists outside the user's own record.
pub(crate) fn create_recovery_code(
    app_data_dir: &Path,
    store: &dyn DbKeyStore,
    iterations: u32,
    now_ms: i64,
) -> Result<String, String> {
    let key_hex = store.read()?.ok_or_else(|| {
        format!(
            "{DB_KEY_MISSING}: there is no local database key to wrap; set up the lock before \
             generating a recovery code"
        )
    })?;
    let key_bytes = hex_decode(&key_hex)?;

    let mut salt = [0u8; SALT_LEN];
    getrandom::getrandom(&mut salt)
        .map_err(|e| format!("could not generate a recovery salt: {e}"))?;
    let mut nonce = [0u8; NONCE_LEN];
    getrandom::getrandom(&mut nonce)
        .map_err(|e| format!("could not generate a recovery nonce: {e}"))?;

    let code = generate_recovery_code()?;
    let normalised = normalise_recovery_code(&code)?;
    let kek = derive_kek(&normalised, &salt, iterations)?;

    let salt_b64 = to_base64(&salt);
    let nonce_b64 = to_base64(&nonce);
    let aad = aad_for(&salt_b64, iterations);

    let cipher = Aes256Gcm::new_from_slice(&kek)
        .map_err(|e| format!("recovery cipher setup failed: {e}"))?;
    let wrapped = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &key_bytes,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|e| format!("recovery key wrapping failed: {e}"))?;

    let verifier = compute_verifier(&kek)?;

    let file = RecoveryFile {
        version: RECOVERY_FILE_VERSION,
        created_at: iso8601_utc(now_ms),
        kdf: KdfParams {
            algorithm: "pbkdf2-sha256".to_string(),
            iterations,
            salt: salt_b64,
        },
        cipher: CipherParams {
            algorithm: "aes-256-gcm".to_string(),
            nonce: nonce_b64,
        },
        wrapped_key: to_base64(&wrapped),
        verifier: to_base64(&verifier),
        attempts: 0,
        locked_until_ms: 0,
    };

    write_recovery_file(app_data_dir, &file)?;
    Ok(code)
}

fn record_failure(
    app_data_dir: &Path,
    file: &mut RecoveryFile,
    now_ms: i64,
) -> Result<RecoveryOutcome, String> {
    file.attempts = file.attempts.saturating_add(1);

    if file.attempts >= MAX_ATTEMPTS {
        let over = (file.attempts - MAX_ATTEMPTS).min(20);
        let backoff = BASE_LOCKOUT_MS
            .saturating_mul(1i64.checked_shl(over).unwrap_or(i64::MAX))
            .min(MAX_LOCKOUT_MS);
        file.locked_until_ms = now_ms.saturating_add(backoff);
        write_recovery_file(app_data_dir, file)?;
        Ok(RecoveryOutcome::LockedOut {
            retry_after_ms: backoff,
        })
    } else {
        write_recovery_file(app_data_dir, file)?;
        Ok(RecoveryOutcome::InvalidCode {
            attempts_remaining: MAX_ATTEMPTS - file.attempts,
        })
    }
}

/// Validates and attempts a recovery-code restore. Never writes a key on a wrong code, a locked-out
/// window, a malformed file, or a failing credential store.
pub(crate) fn restore_with_code(
    app_data_dir: &Path,
    store: &dyn DbKeyStore,
    code: &str,
    now_ms: i64,
) -> Result<RecoveryOutcome, String> {
    let Some(mut file) = read_recovery_file(app_data_dir)? else {
        return Ok(RecoveryOutcome::NotConfigured);
    };

    if file.version != RECOVERY_FILE_VERSION {
        return Err(format!(
            "{RECOVERY_INVALID_FILE}: unsupported recovery file version {}",
            file.version
        ));
    }
    if !(MIN_ITERATIONS..=MAX_ITERATIONS).contains(&file.kdf.iterations) {
        return Err(format!(
            "{RECOVERY_INVALID_FILE}: recovery KDF iterations out of range"
        ));
    }

    // Validate every field before deriving anything (guards against a hostile/DoS file).
    let salt = decode_fixed(&file.kdf.salt, SALT_LEN, "salt")?;
    let nonce = decode_fixed(&file.cipher.nonce, NONCE_LEN, "nonce")?;
    let wrapped = decode_fixed(&file.wrapped_key, WRAPPED_KEY_LEN, "wrapped key")?;
    let verifier = decode_fixed(&file.verifier, VERIFIER_LEN, "verifier")?;

    if now_ms < file.locked_until_ms {
        return Ok(RecoveryOutcome::LockedOut {
            retry_after_ms: file.locked_until_ms - now_ms,
        });
    }

    let normalised = match normalise_recovery_code(code) {
        Ok(code) => code,
        // A syntactically invalid code is still a failed guess: count it and back off.
        Err(_) => return record_failure(app_data_dir, &mut file, now_ms),
    };

    let kek = derive_kek(&normalised, &salt, file.kdf.iterations)?;
    if !verifier_matches(&kek, &verifier)? {
        return record_failure(app_data_dir, &mut file, now_ms);
    }

    let aad = aad_for(&file.kdf.salt, file.kdf.iterations);
    let cipher = Aes256Gcm::new_from_slice(&kek)
        .map_err(|e| format!("{RECOVERY_INVALID_FILE}: recovery cipher setup failed ({e})"))?;
    let key_bytes = cipher
        .decrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &wrapped,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| {
            format!("{RECOVERY_INVALID_FILE}: the recovery file could not be decrypted")
        })?;

    if key_bytes.len() != 32 {
        return Err(format!(
            "{RECOVERY_INVALID_FILE}: the recovery file does not contain a 256-bit key"
        ));
    }
    let key_hex = hex_encode(&key_bytes);
    if !is_valid_key_hex(&key_hex) {
        return Err(format!(
            "{RECOVERY_INVALID_FILE}: the recovered key is malformed"
        ));
    }

    // Fail closed if the credential store cannot be written: reporting success here would leave
    // the user with a code that appears to have worked but a database that still cannot open.
    store.write(&key_hex).map_err(|e| {
        if e.contains(KEYCHAIN_UNAVAILABLE) || e.contains(DB_KEY_MISSING) {
            e
        } else {
            format!("{KEYCHAIN_UNAVAILABLE}: {e}")
        }
    })?;

    file.attempts = 0;
    file.locked_until_ms = 0;
    write_recovery_file(app_data_dir, &file)?;

    Ok(RecoveryOutcome::Restored)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn read_status(app_data_dir: &Path) -> Result<RecoveryStatus, String> {
    match read_recovery_file(app_data_dir)? {
        Some(file) => Ok(RecoveryStatus {
            configured: true,
            locked_out_until_ms: file.locked_until_ms,
        }),
        None => Ok(RecoveryStatus {
            configured: false,
            locked_out_until_ms: 0,
        }),
    }
}

fn app_data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path().app_data_dir().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn recovery_create(app: tauri::AppHandle) -> Result<RecoveryCreated, String> {
    let dir = app_data_dir(&app)?;
    let code = create_recovery_code(
        &dir,
        &crate::db_key::KeyringDbKeyStore,
        RECOVERY_KDF_ITERATIONS,
        now_ms(),
    )?;
    Ok(RecoveryCreated { code })
}

#[tauri::command]
pub fn recovery_restore(app: tauri::AppHandle, code: String) -> Result<RecoveryOutcome, String> {
    let dir = app_data_dir(&app)?;
    restore_with_code(&dir, &crate::db_key::KeyringDbKeyStore, &code, now_ms())
}

#[tauri::command]
pub fn recovery_status(app: tauri::AppHandle) -> Result<RecoveryStatus, String> {
    let dir = app_data_dir(&app)?;
    read_status(&dir)
}

/// Idempotent: removes the recovery envelope. Used after a local rebuild/wipe, where the old file
/// would wrap a key the new store no longer uses.
#[tauri::command]
pub fn recovery_clear(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app_data_dir(&app)?;
    match std::fs::remove_file(recovery_path(&dir)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

// ---------------------------------------------------------------------------------------------
// Timestamp formatting (no chrono dependency): ISO-8601 UTC for `createdAt`.
// ---------------------------------------------------------------------------------------------

fn iso8601_utc(ms: i64) -> String {
    let seconds = ms.div_euclid(1_000);
    let days = seconds.div_euclid(86_400);
    let remaining = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let hour = remaining / 3_600;
    let minute = (remaining % 3_600) / 60;
    let second = remaining % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

/// Howard Hinnant's `civil_from_days`: days since 1970-01-01 → (year, month, day).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if month <= 2 { year + 1 } else { year }, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const TEST_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    const WRONG_CODE: &str = "ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ";

    struct FakeStore {
        value: RefCell<Option<String>>,
    }

    impl FakeStore {
        fn new(value: Option<&str>) -> Self {
            FakeStore {
                value: RefCell::new(value.map(str::to_string)),
            }
        }
    }

    impl DbKeyStore for FakeStore {
        fn read(&self) -> Result<Option<String>, String> {
            Ok(self.value.borrow().clone())
        }

        fn write(&self, key_hex: &str) -> Result<(), String> {
            *self.value.borrow_mut() = Some(key_hex.to_string());
            Ok(())
        }
    }

    struct FailingKeyStore;

    impl DbKeyStore for FailingKeyStore {
        fn read(&self) -> Result<Option<String>, String> {
            Ok(None)
        }

        fn write(&self, _key_hex: &str) -> Result<(), String> {
            Err(format!(
                "{KEYCHAIN_UNAVAILABLE}: the login keyring is locked"
            ))
        }
    }

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "kanegrowth-recovery-test-{label}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&path).unwrap();
            TempDir(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn created_code(dir: &TempDir, store: &FakeStore) -> String {
        create_recovery_code(&dir.0, store, 1_000, 1_000).unwrap()
    }

    fn locked_until(dir: &TempDir) -> i64 {
        read_recovery_file(&dir.0).unwrap().unwrap().locked_until_ms
    }

    /// AC5: the code is shown once; the file stores only a verifier and an encrypted key copy.
    #[test]
    fn recovery_code_is_shown_once_and_only_a_verifier_is_persisted() {
        let dir = TempDir::new("shown-once");
        let store = FakeStore::new(Some(TEST_KEY));

        let code = created_code(&dir, &store);

        assert_eq!(code.len(), 23, "4 groups of 5 plus 3 hyphens: {code}");
        assert_eq!(code.matches('-').count(), 3);
        let normalised = normalise_recovery_code(&code).unwrap();
        assert_eq!(normalised.len(), 20);

        let raw = std::fs::read_to_string(recovery_path(&dir.0)).unwrap();
        assert!(
            !raw.contains(&normalised),
            "the code itself must not be stored"
        );
        assert!(
            !raw.contains(TEST_KEY),
            "the DB key must not be stored in plaintext"
        );
        assert!(raw.contains("\"wrappedKey\""));
        assert!(raw.contains("\"verifier\""));
        assert!(raw.contains("\"salt\""));
        assert!(raw.contains("\"nonce\""));
    }

    /// TR-36 / AC5: the correct code rewrites the OS key after keychain loss.
    #[test]
    fn restore_with_the_correct_code_rewrites_the_os_key() {
        let dir = TempDir::new("restore-correct");
        let store = FakeStore::new(Some(TEST_KEY));
        let code = created_code(&dir, &store);

        let empty = FakeStore::new(None);
        let outcome = restore_with_code(&dir.0, &empty, &code, 2_000).unwrap();

        assert_eq!(outcome, RecoveryOutcome::Restored);
        assert_eq!(empty.read().unwrap().as_deref(), Some(TEST_KEY));
    }

    /// TR-35 / AC5: a wrong code fails closed and never writes a key.
    #[test]
    fn restore_with_a_wrong_code_fails_closed_without_writing_a_key() {
        let dir = TempDir::new("restore-wrong");
        let store = FakeStore::new(Some(TEST_KEY));
        let _ = created_code(&dir, &store);

        let empty = FakeStore::new(None);
        let outcome = restore_with_code(&dir.0, &empty, WRONG_CODE, 2_000).unwrap();

        assert!(matches!(outcome, RecoveryOutcome::InvalidCode { .. }));
        assert!(empty.read().unwrap().is_none());
    }

    /// TR-37: five wrong codes lock recovery out; the backoff must elapse before the correct code
    /// is accepted.
    #[test]
    fn repeated_wrong_codes_lock_out_recovery_until_the_backoff_elapses() {
        let dir = TempDir::new("lockout");
        let store = FakeStore::new(Some(TEST_KEY));
        let code = created_code(&dir, &store);

        let mut last = RecoveryOutcome::NotConfigured;
        for _ in 0..5 {
            last = restore_with_code(&dir.0, &store, WRONG_CODE, 2_000).unwrap();
        }
        assert!(
            matches!(last, RecoveryOutcome::LockedOut { .. }),
            "the fifth wrong code must lock recovery out: {last:?}"
        );

        let until = locked_until(&dir);
        assert!(until > 2_000, "a lockout deadline must be persisted");

        let still_locked = restore_with_code(&dir.0, &store, &code, until - 1).unwrap();
        assert!(matches!(still_locked, RecoveryOutcome::LockedOut { .. }));

        let restored = restore_with_code(&dir.0, &store, &code, until + 1).unwrap();
        assert_eq!(restored, RecoveryOutcome::Restored);
    }

    /// AC5: an unavailable credential store is reported, never masked as a successful restore.
    #[test]
    fn restore_reports_an_unavailable_key_store_instead_of_claiming_success() {
        let dir = TempDir::new("store-unavailable");
        let store = FakeStore::new(Some(TEST_KEY));
        let code = created_code(&dir, &store);

        let error = restore_with_code(&dir.0, &FailingKeyStore, &code, 2_000).unwrap_err();
        assert!(error.contains(KEYCHAIN_UNAVAILABLE), "{error}");
    }

    /// AC5: flipping one ciphertext byte must be rejected and must not write a key.
    #[test]
    fn a_tampered_recovery_file_is_rejected() {
        let dir = TempDir::new("tampered");
        let store = FakeStore::new(Some(TEST_KEY));
        let code = created_code(&dir, &store);

        let path = recovery_path(&dir.0);
        let mut parsed: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let wrapped = parsed["wrappedKey"].as_str().unwrap();
        let mut bytes = from_base64(wrapped).unwrap();
        bytes[0] ^= 0xff;
        parsed["wrappedKey"] = serde_json::Value::String(to_base64(&bytes));
        std::fs::write(&path, serde_json::to_vec(&parsed).unwrap()).unwrap();

        let empty = FakeStore::new(None);
        let result = restore_with_code(&dir.0, &empty, &code, 2_000);
        assert!(
            result.is_err(),
            "a tampered file must be rejected: {result:?}"
        );
        assert!(empty.read().unwrap().is_none());
    }

    #[test]
    fn normalise_recovery_code_accepts_grouped_lowercase_input() {
        assert_eq!(
            normalise_recovery_code("01234-56789-abcde-fghjk").unwrap(),
            "0123456789ABCDEFGHJK"
        );
        assert_eq!(
            normalise_recovery_code("o1234 i5678 l9abc dfghj").unwrap(),
            "012341567819ABCDFGHJ"
        );
        assert!(normalise_recovery_code("01234-56789-abcde-fghj").is_err());
        assert!(normalise_recovery_code("01234-56789-abcde-fghju").is_err());
    }

    #[test]
    fn recovery_kdf_uses_600k_iterations_by_default() {
        assert_eq!(RECOVERY_KDF_ITERATIONS, 600_000);
    }

    #[test]
    fn a_missing_recovery_file_reports_not_configured() {
        let dir = TempDir::new("not-configured");
        let store = FakeStore::new(None);
        assert_eq!(
            restore_with_code(&dir.0, &store, WRONG_CODE, 0).unwrap(),
            RecoveryOutcome::NotConfigured
        );
        assert!(!read_status(&dir.0).unwrap().configured);
    }
}
