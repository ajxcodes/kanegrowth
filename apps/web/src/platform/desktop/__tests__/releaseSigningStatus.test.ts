import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
    classifySigningPolicy,
    collectStrictBlockers,
    detectSigningState,
    main,
    renderSigningStatus,
    SECRET_GROUPS,
} from '../../../../src-tauri/scripts/release-signing-status.mjs'

/**
 * TR-8..TR-10 - the release signing detector is the single source for the strict tag policy and
 * for `SIGNING-STATUS.txt`. It must name every missing secret without ever logging a value, and
 * it must tell the three iOS modes apart honestly.
 */

const tempDirs: string[] = []

const makeTemp = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanegrowth-signing-status-'))
    tempDirs.push(dir)
    return dir
}

afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

const STRICT_MISSING = [
    'APPLE_CERTIFICATE',
    'APPLE_CERTIFICATE_PASSWORD',
    'APPLE_SIGNING_IDENTITY',
    'APPLE_ID',
    'APPLE_PASSWORD',
    'APPLE_TEAM_ID',
    'WINDOWS_CERTIFICATE',
    'WINDOWS_CERTIFICATE_PASSWORD',
    'ANDROID_KEYSTORE_BASE64',
    'ANDROID_KEYSTORE_PASSWORD',
    'ANDROID_KEY_ALIAS',
    'ANDROID_KEY_PASSWORD',
]

const IOS_SIGNING = {
    IOS_CERTIFICATE: 'certificate',
    IOS_CERTIFICATE_PASSWORD: 'certificate-password',
    IOS_MOBILE_PROVISION: 'profile',
}

const APP_STORE_CONNECT = {
    APPLE_API_KEY_ID: 'key-id',
    APPLE_API_ISSUER_ID: 'issuer-id',
    APPLE_API_PRIVATE_KEY: 'private-key',
}

const fullySigned = (): Record<string, string> => {
    const env: Record<string, string> = {}
    for (const group of ['macos', 'windows', 'android'] as const) {
        for (const name of SECRET_GROUPS[group]) env[name] = `${name}-value`
    }
    return env
}

/** A complete secret set for exactly the named groups, so the rest stay missing. */
const signedGroups = (
    ...groups: Array<'macos' | 'windows' | 'android'>
): Record<string, string> => {
    const env: Record<string, string> = {}
    for (const group of groups) {
        for (const name of SECRET_GROUPS[group]) env[name] = `${name}-value`
    }
    return env
}

describe('release signing status', () => {
    it('strict tagged releases name every missing signing secret', () => {
        expect(collectStrictBlockers(detectSigningState({}))).toEqual(STRICT_MISSING)
    })

    it('allow_unsigned previews proceed with an honest status for every component', () => {
        const lines = renderSigningStatus(detectSigningState({})).trimEnd().split('\n')

        expect(lines).toHaveLength(6)
        expect(lines[4]).toMatch(/^android=unsigned reason=ANDROID_KEYSTORE_BASE64/)
        expect(lines[5]).toMatch(/^ios=unavailable reason=IOS_CERTIFICATE/)
    })

    it('iOS reports TestFlight, ad-hoc, or unavailable from the configured secret groups', () => {
        expect(detectSigningState(IOS_SIGNING).ios.mode).toBe('adhoc')
        expect(detectSigningState({ ...IOS_SIGNING, ...APP_STORE_CONNECT }).ios.mode).toBe(
            'testflight'
        )
        expect(detectSigningState({}).ios.mode).toBe('unavailable')
    })

    it('SIGNING-STATUS carries the six component lines in order', () => {
        const lines = renderSigningStatus(detectSigningState({})).trimEnd().split('\n')

        expect(lines).toHaveLength(6)
        expect(lines.map((line) => line.split('=')[0])).toEqual([
            'macos',
            'windows',
            'linux',
            'updater',
            'android',
            'ios',
        ])
        for (const line of lines) {
            if (line.includes('=unsigned') || line.includes('=unavailable')) {
                expect(line).toContain('reason=')
            }
        }
    })

    it('windows reports whether SignPath or the pfx certificate signs the build', () => {
        const signpath = {
            SIGNPATH_API_TOKEN: 'token',
            SIGNPATH_ORGANIZATION_ID: 'organization',
            SIGNPATH_PROJECT_SLUG: 'project',
            SIGNPATH_SIGNING_POLICY_SLUG: 'policy',
        }
        const pfx = {
            WINDOWS_CERTIFICATE: 'certificate',
            WINDOWS_CERTIFICATE_PASSWORD: 'password',
        }
        const windowsLine = (env: Record<string, string>) =>
            renderSigningStatus(detectSigningState(env))
                .trimEnd()
                .split('\n')
                .find((line) => line.startsWith('windows='))

        expect(windowsLine(signpath)).toBe('windows=signed provider=signpath')
        expect(windowsLine(pfx)).toBe('windows=signed provider=pfx')
        expect(windowsLine({ ...signpath, ...pfx })).toBe('windows=signed provider=signpath')
    })

    it('a partially configured SignPath group is blocked even with allow-unsigned', () => {
        const partial = detectSigningState({ SIGNPATH_API_TOKEN: 'x' })

        expect(classifySigningPolicy(partial, { allowUnsigned: true }).mode).toBe('blocked')
    })

    it('Linux signing is optional and never a strict blocker', () => {
        const state = detectSigningState({ LINUX_GPG_PRIVATE_KEY: 'x' })

        expect(collectStrictBlockers(state)).not.toContain('LINUX_GPG_PRIVATE_KEY')
        const linuxLine = renderSigningStatus(state)
            .trimEnd()
            .split('\n')
            .find((line) => line.startsWith('linux='))
        expect(linuxLine?.startsWith('linux=signed')).toBe(true)
    })

    it('the strict detector never requires the updater or iOS secrets', () => {
        const state = detectSigningState(fullySigned())

        expect(collectStrictBlockers(state)).toEqual([])
        expect(state.updater.ok).toBe(false)
        expect(state.ios.mode).toBe('unavailable')
    })

    it('auto-selects a preview only when no required signing group is configured', () => {
        const clean = classifySigningPolicy(detectSigningState({}))
        expect(clean.mode).toBe('preview')
        expect(clean.strict).toBe(false)

        expect(classifySigningPolicy(detectSigningState(signedGroups('macos'))).mode).toBe(
            'blocked'
        )

        const signed = classifySigningPolicy(detectSigningState(fullySigned()))
        expect(signed.mode).toBe('signed')
        expect(signed.strict).toBe(true)
    })

    it('treats a partially configured signing group as a hard failure even with allow-unsigned', () => {
        const partial = detectSigningState({ ANDROID_KEYSTORE_BASE64: 'x' })

        expect(classifySigningPolicy(partial).mode).toBe('blocked')
        expect(classifySigningPolicy(partial, { allowUnsigned: true }).mode).toBe('blocked')
    })

    it('require-signed blocks and allow-unsigned previews once a group is fully configured', () => {
        expect(classifySigningPolicy(detectSigningState({}), { requireSigned: true }).mode).toBe(
            'blocked'
        )

        const macosOnly = detectSigningState(signedGroups('macos'))
        expect(classifySigningPolicy(macosOnly).mode).toBe('blocked')
        expect(classifySigningPolicy(macosOnly, { allowUnsigned: true }).mode).toBe('preview')
    })

    it('detect writes the signing mode next to the component outputs', () => {
        const dir = makeTemp()
        const out = path.join(dir, 'github-output.txt')
        const strictOut = path.join(dir, 'strict-output.txt')
        vi.spyOn(console, 'log').mockImplementation(() => {})
        vi.spyOn(console, 'error').mockImplementation(() => {})

        expect(main(['detect', '--github-output', out], {})).toBe(0)
        const preview = fs.readFileSync(out, 'utf8')
        expect(preview).toContain('signing_mode=preview')
        expect(preview).toContain('strict=false')

        expect(main(['detect', '--require-signed', '--github-output', strictOut], {})).toBe(1)
        expect(fs.existsSync(strictOut)).toBe(false)
    })

    it('renders Android as preview-signed in preview mode', () => {
        const lines = renderSigningStatus(detectSigningState({}), { preview: true })
            .trimEnd()
            .split('\n')

        expect(lines).toHaveLength(6)
        expect(lines[4]).toMatch(/^android=preview-signed reason=ANDROID_KEYSTORE_BASE64/)
        expect(lines[4]).toContain('not for production')
        expect(lines[5]).toMatch(/^ios=unavailable reason=/)
    })

    it('Android signing alone selects a signed strict release', () => {
        expect(classifySigningPolicy(detectSigningState(signedGroups('android')))).toMatchObject({
            mode: 'signed',
            strict: true,
            blockers: [],
        })
    })

    it('Android-signed status keeps honest unsigned macOS and Windows lines', () => {
        const lines = renderSigningStatus(detectSigningState(signedGroups('android')))
            .trimEnd()
            .split('\n')

        expect(lines).toHaveLength(6)
        expect(lines[0]).toMatch(/^macos=unsigned reason=APPLE_CERTIFICATE/)
        expect(lines[1]).toMatch(/^windows=unsigned reason=WINDOWS_CERTIFICATE/)
        expect(lines[4]).toBe('android=signed')
    })

    it('partial macOS and Windows groups stay blocked with allow-unsigned', () => {
        expect(
            classifySigningPolicy(detectSigningState({ APPLE_CERTIFICATE: 'x' }), {
                allowUnsigned: true,
            }).mode
        ).toBe('blocked')
        expect(
            classifySigningPolicy(detectSigningState({ WINDOWS_CERTIFICATE: 'x' }), {
                allowUnsigned: true,
            }).mode
        ).toBe('blocked')
    })

    it('require-signed still demands macOS, Windows and Android signing', () => {
        expect(
            classifySigningPolicy(detectSigningState(signedGroups('android')), {
                requireSigned: true,
            }).mode
        ).toBe('blocked')
        expect(
            classifySigningPolicy(detectSigningState(signedGroups('macos', 'android')), {
                requireSigned: true,
            }).mode
        ).toBe('blocked')
        expect(
            classifySigningPolicy(detectSigningState(fullySigned()), { requireSigned: true })
        ).toMatchObject({ mode: 'signed', strict: true })
    })

    it('detect reports strict Android release without macOS or Windows', () => {
        const dir = makeTemp()
        const out = path.join(dir, 'github-output.txt')
        vi.spyOn(console, 'log').mockImplementation(() => {})
        vi.spyOn(console, 'error').mockImplementation(() => {})

        expect(main(['detect', '--github-output', out], signedGroups('android'))).toBe(0)
        const output = fs.readFileSync(out, 'utf8')
        for (const expected of [
            'signing_mode=signed',
            'strict=true',
            'android_signed=true',
            'macos_signed=false',
            'windows_signed=false',
        ]) {
            expect(output).toContain(expected)
        }
    })
})
