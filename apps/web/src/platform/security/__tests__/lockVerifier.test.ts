import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SecureStore, SecureStoreKind } from '@ports/security/SecureStore'

const { deriveKeySpy } = vi.hoisted(() => ({ deriveKeySpy: vi.fn() }))

vi.mock('@platform/db/encryption/deriveKey', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@platform/db/encryption/deriveKey')>()
  deriveKeySpy.mockImplementation(actual.deriveKey)
  return { ...actual, deriveKey: deriveKeySpy }
})

const { SecureStoreError } = await import('@ports/security/SecureStore')
const { createLockVerifier } = await import('../lockVerifier')

class MemoryStore implements SecureStore {
  readonly values = new Map<SecureStoreKind, string>()

  async get(kind: SecureStoreKind): Promise<string | null> {
    return this.values.get(kind) ?? null
  }

  async set(kind: SecureStoreKind, value: string): Promise<void> {
    this.values.set(kind, value)
  }

  async delete(kind: SecureStoreKind): Promise<void> {
    this.values.delete(kind)
  }
}

class FailingStore implements SecureStore {
  async get(): Promise<string | null> {
    throw new SecureStoreError('unavailable', 'the login keyring is locked')
  }

  async set(): Promise<void> {
    throw new SecureStoreError('unavailable', 'the login keyring is locked')
  }

  async delete(): Promise<void> {
    throw new SecureStoreError('unavailable', 'the login keyring is locked')
  }
}

const CORRECT_PIN = '284915'

describe('lockVerifier', () => {
  beforeEach(() => {
    deriveKeySpy.mockClear()
    localStorage.clear()
  })

  it('stores only a salt and verifier in the secure store, never in localStorage', async () => {
    const store = new MemoryStore()
    const verifier = createLockVerifier(store)

    await verifier.setup(CORRECT_PIN)

    await expect(store.get('lock-verifier')).resolves.toContain('"verifier"')
    await expect(store.get('lock-verifier')).resolves.toContain('"salt"')
    expect(localStorage.getItem('kanegrowth_lock_verifier')).toBeNull()
    expect(localStorage.length).toBe(0)
  })

  it('derives the verifier through the expensive KDF primitive', async () => {
    const store = new MemoryStore()
    const verifier = createLockVerifier(store)

    await verifier.setup(CORRECT_PIN)

    expect(deriveKeySpy).toHaveBeenCalled()
    const stored = await store.get('lock-verifier')
    expect(stored).not.toBeNull()
    expect(stored).not.toContain(CORRECT_PIN)
  })

  it('locks out after five wrong PINs and reports the remaining time', async () => {
    const store = new MemoryStore()
    const verifier = createLockVerifier(store)
    await verifier.setup(CORRECT_PIN)

    const now = 1_000
    let last
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      last = await verifier.verify('000000', now)
    }

    expect(last).toMatchObject({ ok: false, lockedOut: true })
    if (last && !last.ok) {
      expect(last.retryAfterMs).toBeGreaterThan(0)
      expect(last.retryAfterMs).toBeLessThanOrEqual(30_000)
    }

    const correctWhileLockedOut = await verifier.verify(CORRECT_PIN, now)
    expect(correctWhileLockedOut).toMatchObject({ ok: false, lockedOut: true })
  })

  it('accepts the correct PIN and resets the attempt counter', async () => {
    const store = new MemoryStore()
    const verifier = createLockVerifier(store)
    await verifier.setup(CORRECT_PIN)

    await verifier.verify('000000', 1_000)
    await expect(verifier.verify(CORRECT_PIN, 1_000)).resolves.toEqual({ ok: true })
    const record = JSON.parse((await store.get('lock-verifier')) ?? '{}') as { attempts: number }
    expect(record.attempts).toBe(0)
  })

  it('rejects a PIN shorter than six digits before writing anything', async () => {
    const store = new MemoryStore()
    const verifier = createLockVerifier(store)

    await expect(verifier.setup('12345')).rejects.toThrow(/at least 6/i)
    await expect(store.get('lock-verifier')).resolves.toBeNull()
  })

  it('a failing secure store fails closed instead of accepting the PIN', async () => {
    const verifier = createLockVerifier(new FailingStore())

    await expect(verifier.verify(CORRECT_PIN, 0)).rejects.toBeInstanceOf(SecureStoreError)
  })
})
