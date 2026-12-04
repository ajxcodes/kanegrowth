import { createHttpFxClient } from './httpFxClient'
import {
  createFawazahmed0Provider,
  FAWAZAHMED0_DEFAULT_URL,
  FAWAZAHMED0_FALLBACK_URL,
} from './fawazahmed0Provider'
import { createFrankfurterProvider, FRANKFURTER_DEFAULT_URL } from './frankfurterProvider'
import { createOpenErApiProvider, OPEN_ER_API_DEFAULT_URL } from './openErApiProvider'
import type { FxHttpClient, FxRateProvider } from '@ports/fx/FxRateProvider'

/**
 * Self-hosters may point the chain at their own HTTPS endpoints through Vite
 * env vars. Invalid or non-HTTPS overrides fall back to the public defaults;
 * a custom host must also be added to the CSP `connect-src` (documented in
 * `docs/exchange-rates.md`).
 */
export const resolveHttpsOverride = (candidate: string | undefined, fallback: string): string => {
  if (!candidate) return fallback
  try {
    const url = new URL(candidate)
    return url.protocol === 'https:' ? url.toString() : fallback
  } catch {
    return fallback
  }
}

export const createDefaultFxProviders = (http: FxHttpClient = createHttpFxClient()): FxRateProvider[] => {
  const env = import.meta.env

  return [
    createFrankfurterProvider({
      http,
      url: resolveHttpsOverride(env.VITE_FX_RATES_API_URL, FRANKFURTER_DEFAULT_URL),
    }),
    createOpenErApiProvider({
      http,
      url: resolveHttpsOverride(env.VITE_FX_OPEN_ER_API_URL, OPEN_ER_API_DEFAULT_URL),
    }),
    createFawazahmed0Provider({
      http,
      url: resolveHttpsOverride(env.VITE_FX_FALLBACK_API_URL, FAWAZAHMED0_DEFAULT_URL),
      fallbackUrl: FAWAZAHMED0_FALLBACK_URL,
    }),
  ]
}
