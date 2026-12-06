import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Issue #77: the Android Settings > Updates card calls the public GitHub Releases API, so both
 * CSP layers must admit the exact host `https://api.github.com` - and nothing broader. Tauri
 * enforces the intersection of the `<meta>` policy and `tauri.conf.json`.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')
const INDEX_PATH = resolve(frontendRoot, 'index.html')
const TAURI_CONF_PATH = resolve(frontendRoot, 'src-tauri/tauri.conf.json')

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

describe('mobile GitHub Releases CSP (issue #77)', () => {
    it('admits api.github.com in both CSP policies (TR-26)', () => {
        for (const csp of [readIndexCsp(), readTauriCsp()]) {
            const connect = connectSrc(csp)
            expect(connect).toContain('https://api.github.com')

            const sources = connect.trim().split(/\s+/)
            expect(sources).not.toContain('https:')
            expect(sources).not.toContain('*')
        }
    })
})
