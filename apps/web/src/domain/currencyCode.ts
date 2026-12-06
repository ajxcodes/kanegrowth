/**
 * Domain-owned currency code concept. Ports use this instead of importing the
 * lib's curated list/UI labels, keeping the port layer dependent on domain only.
 */
export type CurrencyCode = string
