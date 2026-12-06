import fs from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { primarySupportLink } from '../supportLinks'

/**
 * TR-14..TR-18, TR-20 - keep the README honest: the Support link stays in sync with the app
 * registry, the docs index points at real files, every local link resolves, historical Corvale
 * attribution survives product renames, and unwired Tauri e2e commands stay labelled planned.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(testDir, '../../../../..')
const read = (relativePath: string): string =>
    fs.readFileSync(resolve(repoRoot, relativePath), 'utf8')

const readme = read('README.md')

const KEY_DOCS = [
    'docs/testing.md',
    'docs/testing/e2e-matrix.md',
    'docs/testing/tauri-e2e-harness.md',
    'docs/versioning.md',
    'docs/release-checklist.md',
    'docs/desktop/releasing.md',
    'docs/desktop/release-signing.md',
    'docs/desktop/building-the-desktop-app.md',
    'docs/mobile/building-the-mobile-app.md',
    'docs/mobile/device-smoke-checklist.md',
    'docs/security/device-security-model.md',
    'docs/notifications.md',
    'docs/receipts.md',
    'docs/exchange-rates.md',
    'docs/architecture/boundaries.md',
    'docs/audits/corvale-base-audit.md',
] as const

const markdownLinkTargets = (markdown: string): string[] =>
    [...markdown.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((match) => match[1])

const isLocalTarget = (target: string): boolean =>
    !target.startsWith('#') && !/^[a-z][a-z0-9+.-]*:/i.test(target)

describe('README & docs', () => {
    it('documents the Support section with the configured primary link', () => {
        expect(readme).toMatch(/^## Support$/m)
        const primary = primarySupportLink()
        expect(primary).not.toBeNull()
        expect(readme).toContain(primary?.url)
    })

    it('links the key documentation index entries', () => {
        for (const doc of KEY_DOCS) {
            expect(readme, `README should link ${doc}`).toContain(doc)
        }
    })

    it('resolves every local link in README', () => {
        const targets = markdownLinkTargets(readme).filter(isLocalTarget)
        expect(targets.length).toBeGreaterThan(0)
        for (const target of targets) {
            const path = target.split('#')[0].split('?')[0]
            if (path.length === 0) continue
            expect(fs.existsSync(resolve(repoRoot, path)), `${target} should resolve`).toBe(true)
        }
    })

    it('keeps Corvale attribution and the historical audit link', () => {
        expect(readme).toContain('Corvale')
        expect(readme).toContain('NOTICE')
        expect(readme).toContain('docs/audits/corvale-base-audit.md')
    })

    it('marks unwired Tauri e2e commands as planned', () => {
        const webPackage = JSON.parse(read('apps/web/package.json')) as {
            scripts: Record<string, string>
        }
        const matrix = read('docs/testing/e2e-matrix.md')
        const referencingLines = matrix
            .split('\n')
            .filter((line) => line.includes('test:e2e:tauri-desktop'))
        expect(referencingLines.length).toBeGreaterThan(0)

        for (const line of referencingLines) {
            const commands = [...line.matchAll(/test:e2e:tauri-desktop[\w-]*/g)].map(
                (match) => match[0]
            )
            for (const command of commands) {
                if (webPackage.scripts[command]) continue
                // Lowercase on purpose: the frozen smoke check greps case-sensitively.
                expect(line, `${command} is presented without a planned label`).toContain(
                    'planned'
                )
            }
        }
    })

    it('points downloads at the latest GitHub release with a release-coming-soon fallback', () => {
        expect(readme).toContain('https://github.com/ajxcodes/kanegrowth/releases/latest')
        expect(readme).not.toContain('https://github.com/ajxcodes/kanegrowth/releases/tag/client-v')
        expect(readme).toMatch(/release coming soon/i)
    })
})
