import { expect, test, type Locator, type Page } from '@playwright/test'

// Compose webapp+server sync smoke: data created in the UI is persisted to the real API
// and survives a fresh reload (server round-trip).


const clickSafely = async (locator: Locator) => {
  await locator.scrollIntoViewIfNeeded()
  await locator.click({ force: true })
}
const uniqueSuffix = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

const openNavigationIfCollapsed = async (page: Page) => {
  const openNavigation = page.getByRole('button', { name: 'Open navigation' })
  if (await openNavigation.isVisible().catch(() => false)) {
    await openNavigation.click({ force: true })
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

  // Seed categories + an account via sync push (fresh user has none; both are required by the form).
  const masterCategoryId = `cat-master-${suffix}`
  const expenseCategoryId = `cat-expense-${suffix}`
  const expenseCategoryName = `E2E Expense ${suffix}`
  const accountId = `acc-${suffix}`
  const push = await request.post('/api/v1/sync/push', {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      workspaceId: null,
      ops: [
        {
          opId: `op-cat-master-${suffix}`,
          entity: 'category',
          operation: 'create',
          payload: {
            _id: masterCategoryId,
            name: `E2E Master ${suffix}`,
            masterCategoryId: null,
            isArchived: 0,
            envelopeType: 'expense',
            monthlyTargetMinor: 0,
            updatedAt: '2026-01-01T00:00:00Z',
          },
        },
        {
          opId: `op-cat-expense-${suffix}`,
          entity: 'category',
          operation: 'create',
          payload: {
            _id: expenseCategoryId,
            name: expenseCategoryName,
            masterCategoryId,
            isArchived: 0,
            envelopeType: 'expense',
            monthlyTargetMinor: 0,
            updatedAt: '2026-01-01T00:00:00Z',
          },
        },
        {
          opId: `op-acc-${suffix}`,
          entity: 'account',
          operation: 'create',
          payload: {
            _id: accountId,
            name: 'E2E Checking',
            type: 'checking',
            currency: 'USD',
            currentBalance: 100000,
            updatedAt: '2026-01-01T00:00:00Z',
          },
        },
      ],
    },
  })
  expect(push.ok()).toBeTruthy()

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
  const categoryInput = page.getByRole('combobox', { name: 'Category' })
  await clickSafely(categoryInput)
  await page.getByRole('option', { name: expenseCategoryName, exact: true }).first().click({ force: true })
  const accountSelect = page.getByLabel('Account')
  await expect(accountSelect).toBeVisible({ timeout: 15_000 })
  await accountSelect.selectOption(accountId)
  const addTransactionBtn = page.getByRole('button', { name: 'Add transaction' })
  await clickSafely(addTransactionBtn)

  await expect(page.getByText(title)).toBeVisible()

  // Reload proves the transaction was persisted server-side and synced back.
  await page.reload({ waitUntil: 'networkidle' })
  await expect(page.getByText(title)).toBeVisible()

  await openNavigationIfCollapsed(page)
})
