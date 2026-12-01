import { authenticate, checkStatus } from '@choochmeque/tauri-plugin-biometry-api'
import type {
  BiometricAvailability,
  BiometricVerifier,
} from '@ports/security/BiometricVerifier'

/**
 * Issue #43: Tauri implementation of the biometric / device-credential port.
 *
 * Every failure — including `biometryLockout`, a user cancel, or a plugin error — maps to `false`
 * or `unavailable`. The caller falls back to the app PIN; there is no "biometrics failed, let them
 * through" path.
 */
export class TauriBiometricVerifier implements BiometricVerifier {
  async availability(): Promise<BiometricAvailability> {
    try {
      const status = await checkStatus()
      return status.isAvailable ? 'available' : 'unavailable'
    } catch {
      return 'unavailable'
    }
  }

  async authenticate(reason: string): Promise<boolean> {
    try {
      await authenticate(reason, { allowDeviceCredential: true, cancelTitle: 'Cancel' })
      return true
    } catch {
      return false
    }
  }
}

/** Non-Tauri runtime: no biometric prompt exists, so the PIN is the only factor. */
export class UnavailableBiometricVerifier implements BiometricVerifier {
  async availability(): Promise<BiometricAvailability> {
    return 'unavailable'
  }

  async authenticate(): Promise<boolean> {
    return false
  }
}
