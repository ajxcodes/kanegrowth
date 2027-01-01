import fs from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { resolvedVersions } from '../../../test/pnpmLockfile'

/**
 * TR-18..TR-25 - pin the release pipeline's structure. These read the committed workflow files
 * as text (the same approach `releaseSigning.test.ts` already uses) so a refactor cannot quietly
 * drop a matrix leg, a script invocation or the draft->publish flow.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')
const repoRoot = resolve(frontendRoot, '../..')

const read = (relativePath: string): string =>
    fs.readFileSync(resolve(repoRoot, relativePath), 'utf8')

const releaseWorkflow = read('.github/workflows/release.yml')
const ciWorkflow = read('.github/workflows/ci.yml')

/**
 * `tauri build` aborts before bundling when the `@tauri-apps/*` npm packages and their Rust
 * crates resolve to different major/minor versions, so this mapping is what the parity test
 * below compares. The CLI package is build tooling, not a plugin crate, so it is not paired.
 */
const TAURI_PACKAGE_CRATES: Record<string, string> = {
    api: 'tauri',
    'plugin-dialog': 'tauri-plugin-dialog',
    'plugin-log': 'tauri-plugin-log',
    'plugin-opener': 'tauri-plugin-opener',
    'plugin-process': 'tauri-plugin-process',
    'plugin-updater': 'tauri-plugin-updater',
}

/** Parse `[[package]]` blocks from Cargo.lock into a name -> version map. */
const cargoLockVersions = (lock: string): Map<string, string> => {
    const versions = new Map<string, string>()
    for (const block of lock.split(/\n(?=\[\[package\]\])/)) {
        const name = /^name = "([^"]+)"$/m.exec(block)?.[1]
        const version = /^version = "([^"]+)"$/m.exec(block)?.[1]
        if (name && version) versions.set(name, version)
    }
    return versions
}

const majorMinor = (version: string): string => version.split('.').slice(0, 2).join('.')

const jobSection = (workflow: string, name: string): string => {
    const start = workflow.indexOf(`\n  ${name}:`)
    expect(start).toBeGreaterThan(-1)
    const rest = workflow.slice(start + 1)
    const next = rest.search(/\n {2}[a-z0-9-]+:\n/)
    return next === -1 ? rest : rest.slice(0, next)
}

describe('release pipeline', () => {
    it('the release workflow builds Linux, macOS and Windows installers from a dispatched tag', () => {
        expect(releaseWorkflow).toMatch(/workflow_dispatch:/)
        expect(releaseWorkflow).toMatch(/push:\s*\n\s*tags:/)
        expect(releaseWorkflow).toContain('ubuntu-22.04')
        expect(releaseWorkflow).toContain('macos-15')
        expect(releaseWorkflow).toContain('windows-latest')
    })

    it('the macOS matrix builds both Apple Silicon and Intel disk images', () => {
        expect(releaseWorkflow).toContain('--target aarch64-apple-darwin')
        expect(releaseWorkflow).toContain('--target x86_64-apple-darwin')
    })

    it('each platform leg requests the installer bundles named in the acceptance criteria', () => {
        expect(releaseWorkflow).toContain('--bundles deb,rpm,appimage')
        expect(releaseWorkflow).toContain('--bundles app,dmg')
        expect(releaseWorkflow).toContain('--bundles msi,nsis')
    })

    it('the macOS matrix requests app and dmg bundles for updater artifacts', () => {
        const macosBundleArgs = [
            ...releaseWorkflow.matchAll(
                /--target (?:aarch64|x86_64)-apple-darwin[^\n]*--bundles ([^\s'"]+)/g,
            ),
        ].map((match) => match[1])

        expect(macosBundleArgs).toEqual(['app,dmg', 'app,dmg'])
        expect(macosBundleArgs.every((args) => args.split(',').includes('app'))).toBe(true)
        expect(macosBundleArgs.every((args) => args.split(',').includes('dmg'))).toBe(true)
    })

    it('the workflow uploads installers to a draft release and publishes it after verification', () => {
        expect(releaseWorkflow).toContain('releaseDraft: true')
        expect(releaseWorkflow).toContain('gh release edit')
        expect(releaseWorkflow).toContain('--draft=false')
        expect(jobSection(releaseWorkflow, 'publish')).toContain(
            'needs: [prepare, build, android, ios-release, smoke-android]'
        )
    })

    it('the workflow publishes SHA256SUMS.txt and a generated latest.json', () => {
        const publish = jobSection(releaseWorkflow, 'publish')
        expect(publish).toContain('generate-checksums.mjs')
        expect(publish).toContain('build-latest-json.mjs')
        expect(publish).toContain('verify-release.mjs')
        expect(publish).toContain('SHA256SUMS.txt')
        expect(publish).toContain('latest.json')
        expect(publish).toContain('SIGNING-STATUS.txt')
    })

    it('the publish job requires every desktop and mobile leg before un-drafting', () => {
        expect(jobSection(releaseWorkflow, 'publish')).toContain(
            'needs: [prepare, build, android, ios-release, smoke-android]'
        )
    })

    it('documents one release checklist covering version, secrets, tag, assets and rollback', () => {
        const checklistPath = resolve(repoRoot, 'docs/release-checklist.md')
        expect(fs.existsSync(checklistPath)).toBe(true)
        const checklist = fs.readFileSync(checklistPath, 'utf8')
        const mobileDocs = read('docs/mobile/building-the-mobile-app.md')

        for (const needle of [
            'VERSION',
            'version:sync',
            'codeloop release',
            'client-v',
            'sha256sum -c',
            'Rollback',
            'ANDROID_KEYSTORE_BASE64',
            'APPLE_CERTIFICATE',
            'WINDOWS_CERTIFICATE',
            'IOS_CERTIFICATE',
            'IOS_MOBILE_PROVISION',
            'APPLE_API_KEY_ID',
            'TAURI_SIGNING_PRIVATE_KEY',
        ]) {
            expect(checklist).toContain(needle)
        }
        expect(mobileDocs).toContain('release-checklist.md')
    })

    it('the Linux smoke job installs the deb and upgrades from the previous release', () => {
        const smoke = jobSection(releaseWorkflow, 'smoke-linux')
        expect(smoke).toMatch(/gh release download .*\.deb/)
        expect(smoke).toContain('dpkg-deb')
        expect(smoke).toMatch(/apt-get install -y .*\.deb/)
        expect(smoke).toContain('dpkg --compare-versions')
    })

    it('ci.yml no longer auto-tags a repository-wide version and creates no release', () => {
        // Issue #50: the `ajxcodes/auto-tag` job is removed - releases are component-scoped
        // (`client-v*` / `server-v*`) and CI creates no GitHub release at all.
        expect(ciWorkflow).not.toContain('ajxcodes/auto-tag')
        expect(ciWorkflow).not.toContain('create-release:')
        expect(ciWorkflow).not.toContain('gh release')
    })

    it('the root package, Tauri config and Cargo manifest agree with the VERSION record', () => {
        // Issue #50: the expected version is derived from the root record, never hard-coded, so
        // a client bump cannot silently drift out of this parity check.
        const versionRecord = Object.fromEntries(
            read('VERSION')
                .split(/\r?\n/)
                .filter(Boolean)
                .map((line) => line.split('=') as [string, string]),
        )
        const rootPackage = JSON.parse(read('package.json')) as { version: string }
        const tauriConfig = JSON.parse(read('apps/web/src-tauri/tauri.conf.json')) as {
            version: string
        }
        const cargoManifest = read('apps/web/src-tauri/Cargo.toml')
        const cargoVersion = /^version = "([^"]+)"$/m.exec(cargoManifest)?.[1]

        expect(rootPackage.version).toBe(versionRecord.client)
        expect(tauriConfig.version).toBe(versionRecord.client)
        expect(cargoVersion).toBe(versionRecord.client)
    })

    it('the npm Tauri packages share a major/minor with their Rust crates', () => {
        const lock = read('pnpm-lock.yaml')
        const crates = cargoLockVersions(read('Cargo.lock'))

        for (const [pkg, crate] of Object.entries(TAURI_PACKAGE_CRATES)) {
            const npmVersions = resolvedVersions(lock, `@tauri-apps/${pkg}`)
            const crateVersion = crates.get(crate)

            expect(
                npmVersions.length,
                `@tauri-apps/${pkg} is missing from pnpm-lock.yaml`,
            ).toBeGreaterThan(0)
            expect(crateVersion, `${crate} is missing from Cargo.lock`).toBeDefined()
            for (const npmVersion of npmVersions) {
                expect(
                    majorMinor(npmVersion),
                    `@tauri-apps/${pkg} ${npmVersion} must match ${crate} ${crateVersion}`,
                ).toBe(majorMinor(crateVersion as string))
            }
        }
    })

    it('documents the preview fallback and its draft-only policy', () => {
        const checklist = read('docs/release-checklist.md')

        for (const needle of [
            'preview',
            'draft',
            'installable',
            'require_signed',
            '--require-android',
        ]) {
            expect(checklist).toContain(needle)
        }
    })

    it('documents that Android signing alone publishes a release without macOS or Windows signing', () => {
        expect(read('docs/desktop/release-signing.md')).toContain('Android')
        expect(read('docs/desktop/release-signing.md')).toContain('require_signed')
        expect(read('docs/release-checklist.md')).toContain('remain unsigned')
    })

    it('release.yml signs Linux packages with GPG and Windows installers through SignPath', () => {
        expect(releaseWorkflow).toContain('sign-linux-artifacts.mjs')
        expect(releaseWorkflow).toContain('LINUX_GPG_PRIVATE_KEY')
        expect(releaseWorkflow).toContain('signpath/github-action-submit-signing-request@v3')
        expect(releaseWorkflow).toContain('SIGNPATH_API_TOKEN')
        expect(releaseWorkflow).toContain("needs.prepare.outputs.windows_provider == 'pfx'")
        expect(releaseWorkflow).toContain('signer sign')
    })

    it('publish signs the checksum manifest and requires Linux signatures before publishing', () => {
        const publish = jobSection(releaseWorkflow, 'publish')

        expect(publish).toContain('SHA256SUMS.txt.asc')
        expect(publish).toContain('--require-linux-signed')
        expect(publish).toContain('KaneGrowth-linux-release-key.asc')
    })
})
