import { expect, test } from '@playwright/test'

// Compose webapp+server offline-grant coverage (issue #68, AC3):
// the compose stack is configured with the test keypair fixture and must issue an
// offline grant on register/login so offline-capable clients can verify sessions
// without the network. This spec asserts the deterministic server-issued grant is
// present in the real auth responses (native grant verification is covered by
// Rust/contract tests).

const uniqueSuffix = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

test('issues an offline grant on register and login against the compose stack', async ({ request }) => {
  const suffix = uniqueSuffix()
  const email = `offline-grant-${suffix}@example.com`
  const password = 'Password123!'

  const register = await request.post('/api/v1/auth/register', {
    data: { email, password, fullName: 'Offline Grant E2E' },
  })
  expect(register.ok()).toBeTruthy()
  const registered = await register.json()
  const registerGrant = registered.data?.offlineGrant
  expect(typeof registerGrant).toBe('string')
  expect(registerGrant.length).toBeGreaterThan(0)

  const token = registered.data.token as string
  const accepted = await request.post('/api/v1/auth/legal/accept', {
    headers: { Authorization: `Bearer ${token}` },
    data: {},
  })
  expect(accepted.ok()).toBeTruthy()

  // Login returns a fresh offline grant for the same user.
  const login = await request.post('/api/v1/auth/login', {
    data: { email, password },
  })
  expect(login.ok()).toBeTruthy()
  const loggedIn = await login.json()
  const loginGrant = loggedIn.data?.offlineGrant
  expect(typeof loginGrant).toBe('string')
  expect(loginGrant.length).toBeGreaterThan(0)
  expect(loggedIn.data?.user?.email).toBe(email)
})
