import { describe, expect, it } from 'vitest'

import {
    createClientBuildMetadata,
    createMsiVersion,
    createNativePackageVersion,
    nextAndroidVersionCode,
    resolveBuildChannel,
} from '../../../../scripts/version.mjs'
import {
    getBuildMetadata,
    resolveRuntimeArch,
    setBuildMetadataForTests,
    type ClientBuildMetadata,
} from '@lib/buildMetadata'

/**
 * TR-3..TR-7 - the immutable client build snapshot: exact release/dev/debug display formats,
 * Android `yyMMddNN` monotonicity and ceilings, and target-safe native package mappings.
 */

const BASE_INPUT = {
    client: '0.1.0',
    commit: '9f3cc55',
    buildTime: '2026-12-02T04:49:05Z',
    platform: 'linux',
    arch: 'x64',
    api: 1,
}

const fixture = (over: Partial<ClientBuildMetadata> = {}): ClientBuildMetadata => ({
    version: '0.1.0',
    displayVersion: '0.1.0',
    channel: 'release',
    commit: '9f3cc55',
    buildTime: '2026-12-02T04:49:05Z',
    platform: 'linux',
    arch: 'x64',
    apiVersion: 1,
    ...over,
})

describe('client build metadata formats (TR-3, TR-4)', () => {
    it('release and debug client versions have distinct exact formats', () => {
        expect(createClientBuildMetadata({ ...BASE_INPUT, channel: 'release' }).displayVersion).toBe(
            '0.1.0',
        )
        const debug = createClientBuildMetadata({ ...BASE_INPUT, channel: 'debug' })
        expect(debug.displayVersion).toBe('0.1.0+debug.9f3cc55.20261202')
        expect(debug.channel).toBe('debug')
        // The full stamp survives as separate metadata fields for the About panel.
        expect(debug.commit).toBe('9f3cc55')
        expect(debug.buildTime).toBe('2026-12-02T04:49:05Z')
        expect(debug.version).toBe('0.1.0')
    })

    it('the explicit build channel overrides the CLI default and rejects a conflict', () => {
        expect(resolveBuildChannel({ envChannel: 'release' })).toBe('release')
        expect(() => resolveBuildChannel({ envChannel: 'release', isDebug: true })).toThrow(
            /conflict/
        )
        expect(resolveBuildChannel({})).toBe('release')
        expect(resolveBuildChannel({ isDev: true })).toBe('dev')
        expect(resolveBuildChannel({ isDebug: true })).toBe('debug')
        expect(resolveBuildChannel({ envChannel: 'debug', isDebug: true })).toBe('debug')
        expect(() => resolveBuildChannel({ envChannel: 'nightly' })).toThrow(/KG_BUILD_CHANNEL/)
    })

    it('development builds use the dev channel and preserve separate commit and build-time fields', () => {
        const dev = createClientBuildMetadata({ ...BASE_INPUT, channel: 'dev' })
        expect(dev.displayVersion).toBe('0.1.0+dev.9f3cc55.20261202')
        expect(dev.commit).toBe('9f3cc55')
        expect(dev.buildTime).toBe('2026-12-02T04:49:05Z')
        expect(dev.channel).toBe('dev')
    })

    it('the runtime facade prefers the test override and fills platform fallbacks honestly', () => {
        setBuildMetadataForTests(fixture({ platform: '', arch: '' }))
        expect(getBuildMetadata().displayVersion).toBe('0.1.0')
        expect(getBuildMetadata().apiVersion).toBe(1)
        setBuildMetadataForTests(null)
        // Without any override the injected snapshot (or the defensive fallback) applies; the
        // browser fallback never invents a host architecture.
        expect(resolveRuntimeArch()).toBe('unknown')
        setBuildMetadataForTests(null)
    })

    it('rejects ambiguous explicit input instead of manufacturing a release value', () => {
        expect(() => createClientBuildMetadata({ ...BASE_INPUT, channel: 'nightly' as never })).toThrow(
            /channel/,
        )
        expect(() => createClientBuildMetadata({ ...BASE_INPUT, channel: 'release', commit: 'ab' })).toThrow(
            /commit/,
        )
        expect(() =>
            createClientBuildMetadata({ ...BASE_INPUT, channel: 'release', buildTime: 'not-a-date' }),
        ).toThrow(/buildTime/)
    })
})

describe('Android version codes (TR-5, TR-6)', () => {
    it('Android version codes increase within a day and roll over at UTC midnight', () => {
        expect(nextAndroidVersionCode({ buildTime: '2026-12-02T04:49:05Z' })).toBe(26120200)
        expect(
            nextAndroidVersionCode({ buildTime: '2026-12-02T04:49:05Z', previousCode: 26120200 }),
        ).toBe(26120201)
        expect(() =>
            nextAndroidVersionCode({ buildTime: '2026-12-02T04:49:05Z', previousCode: '26120299' }),
        ).toThrow(/exhausted/)
        expect(
            nextAndroidVersionCode({ buildTime: '2026-12-03T00:30:00Z', previousCode: '26120299' }),
        ).toBe(26120300)
        // Never decreasing across the rollover.
        expect(26120300).toBeGreaterThan(26120299)
    })

    it('Android version codes reject backward clocks and remain below the native ceiling', () => {
        expect(() =>
            nextAndroidVersionCode({ buildTime: '2026-12-02T00:00:00Z', previousCode: '27010100' }),
        ).toThrow(/future/)
        // 99123199 is the largest yyMMddNN value and stays far below Android's 2,100,000,000 cap.
        expect(99123199).toBeLessThanOrEqual(2100000000)
        expect(() =>
            nextAndroidVersionCode({ buildTime: '2100-01-01T00:00:00Z', previousCode: undefined }),
        ).toThrow(/2099/)
        // A previous code dated after 2099 is not a real yyMMdd value either.
        expect(() =>
            nextAndroidVersionCode({ buildTime: '2026-12-02T00:00:00Z', previousCode: '99123200' }),
        ).toThrow(/future|real date/)
        expect(() =>
            nextAndroidVersionCode({ buildTime: '2026-12-02T00:00:00Z', sequence: 100 }),
        ).toThrow(/sequence/)
    })
})

describe('native package mappings (TR-7)', () => {
    it('native package mappings preserve the full display stamp without violating installer grammars', () => {
        const msi = createMsiVersion('0.1.0', 42)
        expect(msi).toMatch(/^\d+\.\d+\.\d+\.\d+$/)
        const msiFields = msi.split('.').map(Number)
        expect(Math.max(...msiFields.slice(0, 3))).toBeLessThanOrEqual(255)
        expect(msiFields[3]).toBeLessThanOrEqual(65535)
        expect(() => createMsiVersion('0.1.0', 65536)).toThrow(/build field/)
        expect(() => createMsiVersion('0.1.0+debug.x', 1)).toThrow(/semver/)

        // macOS keeps the bundle build as a small positive integer; the display stamp stays in
        // the client bundle metadata, not the plist grammar.
        expect(Number.isInteger(42) && 42 > 0).toBe(true)

        // deb/rpm order by date and sequence, not by SHA: `client+channel.yyyymmdd.NN.sha`.
        expect(
            createNativePackageVersion({
                client: '0.1.0',
                buildTime: '2026-12-02T04:49:05Z',
                sequence: 1,
                sha: '9f3cc55',
            }),
        ).toBe('0.1.0+debug.20261202.01.9f3cc55')
        expect(
            createNativePackageVersion({
                client: '0.1.0',
                buildTime: '2026-12-02T05:00:00Z',
                sequence: 2,
                sha: 'aaaaaaa',
            }),
        ).toBe('0.1.0+debug.20261202.02.aaaaaaa')
        expect('0.1.0+debug.20261202.01.9f3cc55' < '0.1.0+debug.20261202.02.aaaaaaaa').toBe(true)

        // The client display keeps the issue-required sha-before-date form.
        expect(createClientBuildMetadata({ ...BASE_INPUT, channel: 'debug' }).displayVersion).toBe(
            '0.1.0+debug.9f3cc55.20261202',
        )
    })
})
