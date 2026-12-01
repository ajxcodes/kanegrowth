import type { AppMode } from '@lib/appMode'

export const CLOUD_DB_FILENAME = 'kanegrowth.sqlite3'
export const LOCAL_DB_FILENAME = 'kanegrowth-local.sqlite3'

/**
 * Issue #41 §2.3 (the AC6 guarantee): local and cloud mode use physically separate SQLite files.
 * Existing desktop installs keep `kanegrowth.sqlite3`, so an upgrade never touches account data,
 * and signing in can never re-own rows written into the local household store.
 */
export const resolveLocalDbFilename = (mode: AppMode): string =>
    mode === 'local' ? LOCAL_DB_FILENAME : CLOUD_DB_FILENAME
