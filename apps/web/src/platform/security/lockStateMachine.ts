/**
 * Issue #43: the app-lock state machine. Pure and import-free so every transition is unit-testable
 * without React, the OS keychain or a database.
 *
 * Invariants:
 * - Only a successful attempt from `unlocking` reaches `unlocked`.
 * - `store-error` is terminal until an explicit `RETRY_STORE`; nothing unlocks through it.
 * - The reducer never invents a lockout deadline. `FAILURE` carries the attempt count and deadline
 *   computed by the caller (the persisted PIN verifier or the in-memory biometric counter), so the
 *   UI and the secure-store state cannot disagree.
 * - `TICK` uses wall-clock (`now - lastActiveAt`), so an OS sleep that freezes timers still locks on
 *   wake rather than waiting for a brand-new inactivity window.
 */

export const INACTIVITY_OPTIONS_MS = [60_000, 300_000, 900_000] as const
export const DEFAULT_INACTIVITY_MS = 300_000
export const PIN_MAX_ATTEMPTS = 5
export const PIN_BASE_LOCKOUT_MS = 30_000
export const PIN_MAX_LOCKOUT_MS = 900_000
export const BIOMETRIC_MAX_ATTEMPTS = 3
export const BIOMETRIC_LOCKOUT_MS = 30_000

/**
 * Backoff after a failed PIN: 30s on the 5th failure, doubling, capped at 15 minutes. The caller
 * (the persisted verifier) computes it and hands the deadline to the reducer, so the UI and the
 * secure-store counter can never disagree.
 */
export const pinLockoutMs = (attempts: number): number => {
  const over = Math.max(0, attempts - PIN_MAX_ATTEMPTS)
  return Math.min(PIN_BASE_LOCKOUT_MS * 2 ** over, PIN_MAX_LOCKOUT_MS)
}

export type LockStatus =
  | 'checking'
  | 'unconfigured'
  | 'locked'
  | 'unlocking'
  | 'unlocked'
  | 'locked-out'
  | 'store-error'

export type LockReason = 'launch' | 'inactivity' | 'suspend' | 'background' | 'manual'
export type LockMethod = 'pin' | 'biometric'

export interface LockState {
  status: LockStatus
  reason?: LockReason
  method?: LockMethod
  attempts: number
  lockedUntil: number
  lastActiveAt: number
  message?: string
}

export type LockEvent =
  | { type: 'CONFIG_MISSING'; now: number }
  | { type: 'CONFIG_PRESENT'; now: number }
  | { type: 'CONFIGURE'; now: number }
  | { type: 'ATTEMPT'; method: LockMethod; now: number }
  | { type: 'SUCCESS'; now: number }
  | { type: 'FAILURE'; method: LockMethod; attempts: number; lockedUntil: number; now: number }
  | { type: 'ACTIVITY'; now: number }
  | { type: 'TICK'; now: number; inactivityMs: number }
  | { type: 'SUSPEND'; now: number }
  | { type: 'BACKGROUND'; now: number }
  | { type: 'MANUAL_LOCK'; now: number }
  | { type: 'STORE_ERROR'; now: number; message?: string }
  | { type: 'RETRY_STORE'; now: number }
  | { type: 'RECOVERY_RESTORED'; now: number }

export const initialLockState = (now = 0): LockState => ({
  status: 'checking',
  attempts: 0,
  lockedUntil: 0,
  lastActiveAt: now,
})

const lockedState = (reason: LockReason, now: number, attempts = 0, lockedUntil = 0): LockState => ({
  status: 'locked',
  reason,
  attempts,
  lockedUntil,
  lastActiveAt: now,
})

export const reduceLockState = (state: LockState, event: LockEvent): LockState => {
  switch (event.type) {
    case 'CONFIG_MISSING':
      if (
        state.status !== 'checking' &&
        state.status !== 'store-error' &&
        state.status !== 'locked'
      ) {
        return state
      }
      return { ...lockedState('launch', event.now), status: 'unconfigured' }

    case 'CONFIG_PRESENT':
      if (
        state.status !== 'checking' &&
        state.status !== 'unconfigured' &&
        state.status !== 'store-error'
      ) {
        return state
      }
      return lockedState('launch', event.now)

    case 'CONFIGURE':
      // Setup completed: move to `unlocking` so only the explicit SUCCESS that follows can reveal
      // the dashboard.
      return { ...lockedState('launch', event.now), status: 'unlocking', method: 'pin' }

    case 'ATTEMPT': {
      if (state.status === 'store-error' || state.status === 'unconfigured' || state.status === 'checking') {
        return state
      }
      if (state.status === 'locked-out' && event.now < state.lockedUntil) return state
      return { ...state, status: 'unlocking', method: event.method, reason: state.reason ?? 'launch' }
    }

    case 'SUCCESS':
      if (state.status !== 'unlocking') return state
      return {
        status: 'unlocked',
        method: state.method,
        attempts: 0,
        lockedUntil: 0,
        lastActiveAt: event.now,
      }

    case 'FAILURE': {
      if (state.status === 'store-error') return state
      const lockedOut = event.lockedUntil > event.now
      return {
        ...state,
        status: lockedOut ? 'locked-out' : 'locked',
        method: event.method,
        attempts: event.attempts,
        lockedUntil: event.lockedUntil,
        lastActiveAt: event.now,
      }
    }

    case 'ACTIVITY':
      if (state.status !== 'unlocked') return state
      return { ...state, lastActiveAt: event.now }

    case 'TICK': {
      if (state.status === 'locked-out') {
        return event.now >= state.lockedUntil
          ? { ...lockedState('launch', event.now, state.attempts), lockedUntil: 0 }
          : state
      }
      if (state.status !== 'unlocked') return state
      if (event.now - state.lastActiveAt < event.inactivityMs) return state
      return lockedState('inactivity', event.now)
    }

    case 'SUSPEND':
    case 'BACKGROUND':
    case 'MANUAL_LOCK': {
      if (state.status !== 'unlocked' && state.status !== 'unlocking') return state
      const reason: LockReason =
        event.type === 'SUSPEND' ? 'suspend' : event.type === 'BACKGROUND' ? 'background' : 'manual'
      return lockedState(reason, event.now)
    }

    case 'STORE_ERROR':
      return {
        ...state,
        status: 'store-error',
        message: event.message,
        lockedUntil: 0,
        attempts: 0,
        lastActiveAt: event.now,
      }

    case 'RETRY_STORE':
      if (state.status !== 'store-error') return state
      return lockedState('launch', event.now)

    case 'RECOVERY_RESTORED':
      return { ...lockedState('launch', event.now), status: 'unconfigured' }

    default:
      return state
  }
}

export type LockEffect = 'close-db' | 'reopen-db'

const CLOSED_STATUSES: ReadonlySet<LockStatus> = new Set([
  'locked',
  'unlocking',
  'locked-out',
  'store-error',
])

/**
 * Side effects implied by a transition. The reducer itself performs none, which is what makes
 * `CONFIG_MISSING → unconfigured` provably leave the database open (setup needs it for the
 * recovery file and fresh-install restore).
 */
export const lockEffects = (previous: LockState, next: LockState): LockEffect[] => {
  const effects: LockEffect[] = []
  if (CLOSED_STATUSES.has(next.status) && !CLOSED_STATUSES.has(previous.status)) {
    effects.push('close-db')
  }
  if (next.status === 'unlocked' && previous.status !== 'unlocked') {
    effects.push('reopen-db')
  }
  return effects
}

export const isLockedOut = (state: LockState, now: number): boolean =>
  state.status === 'locked-out' && now < state.lockedUntil

export const retryAfterMs = (state: LockState, now: number): number =>
  Math.max(0, state.lockedUntil - now)
