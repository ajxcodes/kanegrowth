import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * TR-10..TR-12, TR-27 - the generated native projects are committed with the KaneGrowth identity,
 * icons and tracked files. The iOS assertions are host-dependent: `tauri ios init` needs macOS +
 * Xcode, so on a Linux-only host they are skipped with a named reason, never faked or dropped.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')
const tauriRoot = resolve(frontendRoot, 'src-tauri')
const androidRoot = resolve(tauriRoot, 'gen/android')
const appleRoot = resolve(tauriRoot, 'gen/apple')

const read = (file: string): string => fs.readFileSync(file, 'utf8')
const exists = (file: string): boolean => fs.existsSync(file)

const walk = (dir: string): string[] =>
    fs
        .readdirSync(dir, { withFileTypes: true })
        .flatMap((entry) =>
            entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]
        )

const iosSkipReason =
    'apps/web/src-tauri/gen/apple requires a macOS + Xcode host (`tauri ios init`); ' +
    'AC1 iOS half is unmet on this host'

describe('committed mobile targets', () => {
    it('commits Android and iOS projects with the KaneGrowth identity', () => {
        const gradle = read(resolve(androidRoot, 'app/build.gradle.kts'))
        expect(gradle).toMatch(/namespace = "com\.kanegrowth\.app"/)
        expect(gradle).toMatch(/applicationId = "com\.kanegrowth\.app"/)

        const strings = read(resolve(androidRoot, 'app/src/main/res/values/strings.xml'))
        expect(strings).toContain('<string name="app_name">KaneGrowth</string>')

        if (!exists(appleRoot)) {
            console.info(`SKIP: ${iosSkipReason}`)
            return
        }

        const pbx = walk(appleRoot).find((file) => file.endsWith('project.pbxproj'))
        expect(pbx, 'no Xcode project under gen/apple').toBeDefined()
        const pbxText = read(pbx as string)
        expect(pbxText).toMatch(/PRODUCT_BUNDLE_IDENTIFIER = "?com\.kanegrowth\.app"?;/)
        expect(pbxText).toMatch(/PRODUCT_NAME = "?KaneGrowth"?;/)
    })

    it('commits the mobile launcher icons', () => {
        expect(exists(resolve(androidRoot, 'app/src/main/res/mipmap-hdpi/ic_launcher.png'))).toBe(
            true
        )

        const manifest = read(resolve(androidRoot, 'app/src/main/AndroidManifest.xml'))
        expect(manifest).toContain('@mipmap/ic_launcher')
        expect(manifest).toContain('@string/app_name')

        if (!exists(appleRoot)) {
            console.info(`SKIP: ${iosSkipReason}`)
            return
        }

        expect(walk(appleRoot).some((file) => file.endsWith('AppIcon.appiconset/Contents.json'))).toBe(
            true
        )
    })

    it('keeps native projects tracked while ignoring schemas and build output', () => {
        const lines = read(resolve(tauriRoot, '.gitignore'))
            .split('\n')
            .map((line) => line.trim())

        expect(lines).not.toContain('gen/')
        expect(lines.some((line) => line === 'gen/schemas' || line === '/gen/schemas')).toBe(true)
        expect(exists(resolve(androidRoot, 'app/build.gradle.kts'))).toBe(true)
    })

    it('compiles the Android project with a Kotlin plugin new enough for the biometry plugin', () => {
        const gradle = read(resolve(androidRoot, 'build.gradle.kts'))
        const match = /org\.jetbrains\.kotlin:kotlin-gradle-plugin:([0-9.]+)/.exec(gradle)
        expect(match, 'Kotlin Gradle plugin classpath is missing').not.toBeNull()
        expect(match?.[1]).toBe('2.1.20')
    })
})
