import { describe, expect, it } from 'vitest'
import {
    buildEffectiveRateMap,
    deriveUsdCrossRates,
    resolveConversion,
} from '../fxRates'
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
})
