import { expect, test, type Locator, type Page } from '@playwright/test'

// Compose webapp+server sync smoke: data created in the UI is persisted to the real API
// and survives a fresh reload (server round-trip).


const clickSafely = async (locator: Locator) => {
  await locator.scrollIntoViewIfNeeded()
  await locator.click()
}
const uniqueSuffix = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

const openNavigationIfCollapsed = async (page: Page) => {
  const openNavigation = page.getByRole('button', { name: 'Open navigation' })
  if (await openNavigation.isVisible().catch(() => false)) {
    await openNavigation.click()
  }
}

const dismissPromptIfVisible = async (page: Page) => {
  const dismissPrompt = page.getByRole('button', { name: 'Dismiss' })
  if (await dismissPrompt.isVisible().catch(() => false)) {
    await dismissPrompt.click({ force: true })
  }
}

test('syncs a transaction created in the UI across reload against the compose stack', async ({
  page,
  request,
}) => {
  const suffix = uniqueSuffix()
  const email = `sync-${suffix}@example.com`
  const password = 'Password123!'
  const title = `Sync txn ${suffix}`

  const register = await request.post('/api/v1/auth/register', {
    data: { email, password, fullName: 'Sync E2E' },
  })
  expect(register.ok()).toBeTruthy()
  const registered = await register.json()
  const token = registered.data.token as string

  const accepted = await request.post('/api/v1/auth/legal/accept', {
    headers: { Authorization: `Bearer ${token}` },
    data: {},
  })
  expect(accepted.ok()).toBeTruthy()

  await page.context().clearCookies()
  await page.goto('/login')
  await page.getByLabel('Email address', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard/)

  // Create a transaction through the UI (writes to server in compose mode).
  await page.goto('/transactions', { waitUntil: 'networkidle' })
  await dismissPromptIfVisible(page)
  const expenseBtn = page.getByRole('button', { name: 'Expense', exact: true }).first()
  await clickSafely(expenseBtn)
  await page.getByLabel('Title').fill(title)
  await page.getByLabel('Amount').fill('42.50')
  const addTransactionBtn = page.getByRole('button', { name: 'Add transaction' })
  await clickSafely(addTransactionBtn)

  await expect(page.getByText(title)).toBeVisible()

  // Reload proves the transaction was persisted server-side and synced back.
  await page.reload({ waitUntil: 'networkidle' })
  await expect(page.getByText(title)).toBeVisible()

  // Sanity: authenticated API can still see the user session context (server is up).
  const me = await request.get('/api/v1/auth/me', {
    headers: { Authorization: `Bearer ${token}` },
  })
  expect(me.ok()).toBeTruthy()

  await openNavigationIfCollapsed(page)
})
