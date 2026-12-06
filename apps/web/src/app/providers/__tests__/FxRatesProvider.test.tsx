import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@/test/test-utils'
import FxRatesProvider from '../FxRatesContext'
import { useFxRates } from '../useFxRates'
import { UserContext } from '../UserContext'
import { PREFS_CHANGED_TABLE } from '@lib/format'
import { tableInvalidationBus } from '@lib/tableInvalidationBus'
import { clearFxCache, writeFxCache } from '@adapters/fx/localStorageFxRateCache'
import type { FxRateCacheV1 } from '@domain/fxCache'
import {
  clearFxAutoEnabled,
  FX_AUTO_ENABLED_KEY,
} from '@platform/fx/fxSettings'
import { notifyFxStorageWiped } from '@platform/fx/fxStorageEvents'
import type { FxRateService } from '@platform/fx/fxService'
import type { User } from '@lib/types/api'

const staleCache = (): FxRateCacheV1 => ({
  version: 1,
  base: 'USD',
  rates: { USD: 1, CAD: 1.25 },
  providerDate: '2026-12-01',
  fetchedAt: '2026-12-01T12:00:00.000Z',
  source: 'frankfurter',
})

const refreshedCache = (): FxRateCacheV1 => ({
  ...staleCache(),
  rates: { USD: 1, CAD: 1.5 },
  providerDate: '2026-12-04',
  fetchedAt: '2026-12-04T12:00:00.000Z',
})

const Probe: React.FC = () => {
  const { mergedRates, status } = useFxRates()
  return (
    <div>
      <span data-testid="ready">ready</span>
      <span data-testid="rate">{mergedRates.USD_CAD ?? 'none'}</span>
      <span data-testid="loading">{String(status.loading)}</span>
    </div>
  )
}

const ToggleProbe: React.FC = () => {
  const { autoEnabled, setAutoEnabled, mergedRates } = useFxRates()
  return (
    <div>
      <span data-testid="auto">{String(autoEnabled)}</span>
      <span data-testid="rate">{mergedRates.USD_CAD ?? 'none'}</span>
      <button type="button" onClick={() => setAutoEnabled(!autoEnabled)}>
        toggle
      </button>
    </div>
  )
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

const baseUser: User = {
  _id: 'user-1',
  fullName: 'Jamie Rivera',
  email: 'jamie@example.com',
}

const makeService = (result: Awaited<ReturnType<FxRateService['refresh']>>) => {
  const refresh = vi.fn(async () => result)
  return { refresh } as unknown as FxRateService
}

describe('FxRatesProvider', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('hydrates the cached rates on boot and refreshes in the background', async () => {
    const service = makeService({ cache: refreshedCache(), refreshed: true })

    render(
      <FxRatesProvider service={service} initialCache={staleCache()} now={() => new Date('2026-12-04T12:00:00.000Z')}>
        <Probe />
      </FxRatesProvider>
    )

    // First paint uses the cache synchronously - no blocking spinner.
    expect(screen.getByTestId('ready')).toBeInTheDocument()
    expect(screen.getByTestId('rate')).toHaveTextContent('1.25')

    await waitFor(() => expect(service.refresh).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByTestId('rate')).toHaveTextContent('1.5'))
  })

  it('publishes the preference invalidation event after a refresh', async () => {
    const listener = vi.fn()
    const unsubscribe = tableInvalidationBus.subscribe(PREFS_CHANGED_TABLE, listener)
    const service = makeService({ cache: refreshedCache(), refreshed: true })

    try {
      render(
        <FxRatesProvider service={service} initialCache={staleCache()} now={() => new Date('2026-12-04T12:00:00.000Z')}>
          <Probe />
        </FxRatesProvider>
      )

      await waitFor(() => expect(listener).toHaveBeenCalledTimes(1))
    } finally {
      unsubscribe()
    }
  })

  it('publishes the preference invalidation event when the automatic-rates toggle changes', () => {
    const listener = vi.fn()
    const unsubscribe = tableInvalidationBus.subscribe(PREFS_CHANGED_TABLE, listener)

    try {
      render(
        <FxRatesProvider
          autoRefresh={false}
          initialCache={refreshedCache()}
          now={() => new Date('2026-12-04T12:00:00.000Z')}
        >
          <ToggleProbe />
        </FxRatesProvider>
      )

      // Toggle off: converted totals revert to manual/fallback without reload.
      fireEvent.click(screen.getByRole('button', { name: 'toggle' }))
      expect(screen.getByTestId('auto')).toHaveTextContent('false')
      expect(screen.getByTestId('rate')).toHaveTextContent('none')
      expect(listener).toHaveBeenCalledTimes(1)

      // Toggle back on: the still-cached automatic rate re-applies.
      fireEvent.click(screen.getByRole('button', { name: 'toggle' }))
      expect(screen.getByTestId('auto')).toHaveTextContent('true')
      expect(screen.getByTestId('rate')).toHaveTextContent('1.5')
      expect(listener).toHaveBeenCalledTimes(2)
    } finally {
      unsubscribe()
    }
  })

  it('drops in-memory rates when local data is wiped', async () => {
    writeFxCache(refreshedCache())

    render(
      <FxRatesProvider autoRefresh={false} now={() => new Date('2026-12-04T12:00:00.000Z')}>
        <ToggleProbe />
      </FxRatesProvider>
    )

    expect(screen.getByTestId('rate')).toHaveTextContent('1.5')
    expect(screen.getByTestId('auto')).toHaveTextContent('true')

    clearFxCache()
    clearFxAutoEnabled()
    await act(async () => {
      notifyFxStorageWiped()
    })

    expect(screen.getByTestId('rate')).toHaveTextContent('none')
  })

  it('resets the automatic-rates toggle when local data is wiped', async () => {
    writeFxCache(refreshedCache())
    localStorage.setItem(FX_AUTO_ENABLED_KEY, 'false')

    render(
      <FxRatesProvider autoRefresh={false} now={() => new Date('2026-12-04T12:00:00.000Z')}>
        <ToggleProbe />
      </FxRatesProvider>
    )

    expect(screen.getByTestId('auto')).toHaveTextContent('false')

    clearFxCache()
    clearFxAutoEnabled()
    await act(async () => {
      notifyFxStorageWiped()
    })

    expect(screen.getByTestId('auto')).toHaveTextContent('true')
  })

  it('drops in-memory rates when the authenticated user changes', async () => {
    const renderForUser = (user: User | null) => (
      <UserContext.Provider value={userValue(user)}>
        <FxRatesProvider
          autoRefresh={false}
          initialCache={refreshedCache()}
          now={() => new Date('2026-12-04T12:00:00.000Z')}
        >
          <ToggleProbe />
        </FxRatesProvider>
      </UserContext.Provider>
    )

    const { rerender } = render(renderForUser(baseUser))
    expect(screen.getByTestId('rate')).toHaveTextContent('1.5')

    // Sign-out/data wipe cleared device storage; the user change rehydrates from it.
    localStorage.clear()
    rerender(renderForUser(null))

    await waitFor(() => expect(screen.getByTestId('rate')).toHaveTextContent('none'))
  })
})
