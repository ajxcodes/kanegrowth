import { getSecureStore } from '@lib/secureStore'
import { isTauriRuntime } from '@lib/isTauri'
import type { SecureStore } from '@ports/security/SecureStore'
import type { DbKeyVault } from '@ports/security/DbKeyVault'
import type { BiometricVerifier } from '@ports/security/BiometricVerifier'
import { closeLocalDb, reopenLocalDb } from '@platform/db/bootstrapLocalDb'
import { TauriDbKeyVault, UnavailableDbKeyVault } from './TauriDbKeyVault'
import {
  TauriBiometricVerifier,
  UnavailableBiometricVerifier,
} from './TauriBiometricVerifier'

/**
 * Issue #43: the runtime the lock gate runs against. Every dependency is a function so tests can
 * inject fakes without touching the real keychain, biometric prompt, or database handle.
 */
export interface SecurityRuntime {
  now(): number
  getSecureStore(): SecureStore
  getDbKeyVault(): DbKeyVault
  getBiometricVerifier(): BiometricVerifier
  closeDb(): Promise<void>
  reopenDb(): Promise<void>
}

export const createDefaultSecurityRuntime = (): SecurityRuntime => ({
  now: () => Date.now(),
  getSecureStore: () => getSecureStore(),
  getDbKeyVault: () => (isTauriRuntime() ? new TauriDbKeyVault() : new UnavailableDbKeyVault()),
  getBiometricVerifier: () =>
    isTauriRuntime() ? new TauriBiometricVerifier() : new UnavailableBiometricVerifier(),
  closeDb: () => closeLocalDb(),
  reopenDb: () => reopenLocalDb(),
})

export const defaultSecurityRuntime: SecurityRuntime = createDefaultSecurityRuntime()

let runtimeOverride: SecurityRuntime | null = null

/** Injected/resettable runtime so tests (and embedded hosts) never touch the real keychain. */
export const getSecurityRuntime = (): SecurityRuntime => runtimeOverride ?? defaultSecurityRuntime

export const setSecurityRuntimeForTests = (runtime: SecurityRuntime | null): void => {
  runtimeOverride = runtime
}

export const resetSecurityRuntimeForTests = (): void => {
  runtimeOverride = null
}

export { getSecureStore, resetSecureStoreForTests, setSecureStoreForTests } from '@lib/secureStore'

/** Convenience accessors matching the plan's injectable service surface. */
export const getDbKeyVault = (): DbKeyVault => getSecurityRuntime().getDbKeyVault()
export const getBiometricVerifier = (): BiometricVerifier =>
  getSecurityRuntime().getBiometricVerifier()

/**
 * Removes every device-local security artefact: the PIN verifier, the lock config and the
 * recovery envelope. Used after a local rebuild/wipe, where the recreated store has a new key and
 * the old recovery file would wrap a key that no longer opens anything.
 *
 * Best-effort: a failing secure store must not make the rebuild itself fail.
 */
export const clearDeviceSecurityMaterial = async (
  runtime: SecurityRuntime = getSecurityRuntime()
): Promise<void> => {
  const store = runtime.getSecureStore()
  try {
    await store.delete('lock-verifier')
  } catch {
    // Already gone / store unavailable.
  }
  try {
    await store.delete('lock-config')
  } catch {
    // Already gone / store unavailable.
  }
  try {
    await runtime.getDbKeyVault().clearRecovery()
  } catch {
    // Already gone / not configured.
  }
}
