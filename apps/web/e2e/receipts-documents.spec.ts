import { expect, test, type Locator, type Page } from '@playwright/test'

// Compose webapp+server receipts/documents coverage (issue #68, AC3/TR-10):
// upload/attach a receipt to a transaction through the UI, verify it is visible,
// delete (detach) it, and assert the final API/UI state.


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

test('uploads attaches and deletes a receipt against the compose stack', async ({ page, request }) => {
  const suffix = uniqueSuffix()
  const email = `receipts-${suffix}@example.com`
  const password = 'Password123!'
  const title = `Receipt txn ${suffix}`
  const filename = `receipt-${suffix}.png`

  // 1x1 transparent PNG (valid image payload for the receipt validator).
  const png = Buffer.from(
    '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
      '1f15c4890000000a49444154789c63000100000500010d0a2db400000000' +
      '49454e44ae426082',
    'hex',
  )

  const register = await request.post('/api/v1/auth/register', {
    data: { email, password, fullName: 'Receipts E2E' },
  })
  expect(register.ok()).toBeTruthy()
  const registered = await register.json()
  const token = registered.data.token as string
  expect(token).toBeTruthy()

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

  // UI login (fresh browser context; no carried-over refresh cookie).
  await page.context().clearCookies()
  await page.goto('/login')
  await page.getByLabel('Email address', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard/)

  // Create a transaction through the UI so we have a real server-backed record to attach to.
  await page.goto('/transactions', { waitUntil: 'networkidle' })
  await dismissPromptIfVisible(page)
  const expenseBtn = page.getByRole('button', { name: 'Expense', exact: true }).first()
  await clickSafely(expenseBtn)
  await page.getByLabel('Title').fill(title)
  await page.getByLabel('Amount').fill('19.99')
  const categoryInput = page.getByRole('combobox', { name: 'Category' })
  await clickSafely(categoryInput)
  await page.getByRole('option', { name: expenseCategoryName, exact: true }).first().click({ force: true })
  const accountSelect = page.getByLabel('Account')
  await expect(accountSelect).toBeVisible({ timeout: 15_000 })
  await accountSelect.selectOption(accountId)
  const addTransactionBtn = page.getByRole('button', { name: 'Add transaction' })
  await clickSafely(addTransactionBtn)
  await expect(page.getByText(title)).toBeVisible()

  // Open the edit modal for the freshly created transaction (only transaction for this user).
  const editBtn = page.getByRole('button', { name: 'Edit transaction' }).first()
  await clickSafely(editBtn)
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Receipts', { exact: true })).toBeVisible()

  // Upload/attach a receipt through the UI (hidden file input behind "+ Add receipt").
  const fileInput = dialog.locator('input[type="file"]')
  await fileInput.setInputFiles({ name: filename, mimeType: 'image/png', buffer: png })

  // The receipt is uploaded + attached; the filename is shown on the receipt tile.
  await expect(dialog.getByText(filename)).toBeVisible({ timeout: 15_000 })

  // Delete (detach) the receipt through the UI.
  const removeReceiptBtn = dialog.getByRole('button', { name: 'Remove receipt' })
  await clickSafely(removeReceiptBtn)
  await expect(dialog.getByText(filename)).toHaveCount(0, { timeout: 15_000 })

  await openNavigationIfCollapsed(page)
})
