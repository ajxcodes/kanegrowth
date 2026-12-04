import { describe, expect, it, vi } from 'vitest'
import { createOpenErApiProvider } from '../openErApiProvider'
import { FxParseError } from '../fxErrors'
import type { FxHttpClient } from '@ports/fx/FxRateProvider'

const signal = (): AbortSignal => new AbortController().signal

describe('adapters/fx/openErApiProvider', () => {
    it('parses open.er-api payloads and ignores unknown codes', async () => {
        const http: FxHttpClient = {
            fetchJson: vi.fn(async () => ({
                result: 'success',
                base_code: 'USD',
                time_last_update_utc: 'Fri, 04 Dec 2026 00:00:01 +0000',
                rates: { MXN: 17.1, XYZ: 5 },
            })),
        }
        const provider = createOpenErApiProvider({ http })

        const result = await provider.fetchRates(['MXN'], signal())
        expect(result.rates.MXN).toBe(17.1)
        expect(result.rates.XYZ).toBeUndefined()

        const malformed: FxHttpClient = { fetchJson: vi.fn(async () => ({ result: 'error' })) }
        await expect(
            createOpenErApiProvider({ http: malformed }).fetchRates(['MXN'], signal())
        ).rejects.toBeInstanceOf(FxParseError)
    })
})
