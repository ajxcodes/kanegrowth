import { describe, it, expect } from 'vitest'
import {
    APP_MODE_STORAGE_KEY,
    computeAppModeSnapshot,
    parseStoredAppMode,
    setAppMode,
    clearAppMode,
    getAppModeSnapshot,
} from '../appMode'

describe('appMode resolution', () => {
    it('defaults a fresh Tauri install to local-only mode with a pending first-run choice', () => {
        expect(
            computeAppModeSnapshot({ isTauri: true, standaloneBuild: false, stored: null })
        ).toEqual({ mode: 'local', needsFirstRunChoice: true })
    })

    it('treats the web build as cloud mode regardless of stored state', () => {
        expect(
            computeAppModeSnapshot({ isTauri: false, standaloneBuild: false, stored: 'local' }).mode
        ).toBe('cloud')
    })

    it('honours a persisted local choice without re-asking on the next launch', () => {
        expect(
            computeAppModeSnapshot({ isTauri: true, standaloneBuild: false, stored: 'local' })
        ).toEqual({ mode: 'local', needsFirstRunChoice: false })
    })

    it('ignores an unknown stored mode value and re-offers the first-run choice', () => {
        expect(parseStoredAppMode('locally')).toBeNull()
        expect(
            computeAppModeSnapshot({ isTauri: true, standaloneBuild: false, stored: null })
        ).toEqual({ mode: 'local', needsFirstRunChoice: true })
    })

    it('forces local mode for the standalone demo build on the web', () => {
        expect(
            computeAppModeSnapshot({ isTauri: false, standaloneBuild: true, stored: null })
        ).toEqual({ mode: 'local', needsFirstRunChoice: false })
    })

    it('persists a chosen mode under the documented storage key', () => {
        setAppMode('cloud')
        expect(localStorage.getItem(APP_MODE_STORAGE_KEY)).toBe('cloud')
        expect(getAppModeSnapshot().mode).toBe('cloud')
        clearAppMode()
        expect(localStorage.getItem(APP_MODE_STORAGE_KEY)).toBeNull()
    })
})
