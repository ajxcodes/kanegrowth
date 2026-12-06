import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * TR-1..TR-4, issue #82 - the dependency audit is a living record. The web lockfile, the Rust
 * lockfile and the audit document must agree with each other, so a stale lockfile or a missing
 * accepted-risk note fails the unit suite instead of waiting for the next manual audit.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')
const repoRoot = resolve(frontendRoot, '../..')

const read = (relativePath: string): string => readFileSync(resolve(repoRoot, relativePath), 'utf8')

/** Numeric dot-segment comparison: `1.10.0` is greater than `1.9.9` (unlike string ordering). */
const compareVersions = (left: string, right: string): number => {
    const a = left.split('.').map((segment) => Number.parseInt(segment, 10) || 0)
    const b = right.split('.').map((segment) => Number.parseInt(segment, 10) || 0)
    for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
        const diff = (a[i] ?? 0) - (b[i] ?? 0)
        if (diff !== 0) return diff
    }
    return 0
}

/**
 * TR-1 - the last vulnerable version npm reported for each advisory before the refresh. Every
 * resolved copy of the package must be strictly past that floor.
 */
const LAST_VULNERABLE: Record<string, string> = {
    axios: '1.19.0',
    'follow-redirects': '1.16.1',
    'react-router': '7.18.4',
    'react-router-dom': '7.18.3',
    'source-map-js': '1.2.1',
    terser: '5.51.2',
    vite: '6.4.3',
}

interface LockfilePackage {
    version?: string
}

interface CargoPackage {
    name: string
    version: string
}

const webLock = JSON.parse(read('apps/web/package-lock.json')) as {
    packages: Record<string, LockfilePackage | undefined>
}

const cargoPackages: CargoPackage[] = read('Cargo.lock')
    .split('[[package]]')
    .slice(1)
    .map((block) => ({
        name: block.match(/^name = "([^"]+)"/m)?.[1] ?? '',
        version: block.match(/^version = "([^"]+)"/m)?.[1] ?? '',
    }))

describe('production dependency audit record (issue #82)', () => {
    it('resolves every production web dependency past its recorded advisory range', () => {
        for (const [name, lastVulnerable] of Object.entries(LAST_VULNERABLE)) {
            const entries = Object.entries(webLock.packages).filter(
                ([path]) =>
                    path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`),
            )
            expect(
                entries.length,
                `apps/web/package-lock.json has no node_modules/${name} entry`,
            ).toBeGreaterThan(0)
            for (const [path, entry] of entries) {
                expect(entry, `${path} has no resolved version`).toBeDefined()
                expect(
                    compareVersions(entry?.version ?? '0.0.0', lastVulnerable),
                    `${path} must resolve past ${lastVulnerable} but is ${entry?.version}`,
                ).toBeGreaterThan(0)
            }
        }
    })

    /**
     * TR-2 - CVE-2026-119375 is fixed in libsqlite3-sys 0.40, which pins sqlcipher-src 420.
     * Every resolved entry must be past the advisory, not merely the first one.
     */
    it('resolves the Rust SQLite bindings past the CVE-2026-119375 advisories', () => {
        const bindings = cargoPackages.filter((pkg) => pkg.name === 'libsqlite3-sys')
        expect(bindings.length, 'Cargo.lock has no libsqlite3-sys package').toBeGreaterThan(0)
        for (const pkg of bindings) {
            expect(
                compareVersions(pkg.version, '0.40.0'),
                `libsqlite3-sys ${pkg.version} is still inside the advisory range`,
            ).toBeGreaterThanOrEqual(0)
        }

        const sqlcipher = cargoPackages.filter((pkg) => pkg.name === 'sqlcipher-src')
        expect(sqlcipher.length, 'Cargo.lock has no sqlcipher-src package').toBeGreaterThan(0)
        for (const pkg of sqlcipher) {
            const major = Number.parseInt(pkg.version.split('.')[0] ?? '0', 10)
            expect(
                major,
                `sqlcipher-src ${pkg.version} is still inside the advisory range`,
            ).toBeGreaterThanOrEqual(420)
        }
    })

    it('records every container image used by the Dockerfile and compose stack', () => {
        const dockerfile = read('Dockerfile')
        const compose = read('docker-compose.yml')
        const auditRecord = read('docs/audits/corvale-base-audit.md')
        const images = [
            ...[...dockerfile.matchAll(/^FROM\s+(\S+)/gm)].map((match) => match[1] ?? ''),
            ...[...compose.matchAll(/^\s+image:\s+(\S+)/gm)].map((match) => match[1] ?? ''),
        ]
        expect(images.length, 'no container images were discovered').toBeGreaterThan(0)
        for (const image of images) {
            expect(
                auditRecord,
                `docs/audits/corvale-base-audit.md must inventory ${image}`,
            ).toContain(image)
        }
    })

    it('records the audit outcome and the accepted risks', () => {
        const auditRecord = read('docs/audits/corvale-base-audit.md')
        for (const marker of [
            'Resolved (2026-12-06, #82)',
            'Accepted risk (dev-only)',
            'Accepted risk (images)',
            'RUSTSEC-2026-0459',
            'RUSTSEC-2026-0502',
            'libsqlite3-sys',
            'sqlcipher-src',
        ]) {
            expect(auditRecord, `missing audit marker: ${marker}`).toContain(marker)
        }
    })
})
