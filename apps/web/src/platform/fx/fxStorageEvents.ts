/**
 * Device-local FX storage lifecycle events (issue #60).
 *
 * The FX cache/toggle live outside SQLCipher and outside the synced profile, so
 * `wipeLocalData` clears them directly. A mounted `FxRatesProvider` also holds
 * them in React state; this event lets it drop that state immediately instead
 * of keeping the previous session's rates until a reload.
 */
export const FX_STORAGE_WIPED_EVENT = 'kanegrowth:fx-storage-wiped'

export const notifyFxStorageWiped = (): void => {
  try {
    window.dispatchEvent(new Event(FX_STORAGE_WIPED_EVENT))
  } catch {
    // No window (SSR/tests without a DOM) - the storage is already cleared.
  }
}
