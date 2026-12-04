import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Issue #60: the automatic FX chain may only reach the four exact public
 * provider hosts, in both the web `<meta>` policy and the Tauri policy (Tauri
 * enforces the intersection of the two).
 */
const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')
const INDEX_PATH = resolve(frontendRoot, 'index.html')
const TAURI_CONF_PATH = resolve(frontendRoot, 'src-tauri/tauri.conf.json')

const FX_HOSTS = [
    'https://api.frankfurter.dev',
    'https://open.er-api.com',
    'https://cdn.jsdelivr.net',
    'https://latest.currency-api.pages.dev',
]

const readIndexCsp = (): string => {
    const html = fs.readFileSync(INDEX_PATH, 'utf8')
    const match = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/s)
    expect(match).not.toBeNull()
    return match?.[1] ?? ''
}

const readTauriCsp = (): string => {
    const config = JSON.parse(fs.readFileSync(TAURI_CONF_PATH, 'utf8')) as {
        app?: { security?: { csp?: string } }
    }
    return config.app?.security?.csp ?? ''
}

const connectSrc = (csp: string): string => csp.match(/connect-src([^;]*)/)?.[1] ?? ''

describe('automatic FX provider CSP (issue #60)', () => {
    it('allow-lists the exact FX provider hosts in both CSP policies', () => {
        const indexCsp = readIndexCsp()
        const tauriCsp = readTauriCsp()

        for (const host of FX_HOSTS) {
            expect(indexCsp).toContain(host)
            expect(tauriCsp).toContain(host)
        }

        for (const csp of [indexCsp, tauriCsp]) {
            const connect = connectSrc(csp)
            expect(connect).not.toMatch(/https:(\s|;|$)/)
            expect(connect).not.toContain('https://api.exchangerate-api.com')
        }
    })
})
