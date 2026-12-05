import type { LocalDb } from '@platform/db/LocalDb'
import { getLocalUserPrefs } from '@platform/db/localUserPrefs'
import { convertAmountWithRates, type LocalConversionResult } from '@domain/currency'

/**
 * Local mirror of the legacy `convertAmount` resolution, backed by the pure FX
 * resolver. Lives in platform (not domain) because it reads the local DB.
 */
export const convertAmountLocal = async (
  db: LocalDb,
  amount: number,
  fromCurrency: string,
  toCurrency: string
): Promise<LocalConversionResult> => {
  const prefs = await getLocalUserPrefs(db)
  return convertAmountWithRates(amount, fromCurrency, toCurrency, prefs?.exchangeRates ?? {})
}
