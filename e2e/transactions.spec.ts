import { expect, test, type Locator, type Page } from '@playwright/test'


const clickSafely = async (locator: Locator) => {
  for (const block of ['center', 'end', 'start', 'nearest'] as const) {
    await locator.evaluate(
      (el, b) => (el as HTMLElement).scrollIntoView({ block: b, inline: 'center' }),
      block,
    )
    try {
      await locator.click({ timeout: 2000 })
      return
    } catch {
      // try next scroll position
    }
  }
  // Mobile overlays can intercept hit-testing; fall back to force to keep the suite deterministic.
  await locator.click({ force: true })
}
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

    const editedTitle = `E2E Txn ${Date.now()} edited`

    await page.goto('/transactions', { waitUntil: 'networkidle' })
    await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible()
    await dismissPromptIfVisible(page)

    // Use an existing known demo row as the base (first row that supports duplicate/edit).
    const txRows = page.locator('.card.flex.items-center')
    const duplicatableRows = txRows.filter({
      has: page.getByRole('button', { name: 'Duplicate transaction' }),
    })
    await expect(duplicatableRows.first()).toBeVisible()

    const totalLabel = page.getByText(/\d+\s+total/)
    const beforeTotalText = (await totalLabel.first().innerText()).match(/(\d+)\s+total/)?.[1] ?? '0'
    const beforeTotal = Number(beforeTotalText)

    // Create: duplicate the known demo row.
    await clickSafely(
      duplicatableRows.first().getByRole('button', { name: 'Duplicate transaction' }),
    )
    await expect(page.getByText(`${beforeTotal + 1} total`)).toBeVisible()

    // Edit: change one of the rows to a unique title.
    const rowToEdit = txRows
      .filter({ has: page.getByRole('button', { name: 'Edit transaction' }) })
      .first()
    await clickSafely(rowToEdit.getByRole('button', { name: 'Edit transaction' }))
    await page.getByLabel('Title').fill(editedTitle)
    await clickSafely(page.getByRole('button', { name: 'Update' }))
    await expect(page.locator('.card.flex.items-center').filter({ hasText: editedTitle })).toHaveCount(1)

    // Filter: search for the edited title.
    const searchInput = page.getByPlaceholder('Search by title, description, amount...')
    await searchInput.fill(editedTitle)
    await clickSafely(page.getByRole('button', { name: 'Search', exact: true }))
    await expect(page.locator('.card.flex.items-center').filter({ hasText: editedTitle })).toHaveCount(1)

    // Delete the edited row.
    const editedRow = page.locator('.card.flex.items-center').filter({ hasText: editedTitle }).first()
    await clickSafely(editedRow.getByRole('button', { name: 'Delete transaction' }))
    const confirmDeleteBtn = page
      .getByRole('dialog', { name: 'Delete transaction' })
      .getByRole('button', { name: 'Delete' })
    await clickSafely(confirmDeleteBtn)
    await expect(page.locator('.card.flex.items-center').filter({ hasText: editedTitle })).toHaveCount(0)

    // Persists after reload (deleted stays deleted).
    await page.reload({ waitUntil: 'networkidle' })
    await page
      .getByPlaceholder('Search by title, description, amount...')
      .fill(editedTitle)
    await clickSafely(page.getByRole('button', { name: 'Search', exact: true }))
    await expect(page.locator('.card.flex.items-center').filter({ hasText: editedTitle })).toHaveCount(0)

    expect(externalRequests).toEqual([])
  })
})
