import { expect, test, type Page } from '@playwright/test'

const dismissPromptIfVisible = async (page: Page) => {
  const dismissPrompt = page.getByRole('button', { name: 'Dismiss' })
  if (await dismissPrompt.isVisible().catch(() => false)) {
    await dismissPrompt.click({ force: true })
  }
}

test.describe('Standalone transactions (critical path)', () => {
  test('creates edits deletes and filters a transaction in standalone mode', async ({ page }) => {
    const externalRequests: string[] = []

    page.on('request', (req) => {
      const url = req.url()
      if (
        url.startsWith('http://127.0.0.1:4173') ||
        url.startsWith('data:') ||
        url.startsWith('blob:')
      ) {
        return
      }
      externalRequests.push(url)
    })

    await page.addInitScript(() => {
      window.localStorage.setItem('kanegrowth_fx_auto_enabled', 'false')
    })

    const title = `E2E Txn ${Date.now()}`
    const editedTitle = `${title} edited`

    await page.goto('/transactions', { waitUntil: 'networkidle' })
    await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible()
    await dismissPromptIfVisible(page)

    // Create (first match is the add-expense action; the filter tab also renders "Expense")
    await page.getByRole('button', { name: 'Expense', exact: true }).first().dispatchEvent('click')
    await page.getByLabel('Title').fill(title)
    await page.getByLabel('Amount').fill('12.34')
    await page.getByRole('button', { name: 'Add transaction' }).dispatchEvent('click')
    await expect(page.getByText(title)).toBeVisible()

    // Edit
    const row = page.locator('.card').filter({ hasText: title }).first()
    await row.getByRole('button', { name: 'Edit transaction' }).dispatchEvent('click')
    await page.getByLabel('Title').fill(editedTitle)
    await page.getByRole('button', { name: 'Update' }).dispatchEvent('click')
    await expect(page.getByText(editedTitle)).toBeVisible()

    // Filter
    await page.getByPlaceholder('Search by title, description, amount...').fill(editedTitle)
    await page.getByRole('button', { name: 'Search', exact: true }).dispatchEvent('click')
    await expect(page.getByText(editedTitle)).toBeVisible()

    // Delete
    const editedRow = page.locator('.card').filter({ hasText: editedTitle }).first()
    await editedRow.getByRole('button', { name: 'Delete transaction' }).dispatchEvent('click')
    await page.getByRole('dialog', { name: 'Delete transaction' }).getByRole('button', { name: 'Delete' }).dispatchEvent('click')
    await expect(page.getByText(editedTitle)).toHaveCount(0)

    // Persists after reload (deleted stays deleted).
    await page.reload({ waitUntil: 'networkidle' })
    await page.getByPlaceholder('Search by title, description, amount...').fill(editedTitle)
    await page.getByRole('button', { name: 'Search', exact: true }).dispatchEvent('click')
    await expect(page.getByText(editedTitle)).toHaveCount(0)

    expect(externalRequests).toEqual([])
  })
})
