import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * Regression guard for `apps/web/scripts/build-android-debug.sh`: with `set -euo pipefail` an
 * unchecked failing `find` inside `newest_dir` aborted the script before its named `fail` message
 * could print, so a host with an SDK but no NDK/build-tools exited 1 silently.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')
const script = resolve(frontendRoot, 'scripts/build-android-debug.sh')

const tempDirs: string[] = []

const makeTempDir = (): string => {
    const dir = fs.mkdtempSync(join(os.tmpdir(), 'kanegrowth-android-script-'))
    tempDirs.push(dir)
    return dir
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

/** Stub `cargo`/`rustup` so the script reaches the Android SDK checks on any host. */
const stubToolchain = (): { home: string; path: string } => {
    const home = makeTempDir()
    const bin = join(home, 'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(join(bin, 'cargo'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    fs.writeFileSync(join(bin, 'rustup'), '#!/bin/sh\necho aarch64-linux-android\n', {
        mode: 0o755,
    })
    return { home, path: `${bin}:${process.env.PATH ?? ''}` }
}

const runScript = (env: Record<string, string | undefined>, ...args: string[]) =>
    spawnSync('bash', [script, ...args], { encoding: 'utf8', env })

describe('build-android-debug.sh prerequisite failures', () => {
    it('names the missing NDK when the SDK exists without ndk/', () => {
        const sdk = makeTempDir()
        const { home, path } = stubToolchain()

        const result = runScript({ ...process.env, HOME: home, PATH: path, ANDROID_HOME: sdk })

        expect(result.status).not.toBe(0)
        expect(result.stderr).toContain(`no Android NDK under ${sdk}/ndk`)
    })

    it('names the missing build-tools when ndk/ is installed but build-tools/ is not', () => {
        const sdk = makeTempDir()
        fs.mkdirSync(join(sdk, 'ndk', '27.0.12077973'), { recursive: true })
        const { home, path } = stubToolchain()

        const result = runScript({ ...process.env, HOME: home, PATH: path, ANDROID_HOME: sdk })

        expect(result.status).not.toBe(0)
        expect(result.stderr).toContain(`no Android build-tools under ${sdk}/build-tools`)
    })
})

describe('build-android-debug.sh ABI selection', () => {
    it('names the missing Rust target for the requested ABI', () => {
        const { home, path } = stubToolchain()

        const result = runScript({ ...process.env, HOME: home, PATH: path }, 'x86_64')

        expect(result.status).not.toBe(0)
        expect(result.stderr).toContain('missing Rust target x86_64-linux-android')
    })
})
