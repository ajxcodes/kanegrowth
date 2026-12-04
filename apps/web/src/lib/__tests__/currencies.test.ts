import { describe, expect, it } from 'vitest'
import {
    CURRENCY_LABELS,
    CURRENCY_OPTIONS,
    DEFAULT_CURRENCY,
    SUPPORTED_CURRENCIES,
    isSupportedCurrency,
    normalizeCurrencyInput,
} from '../currencies'

describe('lib/currencies', () => {
    it('keeps the four original currencies first and adds every curated code once', () => {
        expect(SUPPORTED_CURRENCIES.slice(0, 4)).toEqual(['USD', 'EUR', 'KRW', 'INR'])
        expect(SUPPORTED_CURRENCIES).toHaveLength(33)
        expect(new Set(SUPPORTED_CURRENCIES).size).toBe(33)

        for (const code of ['CAD', 'PHP', 'MXN', 'EGP']) {
            expect(SUPPORTED_CURRENCIES).toContain(code)
        }

        expect(CURRENCY_OPTIONS).toHaveLength(33)
        expect(new Set(CURRENCY_OPTIONS.map((option) => option.label)).size).toBe(33)
        expect(CURRENCY_LABELS.KRW).toBe('WON')
        expect(DEFAULT_CURRENCY).toBe('USD')
    })

    it('normalizes new codes from pickers while preserving WON as KRW', () => {
        expect(normalizeCurrencyInput('cad')).toBe('CAD')
        expect(normalizeCurrencyInput('WON')).toBe('KRW')
        expect(normalizeCurrencyInput('XYZ')).toBeNull()
        expect(isSupportedCurrency('PHP')).toBe(true)
        expect(isSupportedCurrency('XYZ')).toBe(false)
    })
})
