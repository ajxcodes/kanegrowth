# Automatic exchange rates

KaneGrowth can keep multi-currency totals current without an API key or a server
round-trip. The device fetches public daily rates, caches them locally, and
layers them under the household's manual overrides.

## Providers

The client tries these keyless HTTPS providers in order and stops early once
every supported code has a rate:

| Priority | Provider | Notes |
| --- | --- | --- |
| 1 | [Frankfurter v2](https://api.frankfurter.dev/v2/rates) | Open source (MIT), CORS-enabled, daily central-bank blend. |
| 2 | [ExchangeRate-API open access](https://open.er-api.com/v6/latest/USD) | ~166 currencies. Caching allowed; redistribution is not. The UI shows the required **“Rates By Exchange Rate API”** attribution whenever this provider contributes. |
| 3 | [fawazahmed0 currency-api](https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json) | Optional CC0 fallback (~340 currencies) used only to fill gaps left by the first two. |

## What leaves the device

The request contains **only currency codes and the USD base**. It never contains
amounts, account names, transactions, email addresses or any other personal
data. The cache is public rate data and no PII.

## Cache and refresh behaviour

- One versioned `localStorage` envelope: `kanegrowth_fx_cache_v1`
  (`version`, `base: 'USD'`, USD-based `rates`, provider date, fetched-at,
  source, next update, contributing sources).
- The cache is **device-local only**: not in SQLCipher, not synced, and not part
  of backups. It is cleared on sign-out/data wipe along with the automatic-rates
  toggle (`kanegrowth_fx_auto_enabled`).
- Automatic updates default **on**. A successful fetch is reused for **12 hours**;
  “Refresh now” bypasses that TTL. Repeated failures back off exponentially in
  memory (5 minutes → 1 hour), also bypassed by “Refresh now”.
- Offline or on refresh failure the last good cache is reused at any age. A cache
  older than **7 days** is usable but marked “stale”. If there is no cache and no
  network, conversion falls back to manual pairs and then to the existing 1:1
  fallback — never a crash or a blocked UI.
- Invalid, partial or unknown-version envelopes are discarded; a failed refresh
  never overwrites a known-good cache.

## Conversion precedence

1. A manual pair from the synced profile (direct or inverse).
2. An automatic cross-rate derived from the USD cache
   (`rate(FROM→TO) = rates[TO] / rates[FROM]`).
3. A 1:1 fallback, visibly disclosed.

Conversion is display/aggregation-only: transactions keep their original
currency and amounts are never rewritten.

## Self-hosting

Override the endpoints with HTTPS URLs (non-HTTPS/invalid values are ignored):

```bash
VITE_FX_RATES_API_URL=https://fx.example.com/v2/rates
VITE_FX_OPEN_ER_API_URL=https://fx.example.com/v6/latest/USD
VITE_FX_FALLBACK_API_URL=https://fx.example.com/v1/currencies/usd.min.json
```

A custom host must also be added to the `connect-src` directive in
`apps/web/index.html` **and** `apps/web/src-tauri/tauri.conf.json`; Tauri
enforces the intersection of both policies.

## Disclaimer

Rates are indicative daily reference values — **not for tax, accounting or
trading**. No provider is pinned for regulatory purposes.
