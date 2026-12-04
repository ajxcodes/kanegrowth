import { describe, expect, it } from 'vitest'
import { SUPPORTED_CURRENCIES } from '../currencies'
import { formatCurrency, getCurrencySymbol } from '../format'

describe('lib/format — currency display', () => {
    it('uses distinct display symbols for currencies that share a narrow symbol', () => {
        expect(getCurrencySymbol('CAD')).toBe('CA$')
        expect(getCurrencySymbol('CNY')).toBe('CN¥')
        expect(getCurrencySymbol('SEK')).toBe('SEK')

        const symbols = SUPPORTED_CURRENCIES.map((code) => getCurrencySymbol(code))
        expect(new Set(symbols).size).toBe(SUPPORTED_CURRENCIES.length)
    })

    it('keeps full currency formatting unchanged for existing currencies', () => {
        expect(formatCurrency(1234.5, 'USD')).toBe('$1,234.50')
        expect(formatCurrency(1234.5, 'EUR')).toBe('€1,234.50')
        expect(formatCurrency(1234.5, 'INR')).toBe('₹1,234.50')
    })
})
