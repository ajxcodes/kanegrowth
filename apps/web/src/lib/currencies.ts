/**
 * Single source of truth for the supported-currency set (issue #60).
 *
 * Every picker, the `SupportedCurrency` union in `lib/types/api.ts`, and the
 * automatic-rate fetch list all derive from `SUPPORTED_CURRENCIES`, so adding a
 * code is a one-file change instead of a multi-file edit that drifts.
 *
 * Order is deliberate: the four original codes stay first so existing users,
 * pickers and tests keep their today's behaviour, followed by the curated
 * "most commonly used" additions from issue #60.
 */
export const SUPPORTED_CURRENCIES = [
    // Preserve today's order and behaviour for existing users/tests.
    'USD',
    'EUR',
    'KRW',
    'INR',
    // Issue #60 curated additions.
    'CAD',
    'PHP',
    'MXN',
    'JPY',
    'GBP',
    'CNY',
    'AUD',
    'CHF',
    'SGD',
    'HKD',
    'NZD',
    'SEK',
    'NOK',
    'DKK',
    'PLN',
    'BRL',
    'ZAR',
    'TRY',
    'AED',
    'SAR',
    'THB',
    'IDR',
    'MYR',
    'VND',
    'TWD',
    'ILS',
    'NGN',
    'KES',
    'EGP',
] as const

export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number]

export const DEFAULT_CURRENCY: SupportedCurrency = 'USD'

/** Display label in UI (KRW shown as WON per product convention). Code-first labels keep
 * 30+ native `<select>` options searchable and disambiguated. */
export const CURRENCY_LABELS: Record<SupportedCurrency, string> = {
    USD: 'USD',
    EUR: 'EUR',
    KRW: 'WON',
    INR: 'INR',
    CAD: 'CAD',
    PHP: 'PHP',
    MXN: 'MXN',
    JPY: 'JPY',
    GBP: 'GBP',
    CNY: 'CNY',
    AUD: 'AUD',
    CHF: 'CHF',
    SGD: 'SGD',
    HKD: 'HKD',
    NZD: 'NZD',
    SEK: 'SEK',
    NOK: 'NOK',
    DKK: 'DKK',
    PLN: 'PLN',
    BRL: 'BRL',
    ZAR: 'ZAR',
    TRY: 'TRY',
    AED: 'AED',
    SAR: 'SAR',
    THB: 'THB',
    IDR: 'IDR',
    MYR: 'MYR',
    VND: 'VND',
    TWD: 'TWD',
    ILS: 'ILS',
    NGN: 'NGN',
    KES: 'KES',
    EGP: 'EGP',
}

export const CURRENCY_OPTIONS = SUPPORTED_CURRENCIES.map((code) => ({
    value: code,
    label: CURRENCY_LABELS[code],
}))

export const isSupportedCurrency = (value: unknown): value is SupportedCurrency =>
    typeof value === 'string' && (SUPPORTED_CURRENCIES as readonly string[]).includes(value)

export const formatCurrencyLabel = (code: string): string =>
    isSupportedCurrency(code) ? CURRENCY_LABELS[code] : code

export const normalizeCurrencyInput = (value: string): SupportedCurrency | null => {
    const upper = value.trim().toUpperCase()
    if (upper === 'WON') return 'KRW'
    return isSupportedCurrency(upper) ? upper : null
}
