import type { SupportedCurrency } from '@lib/currencies'
import type { FxRateSource } from '@domain/fxRates'

/**
 * Port for a keyless public FX provider. The provider chain depends on this
 * interface, not on any concrete HTTP call, so swapping/adding a provider is a
 * small change and tests can inject fixtures.
 */
export interface FxProviderResult {
  source: FxRateSource
  /** Provider's published date (YYYY-MM-DD), or null when the payload omits it. */
  providerDate: string | null
  /** USD-based rates: 1 USD = rates[X]. Only known, finite, positive quotes. */
  rates: Record<string, number>
}

export interface FxRateProvider {
  id: FxRateSource
  label: string
  attribution?: { label: string; url: string }
  fetchRates(quotes: readonly SupportedCurrency[], signal: AbortSignal): Promise<FxProviderResult>
}

/** Client-side de-duplication of identical in-flight provider fetches. */
export interface FxHttpRequestOptions {
  signal?: AbortSignal
  /** Provider id, used only in sanitized latency/status logging. */
  provider?: string
}

export interface FxHttpClient {
  fetchJson(url: string, options?: FxHttpRequestOptions): Promise<unknown>
}
