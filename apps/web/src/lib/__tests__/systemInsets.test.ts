import { afterEach, describe, expect, it, vi } from 'vitest'
import {
    SYSTEM_INSET_CSS_VARS,
    applySystemInsets,
    installSystemInsetsBridge,
    normalizeSystemInsets,
    syncSystemInsets,
    systemInsetsToCssVars,
} from '../systemInsets'

/**
 * TR-4..TR-13, TR-23 - the inset seam. Every case writes to the real `document.documentElement`,
 * so the four properties are removed after each test and cannot leak into the next one.
 */

afterEach(() => {
    for (const property of SYSTEM_INSET_CSS_VARS) {
        document.documentElement.style.removeProperty(property)
    }
})

/** Minimal `Window` stand-in: real document, real listener dispatch, opt-in native bridge. */
const makeFakeWindow = (getSystemInsets?: () => string): Window => {
    const listeners = new Map<string, EventListener[]>()
    const fakeWindow = {
        document,
        addEventListener: vi.fn((type: string, listener: EventListener) => {
            listeners.set(type, [...(listeners.get(type) ?? []), listener])
        }),
        removeEventListener: vi.fn(),
        dispatchEvent: (event: Event): boolean => {
            for (const listener of listeners.get(event.type) ?? []) listener(event)
            return true
        },
    } as unknown as Window
    if (getSystemInsets) fakeWindow.KaneGrowthInsets = { getSystemInsets }
    return fakeWindow
}

describe('system inset seam', () => {
    it('keeps four measured insets and defaults every missing side to zero', () => {
        expect(normalizeSystemInsets({ top: 24, right: 0, bottom: 48, left: 0 })).toEqual({
            top: 24,
            right: 0,
            bottom: 48,
            left: 0,
        })
        expect(normalizeSystemInsets(undefined)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 })
    })

    it('clamps negative, fractional and non-finite values so padding can never grow backwards', () => {
        expect(
            normalizeSystemInsets({
                top: -20,
                right: 12.6,
                bottom: Number.NaN,
                left: Number.POSITIVE_INFINITY,
            })
        ).toEqual({ top: 0, right: 13, bottom: 0, left: 0 })
    })

    it('maps zero insets to 0px so an inset-free host adds no padding', () => {
        expect(systemInsetsToCssVars(null)).toEqual({
            '--kg-inset-top': '0px',
            '--kg-inset-right': '0px',
            '--kg-inset-bottom': '0px',
            '--kg-inset-left': '0px',
        })
    })

    it('maps measured insets to px strings', () => {
        expect(systemInsetsToCssVars({ top: 24, right: 0, bottom: 48, left: 6 })).toEqual({
            '--kg-inset-top': '24px',
            '--kg-inset-right': '0px',
            '--kg-inset-bottom': '48px',
            '--kg-inset-left': '6px',
        })
    })

    it('writes the four custom properties on the element it is given', () => {
        const element = document.createElement('div')

        applySystemInsets({ top: 12, right: 0, bottom: 48, left: 0 }, element)

        expect(element.style.getPropertyValue('--kg-inset-top')).toBe('12px')
        expect(element.style.getPropertyValue('--kg-inset-bottom')).toBe('48px')
    })

    it('writes nothing when there is no element to write to', () => {
        expect(applySystemInsets({ top: 12 }, null)).toEqual({
            top: 12,
            right: 0,
            bottom: 0,
            left: 0,
        })
        expect(document.documentElement.style.getPropertyValue('--kg-inset-top')).toBe('')
    })

    it('leaves the css variables untouched when no native bridge exists', () => {
        expect(syncSystemInsets(makeFakeWindow())).toBeNull()
        expect(document.documentElement.style.getPropertyValue('--kg-inset-top')).toBe('')
    })

    it('applies the values the android shell exposes through its javascript interface', () => {
        const fakeWindow = makeFakeWindow(() => '{"top":24,"right":0,"bottom":48,"left":0}')

        expect(syncSystemInsets(fakeWindow)).toEqual({ top: 24, right: 0, bottom: 48, left: 0 })
        expect(document.documentElement.style.getPropertyValue('--kg-inset-top')).toBe('24px')
    })

    it('ignores a malformed native payload instead of throwing', () => {
        expect(syncSystemInsets(makeFakeWindow(() => 'not json'))).toBeNull()
    })

    it('exposes a bridge the native push writes through and subscribes once', () => {
        const fakeWindow = makeFakeWindow()

        installSystemInsetsBridge(fakeWindow)
        installSystemInsetsBridge(fakeWindow)
        fakeWindow.__kgApplyInsets?.({ top: 24 })

        expect(fakeWindow.addEventListener).toHaveBeenCalledTimes(2)
        expect(document.documentElement.style.getPropertyValue('--kg-inset-top')).toBe('24px')
    })

    it('keeps a desktop window inset-free when it resizes without a native interface', () => {
        const desktopWindow = makeFakeWindow()

        installSystemInsetsBridge(desktopWindow)
        desktopWindow.dispatchEvent(new Event('resize'))

        expect(syncSystemInsets(desktopWindow)).toBeNull()
        expect(document.documentElement.style.getPropertyValue('--kg-inset-top')).toBe('')
    })
})
