import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * TR-30..TR-33 - drive `build-latest-json.mjs` as a CLI. Each updater `.sig` file must map to
 * the Tauri platform key(s) the in-app updater reads, with a GitHub download URL for the tag.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')
const scriptPath = resolve(frontendRoot, 'src-tauri/scripts/build-latest-json.mjs')

const ASSET_NAMES = [
    'KaneGrowth_1.2.3_aarch64.app.tar.gz',
    'KaneGrowth_1.2.3_x64.app.tar.gz',
    'KaneGrowth_1.2.3_amd64.AppImage',
    'KaneGrowth_1.2.3_x64-setup.exe',
    'KaneGrowth_1.2.3_x64_en-US.msi',
]

const tempDirs: string[] = []

const makeAssets = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'kanegrowth-latest-json-'))
    tempDirs.push(dir)
    for (const name of ASSET_NAMES) {
        mkdirSync(dirname(join(dir, name)), { recursive: true })
        writeFileSync(join(dir, name), name)
        writeFileSync(join(dir, `${name}.sig`), `signature:${name}\n`)
    }
    return dir
}

const runCli = (args: string[]) =>
    spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8' })

const build = (assets: string, tag = 'v1.2.3'): Record<string, unknown> => {
    const out = join(assets, 'latest.json')
    const result = runCli(['--assets-dir', assets, '--tag', tag, '--out', out, '--pub-date', '2026-12-01T00:00:00Z'])
    expect(result.status).toBe(0)
    return JSON.parse(readFileSync(out, 'utf8')) as Record<string, unknown>
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('build-latest-json.mjs', () => {
    it('maps every updater artifact to its platform key with the release download URL', () => {
        const assets = makeAssets()
        const manifest = build(assets)
        const platforms = manifest.platforms as Record<string, { url: string; signature: string }>

        const keys = [
            'darwin-aarch64',
            'darwin-aarch64-app',
            'darwin-x86_64',
            'darwin-x86_64-app',
            'linux-x86_64',
            'linux-x86_64-appimage',
            'windows-x86_64',
            'windows-x86_64-nsis',
            'windows-x86_64-msi',
        ]
        for (const key of keys) {
            expect(platforms[key]).toBeDefined()
            expect(platforms[key].url).toMatch(
                /^https:\/\/github\.com\/ajxcodes\/kanegrowth\/releases\/download\/v1\.2\.3\/.+$/
            )
        }
        expect(platforms['darwin-aarch64'].signature.trim()).toBe(
            'signature:KaneGrowth_1.2.3_aarch64.app.tar.gz'
        )
    })

    it('prefers the NSIS installer for the Windows primary updater entry', () => {
        const assets = makeAssets()
        const platforms = build(assets).platforms as Record<string, { url: string }>

        expect(platforms['windows-x86_64'].url).toMatch(/-setup\.exe$/)
        expect(platforms['windows-x86_64-msi'].url).toMatch(/\.msi$/)
    })

    it('rejects a release that is missing a platform updater artifact', () => {
        const assets = makeAssets()
        rmSync(join(assets, 'KaneGrowth_1.2.3_x64.app.tar.gz.sig'))

        const result = runCli([
            '--assets-dir',
            assets,
            '--tag',
            'v1.2.3',
            '--out',
            join(assets, 'latest.json'),
        ])

        expect(result.status).toBe(1)
        expect(result.stderr).toContain('darwin-x86_64')
    })

    it('writes the manifest version from the tag without the leading v', () => {
        const assets = makeAssets()
        const manifest = build(assets, 'v1.2.3')
        expect(manifest.version).toBe('1.2.3')
    })
})
