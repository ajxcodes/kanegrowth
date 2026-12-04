import { isSupportedCurrency } from '@lib/currencies'
import type { FxRateSource } from '@domain/fxRates'

/**
 * Versioned, device-local cache of public FX rates (issue #60).
 *
 * This is deliberately NOT SQLCipher, NOT synced, and NOT included in backups:
 * it is public data with no PII, so it lives in `localStorage` and is cleared on
 * sign-out/data wipe. Manual overrides stay in the synced profile.
 */
export const FX_CACHE_KEY = 'kanegrowth_fx_cache_v1'
export const FX_REFRESH_TTL_MS = 12 * 60 * 60 * 1000
export const FX_STALE_MS = 7 * 24 * 60 * 60 * 1000

export const FX_RATE_SOURCES: readonly FxRateSource[] = ['frankfurter', 'open-er-api', 'fawazahmed0']

export interface FxRateCacheV1 {
  version: 1
  base: 'USD'
  /** 1 USD = rates[X]. Always includes `USD: 1`. */
  rates: Record<string, number>
  /** Provider date, YYYY-MM-DD. */
  providerDate: string
  /** ISO timestamp of the local fetch. */
  fetchedAt: string
  source: FxRateSource
  nextUpdateAt?: string
  /** Every provider that contributed at least one rate, for attribution. */
  usedSources?: FxRateSource[]
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

const isDateOnly = (value: unknown): value is string => {
  if (typeof value !== 'string' || !DATE_ONLY.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

const isIsoTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value))

const isUsableRate = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

const isFxRateSource = (value: unknown): value is FxRateSource =>
  typeof value === 'string' && (FX_RATE_SOURCES as readonly string[]).includes(value)

const validateCache = (value: unknown): FxRateCacheV1 | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const candidate = value as Partial<FxRateCacheV1>

  if (candidate.version !== 1) return null
  if (candidate.base !== 'USD') return null
  if (!isDateOnly(candidate.providerDate)) return null
  if (!isIsoTimestamp(candidate.fetchedAt)) return null
  if (!isFxRateSource(candidate.source)) return null
  if (candidate.nextUpdateAt !== undefined && !isIsoTimestamp(candidate.nextUpdateAt)) return null
  if (!candidate.rates || typeof candidate.rates !== 'object' || Array.isArray(candidate.rates)) return null

  const rates: Record<string, number> = {}
  for (const [rawCode, rate] of Object.entries(candidate.rates)) {
    const code = rawCode.trim().toUpperCase()
    if (!isSupportedCurrency(code)) return null
    if (!isUsableRate(rate)) return null
    rates[code] = rate
  }
  if (!isUsableRate(rates.USD) || rates.USD !== 1) return null

  let usedSources: FxRateSource[] | undefined
  if (candidate.usedSources !== undefined) {
    if (!Array.isArray(candidate.usedSources)) return null
    if (!candidate.usedSources.every(isFxRateSource)) return null
    usedSources = candidate.usedSources
  }

  return {
    version: 1,
    base: 'USD',
    rates,
    providerDate: candidate.providerDate,
    fetchedAt: candidate.fetchedAt,
    source: candidate.source,
    ...(candidate.nextUpdateAt ? { nextUpdateAt: candidate.nextUpdateAt } : {}),
    ...(usedSources ? { usedSources } : {}),
  }
}

const safeStorage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** Synchronous, guarded read. Malformed/unknown/partial envelopes are removed and return `null`. */
export const readFxCache = (storage: Storage | null = safeStorage()): FxRateCacheV1 | null => {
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
    const validated = validateCache(parsed)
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
  cache: FxRateCacheV1,
  storage: Storage | null = safeStorage()
): boolean => {
  if (!storage) return false
  const validated = validateCache(cache)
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

const toTime = (value: Date | number): number => (value instanceof Date ? value.getTime() : value)

/** Fresh means "younger than the 12h refresh TTL" (exactly 12h is due). */
export const isFxCacheFresh = (cache: FxRateCacheV1 | null, now: Date | number = Date.now()): boolean => {
  if (!cache) return false
  const fetchedMs = Date.parse(cache.fetchedAt)
  if (Number.isNaN(fetchedMs)) return false
  return toTime(now) - fetchedMs < FX_REFRESH_TTL_MS
}

/** Stale means "7 days old or older" - still usable, but visibly marked. */
export const isFxCacheStale = (cache: FxRateCacheV1 | null, now: Date | number = Date.now()): boolean => {
  if (!cache) return false
  const fetchedMs = Date.parse(cache.fetchedAt)
  if (Number.isNaN(fetchedMs)) return false
  return toTime(now) - fetchedMs >= FX_STALE_MS
}

export const nextRefreshAt = (cache: FxRateCacheV1 | null): string | null => {
  if (!cache) return null
  const fetchedMs = Date.parse(cache.fetchedAt)
  if (Number.isNaN(fetchedMs)) return null
  return new Date(fetchedMs + FX_REFRESH_TTL_MS).toISOString()
}
