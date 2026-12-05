import { expect, test, type Page } from '@playwright/test'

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

test.describe('Standalone settings persistence smoke', () => {
  test('persists profile name change across reload in standalone mode', async ({ page }) => {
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

    await page.goto('/dashboard', { waitUntil: 'networkidle' })
    await openSettings(page)

    const nameInput = page.getByLabel('Full name')
    await expect(nameInput).toBeVisible()
    const original = await nameInput.inputValue()
    const updated = `E2E User ${Date.now()}`

    await nameInput.fill(updated)
    await page.getByRole('button', { name: 'Save profile' }).dispatchEvent('click')
    await expect(page.getByText('Profile updated')).toBeVisible()

    await page.reload({ waitUntil: 'networkidle' })
    await openSettings(page)
    await expect(page.getByLabel('Full name')).toHaveValue(updated)

    // Restore original name to keep the shared demo workspace tidy.
    const nameInputAfter = page.getByLabel('Full name')
    await nameInputAfter.fill(original || 'Demo User')
    const save = page.getByRole('button', { name: 'Save profile' })
    if (await save.isEnabled()) {
      await save.dispatchEvent('click')
      await expect(page.getByText('Profile updated')).toBeVisible()
    }

    expect(externalRequests).toEqual([])
  })
})
