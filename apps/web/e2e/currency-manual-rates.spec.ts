import { expect, test, type Page } from '@playwright/test'

/**
 * Issue #60 — cloud/compose manual-override precedence:
 * a saved manual pair wins in the converter, and "Use automatic rate" reverts
 * the pair to the (intercepted) automatic rate.
 */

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

const uniqueSuffix = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

test('manual override wins in the converter and clearing it restores the automatic rate', async ({
    page,
    request,
}) => {
    const suffix = uniqueSuffix()
    const email = `fx-${suffix}@example.com`
    const password = 'Password123!'

    const register = await request.post('/api/v1/auth/register', {
        data: { email, password, fullName: 'FX E2E' },
    })
    expect(register.ok()).toBeTruthy()
    const registered = await register.json()
    const auth = { Authorization: `Bearer ${registered.data.token as string}` }

    const accepted = await request.post('/api/v1/auth/legal/accept', { headers: auth, data: {} })
    expect(accepted.ok()).toBeTruthy()

    await page.route('https://api.frankfurter.dev/**', async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify([{ date: '2026-12-04', base: 'USD', quote: 'CAD', rate: 1.25 }]),
        })
    })
    await page.route('https://open.er-api.com/**', async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
                result: 'success',
                base_code: 'USD',
                time_last_update_utc: 'Fri, 04 Dec 2026 00:00:01 +0000',
                rates: { CAD: 1.25 },
            }),
        })
    })
    for (const host of ['https://cdn.jsdelivr.net/**', 'https://latest.currency-api.pages.dev/**']) {
        await page.route(host, async (route) => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ date: '2026-12-04', usd: { cad: 1.25 } }),
            })
        })
    }

    await page.context().clearCookies()
    await page.goto('/login')
    await page.getByLabel('Email address', { exact: true }).fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page).toHaveURL(/\/dashboard/)

    await openSettings(page)
    const manual = page.getByTestId('fx-manual-settings')
    await expect(manual).toBeVisible()

    await manual.getByRole('button', { name: 'Add' }).click()
    await manual.getByLabel('From').selectOption('USD')
    await manual.getByLabel('To').selectOption('CAD')
    await manual.getByLabel('1 USD equals').fill('1.5')
    await manual.getByRole('button', { name: 'Add rate' }).click()
    await expect(manual.getByText('1 USD = 1.5 CAD')).toBeVisible()

    await page.getByTestId('fx-converter-to').selectOption('CAD')
    await expect(page.getByTestId('fx-converter-source')).toHaveText('Manual')
    await expect(page.getByTestId('fx-converter-rate')).toContainText('1.5')

    await manual.getByRole('button', { name: 'Use automatic rate for USD to CAD' }).click()
    await expect(page.getByTestId('fx-converter-source')).toHaveText('Automatic')
})
