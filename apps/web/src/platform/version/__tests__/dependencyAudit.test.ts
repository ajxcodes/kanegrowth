import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { resolvedVersions } from '../../../test/pnpmLockfile'

/**
 * TR-1..TR-4, issue #82 - the dependency audit is a living record. The pnpm lockfile, the Rust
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

interface CargoPackage {
    name: string
    version: string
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
        const lock = read('pnpm-lock.yaml')
        for (const [name, lastVulnerable] of Object.entries(LAST_VULNERABLE)) {
            const versions = resolvedVersions(lock, name)
            expect(versions.length, `pnpm-lock.yaml has no ${name} entry`).toBeGreaterThan(0)
            for (const version of versions) {
                expect(
                    compareVersions(version, lastVulnerable),
                    `${name}@${version} must resolve past ${lastVulnerable}`,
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

describe('Rust advisory remediation (issue #93)', () => {
  function versionsOf(name: string): string[] {
    return cargoPackages.filter((pkg) => pkg.name === name).map((pkg) => pkg.version)
  }

  it('resolves every serde_json, zbus and zvariant copy past the 2026-12 advisories', () => {
    for (const [name, floor] of [
      ['serde_json', '1.0.157'],
      ['zvariant', '5.15.2'],
    ] as const) {
      const versions = versionsOf(name)
      expect(versions.length, `Cargo.lock has no ${name} package`).toBeGreaterThan(0)
      for (const version of versions) {
        expect(
          compareVersions(version, floor),
          `${name}@${version} must resolve past ${floor}`,
        ).toBeGreaterThanOrEqual(0)
      }
    }

    const zbusVersions = versionsOf('zbus')
    expect(zbusVersions.length, 'Cargo.lock has no zbus package').toBeGreaterThan(0)
    for (const version of zbusVersions) {
      const major = Number.parseInt(version.split('.')[0] ?? '0', 10)
      expect(major, `zbus@${version} must be 5.x or 6.x`).toBeGreaterThanOrEqual(5)
      const floor = major >= 6 ? '6.12.0' : '5.19.3'
      expect(
        compareVersions(version, floor),
        `zbus@${version} must resolve past ${floor}`,
      ).toBeGreaterThanOrEqual(0)
    }
  })

  it('replaces the keyring 3 secret-service chain with keyring-core platform stores', () => {
    expect(versionsOf('keyring'), 'the keyring 3 wrapper must be gone').toEqual([])
    expect(versionsOf('keyring-core').length, 'Cargo.lock has no keyring-core package').toBeGreaterThan(
      0,
    )

    const secretServiceVersions = versionsOf('secret-service')
    expect(
      secretServiceVersions.length,
      'Cargo.lock has no secret-service package',
    ).toBeGreaterThan(0)
    for (const version of secretServiceVersions) {
      expect(
        compareVersions(version, '5.0.0'),
        `secret-service@${version} must resolve at 5.0.0 or later`,
      ).toBeGreaterThanOrEqual(0)
    }

    const manifest = read('apps/web/src-tauri/Cargo.toml')
    for (const literal of [
      'keyring-core = "1.1"',
      'apple-native-keyring-store = { version = "1", features = ["protected"] }',
      'zbus-secret-service-keyring-store = { version = "1", features = ["crypto-rust"] }',
    ]) {
      expect(manifest, `Cargo.toml must contain ${literal}`).toContain(literal)
    }

    const selector = read('apps/web/src-tauri/src/secret_store.rs')
    for (const literal of ['keyring_core::Entry', 'apple_native_keyring_store::protected']) {
      expect(selector, `secret_store.rs must contain ${literal}`).toContain(literal)
    }

    const lockfile = read('Cargo.lock')
    for (const store of [
      'apple-native-keyring-store',
      'windows-native-keyring-store',
      'zbus-secret-service-keyring-store',
    ]) {
      expect(lockfile, `Cargo.lock must contain ${store}`).toContain(store)
    }
  })

  it('records the issue #93 Rust advisory remediation in the audit record', () => {
    const auditRecord = read('docs/audits/corvale-base-audit.md')
    for (const marker of [
      'Resolved (2026-12-30, #93)',
      'RUSTSEC-2026-0649',
      'RUSTSEC-2026-0650',
      'RUSTSEC-2026-0659',
      'RUSTSEC-2026-0724',
      'RUSTSEC-2026-0740',
      'RUSTSEC-2026-0741',
      'serde_json 1.0.154 -> 1.0.157',
      'zbus 5.19.0 -> 5.19.2',
      'zvariant 5.15.1 -> 5.15.2',
      'keyring 3.6.3 -> keyring-core 1.1.1',
    ]) {
      expect(auditRecord, `missing audit marker: ${marker}`).toContain(marker)
    }
  })
})

describe('zbus deadlock remediation (issue #95)', () => {
  function versionsOf(name: string): string[] {
    return cargoPackages.filter((pkg) => pkg.name === name).map((pkg) => pkg.version)
  }

  it('resolves every zbus copy past RUSTSEC-2026-0752', () => {
    for (const name of ['zbus', 'zbus_macros'] as const) {
      const versions = versionsOf(name)
      expect(versions.length, `Cargo.lock has no ${name} package`).toBeGreaterThan(0)
      for (const version of versions) {
        const major = Number.parseInt(version.split('.')[0] ?? '0', 10)
        expect(major, `${name}@${version} must be 5.x or 6.x`).toBeGreaterThanOrEqual(5)
        const floor = major >= 6 ? '6.12.0' : '5.19.3'
        expect(
          compareVersions(version, floor),
          `${name}@${version} must resolve past ${floor}`,
        ).toBeGreaterThanOrEqual(0)
      }
    }

    expect(versionsOf('serde_json')).toEqual(['1.0.157'])
    expect(versionsOf('zvariant')).toEqual(['5.15.2'])
    expect(versionsOf('secret-service')).toEqual(['5.2.0'])
    expect(versionsOf('keyring')).toEqual([])
    for (const version of versionsOf('zvariant')) {
      const major = Number.parseInt(version.split('.')[0] ?? '0', 10)
      expect(major, `zvariant@${version} must be 5.x or later`).toBeGreaterThanOrEqual(5)
    }
  })

  it('records the issue #95 RUSTSEC-2026-0752 remediation in the audit record', () => {
    const auditRecord = read('docs/audits/corvale-base-audit.md')
    for (const marker of [
      'Resolved (2027-01-01, #95)',
      'RUSTSEC-2026-0752',
      'zbus 5.19.2 -> 5.19.3',
      'zbus_macros 5.19.2 -> 5.19.3',
    ]) {
      expect(auditRecord, `missing audit marker: ${marker}`).toContain(marker)
    }
  })
})
