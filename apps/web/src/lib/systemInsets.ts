/**
 * System-inset seam (issue #48).
 *
 * The Android shell measures the window insets the OS draws over the app (status bar, navigation
 * bar, display cutout) and publishes them as four CSS-pixel numbers. This module is the single
 * writer of the `--kg-inset-*` custom properties the stylesheet reads; nothing else may write
 * them, and `index.css` is the only place that reads `env(safe-area-inset-*)`, through the
 * `--kg-safe-*` composition. With no native bridge (browser, desktop, iOS today) every variable
 * stays `0px`, so the layout is identical to the one without this module.
 */

export type SystemInsets = { top: number; right: number; bottom: number; left: number }

export const NO_SYSTEM_INSETS: SystemInsets = {
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
}

export const SYSTEM_INSET_CSS_VARS = [
    '--kg-inset-top',
    '--kg-inset-right',
    '--kg-inset-bottom',
    '--kg-inset-left',
] as const

type InsetsSide = keyof SystemInsets

const SIDES: readonly InsetsSide[] = ['top', 'right', 'bottom', 'left']

declare global {
    interface Window {
        /** Installed natively by `MainActivity`; absent in browsers and desktop shells. */
        KaneGrowthInsets?: { getSystemInsets?: () => string }
        /** Native push entry point, installed by {@link installSystemInsetsBridge}. */
        __kgApplyInsets?: (raw: unknown) => void
        /** Idempotency marker for {@link installSystemInsetsBridge}. */
        __kgInsetsBridgeInstalled?: boolean
    }
}

/** Finite numbers only, rounded to CSS pixels and never negative. Everything else is `0`. */
const toInset = (value: unknown): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 0
    return Math.max(0, Math.round(value))
}

/** Normalises any native payload into four non-negative CSS-pixel insets. */
export function normalizeSystemInsets(raw: unknown): SystemInsets {
    if (typeof raw !== 'object' || raw === null) return { ...NO_SYSTEM_INSETS }
    const candidate = raw as Record<string, unknown>
    return {
        top: toInset(candidate.top),
        right: toInset(candidate.right),
        bottom: toInset(candidate.bottom),
        left: toInset(candidate.left),
    }
}

/** Maps a native payload straight onto the four custom properties `index.css` consumes. */
export function systemInsetsToCssVars(raw: unknown): Record<string, string> {
    const insets = normalizeSystemInsets(raw)
    return {
        '--kg-inset-top': `${insets.top}px`,
        '--kg-inset-right': `${insets.right}px`,
        '--kg-inset-bottom': `${insets.bottom}px`,
        '--kg-inset-left': `${insets.left}px`,
    }
}

/**
 * Writes the four `--kg-inset-*` properties and returns the normalised values.
 *
 * `target === undefined` means `document.documentElement`; `target === null` means "no DOM" and
 * writes nothing (a native push can arrive while the document is being replaced).
 */
export function applySystemInsets(raw: unknown, target?: HTMLElement | null): SystemInsets {
    const insets = normalizeSystemInsets(raw)
    const element =
        target === undefined
            ? typeof document === 'undefined'
                ? null
                : document.documentElement
            : target
    if (element) {
        for (const side of SIDES) {
            element.style.setProperty(`--kg-inset-${side}`, `${insets[side]}px`)
        }
    }
    return insets
}

/** Pulls the last measurement from the native bridge, or `null` when there is no bridge. */
export function readNativeSystemInsets(scope: Window = globalThis.window): SystemInsets | null {
    const bridge = scope?.KaneGrowthInsets
    if (!bridge || typeof bridge.getSystemInsets !== 'function') return null
    try {
        return normalizeSystemInsets(JSON.parse(bridge.getSystemInsets()))
    } catch {
        return null
    }
}

/**
 * Applies the native measurement to the current document. Returns `null` — and writes nothing —
 * when no bridge exists, which is what keeps browser and desktop rendering untouched.
 */
export function syncSystemInsets(scope: Window = globalThis.window): SystemInsets | null {
    const measured = readNativeSystemInsets(scope)
    if (measured === null) return null
    return applySystemInsets(measured, scope.document?.documentElement ?? null)
}

/**
 * Installs the push entry point and re-sync subscription. Idempotent: the shell can call it on
 * every boot and the listeners are registered once.
 */
export function installSystemInsetsBridge(scope: Window = globalThis.window): void {
    if (!scope || scope.__kgInsetsBridgeInstalled) return
    scope.__kgInsetsBridgeInstalled = true
    scope.__kgApplyInsets = (raw: unknown) => {
        applySystemInsets(raw, scope.document?.documentElement ?? null)
    }
    scope.addEventListener('resize', () => {
        syncSystemInsets(scope)
    })
    scope.addEventListener('orientationchange', () => {
        syncSystemInsets(scope)
    })
}
