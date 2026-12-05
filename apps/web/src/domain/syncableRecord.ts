/**
 * Minimal shape of a record stored in the local syncable store.
 * Owned by domain so domain types do not depend on platform repository code.
 */
export interface SyncableRecord {
  _id: string
  updatedAt: string
  deletedAt?: string | null
  /** Issue #23: server-owned attribution, stamped locally for optimistic rendering. */
  createdBy?: string | null
  updatedBy?: string | null
  [field: string]: unknown
}
