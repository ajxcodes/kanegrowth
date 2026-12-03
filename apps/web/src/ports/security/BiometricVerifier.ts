/**
 * Issue #43: OS biometrics / device-credential port (Touch ID, Windows Hello, Face ID, Android
 * BiometricPrompt). The verifier is only a UI gate: a `false` result means "fail closed", and the
 * caller must fall back to the app PIN rather than letting the user through. There is no path from
 * a biometric success to the SQLCipher key, and no biometric template is ever stored by the app.
 *
 * Issue #42 widens the availability shape so the UI can distinguish "biometrics are enrolled" from
 * "no biometrics, but this device has a screen lock / passcode the prompt can fall back to". A
 * device with neither reports `unavailable`.
 *
 * This module is a Hexagonal port: it imports nothing.
 */

export type BiometricAvailability = 'biometric' | 'device-credential' | 'unavailable'

export interface BiometricVerifier {
  availability(): Promise<BiometricAvailability>
  authenticate(reason: string): Promise<boolean>
}
