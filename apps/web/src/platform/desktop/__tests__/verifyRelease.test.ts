import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * TR-34..TR-37 - drive `verify-release.mjs` against a complete release fixture and each of the
 * three failure modes the publish job must catch before un-drafting.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')
const scriptsDir = resolve(frontendRoot, 'src-tauri/scripts')
const verifyScript = resolve(scriptsDir, 'verify-release.mjs')
const checksumsScript = resolve(scriptsDir, 'generate-checksums.mjs')
const latestJsonScript = resolve(scriptsDir, 'build-latest-json.mjs')

const INSTALLERS = [
    'KaneGrowth_1.2.3_aarch64.dmg',
    'KaneGrowth_1.2.3_x64.dmg',
    'KaneGrowth_1.2.3_amd64.AppImage',
    'KaneGrowth_1.2.3_amd64.deb',
    'KaneGrowth-1.2.3-1.x86_64.rpm',
    'KaneGrowth_1.2.3_x64-setup.exe',
    'KaneGrowth_1.2.3_x64_en-US.msi',
]

const UPDATER_ASSETS = [
    'KaneGrowth_1.2.3_aarch64.app.tar.gz',
    'KaneGrowth_1.2.3_x64.app.tar.gz',
    'KaneGrowth_1.2.3_amd64.AppImage',
    'KaneGrowth_1.2.3_x64-setup.exe',
    'KaneGrowth_1.2.3_x64_en-US.msi',
]

let assets = ''

const runNode = (script: string, args: string[]) =>
    spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })

const writeChecksums = () =>
    runNode(checksumsScript, [
        '--from-dir',
        assets,
        '--out',
        join(assets, 'SHA256SUMS.txt'),
    ])

const verify = (extra: string[] = []) =>
    runNode(verifyScript, [
        '--assets-dir',
        assets,
        '--tag',
        'v1.2.3',
        '--checksums',
        join(assets, 'SHA256SUMS.txt'),
        '--status',
        join(assets, 'SIGNING-STATUS.txt'),
        ...extra,
    ])

beforeEach(() => {
    assets = mkdtempSync(join(tmpdir(), 'kanegrowth-verify-release-'))
    mkdirSync(assets, { recursive: true })
    for (const name of [...INSTALLERS, ...UPDATER_ASSETS]) {
        writeFileSync(join(assets, name), `payload:${name}`)
    }
    for (const name of UPDATER_ASSETS) {
        writeFileSync(join(assets, `${name}.sig`), `signature:${name}\n`)
    }
    writeFileSync(
        join(assets, 'SIGNING-STATUS.txt'),
        'macos=unsigned reason=no certificate\nwindows=unsigned reason=no certificate\nupdater=signed\n'
    )
    const latest = runNode(latestJsonScript, [
        '--assets-dir',
        assets,
        '--tag',
        'v1.2.3',
        '--out',
        join(assets, 'latest.json'),
        '--pub-date',
        '2026-12-01T00:00:00Z',
    ])
    expect(latest.status).toBe(0)
    expect(writeChecksums().status).toBe(0)
})

afterEach(() => {
    rmSync(assets, { recursive: true, force: true })
})

describe('verify-release.mjs', () => {
    it('accepts a complete release with matching checksums and signatures', () => {
        const result = verify(['--expect-updaters'])

        expect(result.status).toBe(0)
        for (const format of ['msi', 'exe', 'dmg', 'deb', 'rpm', 'appimage']) {
            expect(result.stdout.toLowerCase()).toContain(format)
        }
    })

    it('rejects a release missing an installer format', () => {
        rmSync(join(assets, 'KaneGrowth-1.2.3-1.x86_64.rpm'))

        const result = verify(['--expect-updaters'])

        expect(result.status).toBe(1)
        expect(result.stderr).toContain('.rpm')
    })

    it('rejects a checksum that does not match the asset bytes', () => {
        writeFileSync(join(assets, 'KaneGrowth_1.2.3_amd64.deb'), 'tampered')

        const result = verify(['--expect-updaters'])

        expect(result.status).toBe(1)
        expect(result.stderr).toContain('KaneGrowth_1.2.3_amd64.deb')
    })

    it('rejects a latest.json signature that does not match the .sig asset', () => {
        const latestPath = join(assets, 'latest.json')
        const manifest = JSON.parse(readFileSync(latestPath, 'utf8'))
        manifest.platforms['darwin-aarch64'].signature = 'tampered'
        writeFileSync(latestPath, JSON.stringify(manifest, null, 2))
        expect(writeChecksums().status).toBe(0)

        const result = verify(['--expect-updaters'])

        expect(result.status).toBe(1)
        expect(result.stderr).toContain('darwin-aarch64')
    })
})
