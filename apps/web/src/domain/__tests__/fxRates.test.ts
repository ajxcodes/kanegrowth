import { describe, expect, it } from 'vitest'
import {
    buildEffectiveRateMap,
    deriveUsdCrossRates,
    resolveConversion,
} from '../fxRates'
import { isFxCacheFresh, isFxCacheStale, nextRefreshAt } from '../fxCache'
import { computeAccountTotalsPure } from '@shared/balances'

describe('domain/fxRates', () => {
    it('derives USD cross rates including when the base code is absent', () => {
        const rates = deriveUsdCrossRates({ CAD: 1.25, EUR: 0.8 })

        expect(rates.USD_EUR).toBe(0.8)
        expect(rates.CAD_EUR).toBe(0.64)
        expect(rates.CAD_USD).toBe(0.8)
    })

    it('prefers a manual direct or inverse pair over the automatic cross-rate', () => {
        const automatic = { GBP: 0.8 }

        const direct = resolveConversion(100, 'USD', 'GBP', {
            manualRates: { USD_GBP: 0.5 },
            autoUsdRates: automatic,
        })
        expect(direct.rateApplied).toBe(0.5)
        expect(direct.convertedAmount).toBe(50)
        expect(direct.source).toBe('manual')

        const inverse = resolveConversion(100, 'USD', 'GBP', {
            manualRates: { GBP_USD: 2 },
            autoUsdRates: automatic,
        })
        expect(inverse.rateApplied).toBe(0.5)
        expect(inverse.convertedAmount).toBe(50)
        expect(inverse.source).toBe('manual')

        // A manual inverse pair must also beat an automatic *direct* pair in the
        // legacy FROM_TO map consumed by aggregation.
        const effective = buildEffectiveRateMap({ GBP_USD: 2 }, automatic)
        expect(effective.USD_GBP).toBeUndefined()
        expect(effective.GBP_USD).toBe(2)
    })

    it('reports manual, auto and fallback sources with an as-of date', () => {
        const auto = resolveConversion(100, 'USD', 'EUR', {
            manualRates: {},
            autoUsdRates: { EUR: 0.9 },
            autoAsOf: '2026-12-04',
        })
        expect(auto.source).toBe('auto')
        expect(auto.asOf).toBe('2026-12-04')
        expect(auto.rateConfigured).toBe(true)

        const fallback = resolveConversion(50, 'JPY', 'USD', {
            manualRates: {},
            autoUsdRates: {},
        })
        expect(fallback.source).toBe('fallback')
        expect(fallback.rateApplied).toBe(1)
        expect(fallback.rateConfigured).toBe(false)
    })

    it('converts account totals with the automatic USD cross-rates', () => {
        const accounts = [
            { type: 'checking' as const, currentBalance: 100, currency: 'CAD', isArchived: false },
            { type: 'checking' as const, currentBalance: 50, currency: 'USD', isArchived: false },
        ]

        const totals = computeAccountTotalsPure(accounts, {
            preferredCurrency: 'USD',
            exchangeRates: buildEffectiveRateMap({}, { CAD: 1.25 }),
        })

        expect(totals.totalAccountBalance).toBe(130)
    })

    it('cache freshness/staleness policy treats missing/invalid timestamps safely', () => {
        const now = Date.parse('2026-12-04T12:00:00.000Z')
        const hours = 60 * 60 * 1000
        const days = 24 * hours

        expect(isFxCacheFresh(null, now)).toBe(false)
        expect(isFxCacheStale(null, now)).toBe(false)
        expect(nextRefreshAt(null)).toBeNull()

        const invalid = {
            version: 1 as const,
            base: 'USD' as const,
            rates: { USD: 1 },
            providerDate: '2026-12-04',
            fetchedAt: 'not-a-date',
            source: 'frankfurter' as const,
        }
        expect(isFxCacheFresh(invalid, now)).toBe(false)
        expect(isFxCacheStale(invalid, now)).toBe(false)
        expect(nextRefreshAt(invalid)).toBeNull()

        const fresh = { ...invalid, fetchedAt: new Date(now - (12 * hours - 60_000)).toISOString() }
        expect(isFxCacheFresh(fresh, now)).toBe(true)

        const due = { ...invalid, fetchedAt: new Date(now - 12 * hours).toISOString() }
        expect(isFxCacheFresh(due, now)).toBe(false)

        const stale = { ...invalid, fetchedAt: new Date(now - 7 * days).toISOString() }
        expect(isFxCacheStale(stale, now)).toBe(true)

        const notStale = { ...invalid, fetchedAt: new Date(now - (7 * days - hours)).toISOString() }
        expect(isFxCacheStale(notStale, now)).toBe(false)
    })
})
