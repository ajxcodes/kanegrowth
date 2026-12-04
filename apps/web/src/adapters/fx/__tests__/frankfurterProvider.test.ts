import { describe, expect, it, vi } from 'vitest'
import { createFrankfurterProvider } from '../frankfurterProvider'
import type { FxHttpClient } from '@ports/fx/FxRateProvider'

const signal = (): AbortSignal => new AbortController().signal

describe('adapters/fx/frankfurterProvider', () => {
    it('parses Frankfurter v2 rows and drops unsupported or non-positive quotes', async () => {
        const http: FxHttpClient = {
            fetchJson: vi.fn(async () => [
                { date: '2026-12-04', base: 'USD', quote: 'CAD', rate: 1.36 },
                { date: '2026-12-04', base: 'USD', quote: 'XYZ', rate: 9.99 },
                { date: '2026-12-04', base: 'USD', quote: 'MXN', rate: 0 },
            ]),
        }
        const provider = createFrankfurterProvider({ http })

        const result = await provider.fetchRates(['CAD', 'MXN'], signal())

        expect(result.rates.CAD).toBe(1.36)
        expect(result.rates.XYZ).toBeUndefined()
        expect(result.rates.MXN).toBeUndefined()
        expect(result.providerDate).toBe('2026-12-04')
    })
})
