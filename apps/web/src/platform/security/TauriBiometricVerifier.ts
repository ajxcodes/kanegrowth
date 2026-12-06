import { invoke } from '@tauri-apps/api/core'
import { authenticate, checkStatus } from '@choochmeque/tauri-plugin-biometry-api'
import type {
  BiometricAvailability,
  BiometricVerifier,
} from '@ports/security/BiometricVerifier'

/**
 * Issue #43/#59: Tauri implementation of the biometric / device-credential port.
 *
 * Availability is probed from real OS capability (never guessed from the user agent). Biometrics
 * come from the biometry plugin's status; device-credential availability comes from the
 * app-owned `device_credential_available` command (KeyguardManager / LAContext). Any error or
 * unknown result maps to `unavailable` so the UI never advertises a credential that does not exist.
 */
export class TauriBiometricVerifier implements BiometricVerifier {
  async availability(): Promise<BiometricAvailability> {
    try {
      const status = await checkStatus()
      if (status.isAvailable) return 'biometric'
    } catch {
      // Fall through to the real device-credential probe.
    }

    try {
      const deviceCredentialAvailable = await invoke<boolean>('device_credential_available')
      return deviceCredentialAvailable === true ? 'device-credential' : 'unavailable'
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
