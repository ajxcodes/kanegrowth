/**
 * Pure FX domain layer (issue #60).
 *
 * Provider payloads are normalised to a USD-based map (`usdRates[X]` means
 * "1 USD = X"). This module derives every cross rate from that single base,
 * merges manual profile overrides over automatic rates, and reports where a
 * conversion's rate came from.
 *
 * Nothing here fetches, reads storage, or touches React - the platform layer
 * owns transport/cache, the UI layer renders the metadata.
 */

export type FxRateSource = 'frankfurter' | 'open-er-api' | 'fawazahmed0'

export type ConversionSource = 'manual' | 'auto' | 'fallback'

export interface FxProviderAttribution {
  label: string
  url: string
}

export interface ConversionMeta {
  convertedAmount: number
  rateApplied: number
  /** False only for the 1:1 fallback (same-currency conversions are configured). */
  rateConfigured: boolean
  source: ConversionSource
  /** Provider date for automatic rates. Never set for manual/fallback. */
  asOf?: string
}

export interface ConversionInput {
  manualRates: Record<string, number>
  autoUsdRates: Record<string, number>
  autoAsOf?: string
}

const isUsableRate = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

/** Normalise an arbitrary USD map: known positive values only, and always include the base. */
const normalizeUsdRates = (usdRates: Record<string, number> | null | undefined): Record<string, number> => {
  const normalized: Record<string, number> = { USD: 1 }
  for (const [rawCode, rate] of Object.entries(usdRates ?? {})) {
    if (!isUsableRate(rate)) continue
    const code = rawCode.trim().toUpperCase()
    if (!code) continue
    normalized[code] = rate
  }
  // A provider response is USD-based by contract even when it omits the base code.
  normalized.USD = 1
  return normalized
}

/**
 * Materialise every `FROM_TO` cross rate from the USD base.
 * `rate(FROM → TO) = usdRates[TO] / usdRates[FROM]`, skipped when either side
 * is missing/non-finite/≤ 0. USD is treated as 1 when the provider omits it.
 */
export const deriveUsdCrossRates = (usdRates: Record<string, number>): Record<string, number> => {
  const normalized = normalizeUsdRates(usdRates)
  const codes = Object.keys(normalized)
  const rates: Record<string, number> = {}

  for (const from of codes) {
    for (const to of codes) {
      if (from === to) continue
      const fromRate = normalized[from]
      const toRate = normalized[to]
      if (!isUsableRate(fromRate) || !isUsableRate(toRate)) continue
      rates[`${from}_${to}`] = toRate / fromRate
    }
  }

  return rates
}

/**
 * Build the legacy `FROM_TO` map consumed by `convertAmount`/aggregation.
 *
 * Automatic cross rates are the base; every manual pair then deletes both its
 * automatic direct and inverse entry before setting the manual value. Deleting
 * the inverse is what makes a manual inverse pair beat an automatic direct pair
 * under the legacy direct-then-inverse lookup order.
 */
export const buildEffectiveRateMap = (
  manualRates: Record<string, number>,
  autoUsdRates: Record<string, number>
): Record<string, number> => {
  const effective = deriveUsdCrossRates(autoUsdRates)

  for (const [pair, rate] of Object.entries(manualRates ?? {})) {
    if (!isUsableRate(rate)) continue
    const [rawFrom, rawTo] = pair.split('_')
    const from = rawFrom?.trim().toUpperCase()
    const to = rawTo?.trim().toUpperCase()
    if (!from || !to) continue

    delete effective[`${from}_${to}`]
    delete effective[`${to}_${from}`]
    effective[`${from}_${to}`] = rate
  }

  return effective
}

/**
 * Resolve one conversion with the documented precedence:
 * same currency → manual direct → manual inverse → automatic direct →
 * automatic inverse → 1:1 fallback.
 */
export const resolveConversion = (
  amount: number,
  from: string,
  to: string,
  input: ConversionInput
): ConversionMeta => {
  const fromCurrency = from.trim().toUpperCase()
  const toCurrency = to.trim().toUpperCase()

  if (fromCurrency === toCurrency) {
    return {
      convertedAmount: amount,
      rateApplied: 1,
      rateConfigured: true,
      source: 'manual',
    }
  }

  const directKey = `${fromCurrency}_${toCurrency}`
  const inverseKey = `${toCurrency}_${fromCurrency}`
  const manualRates = input.manualRates ?? {}

  if (isUsableRate(manualRates[directKey])) {
    const rateApplied = manualRates[directKey]
    return {
      convertedAmount: amount * rateApplied,
      rateApplied,
      rateConfigured: true,
      source: 'manual',
    }
  }

  if (isUsableRate(manualRates[inverseKey])) {
    const rateApplied = 1 / manualRates[inverseKey]
    return {
      convertedAmount: amount * rateApplied,
      rateApplied,
      rateConfigured: true,
      source: 'manual',
    }
  }

  const automaticRates = deriveUsdCrossRates(input.autoUsdRates ?? {})

  if (isUsableRate(automaticRates[directKey])) {
    const rateApplied = automaticRates[directKey]
    return {
      convertedAmount: amount * rateApplied,
      rateApplied,
      rateConfigured: true,
      source: 'auto',
      ...(input.autoAsOf ? { asOf: input.autoAsOf } : {}),
    }
  }

  if (isUsableRate(automaticRates[inverseKey])) {
    const rateApplied = 1 / automaticRates[inverseKey]
    return {
      convertedAmount: amount * rateApplied,
      rateApplied,
      rateConfigured: true,
      source: 'auto',
      ...(input.autoAsOf ? { asOf: input.autoAsOf } : {}),
    }
  }

  return {
    convertedAmount: amount,
    rateApplied: 1,
    rateConfigured: false,
    source: 'fallback',
  }
}
