import { describe, expect, it } from 'vitest'
import { resolveMobileBackAction } from '../mobileBackPolicy'

describe('Android hardware back policy', () => {
  it('exits from welcome and auth screens on hardware back', () => {
    for (const pathname of [
      '/',
      '/login',
      '/signup',
      '/forgot-password',
      '/reset-password',
      '/verify-email',
    ]) {
      expect(
        resolveMobileBackAction({ pathname, canGoBack: true, isAuthenticated: false }),
        pathname
      ).toEqual({ type: 'exit' })
      expect(
        resolveMobileBackAction({ pathname, canGoBack: false, isAuthenticated: true }),
        pathname
      ).toEqual({ type: 'exit' })
    }
  })

  it('returns to the dashboard from a deep route', () => {
    expect(
      resolveMobileBackAction({
        pathname: '/transactions',
        canGoBack: true,
        isAuthenticated: true,
      })
    ).toEqual({ type: 'history-back' })

    expect(
      resolveMobileBackAction({
        pathname: '/transactions',
        canGoBack: false,
        isAuthenticated: true,
      })
    ).toEqual({ type: 'navigate', to: '/dashboard' })

    expect(
      resolveMobileBackAction({
        pathname: '/transactions',
        canGoBack: false,
        isAuthenticated: false,
      })
    ).toEqual({ type: 'navigate', to: '/' })

    expect(
      resolveMobileBackAction({
        pathname: '/dashboard',
        canGoBack: false,
        isAuthenticated: true,
      })
    ).toEqual({ type: 'exit' })
  })
})
