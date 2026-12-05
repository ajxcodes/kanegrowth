import { isSupportedCurrency } from '@lib/currencies'
import {
  validateFxCacheEnvelope,
  type FxRateCacheEnvelope,
} from '@domain/fxCache'
import type { FxRateCachePort } from '@ports/fx/FxRateCachePort'

/**
 * localStorage-backed FX cache adapter (driven). Public data only — never synced
 * or included in backups. Cleared on sign-out/data wipe.
 */
export const FX_CACHE_KEY = 'kanegrowth_fx_cache_v1'

const safeStorage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

const isAllowedCurrencyCode = (code: string): boolean => isSupportedCurrency(code)

/** Synchronous, guarded read. Malformed/unknown/partial envelopes are removed and return `null`. */
export const readFxCache = (storage: Storage | null = safeStorage()): FxRateCacheEnvelope | null => {
  if (!storage) return null
  let raw: string | null = null
  try {
    raw = storage.getItem(FX_CACHE_KEY)
  } catch {
    return null
  }
  if (!raw) return null

  try {
    const parsed = JSON.parse(raw) as unknown
    const validated = validateFxCacheEnvelope(parsed, isAllowedCurrencyCode)
    if (!validated) {
      try {
        storage.removeItem(FX_CACHE_KEY)
      } catch {
        // Storage unavailable - the caller still gets a null cache.
      }
      return null
    }
    return validated
  } catch {
    try {
      storage.removeItem(FX_CACHE_KEY)
    } catch {
      // Storage unavailable - the caller still gets a null cache.
    }
    return null
  }
}

/** Writes only a complete, validated envelope. Returns false when the caller's data is invalid. */
export const writeFxCache = (
  cache: FxRateCacheEnvelope,
  storage: Storage | null = safeStorage()
): boolean => {
  if (!storage) return false
  const validated = validateFxCacheEnvelope(cache, isAllowedCurrencyCode)
  if (!validated) return false
  try {
    storage.setItem(FX_CACHE_KEY, JSON.stringify(validated))
    return true
  } catch {
    return false
  }
}

export const clearFxCache = (storage: Storage | null = safeStorage()): void => {
  try {
    storage?.removeItem(FX_CACHE_KEY)
  } catch {
    // Nothing persisted / storage unavailable.
  }
}

export const createLocalStorageFxRateCache = (
  storage: Storage | null = safeStorage()
): FxRateCachePort => ({
  read: () => readFxCache(storage),
  write: (cache) => writeFxCache(cache, storage),
  clear: () => clearFxCache(storage),
})
