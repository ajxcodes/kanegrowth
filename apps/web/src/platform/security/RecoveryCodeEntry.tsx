import React, { useState } from 'react'
import type { RecoveryRestoreResult } from '@ports/security/DbKeyVault'

interface RecoveryCodeEntryProps {
  onSubmit: (code: string) => Promise<RecoveryRestoreResult>
  onRestored?: () => void
  submitLabel?: string
  disabled?: boolean
}

/**
 * Issue #43: reusable recovery-code form. Used by the lock screen and by the local-db recovery
 * gate when the OS keychain entry is gone. The code is only ever submitted to the opaque
 * `DbKeyVault`; it is never persisted in the webview.
 */
const RecoveryCodeEntry: React.FC<RecoveryCodeEntryProps> = ({
  onSubmit,
  onRestored,
  submitLabel = 'Restore access',
  disabled = false,
}) => {
  const [code, setCode] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [lockedOutUntil, setLockedOutUntil] = useState<number | null>(null)

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!code.trim() || submitting || disabled) return
    setSubmitting(true)
    setError(null)
    try {
      const result = await onSubmit(code)
      switch (result.status) {
        case 'restored':
          setCode('')
          onRestored?.()
          break
        case 'invalid-code':
          setError(
            `That code is not correct. ${result.attemptsRemaining} ${
              result.attemptsRemaining === 1 ? 'attempt' : 'attempts'
            } remaining.`
          )
          break
        case 'locked-out':
          setLockedOutUntil(Date.now() + result.retryAfterMs)
          setError(`Too many attempts. Try again in ${Math.ceil(result.retryAfterMs / 1000)}s.`)
          break
        case 'not-configured':
          setError('No recovery code is configured on this device.')
          break
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  const lockedOut = lockedOutUntil !== null && Date.now() < lockedOutUntil

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="space-y-3">
      <label className="block text-sm text-text-secondary">
        Recovery code
        <input
          type="text"
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder="XXXXX-XXXXX-XXXXX-XXXXX"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          disabled={disabled || submitting || lockedOut}
          className="mt-2 w-full rounded-lg border border-border-subtle bg-bg-secondary px-3 py-2 font-mono text-sm uppercase tracking-wider text-text-primary focus:border-accent/40 focus:outline-none disabled:opacity-50"
        />
      </label>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={disabled || submitting || lockedOut || !code.trim()}
        className="w-full rounded-lg border border-border-subtle px-3 py-2 text-sm font-medium text-text-primary hover:border-accent/40 hover:bg-accent-subtle disabled:opacity-50"
      >
        {submitting ? 'Checking…' : submitLabel}
      </button>
    </form>
  )
}

export default RecoveryCodeEntry
