import { expect, test, type Page } from '@playwright/test'

/**
 * Issue #60 — standalone automatic FX e2e:
 * one intercepted Frankfurter fetch, a versioned cache envelope, an offline
 * reload that never calls the provider again, and the converter using the cache.
 */

const USD_RATES: Record<string, number> = {
    USD: 1,
    EUR: 0.92,
    KRW: 1350,
    INR: 83.2,
    CAD: 1.36,
    PHP: 56.1,
    MXN: 17.1,
    JPY: 149.5,
    GBP: 0.79,
    CNY: 7.2,
    AUD: 1.52,
    CHF: 0.88,
    SGD: 1.34,
    HKD: 7.8,
    NZD: 1.64,
    SEK: 10.5,
    NOK: 10.7,
    DKK: 6.9,
    PLN: 4.0,
    BRL: 4.9,
    ZAR: 18.6,
    TRY: 28.9,
    AED: 3.67,
    SAR: 3.75,
    THB: 35.2,
    IDR: 15500,
    MYR: 4.7,
    VND: 24300,
    TWD: 31.5,
    ILS: 3.7,
    NGN: 780,
    KES: 153,
    EGP: 30.9,
}

const openSettings = async (page: Page) => {
    const openNavigation = page.getByRole('button', { name: 'Open navigation' })
    if (await openNavigation.isVisible()) {
        await openNavigation.click()
    }
    const dismissPrompt = page.getByRole('button', { name: 'Dismiss' })
    if (await dismissPrompt.isVisible().catch(() => false)) {
        await dismissPrompt.click()
    }
    await page.locator('button[aria-label="Open settings"]:visible').dispatchEvent('click')
}

test('fetches once, caches, and reloads offline from the cache without a network call', async ({
    page,
    context,
}) => {
    await page.clock.install({ time: new Date('2026-12-04T12:00:00.000Z') })

    let providerCalls = 0
    await page.route('https://api.frankfurter.dev/**', async (route) => {
        providerCalls += 1
        const rows = Object.entries(USD_RATES)
            .filter(([quote]) => quote !== 'USD')
            .map(([quote, rate]) => ({ date: '2026-12-04', base: 'USD', quote, rate }))
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(rows),
        })
    })

    await page.goto('/analytics', { waitUntil: 'networkidle' })
    await expect(page.getByTestId('analytics-page')).toBeVisible()

    await openSettings(page)
    await expect(page.getByTestId('fx-source')).toHaveText('Frankfurter')
    await expect(page.getByTestId('fx-provider-date')).toContainText('2026-12-04')

    const cached = await page.evaluate(() => {
        const raw = localStorage.getItem('kanegrowth_fx_cache_v1')
        return raw ? (JSON.parse(raw) as { version?: number; source?: string }) : null
    })
    expect(cached?.version).toBe(1)
    expect(cached?.source).toBe('frankfurter')

    // Converter uses the cached automatic cross-rate (USD → CAD at 1.36).
    await page.getByTestId('fx-converter-amount').fill('100')
    await page.getByTestId('fx-converter-to').selectOption('CAD')
    await expect(page.getByTestId('fx-converter-result')).toHaveText('CA$136.00')
    await expect(page.getByTestId('fx-converter-source')).toHaveText('Automatic')

    // Offline reload rehydrates the cache synchronously and makes no provider call.
    // Wait for the PWA worker to control the page first so the offline reload can be
    // served from its precache.
    await page.evaluate(async () => {
        await navigator.serviceWorker.ready
    })
    if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
        await page.reload({ waitUntil: 'networkidle' })
        await expect(page.getByTestId('analytics-page')).toBeVisible()
    }

    await context.setOffline(true)
    const callsBeforeReload = providerCalls
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('analytics-page')).toBeVisible()

    await openSettings(page)
    await expect(page.getByTestId('fx-source')).toHaveText('Frankfurter')
    await expect(page.getByTestId('fx-provider-date')).toContainText('2026-12-04')
    expect(providerCalls).toBe(callsBeforeReload)
})
