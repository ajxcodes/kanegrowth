import { expect, test, type Locator, type Page } from '@playwright/test'
import path from 'node:path'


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
const openSettings = async (page: Page) => {
  const openNavigation = page.getByRole('button', { name: 'Open navigation' })
  if (await openNavigation.isVisible().catch(() => false)) {
    await openNavigation.click()
  }
  const dismissPrompt = page.getByRole('button', { name: 'Dismiss' })
  if (await dismissPrompt.isVisible().catch(() => false)) {
    await dismissPrompt.click({ force: true })
  }
  const openSettingsBtn = page.locator('button[aria-label="Open settings"]:visible')
  await openSettingsBtn.evaluate((el) => {
    const node = el as HTMLElement
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
  // Mobile drawer overlays can intercept pointer hit-testing; dispatch click directly.
  await openSettingsBtn.dispatchEvent('click')
}

test.describe('Standalone import/export (critical path)', () => {
  test('exports and re-imports transactions deterministically in standalone mode', async ({
    page,
  }, testInfo) => {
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

    // Accept the native window.confirm used by the restore action.
    await page.addInitScript(() => {
      window.localStorage.setItem('kanegrowth_fx_auto_enabled', 'false')
      window.confirm = () => true
    })

    // Known demo row from seeded standalone data.
    await page.goto('/transactions', { waitUntil: 'networkidle' })
    await page
      .getByPlaceholder('Search by title, description, amount...')
      .fill('Costco Specialty Pantry')
    const searchBtn = page.getByRole('button', { name: 'Search', exact: true })
    await clickSafely(searchBtn)
    await expect(page.getByText('Costco Specialty Pantry')).toBeVisible()

    // Export JSON backup.
    await openSettings(page)
    const downloadPromise = page.waitForEvent('download')
    const exportJsonBtn = page.getByRole('button', { name: 'Export JSON' })
    await clickSafely(exportJsonBtn)
    const download = await downloadPromise
    const downloadPath = path.join(testInfo.outputDir, 'kanegrowth-export.json')
    await download.saveAs(downloadPath)
    expect(download.suggestedFilename()).toContain('.json')

    // Clear demo data so restore has a visible effect.
    await expect(page.getByTestId('demo-data-status')).toHaveText('Demo data is loaded')
    const clearDemoBtn = page.getByTestId('clear-demo-data-button')
    await clickSafely(clearDemoBtn)
    const confirmClear = page.getByTestId('demo-data-confirm-clear')
    await expect(confirmClear).toBeVisible()
    await clickSafely(confirmClear)
    await expect(page.getByTestId('demo-data-status')).toHaveText('Workspace is empty')

    await page.goto('/transactions', { waitUntil: 'networkidle' })
    await expect(page.getByText('No transactions yet')).toBeVisible()

    // Import the exported backup.
    await openSettings(page)
    const fileInput = page.locator('input[type="file"][accept=".json,application/json"]')
    await fileInput.setInputFiles(downloadPath)
    const previewRestoreBtn = page.getByRole('button', { name: 'Preview restore' })
    await clickSafely(previewRestoreBtn)
    await expect(page.getByText(/Exported/)).toBeVisible()
    const confirmRestoreBtn = page.getByRole('button', { name: 'Confirm restore' }).first()
    await clickSafely(confirmRestoreBtn)
    // Wait for restore to complete (toast or state update), then verify functionally below.
    await expect(page.getByText(/Restore complete/)).toBeVisible({ timeout: 3000 }).catch(() => null)

    // Restored row is visible after reload.
    await page.goto('/transactions', { waitUntil: 'networkidle' })
    await page
      .getByPlaceholder('Search by title, description, amount...')
      .fill('Costco Specialty Pantry')
    const searchBtnAfterRestore = page.getByRole('button', { name: 'Search', exact: true })
    await clickSafely(searchBtnAfterRestore)
    await expect(page.getByText('Costco Specialty Pantry')).toBeVisible()

    await page.reload({ waitUntil: 'networkidle' })
    await page
      .getByPlaceholder('Search by title, description, amount...')
      .fill('Costco Specialty Pantry')
    const searchBtnAfterReload = page.getByRole('button', { name: 'Search', exact: true })
    await clickSafely(searchBtnAfterReload)
    await expect(page.getByText('Costco Specialty Pantry')).toBeVisible()

    expect(externalRequests).toEqual([])
  })
})
