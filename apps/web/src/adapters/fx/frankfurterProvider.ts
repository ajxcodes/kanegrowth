import { isSupportedCurrency } from '@lib/currencies'
import { createHttpFxClient } from './httpFxClient'
import { FxParseError } from './fxErrors'
import type { FxHttpClient, FxRateProvider, FxProviderResult } from '@ports/fx/FxRateProvider'
import type { CurrencyCode } from '@domain/currencyCode'

/** Frankfurter v2: keyless, MIT, CORS-enabled daily central-bank blend. */
export const FRANKFURTER_DEFAULT_URL = 'https://api.frankfurter.dev/v2/rates'

interface FrankfurterRow {
  date?: unknown
  base?: unknown
  quote?: unknown
  rate?: unknown
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

export const parseFrankfurterPayload = (payload: unknown): FxProviderResult => {
  const rows: unknown[] | null = Array.isArray(payload)
    ? payload
    : payload &&
        typeof payload === 'object' &&
        Array.isArray((payload as { rates?: unknown }).rates)
      ? ((payload as { rates: unknown[] }).rates)
      : null

  if (!rows) throw new FxParseError('Frankfurter payload is not a rate list')

  const rates: Record<string, number> = { USD: 1 }
  let providerDate: string | null = null

  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as FrankfurterRow
    const quote = typeof row.quote === 'string' ? row.quote.trim().toUpperCase() : ''
    const base = typeof row.base === 'string' ? row.base.trim().toUpperCase() : 'USD'
    const rate = typeof row.rate === 'number' ? row.rate : Number.NaN

    if (base !== 'USD') continue
    if (!isSupportedCurrency(quote)) continue
    if (!Number.isFinite(rate) || rate <= 0) continue

    if (quote === 'USD') {
      rates.USD = 1
    } else {
      rates[quote] = rate
    }

    if (!providerDate && typeof row.date === 'string' && DATE_ONLY.test(row.date)) {
      providerDate = row.date
    }
  }

  return { source: 'frankfurter', providerDate, rates }
}

export interface FrankfurterProviderOptions {
  http?: FxHttpClient
  url?: string
}

export const createFrankfurterProvider = (
  options: FrankfurterProviderOptions = {}
): FxRateProvider => {
  const http = options.http ?? createHttpFxClient()
  const baseUrl = options.url ?? FRANKFURTER_DEFAULT_URL

  return {
    id: 'frankfurter',
    async fetchRates(quotes: readonly CurrencyCode[], signal: AbortSignal): Promise<FxProviderResult> {
      const url = new URL(baseUrl)
      url.searchParams.set('base', 'USD')
      const requested = quotes.filter((code) => code !== 'USD')
      url.searchParams.set('quotes', requested.join(','))

      const payload = await http.fetchJson(url.toString(), { signal, provider: 'frankfurter' })
      return parseFrankfurterPayload(payload)
    },
  }
}
