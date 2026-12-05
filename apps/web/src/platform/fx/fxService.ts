import { SUPPORTED_CURRENCIES, type SupportedCurrency } from '@lib/currencies'
import { isFxCacheFresh, FX_REFRESH_TTL_MS, type FxRateCacheV1 } from '@domain/fxCache'
import type { FxRateProvider } from '@ports/fx/FxRateProvider'
import type { FxRateCachePort } from '@ports/fx/FxRateCachePort'
import type { FxRateSource } from '@domain/fxRates'

export interface FxRefreshError {
  message: string
  source?: FxRateSource
}

export interface FxRefreshOptions {
  quotes?: readonly SupportedCurrency[]
  enabled: boolean
  force?: boolean
  currentCache?: FxRateCacheV1 | null
}

export interface FxRefreshResult {
  cache: FxRateCacheV1 | null
  refreshed: boolean
  error?: FxRefreshError
}

export interface FxRateServiceOptions {
  providers: FxRateProvider[]
  now?: () => Date
  online?: () => boolean
  cache?: FxRateCachePort
  /** @deprecated prefer `cache` */
  readCache?: () => FxRateCacheV1 | null
  /** @deprecated prefer `cache` */
  writeCache?: (cache: FxRateCacheV1) => boolean | void
}

export interface FxRateService {
  refresh(options: FxRefreshOptions): Promise<FxRefreshResult>
}

const BACKOFF_BASE_MS = 5 * 60 * 1000
const BACKOFF_MAX_MS = 60 * 60 * 1000

const isUsableRate = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

/**
 * Provider-chain service: one request per provider per refresh, per-code merge,
 * 12h TTL with a forced-refresh escape hatch, in-memory exponential backoff on
 * repeated failures, and last-known-good retention.
 *
 * No timers here - the React context owns the single refresh re-arm.
 */
export const createFxRateService = (options: FxRateServiceOptions): FxRateService => {
  const providers = options.providers
  const now = options.now ?? (() => new Date())
  const online = options.online ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine))
  const readCache =
    options.cache?.read ??
    options.readCache ??
    (() => null)
  const writeCache =
    options.cache?.write ??
    options.writeCache ??
    (() => false)

  let inFlight: Promise<FxRefreshResult> | null = null
  let failureCount = 0
  let backoffUntil = 0

  const performRefresh = async (refreshOptions: FxRefreshOptions): Promise<FxRefreshResult> => {
    const previous = refreshOptions.currentCache ?? readCache()

    if (!refreshOptions.enabled || !online()) {
      return { cache: previous, refreshed: false }
    }

    if (!refreshOptions.force && isFxCacheFresh(previous, now())) {
      return { cache: previous, refreshed: false }
    }

    if (!refreshOptions.force && now().getTime() < backoffUntil) {
      return { cache: previous, refreshed: false }
    }

    const quotes = refreshOptions.quotes ?? SUPPORTED_CURRENCIES
    const missing = new Set<string>(quotes.filter((code) => code !== 'USD'))
    const rates: Record<string, number> = { USD: 1 }
    const usedSources: FxRateSource[] = []
    let providerDate: string | null = null
    let dateCaptured = false
    let lastError: FxRefreshError | undefined

    for (const provider of providers) {
      if (missing.size === 0) break
      try {
        const result = await provider.fetchRates(
          Array.from(missing) as SupportedCurrency[],
          new AbortController().signal
        )

        let contributed = 0
        for (const code of Array.from(missing)) {
          const rate = result.rates[code]
          if (!isUsableRate(rate)) continue
          rates[code] = rate
          missing.delete(code)
          contributed += 1
        }

        if (contributed > 0) {
          if (!usedSources.includes(result.source)) usedSources.push(result.source)
          if (!dateCaptured) {
            providerDate = result.providerDate
            dateCaptured = true
          }
        }
      } catch (error) {
        lastError = {
          message: error instanceof Error ? error.message : 'FX provider request failed',
          source: provider.id,
        }
      }
    }

    const nonUsdCount = Object.keys(rates).filter((code) => code !== 'USD').length
    if (nonUsdCount === 0 || usedSources.length === 0) {
      failureCount += 1
      const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (failureCount - 1))
      backoffUntil = now().getTime() + delay
      return {
        cache: previous,
        refreshed: false,
        error: lastError ?? { message: 'No FX provider returned a usable rate' },
      }
    }

    failureCount = 0
    backoffUntil = 0

    const nowDate = now()
    const cache: FxRateCacheV1 = {
      version: 1,
      base: 'USD',
      rates,
      providerDate: providerDate ?? nowDate.toISOString().slice(0, 10),
      fetchedAt: nowDate.toISOString(),
      source: usedSources[0],
      nextUpdateAt: new Date(nowDate.getTime() + FX_REFRESH_TTL_MS).toISOString(),
      usedSources,
    }

    writeCache(cache)
    return { cache, refreshed: true }
  }

  return {
    refresh(refreshOptions: FxRefreshOptions): Promise<FxRefreshResult> {
      if (inFlight) return inFlight
      const run = performRefresh(refreshOptions).finally(() => {
        inFlight = null
      })
      inFlight = run
      return run
    },
  }
}
