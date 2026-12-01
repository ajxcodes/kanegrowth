import type { LocalDb, LocalDbRow } from '../LocalDb'
import { buildOutboxEntity, TABLE_TO_ENTITY } from '../../sync/entityMap'
import { createOutbox } from '../../sync/outbox'
import { createSqliteOutboxStore } from '../../sync/sqliteOutboxStore'
import { registerBackgroundSync } from '../../pwa/backgroundSync'
import { getStoredOwnerId } from '../localStoreOwner'
import { isLocalFirstEnabled } from '@lib/localFirstFlag'
import { isLocalOnlyMode } from '@lib/appMode'
import { shouldCaptureOutboxOps } from '../../sync/syncPolicy'
import type { EncryptionCapableDb } from '../encryption/EncryptionCapableDb'
import { isEncryptedField } from '../encryption/serialization'

/**
 * S8 / SEC-01: the `data` column (the full server-document JSON blob) is encrypted at rest
 * whenever the active driver holds a key - see `EncryptionCapableDb`'s header for why this is
 * the whole blob and not per-field, and why `TauriSqlDriver` (SQLCipher, no app-layer surface)
 * is deliberately excluded. Promoted columns (`amount`, `accountId`, ...) are never routed
 * through this - they stay plaintext so the local domain/report engine can keep filtering and
 * `SUM`-ing on them in SQL.
 */
const isEncryptionCapable = (db: LocalDb): db is LocalDb & EncryptionCapableDb => {
  const candidate = db as Partial<EncryptionCapableDb>
  return (
    typeof candidate.hasEncryptionKey === 'function' &&
    typeof candidate.encryptText === 'function' &&
    typeof candidate.decryptText === 'function'
  )
}

/** Back-compat: with no key configured (local-first PIN never set up) this returns plain JSON,
 * byte-for-byte what every syncable table stored before S8. */
const serializeData = async (db: LocalDb, doc: unknown): Promise<string> => {
  const json = JSON.stringify(doc)
  if (isEncryptionCapable(db) && db.hasEncryptionKey()) {
    return db.encryptText(json)
  }
  return json
}

/** Fails closed - an encrypted row read with no active key (or by a driver with no decryption
 * support) throws rather than returning ciphertext-as-JSON or silently corrupted data. */
const deserializeData = async <T>(db: LocalDb, data: string): Promise<T> => {
  if (isEncryptedField(data)) {
    if (!isEncryptionCapable(db)) {
      throw new Error('Encrypted local row found but the active driver has no decryption support')
    }
    return JSON.parse(await db.decryptText(data)) as T
  }
  return JSON.parse(data) as T
}

/** Every outbox op captured here should also nudge the browser to wake the service worker for a
 * flush attempt even if this tab later closes (Sprint 13.8) - see `pwa/backgroundSync.ts`. */
const outboxOptions = { onEnqueued: () => void registerBackgroundSync() }

/**
 * Issue #41: local-only mode never writes the outbox (there is no workspace to push to). The
 * cloud path keeps its historic behaviour even when the local-first engine is off, so a
 * non-local-first web build (and the repository's own direct tests) still capture ops.
 */
const shouldWriteOutboxOps = (): boolean =>
  shouldCaptureOutboxOps() || (!isLocalFirstEnabled() && !isLocalOnlyMode())

/** The syncable entity tables created by migration 0001 (see `sql/0001_init.sql`), plus the
 * issue #25 receipt metadata tables (`sql/0012_receipt_sync.sql`). */
export type SyncableTableName =
  | 'accounts'
  | 'transactions'
  | 'categories'
  | 'budgets'
  | 'savingsGoals'
  | 'tags'
  | 'recurringRules'
  | 'categorizationRules'
  | 'savingsGoalContributions'
  | 'transactionTemplates'
  | 'envelopeAssignments'
  | 'importPresets'
  | 'receipts'
  | 'transactionReceipts'

export interface SyncableRecord {
  _id: string
  updatedAt: string
  deletedAt?: string | null
  /** Issue #23: server-owned attribution, stamped locally for optimistic rendering. */
  createdBy?: string | null
  updatedBy?: string | null
  [field: string]: unknown
}

/** The signed-in actor id, or `undefined` when no owner has been seeded yet. A missing owner must
 * never block a local write - it only means the write goes out unattributed. */
const storedActorId = async (db: LocalDb): Promise<string | undefined> =>
  (await getStoredOwnerId(db)) ?? undefined

interface SyncableRow extends LocalDbRow {
  data: string
}

/**
 * Columns promoted out of `data` per table (see `sql/0001_init.sql` and
 * `sql/0002_local_domain_entities.sql`), by the same field name the server
 * document uses. Several of these are `NOT NULL` with no default (e.g.
 * `accounts.userId`), so `upsertFromServer` must populate them explicitly —
 * inserting only the metadata columns fails the very first real seed.
 */
const PROMOTED_COLUMNS: Record<SyncableTableName, readonly string[]> = {
  accounts: [
    'userId',
    'workspaceId',
    'name',
    'type',
    'currency',
    'currentBalance',
    'isArchived',
    'accountGroup',
    'isLiability',
    'interestRateBps',
    'minimumPaymentMinor',
  ],
  transactions: [
    'userId',
    'workspaceId',
    'accountId',
    'categoryId',
    'type',
    'status',
    'amount',
    'date',
    'clearedStatus',
    'memberId',
    'isShared',
    'transferPairId',
    'hasSplitChildren',
    'splitTransactionId',
    'tagsJson',
  ],
  categories: ['userId', 'masterCategoryId', 'name', 'isArchived', 'envelopeType', 'monthlyTargetMinor'],
  budgets: ['userId', 'workspaceId', 'categoryId', 'periodStart', 'periodEnd', 'isArchived'],
  savingsGoals: ['userId', 'workspaceId', 'accountId', 'status'],
  tags: ['userId', 'name'],
  recurringRules: ['userId', 'workspaceId', 'accountId', 'categoryId', 'nextDueDate', 'isActive', 'isArchived'],
  categorizationRules: ['userId', 'categoryId', 'accountId', 'priority', 'isActive'],
  savingsGoalContributions: ['userId', 'goalId', 'amount', 'contributedAt'],
  transactionTemplates: ['userId', 'name'],
  // Migration 0007 envelope/ zero-based budgeting; kind/envelopeId/amountMinor NOT NULL, defaults applied.
  envelopeAssignments: ['userId', 'workspaceId', 'kind', 'envelopeId', 'month', 'amountMinor'],
  // Migration 0010 personal column-mapping presets; name/accountId NOT NULL, defaults applied.
  importPresets: ['userId', 'accountId', 'name'],
  // Migration 0012 receipt metadata (issue #25). Blobs are not synced - only these columns and the
  // document body, so a receipt attached on one device shows up on another.
  receipts: [
    'userId',
    'workspaceId',
    'originalFilename',
    'mimeType',
    'size',
    'sha256',
    'store',
    'externalId',
    'status',
    'createdAt',
  ],
  transactionReceipts: ['userId', 'workspaceId', 'transactionId', 'receiptId'],
}

/** Mirrors the Mongoose schema defaults for promoted fields that are optional on the wire but NOT NULL locally. */
const PROMOTED_COLUMN_DEFAULTS: Readonly<Record<string, unknown>> = {
  currentBalance: 0,
  isArchived: false,
  status: 'posted',
  clearedStatus: 'pending',
  isActive: true,
  priority: 0,
  accountGroup: 'banking',
  isLiability: false,
  interestRateBps: 0,
  minimumPaymentMinor: 0,
  envelopeType: 'expense',
  monthlyTargetMinor: 0,
  isShared: true,
  hasSplitChildren: false,
  tagsJson: '[]',
  kind: 'assignment',
  envelopeId: '',
  amountMinor: 0,
  accountId: '',
  name: '',
}

/** SQLite has no boolean type; promoted boolean fields (isArchived, isActive) store as 0/1. */
const toSqlValue = (column: string, value: unknown): unknown => {
  const resolved = value === undefined ? PROMOTED_COLUMN_DEFAULTS[column] : value
  if (typeof resolved === 'boolean') return resolved ? 1 : 0
  if (resolved === undefined) return null
  return resolved
}

/**
 * Every syncable table stores its rows as the full server document (JSON,
 * in `data`) plus the shared sync/query metadata columns, plus a handful of
 * promoted columns the local domain engine (Sprint 13.5) and outbox (13.6)
 * filter/sort/join on.
 */
export class Repository<T extends SyncableRecord> {
  constructor(private readonly table: SyncableTableName) {}

  /** Upserts server-shaped documents (as returned by bootstrap/pull) as already-synced rows. */
  async upsertFromServer(db: LocalDb, docs: T[]): Promise<void> {
    const localUpdatedAt = new Date().toISOString()
    const promoted = PROMOTED_COLUMNS[this.table] ?? []
    const columns = ['_id', 'data', 'updatedAt', 'deletedAt', '_localUpdatedAt', '_dirty', '_syncState', ...promoted]

    const updateClause = [
      'data = excluded.data',
      'updatedAt = excluded.updatedAt',
      'deletedAt = excluded.deletedAt',
      '_localUpdatedAt = excluded._localUpdatedAt',
      '_dirty = 0',
      "_syncState = 'synced'",
      ...promoted.map((column) => `${column} = excluded.${column}`),
    ].join(', ')

    for (const doc of docs) {
      const record = doc as unknown as Record<string, unknown>
      const values = [
        doc._id,
        await serializeData(db, doc),
        doc.updatedAt,
        doc.deletedAt ?? null,
        localUpdatedAt,
        0,
        'synced',
        ...promoted.map((column) => toSqlValue(column, record[column])),
      ]

      await db.exec(
        `INSERT INTO ${this.table} (${columns.join(', ')})
         VALUES (${columns.map(() => '?').join(', ')})
         ON CONFLICT(_id) DO UPDATE SET ${updateClause}`,
        values
      )
    }
  }

  async findById(db: LocalDb, id: string): Promise<T | null> {
    const rows = await db.select<SyncableRow>(`SELECT data FROM ${this.table} WHERE _id = ? AND deletedAt IS NULL`, [
      id,
    ])
    return rows[0] ? await deserializeData<T>(db, rows[0].data) : null
  }

  async list(db: LocalDb): Promise<T[]> {
    const rows = await db.select<SyncableRow>(
      `SELECT data FROM ${this.table} WHERE deletedAt IS NULL ORDER BY updatedAt DESC`
    )
    return Promise.all(rows.map((row) => deserializeData<T>(db, row.data)))
  }

  /**
   * Applies a pull tombstone (a `SyncTombstone` from `/sync/pull`) to the local row.
   * A no-op if the row was never seeded locally - nothing to tombstone, and the promoted `NOT NULL`
   * columns (e.g. `accounts.userId`) leave no safe way to insert a placeholder row from a bare `_id`.
   */
  async applyTombstone(db: LocalDb, id: string, deletedAt: string): Promise<void> {
    const rows = await db.select<SyncableRow>(`SELECT data FROM ${this.table} WHERE _id = ?`, [id])
    if (rows.length === 0) {
      return
    }
    const existing = await deserializeData<Record<string, unknown>>(db, rows[0].data)
    const data = { ...existing, deletedAt, updatedAt: deletedAt }
    await db.exec(
      `UPDATE ${this.table} SET data = ?, updatedAt = ?, deletedAt = ?, _localUpdatedAt = ?, _dirty = 0, _syncState = 'synced' WHERE _id = ?`,
      [await serializeData(db, data), deletedAt, deletedAt, new Date().toISOString(), id]
    )
  }

  /** Writes an optimistic local row (`_dirty`, `_syncState`) - shared by `create`/`update`/`remove` (Sprint 13.6 op capture). */
  private async upsertLocal(db: LocalDb, doc: T, syncState: 'pending' | 'conflict'): Promise<void> {
    const localUpdatedAt = new Date().toISOString()
    const promoted = PROMOTED_COLUMNS[this.table] ?? []
    const columns = ['_id', 'data', 'updatedAt', 'deletedAt', '_localUpdatedAt', '_dirty', '_syncState', ...promoted]
    const updateClause = [
      'data = excluded.data',
      'updatedAt = excluded.updatedAt',
      'deletedAt = excluded.deletedAt',
      '_localUpdatedAt = excluded._localUpdatedAt',
      '_dirty = excluded._dirty',
      '_syncState = excluded._syncState',
      ...promoted.map((column) => `${column} = excluded.${column}`),
    ].join(', ')

    const record = doc as unknown as Record<string, unknown>
    const values = [
      doc._id,
      await serializeData(db, doc),
      doc.updatedAt,
      doc.deletedAt ?? null,
      localUpdatedAt,
      1,
      syncState,
      ...promoted.map((column) => toSqlValue(column, record[column])),
    ]

    await db.exec(
      `INSERT INTO ${this.table} (${columns.join(', ')})
       VALUES (${columns.map(() => '?').join(', ')})
       ON CONFLICT(_id) DO UPDATE SET ${updateClause}`,
      values
    )
  }

  /**
   * Optimistic local create + outbox op capture, applied inside one SQLite transaction per the
   * architecture doc ("Op capture on every repository mutation; optimistic local apply inside one
   * SQLite transaction"). `db` should already be the transaction handle from `LocalDb.transaction()`.
   */
  async create(db: LocalDb, doc: T): Promise<T> {
    const actorId = await storedActorId(db)
    const stamped = {
      ...doc,
      createdBy: doc.createdBy ?? actorId,
      updatedBy: actorId,
    } as T
    await this.upsertLocal(db, stamped, 'pending')
    if (shouldWriteOutboxOps()) {
      const outbox = createOutbox(createSqliteOutboxStore(db), outboxOptions)
      await outbox.enqueue({
        entity: buildOutboxEntity(TABLE_TO_ENTITY[this.table], doc._id),
        operation: 'create',
        payload: stamped as unknown as Record<string, unknown>,
        actorId,
      })
    }
    return stamped
  }

  /**
   * Writes the optimistic local row without enqueuing its own outbox op - for a caller that
   * writes several linked rows in one logical create (a transfer's two legs, a split's parent +
   * children) and must enqueue a single grouped push op itself via `enqueueGroupedTransactionCreate`
   * instead of one independent op per row. The server only understands a multi-document transaction
   * create as one grouped op (`intent: 'transaction.transfer'`, or a plain create carrying `splits`)
   * - N independent per-row ops lose the linkage entirely (BUG-34 follow-up).
   */
  async createLocalOnly(db: LocalDb, doc: T): Promise<T> {
    await this.upsertLocal(db, doc, 'pending')
    return doc
  }

  /** `baseUpdatedAt` is the record's `updatedAt` before this edit - the server's conflict precondition. */
  async update(db: LocalDb, doc: T, baseUpdatedAt: string): Promise<T> {
    const actorId = await storedActorId(db)
    const existing = await this.findById(db, doc._id)
    const stamped = {
      ...doc,
      createdBy: doc.createdBy ?? existing?.createdBy,
      updatedBy: actorId,
    } as T
    await this.upsertLocal(db, stamped, 'pending')
    if (shouldWriteOutboxOps()) {
      const outbox = createOutbox(createSqliteOutboxStore(db), outboxOptions)
      await outbox.enqueue({
        entity: buildOutboxEntity(TABLE_TO_ENTITY[this.table], doc._id),
        operation: 'update',
        payload: stamped as unknown as Record<string, unknown>,
        baseUpdatedAt,
        actorId,
      })
    }
    return stamped
  }

  async remove(db: LocalDb, id: string): Promise<void> {
    const actorId = await storedActorId(db)
    const existing = await this.findById(db, id)
    const deletedAt = new Date().toISOString()
    await db.exec(
      `UPDATE ${this.table} SET deletedAt = ?, updatedAt = ?, _localUpdatedAt = ?, _dirty = 1, _syncState = 'pending' WHERE _id = ?`,
      [deletedAt, deletedAt, deletedAt, id]
    )
    const outbox = createOutbox(createSqliteOutboxStore(db), outboxOptions)
    const record = existing as unknown as Record<string, unknown> | null
    if (shouldWriteOutboxOps()) {
      await outbox.enqueue({
        entity: buildOutboxEntity(TABLE_TO_ENTITY[this.table], id),
        operation: 'delete',
        payload: { _id: id, ...(record?.workspaceId ? { workspaceId: record.workspaceId } : {}) },
        actorId,
      })
    }
  }
}

/**
 * Enqueues one outbox 'create' op for a transaction create that spans several local rows (see
 * `Repository.createLocalOnly`) - `entityRecordId` is the "primary" row's id (a transfer's outbound
 * leg, a split's parent), the same one the caller passed as `payload._id`. Mirrors what
 * `Repository.create` builds internally, exposed standalone since these callers write their rows
 * through `createLocalOnly` instead.
 */
export async function enqueueGroupedTransactionCreate(
  db: LocalDb,
  entityRecordId: string,
  payload: Record<string, unknown>
): Promise<void> {
  const actorId = await storedActorId(db)
  const stamped = {
    ...payload,
    createdBy: payload.createdBy ?? actorId,
    updatedBy: actorId,
  }
  const outbox = createOutbox(createSqliteOutboxStore(db), outboxOptions)
  if (shouldWriteOutboxOps()) {
    await outbox.enqueue({
      entity: buildOutboxEntity('transaction', entityRecordId),
      operation: 'create',
      payload: stamped,
      actorId,
    })
  }
}
