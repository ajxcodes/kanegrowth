import { expect, test, type Locator, type Page } from '@playwright/test'


const clickSafely = async (locator: Locator) => {
  await locator.scrollIntoViewIfNeeded()
  await locator.click()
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
  const openSettingsBtn = page.getByRole('button', { name: 'Open settings' }).first()
  await expect(openSettingsBtn).toBeVisible()
  await openSettingsBtn.evaluate((el) => {
    const node = el as HTMLElement
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    // Mobile drawer: the nav can overlap the footer row; lift footer above nav so a real click lands.
    const aside = node.closest('aside')
    const nav = aside?.querySelector('nav')
    const footer = node.closest('div.shrink-0')
    if (nav instanceof HTMLElement) nav.style.pointerEvents = 'none'
    if (footer instanceof HTMLElement) {
      footer.style.position = 'relative'
      footer.style.zIndex = '10'
    }
  })
  await openSettingsBtn.click()
}

test.describe('Standalone settings updates card', () => {
  test('shows the Updates section in Settings on the web shell (TR-27)', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('kanegrowth_fx_auto_enabled', 'false')
    })

    await page.goto('/dashboard', { waitUntil: 'networkidle' })
    await openSettings(page)

    await expect(page.getByTestId('update-pwa-status')).toBeVisible()
  })
})

test.describe('Standalone settings support card', () => {
  test('shows the Support development card with the Ko-fi link on Desktop and Mobile', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('kanegrowth_fx_auto_enabled', 'false')
    })

    await page.goto('/dashboard', { waitUntil: 'networkidle' })
    await openSettings(page)

    await expect(page.getByText('Support development')).toBeVisible()
    const kofi = page.getByTestId('support-link-kofi')
    await expect(kofi).toBeVisible()
    await expect(kofi).toHaveAttribute('href', 'https://ko-fi.com/ajxcodes')
    await expect(kofi).toHaveAttribute('target', '_blank')
  })
})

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
    const saveProfileBtn = page.getByRole('button', { name: 'Save profile' })
    await clickSafely(saveProfileBtn)
    await expect(page.getByText('Profile updated')).toBeVisible()

    await page.reload({ waitUntil: 'networkidle' })
    await openSettings(page)
    await expect(page.getByLabel('Full name')).toHaveValue(updated)

    // Restore original name to keep the shared demo workspace tidy.
    const nameInputAfter = page.getByLabel('Full name')
    await nameInputAfter.fill(original || 'Demo User')
    const save = page.getByRole('button', { name: 'Save profile' })
    if (await save.isEnabled()) {
      await clickSafely(save)
      await expect(page.getByText('Profile updated')).toBeVisible()
    }

    expect(externalRequests).toEqual([])
  })
})
