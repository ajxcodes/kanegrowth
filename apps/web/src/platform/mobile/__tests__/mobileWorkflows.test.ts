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

        // `android-actions/setup-android@v3` installs the now-removed `tools` SDK package and aborts
        // the job, so the runner's preinstalled SDK is used directly: licences accepted with `yes`,
        // the pinned packages installed through an explicitly located `sdkmanager`, and the paths
        // persisted for the later NDK/binutils/apksigner steps.
        expect(android).not.toContain('uses: android-actions/setup-android')
        expect(android).toContain('/usr/local/lib/android/sdk')
        expect(android).toContain('ANDROID_SDK_ROOT')
        expect(android).toContain('cmdline-tools/latest/bin/sdkmanager')
        expect(android).toContain("*/bin/sdkmanager")
        expect(android).toContain('--licenses')
        expect(android).toContain('"$SDKMGR"')
        for (const pkg of ['platforms;android-36', 'build-tools;36.0.0', 'ndk;27.0.12077973']) {
            expect(android).toContain(pkg)
        }
        expect(android).toContain('NDK_HOME=$ANDROID_HOME/ndk/27.0.12077973')

        // The runner's SDK is not on PATH, so build-tools is exported for the signature check and
        // the upload below; without it a signed run would stop at `command not found`.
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
        expect(android).toContain('$GITHUB_PATH')

        // `openssl-src` configures 32-bit ARM with OpenSSL's legacy triple, so the loop must
        // create `arm-linux-androideabi-*` as well as the Rust target's `armv7a-linux-androideabi-*`.
        // Both are required: dropping either one breaks a different stage of the armv7 build.
        const prefixes = android.match(/for p in ([^;]+); do/)?.[1].trim().split(/\s+/)
        expect(prefixes, 'the prefixed-binutils loop is missing').toBeDefined()
        expect(prefixes).toContain('armv7a-linux-androideabi')
        expect(prefixes).toContain('arm-linux-androideabi')
        expect(prefixes).toContain('aarch64-linux-android')
        expect(prefixes).toContain('i686-linux-android')
        expect(prefixes).toContain('x86_64-linux-android')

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

    it('trims the keychain paths that security prints indented and quoted', () => {
        const testflight = jobSection('ios-testflight')

        const start = testflight.indexOf('existing_keychains=()')
        const end = testflight.indexOf('security list-keychains -d user -s')
        expect(start, 'the existing-keychain parse is missing').toBeGreaterThan(-1)
        expect(end).toBeGreaterThan(start)
        const parse = testflight.slice(start, end)

        // `security list-keychains -d user` prints `    "/Users/…/login.keychain-db"`: indented and
        // quoted. `tr` removes the quotes, but `IFS= read -r` disables `read`'s whitespace trimming,
        // so the array kept four leading spaces and `-s` received paths that are not keychain paths.
        // The parse must trim: `read` **without** `IFS=` strips the surrounding whitespace.
        expect(parse).toMatch(/\bwhile read -r /)
        expect(parse).not.toMatch(/\bIFS=/)
        expect(parse).toMatch(/\| tr -d ['"]/)
        expect(parse).toContain('security list-keychains -d user')

        // `-s` takes several paths, so the list must stay split into one argument per keychain.
        expect(testflight).toContain(
            'security list-keychains -d user -s "$KEYCHAIN" "${existing_keychains[@]}"'
        )
        expect(testflight).not.toContain('$(security list-keychains -d user | tr -d')
    })
})
