import { beforeEach, describe, expect, it } from 'vitest'
import {
    clearFxCache,
    FX_CACHE_KEY,
    readFxCache,
    writeFxCache,
} from '@adapters/fx/localStorageFxRateCache'
import {
    isFxCacheFresh,
    isFxCacheStale,
    type FxRateCacheV1,
} from '@domain/fxCache'

const validCache = (): FxRateCacheV1 => ({
    version: 1,
    base: 'USD',
    rates: { USD: 1, CAD: 1.36 },
    providerDate: '2026-12-04',
    fetchedAt: '2026-12-04T12:00:00.000Z',
    source: 'frankfurter',
    usedSources: ['frankfurter'],
})

describe('platform/fx/fxCache', () => {
    beforeEach(() => {
        localStorage.clear()
    })

    it('round-trips a versioned envelope and rejects invalid versions or rates', () => {
        const cache = validCache()
        expect(writeFxCache(cache)).toBe(true)
        expect(readFxCache()).toEqual(cache)

        const versionTwo = { ...validCache(), version: 2 }
        localStorage.setItem(FX_CACHE_KEY, JSON.stringify(versionTwo))
        expect(readFxCache()).toBeNull()

        const zeroRate = { ...validCache(), rates: { USD: 1, CAD: 0 } }
        localStorage.setItem(FX_CACHE_KEY, JSON.stringify(zeroRate))
        expect(readFxCache()).toBeNull()

        localStorage.setItem(FX_CACHE_KEY, '{not-json')
        expect(readFxCache()).toBeNull()

        clearFxCache()
        expect(readFxCache()).toBeNull()
    })

    it('classifies freshness at the 12-hour and 7-day boundaries', () => {
        const now = Date.parse('2026-12-04T12:00:00.000Z')
        const hours = 60 * 60 * 1000
        const days = 24 * hours

        const fresh = { ...validCache(), fetchedAt: new Date(now - (12 * hours - 60_000)).toISOString() }
        expect(isFxCacheFresh(fresh, now)).toBe(true)

        const due = { ...validCache(), fetchedAt: new Date(now - 12 * hours).toISOString() }
        expect(isFxCacheFresh(due, now)).toBe(false)

        const stale = { ...validCache(), fetchedAt: new Date(now - 7 * days).toISOString() }
        expect(isFxCacheStale(stale, now)).toBe(true)

        const notStale = { ...validCache(), fetchedAt: new Date(now - (7 * days - hours)).toISOString() }
        expect(isFxCacheStale(notStale, now)).toBe(false)
    })
})
