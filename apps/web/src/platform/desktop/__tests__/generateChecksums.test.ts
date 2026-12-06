import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * TR-26..TR-29 - drive `generate-checksums.mjs` as a CLI so the release workflow's exact
 * invocation is exercised. The fixture lives under the OS temp dir; `CARGO_TARGET_DIR` is used
 * as the target-dir override so no build output is required.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')
const scriptPath = resolve(frontendRoot, 'src-tauri/scripts/generate-checksums.mjs')

const tempDirs: string[] = []

const makeTemp = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'kanegrowth-checksums-'))
    tempDirs.push(dir)
    return dir
}

const writeAsset = (root: string, relativePath: string, contents: string): string => {
    const file = join(root, relativePath)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, contents)
    return file
}

const runCli = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    spawnSync(process.execPath, [scriptPath, ...args], {
        encoding: 'utf8',
        env: { ...process.env, ...env },
    })

afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('generate-checksums.mjs', () => {
    it('hashes installer files by base name in a stable order', () => {
        const target = makeTemp()
        const out = join(makeTemp(), 'SHA256SUMS.txt')
        writeAsset(target, 'release/bundle/deb/charlie.deb', 'charlie')
        writeAsset(target, 'release/bundle/appimage/alpha.AppImage', 'alpha')
        writeAsset(target, 'release/bundle/rpm/bravo.rpm', 'bravo')

        const result = runCli(
            ['--out', out],
            { CARGO_TARGET_DIR: target }
        )

        expect(result.status).toBe(0)
        const lines = result.stdout
            .split('\n')
            .filter((line) => /^[0-9a-f]{64} {2}[^/]+$/.test(line))
        expect(lines).toHaveLength(3)
        expect(lines.map((line) => line.split('  ')[1])).toEqual([
            'alpha.AppImage',
            'bravo.rpm',
            'charlie.deb',
        ])
    })

    it('ignores non-installer files in target bundle mode', () => {
        const target = makeTemp()
        const out = join(makeTemp(), 'SHA256SUMS.txt')
        writeAsset(target, 'release/bundle/deb/KaneGrowth_0.1.0_amd64.deb', 'deb')
        writeAsset(target, 'release/bundle/deb/notes.txt', 'not an installer')

        const result = runCli(['--out', out], { CARGO_TARGET_DIR: target })

        expect(result.status).toBe(0)
        expect(result.stdout).toContain('KaneGrowth_0.1.0_amd64.deb')
        expect(result.stdout).not.toContain('notes.txt')
    })

    it('hashes every release asset except SHA256SUMS.txt in from-dir mode', () => {
        const assets = makeTemp()
        writeAsset(assets, 'KaneGrowth_0.1.0_amd64.deb', 'deb')
        writeAsset(assets, 'KaneGrowth_0.1.0_amd64.deb.sig', 'sig')
        writeAsset(assets, 'latest.json', '{"version":"0.1.0"}')
        writeAsset(assets, 'SHA256SUMS.txt', 'stale')

        const result = runCli(['--from-dir', assets, '--out', join(assets, 'out.txt')])

        expect(result.status).toBe(0)
        expect(result.stdout).toContain('KaneGrowth_0.1.0_amd64.deb')
        expect(result.stdout).toContain('KaneGrowth_0.1.0_amd64.deb.sig')
        expect(result.stdout).toContain('latest.json')
        expect(result.stdout).not.toContain('SHA256SUMS.txt')
    })

    it('returns a failure when no installer bundle can be found', () => {
        const emptyTarget = makeTemp()

        const result = runCli([], { CARGO_TARGET_DIR: emptyTarget })

        expect(result.status).toBe(1)
        expect(result.stderr).toMatch(/no installer artifacts/i)
    })
})
