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

        expect(lines).toHaveLength(5)
        expect(lines[3]).toMatch(/^android=unsigned reason=ANDROID_KEYSTORE_BASE64/)
        expect(lines[4]).toMatch(/^ios=unavailable reason=IOS_CERTIFICATE/)
    })

    it('iOS reports TestFlight, ad-hoc, or unavailable from the configured secret groups', () => {
        expect(detectSigningState(IOS_SIGNING).ios.mode).toBe('adhoc')
        expect(detectSigningState({ ...IOS_SIGNING, ...APP_STORE_CONNECT }).ios.mode).toBe(
            'testflight'
        )
        expect(detectSigningState({}).ios.mode).toBe('unavailable')
    })

    it('SIGNING-STATUS always carries the five component lines', () => {
        const lines = renderSigningStatus(detectSigningState({})).trimEnd().split('\n')

        expect(lines).toHaveLength(5)
        expect(lines.map((line) => line.split('=')[0])).toEqual([
            'macos',
            'windows',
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

        expect(lines).toHaveLength(5)
        expect(lines[3]).toMatch(/^android=preview-signed reason=ANDROID_KEYSTORE_BASE64/)
        expect(lines[3]).toContain('not for production')
        expect(lines[4]).toMatch(/^ios=unavailable reason=/)
    })
})
