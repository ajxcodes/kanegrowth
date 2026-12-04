import React, { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { IoCopyOutline } from 'react-icons/io5'
import { LOCK_PIN_MIN_LENGTH } from './lockVerifier'
import type { AppLockController } from './useAppLock'

interface LockSetupScreenProps {
  controller: AppLockController
  onDone?: () => void
  /**
   * Optional restore UI supplied by the app layer (`EncryptedBackupSettings`), keeping the
   * platform → features boundary intact.
   */
  restoreSlot?: React.ReactNode
}

/**
 * Issue #43: one-time lock setup. The recovery code is generated before the lock is marked
 * configured, shown exactly once, and only acknowledged with an explicit checkbox. The screen
 * states plainly that losing both the code and the keychain entry makes the data unrecoverable,
 * and offers a passphrase-encrypted backup restore for a fresh install.
 */
const LockSetupScreen: React.FC<LockSetupScreenProps> = ({ controller, onDone, restoreSlot }) => {
  const [usePin, setUsePin] = useState(true)
  const userTouchedPinToggleRef = useRef(false)
  const [pin, setPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [stage, setStage] = useState<'credentials' | 'recovery'>('credentials')
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null)
  const [savedCode, setSavedCode] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!controller.deviceAuthenticationAvailable) {
      setUsePin(true)
      return
    }
    if (!userTouchedPinToggleRef.current) {
      setUsePin(false)
    }
  }, [controller.deviceAuthenticationAvailable])

  const pinConfigured = usePin
  const pinError =
    pinConfigured && pin.length > 0 && !/^\d+$/.test(pin)
      ? 'The app PIN must contain digits only'
      : pinConfigured && pin.length > 0 && pin.length < LOCK_PIN_MIN_LENGTH
        ? `The app PIN must be at least ${LOCK_PIN_MIN_LENGTH} digits`
        : pinConfigured && confirmPin.length > 0 && pin !== confirmPin
          ? 'PINs do not match'
          : null

  const canContinue =
    (!pinConfigured
      ? controller.deviceAuthenticationAvailable
      : pin.length >= LOCK_PIN_MIN_LENGTH && /^\d+$/.test(pin) && pin === confirmPin)

  const handleGenerateCode = async () => {
    setError(null)
    setBusy(true)
    try {
      const code = await controller.prepareSetup(pinConfigured ? pin : undefined)
      setRecoveryCode(code)
      setStage('recovery')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleFinish = async () => {
    if (!savedCode) return
    setError(null)
    setBusy(true)
    try {
      await controller.finishSetup(pinConfigured)
      onDone?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const copyCode = async () => {
    if (!recoveryCode) return
    try {
      await navigator.clipboard.writeText(recoveryCode)
      toast.success('Recovery code copied')
    } catch {
      // Clipboard permission denied - the code is already visible for the user to write down.
    }
  }

  if (stage === 'recovery' && recoveryCode) {
    return (
      <div className="min-h-screen bg-page flex items-center justify-center kg-safe-pad-x kg-safe-pad-y">
        <div className="w-full max-w-md px-4">
          <div className="w-full rounded-lg border border-border-subtle bg-elevated p-6 space-y-4">
          <h1 className="font-display text-lg font-semibold text-text-primary">
            Save your recovery code
          </h1>
          <p className="text-sm text-text-muted">
            This is the only time this code is shown. It restores access after keychain loss or a
            forgotten PIN. There is no server reset.
          </p>
          <div className="flex items-center gap-2 rounded-lg border border-accent/40 bg-accent-subtle px-3 py-3">
            <code className="flex-1 font-mono text-base tracking-wider text-text-primary" data-testid="recovery-code">
              {recoveryCode}
            </code>
            <button
              type="button"
              onClick={() => void copyCode()}
              aria-label="Copy recovery code"
              className="rounded-lg border border-border-subtle p-2 text-text-muted hover:text-accent"
            >
              <IoCopyOutline size={16} />
            </button>
          </div>
          <p className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
            If you lose this code <strong>and</strong> this device&apos;s keychain entry, your local
            data cannot be recovered. KaneGrowth has no server-side reset.
          </p>
          <label className="flex items-start gap-2 text-sm text-text-secondary">
            <input
              type="checkbox"
              checked={savedCode}
              onChange={(event) => setSavedCode(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-border bg-elevated text-accent"
            />
            I have saved this recovery code somewhere safe.
          </label>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <button
            type="button"
            onClick={() => void handleFinish()}
            disabled={!savedCode || busy}
            className="w-full rounded-lg bg-accent px-3 py-2.5 text-sm font-medium text-white disabled:opacity-50"
          >
            {busy ? 'Finishing…' : 'Finish setup'}
          </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-page flex items-center justify-center kg-safe-pad-x kg-safe-pad-y">
      <div className="w-full max-w-md px-4 py-10">
        <div className="w-full space-y-4 rounded-lg border border-border-subtle bg-elevated p-6">
        <div>
          <h1 className="font-display text-lg font-semibold text-text-primary">Set up the app lock</h1>
          <p className="text-sm text-text-muted mt-1">
            The lock protects your local household data when you step away. Device authentication is
            preferred; an app PIN is the fallback.
          </p>
        </div>

        <p className="text-xs text-text-quiet">
          Biometrics:{' '}
          {controller.biometricsAvailable
            ? 'available on this device'
            : controller.deviceAuthenticationAvailable
              ? 'not enrolled — this device’s screen lock can still unlock KaneGrowth'
              : 'not available — an app PIN is required'}
        </p>

        <label className="flex items-center justify-between gap-3 text-sm text-text-secondary">
          <span>
            Use an app PIN
            {controller.deviceAuthenticationAvailable ? ' as a fallback' : ' (required)'}
          </span>
          <input
            type="checkbox"
            checked={usePin}
            disabled={!controller.deviceAuthenticationAvailable}
            onChange={(event) => {
              userTouchedPinToggleRef.current = true
              setUsePin(event.target.checked)
            }}
            className="h-4 w-4 rounded border-border bg-elevated text-accent"
          />
        </label>

        {pinConfigured && (
          <>
            <label className="block text-sm text-text-secondary">
              App PIN (at least {LOCK_PIN_MIN_LENGTH} digits)
              <input
                type="password"
                inputMode="numeric"
                autoComplete="off"
                value={pin}
                onChange={(event) => setPin(event.target.value)}
                className="mt-2 w-full rounded-lg border border-border-subtle bg-bg-secondary px-3 py-2 text-sm text-text-primary focus:border-accent/40 focus:outline-none"
              />
            </label>
            <label className="block text-sm text-text-secondary">
              Confirm PIN
              <input
                type="password"
                inputMode="numeric"
                autoComplete="off"
                value={confirmPin}
                onChange={(event) => setConfirmPin(event.target.value)}
                className="mt-2 w-full rounded-lg border border-border-subtle bg-bg-secondary px-3 py-2 text-sm text-text-primary focus:border-accent/40 focus:outline-none"
              />
            </label>
            {pinError && <p className="text-sm text-destructive">{pinError}</p>}
          </>
        )}

        {error && <p className="text-sm text-destructive">{error}</p>}

        <button
          type="button"
          onClick={() => void handleGenerateCode()}
          disabled={!canContinue || busy}
          className="w-full rounded-lg bg-accent px-3 py-2.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {busy ? 'Preparing…' : 'Continue'}
        </button>

        <div className="border-t border-border-subtle pt-4">
          <p className="mb-2 text-sm font-medium text-text-primary">Already have a backup?</p>
          {restoreSlot}
        </div>
        </div>
      </div>
    </div>
  )
}

export default LockSetupScreen
