import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * TR-12..TR-17 - issue #58 moves every mobile publication leg into `release.yml`. These static
 * pins read the committed workflows as text so a refactor cannot quietly restore a second
 * release, drop the signed/universal staging, attach an AAB, ship an unsigned IPA or lose the
 * release-channel stamp.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')
const repoRoot = resolve(frontendRoot, '../..')

const read = (relativePath: string): string =>
    fs.readFileSync(resolve(repoRoot, relativePath), 'utf8')

const releaseWorkflow = read('.github/workflows/release.yml')
const mobileWorkflow = read('.github/workflows/mobile.yml')

const jobSection = (workflow: string, name: string): string => {
    const start = workflow.indexOf(`\n  ${name}:`)
    expect(start, `job ${name} is missing`).toBeGreaterThan(-1)
    const rest = workflow.slice(start + 1)
    const next = rest.search(/\n {2}[a-z0-9-]+:\n/)
    return next === -1 ? rest : rest.slice(0, next)
}

const android = jobSection(releaseWorkflow, 'android')
const ios = jobSection(releaseWorkflow, 'ios-release')
const smoke = jobSection(releaseWorkflow, 'smoke-android')
const publish = jobSection(releaseWorkflow, 'publish')

const signerSed = /SIGNER_SED='([^']+)'/.exec(smoke)?.[1]

const extractSignerDigest = (input: string): string => {
    expect(signerSed, 'smoke-android defines SIGNER_SED').toBeTruthy()
    const result = spawnSync('sed', ['-n', signerSed as string], {
        input,
        encoding: 'utf8',
    })
    expect(result.status, result.stderr).toBe(0)
    return result.stdout.split('\n')[0]
}

describe('client release workflow owns mobile publishing', () => {
    it('one release workflow owns the client tag', () => {
        expect(releaseWorkflow).toMatch(/push:\s*\n\s*tags:\s*\n\s+- 'client-v\*'/)
        expect(mobileWorkflow).not.toMatch(/\n\s+tags:/)
        expect(mobileWorkflow).not.toContain('gh release')
    })

    it('publish needs the Android, iOS and Android smoke jobs', () => {
        expect(publish).toContain('needs: [prepare, build, android, ios-release, smoke-android]')
    })

    it('the strict signing detector can be relaxed only by an explicit dispatch input', () => {
        expect(releaseWorkflow).toMatch(/allow_unsigned:/)
        expect(releaseWorkflow).toContain('default: false')
        expect(releaseWorkflow).toContain('release-signing-status.mjs detect')
        expect(releaseWorkflow).toContain('release-signing-status.mjs render')
        expect(releaseWorkflow).toContain('--allow-unsigned')
    })

    it('the Android release job signs, verifies and uploads the universal APK', () => {
        expect(android).toContain('prepare-android-signing.mjs')
        expect(android).toContain('--require-signing')
        expect(android).toContain('apksigner verify --print-certs')
        expect(android).toContain('app-universal-release.apk')
        expect(android).toContain('name: kanegrowth-android-release-apk')
        expect(android).toContain('if-no-files-found: error')
    })

    it('the AAB stays a workflow artifact and never a release asset', () => {
        expect(android).toContain('name: kanegrowth-android-aab')
        expect(publish).not.toContain('.aab')
    })

    it('the iOS release job never builds an unsigned IPA', () => {
        expect(ios).not.toContain('--no-sign')
        expect(ios).toContain('--export-method ad-hoc')
        expect(ios).toContain('--export-method app-store-connect')
        expect(ios).toContain('xcrun altool --upload-app')
    })

    it('the iOS job is an always-running atomic dependency of publish', () => {
        // A job-level `if:` would skip the job and therefore skip `publish`; the mode guards are
        // per-step instead.
        expect(ios).not.toMatch(/\n {4}if:/)
        expect(ios).toContain("if: needs.prepare.outputs.ios_mode != 'unavailable'")
        expect(ios).toContain("if: needs.prepare.outputs.ios_mode == 'adhoc'")
    })

    it('the Android install-over smoke compares signer digests and installs -r', () => {
        expect(smoke).toContain('needs: [prepare, android]')
        expect(smoke).toContain('apksigner verify --print-certs')
        expect(smoke).toContain('adb install -r')
        expect(smoke).toContain('dumpsys package')
        expect(smoke).toContain('reactivecircus/android-emulator-runner@v2')
    })

    it('extracts the signer digest from both legacy and v2 apksigner output', () => {
        const legacy = [
            'Signer #1 certificate DN: CN=KaneGrowth',
            'Signer #1 certificate SHA-256 digest: 0123456789abcdef',
            'Signer #1 certificate SHA-1 digest: deadbeef',
        ].join('\n')
        const v2 = 'V2 Signer: certificate SHA-256 digest: 0123456789abcdef'
        expect(extractSignerDigest(legacy)).toBe('0123456789abcdef')
        expect(extractSignerDigest(v2)).toBe('0123456789abcdef')
    })

    it('uses the shared signer parser for the current and previous APK', () => {
        expect(smoke).toContain("SIGNER_SED='s/.*certificate SHA-256 digest:[[:space:]]*//p'")
        expect((smoke.match(/sed -n "\$SIGNER_SED"/g) ?? []).length).toBe(2)
        expect(smoke).not.toContain('Signer #1 certificate SHA-256 digest: //p')
        expect(smoke.indexOf('CURRENT_SIGNER=')).toBeLessThan(
            smoke.indexOf('PREVIOUS_SIGNER=')
        )
        expect(smoke).toContain('test -n "$CURRENT_SIGNER"')
        expect(smoke).toContain('test "$PREVIOUS_SIGNER" = "$CURRENT_SIGNER"')
    })

    it('tagged mobile builds use the release channel', () => {
        expect(android).toContain('KG_BUILD_CHANNEL: release')
        expect(ios).toContain('KG_BUILD_CHANNEL: release')
        expect(android).toContain('versionName')
        expect(ios).toContain('CFBundleShortVersionString')
    })

    it('publish verifies the mobile asset set before un-drafting', () => {
        expect(publish).toContain('--require-android')
        expect(publish).toContain('--require-android-signed')
        expect(publish).toContain('--require-ipa')
        expect(publish).toContain('kanegrowth-signing-status')
        expect(publish).toContain('gh release edit "$RELEASE_TAG" --draft=false --latest')
        expect(publish.indexOf('verify-release.mjs')).toBeLessThan(
            publish.indexOf('gh release edit')
        )
    })

    it('the signing policy is auto, explicit-preview or explicit-strict', () => {
        expect(releaseWorkflow).toContain('allow_unsigned:')
        expect(releaseWorkflow).toContain('require_signed:')
        expect(releaseWorkflow).toContain('--allow-unsigned')
        expect(releaseWorkflow).toContain('--require-signed')
        expect(releaseWorkflow).toContain('release-signing-status.mjs detect')
        expect(releaseWorkflow).toContain('release-signing-status.mjs render')
        expect(releaseWorkflow).toContain('signing_mode')
    })

    it('a preview release is verified and left as a draft', () => {
        expect(publish).toContain("if: needs.prepare.outputs.strict == 'true'")
        expect(publish).toContain('gh release edit "$RELEASE_TAG" --draft=false --latest')
        expect(publish).toContain('Preview release left as draft')
        expect(publish.indexOf('verify-release.mjs')).toBeLessThan(
            publish.indexOf('gh release edit')
        )
    })

    it('the Android preview APK is preview-signed, verified and installed', () => {
        expect(android).toContain('--preview-signing')
        expect(android).toContain('apksigner verify --print-certs')
        expect(android).toContain('-preview')
        expect(smoke).toContain('apksigner verify --print-certs')
        expect(smoke).toContain('adb install -r')
        expect(smoke).toContain('dumpsys package')
        expect(smoke).toContain('preview signing')
    })
})
