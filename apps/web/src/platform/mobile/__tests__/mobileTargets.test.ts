import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * TR-3, TR-12..TR-16 - the committed Android project keeps the KaneGrowth identity and icons, the
 * native trees stay tracked, and the iOS project (generated on the macOS CI runner) keeps an
 * Xcode-safe bundle identifier without a whole-tree ignore that would block a future commit.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')
const tauriRoot = resolve(frontendRoot, 'src-tauri')
const androidRoot = resolve(tauriRoot, 'gen/android')

const read = (file: string): string => fs.readFileSync(file, 'utf8')
const exists = (file: string): boolean => fs.existsSync(file)

describe('committed mobile targets', () => {
    it('commits the Android project with the KaneGrowth identity', () => {
        const gradle = read(resolve(androidRoot, 'app/build.gradle.kts'))
        expect(gradle).toMatch(/namespace = "com\.kanegrowth\.app"/)
        expect(gradle).toMatch(/applicationId = "com\.kanegrowth\.app"/)

        const strings = read(resolve(androidRoot, 'app/src/main/res/values/strings.xml'))
        expect(strings).toContain('<string name="app_name">KaneGrowth</string>')
    })

    it('commits the Android launcher icons', () => {
        expect(exists(resolve(androidRoot, 'app/src/main/res/mipmap-hdpi/ic_launcher.png'))).toBe(
            true
        )

        const manifest = read(resolve(androidRoot, 'app/src/main/AndroidManifest.xml'))
        expect(manifest).toContain('@mipmap/ic_launcher')
        expect(manifest).toContain('@string/app_name')
    })

    it('keeps native projects tracked while ignoring schemas and build output', () => {
        const lines = read(resolve(tauriRoot, '.gitignore'))
            .split('\n')
            .map((line) => line.trim())

        expect(lines).not.toContain('gen/')
        expect(lines.some((line) => line === 'gen/schemas' || line === '/gen/schemas')).toBe(true)
        expect(exists(resolve(androidRoot, 'app/build.gradle.kts'))).toBe(true)
    })

    it('requires an Xcode-safe iOS bundle identifier', () => {
        const conf = JSON.parse(read(resolve(tauriRoot, 'tauri.conf.json')))

        // `xcodegen` accepts a malformed id at init and only fails at PRODUCT_BUNDLE_IDENTIFIER,
        // so the shape is pinned here and guarded before init in the workflow.
        expect(conf.identifier).toBe('com.kanegrowth.app')
        expect(conf.identifier).not.toContain('_')
        expect(conf.identifier.split('.').length).toBeGreaterThanOrEqual(2)
        expect(conf.identifier).toMatch(/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/)
    })

    it('ignores generated iOS build output without ignoring a future gen/apple commit', () => {
        const lines = read(resolve(tauriRoot, '.gitignore'))
            .split('\n')
            .map((line) => line.trim())

        expect(lines).toContain('gen/apple/build/')
        expect(lines).toContain('gen/apple/Pods/')
        expect(lines).not.toContain('gen/apple/')
        expect(lines).not.toContain('/gen/apple/')
    })

    it('compiles the Android project with a Kotlin plugin new enough for the biometry plugin', () => {
        const gradle = read(resolve(androidRoot, 'build.gradle.kts'))
        const match = /org\.jetbrains\.kotlin:kotlin-gradle-plugin:([0-9.]+)/.exec(gradle)
        expect(match, 'Kotlin Gradle plugin classpath is missing').not.toBeNull()
        expect(match?.[1]).toBe('2.1.20')
    })
})
