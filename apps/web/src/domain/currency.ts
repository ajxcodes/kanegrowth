import type { LocalDb } from '@platform/db/LocalDb'
import { getLocalUserPrefs } from '@platform/db/localUserPrefs'
import {
  resolveConversion,
  type ConversionInput,
  type ConversionMeta,
} from '@domain/fxRates'

export type LocalConversionResult = ConversionMeta

/**
 * Local mirror of the legacy `convertAmount` resolution, now backed by the pure
 * FX resolver so manual-only callers (and existing signature consumers) get the
 * same precedence plus `source`/`asOf` metadata.
 *
 * `rates` is the legacy `FROM_TO` manual map; automatic rates are layered in by
 * callers that use `convertAmountWithMeta`.
 */
export const convertAmountWithRates = (
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  rates: Record<string, number>
): LocalConversionResult =>
  resolveConversion(amount, fromCurrency, toCurrency, {
    manualRates: rates,
    autoUsdRates: {},
  })

/** Converts with the full manual → automatic → 1:1 precedence. */
export const convertAmountWithMeta = (
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  input: ConversionInput
): ConversionMeta => resolveConversion(amount, fromCurrency, toCurrency, input)

export const convertAmountLocal = async (
  db: LocalDb,
  amount: number,
  fromCurrency: string,
  toCurrency: string
): Promise<LocalConversionResult> => {
  const prefs = await getLocalUserPrefs(db)
  return convertAmountWithRates(amount, fromCurrency, toCurrency, prefs?.exchangeRates ?? {})
}
