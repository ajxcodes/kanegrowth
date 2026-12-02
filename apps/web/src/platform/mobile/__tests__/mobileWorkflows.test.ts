import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * TR-13..TR-15, TR-28 - pin the mobile workflow's shape. Like `releasePipeline.test.ts`, this
 * reads the committed YAML as text so a refactor cannot quietly drop a job, an artifact upload or
 * the signature verification.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')
const repoRoot = resolve(frontendRoot, '../..')
const workflow = fs.readFileSync(resolve(repoRoot, '.github/workflows/mobile.yml'), 'utf8')

const jobSection = (name: string): string => {
    const start = workflow.indexOf(`\n  ${name}:`)
    expect(start, `job ${name} is missing`).toBeGreaterThan(-1)
    const rest = workflow.slice(start + 1)
    const next = rest.search(/\n {2}[a-z0-9-]+:\n/)
    return next === -1 ? rest : rest.slice(0, next)
}

describe('mobile workflow', () => {
    it('builds a signed Android APK and uploads it from the android job', () => {
        const android = jobSection('android')

        expect(android).toContain('runs-on: ubuntu-latest')
        expect(android).toContain('prepare-android-signing.mjs')
        expect(workflow).toContain('ANDROID_KEYSTORE_BASE64')
        expect(android).toContain('tauri:android')
        expect(android).toContain('apksigner verify')
        expect(android).toContain('dist/mobile/android')
        expect(android).toContain('actions/upload-artifact@v4')
        expect(android).toContain('if-no-files-found: error')

        // `android-actions/setup-android@v3` does not put build-tools on PATH, so the signature
        // check would be `command not found` and a signed run would never reach the upload.
        const buildToolsPath = android.indexOf('build-tools/36.0.0" >> "$GITHUB_PATH"')
        const buildToolsExport = android.indexOf('$ANDROID_HOME/build-tools/36.0.0')
        expect(buildToolsExport).toBeGreaterThan(-1)
        expect(buildToolsPath).toBeGreaterThan(-1)
        expect(android.indexOf('apksigner verify')).toBeGreaterThan(buildToolsExport)
    })

    it('builds the iOS simulator app without Apple secrets', () => {
        const ios = jobSection('ios')

        expect(ios).toContain('runs-on: macos-14')
        expect(ios).toContain('--target aarch64-sim')
        expect(ios).toContain('--no-sign')
        expect(ios).toContain('dist/mobile/ios')
        expect(ios).not.toContain('IOS_CERTIFICATE')

        expect(workflow).toMatch(/pull_request:/)
        expect(workflow).toMatch(/push:/)
        expect(workflow).toMatch(/branches:\s*\[main, 'phase\/\*'/)
        expect(workflow).toContain('apps/web/**')
    })

    it('gates the TestFlight upload behind a manual dispatch', () => {
        const testflight = jobSection('ios-testflight')

        expect(workflow).toContain('workflow_dispatch:')
        expect(testflight).toContain(
            "if: github.event_name == 'workflow_dispatch' && inputs.upload_testflight"
        )
        expect(testflight).toContain('xcrun altool --upload-app')

        // The pinned tauri-cli rejects the Rust triples (`aarch64-apple-ios`); `aarch64` is the
        // device target it accepts, while `rustup target add` above still uses the Rust triple.
        expect(testflight).toContain('--target aarch64 --export-method app-store-connect')
        expect(testflight).not.toContain('--target aarch64-apple-ios')
        expect(testflight).toContain('rustup target add aarch64-apple-ios')
    })

    it('gives the android job the prefixed NDK binutils openssl-src needs', () => {
        const android = jobSection('android')

        expect(android).toContain('ndk-binutils')
        expect(android).toContain('llvm-$t')
        expect(android).toContain('for t in ar ranlib')
        expect(android).toContain('aarch64-linux-android')
        expect(android).toContain('armv7a-linux-androideabi')
        expect(android).toContain('$GITHUB_PATH')

        const binutils = android.indexOf('ndk-binutils')
        const build = android.indexOf('tauri:android')
        expect(binutils).toBeGreaterThan(-1)
        expect(build).toBeGreaterThan(binutils)
    })

    it('skips the iOS jobs until gen/apple is committed (hashFiles guard)', () => {
        const preflight = jobSection('preflight')
        const ios = jobSection('ios')
        const testflight = jobSection('ios-testflight')

        // `hashFiles` is step-scoped, so the tree's presence is published as a job output and the
        // iOS jobs gate on it. Without this a missing `gen/apple` turns every mobile PR red.
        expect(preflight).toContain("hashFiles('apps/web/src-tauri/gen/apple/**')")
        expect(preflight).toContain('ios_present: ${{ steps.detect.outputs.ios_present }}')
        expect(ios).toContain('needs: preflight')
        expect(ios).toContain("needs.preflight.outputs.ios_present == 'true'")
        expect(testflight).toContain('needs: preflight')
        expect(testflight).toContain("needs.preflight.outputs.ios_present == 'true'")
    })

    it('installs the App Store Connect API key and trusts the signing keychain', () => {
        const testflight = jobSection('ios-testflight')

        expect(testflight).toContain('$HOME/.appstoreconnect/private_keys')
        expect(testflight).toContain('AuthKey_${APPLE_API_KEY_ID}.p8')
        expect(testflight).toContain('chmod 0600')
        expect(testflight).toContain('security list-keychains -d user -s "$KEYCHAIN"')
    })
})
