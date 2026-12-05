import { describe, expect, it, vi } from 'vitest'
import { createFxRateService } from '../fxService'
import type { FxRateCacheV1 } from '@domain/fxCache'
import type { FxRateProvider } from '@ports/fx/FxRateProvider'

const now = new Date('2026-12-04T12:00:00.000Z')

const previousCache = (): FxRateCacheV1 => ({
    version: 1,
    base: 'USD',
    rates: { USD: 1, CAD: 1.3 },
    providerDate: '2026-12-03',
    fetchedAt: '2026-12-03T12:00:00.000Z',
    source: 'frankfurter',
})

const provider = (
    id: FxRateProvider['id'],
    fetchRates: FxRateProvider['fetchRates']
): FxRateProvider => ({
    id,
    fetchRates,
})

describe('platform/fx/fxService', () => {
    it('merges provider gaps without discarding good rates', async () => {
        const frankfurter = provider('frankfurter', vi.fn(async () => ({
            source: 'frankfurter' as const,
            providerDate: '2026-12-04',
            rates: { CAD: 1.36 },
        })))
        const openEr = provider('open-er-api', vi.fn(async () => ({
            source: 'open-er-api' as const,
            providerDate: '2026-12-04',
            rates: { MXN: 17.1 },
        })))

        const writeCache = vi.fn(() => true)
        const service = createFxRateService({
            providers: [frankfurter, openEr],
            now: () => now,
            online: () => true,
            cache: { read: () => null, write: writeCache, clear: vi.fn() },
        })

        const result = await service.refresh({
            quotes: ['CAD', 'MXN'],
            enabled: true,
            currentCache: null,
        })

        expect(result.refreshed).toBe(true)
        expect(result.cache?.rates.CAD).toBe(1.36)
        expect(result.cache?.rates.MXN).toBe(17.1)
        expect(result.cache?.usedSources).toEqual(['frankfurter', 'open-er-api'])
        expect(writeCache).toHaveBeenCalledTimes(1)
    })

    it('does not fetch when automatic rates are disabled or the device is offline', async () => {
        const fetchRates = vi.fn(async () => ({
            source: 'frankfurter' as const,
            providerDate: '2026-12-04',
            rates: { CAD: 1.36 },
        }))
        const service = createFxRateService({
            providers: [provider('frankfurter', fetchRates)],
            now: () => now,
            online: () => false,
            cache: { read: () => null, write: () => true, clear: vi.fn() },
        })

        const disabled = await service.refresh({ enabled: false, currentCache: null })
        expect(disabled.refreshed).toBe(false)

        const offline = await service.refresh({ enabled: true, currentCache: null })
        expect(offline.refreshed).toBe(false)
        expect(fetchRates).not.toHaveBeenCalled()
    })

    it('keeps the last good cache when every provider fails', async () => {
        const previous = previousCache()
        const writeCache = vi.fn(() => true)
        const service = createFxRateService({
            providers: [
                provider('frankfurter', vi.fn(async () => {
                    throw new Error('provider down')
                })),
            ],
            now: () => now,
            online: () => true,
            cache: { read: () => previous, write: writeCache, clear: vi.fn() },
        })

        const result = await service.refresh({ enabled: true, force: true, currentCache: previous })

        expect(result.refreshed).toBe(false)
        expect(result.cache).toEqual(previous)
        expect(writeCache).not.toHaveBeenCalled()
    })
})
