import type { SyncableTableName } from '../db/repositories/Repository'

/**
 * Mirrors the server's `ENTITY_TABLES` (`crates/kanegrowth-api/src/entity_map.rs`):
 * the singular entity name used on the wire (outbox ops, pull changes/tombstones,
 * `SyncOperation.entity`) against the plural local table name it's stored in.
 */
export const ENTITY_TO_TABLE = {
    account: 'accounts',
    transaction: 'transactions',
    category: 'categories',
    budget: 'budgets',
    savingsGoal: 'savingsGoals',
    tag: 'tags',
    recurringRule: 'recurringRules',
    categorizationRule: 'categorizationRules',
    savingsGoalContribution: 'savingsGoalContributions',
    transactionTemplate: 'transactionTemplates',
    envelopeAssignment: 'envelopeAssignments',
    importPreset: 'importPresets',
    // Issue #25: receipt *metadata* is synced; the bytes never are (they travel through the
    // multipart upload queue in `sync/receiptUploadQueue.ts`).
    receipt: 'receipts',
    transactionReceipt: 'transactionReceipts',
} as const satisfies Record<string, SyncableTableName>

export type SyncEntityName = keyof typeof ENTITY_TO_TABLE

export const TABLE_TO_ENTITY = Object.fromEntries(
    Object.entries(ENTITY_TO_TABLE).map(([entity, table]) => [table, entity])
) as Record<SyncableTableName, SyncEntityName>

/** Splits an outbox `entity` field (`'transaction:txn1'`) into its parts. */
export const parseOutboxEntity = (entity: string): { entityType: string; recordId: string } => {
    const separatorIndex = entity.indexOf(':')
    if (separatorIndex === -1) {
        return { entityType: entity, recordId: '' }
    }
    return { entityType: entity.slice(0, separatorIndex), recordId: entity.slice(separatorIndex + 1) }
}

export const buildOutboxEntity = (entityType: SyncEntityName, recordId: string): string => `${entityType}:${recordId}`
