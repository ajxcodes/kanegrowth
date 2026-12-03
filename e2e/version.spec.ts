import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'

// Issue #50 (AC12): the standalone/local-only version spec. The standalone build is local-only
// by definition, so the About panel must render the exact client version from the root
// `VERSION` record, report `Server: not connected`, and - the hard rule - never issue a
// `/version` request. A local-only build must not probe the network to render diagnostics.

const readVersionRecord = (): { client: string } => {
    const candidates = ['VERSION', '../VERSION', '../../VERSION']
    for (const candidate of candidates) {
        try {
            const record: Record<string, string> = {}
            for (const line of readFileSync(candidate, 'utf8').split(/\r?\n/)) {
                if (!line.trim()) continue
                const [key, value] = line.split('=')
                record[key.trim()] = value.trim()
            }
            return { client: record.client }
        } catch {
            // Try the next path.
        }
    }
    throw new Error('cannot locate the root VERSION file from the e2e cwd')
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

test('standalone About shows the exact client version and stays offline (no /version request)', async ({
    page,
}) => {
    const versionRequests: string[] = []
    page.on('request', (request) => {
        if (request.url().includes('/version')) {
            versionRequests.push(request.url())
        }
    })

    await page.goto('/analytics', { waitUntil: 'networkidle' })
    await expect(page.getByTestId('analytics-page')).toBeVisible()

    await openSettings(page)
    await expect(page.getByTestId('about-version')).toHaveText(VERSION.client)
    await expect(page.getByTestId('about-server-status')).toHaveText('Server: not connected')

    // The spec itself fails if the standalone build ever probed the server.
    expect(versionRequests, 'standalone must never request /version').toEqual([])
})
