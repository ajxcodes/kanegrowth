import React, { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { getApiErrorMessage } from '@lib/apiError'
import {
  LOCK_CONFIG_CHANGED_EVENT,
  readLockConfig,
  writeLockConfig,
  type LockConfig,
} from '@platform/security/lockConfig'
import { createLockVerifier, LOCK_PIN_MIN_LENGTH } from '@platform/security/lockVerifier'
import { getSecurityRuntime } from '@platform/security/securityServices'
import { requestManualLock } from '@platform/security/lockEvents'
import { INACTIVITY_OPTIONS_MS } from '@platform/security/lockStateMachine'
import RecoveryCodeEntry from '@platform/security/RecoveryCodeEntry'
import type { RecoveryRestoreResult } from '@ports/security/DbKeyVault'

const inactivityLabel = (ms: number): string =>
  ms === 60_000 ? '1 minute' : ms === 300_000 ? '5 minutes' : ms === 900_000 ? '15 minutes' : `${ms} ms`

/**
 * Issue #43: Settings panel for the app lock. There is deliberately no "turn off" switch in local
 * mode (AC2). Changing the PIN rewrites only the secure-store verifier — never the SQLCipher key —
 * and "Regenerate recovery code" invalidates the previous code.
 */
const SecuritySettings: React.FC = () => {
  const runtime = getSecurityRuntime()

  const [config, setConfig] = useState<LockConfig | null>(null)
  const [biometricsAvailable, setBiometricsAvailable] = useState(false)
  const [deviceAuthenticationAvailable, setDeviceAuthenticationAvailable] = useState(false)
  const [pin, setPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [savingPin, setSavingPin] = useState(false)
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null)
  const [showRestore, setShowRestore] = useState(false)
  const [busy, setBusy] = useState(false)

  const reload = React.useCallback(async () => {
    try {
      setConfig(await readLockConfig(runtime.getSecureStore()))
    } catch {
      setConfig(null)
    }
  }, [runtime])

  useEffect(() => {
    void reload()
    void runtime
      .getBiometricVerifier()
      .availability()
      .then((availability) => {
        setBiometricsAvailable(availability === 'biometric')
        setDeviceAuthenticationAvailable(availability !== 'unavailable')
      })
      .catch(() => {
        setBiometricsAvailable(false)
        setDeviceAuthenticationAvailable(false)
      })
  }, [reload, runtime])

  const handleChangePin = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!/^\d+$/.test(pin) || pin.length < LOCK_PIN_MIN_LENGTH) {
      toast.error(`PIN must be at least ${LOCK_PIN_MIN_LENGTH} digits`)
      return
    }
    if (pin !== confirmPin) {
      toast.error('PINs do not match')
      return
    }
    setSavingPin(true)
    try {
      await createLockVerifier(runtime.getSecureStore()).setup(pin)
      await writeLockConfig(
        {
          configured: config?.configured ?? true,
          inactivityMs: config?.inactivityMs ?? 300_000,
          pinConfigured: true,
        },
        runtime.getSecureStore()
      )
      setPin('')
      setConfirmPin('')
      await reload()
      toast.success('App PIN updated')
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Failed to update the app PIN'))
    } finally {
      setSavingPin(false)
    }
  }

  const handleInactivityChange = async (inactivityMs: number) => {
    try {
      await writeLockConfig(
        {
          configured: config?.configured ?? true,
          inactivityMs,
          pinConfigured: config?.pinConfigured ?? false,
        },
        runtime.getSecureStore()
      )
      await reload()
      toast.success('Auto-lock timing updated')
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Failed to update auto-lock timing'))
    }
  }

  const handleRegenerate = async () => {
    setBusy(true)
    try {
      const code = await runtime.getDbKeyVault().createRecoveryCode()
      setRecoveryCode(code)
      toast.success('New recovery code generated. The previous code no longer works.')
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Failed to generate a recovery code'))
    } finally {
      setBusy(false)
    }
  }

  const handleRestore = async (code: string): Promise<RecoveryRestoreResult> => {
    const result = await runtime.getDbKeyVault().restoreWithRecoveryCode(code)
    if (result.status === 'restored') {
      // The verifier/config were cleared by recovery; tell a mounted gate to force re-setup.
      window.dispatchEvent(new Event(LOCK_CONFIG_CHANGED_EVENT))
      await reload()
      toast.success('Access restored. Set up the app lock again to continue.')
    }
    return result
  }

  const factor =
    config?.pinConfigured
      ? 'app PIN'
      : biometricsAvailable
        ? 'device authentication'
        : deviceAuthenticationAvailable
          ? 'device screen lock'
          : 'app PIN (device authentication unavailable)'

  return (
    <div>
      <p className="section-label mb-3">App lock</p>
      <div className="space-y-4 rounded-lg border border-border-subtle p-4">
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="text-text-secondary">Status</span>
          <span className="font-medium text-text-primary">
            {config?.configured ? `On — ${factor}` : 'Not configured'}
          </span>
        </div>
        {config?.configured && (
          <p className="text-xs text-text-quiet">
            The lock protects local household data on this device. It is independent of your account
            password and of the database encryption key.
          </p>
        )}

        <label className="block text-sm text-text-secondary">
          Auto-lock after inactivity
          <select
            value={config?.inactivityMs ?? 300_000}
            onChange={(event) => void handleInactivityChange(Number(event.target.value))}
            className="mt-2 w-full rounded-lg border border-border-subtle bg-bg-secondary px-3 py-2 text-sm text-text-primary focus:border-accent/40 focus:outline-none"
          >
            {INACTIVITY_OPTIONS_MS.map((option) => (
              <option key={option} value={option}>
                {inactivityLabel(option)}
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          onClick={requestManualLock}
          className="w-full rounded-lg border border-border-subtle px-3 py-2 text-sm font-medium text-text-primary hover:border-accent/40 hover:bg-accent-subtle"
        >
          Lock now
        </button>

        <form onSubmit={(event) => void handleChangePin(event)} className="space-y-2 border-t border-border-subtle pt-3">
          <p className="text-sm font-medium text-text-primary">
            {config?.pinConfigured ? 'Change app PIN' : 'Add an app PIN'}
          </p>
          <input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            placeholder={`New PIN (at least ${LOCK_PIN_MIN_LENGTH} digits)`}
            value={pin}
            onChange={(event) => setPin(event.target.value)}
            className="w-full rounded-lg border border-border-subtle bg-bg-secondary px-3 py-2 text-sm text-text-primary focus:border-accent/40 focus:outline-none"
          />
          <input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            placeholder="Confirm new PIN"
            value={confirmPin}
            onChange={(event) => setConfirmPin(event.target.value)}
            className="w-full rounded-lg border border-border-subtle bg-bg-secondary px-3 py-2 text-sm text-text-primary focus:border-accent/40 focus:outline-none"
          />
          <button
            type="submit"
            disabled={savingPin}
            className="w-full rounded-lg border border-border-subtle px-3 py-2 text-sm font-medium text-text-primary hover:border-accent/40 disabled:opacity-50"
          >
            {savingPin ? 'Saving…' : config?.pinConfigured ? 'Update PIN' : 'Set PIN'}
          </button>
        </form>

        <div className="space-y-2 border-t border-border-subtle pt-3">
          <button
            type="button"
            onClick={() => void handleRegenerate()}
            disabled={busy}
            className="w-full rounded-lg border border-border-subtle px-3 py-2 text-sm font-medium text-text-primary hover:border-accent/40 disabled:opacity-50"
          >
            {busy ? 'Generating…' : 'Regenerate recovery code'}
          </button>
          {recoveryCode && (
            <div className="rounded-lg border border-accent/40 bg-accent-subtle px-3 py-3">
              <p className="text-xs text-text-muted">
                Shown once. Store it somewhere safe — it is the only way back if this device&apos;s
                keychain entry is lost.
              </p>
              <code className="mt-2 block font-mono text-base tracking-wider text-text-primary">
                {recoveryCode}
              </code>
            </div>
          )}
          <button
            type="button"
            onClick={() => setShowRestore((value) => !value)}
            className="w-full rounded-lg border border-border-subtle px-3 py-2 text-sm font-medium text-text-primary hover:border-accent/40"
          >
            Restore access with a recovery code
          </button>
          {showRestore && <RecoveryCodeEntry onSubmit={handleRestore} />}
        </div>
      </div>
    </div>
  )
}

export default SecuritySettings
