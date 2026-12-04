# Device security model (desktop & mobile)

**Issue:** #43 — app lock, secure key storage and encrypted recovery.
**Issue:** #42 — mobile Keychain/Keystore adapters, biometrics and lifecycle parity.
**Status:** implemented for the desktop shell, Android and iOS. Android uses an app-private
Keystore-wrapped file; desktop and iOS use the OS credential store (Keychain on Apple platforms).

This document is the threat model the UI is allowed to claim. It deliberately separates what the
app **does** deliver from what it does **not**.

## Assets

| Asset | Where it lives | Protection |
|---|---|---|
| Local financial data | SQLCipher database in the app-data directory | Whole-file encryption with a random 256-bit key |
| SQLCipher key | Desktop/iOS: OS credential store — `com.kanegrowth.app / local-db-key`. Android: `secure/local-db-key` wrapped by the Android Keystore | Windows Credential Manager / macOS + iOS Keychain / Linux Secret Service; Android AES-256-GCM with a non-exportable Keystore key |
| App-lock PIN verifier | Platform secret store — `com.kanegrowth.app / kanegrowth_lock_verifier` | PBKDF2-SHA256 (210k) + AES-GCM verifier; never plaintext |
| Lock configuration | Platform secret store — `com.kanegrowth.app / kanegrowth_lock_config` | Fixed entry; absence means "not configured" |
| Recovery envelope | `recovery.json` in the app-data directory (mode `0600` on Unix) | Code-derived PBKDF2 (600k) + AES-256-GCM, HMAC verifier |
| Refresh token / offline grant | Platform secret store | Fixed-entry keychain/file commands (SEC-42) |

The app PIN is **not** the database key. The database key is independent of the PIN and is applied
only at `db_open`. `db_set_key` (the BUG-31 path that applied a bare `PRAGMA key` to a populated
plaintext database) remains disabled and is never called by the lock or recovery.

## In-scope adversaries

1. **Casual access** — someone picks up an unlocked, open device. The lock screen appears after the
   configured inactivity, on manual lock, on OS suspend, and on mobile backgrounding; route content
   is unmounted and the native database handle is closed while locked.
2. **A stolen device that is powered off / locked** — the database file is SQLCipher ciphertext and
   the key is in the OS credential store, which is protected by the OS login.
3. **Copied database or backup files** — a copied `.sqlite3` file is ciphertext; a copied
   `.kgbackup` file requires the passphrase; a copied `recovery.json` requires the recovery code
   (and is additionally AEAD-authenticated, so edits are rejected).
4. **A removed keychain entry** — recovery is device-local: the one-time code unwraps a copy of the
   database key, writes it back to the OS store, and forces the lock to be set up again. A wrong
   code fails closed, and repeated wrong codes back off.

## Out of scope (never claimed as delivered)

- **Malware, root, or any process running as the same OS user.** Such a process can read the OS
  credential store, the decrypted process memory, or both. No desktop app can prevent this.
- **Memory scraping** of a running, unlocked app.
- **Hardware-backed attestation** and secure enclave guarantees beyond what the OS APIs expose.
- **User presence required to release the SQLCipher key.** The biometric prompt is a UI gate; the
  SQLCipher key remains a normal OS-keychain entry and is not biometric-protected.
- **Server-side account recovery.** There is no reset endpoint. Losing the device-local data means
  restoring from a backup you exported.

## Platform limitations

- **Linux** has no biometric plugin adapter in this release. Setup requires an app PIN; the lock
  still closes the database and auto-locks.
- **Desktop OS suspend** is covered by a wall-clock inactivity check on wake plus the window
  visibility handler. Mobile builds receive an explicit suspend event from the Tauri run loop.

## Mobile adapters (issue #42)

- **Android — Keystore-wrapped file.** `keyring` 3.x has no Android backend, so secrets live in an
  app-private `secure/` directory. Every file is `KGSE1` + `0x01 || 12-byte IV || AES-256-GCM
  ciphertext+tag`, encrypted with alias `kanegrowth.secret-store.v1` in the Android Keystore. The
  key is generated inside the Keystore and has **no export API**: Rust only sees ciphertext. It is
  deliberately **not** user-authentication-bound (`setUserAuthenticationRequired(false)`) because
  the SQLCipher key must be readable at cold start to open the database; biometrics remain a UI
  gate, exactly as on desktop.
- **Android — legacy migration.** A pre-#42 QA install with plaintext `secure/*` files is wrapped
  once on first use. A malformed or empty legacy file fails closed rather than being read as a
  secret, and a migration failure is cached for the process so later reads cannot bypass it.
- **iOS — Keychain.** `keyring`'s `apple-native` backend targets the iOS Keychain, the same fixed
  service/account entries as macOS. `NSFaceIDUsageDescription` is declared so the biometry plugin
  can report Face ID availability and prompt.
- **Backups disabled.** The Android manifest sets `android:allowBackup="false"`; the encrypted
  database and the Keystore-wrapped secret files must not be restored onto a different device whose
  Keystore cannot decrypt them.
- **Fail-closed recovery.** A missing key file for an existing encrypted database surfaces
  `DB_KEY_MISSING` and offers the recovery code. An unreachable Keystore surfaces
  `KEYCHAIN_UNAVAILABLE` and offers a non-destructive retry. Neither path generates a replacement
  key or opens a plaintext database.
- **Biometric / credential fallback.** With biometrics available the prompt is Face ID / Touch ID /
  Android BiometricPrompt. Without enrolment, the prompt falls back to the device screen lock
  (Android PIN/pattern, iOS passcode) only when the OS reports a real device credential is
  configured (probed from OS capability, never guessed from the user agent); the UI states that
  explicitly and an app PIN remains the final fallback. A device with no device authentication at
  all requires the app PIN or recovery code. While the OS credential prompt is displayed, the
  prompt-caused WebView/activity backgrounding is ignored; a genuine background/suspend still locks
  the app, and no stale prompt success is committed or used to reopen the database after a re-lock.

## Recovery semantics (state this at setup)

- The recovery code is generated once per setup/regeneration, displayed once, and stored only as a
  verifier. The code itself is never persisted.
- The recovery envelope wraps a copy of the database key with a code-derived key. The code is the
  only thing that unlocks it.
- **Losing both the recovery code and the OS keychain entry means the local data is
  unrecoverable.** KaneGrowth cannot reset it on a server.
- A successful restore writes the key back to the OS store, clears the lock verifier and lock
  config, and returns the user to lock setup. A code holder cannot silently keep an old lock.
- `recovery.json` sits outside the keychain by design. Its backoff metadata is local: an attacker
  with write access to the file can cause denial of service or reset the attempt counter, but
  cannot read the database key.

## Encrypted backup format (`.kgbackup`)

```
{
  "format": "kanegrowth-encrypted-backup",
  "version": 1,
  "kdf": { "name": "PBKDF2-SHA256", "iterations": 600000, "salt": "<base64 16B>" },
  "cipher": { "name": "AES-256-GCM", "iv": "<base64 12B>" },
  "payload": "<base64 ciphertext+tag of the KaneGrowthBackupPayload JSON>"
}
```

The AEAD additional authenticated data is
`kanegrowth-encrypted-backup|1|<iterations>|<salt>|<iv>`, so editing the header, salt, IV or
ciphertext fails authentication. Iteration counts outside `[1_000, 2_000_000]` are rejected before
deriving (KDF DoS guard). Restore runs the normal `parseLocalBackupPayload` validation before any
write. Receipt blobs are not included (same contract as the existing JSON backup).

## Manual verification (desktop)

```bash
# macOS
security find-generic-password -s com.kanegrowth.app -a local-db-key
# Linux
secret-tool search service com.kanegrowth.app
# Windows: Credential Manager -> Windows Credentials -> com.kanegrowth.app

# Confirm the database is ciphertext (must NOT print "SQLite format 3")
xxd -l 16 <app-data-dir>/kanegrowth.sqlite3

# Remove only the local-db-key entry, relaunch, and use the recovery code.
# Enter a wrong PIN five times and confirm the visible countdown disables the input.
```
