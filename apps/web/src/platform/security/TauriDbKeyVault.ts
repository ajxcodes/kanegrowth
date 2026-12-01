import { invoke } from '@tauri-apps/api/core'
import type {
  DbKeyVault,
  RecoveryRestoreResult,
  RecoveryStatus,
} from '@ports/security/DbKeyVault'
import { SecureStoreError } from '@ports/security/SecureStore'

/**
 * Issue #43: Tauri implementation of the opaque `DbKeyVault` port. The raw SQLCipher key never
 * leaves Rust — these commands wrap/unwrap a copy inside `recovery.rs` and write it straight back
 * to the OS credential store.
 */

interface RawRecoveryOutcome {
  status: 'restored' | 'invalid-code' | 'locked-out' | 'not-configured'
  attemptsRemaining?: number
  retryAfterMs?: number
}

const mapOutcome = (raw: RawRecoveryOutcome): RecoveryRestoreResult => {
  switch (raw.status) {
    case 'restored':
      return { status: 'restored' }
    case 'invalid-code':
      return { status: 'invalid-code', attemptsRemaining: raw.attemptsRemaining ?? 0 }
    case 'locked-out':
      return { status: 'locked-out', retryAfterMs: raw.retryAfterMs ?? 0 }
    case 'not-configured':
    default:
      return { status: 'not-configured' }
  }
}

export class TauriDbKeyVault implements DbKeyVault {
  async hasRecoveryCode(): Promise<boolean> {
    const status = await invoke<RecoveryStatus>('recovery_status')
    return status.configured === true
  }

  async createRecoveryCode(): Promise<string> {
    const created = await invoke<{ code: string }>('recovery_create')
    return created.code
  }

  async restoreWithRecoveryCode(code: string): Promise<RecoveryRestoreResult> {
    const raw = await invoke<RawRecoveryOutcome>('recovery_restore', { code })
    return mapOutcome(raw)
  }

  async clearRecovery(): Promise<void> {
    await invoke('recovery_clear')
  }
}

/** Fail-closed vault for non-Tauri runtimes (the lock is not active there). */
export class UnavailableDbKeyVault implements DbKeyVault {
  private fail(): never {
    throw new SecureStoreError('unavailable', 'Recovery is only available in the desktop app')
  }

  async hasRecoveryCode(): Promise<boolean> {
    return this.fail()
  }

  async createRecoveryCode(): Promise<string> {
    return this.fail()
  }

  async restoreWithRecoveryCode(): Promise<RecoveryRestoreResult> {
    return this.fail()
  }

  async clearRecovery(): Promise<void> {
    this.fail()
  }
}
