import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { buildEffectiveRateMap, type FxProviderAttribution, type FxRateSource } from '@domain/fxRates'
import {
  isFxCacheFresh,
  isFxCacheStale,
  nextRefreshAt,
  type FxRateCacheV1,
} from '@domain/fxCache'
import { notifyExchangeRatesChanged } from '@lib/format'
import { readFxAutoEnabled, writeFxAutoEnabled } from '@platform/fx/fxSettings'
import { FX_STORAGE_WIPED_EVENT } from '@platform/fx/fxStorageEvents'
import { createFxRateService, type FxRateService } from '@platform/fx/fxService'
import { createDefaultFxProviders } from '@adapters/fx/createDefaultFxProviders'
import { createLocalStorageFxRateCache } from '@adapters/fx/localStorageFxRateCache'
import { OPEN_ER_API_ATTRIBUTION } from '@adapters/fx/openErApiProvider'
import { UserContext } from './UserContext'

export interface FxRatesStatus {
  online: boolean
  loading: boolean
  error: string | null
  stale: boolean
  source: FxRateSource | null
  providerDate: string | null
  fetchedAt: string | null
  nextRefreshAt: string | null
  usedSources: FxRateSource[]
}

export interface FxRatesContextValue {
  autoEnabled: boolean
  setAutoEnabled: (enabled: boolean) => void
  status: FxRatesStatus
  manualRates: Record<string, number>
  /** The USD-based automatic map actually applied (empty when the toggle is off). */
  automaticUsdRates: Record<string, number>
  mergedRates: Record<string, number>
  cache: FxRateCacheV1 | null
  refresh: (force?: boolean) => Promise<void>
  providerAttributions: Partial<Record<FxRateSource, FxProviderAttribution>>
}

const EMPTY_RATES: Record<string, number> = {}

export const FxRatesContext = createContext<FxRatesContextValue | null>(null)

interface FxRatesProviderProps {
  children: React.ReactNode
  /** Tests set false so existing unit suites never hit the network. */
  autoRefresh?: boolean
  service?: FxRateService
  initialCache?: FxRateCacheV1 | null
  online?: () => boolean
  now?: () => Date
}

const defaultOnline = (): boolean => (typeof navigator === 'undefined' ? true : navigator.onLine)

/**
 * Boots from the device cache synchronously (first paint never waits on the
 * network), then refreshes in the background when automatic rates are enabled,
 * online, and the cache is absent/stale. Merged manual + automatic rates feed
 * the existing preferred-currency aggregation.
 */
const FxRatesProvider: React.FC<FxRatesProviderProps> = ({
  children,
  autoRefresh = true,
  service: injectedService,
  initialCache,
  online: onlineOverride,
  now: nowOverride,
}) => {
  const nowRef = useRef<() => Date>(nowOverride ?? (() => new Date()))
  const onlineRef = useRef<() => boolean>(onlineOverride ?? defaultOnline)

  const cachePort = useMemo(() => createLocalStorageFxRateCache(), [])
  const [cache, setCache] = useState<FxRateCacheV1 | null>(() =>
    initialCache !== undefined ? initialCache : cachePort.read()
  )
  const cacheRef = useRef<FxRateCacheV1 | null>(cache)
  cacheRef.current = cache

  const [autoEnabled, setAutoEnabledState] = useState<boolean>(() => readFxAutoEnabled())
  const autoEnabledRef = useRef(autoEnabled)
  autoEnabledRef.current = autoEnabled

  const [online, setOnline] = useState<boolean>(() => onlineRef.current())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const user = useContext(UserContext)?.user
  const manualRates = user?.exchangeRates ?? EMPTY_RATES
  const userId = user?._id ?? null
  const previousUserIdRef = useRef(userId)

  const resetFromStorage = useCallback(() => {
    const nextCache = cachePort.read()
    const nextAutoEnabled = readFxAutoEnabled()
    cacheRef.current = nextCache
    autoEnabledRef.current = nextAutoEnabled
    setCache(nextCache)
    setAutoEnabledState(nextAutoEnabled)
    setLoading(false)
    setError(null)
  }, [cachePort])

  const providerAttributions = useMemo<Partial<Record<FxRateSource, FxProviderAttribution>>>(
    () => ({ 'open-er-api': OPEN_ER_API_ATTRIBUTION }),
    []
  )

  const service = useMemo<FxRateService>(
    () =>
      injectedService ??
      createFxRateService({
        providers: createDefaultFxProviders(),
        now: () => nowRef.current(),
        online: () => onlineRef.current(),
        cache: cachePort,
      }),
    [injectedService, cachePort]
  )

  const refresh = useCallback(
    async (force = false) => {
      if (!autoEnabledRef.current) return
      setLoading(true)
      setError(null)
      try {
        const result = await service.refresh({
          enabled: autoEnabledRef.current,
          force,
          currentCache: cacheRef.current,
        })

        if (result.error) setError(result.error.message)

        if (result.cache && result.cache !== cacheRef.current) {
          cacheRef.current = result.cache
          setCache(result.cache)
        }
      } catch (refreshError) {
        setError(refreshError instanceof Error ? refreshError.message : 'Failed to refresh rates')
      } finally {
        setLoading(false)
      }
    },
    [service]
  )

  const setAutoEnabled = useCallback(
    (enabled: boolean) => {
      writeFxAutoEnabled(enabled)
      autoEnabledRef.current = enabled
      setAutoEnabledState(enabled)
      if (enabled && onlineRef.current() && !isFxCacheFresh(cacheRef.current, nowRef.current())) {
        void refresh(false)
      }
    },
    [refresh]
  )

  // A different authenticated user (or a sign-out) must not inherit the
  // previous session's in-memory rates/toggle. Storage is the source of truth:
  // the sign-out/data-wipe paths clear it before the next session starts.
  useEffect(() => {
    if (previousUserIdRef.current === userId) return
    previousUserIdRef.current = userId
    resetFromStorage()
  }, [userId, resetFromStorage])

  useEffect(() => {
    window.addEventListener(FX_STORAGE_WIPED_EVENT, resetFromStorage)
    return () => window.removeEventListener(FX_STORAGE_WIPED_EVENT, resetFromStorage)
  }, [resetFromStorage])

  useEffect(() => {
    const update = (): void => setOnline(onlineRef.current())
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])

  useEffect(() => {
    if (!autoRefresh) return

    let timer: ReturnType<typeof setTimeout> | null = null

    if (autoEnabled && online) {
      if (!isFxCacheFresh(cacheRef.current, nowRef.current())) {
        void refresh(false)
      }

      const next = nextRefreshAt(cacheRef.current)
      if (next) {
        const delay = Math.max(0, Date.parse(next) - nowRef.current().getTime())
        timer = setTimeout(() => void refresh(false), delay)
      }
    }

    return () => {
      if (timer) clearTimeout(timer)
    }
  }, [autoRefresh, autoEnabled, online, refresh, cache?.fetchedAt])

  const automaticUsdRates = useMemo<Record<string, number>>(
    () => (autoEnabled ? (cache?.rates ?? EMPTY_RATES) : EMPTY_RATES),
    [autoEnabled, cache]
  )

  const mergedRates = useMemo(
    () => buildEffectiveRateMap(manualRates, automaticUsdRates),
    [manualRates, automaticUsdRates]
  )

  // Publish one `_prefs` invalidation after the merged map actually changes
  // (manual overrides, a cache refresh, the automatic toggle, or a storage
  // reset). Running it in an effect guarantees children have already re-rendered
  // with the new map, so their local-query fetchers refetch the new rates rather
  // than racing the provider's state update. The provider never subscribes to
  // `_prefs`, so this cannot create a refresh loop.
  const previousMergedRatesRef = useRef(mergedRates)
  useEffect(() => {
    if (previousMergedRatesRef.current === mergedRates) return
    previousMergedRatesRef.current = mergedRates
    notifyExchangeRatesChanged()
  }, [mergedRates])

  const status = useMemo<FxRatesStatus>(
    () => ({
      online,
      loading,
      error,
      stale: isFxCacheStale(cache, nowRef.current()),
      source: cache?.source ?? null,
      providerDate: cache?.providerDate ?? null,
      fetchedAt: cache?.fetchedAt ?? null,
      nextRefreshAt: nextRefreshAt(cache),
      usedSources: cache?.usedSources ?? (cache ? [cache.source] : []),
    }),
    [online, loading, error, cache]
  )

  const value = useMemo<FxRatesContextValue>(
    () => ({
      autoEnabled,
      setAutoEnabled,
      status,
      manualRates,
      automaticUsdRates,
      mergedRates,
      cache,
      refresh,
      providerAttributions,
    }),
    [autoEnabled, setAutoEnabled, status, manualRates, automaticUsdRates, mergedRates, cache, refresh, providerAttributions]
  )

  return <FxRatesContext.Provider value={value}>{children}</FxRatesContext.Provider>
}

export default FxRatesProvider
