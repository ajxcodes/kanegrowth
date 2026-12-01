import { isTauriRuntime } from './isTauri'
import { isStandaloneLocalEnabled } from './standaloneLocalFlag'

/**
 * Issue #41: the app runs in one of two *runtime* modes. `local` keeps every byte on this device
 * and never talks to the API; `cloud` is today's account-first behaviour (the web build is always
 * cloud). This is a persisted user choice, not a build flag - only the standalone demo build keeps
 * forcing `local` through `VITE_STANDALONE_LOCAL`.
 */
export type AppMode = 'local' | 'cloud'

export interface AppModeSnapshot {
    mode: AppMode
    /**
     * True only on a Tauri runtime with no persisted choice yet. The resolved mode is still
     * `local` (so isolation is on before the user answers), but the identity layer stays a guest
     * so the desktop welcome can render the first-run choice.
     */
    needsFirstRunChoice: boolean
}

export const APP_MODE_STORAGE_KEY = 'kanegrowth_app_mode'

/** Pure parser for whatever sits in storage: anything other than the two known values is absent. */
export const parseStoredAppMode = (raw: string | null): AppMode | null => {
    if (raw === 'local' || raw === 'cloud') return raw
    return null
}

/**
 * Pure resolution table (plan §2.1). Web is always cloud unless the standalone demo build forces
 * local; Tauri honours the persisted choice, defaulting to local-with-first-run-choice.
 */
export const computeAppModeSnapshot = (input: {
    isTauri: boolean
    standaloneBuild: boolean
    stored: AppMode | null
}): AppModeSnapshot => {
    const { isTauri, standaloneBuild, stored } = input

    if (!isTauri) {
        return standaloneBuild
            ? { mode: 'local', needsFirstRunChoice: false }
            : { mode: 'cloud', needsFirstRunChoice: false }
    }

    // The standalone demo build is local-only by definition, even inside a Tauri shell.
    if (standaloneBuild) {
        return { mode: 'local', needsFirstRunChoice: false }
    }

    if (stored === 'local' || stored === 'cloud') {
        return { mode: stored, needsFirstRunChoice: false }
    }

    return { mode: 'local', needsFirstRunChoice: true }
}

const listeners = new Set<() => void>()

const notify = (): void => {
    listeners.forEach((listener) => {
        try {
            listener()
        } catch {
            // A subscriber must never be able to break the mode transition for the others.
        }
    })
}

const readRawStoredMode = (): string | null => {
    try {
        return localStorage.getItem(APP_MODE_STORAGE_KEY)
    } catch {
        // Private mode / storage-disabled: behave like a fresh install.
        return null
    }
}

/** Impure, thin accessor. Deliberately no module-level cache - tests clear storage between cases. */
export const getAppModeSnapshot = (): AppModeSnapshot =>
    computeAppModeSnapshot({
        isTauri: isTauriRuntime(),
        standaloneBuild: isStandaloneLocalEnabled(),
        stored: parseStoredAppMode(readRawStoredMode()),
    })

export const setAppMode = (mode: AppMode): void => {
    try {
        localStorage.setItem(APP_MODE_STORAGE_KEY, mode)
    } catch {
        // Storage unavailable - the caller still reloads; a fresh install resolution applies.
    }
    notify()
}

/** Tests / a full reset only. */
export const clearAppMode = (): void => {
    try {
        localStorage.removeItem(APP_MODE_STORAGE_KEY)
    } catch {
        // Nothing persisted to clear.
    }
    notify()
}

export const subscribeAppMode = (fn: () => void): (() => void) => {
    listeners.add(fn)
    return () => {
        listeners.delete(fn)
    }
}

export const isLocalOnlyMode = (): boolean => getAppModeSnapshot().mode === 'local'
