import type { AppMode } from './appMode'

/**
 * Issue #41 §2.5: pure capability matrix. Every cloud-only surface asks this rather than blocking
 * on an endpoint it knows will fail. `desktopDownloadCta` is true whenever we are *not* already
 * inside the desktop shell; `signInToSync` / `switchToLocalOnly` are the two Tauri-only mode
 * transitions.
 */
export interface Capabilities {
    householdWorkspaces: boolean
    notifications: boolean
    emailVerification: boolean
    passwordReset: boolean
    accountSession: boolean
    accountDeletion: boolean
    syncStatus: boolean
    saver: boolean
    customReports: boolean
    reportExport: boolean
    exchangeRates: boolean
    /** Cloud-only manual pair editing; automatic rates + converter are available in every mode. */
    manualExchangeRates: boolean
    guidedOnboarding: boolean
    desktopDownloadCta: boolean
    signInToSync: boolean
    switchToLocalOnly: boolean
}

export const deriveCapabilities = (input: { mode: AppMode; isTauri: boolean }): Capabilities => {
    const cloud = input.mode === 'cloud'
    return {
        householdWorkspaces: cloud,
        notifications: cloud,
        emailVerification: cloud,
        passwordReset: cloud,
        accountSession: cloud,
        accountDeletion: cloud,
        syncStatus: cloud,
        saver: cloud,
        customReports: cloud,
        reportExport: cloud,
        exchangeRates: true,
        manualExchangeRates: cloud,
        guidedOnboarding: cloud,
        desktopDownloadCta: !input.isTauri,
        signInToSync: !cloud && input.isTauri,
        switchToLocalOnly: cloud && input.isTauri,
    }
}
