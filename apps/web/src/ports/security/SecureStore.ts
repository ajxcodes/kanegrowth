/**
 * Issue #43: the app's secure-storage port. Every secret the lock owns (and the two pre-existing
 * desktop secrets) is addressed by a fixed *kind*; no caller ever supplies an OS handle or account
 * name. The Tauri adapter maps each kind onto the matching fixed Rust command (`src-tauri/src/
 * keychain.rs`), so a compromised webview cannot use this as a generic credential-store primitive.
 *
 * The raw SQLCipher key deliberately does NOT cross this port — see `DbKeyVault.ts`, where the key
 * remains inside Rust and is only wrapped/unwrapped there.
 *
 * This module is a Hexagonal port: it imports nothing.
 */

export type SecureStoreKind = 'refresh-token' | 'offline-grant' | 'lock-verifier' | 'lock-config'

export type SecureStoreFailure = 'unavailable' | 'unknown'

export class SecureStoreError extends Error {
  constructor(
    public failure: SecureStoreFailure,
    message: string
  ) {
    super(message)
    this.name = 'SecureStoreError'
  }
}

export interface SecureStore {
  get(kind: SecureStoreKind): Promise<string | null>
  set(kind: SecureStoreKind, value: string): Promise<void>
  delete(kind: SecureStoreKind): Promise<void>
}

export const SECURE_STORE_KINDS: readonly SecureStoreKind[] = [
  'refresh-token',
  'offline-grant',
  'lock-verifier',
  'lock-config',
]

export const isSecureStoreKind = (value: string): value is SecureStoreKind =>
  (SECURE_STORE_KINDS as readonly string[]).includes(value)
