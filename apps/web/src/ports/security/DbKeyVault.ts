/**
 * Issue #43: opaque DB-key vault port.
 *
 * The raw SQLCipher key never crosses into JavaScript. This port asks Rust to (a) tell us whether
 * a recovery file exists, (b) mint a one-time recovery code that wraps a copy of the key, and
 * (c) restore the key from a code after keychain loss or a forgotten PIN. `clearRecovery` removes
 * the envelope when local data is rebuilt and the old wrapped key is no longer valid.
 *
 * This module is a Hexagonal port: it imports nothing.
 */

export type RecoveryRestoreResult =
  | { status: 'restored' }
  | { status: 'invalid-code'; attemptsRemaining: number }
  | { status: 'locked-out'; retryAfterMs: number }
  | { status: 'not-configured' }

export interface RecoveryStatus {
  configured: boolean
  lockedOutUntilMs: number
}

export interface DbKeyVault {
  hasRecoveryCode(): Promise<boolean>
  /** Returns the one-time code to display. Calling again invalidates the previous code. */
  createRecoveryCode(): Promise<string>
  restoreWithRecoveryCode(code: string): Promise<RecoveryRestoreResult>
  clearRecovery(): Promise<void>
}
