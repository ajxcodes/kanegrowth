import { isTauriRuntime } from './isTauri'
import { getBuildMetadata } from './buildMetadata'

/**
 * Issue #50 (AC6): distinguish the four runtime shells. The native build bakes
 * `TAURI_ENV_PLATFORM` into `__KG_BUILD_METADATA__`, so a mobile build can never be mistaken
 * for desktop even though `isTauriRuntime()` is true on both - which is exactly why the
 * updater controls must be gated on desktop specifically, not on Tauri.
 */

export type RuntimeShell = 'desktop' | 'android' | 'ios' | 'web'

export interface RuntimeShellInput {
    isTauri: boolean
    /** Baked native platform (`TAURI_ENV_PLATFORM`), empty for browser builds. */
    platform?: string
    userAgent?: string
}

/** Pure resolution table so tests can drive every shell without a navigator. */
export const resolveRuntimeShellFromInput = ({
    isTauri,
    platform = '',
    userAgent = '',
}: RuntimeShellInput): RuntimeShell => {
    if (!isTauri) return 'web'
    if (/android/i.test(platform)) return 'android'
    if (/^ios$/i.test(platform)) return 'ios'
    if (platform) return 'desktop'
    // No baked platform (e.g. a Tauri shell whose metadata was not stamped): fall back to the
    // user agent rather than guessing desktop.
    if (/android/i.test(userAgent)) return 'android'
    if (/iphone|ipad|ipod/i.test(userAgent)) return 'ios'
    return 'desktop'
}

export const resolveRuntimeShell = (): RuntimeShell => {
    if (typeof navigator === 'undefined') {
        return resolveRuntimeShellFromInput({
            isTauri: isTauriRuntime(),
            platform: getBuildMetadata().platform,
        })
    }
    return resolveRuntimeShellFromInput({
        isTauri: isTauriRuntime(),
        platform: getBuildMetadata().platform,
        userAgent: navigator.userAgent,
    })
}

export const isDesktopShell = (): boolean => resolveRuntimeShell() === 'desktop'

export const isMobileShell = (): boolean => {
    const shell = resolveRuntimeShell()
    return shell === 'android' || shell === 'ios'
}
