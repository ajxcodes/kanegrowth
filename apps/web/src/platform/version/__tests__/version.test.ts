import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
    applyVersionSync,
    computeVersionDrift,
    parseVersionRecord,
    supportedApiVersions,
} from '../../../../scripts/version.mjs'

/**
 * TR-1 / TR-2 - `VERSION` is the only hand-edited record. Parsing is strict, and every derived
 * consumer is caught by `check` on drift and repaired idempotently by `sync`.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')
const repoRoot = resolve(frontendRoot, '../..')

/** Every file `sync` derives, paired with a mutation that makes it drift from the record. */
const CONSUMERS: Array<{ path: string; mutate: (text: string) => string }> = [
    {
        path: 'package.json',
        mutate: (text) => text.replace('"version": "0.1.0"', '"version": "9.9.9"'),
    },
    {
        path: 'package-lock.json',
        mutate: (text) => text.replace('"version": "0.1.0"', '"version": "9.9.9"'),
    },
    {
        path: 'apps/web/package.json',
        mutate: (text) => text.replace('"version": "0.1.0"', '"version": "9.9.9"'),
    },
    {
        path: 'apps/web/package-lock.json',
        mutate: (text) => text.replace('"version": "0.1.0"', '"version": "9.9.9"'),
    },
    {
        path: 'apps/web/src-tauri/tauri.conf.json',
        mutate: (text) => text.replace('"version": "0.1.0"', '"version": "9.9.9"'),
    },
    {
        path: 'apps/web/src-tauri/Cargo.toml',
        mutate: (text) => text.replace(/(^|\n)\[package\]\n[\s\S]*?version = "[^"]*"/, (match) => match.replace(/version = "[^"]*"/, 'version = "9.9.9"')),
    },
    {
        path: 'crates/kanegrowth-api/Cargo.toml',
        mutate: (text) => text.replace(/(^|\n)\[package\]\n[\s\S]*?version = "[^"]*"/, (match) => match.replace(/version = "[^"]*"/, 'version = "9.9.9"')),
    },
    {
        path: 'Cargo.lock',
        mutate: (text) => text.replace('name = "kanegrowth"\nversion = "0.1.0"', 'name = "kanegrowth"\nversion = "9.9.9"'),
    },
    {
        path: 'apps/web/src-tauri/gen/android/app/build.gradle.kts',
        mutate: (text) => text.replace('tauri.android.versionName", "0.1.0")', 'tauri.android.versionName", "9.9.9")'),
    },
]

const fixtureVersionRecord = 'client=0.1.0\nserver=0.2.0\napi=1\n'

const copyRepoFilesInto = (fixtureRoot: string): void => {
    for (const { path } of CONSUMERS) {
        cpSync(resolve(repoRoot, path), join(fixtureRoot, path), { force: true })
    }
}

const writeFixtureFile = (fixtureRoot: string, path: string, text: string): void => {
    writeFileSync(join(fixtureRoot, path), text, 'utf8')
}

describe('strict VERSION parsing (TR-1)', () => {
    it('parses the three root VERSION keys without accepting another hand-edited field', () => {
        expect(parseVersionRecord('client=0.1.0\nserver=0.2.0\napi=1\n')).toEqual({
            client: '0.1.0',
            server: '0.2.0',
            api: 1,
        })
        // CRLF and blank lines are tolerated.
        expect(parseVersionRecord('client=0.1.0\r\n\r\nserver=0.2.0\r\napi=1\r\n')).toEqual({
            client: '0.1.0',
            server: '0.2.0',
            api: 1,
        })
    })

    it('rejects duplicate, unknown and missing keys', () => {
        expect(() => parseVersionRecord('client=0.1.0\nclient=0.1.1\nserver=0.2.0\napi=1\n')).toThrow(/duplicate/)
        expect(() => parseVersionRecord('client=0.1.0\nserver=0.2.0\napi=1\nrelease=1\n')).toThrow(/unknown/)
        expect(() => parseVersionRecord('client=0.1.0\napi=1\n')).toThrow(/missing/)
        expect(() => parseVersionRecord('server=0.2.0\napi=1\nclient=0.1.0\nbuild=abc\n')).toThrow(/unknown/)
    })

    it('rejects non-clean semver, leading zeros and a non-positive or non-integer api', () => {
        expect(() => parseVersionRecord('client=0.1.0-beta\nserver=0.2.0\napi=1\n')).toThrow(/semver/)
        expect(() => parseVersionRecord('client=0.1.0+debug.abc\nserver=0.2.0\napi=1\n')).toThrow(/semver/)
        expect(() => parseVersionRecord('client=0.01.0\nserver=0.2.0\napi=1\n')).toThrow(/semver/)
        expect(() => parseVersionRecord('client=0.1.0\nserver=0.2.0\napi=0\n')).toThrow(/positive/)
        expect(() => parseVersionRecord('client=0.1.0\nserver=0.2.0\napi=1.5\n')).toThrow(/positive/)
        expect(() => parseVersionRecord('client=0.1.0\nserver=0.2.0\napi=x\n')).toThrow(/positive/)
    })

    it('computes the supported window as the current contract plus at most one predecessor', () => {
        expect(supportedApiVersions(1)).toEqual([1])
        expect(supportedApiVersions(2)).toEqual([1, 2])
        expect(supportedApiVersions(7)).toEqual([6, 7])
    })
})

describe('sync and check cover every derived consumer (TR-2)', () => {
    it('check reports drift for every derived consumer and sync makes the fixture idempotent', () => {
        const fixtureRoot = mkdtempSync(join(tmpdir(), 'kanegrowth-version-fixture-'))
        writeFileSync(join(fixtureRoot, 'VERSION'), fixtureVersionRecord, 'utf8')
        copyRepoFilesInto(fixtureRoot)

        // A stale manifest must be pulled up by sync - neither package manifest may remain at
        // 0.0.0 after the record is applied.
        writeFixtureFile(
            fixtureRoot,
            'apps/web/package.json',
            readFileSync(resolve(repoRoot, 'apps/web/package.json'), 'utf8').replace(
                '"version": "0.1.0"',
                '"version": "0.0.0"',
            ),
        )
        expect(computeVersionDrift(fixtureRoot).map((entry) => entry.path)).toContain(
            'apps/web/package.json',
        )
        applyVersionSync(fixtureRoot)

        expect(JSON.parse(readFileSync(join(fixtureRoot, 'package.json'), 'utf8')).version).toBe('0.1.0')
        expect(JSON.parse(readFileSync(join(fixtureRoot, 'apps/web/package.json'), 'utf8')).version).toBe(
            '0.1.0',
        )
        // The server-only bump propagated to the API manifest and Cargo.lock.
        expect(
            /version = "0.2.0"/.test(readFileSync(join(fixtureRoot, 'crates/kanegrowth-api/Cargo.toml'), 'utf8')),
        ).toBe(true)
        expect(readFileSync(join(fixtureRoot, 'Cargo.lock'), 'utf8')).toMatch(
            /name = "kanegrowth-api"\nversion = "0.2.0"/,
        )
        // Idempotent: a second sync changes nothing.
        expect(applyVersionSync(fixtureRoot)).toEqual([])

        // Every single-file mutation is named by `check` and repaired by `sync`.
        for (const { path, mutate } of CONSUMERS) {
            const canonical = readFileSync(resolve(repoRoot, path), 'utf8')
            writeFixtureFile(fixtureRoot, path, mutate(canonical))
            const drift = computeVersionDrift(fixtureRoot)
            expect(drift.map((entry) => entry.path), `expected drift in ${path}`).toContain(path)
            applyVersionSync(fixtureRoot)
            expect(computeVersionDrift(fixtureRoot), `${path} still drifted after sync`).toEqual([])
        }
    })

    it('the real repository is currently in sync with VERSION', () => {
        expect(computeVersionDrift(repoRoot)).toEqual([])
    })
})
