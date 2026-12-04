import { isSupportedCurrency, type SupportedCurrency } from '@lib/currencies'
import { createHttpFxClient } from './httpFxClient'
import { FxParseError } from './fxErrors'
import type { FxHttpClient, FxRateProvider, FxProviderResult } from '@ports/fx/FxRateProvider'

/**
 * ExchangeRate-API open access: keyless, ~166 currencies, daily, CORS.
 * Caching is allowed but redistribution is not; the UI must show the visible
 * "Rates By Exchange Rate API" attribution whenever this provider contributes.
 */
export const OPEN_ER_API_DEFAULT_URL = 'https://open.er-api.com/v6/latest/USD'

export const OPEN_ER_API_ATTRIBUTION = {
  label: 'Rates By Exchange Rate API',
  url: 'https://www.exchangerate-api.com',
} as const

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

const toProviderDate = (payload: Record<string, unknown>): string | null => {
  const utc = payload.time_last_update_utc
  if (typeof utc === 'string') {
    const parsed = new Date(utc)
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10)
  }

  const unix = payload.time_last_update_unix
  if (typeof unix === 'number' && Number.isFinite(unix)) {
    return new Date(unix * 1000).toISOString().slice(0, 10)
  }

  return null
}

export const parseOpenErApiPayload = (payload: unknown): FxProviderResult => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new FxParseError('open.er-api payload is not an object')
  }

  const body = payload as Record<string, unknown>
  if (body.result !== 'success' || body.base_code !== 'USD') {
    throw new FxParseError('open.er-api payload is not a successful USD response')
  }
  if (!body.rates || typeof body.rates !== 'object' || Array.isArray(body.rates)) {
    throw new FxParseError('open.er-api payload has no rates object')
  }

  const rates: Record<string, number> = { USD: 1 }
  for (const [rawCode, rawRate] of Object.entries(body.rates as Record<string, unknown>)) {
    const code = rawCode.trim().toUpperCase()
    if (!isSupportedCurrency(code)) continue
    if (typeof rawRate !== 'number' || !Number.isFinite(rawRate) || rawRate <= 0) continue
    rates[code] = code === 'USD' ? 1 : rawRate
  }

  const providerDate = toProviderDate(body)
  if (providerDate && !DATE_ONLY.test(providerDate)) return { source: 'open-er-api', providerDate: null, rates }

  return { source: 'open-er-api', providerDate, rates }
}

export interface OpenErApiProviderOptions {
  http?: FxHttpClient
  url?: string
}

export const createOpenErApiProvider = (
  options: OpenErApiProviderOptions = {}
): FxRateProvider => {
  const http = options.http ?? createHttpFxClient()
  const baseUrl = options.url ?? OPEN_ER_API_DEFAULT_URL

  return {
    id: 'open-er-api',
    label: 'ExchangeRate-API',
    attribution: OPEN_ER_API_ATTRIBUTION,
    async fetchRates(_quotes: readonly SupportedCurrency[], signal: AbortSignal): Promise<FxProviderResult> {
      const payload = await http.fetchJson(baseUrl, { signal, provider: 'open-er-api' })
      return parseOpenErApiPayload(payload)
    },
  }
}
