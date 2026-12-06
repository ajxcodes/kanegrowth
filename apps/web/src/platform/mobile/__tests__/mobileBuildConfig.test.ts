import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * TR-7..TR-9 - pin the mobile build flavours without touching the desktop one. The shipping
 * `mobile` mode mirrors `.env.desktop` and starts empty; only the `mobile-demo` QA flavour seeds.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')

const readSource = (relativePath: string): string =>
    fs.readFileSync(resolve(frontendRoot, relativePath), 'utf8')

const readJson = <T>(relativePath: string): T => JSON.parse(readSource(relativePath)) as T

/** Parse `KEY=value` lines, ignoring comments and blank lines. */
const parseEnv = (relativePath: string): Record<string, string> => {
    const entries = readSource(relativePath)
        .split('\n')
        .filter((line) => /^[A-Z0-9_]+=/.test(line))
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
    return Object.fromEntries(entries)
}

describe('mobile build configuration', () => {
    it('defines the mobile scripts and keeps the desktop build command', () => {
        const pkg = readJson<{ scripts: Record<string, string> }>('package.json')
        const tauri = readJson<{ build: { beforeBuildCommand: string } }>(
            'src-tauri/tauri.conf.json'
        )

        expect(pkg.scripts['build:mobile']).toBe('vite build --mode mobile')
        expect(pkg.scripts['build:mobile:demo']).toBe('vite build --mode mobile-demo')
        // Issue #50: the wrapper derives versionName/versionCode from the root VERSION record
        // while keeping the same public CLI shape (`pnpm --filter kanegrowth-web run tauri:android -- build ...`).
        expect(pkg.scripts['tauri:android']).toBe('node scripts/tauri-android.mjs')
        expect(pkg.scripts['tauri:ios']).toBe('tauri ios')
        expect(tauri.build.beforeBuildCommand).toBe('pnpm --filter kanegrowth-web run build:desktop')
    })

    it('mobile env files mirror the desktop env and only the demo flavour enables standalone seeding', () => {
        const desktop = parseEnv('.env.desktop')
        const mobile = parseEnv('.env.mobile')
        const demo = parseEnv('.env.mobile-demo')

        expect(Object.keys(desktop).length).toBeGreaterThan(0)
        for (const [key, value] of Object.entries(desktop)) {
            expect(mobile[key], `${key} must match .env.desktop`).toBe(value)
        }

        expect(mobile.VITE_STANDALONE_LOCAL).toBeUndefined()
        expect(demo.VITE_STANDALONE_LOCAL).toBe('true')
        expect(demo.VITE_APP_LOCK).toBe('false')
    })

    it('platform configs run the mobile Vite mode and disable updater artifacts', () => {
        const android = readJson<{
            build: { beforeBuildCommand: string }
            bundle: { createUpdaterArtifacts: boolean }
        }>('src-tauri/tauri.android.conf.json')
        const ios = readJson<{
            build: { beforeBuildCommand: string }
            bundle: { createUpdaterArtifacts: boolean }
        }>('src-tauri/tauri.ios.conf.json')
        const demo = readJson<{ build: { beforeBuildCommand: string } }>(
            'src-tauri/tauri.mobile-demo.conf.json'
        )

        for (const config of [android, ios]) {
            expect(config.build.beforeBuildCommand).toBe('pnpm --filter kanegrowth-web run build:mobile')
            expect(config.bundle.createUpdaterArtifacts).toBe(false)
        }
        expect(demo.build.beforeBuildCommand).toBe('pnpm --filter kanegrowth-web run build:mobile:demo')
    })
})
