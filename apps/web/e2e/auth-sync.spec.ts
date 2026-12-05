import { expect, test, type Page } from '@playwright/test'

// Real auth coverage against the compose stack (real Rust API + webapp).
// Covers: register, login, session restore via reload, logout, and the
// deterministic email-verification endpoint path exposed by the API.

const uniqueSuffix = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

const openNavigationIfCollapsed = async (page: Page) => {
  const openNavigation = page.getByRole('button', { name: 'Open navigation' })
  if (await openNavigation.isVisible().catch(() => false)) {
    await openNavigation.click()
  }
}

test('registers logs in refreshes session and logs out against the compose stack', async ({
  page,
  request,
}) => {
  const suffix = uniqueSuffix()
  const email = `auth-${suffix}@example.com`
  const password = 'Password123!'
  const fullName = 'Auth E2E'

  const register = await request.post('/api/v1/auth/register', {
    data: { email, password, fullName },
  })
  expect(register.ok()).toBeTruthy()
  const registered = await register.json()
  const token = registered.data.token as string
  expect(token).toBeTruthy()

  // Accept the legal gate through the API so the UI lands on the dashboard.
  const accepted = await request.post('/api/v1/auth/legal/accept', {
    headers: { Authorization: `Bearer ${token}` },
    data: {},
  })
  expect(accepted.ok()).toBeTruthy()

  // Exercise the deterministic email-verification path exposed by the API.
  // In compose/test mode verification may be backfilled; the endpoint must still respond
  // deterministically (200) for an authenticated user.
  const resend = await request.post('/api/v1/auth/email-verification/resend', {
    headers: { Authorization: `Bearer ${token}` },
    data: {},
  })
  expect(resend.ok()).toBeTruthy()

  // UI login (fresh browser context; no carried-over refresh cookie).
  await page.context().clearCookies()
  await page.goto('/login')
  await page.getByLabel('Email address', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard/)

  // Session restore: reload keeps the authenticated session.
  await page.reload()
  await expect(page).toHaveURL(/\/dashboard/)
  await expect(page.getByTestId('notification-center-bell')).toBeVisible()

  // Logout returns to an unauthenticated route.
  await openNavigationIfCollapsed(page)
  await page.getByRole('button', { name: 'Open settings' }).click()
  await page.getByRole('button', { name: 'Logout', exact: true }).click()
  await expect(page).toHaveURL(/\/(login)?$/)
})
