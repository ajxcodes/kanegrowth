import { describe, expect, it, vi } from 'vitest'
import { createFawazahmed0Provider } from '../fawazahmed0Provider'
import type { FxHttpClient } from '@ports/fx/FxRateProvider'

const signal = (): AbortSignal => new AbortController().signal

describe('adapters/fx/fawazahmed0Provider', () => {
    it('parses the lowercase fawazahmed0 payload', async () => {
        const http: FxHttpClient = {
            fetchJson: vi.fn(async () => ({ date: '2026-12-04', usd: { cad: 1.36 } })),
        }
        const provider = createFawazahmed0Provider({ http })

        const result = await provider.fetchRates(['CAD'], signal())

        expect(result.rates.CAD).toBe(1.36)
        expect(result.providerDate).toBe('2026-12-04')
    })
})
