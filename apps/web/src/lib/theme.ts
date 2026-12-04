export type AppTheme = 'dark' | 'light'
export type ThemePreference = 'light' | 'dark' | 'system'

export const THEME_STORAGE_KEY = 'kanegrowth_theme'
export const THEME_CHANGE_EVENT = 'kanegrowth:theme-change'

const DARK_THEME_COLOR = '#0e1512'
const LIGHT_THEME_COLOR = '#f7f5ec'

let activeMediaQuery: MediaQueryList | null = null
let activeMediaListener: ((event: MediaQueryListEvent) => void) | null = null

export function isThemePreference(value: unknown): value is ThemePreference {
    return value === 'light' || value === 'dark' || value === 'system'
}

function readStoredThemePreference(): ThemePreference | null {
    if (typeof window === 'undefined') return null
    try {
        const stored = window.localStorage.getItem(THEME_STORAGE_KEY)
        if (isThemePreference(stored)) return stored
    } catch {
        // Ignore restricted storage
    }
    return null
}

function getSystemMediaQuery(): MediaQueryList | null {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
    try {
        return window.matchMedia('(prefers-color-scheme: dark)')
    } catch {
        return null
    }
}

/** Resolve the current OS color scheme. Falls back to dark when matchMedia is unavailable. */
export function resolveSystemTheme(): AppTheme {
    const mediaQuery = getSystemMediaQuery()
    if (!mediaQuery) return 'dark'
    return mediaQuery.matches ? 'dark' : 'light'
}

/**
 * Resolve the stored theme preference.
 * Missing or unknown stored values fall back to 'dark' to preserve current default behaviour.
 */
export function resolveThemePreference(): ThemePreference {
    return readStoredThemePreference() ?? 'dark'
}

function resolveThemeFromPreference(preference: ThemePreference): AppTheme {
    if (preference === 'system') return resolveSystemTheme()
    return preference
}

/** Resolve the active theme from the DOM attribute, persisted preference, or dark default. */
export function resolveCurrentTheme(): AppTheme {
    if (typeof document !== 'undefined') {
        const attr = document.documentElement.getAttribute('data-theme')
        if (attr === 'light' || attr === 'dark') return attr
    }
    const preference = readStoredThemePreference()
    if (preference) return resolveThemeFromPreference(preference)
    return 'dark'
}

function applyResolvedTheme(theme: AppTheme): void {
    if (typeof document === 'undefined') return
    document.documentElement.setAttribute('data-theme', theme)
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) {
        meta.setAttribute('content', theme === 'dark' ? DARK_THEME_COLOR : LIGHT_THEME_COLOR)
    }
}

function persistThemePreference(preference: ThemePreference): void {
    if (typeof window === 'undefined') return
    try {
        window.localStorage.setItem(THEME_STORAGE_KEY, preference)
    } catch {
        // Ignore restricted storage
    }
}

function dispatchThemeChange(theme: AppTheme): void {
    if (typeof window === 'undefined') return
    window.dispatchEvent(new CustomEvent<AppTheme>(THEME_CHANGE_EVENT, { detail: theme }))
}

function detachSystemThemeListener(): void {
    if (activeMediaQuery && activeMediaListener) {
        activeMediaQuery.removeEventListener('change', activeMediaListener)
    }
    activeMediaQuery = null
    activeMediaListener = null
}

function syncSystemTheme(): void {
    // Re-resolve from the live media query; storage preference remains 'system'.
    const resolved = resolveSystemTheme()
    applyResolvedTheme(resolved)
    dispatchThemeChange(resolved)
}

function attachSystemThemeListener(): void {
    const mediaQuery = getSystemMediaQuery()
    if (!mediaQuery) {
        detachSystemThemeListener()
        return
    }
    if (activeMediaQuery === mediaQuery && activeMediaListener) return

    detachSystemThemeListener()
    activeMediaQuery = mediaQuery
    activeMediaListener = () => {
        syncSystemTheme()
    }
    activeMediaQuery.addEventListener('change', activeMediaListener)
}

/**
 * Apply a theme preference: resolve active theme, set data-theme/meta, persist the preference,
 * dispatch the resolved theme change, and manage the live system-theme subscription.
 */
export function applyThemePreference(preference: ThemePreference): AppTheme {
    const resolved = resolveThemeFromPreference(preference)
    applyResolvedTheme(resolved)
    persistThemePreference(preference)
    dispatchThemeChange(resolved)

    if (preference === 'system') {
        attachSystemThemeListener()
    } else {
        detachSystemThemeListener()
    }

    return resolved
}

/** Apply an explicit light/dark theme. Back-compat wrapper around applyThemePreference. */
export function applyTheme(theme: AppTheme): AppTheme {
    return applyThemePreference(theme)
}

/** Initialize theme before first render from persisted preference or default dark theme. */
export function initTheme(): AppTheme {
    const preference = resolveThemePreference()
    const resolved = resolveThemeFromPreference(preference)
    applyResolvedTheme(resolved)

    if (preference === 'system') {
        attachSystemThemeListener()
    } else {
        detachSystemThemeListener()
    }

    return resolved
}
