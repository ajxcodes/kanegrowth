import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
    computeChangedReleaseTags,
    parseVersionRecord,
    readVersionRecord,
    supportedApiVersions,
} from '../../../../scripts/version.mjs'

/**
 * TR-8, TR-10, TR-11, TR-21, TR-22 - publication is component-scoped: client tags publish only
 * client artifacts, server tags only the API image, no repository-wide `v*` auto tag exists,
 * the debug-installer matrix keeps all three platform legs, and CI cannot skip the version e2e
 * specs when `VERSION` changes.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')
const repoRoot = resolve(frontendRoot, '../..')

const read = (relativePath: string): string =>
    readFileSync(resolve(repoRoot, relativePath), 'utf8')

const ciWorkflow = read('.github/workflows/ci.yml')
const releaseWorkflow = read('.github/workflows/release.yml')
const mobileWorkflow = read('.github/workflows/mobile.yml')
const serverWorkflow = read('.github/workflows/server-release.yml')
const debugWorkflow = read('.github/workflows/debug-installers.yml')
const versioningDoc = read('docs/versioning.md')

describe('debug installer CI builds and inspects MSI deb rpm and dmg (TR-8)', () => {
    it('keeps a native matrix leg per platform with its exact bundle list', () => {
        // Windows MSI
        expect(debugWorkflow).toMatch(/name: Windows MSI[\s\S]*--bundles msi/)
        // Linux deb/rpm
        expect(debugWorkflow).toMatch(/name: Linux deb\/rpm[\s\S]*--bundles deb,rpm/)
        // macOS dmg
        expect(debugWorkflow).toMatch(/name: macOS dmg[\s\S]*--bundles dmg/)
    })

    it('inspects the produced package metadata per artifact', () => {
        expect(debugWorkflow).toContain('dpkg-deb -f')
        expect(debugWorkflow).toContain('rpm -qpi')
        expect(debugWorkflow).toContain('PlistBuddy -c \'Print :CFBundleShortVersionString\'')
        expect(debugWorkflow).toContain('PlistBuddy -c \'Print :CFBundleVersion\'')
        expect(debugWorkflow).toContain('hdiutil imageinfo')
        // The Windows leg reads ProductVersion from the MSI Property table.
        expect(debugWorkflow).toContain('ProductVersion')
        expect(debugWorkflow).toMatch(/shell: pwsh/)
        expect(debugWorkflow).toContain('actions/upload-artifact@v4')
    })

    it('never publishes updater metadata or a dev update feed', () => {
        expect(debugWorkflow).not.toContain('latest.json')
        expect(debugWorkflow).not.toContain('createUpdaterArtifacts')
        expect(debugWorkflow).not.toContain('updater')
    })
})

describe('debug installer runners stay buildable (issue #50 retro)', () => {
    it('provisions a complete Perl for the Windows vendored OpenSSL build', () => {
        const provision = debugWorkflow.indexOf('strawberryperl')
        const build = debugWorkflow.indexOf('Build the debug bundle with the stamped config')
        expect(provision).toBeGreaterThan(-1)
        expect(debugWorkflow).toContain('OPENSSL_SRC_PERL')
        expect(provision).toBeLessThan(build)
    })

    it('does not pin a retired macOS runner image', () => {
        expect(debugWorkflow).not.toMatch(/macos-14/)
        expect(releaseWorkflow).not.toMatch(/macos-14/)
        expect(mobileWorkflow).not.toMatch(/macos-14/)
    })
})

describe('client and server version diffs select independent publication tags (TR-10)', () => {
    it('a client-only diff returns the client tag with no server tag', () => {
        const previous = { client: '0.1.0', server: '0.1.0' }
        expect(computeChangedReleaseTags(previous, { client: '0.2.0', server: '0.1.0' })).toEqual({
            clientTag: 'client-v0.2.0',
            serverTag: null,
        })
    })

    it('a server-only diff returns the server tag with no client tag', () => {
        const previous = { client: '0.1.0', server: '0.1.0' }
        expect(computeChangedReleaseTags(previous, { client: '0.1.0', server: '0.2.0' })).toEqual({
            clientTag: null,
            serverTag: 'server-v0.2.0',
        })
    })

    it('a deliberate multi-component commit produces both independent tags', () => {
        const previous = { client: '0.1.0', server: '0.1.0' }
        expect(computeChangedReleaseTags(previous, { client: '0.2.0', server: '0.2.0' })).toEqual({
            clientTag: 'client-v0.2.0',
            serverTag: 'server-v0.2.0',
        })
    })

    it('compose e2e still builds both sides from the same commit', () => {
        // Publication is component-scoped; test pairing is not. The compose job runs
        // `docker compose up -d --build` unconditionally, with no path filter that could skip
        // a VERSION-only change.
        expect(ciWorkflow).toContain('docker compose up -d --build')
        const trigger = ciWorkflow.split('jobs:')[0]
        expect(trigger).not.toMatch(/\n\s+paths:/)
    })
})

describe('repository-wide auto tags and server latest GitHub releases stay removed (TR-11)', () => {
    it('CI has no repository-wide auto-tag', () => {
        expect(ciWorkflow).not.toContain('ajxcodes/auto-tag')
        expect(ciWorkflow).not.toContain('tag-prefix: v')
        expect(ciWorkflow).not.toContain('gh release')
    })

    it('client workflows trigger only on client-v* tags', () => {
        const releaseTags = releaseWorkflow.match(/push:\s*\n\s*tags:\s*\n\s+- '([^']+)'/)?.[1]
        expect(releaseTags).toBe('client-v*')
        expect(releaseWorkflow).not.toMatch(/tags:\s*\n\s+- 'v\*'/)
        const mobileTags = mobileWorkflow.match(/\n\s+tags:\s*\n\s+- '([^']+)'/)?.[1]
        expect(mobileTags).toBe('client-v*')
        expect(mobileWorkflow).not.toMatch(/tags:\s*\n\s+- 'v\*'/)
    })

    it('release.yml validates the tag against VERSION.client', () => {
        expect(releaseWorkflow).toContain('fs.readFileSync(\'VERSION\'')
        expect(releaseWorkflow).toContain('client-v$VERSION')
        expect(releaseWorkflow).not.toContain("tauri.conf.json').version")
    })

    it('the server workflow triggers only on server-v* and pushes GHCR only', () => {
        const serverTags = serverWorkflow.match(/tags:\s*\n\s+- '([^']+)'/)?.[1]
        expect(serverTags).toBe('server-v*')
        expect(serverWorkflow).toContain('ghcr.io/ajxcodes/kanegrowth-api')
        expect(serverWorkflow).toContain('--target api-runtime')
        // No server GitHub Release and no repository `latest` release edit: the desktop updater
        // reads `releases/latest/download/latest.json`, which is reserved for client artifacts.
        expect(serverWorkflow).not.toContain('gh release')
        expect(serverWorkflow).not.toContain('ghc release')
        expect(serverWorkflow).not.toContain('create-release')
        expect(serverWorkflow).not.toContain('latest.json')
    })
})

describe('CI discovers both version e2e suites without a VERSION path exclusion (TR-21)', () => {
    const e2eWorkflowTest = read(
        'apps/web/src/platform/ci/__tests__/e2eWorkflow.test.ts',
    )
    const rootSpec = 'e2e/version.spec.ts'
    const composeSpec = 'apps/web/e2e/version.spec.ts'

    it('REQUIRED_SPECS includes the version suite and both spec files exist', () => {
        expect(e2eWorkflowTest).toContain("'version'")
        expect(existsSync(resolve(repoRoot, rootSpec))).toBe(true)
        expect(existsSync(resolve(repoRoot, composeSpec))).toBe(true)
    })

    it('the compose job runs the full web suite (including version.spec.ts) against the built stack', () => {
        const composeJob = ciWorkflow.split('\n  e2e:')[1]?.split('\n  e2e-standalone:')[0] ?? ''
        expect(composeJob).toContain('docker compose up -d --build')
        expect(composeJob).toContain('npm --prefix apps/web run test:e2e')
    })

    it('the standalone job runs every root suite on Desktop and Mobile without spec filters', () => {
        const standaloneJob = ciWorkflow.split('\n  e2e-standalone:')[1]?.split('\n  container-build:')[0] ?? ''
        expect(standaloneJob).toContain('run: npm run test:e2e')
        expect(standaloneJob).not.toContain('spec.ts')
    })

    it('neither e2e job carries a paths filter that could skip VERSION', () => {
        const trigger = ciWorkflow.split('jobs:')[0]
        expect(trigger).toContain('pull_request:')
        expect(trigger).toContain('push:')
        expect(trigger).not.toMatch(/\n\s+paths:/)
        expect(read('VERSION')).toBeTruthy()
    })
})

describe('required quality and deprecation documentation remains wired (TR-22)', () => {
    it('CI retains the lint, typecheck, frontend, rust, build and container gates', () => {
        expect(ciWorkflow).toContain('npm run version:check')
        expect(ciWorkflow).toContain('run: npm run lint')
        expect(ciWorkflow).toContain('run: npm run typecheck')
        expect(ciWorkflow).toContain('run: npm run test')
        expect(ciWorkflow).toContain('cargo test --workspace')
        expect(ciWorkflow).toContain('docker build -t kanegrowth:ci .')
        expect(ciWorkflow).toContain('docker build --target api-runtime -t kanegrowth-api:ci .')
    })

    it('native workflows invoke the stamped wrappers', () => {
        expect(mobileWorkflow).toContain('tauri:android')
        expect(debugWorkflow).toContain('build-desktop-debug.mjs')
        expect(releaseWorkflow).toContain('tauri-apps/tauri-action@v1')
    })

    it('docs/versioning.md states the two-contract window, 426 telemetry, daily cap and 2099 ceiling', () => {
        expect(versioningDoc).toContain('426')
        expect(versioningDoc).toContain('2099')
        expect(versioningDoc).toMatch(/100 builds? per (UTC )?day|sequence cap of 99|99 sequences? per day|daily sequence/)
        expect(versioningDoc).toMatch(/two|predecessor/)
        expect(versioningDoc).toContain('client-v')
        expect(versioningDoc).toContain('server-v')
    })

    it('the record and window helpers agree with the docs contract', () => {
        const record = readVersionRecord()
        expect(record.api).toBeGreaterThanOrEqual(1)
        expect(supportedApiVersions(record.api)).toContain(record.api)
        expect(parseVersionRecord(read('VERSION')).api).toBe(record.api)
    })
})
