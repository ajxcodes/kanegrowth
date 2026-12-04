import React, { useEffect, useState } from 'react'
import type { LockState } from './lockStateMachine'
import type { RecoveryRestoreResult } from '@ports/security/DbKeyVault'
import RecoveryCodeEntry from './RecoveryCodeEntry'

interface LockScreenProps {
  state: LockState
  pinConfigured: boolean
  biometricsAvailable: boolean
  deviceAuthenticationAvailable: boolean
  now: () => number
  storeErrorMessage?: string
  onUnlockPin: (pin: string) => Promise<void>
  onUnlockBiometrics: () => Promise<void>
  onRestoreWithRecovery: (code: string) => Promise<RecoveryRestoreResult>
  onRetryStore: () => Promise<void> | void
  onRestored?: () => void
}

const reasonCopy: Record<string, string> = {
  launch: 'Enter your app PIN or use your device authentication to continue.',
  inactivity: 'You were away for a while, so KaneGrowth locked itself.',
  suspend: 'Your device was asleep, so KaneGrowth locked itself.',
  background: 'KaneGrowth was in the background, so it locked itself.',
  manual: 'You locked KaneGrowth.',
}

const reasonHeading: Record<string, string> = {
  launch: 'KaneGrowth is locked',
  inactivity: 'Locked after inactivity',
  suspend: 'Locked while your device slept',
  background: 'Locked in the background',
  manual: 'KaneGrowth is locked',
}

/**
 * Issue #43: the lock screen. It renders no local financial data — the route tree is unmounted and
 * the native database handle is closed before this appears.
 */
const LockScreen: React.FC<LockScreenProps> = ({
  state,
  pinConfigured,
  biometricsAvailable,
  deviceAuthenticationAvailable,
  now,
  storeErrorMessage,
  onUnlockPin,
  onUnlockBiometrics,
  onRestoreWithRecovery,
  onRetryStore,
  onRestored,
}) => {
  const [, setClock] = useState(0)
  const [pin, setPin] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [showRecovery, setShowRecovery] = useState(state.status === 'store-error')
  const [biometricBusy, setBiometricBusy] = useState(false)

  useEffect(() => {
    const interval = window.setInterval(() => setClock((value) => value + 1), 1_000)
    return () => window.clearInterval(interval)
  }, [])

  const lockedOut = state.status === 'locked-out' && now() < state.lockedUntil
  const remainingSeconds = Math.max(1, Math.ceil((state.lockedUntil - now()) / 1000))
  const storeError = state.status === 'store-error'
  const deviceCredentialOnly = deviceAuthenticationAvailable && !biometricsAvailable
  const noDeviceAuthentication = !deviceAuthenticationAvailable

  const handlePinSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (lockedOut || submitting) return
    setSubmitting(true)
    try {
      await onUnlockPin(pin)
      setPin('')
    } finally {
      setSubmitting(false)
    }
  }

  const handleBiometrics = async () => {
    setBiometricBusy(true)
    try {
      await onUnlockBiometrics()
    } finally {
      setBiometricBusy(false)
    }
  }

  const heading = storeError
    ? 'Secure storage unavailable'
    : lockedOut
      ? 'Too many attempts'
      : (reasonHeading[state.reason ?? 'launch'] ?? reasonHeading.launch)

  return (
    <div className="min-h-screen bg-page flex items-center justify-center kg-safe-pad-x kg-safe-pad-y">
      <div className="w-full max-w-md px-4">
        <div className="w-full rounded-lg border border-border-subtle bg-elevated p-6 space-y-4">
        <div>
          <h1 className="font-display text-lg font-semibold text-text-primary">{heading}</h1>
          <p className="text-sm text-text-muted mt-1">
            {storeError
              ? (storeErrorMessage ??
                'KaneGrowth could not reach your OS secure storage. Unlock your keyring (or allow the access prompt) and retry — your data is safe.')
              : noDeviceAuthentication && (state.reason ?? 'launch') === 'launch'
                ? (pinConfigured
                  ? 'Enter your app PIN to continue.'
                  : 'Enter your recovery code to continue.')
                : (reasonCopy[state.reason ?? 'launch'] ?? reasonCopy.launch)}
          </p>
        </div>

        {lockedOut && (
          <p className="text-sm text-warning" role="status">
            Try again in {remainingSeconds}s
          </p>
        )}

        {storeError ? (
          <button
            type="button"
            onClick={() => void onRetryStore()}
            className="w-full rounded-lg bg-accent px-3 py-2.5 text-sm font-medium text-white disabled:opacity-50"
          >
            Retry
          </button>
        ) : (
          <>
            {deviceCredentialOnly && (
              <p className="text-sm text-text-muted">
                Biometrics aren’t available. Use this device’s screen lock, or your app PIN.
              </p>
            )}

            {noDeviceAuthentication && (
              <p className="text-sm text-text-muted">
                Device authentication isn’t available on this device.{' '}
                {pinConfigured
                  ? 'Enter your app PIN'
                  : 'Enter your recovery code below.'}
              </p>
            )}

            {deviceAuthenticationAvailable && (
              <button
                type="button"
                onClick={() => void handleBiometrics()}
                disabled={biometricBusy || lockedOut}
                className="w-full rounded-lg bg-accent px-3 py-2.5 text-sm font-medium text-white disabled:opacity-50"
              >
                {biometricBusy
                  ? 'Waiting for device authentication…'
                  : biometricsAvailable
                    ? 'Unlock with device authentication'
                    : 'Unlock with device PIN or pattern'}
              </button>
            )}

            {pinConfigured && (
              <form onSubmit={(event) => void handlePinSubmit(event)} className="space-y-3">
                <label className="block text-sm text-text-secondary">
                  App PIN
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    value={pin}
                    onChange={(event) => setPin(event.target.value)}
                    disabled={lockedOut || submitting}
                    aria-label="App PIN"
                    className="mt-2 w-full rounded-lg border border-border-subtle bg-bg-secondary px-3 py-2 text-sm text-text-primary focus:border-accent/40 focus:outline-none disabled:opacity-50"
                  />
                </label>
                <button
                  type="submit"
                  disabled={lockedOut || submitting || pin.length === 0}
                  className="w-full rounded-lg border border-border-subtle px-3 py-2 text-sm font-medium text-text-primary hover:border-accent/40 hover:bg-accent-subtle disabled:opacity-50"
                >
                  {submitting ? 'Unlocking…' : 'Unlock'}
                </button>
              </form>
            )}
          </>
        )}

        {showRecovery ? (
          <div className="space-y-3 border-t border-border-subtle pt-3">
            <p className="text-sm font-medium text-text-primary">Restore local data access</p>
            <p className="text-xs text-text-muted">
              Enter the recovery code you saved at setup. The keychain entry can be replaced without
              losing your data; without both the code and the keychain entry the data is unrecoverable.
            </p>
            <RecoveryCodeEntry onSubmit={onRestoreWithRecovery} onRestored={onRestored} />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowRecovery(true)}
            className="text-sm text-accent hover:underline"
          >
            Use a recovery code
          </button>
        )}
        </div>
      </div>
    </div>
  )
}

export default LockScreen
