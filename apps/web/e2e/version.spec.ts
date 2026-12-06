import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'

// Issue #50 (AC12): the version-paired compose spec. The stack under test was built from one
// commit by container compose (Docker or Podman) `up -d --build` (or `test-version-compose.sh`), so every assertion
// here compares the running client and server against the root `VERSION` record: the About
// panel's client version, and the public `/version` payload's server version and contract
// window. This file runs with the full compose suite (CI) and via `test-version-compose.sh`.

const readVersionRecord = (): { client: string; server: string; api: number } => {
    const candidates = ['VERSION', '../VERSION', '../../VERSION']
    for (const candidate of candidates) {
        try {
            return parseRecord(readFileSync(candidate, 'utf8'))
        } catch {
            // Try the next path (the cwd differs between `pnpm run test:e2e` entry points).
        }
    }
    throw new Error('cannot locate the root VERSION file from the e2e cwd')
}

const parseRecord = (text: string): { client: string; server: string; api: number } => {
    const record: Record<string, string> = {}
    for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue
        const [key, value] = line.split('=')
        record[key.trim()] = value.trim()
    }
    return { client: record.client, server: record.server, api: Number(record.api) }
}

const VERSION = readVersionRecord()

const openSettings = async (page: Page) => {
    const openNavigation = page.getByRole('button', { name: 'Open navigation' })
    if (await openNavigation.isVisible()) {
        await openNavigation.click()
    }
    const dismissPrompt = page.getByRole('button', { name: 'Dismiss' })
    if (await dismissPrompt.isVisible().catch(() => false)) {
        await dismissPrompt.click()
    }
    await page.locator('button[aria-label="Open settings"]:visible').dispatchEvent('click')
}

const uniqueSuffix = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

test('About and /version report the exact VERSION pair the compose stack was built from', async ({
    page,
    request,
}) => {
    const suffix = uniqueSuffix()
    const email = `version-${suffix}@example.com`
    const password = 'Password123!'

    // Register through the API, accept the legal gate, then UI-login (notifications.spec.ts
    // pattern). Registration data routes carry the compatibility headers too - an unpaired
    // stack would fail the register request with 426 before any UI assertion.
    const register = await request.post('/api/v1/auth/register', {
        data: { email, password, fullName: 'Version E2E' },
    })
    expect(register.ok()).toBeTruthy()
    const registered = await register.json()
    const auth = { Authorization: `Bearer ${registered.data.token as string}` }
    const accepted = await request.post('/api/v1/auth/legal/accept', { headers: auth, data: {} })
    expect(accepted.ok()).toBeTruthy()

    await page.context().clearCookies()
    await page.goto('/login')
    await page.getByLabel('Email address', { exact: true }).fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page).toHaveURL(/\/dashboard/)

    // The About panel shows the client version the compose stack was built with.
    await openSettings(page)
    await expect(page.getByTestId('about-version')).toHaveText(VERSION.client)
    await expect(page.getByTestId('about-server-status')).toHaveText('Server: compatible')
    await expect(page.getByTestId('about-server-version')).toHaveText(VERSION.server)

    // The public metadata endpoint agrees with the record, contract included.
    const version = await request.get('/version')
    expect(version.ok()).toBeTruthy()
    const metadata = (await version.json()) as {
        version: string
        apiVersion: number
        supportedApiVersions: number[]
    }
    expect(metadata.version).toBe(VERSION.server)
    expect(metadata.apiVersion).toBe(VERSION.api)
    const expectedWindow = VERSION.api === 1 ? [VERSION.api] : [VERSION.api - 1, VERSION.api]
    expect(metadata.supportedApiVersions).toEqual(expectedWindow)
})
