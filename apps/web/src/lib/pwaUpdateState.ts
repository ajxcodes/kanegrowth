import { useSyncExternalStore } from 'react'

/**
 * Issue #77: one module-level source of truth for the PWA service-worker update state.
 *
 * `UpdatePrompt` owns the single `useRegisterSW()` call site (a second call would register the
 * service worker twice) and publishes its state here; the Settings > Updates card and the prompt
 * banner both subscribe. Dismissing the prompt never clears `needRefresh` - the waiting worker
 * still exists - so the update stays visible in Settings until it is applied.
 */

export interface PwaUpdateSnapshot {
    needRefresh: boolean
    offlineReady: boolean
    applyUpdate: (() => Promise<void>) | null
}

const INITIAL_SNAPSHOT: PwaUpdateSnapshot = {
    needRefresh: false,
    offlineReady: false,
    applyUpdate: null,
}

let snapshot: PwaUpdateSnapshot = INITIAL_SNAPSHOT
const listeners = new Set<() => void>()

export const getPwaUpdateSnapshot = (): PwaUpdateSnapshot => snapshot

const notify = (): void => {
    for (const listener of listeners) listener()
}

/** Merges a patch into the snapshot and notifies every subscriber. */
export const publishPwaUpdate = (patch: Partial<PwaUpdateSnapshot>): void => {
    snapshot = { ...snapshot, ...patch }
    notify()
}

export const subscribePwaUpdate = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

/** Tests only: restore the initial snapshot (and notify subscribers of the reset). */
export const resetPwaUpdateStateForTests = (): void => {
    snapshot = INITIAL_SNAPSHOT
    notify()
}

export const usePwaUpdate = (): PwaUpdateSnapshot =>
    useSyncExternalStore(subscribePwaUpdate, getPwaUpdateSnapshot, getPwaUpdateSnapshot)
