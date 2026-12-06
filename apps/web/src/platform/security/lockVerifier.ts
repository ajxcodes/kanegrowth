import { deriveKey } from '@platform/db/encryption/deriveKey'
import type { SecureStore } from '@ports/security/SecureStore'
import { SecureStoreError } from '@ports/security/SecureStore'
import { getSecureStore } from '@lib/secureStore'
import { PIN_MAX_ATTEMPTS, pinLockoutMs } from './lockStateMachine'

/**
 * Issue #43: the optional app PIN is a *UI gate only*. Its verifier lives in the OS secure store
 * under the fixed `lock-verifier` kind; the PIN never derives or replaces the SQLCipher key and
 * this module never calls `setEncryptionKey` / `db_set_key` (BUG-31).
 *
 * Verifier construction reuses the existing expensive PBKDF2 primitive (`deriveKey`, 210k
 * iterations) with a domain-separated salt, then AES-GCM-encrypts a fixed plaintext under a fixed
 * IV. That makes verification deterministic for a PIN + salt while costing the same as deriving
 * the real key would, so guessing the PIN is as expensive as brute-forcing the verifier.
 *
 * Fail closed everywhere: a missing/malformed verifier or a failing secure-store write throws
 * `SecureStoreError` rather than allowing an unlimited number of guesses.
 */

export const LOCK_VERIFIER_VERSION = 1 as const
export const LOCK_PIN_MIN_LENGTH = 6

const LOCK_VERIFIER_SALT_CONTEXT = new TextEncoder().encode('kanegrowth-lock-verifier-salt-v1')
const LOCK_VERIFIER_PLAINTEXT = new TextEncoder().encode('kanegrowth-lock-verifier-v1')
const LOCK_VERIFIER_IV = new Uint8Array(12)

interface VerifierRecord {
  version: typeof LOCK_VERIFIER_VERSION
  salt: string
  verifier: string
  attempts: number
  lockedUntil: number
}

export type PinVerification =
  | { ok: true }
  | {
      ok: false
      attempts: number
      lockedUntil: number
      lockedOut: boolean
      retryAfterMs: number
    }

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes))
const fromBase64 = (value: string): Uint8Array =>
  Uint8Array.from(atob(value), (char) => char.charCodeAt(0))

const constantTimeEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

const deriveVerifierSalt = async (salt: Uint8Array): Promise<Uint8Array> => {
  const combined = new Uint8Array(salt.length + LOCK_VERIFIER_SALT_CONTEXT.length)
  combined.set(salt, 0)
  combined.set(LOCK_VERIFIER_SALT_CONTEXT, salt.length)
  return new Uint8Array(await crypto.subtle.digest('SHA-256', combined))
}

const computeVerifier = async (pin: string, salt: Uint8Array): Promise<string> => {
  const verifierKey = await deriveKey(pin, await deriveVerifierSalt(salt))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: LOCK_VERIFIER_IV as BufferSource },
    verifierKey,
    LOCK_VERIFIER_PLAINTEXT
  )
  return toBase64(new Uint8Array(ciphertext))
}

const parseRecord = (raw: string | null): VerifierRecord => {
  if (!raw) {
    throw new SecureStoreError('unavailable', 'The app lock verifier is missing from secure storage')
  }
  try {
    const parsed = JSON.parse(raw) as Partial<VerifierRecord> | null
    if (
      !parsed ||
      parsed.version !== LOCK_VERIFIER_VERSION ||
      typeof parsed.salt !== 'string' ||
      typeof parsed.verifier !== 'string'
    ) {
      throw new Error('malformed')
    }
    return {
      version: LOCK_VERIFIER_VERSION,
      salt: parsed.salt,
      verifier: parsed.verifier,
      attempts: typeof parsed.attempts === 'number' && parsed.attempts > 0 ? parsed.attempts : 0,
      lockedUntil: typeof parsed.lockedUntil === 'number' && parsed.lockedUntil > 0 ? parsed.lockedUntil : 0,
    }
  } catch {
    throw new SecureStoreError(
      'unavailable',
      'The app lock verifier in secure storage is malformed; refusing to guess'
    )
  }
}

const writeRecord = async (store: SecureStore, record: VerifierRecord): Promise<void> => {
  try {
    await store.set('lock-verifier', JSON.stringify(record))
  } catch (error) {
    throw error instanceof SecureStoreError
      ? error
      : new SecureStoreError('unavailable', 'Could not persist the app lock attempt counter')
  }
}

const lockoutForAttempt = (attempts: number): number => pinLockoutMs(attempts)

export interface LockVerifier {
  setup(pin: string): Promise<void>
  verify(pin: string, now: number): Promise<PinVerification>
  clear(): Promise<void>
}

export const createLockVerifier = (store: SecureStore = getSecureStore()): LockVerifier => ({
  async setup(pin: string): Promise<void> {
    if (!/^\d+$/.test(pin) || pin.length < LOCK_PIN_MIN_LENGTH) {
      throw new Error(`PIN must be at least ${LOCK_PIN_MIN_LENGTH} digits`)
    }
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const verifier = await computeVerifier(pin, salt)
    await writeRecord(store, {
      version: LOCK_VERIFIER_VERSION,
      salt: toBase64(salt),
      verifier,
      attempts: 0,
      lockedUntil: 0,
    })
  },

  async verify(pin: string, now: number): Promise<PinVerification> {
    // A read failure (missing entry, malformed JSON, unavailable store) throws SecureStoreError and
    // never falls through to "let them in".
    const record = parseRecord(await store.get('lock-verifier'))

    if (record.lockedUntil > now) {
      return {
        ok: false,
        attempts: record.attempts,
        lockedUntil: record.lockedUntil,
        lockedOut: true,
        retryAfterMs: record.lockedUntil - now,
      }
    }

    const candidate = await computeVerifier(pin, fromBase64(record.salt))
    if (constantTimeEqual(candidate, record.verifier)) {
      await writeRecord(store, { ...record, attempts: 0, lockedUntil: 0 })
      return { ok: true }
    }

    const attempts = record.attempts + 1
    const lockedUntil =
      attempts >= PIN_MAX_ATTEMPTS ? now + lockoutForAttempt(attempts) : 0
    await writeRecord(store, { ...record, attempts, lockedUntil })
    return {
      ok: false,
      attempts,
      lockedUntil,
      lockedOut: lockedUntil > now,
      retryAfterMs: Math.max(0, lockedUntil - now),
    }
  },

  async clear(): Promise<void> {
    try {
      await store.delete('lock-verifier')
    } catch (error) {
      throw error instanceof SecureStoreError
        ? error
        : new SecureStoreError('unavailable', 'Could not clear the app lock verifier')
    }
  },
})
