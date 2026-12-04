import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ExchangeRatesSettings from '../ExchangeRatesSettings'
import FxRatesProvider from '@/app/providers/FxRatesContext'
import { UserContext } from '@/app/providers/UserContext'
import { FX_AUTO_ENABLED_KEY } from '@platform/fx/fxSettings'
import type { FxRateCacheV1 } from '@platform/fx/fxCache'
import type { FxRateService } from '@platform/fx/fxService'
import type { User } from '@lib/types/api'

vi.mock('@/app/providers/useCapabilities', () => ({
    useCapabilities: () => ({ manualExchangeRates: false }),
}))

const NOW = new Date('2026-12-04T12:00:00.000Z')

const cache = (overrides: Partial<FxRateCacheV1> = {}): FxRateCacheV1 => ({
    version: 1,
    base: 'USD',
    rates: { USD: 1, CAD: 1.25 },
    providerDate: '2026-12-04',
    fetchedAt: NOW.toISOString(),
    source: 'frankfurter',
    usedSources: ['frankfurter'],
    ...overrides,
})

const makeService = (result: Awaited<ReturnType<FxRateService['refresh']>> = { cache: cache(), refreshed: false }) => {
    const refresh = vi.fn(async () => result)
    return { refresh } as unknown as FxRateService
}

const userValue = (user: User | null) =>
    ({
        user,
        isAuthenticated: !!user,
        isInitializing: false,
        updateUser: vi.fn(),
        clearUser: vi.fn(),
        logout: vi.fn(async () => {}),
        logoutAllSessions: vi.fn(async () => {}),
        deleteAccount: vi.fn(async () => {}),
        restoreSession: vi.fn(async () => {}),
    }) as unknown as React.ContextType<typeof UserContext>

const renderSettings = (
    user: User | null,
    opts: { service?: FxRateService; initialCache?: FxRateCacheV1 | null; online?: () => boolean } = {}
) => {
    const service = opts.service ?? makeService()
    return render(
        <UserContext.Provider value={userValue(user)}>
            <FxRatesProvider
                autoRefresh={false}
                service={service}
                initialCache={opts.initialCache === undefined ? cache() : opts.initialCache}
                online={opts.online ?? (() => true)}
                now={() => NOW}
            >
                <ExchangeRatesSettings />
            </FxRatesProvider>
        </UserContext.Provider>
    )
}

const baseUser = (exchangeRates?: Record<string, number>): User => ({
    _id: 'user-1',
    fullName: 'Jamie Rivera',
    email: 'jamie@example.com',
    preferredCurrency: 'USD',
    exchangeRates,
})

describe('ExchangeRatesSettings', () => {
    beforeEach(() => {
        localStorage.clear()
    })

    it('toggles automatic rates and refreshes on demand', async () => {
        const service = makeService()
        const user = userEvent.setup()
        renderSettings(baseUser(), { service })

        const toggle = screen.getByTestId('fx-auto-toggle')
        expect(toggle).toBeChecked()

        await user.click(screen.getByTestId('fx-refresh-now'))
        await waitFor(() =>
            expect(service.refresh).toHaveBeenCalledWith(expect.objectContaining({ force: true }))
        )

        await user.click(toggle)
        expect(localStorage.getItem(FX_AUTO_ENABLED_KEY)).toBe('false')
    })

    it('shows source, provider date, staleness and offline fallback states', () => {
        const eightDaysAgo = new Date(NOW.getTime() - 8 * 24 * 60 * 60 * 1000).toISOString()
        const { unmount } = renderSettings(baseUser(), {
            initialCache: cache({ fetchedAt: eightDaysAgo }),
        })

        expect(screen.getByTestId('fx-source')).toHaveTextContent('Frankfurter')
        expect(screen.getByTestId('fx-provider-date')).toHaveTextContent('2026-12-04')
        expect(screen.getByTestId('fx-stale-badge')).toBeInTheDocument()

        unmount()
        renderSettings(baseUser(), { initialCache: null, online: () => false })
        expect(screen.getByTestId('fx-no-cache-warning')).toBeInTheDocument()
    })

    it('lets a manual pair win in the converter and reverts to automatic when cleared', async () => {
        const service = makeService()
        const user = userEvent.setup()

        const { rerender } = renderSettings(baseUser({ USD_CAD: 1.5 }), {
            service,
            initialCache: cache(),
        })

        await user.selectOptions(screen.getByTestId('fx-converter-to'), 'CAD')
        expect(screen.getByTestId('fx-converter-result')).toHaveTextContent('CA$150.00')
        expect(screen.getByTestId('fx-converter-rate')).toHaveTextContent('1 USD = 1.5 CAD')
        expect(screen.getByTestId('fx-converter-source')).toHaveTextContent('Manual')

        rerender(
            <UserContext.Provider value={userValue(baseUser())}>
                <FxRatesProvider
                    autoRefresh={false}
                    service={service}
                    initialCache={cache()}
                    online={() => true}
                    now={() => NOW}
                >
                    <ExchangeRatesSettings />
                </FxRatesProvider>
            </UserContext.Provider>
        )

        expect(screen.getByTestId('fx-converter-result')).toHaveTextContent('CA$125.00')
        expect(screen.getByTestId('fx-converter-rate')).toHaveTextContent('1 USD = 1.25 CAD')
        expect(screen.getByTestId('fx-converter-source')).toHaveTextContent('Automatic')
        expect(screen.getByTestId('fx-converter-asof')).toHaveTextContent('2026-12-04')
    })
})
