import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import type { AppTheme } from '@lib/theme'

// V8 - dark color-scheme + themed scrollbars.
//
// The visible outcome (dark native scrollbars, no white flash on load, dark form controls /
// autofill / date pickers) is a browser-paint behaviour that can't run inside this project's
// Vitest + happy-dom harness. It was verified manually against `vite preview`: no white flash on
// first load, thin green-tinted scrollbars in every scroll container, and dark <select> popups
// on Windows/Chromium.
//
// What *can* run here, and is the real regression guard: the static declarations that make the
// above work stay in place and keep their non-obvious constraints (the `@supports not` gate, the
// non-`--color-*` token namespace).

const testDir = dirname(fileURLToPath(import.meta.url))
const projectRoot = resolve(testDir, '..', '..', '..')
const readSource = (relativePath: string): string => readFileSync(resolve(projectRoot, relativePath), 'utf-8')

describe('dark & light color-scheme (V8 + KaneGrowth dual theme)', () => {
    it('declares dark light color scheme via <meta> before any CSS loads', () => {
        const indexHtml = readSource('index.html')
        expect(indexHtml).toContain('<meta name="color-scheme" content="dark light" />')
    })

    it('backs the meta tag up with color-scheme: dark light on :root and defines light theme overrides', () => {
        const indexCss = readSource('src/index.css')
        expect(indexCss).toMatch(/:root[\s\S]*?color-scheme:\s*dark light/)
        expect(indexCss).toContain(':root[data-theme="light"]')
    })
})

describe('themed scrollbars (V8)', () => {
    it('sets the standard scrollbar-width / scrollbar-color on html so every container inherits it', () => {
        const indexCss = readSource('src/index.css')
        expect(indexCss).toMatch(/html\s*\{[^}]*scrollbar-width:\s*thin/)
        expect(indexCss).toMatch(/scrollbar-color:\s*var\(--scrollbar-thumb\)\s+var\(--scrollbar-track\)/)
    })

    it('names the tokens outside the --color-* namespace (Tailwind v4 would emit dead utilities otherwise)', () => {
        const indexCss = readSource('src/index.css')
        expect(indexCss).toContain('--scrollbar-thumb:')
        expect(indexCss).toContain('--scrollbar-track:')
        // No token *declared* in the --color-* namespace (a prose mention of the anti-pattern in a
        // comment is fine - match only an actual `--color-scrollbar…:` custom-property declaration).
        expect(indexCss).not.toMatch(/--color-scrollbar[\w-]*\s*:/)
    })

    it('gates the ::-webkit-scrollbar fallback behind @supports not (scrollbar-width: thin)', () => {
        const indexCss = readSource('src/index.css')
        // Chromium 121+ disables the pseudo-elements once scrollbar-width/-color is set on an
        // element - styling both unconditionally is browser-dependent. Every ::-webkit-scrollbar
        // rule must sit inside the @supports-not block.
        expect(indexCss).toContain('@supports not (scrollbar-width: thin)')

        // Nothing before the first @supports-not block may reference the pseudo-element.
        const [beforeFirstGate] = indexCss.split('@supports not (scrollbar-width: thin)')
        expect(beforeFirstGate).not.toContain('::-webkit-scrollbar')
    })

    it('never uses a `*`-prefixed webkit scrollbar selector (paint hazard on long lists)', () => {
        const indexCss = readSource('src/index.css')
        expect(indexCss).not.toMatch(/\*\s*::-webkit-scrollbar/)
    })

    it('exposes an opt-in .scroll-area class', () => {
        const indexCss = readSource('src/index.css')
        expect(indexCss).toMatch(/\.scroll-area\s*\{[^}]*scrollbar-width:\s*thin/)
    })
})

function createMatchMediaMock(initialMatches: boolean) {
    let matches = initialMatches
    const listeners = new Set<(event: MediaQueryListEvent) => void>()
    const mql = {
        get matches() {
            return matches
        },
        media: '(prefers-color-scheme: dark)',
        addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
            listeners.add(cb)
        },
        removeEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
            listeners.delete(cb)
        },
        dispatchChange(nextMatches: boolean) {
            matches = nextMatches
            const event = { matches: nextMatches, media: '(prefers-color-scheme: dark)' } as MediaQueryListEvent
            listeners.forEach((cb) => cb(event))
        },
    }
    return mql
}

describe('theme persistence (KaneGrowth)', () => {
    it('persists and restores KaneGrowth theme preference via initTheme and applyTheme', async () => {
        const { applyTheme, initTheme, THEME_STORAGE_KEY } = await import('@lib/theme')
        document.documentElement.removeAttribute('data-theme')
        localStorage.clear()

        applyTheme('light')
        expect(document.documentElement.getAttribute('data-theme')).toBe('light')
        expect(THEME_STORAGE_KEY).toBe('kanegrowth_theme')
        expect(localStorage.getItem('kanegrowth_theme')).toBe('light')

        document.documentElement.removeAttribute('data-theme')
        expect(initTheme()).toBe('light')
        expect(document.documentElement.getAttribute('data-theme')).toBe('light')

        localStorage.clear()
        document.documentElement.removeAttribute('data-theme')
    })

    it('treats unknown stored theme value as dark default', async () => {
        const { initTheme, resolveThemePreference, THEME_STORAGE_KEY } = await import('@lib/theme')
        localStorage.clear()
        document.documentElement.removeAttribute('data-theme')
        localStorage.setItem(THEME_STORAGE_KEY, 'blue')

        expect(resolveThemePreference()).toBe('dark')
        expect(initTheme()).toBe('dark')
        expect(document.documentElement.getAttribute('data-theme')).toBe('dark')

        localStorage.clear()
        document.documentElement.removeAttribute('data-theme')
    })

    it('resolves system preference from matchMedia and follows live OS changes', async () => {
        const { applyThemePreference, initTheme, THEME_CHANGE_EVENT, THEME_STORAGE_KEY } = await import('@lib/theme')
        localStorage.clear()
        document.documentElement.removeAttribute('data-theme')

        const mql = createMatchMediaMock(true)
        const originalMatchMedia = window.matchMedia
        window.matchMedia = vi.fn().mockReturnValue(mql as unknown as MediaQueryList)

        localStorage.setItem(THEME_STORAGE_KEY, 'system')
        expect(initTheme()).toBe('dark')
        expect(document.documentElement.getAttribute('data-theme')).toBe('dark')

        const events: Array<AppTheme | undefined> = []
        const onChange = (event: Event) => {
            events.push((event as CustomEvent<AppTheme>).detail)
        }
        window.addEventListener(THEME_CHANGE_EVENT, onChange)

        mql.dispatchChange(false)

        expect(document.documentElement.getAttribute('data-theme')).toBe('light')
        expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('system')
        expect(events).toContain('light')

        window.removeEventListener(THEME_CHANGE_EVENT, onChange)
        // cleanup subscription
        applyThemePreference('dark')
        window.matchMedia = originalMatchMedia
        localStorage.clear()
        document.documentElement.removeAttribute('data-theme')
    })

    it('explicit light/dark preference overrides system and stops following OS changes', async () => {
        const { applyThemePreference, THEME_STORAGE_KEY } = await import('@lib/theme')
        localStorage.clear()
        document.documentElement.removeAttribute('data-theme')

        const mql = createMatchMediaMock(true)
        const originalMatchMedia = window.matchMedia
        window.matchMedia = vi.fn().mockReturnValue(mql as unknown as MediaQueryList)

        applyThemePreference('system')
        expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
        expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('system')

        applyThemePreference('light')
        expect(document.documentElement.getAttribute('data-theme')).toBe('light')
        expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')

        mql.dispatchChange(false)
        expect(document.documentElement.getAttribute('data-theme')).toBe('light')

        window.matchMedia = originalMatchMedia
        localStorage.clear()
        document.documentElement.removeAttribute('data-theme')
    })
})
