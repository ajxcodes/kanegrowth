import fs from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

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
        expect(releaseWorkflow).toContain('macos-14')
        expect(releaseWorkflow).toContain('windows-latest')
    })

    it('the macOS matrix builds both Apple Silicon and Intel disk images', () => {
        expect(releaseWorkflow).toContain('--target aarch64-apple-darwin')
        expect(releaseWorkflow).toContain('--target x86_64-apple-darwin')
    })

    it('each platform leg requests the installer bundles named in the acceptance criteria', () => {
        expect(releaseWorkflow).toContain('--bundles deb,rpm,appimage')
        expect(releaseWorkflow).toContain('--bundles dmg')
        expect(releaseWorkflow).toContain('--bundles msi,nsis')
    })

    it('the workflow uploads installers to a draft release and publishes it after verification', () => {
        expect(releaseWorkflow).toContain('releaseDraft: true')
        expect(releaseWorkflow).toContain('gh release edit')
        expect(releaseWorkflow).toContain('--draft=false')
        expect(jobSection(releaseWorkflow, 'publish')).toContain('needs: [prepare, build]')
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

    it('the Linux smoke job installs the deb and upgrades from the previous release', () => {
        const smoke = jobSection(releaseWorkflow, 'smoke-linux')
        expect(smoke).toMatch(/gh release download .*\.deb/)
        expect(smoke).toContain('dpkg-deb')
        expect(smoke).toMatch(/apt-get install -y .*\.deb/)
        expect(smoke).toContain('dpkg --compare-versions')
    })

    it('the auto-tag workflow no longer creates a competing GitHub release', () => {
        expect(ciWorkflow).toContain('create-release: false')
        expect(ciWorkflow).not.toContain('create-release: true')
    })

    it('the root package, Tauri config and Cargo manifest agree on one version', () => {
        const rootPackage = JSON.parse(read('package.json')) as { version: string }
        const tauriConfig = JSON.parse(read('apps/web/src-tauri/tauri.conf.json')) as {
            version: string
        }
        const cargoManifest = read('apps/web/src-tauri/Cargo.toml')
        const cargoVersion = /^version = "([^"]+)"$/m.exec(cargoManifest)?.[1]

        expect(rootPackage.version).toBe('0.1.0')
        expect(tauriConfig.version).toBe('0.1.0')
        expect(cargoVersion).toBe('0.1.0')
    })
})
