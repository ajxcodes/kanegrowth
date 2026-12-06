import { getSecureStore } from '@lib/secureStore'
import type { SecureStore } from '@ports/security/SecureStore'
import { DEFAULT_INACTIVITY_MS, INACTIVITY_OPTIONS_MS } from './lockStateMachine'

/**
 * Issue #43: app-lock configuration, stored in the OS secure store under the fixed `lock-config`
 * kind. A missing or malformed value is "not configured" → the setup screen, never the dashboard.
 * `localStorage` is never used, so a user cannot switch the lock off by editing storage.
 */

export const LOCK_CONFIG_CHANGED_EVENT = 'kanegrowth:lock-config-changed'
export const LOCK_CONFIG_VERSION = 1 as const

export interface LockConfig {
  version: typeof LOCK_CONFIG_VERSION
  configured: boolean
  inactivityMs: number
  pinConfigured: boolean
}

export const DEFAULT_LOCK_CONFIG: LockConfig = {
  version: LOCK_CONFIG_VERSION,
  configured: false,
  inactivityMs: DEFAULT_INACTIVITY_MS,
  pinConfigured: false,
}

const allowedInactivity = (value: unknown): value is number =>
  typeof value === 'number' && (INACTIVITY_OPTIONS_MS as readonly number[]).includes(value)

/** Parses a raw secure-store value defensively. Anything unrecognised is "not configured". */
export const parseLockConfig = (raw: string | null): LockConfig => {
  if (!raw) return { ...DEFAULT_LOCK_CONFIG }
  try {
    const parsed = JSON.parse(raw) as Partial<LockConfig> | null
    if (!parsed || typeof parsed !== 'object' || parsed.version !== LOCK_CONFIG_VERSION) {
      return { ...DEFAULT_LOCK_CONFIG }
    }
    if (typeof parsed.configured !== 'boolean' || !allowedInactivity(parsed.inactivityMs)) {
      return { ...DEFAULT_LOCK_CONFIG }
    }
    return {
      version: LOCK_CONFIG_VERSION,
      configured: parsed.configured,
      inactivityMs: parsed.inactivityMs,
      pinConfigured: parsed.pinConfigured === true,
    }
  } catch {
    return { ...DEFAULT_LOCK_CONFIG }
  }
}

export const readLockConfig = async (store: SecureStore = getSecureStore()): Promise<LockConfig> =>
  parseLockConfig(await store.get('lock-config'))

export const writeLockConfig = async (
  config: Omit<LockConfig, 'version'>,
  store: SecureStore = getSecureStore()
): Promise<void> => {
  await store.set(
    'lock-config',
    JSON.stringify({ version: LOCK_CONFIG_VERSION, ...config })
  )
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(LOCK_CONFIG_CHANGED_EVENT))
  }
}
