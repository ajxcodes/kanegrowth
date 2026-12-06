import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { isTauriRuntime } from '@lib/isTauri'
import { SecureStoreError } from '@ports/security/SecureStore'
import type { RecoveryRestoreResult } from '@ports/security/DbKeyVault'
import { DEFAULT_INACTIVITY_MS, reduceLockState } from './lockStateMachine'
import type { LockEvent, LockState } from './lockStateMachine'
import {
  DEFAULT_LOCK_CONFIG,
  LOCK_CONFIG_CHANGED_EVENT,
  readLockConfig,
  writeLockConfig,
  type LockConfig,
} from './lockConfig'
import { createLockVerifier } from './lockVerifier'
import { isMobilePlatform } from './platform'
import { LOCK_REQUEST_EVENT } from './lockEvents'
import type { SecurityRuntime } from './securityServices'
import {
  BIOMETRIC_LOCKOUT_MS,
  BIOMETRIC_MAX_ATTEMPTS,
  initialLockState,
  lockEffects,
} from './lockStateMachine'

const TICK_INTERVAL_MS = 5_000
const LOCKOUT_TICK_INTERVAL_MS = 1_000
const DESKTOP_HIDE_SUSPEND_MS = 30_000

type BiometricAttemptState = {
  active: boolean
  backgrounded: boolean
  suspended: boolean
  manualLocked: boolean
}

const createBiometricAttempt = (): BiometricAttemptState => ({
  active: false,
  backgrounded: false,
  suspended: false,
  manualLocked: false,
})

const settleVisibility = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0)
  })

export interface AppLockController {
  state: LockState
  inactivityMs: number
  pinConfigured: boolean
  biometricsAvailable: boolean
  /** True when biometrics or a device screen lock/passcode can satisfy the prompt. */
  deviceAuthenticationAvailable: boolean
  now(): number
  unlockWithPin(pin: string): Promise<void>
  unlockWithBiometrics(): Promise<void>
  retryStore(): Promise<void>
  lockNow(): void
  prepareSetup(pin?: string): Promise<string>
  finishSetup(pinConfigured: boolean, inactivityMs?: number): Promise<void>
  restoreWithRecovery(code: string): Promise<RecoveryRestoreResult>
  changeInactivity(inactivityMs: number): Promise<void>
  regenerateRecoveryCode(): Promise<string>
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * Issue #43: owns the reducer, the secure-store reads/writes and the OS/window listeners. The gate
 * component is a thin renderer over this so the whole lifecycle is testable with an injected
 * `SecurityRuntime`.
 */
export const useAppLock = (runtime: SecurityRuntime): AppLockController => {
  const [state, dispatch] = useReducer(
    reduceLockState,
    runtime.now(),
    (now) => initialLockState(now)
  )
  const [config, setConfig] = useState<LockConfig>(() => ({ ...DEFAULT_LOCK_CONFIG }))
  const [biometricsAvailable, setBiometricsAvailable] = useState(false)
  const [deviceAuthenticationAvailable, setDeviceAuthenticationAvailable] = useState(false)

  const loadedRef = useRef(false)
  const dbClosedRef = useRef(false)
  const previousStateRef = useRef<LockState>(state)
  const biometricAttemptsRef = useRef(0)
  const biometricAttemptRef = useRef<BiometricAttemptState>(createBiometricAttempt())

  const safeDispatch = useCallback((event: LockEvent) => dispatch(event), [])

  const loadConfig = useCallback(async () => {
    try {
      const next = await readLockConfig(runtime.getSecureStore())
      setConfig(next)
      safeDispatch(
        next.configured
          ? { type: 'CONFIG_PRESENT', now: runtime.now() }
          : { type: 'CONFIG_MISSING', now: runtime.now() }
      )
    } catch (error) {
      safeDispatch({
        type: 'STORE_ERROR',
        now: runtime.now(),
        message: messageOf(error),
      })
    }
  }, [runtime, safeDispatch])

  // Initial config read. The ref makes React StrictMode's doubled effect a no-op the second time.
  useEffect(() => {
    if (loadedRef.current) return
    loadedRef.current = true
    void loadConfig()
  }, [loadConfig])

  // Biometric availability is advisory: unavailable simply means the PIN is the only factor.
  useEffect(() => {
    let cancelled = false
    void runtime
      .getBiometricVerifier()
      .availability()
      .then((availability) => {
        if (cancelled) return
        setBiometricsAvailable(availability === 'biometric')
        setDeviceAuthenticationAvailable(availability !== 'unavailable')
      })
      .catch(() => {
        if (!cancelled) {
          setBiometricsAvailable(false)
          setDeviceAuthenticationAvailable(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [runtime])

  // Closing the native handle is what actually hides the data: no query path exists while locked.
  // Only a transition *into* a closed state closes once; `unconfigured` deliberately keeps the DB
  // open because setup needs it for the recovery file and fresh-install restore.
  useEffect(() => {
    const previous = previousStateRef.current
    previousStateRef.current = state
    const effects = lockEffects(previous, state)
    if (effects.includes('close-db') && !dbClosedRef.current) {
      dbClosedRef.current = true
      void runtime.closeDb().catch(() => {
        // The handle may already be closed; the route stays unmounted either way.
      })
    }
  }, [state, runtime])

  // Activity tracking + wall-clock inactivity tick. Only while unlocked.
  useEffect(() => {
    if (state.status !== 'unlocked') return
    const now = () => runtime.now()
    const onActivity = () => safeDispatch({ type: 'ACTIVITY', now: now() })
    window.addEventListener('pointerdown', onActivity)
    window.addEventListener('keydown', onActivity)
    window.addEventListener('focus', onActivity)
    const interval = window.setInterval(
      () => safeDispatch({ type: 'TICK', now: now(), inactivityMs: config.inactivityMs }),
      TICK_INTERVAL_MS
    )
    return () => {
      window.removeEventListener('pointerdown', onActivity)
      window.removeEventListener('keydown', onActivity)
      window.removeEventListener('focus', onActivity)
      window.clearInterval(interval)
    }
  }, [state.status, config.inactivityMs, runtime, safeDispatch])

  // Drive the visible lockout countdown to completion.
  useEffect(() => {
    if (state.status !== 'locked-out') return
    const interval = window.setInterval(() => {
      safeDispatch({ type: 'TICK', now: runtime.now(), inactivityMs: config.inactivityMs })
    }, LOCKOUT_TICK_INTERVAL_MS)
    return () => window.clearInterval(interval)
  }, [state.status, config.inactivityMs, runtime, safeDispatch])

  // Backgrounding: immediate lock on mobile, 30s hidden gap on desktop.
  useEffect(() => {
    let hiddenAt: number | null = null
    const onVisibilityChange = () => {
      if (document.hidden) {
        hiddenAt = runtime.now()
        if (isMobilePlatform()) {
          if (biometricAttemptRef.current.active) {
            biometricAttemptRef.current.backgrounded = true
            hiddenAt = null
            return
          }
          safeDispatch({ type: 'BACKGROUND', now: hiddenAt })
        }
        return
      }
      const hiddenSince = hiddenAt
      hiddenAt = null
      if (hiddenSince !== null && runtime.now() - hiddenSince >= DESKTOP_HIDE_SUSPEND_MS) {
        if (biometricAttemptRef.current.active) {
          biometricAttemptRef.current.suspended = true
          return
        }
        safeDispatch({ type: 'SUSPEND', now: runtime.now() })
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [runtime, safeDispatch])

  // Tauri suspend/resume events (mobile platform signal; desktop is covered by the tick).
  useEffect(() => {
    if (!isTauriRuntime()) return
    let cancelled = false
    let unlisten: (() => void) | null = null
    void listen('security://suspend', () => {
      if (biometricAttemptRef.current.active) {
        biometricAttemptRef.current.suspended = true
        return
      }
      safeDispatch({ type: 'SUSPEND', now: runtime.now() })
    })
      .then((stop) => {
        if (cancelled) stop()
        else unlisten = stop
      })
      .catch(() => {
        // No event bridge (e.g. a stripped build) - inactivity still locks.
      })
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [runtime, safeDispatch])

  // Manual "Lock now" from Settings.
  useEffect(() => {
    const onLockRequest = () => {
      if (biometricAttemptRef.current.active) {
        biometricAttemptRef.current.manualLocked = true
        return
      }
      safeDispatch({ type: 'MANUAL_LOCK', now: runtime.now() })
    }
    window.addEventListener(LOCK_REQUEST_EVENT, onLockRequest)
    return () => window.removeEventListener(LOCK_REQUEST_EVENT, onLockRequest)
  }, [runtime, safeDispatch])

  // A Settings change to the inactivity window takes effect immediately for a mounted gate.
  useEffect(() => {
    const onConfigChanged = () => {
      void readLockConfig(runtime.getSecureStore())
        .then((next) => {
          setConfig(next)
          if (!next.configured) {
            safeDispatch({ type: 'RECOVERY_RESTORED', now: runtime.now() })
          }
        })
        .catch(() => {
          safeDispatch({ type: 'STORE_ERROR', now: runtime.now(), message: 'Secure storage unavailable' })
        })
    }
    window.addEventListener(LOCK_CONFIG_CHANGED_EVENT, onConfigChanged)
    return () => window.removeEventListener(LOCK_CONFIG_CHANGED_EVENT, onConfigChanged)
  }, [runtime, safeDispatch])

  const unlockWithPin = useCallback(
    async (pin: string) => {
      const now = () => runtime.now()
      safeDispatch({ type: 'ATTEMPT', method: 'pin', now: now() })
      try {
        const verifier = createLockVerifier(runtime.getSecureStore())
        const result = await verifier.verify(pin, now())
        if (!result.ok) {
          safeDispatch({
            type: 'FAILURE',
            method: 'pin',
            attempts: result.attempts,
            lockedUntil: result.lockedUntil,
            now: now(),
          })
          return
        }
        // AC4: commit the unlock before reopening DB. Keep the DB handle closed while the UI is
        // locked/uncommitted; normal suspend/background handlers close it via the lock effect.
        dbClosedRef.current = false
        safeDispatch({ type: 'SUCCESS', now: now() })
        try {
          await runtime.reopenDb()
          if (dbClosedRef.current) {
            // A lock transition closed the handle while reopen was in flight; keep it closed.
            await runtime.closeDb().catch(() => {
              // Best effort: the gate is already locked.
            })
            return
          }
          dbClosedRef.current = false
        } catch (error) {
          dbClosedRef.current = true
          await runtime.closeDb().catch(() => {
            // Best effort: fail closed into store error.
          })
          safeDispatch({
            type: 'STORE_ERROR',
            now: now(),
            message:
              error instanceof SecureStoreError
                ? error.message
                : messageOf(error),
          })
        }
      } catch (error) {
        safeDispatch({
          type: 'STORE_ERROR',
          now: now(),
          message:
            error instanceof SecureStoreError
              ? error.message
              : messageOf(error),
        })
      }
    },
    [runtime, safeDispatch]
  )

  const unlockWithBiometrics = useCallback(async () => {
    const now = () => runtime.now()
    safeDispatch({ type: 'ATTEMPT', method: 'biometric', now: now() })
    const attempt: BiometricAttemptState = {
      active: true,
      backgrounded: false,
      suspended: false,
      manualLocked: false,
    }
    biometricAttemptRef.current = attempt
    let ok = false
    try {
      ok = await runtime.getBiometricVerifier().authenticate('Unlock KaneGrowth')
    } catch {
      ok = false
    }

    // Keep the guard active through settle/commit so suspend/manual-lock events cannot slip
    // through the post-authenticate or post-reopen window and leave the DB open behind a locked UI.
    const abortLocked = async (type: 'SUSPEND' | 'MANUAL_LOCK' | 'BACKGROUND', closeDb: boolean) => {
      biometricAttemptRef.current = createBiometricAttempt()
      if (closeDb) {
        await runtime.closeDb().catch(() => {
          // Best effort: the gate stays locked regardless.
        })
        dbClosedRef.current = true
      }
      safeDispatch({ type, now: now() })
    }

    if (attempt.suspended) {
      await abortLocked('SUSPEND', false)
      return
    }

    if (attempt.manualLocked) {
      await abortLocked('MANUAL_LOCK', false)
      return
    }

    if (attempt.backgrounded) {
      await settleVisibility()
      if (attempt.suspended) {
        await abortLocked('SUSPEND', false)
        return
      }
      if (attempt.manualLocked) {
        await abortLocked('MANUAL_LOCK', false)
        return
      }
      if (typeof document !== 'undefined' && document.hidden) {
        await abortLocked('BACKGROUND', false)
        return
      }
    }

    if (ok) {
      // AC4: do not reopen the DB before the unlock is committed. Resolve any genuine
      // background/suspend/manual-lock race while the UI is still locked and the DB is closed.
      if (attempt.suspended) {
        await abortLocked('SUSPEND', false)
        return
      }
      if (attempt.manualLocked) {
        await abortLocked('MANUAL_LOCK', false)
        return
      }
      if (attempt.backgrounded || (typeof document !== 'undefined' && document.hidden && isMobilePlatform())) {
        await settleVisibility()
        if (attempt.suspended) {
          await abortLocked('SUSPEND', false)
          return
        }
        if (attempt.manualLocked) {
          await abortLocked('MANUAL_LOCK', false)
          return
        }
        if (typeof document !== 'undefined' && document.hidden && isMobilePlatform()) {
          await abortLocked('BACKGROUND', false)
          return
        }
      }

      // Commit the unlock first (UI no longer locked), then reopen the DB. This keeps the
      // DB handle closed while the UI is locked/uncommitted (AC4). Normal suspend/background
      // handlers remain effective after commit and will close the DB via the lock effect.
      biometricAttemptRef.current = createBiometricAttempt()
      biometricAttemptsRef.current = 0
      dbClosedRef.current = false
      safeDispatch({ type: 'SUCCESS', now: now() })
      try {
        await runtime.reopenDb()
        if (dbClosedRef.current) {
          // A lock transition closed the handle while reopen was in flight; keep it closed.
          await runtime.closeDb().catch(() => {
            // Best effort: the gate is already locked.
          })
          return
        }
        dbClosedRef.current = false
      } catch (error) {
        dbClosedRef.current = true
        await runtime.closeDb().catch(() => {
          // Best effort: fail closed into store error.
        })
        safeDispatch({ type: 'STORE_ERROR', now: now(), message: messageOf(error) })
      }
      return
    }

    biometricAttemptRef.current = createBiometricAttempt()
    biometricAttemptsRef.current += 1
    const attempts = biometricAttemptsRef.current
    const lockedUntil =
      attempts >= BIOMETRIC_MAX_ATTEMPTS ? now() + BIOMETRIC_LOCKOUT_MS : 0
    safeDispatch({
      type: 'FAILURE',
      method: 'biometric',
      attempts,
      lockedUntil,
      now: now(),
    })
  }, [runtime, safeDispatch])

  const retryStore = useCallback(async () => {
    safeDispatch({ type: 'RETRY_STORE', now: runtime.now() })
    await loadConfig()
  }, [loadConfig, runtime, safeDispatch])

  const lockNow = useCallback(() => {
    safeDispatch({ type: 'MANUAL_LOCK', now: runtime.now() })
  }, [runtime, safeDispatch])

  const prepareSetup = useCallback(
    async (pin?: string) => {
      if (pin) {
        await createLockVerifier(runtime.getSecureStore()).setup(pin)
      }
      return runtime.getDbKeyVault().createRecoveryCode()
    },
    [runtime]
  )

  const finishSetup = useCallback(
    async (pinConfigured: boolean, inactivityMs = config.inactivityMs) => {
      await writeLockConfig(
        { configured: true, inactivityMs, pinConfigured },
        runtime.getSecureStore()
      )
      setConfig({
        version: 1,
        configured: true,
        inactivityMs,
        pinConfigured,
      })
      safeDispatch({ type: 'CONFIGURE', now: runtime.now() })
      safeDispatch({ type: 'SUCCESS', now: runtime.now() })
    },
    [config.inactivityMs, runtime, safeDispatch]
  )

  const restoreWithRecovery = useCallback(
    async (code: string) => {
      const result = await runtime.getDbKeyVault().restoreWithRecoveryCode(code)
      if (result.status !== 'restored') return result

      const store = runtime.getSecureStore()
      try {
        await createLockVerifier(store).clear()
      } catch {
        // Best effort: a missing verifier is the desired end state.
      }
      try {
        await store.delete('lock-config')
      } catch {
        // Best effort: a missing config forces re-setup, which is the desired end state.
      }
      setConfig({ ...DEFAULT_LOCK_CONFIG })
      // AC4: commit the recovery/unlock state before reopening DB. On reopen failure, fail closed
      // (close DB + store error) so no handle remains open behind a locked UI.
      safeDispatch({ type: 'RECOVERY_RESTORED', now: runtime.now() })
      try {
        await runtime.reopenDb()
        dbClosedRef.current = false
      } catch (error) {
        dbClosedRef.current = true
        await runtime.closeDb().catch(() => {
          // Best effort: fail closed into store error.
        })
        safeDispatch({
          type: 'STORE_ERROR',
          now: runtime.now(),
          message:
            error instanceof SecureStoreError
              ? error.message
              : messageOf(error),
        })
      }
      return result
    },
    [runtime, safeDispatch]
  )

  const changeInactivity = useCallback(
    async (inactivityMs: number) => {
      const next: LockConfig = { ...config, inactivityMs }
      await writeLockConfig(
        {
          configured: next.configured,
          inactivityMs: next.inactivityMs,
          pinConfigured: next.pinConfigured,
        },
        runtime.getSecureStore()
      )
      setConfig(next)
    },
    [config, runtime]
  )

  const regenerateRecoveryCode = useCallback(
    () => runtime.getDbKeyVault().createRecoveryCode(),
    [runtime]
  )

  return {
    state,
    inactivityMs: config.inactivityMs,
    pinConfigured: config.pinConfigured,
    biometricsAvailable,
    deviceAuthenticationAvailable,
    now: () => runtime.now(),
    unlockWithPin,
    unlockWithBiometrics,
    retryStore,
    lockNow,
    prepareSetup,
    finishSetup,
    restoreWithRecovery,
    changeInactivity,
    regenerateRecoveryCode,
  }
}
