import { expect, test, type Page } from '@playwright/test'
import path from 'node:path'

const openSettings = async (page: Page) => {
  const openNavigation = page.getByRole('button', { name: 'Open navigation' })
  if (await openNavigation.isVisible().catch(() => false)) {
    await openNavigation.click()
  }
  const dismissPrompt = page.getByRole('button', { name: 'Dismiss' })
  if (await dismissPrompt.isVisible().catch(() => false)) {
    await dismissPrompt.click({ force: true })
  }
  await page.locator('button[aria-label="Open settings"]:visible').dispatchEvent('click')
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
    page.on('dialog', (dialog) => void dialog.accept())

    await page.addInitScript(() => {
      window.localStorage.setItem('kanegrowth_fx_auto_enabled', 'false')
    })

    // Known demo row from seeded standalone data.
    await page.goto('/transactions', { waitUntil: 'networkidle' })
    await page
      .getByPlaceholder('Search by title, description, amount...')
      .fill('Costco Specialty Pantry')
    await page.getByRole('button', { name: 'Search', exact: true }).dispatchEvent('click')
    await expect(page.getByText('Costco Specialty Pantry')).toBeVisible()

    // Export JSON backup.
    await openSettings(page)
    const downloadPromise = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Export JSON' }).dispatchEvent('click')
    const download = await downloadPromise
    const downloadPath = path.join(testInfo.outputDir, 'kanegrowth-export.json')
    await download.saveAs(downloadPath)
    expect(download.suggestedFilename()).toContain('.json')

    // Clear demo data so restore has a visible effect.
    await expect(page.getByTestId('demo-data-status')).toHaveText('Demo data is loaded')
    await page.getByTestId('clear-demo-data-button').dispatchEvent('click')
    await page.getByTestId('demo-data-confirm-clear').dispatchEvent('click')
    await expect(page.getByTestId('demo-data-status')).toHaveText('Workspace is empty')

    await page.goto('/transactions', { waitUntil: 'networkidle' })
    await expect(page.getByText('No transactions yet')).toBeVisible()

    // Import the exported backup.
    await openSettings(page)
    const fileInput = page.locator('input[type="file"][accept=".json,application/json"]')
    await fileInput.setInputFiles(downloadPath)
    await page.getByRole('button', { name: 'Preview restore' }).dispatchEvent('click')
    await expect(page.getByText(/Exported/)).toBeVisible()
    await page.getByRole('button', { name: 'Confirm restore' }).dispatchEvent('click')
    await expect(page.getByText(/Restore complete/)).toBeVisible()

    // Restored row is visible after reload.
    await page.goto('/transactions', { waitUntil: 'networkidle' })
    await page
      .getByPlaceholder('Search by title, description, amount...')
      .fill('Costco Specialty Pantry')
    await page.getByRole('button', { name: 'Search', exact: true }).dispatchEvent('click')
    await expect(page.getByText('Costco Specialty Pantry')).toBeVisible()

    await page.reload({ waitUntil: 'networkidle' })
    await page
      .getByPlaceholder('Search by title, description, amount...')
      .fill('Costco Specialty Pantry')
    await page.getByRole('button', { name: 'Search', exact: true }).dispatchEvent('click')
    await expect(page.getByText('Costco Specialty Pantry')).toBeVisible()

    expect(externalRequests).toEqual([])
  })
})
