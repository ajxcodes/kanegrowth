import { isSupportedCurrency, type SupportedCurrency } from '@lib/currencies'
import { createHttpFxClient } from './httpFxClient'
import { FxParseError } from './fxErrors'
import type { FxHttpClient, FxRateProvider, FxProviderResult } from '@ports/fx/FxRateProvider'

/**
 * fawazahmed0 currency-api: optional third fallback, no key/limits, CC0,
 * ~340 currencies. Used only when the first two providers leave gaps.
 */
export const FAWAZAHMED0_DEFAULT_URL =
  'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json'
export const FAWAZAHMED0_FALLBACK_URL =
  'https://latest.currency-api.pages.dev/v1/currencies/usd.min.json'

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

export const parseFawazahmed0Payload = (payload: unknown): FxProviderResult => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new FxParseError('fawazahmed0 payload is not an object')
  }

  const body = payload as Record<string, unknown>
  if (!body.usd || typeof body.usd !== 'object' || Array.isArray(body.usd)) {
    throw new FxParseError('fawazahmed0 payload has no usd map')
  }

  const rates: Record<string, number> = { USD: 1 }
  for (const [rawCode, rawRate] of Object.entries(body.usd as Record<string, unknown>)) {
    const code = rawCode.trim().toUpperCase()
    if (!isSupportedCurrency(code)) continue
    if (typeof rawRate !== 'number' || !Number.isFinite(rawRate) || rawRate <= 0) continue
    rates[code] = code === 'USD' ? 1 : rawRate
  }

  const providerDate =
    typeof body.date === 'string' && DATE_ONLY.test(body.date) ? body.date : null

  return { source: 'fawazahmed0', providerDate, rates }
}

export interface Fawazahmed0ProviderOptions {
  http?: FxHttpClient
  url?: string
  fallbackUrl?: string
}

export const createFawazahmed0Provider = (
  options: Fawazahmed0ProviderOptions = {}
): FxRateProvider => {
  const http = options.http ?? createHttpFxClient()
  const primaryUrl = options.url ?? FAWAZAHMED0_DEFAULT_URL
  const fallbackUrl = options.fallbackUrl ?? FAWAZAHMED0_FALLBACK_URL

  return {
    id: 'fawazahmed0',
    label: 'currency-api (fawazahmed0)',
    async fetchRates(_quotes: readonly SupportedCurrency[], signal: AbortSignal): Promise<FxProviderResult> {
      try {
        const payload = await http.fetchJson(primaryUrl, { signal, provider: 'fawazahmed0' })
        return parseFawazahmed0Payload(payload)
      } catch (primaryError) {
        if (signal.aborted) throw primaryError
        const payload = await http.fetchJson(fallbackUrl, { signal, provider: 'fawazahmed0' })
        return parseFawazahmed0Payload(payload)
      }
    },
  }
}
