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
    'KaneGrowth_1.2.3_universal.apk',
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

const statusPath = () => join(assets, 'SIGNING-STATUS.txt')

/** Rewrite the six-line status and refresh the checksums (the status bytes are checksummed). */
const setStatus = (text: string) => {
    writeFileSync(statusPath(), text)
    expect(writeChecksums().status).toBe(0)
}

const SIGNED_TAG_STATUS =
    'macos=signed\nwindows=signed\nlinux=unsigned reason=LINUX_GPG_PRIVATE_KEY is not configured\nupdater=signed\nandroid=signed\nios=adhoc\n'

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
        'macos=unsigned reason=no certificate\n' +
            'windows=unsigned reason=no certificate\n' +
            'linux=unsigned reason=LINUX_GPG_PRIVATE_KEY is not configured\n' +
            'updater=signed\n' +
            'android=signed\n' +
            'ios=unavailable reason=IOS_CERTIFICATE, IOS_CERTIFICATE_PASSWORD and IOS_MOBILE_PROVISION are not configured\n'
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

    it('rejects a release missing the AppImage', () => {
        rmSync(join(assets, 'KaneGrowth_1.2.3_amd64.AppImage'))

        const result = verify()

        expect(result.status).toBe(1)
        expect(result.stderr).toContain('.appimage')
    })

    it('rejects a signed tag set that is missing the APK', () => {
        rmSync(join(assets, 'KaneGrowth_1.2.3_universal.apk'))

        const result = verify(['--require-android'])

        expect(result.status).toBe(1)
        expect(result.stderr).toContain('.apk')
    })

    it('rejects an ad-hoc IPA claim with no IPA asset', () => {
        setStatus(SIGNED_TAG_STATUS)

        const result = verify()

        expect(result.status).toBe(1)
        expect(result.stderr).toContain('ios=adhoc')
    })

    it('rejects a missing IPA when the publish job requires one', () => {
        const result = verify(['--require-ipa'])

        expect(result.status).toBe(1)
        expect(result.stderr).toContain('.ipa')
    })

    it('rejects an attached AAB', () => {
        writeFileSync(join(assets, 'KaneGrowth_1.2.3.aab'), 'bundle')
        setStatus(SIGNED_TAG_STATUS)

        const result = verify(['--require-android'])

        expect(result.status).toBe(1)
        expect(result.stderr).toContain('AAB')
    })

    it('rejects an IPA asset that the status calls unavailable', () => {
        writeFileSync(join(assets, 'KaneGrowth_1.2.3_ad-hoc.ipa'), 'ipa')

        const result = verify(['--require-android'])

        expect(result.status).toBe(1)
        expect(result.stderr).toContain('ios=unavailable')
    })

    it('rejects a tampered APK checksum', () => {
        writeFileSync(join(assets, 'KaneGrowth_1.2.3_universal.apk'), 'tampered')

        const result = verify(['--require-android'])

        expect(result.status).toBe(1)
        expect(result.stderr).toContain('KaneGrowth_1.2.3_universal.apk')
    })

    it('accepts a signed tag set with an APK, an ad-hoc IPA and both dmg architectures', () => {
        writeFileSync(join(assets, 'KaneGrowth_1.2.3_ad-hoc.ipa'), 'ipa')
        setStatus(SIGNED_TAG_STATUS)

        const result = verify(['--require-android', '--require-android-signed', '--require-ipa'])

        expect(result.status).toBe(0)
        for (const format of ['apk', 'ipa', 'dmg']) {
            expect(result.stdout.toLowerCase()).toContain(format)
        }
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

    it('rejects a preview-signed APK when the release requires a signed one', () => {
        setStatus(
            'macos=signed\nwindows=signed\nlinux=unsigned reason=none\nupdater=signed\n' +
                'android=preview-signed reason=ephemeral preview key\n' +
                'ios=unavailable reason=none\n'
        )

        const result = verify(['--require-android', '--require-android-signed'])

        expect(result.status).toBe(1)
        expect(result.stderr).toContain('preview-signed')
    })

    it('requires a reason on a preview-signed status line', () => {
        setStatus(
            'macos=signed\nwindows=signed\nlinux=unsigned reason=none\nupdater=signed\nandroid=preview-signed\n' +
                'ios=unavailable reason=none\n'
        )

        const result = verify(['--require-android'])

        expect(result.status).toBe(1)
        expect(result.stderr).toContain('reason=')
    })

    it('requires a detached signature for every Linux package when the status says linux=signed', () => {
        setStatus(
            'macos=signed\nwindows=signed\nlinux=signed\nupdater=signed\nandroid=signed\n' +
                'ios=unavailable reason=none\n'
        )

        const result = verify(['--require-linux-signed'])

        expect(result.status).toBe(1)
        expect(result.stderr).toContain('KaneGrowth_1.2.3_amd64.deb.asc')
    })

    it('excludes SHA256SUMS.txt.asc from checksum coverage', () => {
        writeFileSync(join(assets, 'SHA256SUMS.txt.asc'), 'checksum signature')

        const result = verify()

        expect(result.status).toBe(0)
    })
})
