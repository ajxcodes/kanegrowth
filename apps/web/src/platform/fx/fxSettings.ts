/**
 * Device-local preference for automatic FX refresh (issue #60).
 *
 * Default is **on** when the key is absent. Public data only - cleared with the
 * cache on sign-out/data wipe, never synced or backed up.
 */
export const FX_AUTO_ENABLED_KEY = 'kanegrowth_fx_auto_enabled'

const safeStorage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export const readFxAutoEnabled = (storage: Storage | null = safeStorage()): boolean => {
  try {
    const raw = storage?.getItem(FX_AUTO_ENABLED_KEY)
    if (raw === 'false') return false
    return true
  } catch {
    return true
  }
}

export const writeFxAutoEnabled = (enabled: boolean, storage: Storage | null = safeStorage()): void => {
  try {
    storage?.setItem(FX_AUTO_ENABLED_KEY, enabled ? 'true' : 'false')
  } catch {
    // Storage unavailable - the in-memory toggle still works for this session.
  }
}

export const clearFxAutoEnabled = (storage: Storage | null = safeStorage()): void => {
  try {
    storage?.removeItem(FX_AUTO_ENABLED_KEY)
  } catch {
    // Nothing persisted / storage unavailable.
  }
}
