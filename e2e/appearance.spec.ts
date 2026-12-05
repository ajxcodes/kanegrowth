import { expect, test, type Page } from '@playwright/test'

async function openSettings(page: Page) {
  const openNav = page.getByRole('button', { name: 'Open navigation' })
  if (await openNav.isVisible().catch(() => false)) {
    await openNav.click()
  }
  const openSettingsBtn = page.getByRole('button', { name: 'Open settings' }).first()
  await expect(openSettingsBtn).toBeVisible()
  await openSettingsBtn.click()
  await expect(page.getByTestId('appearance-settings')).toBeVisible()
}

test.describe('Appearance settings (theme preference)', () => {
  test('supports Light/Dark/System selection, persistence, and live system follow', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.goto('/analytics', { waitUntil: 'networkidle' })
    // Start from a clean baseline (no stored preference) without clearing on later reloads.
    await page.evaluate(() => window.localStorage.removeItem('kanegrowth_theme'))
    await page.reload({ waitUntil: 'networkidle' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

    await openSettings(page)
    const light = page.getByTestId('appearance-option-light').getByRole('radio', { name: 'Light' })
    const dark = page.getByTestId('appearance-option-dark').getByRole('radio', { name: 'Dark' })
    const system = page.getByTestId('appearance-option-system').getByRole('radio', { name: 'System' })

    await expect(light).toBeVisible()
    await expect(dark).toBeVisible()
    await expect(system).toBeVisible()
    await expect(dark).toBeChecked()

    await light.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(light).toBeChecked()

    await page.reload({ waitUntil: 'networkidle' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await openSettings(page)
    await expect(page.getByTestId('appearance-option-light').getByRole('radio', { name: 'Light' })).toBeChecked()

    await page.getByTestId('appearance-option-system').getByRole('radio', { name: 'System' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

    await page.emulateMedia({ colorScheme: 'light' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(page.getByTestId('appearance-option-system').getByRole('radio', { name: 'System' })).toBeChecked()

    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

    // Explicit choice wins over OS and persists.
    await page.getByTestId('appearance-option-light').getByRole('radio', { name: 'Light' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

    await page.reload({ waitUntil: 'networkidle' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  })

  test('system preference follows emulated OS theme at launch', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('kanegrowth_theme', 'system')
    })
    await page.emulateMedia({ colorScheme: 'light' })

    await page.goto('/analytics', { waitUntil: 'networkidle' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

    await page.emulateMedia({ colorScheme: 'dark' })
    await page.reload({ waitUntil: 'networkidle' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  })
})
