import { describe, expect, it } from 'vitest'

import {
    collectStrictBlockers,
    detectSigningState,
    renderSigningStatus,
    SECRET_GROUPS,
} from '../../../../src-tauri/scripts/release-signing-status.mjs'

/**
 * TR-8..TR-10 - the release signing detector is the single source for the strict tag policy and
 * for `SIGNING-STATUS.txt`. It must name every missing secret without ever logging a value, and
 * it must tell the three iOS modes apart honestly.
 */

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
})
