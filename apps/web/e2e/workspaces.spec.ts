import { expect, test, type Page } from '@playwright/test'

const uniqueSuffix = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

const openNavigationIfCollapsed = async (page: Page) => {
  const openNavigation = page.getByRole('button', { name: 'Open navigation' })
  if (await openNavigation.isVisible().catch(() => false)) {
    await openNavigation.click()
  }
}

test('creates and switches workspaces against the compose stack', async ({ page, request }) => {
  const suffix = uniqueSuffix()
  const email = `ws-${suffix}@example.com`
  const password = 'Password123!'
  const workspaceName = `E2E Workspace ${suffix}`

  const register = await request.post('/api/v1/auth/register', {
    data: { email, password, fullName: 'Workspace E2E' },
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

  await page.goto('/workspaces')
  await expect(page.getByRole('heading', { name: 'Workspaces' })).toBeVisible()

  await page.getByRole('button', { name: 'New workspace' }).click()
  const dialog = page.getByRole('dialog', { name: 'Create workspace' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('Workspace name').fill(workspaceName)
  await dialog.getByRole('button', { name: 'Create workspace' }).click()

  const workspaceCard = page.locator('.card').filter({ hasText: workspaceName })
  await expect(workspaceCard).toBeVisible()
  await expect(workspaceCard.getByText('Active')).toBeVisible()

  // Create a second workspace so we can switch back and prove selection persists.
  const otherName = `E2E Other ${suffix}`
  await page.getByRole('button', { name: 'New workspace' }).click()
  const dialog2 = page.getByRole('dialog', { name: 'Create workspace' })
  await expect(dialog2).toBeVisible()
  await dialog2.getByLabel('Workspace name').fill(otherName)
  await dialog2.getByRole('button', { name: 'Create workspace' }).click()
  const otherCard = page.locator('.card').filter({ hasText: otherName })
  await expect(otherCard).toBeVisible()
  await expect(otherCard.getByText('Active')).toBeVisible()

  // Switch back to the first workspace.
  const firstCard = page.locator('.card').filter({ hasText: workspaceName })
  await firstCard.getByRole('button', { name: 'Switch to' }).click()
  await expect(firstCard.getByText('Active')).toBeVisible()
  await expect(otherCard.getByText('Active')).toHaveCount(0)

  // Selection survives reload.
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Workspaces' })).toBeVisible()
  const firstCardAfter = page.locator('.card').filter({ hasText: workspaceName })
  const otherCardAfter = page.locator('.card').filter({ hasText: otherName })
  await expect(firstCardAfter.getByText('Active')).toBeVisible()
  await expect(otherCardAfter.getByText('Active')).toHaveCount(0)

  // Keep nav helper referenced for mobile-safe patterns (no-op on desktop).
  await openNavigationIfCollapsed(page)
})
