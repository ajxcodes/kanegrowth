import { describe, expect, it } from 'vitest'
import {
  DEFAULT_INACTIVITY_MS,
  PIN_MAX_LOCKOUT_MS,
  initialLockState,
  lockEffects,
  pinLockoutMs,
  reduceLockState,
  type LockState,
} from '../lockStateMachine'

const unlocked = (now = 0): LockState => ({
  status: 'unlocked',
  attempts: 0,
  lockedUntil: 0,
  lastActiveAt: now,
})

const locked = (now = 0): LockState => ({
  status: 'locked',
  reason: 'launch',
  attempts: 0,
  lockedUntil: 0,
  lastActiveAt: now,
})

describe('lockStateMachine', () => {
  it('an unconfigured store routes to setup without closing the database', () => {
    const checking = initialLockState(10)
    const next = reduceLockState(checking, { type: 'CONFIG_MISSING', now: 10 })

    expect(next.status).toBe('unconfigured')
    expect(lockEffects(checking, next)).not.toContain('close-db')
  })

  it('locks after the configured inactivity and resets on activity', () => {
    let state = unlocked(0)
    state = reduceLockState(state, { type: 'TICK', now: DEFAULT_INACTIVITY_MS - 1, inactivityMs: DEFAULT_INACTIVITY_MS })
    expect(state.status).toBe('unlocked')

    state = reduceLockState(state, {
      type: 'TICK',
      now: state.lastActiveAt + DEFAULT_INACTIVITY_MS,
      inactivityMs: DEFAULT_INACTIVITY_MS,
    })
    expect(state.status).toBe('locked')

    state = reduceLockState(unlocked(0), { type: 'ACTIVITY', now: 200_000 })
    state = reduceLockState(state, { type: 'TICK', now: 200_000 + DEFAULT_INACTIVITY_MS - 1, inactivityMs: DEFAULT_INACTIVITY_MS })
    expect(state.status).toBe('unlocked')
  })

  it('never reaches unlocked without a successful attempt', () => {
    expect(reduceLockState(locked(0), { type: 'ACTIVITY', now: 1 })).toMatchObject({ status: 'locked' })

    const attempted = reduceLockState(locked(0), { type: 'ATTEMPT', method: 'pin', now: 1 })
    expect(attempted.status).toBe('unlocking')
    expect(reduceLockState(attempted, { type: 'SUCCESS', now: 2 })).toMatchObject({ status: 'unlocked' })
  })

  it('backs off after repeated PIN failures and caps the lockout', () => {
    const now = 1_000
    let state = locked(0)
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      state = reduceLockState(state, { type: 'ATTEMPT', method: 'pin', now })
      state = reduceLockState(state, {
        type: 'FAILURE',
        method: 'pin',
        attempts: attempt,
        lockedUntil: attempt >= 5 ? now + pinLockoutMs(attempt) : 0,
        now,
      })
    }

    expect(state.status).toBe('locked-out')
    expect(state.lockedUntil).toBe(now + 30_000)

    const capped = reduceLockState(state, {
      type: 'FAILURE',
      method: 'pin',
      attempts: 12,
      lockedUntil: now + pinLockoutMs(12),
      now,
    })
    expect(capped.lockedUntil).toBe(now + PIN_MAX_LOCKOUT_MS)
  })

  it('locks immediately on suspend and on mobile background', () => {
    expect(reduceLockState(unlocked(), { type: 'SUSPEND', now: 1 })).toMatchObject({
      status: 'locked',
      reason: 'suspend',
    })
    expect(reduceLockState(unlocked(), { type: 'BACKGROUND', now: 1 })).toMatchObject({
      status: 'locked',
      reason: 'background',
    })
  })

  it('a secure-store error is terminal until an explicit retry', () => {
    const errored = reduceLockState(unlocked(), { type: 'STORE_ERROR', now: 1, message: 'keyring locked' })
    expect(errored.status).toBe('store-error')

    expect(reduceLockState(errored, { type: 'ATTEMPT', method: 'pin', now: 2 }).status).toBe('store-error')
    expect(reduceLockState(errored, { type: 'SUCCESS', now: 2 }).status).toBe('store-error')

    expect(reduceLockState(errored, { type: 'RETRY_STORE', now: 3 }).status).toBe('locked')
  })

  it('ignores stale success after background during biometric unlock', () => {
    const unlocking = reduceLockState(locked(0), { type: 'ATTEMPT', method: 'biometric', now: 1 })
    expect(unlocking.status).toBe('unlocking')

    const relocked = reduceLockState(unlocking, { type: 'BACKGROUND', now: 2 })
    expect(relocked).toMatchObject({ status: 'locked', reason: 'background' })

    const afterSuccess = reduceLockState(relocked, { type: 'SUCCESS', now: 3 })
    expect(afterSuccess.status).toBe('locked')
  })
})
