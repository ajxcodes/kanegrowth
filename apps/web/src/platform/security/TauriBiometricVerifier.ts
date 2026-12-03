import { authenticate, checkStatus } from '@choochmeque/tauri-plugin-biometry-api'
import type {
  BiometricAvailability,
  BiometricVerifier,
} from '@ports/security/BiometricVerifier'
import { isMobilePlatform } from './platform'

/**
 * Issue #43: Tauri implementation of the biometric / device-credential port.
 *
 * Issue #42: availability distinguishes enrolled biometrics from a mobile device that can still
 * fall back to its screen lock. The plugin's `authenticate(..., { allowDeviceCredential: true })`
 * already prompts for the Android device PIN/pattern or the iOS passcode, so a mobile platform
 * without enrolled biometrics reports `device-credential`. Desktop keeps `unavailable` (no
 * credential fallback exists there), and every failure still maps to `false`.
 */
export class TauriBiometricVerifier implements BiometricVerifier {
  async availability(): Promise<BiometricAvailability> {
    try {
      const status = await checkStatus()
      if (status.isAvailable) return 'biometric'
      return isMobilePlatform() ? 'device-credential' : 'unavailable'
    } catch {
      return isMobilePlatform() ? 'device-credential' : 'unavailable'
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
