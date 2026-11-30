import type { AccountType, TransactionStatus, TransactionType } from '@shared/types'
import type { ColumnMapping, ImportDelimiter, ImportFormat } from '@shared/csvImport'
import type { SyncableRecord } from '@platform/db/repositories/Repository'

/**
 * Local-store record shapes: what `JSON.parse(row.data)` yields for each
 * syncable table. Server documents are stored verbatim as JSON (see
 * `db/repositories/Repository.ts`), so dates arrive as ISO strings, not
 * `Date` objects — every domain module that calls into `shared/` (which
 * expects `Date`) must convert first. Each extends `SyncableRecord` (rather
 * than redeclaring `_id`/`updatedAt`/`deletedAt`) so `Repository<T>`'s
 * `T extends SyncableRecord` constraint is satisfied structurally.
 */

export interface LocalAccount extends SyncableRecord {
  userId: string
  workspaceId?: string | null
  name: string
  type: AccountType
  currency: string
  currentBalance: number
  openingBalance?: number
  /** ISO string; transactions dated before this don't move currentBalance. Absent = legacy (all count). */
  openingBalanceDate?: string | null
  isArchived: boolean
}

export interface LocalTransaction extends SyncableRecord {
  userId: string
  workspaceId?: string | null
  accountId: string
  categoryId: string
  type: TransactionType
  status: TransactionStatus
  amount: number
  title: string
  description?: string
  date: string
  clearedStatus?: 'cleared' | 'pending'
  tags?: string[]
  paymentMethod?: string
  source?: string
  /** OFX `FITID` from a bank-file import — an exact re-import dedupe key (BUG-21). */
  externalId?: string
  splitTransactionId: string | null
  /** True on a split parent once its child lines exist (BUG-34); mirrors the server field of the
   * same name, set locally at split-creation time by `domain/splits.ts`. */
  hasSplitChildren?: boolean
  /** Set on both legs of a transfer (mirrors `backend/models/Transaction.ts`); null otherwise. */
  transferPairId?: string | null
  /**
   * Mongoose `timestamps: true` creation time - present on every server
   * document (hence in the `data` JSON blob) even though it isn't a
   * `PROMOTED_COLUMNS` entry. Needed to tell a transfer's outbound leg from
   * its inbound leg (see `domain/accountBalances.ts`) the same way
   * `backend/controllers/accountController.ts`'s `recomputeBalance` does.
   */
  createdAt?: string
}

export interface LocalCategory extends SyncableRecord {
  userId: string | null
  masterCategoryId: string | null
  name: string
  color?: string
  isArchived: boolean
  /** Envelope type (`@domain/analytics/types` `EnvelopeType`; promoted column, migration 0005).
   * Envelope = non-archived category with `envelopeType ∈ {expense, sinking_fund, savings}`;
   * `'income' | 'transfer'` are not envelopes. Absent is treated as `'expense'`. */
  envelopeType?: string
  /** Monthly target in integer minor units (promoted column, migration 0005); envelope `targetMinor`.
   * Cap→envelope-target migration (`@domain/envelope` `migrateCapToEnvelopeTarget`) writes it. */
  monthlyTargetMinor?: number
}

export interface LocalBudget extends SyncableRecord {
  userId: string
  workspaceId?: string | null
  name?: string
  categoryId: string | null
  periodStart: string
  periodEnd: string
  amount: number
  accountIds: string[]
  isArchived: boolean
}

export interface LocalSavingsGoal extends SyncableRecord {
  userId: string
  workspaceId?: string | null
  name: string
  targetAmount: number
  currentAmount: number
  targetDate: string | null
  status: 'active' | 'paused' | 'completed' | 'archived'
  autoContribution: {
    enabled: boolean
    amount: number
    interval: 'weekly' | 'monthly'
    dayOfMonth?: number
    lastContributedAt?: string
  }
}

export interface LocalSavingsGoalContribution extends SyncableRecord {
  userId: string
  goalId: string
  amount: number
  contributedAt: string
}

export interface LocalCategorizationRule extends SyncableRecord {
  userId: string
  name: string
  matchType: 'description_contains' | 'description_equals' | 'description_regex' | 'amount_range' | 'account_id'
  matchValue?: string
  amountMin?: number
  amountMax?: number
  accountId?: string
  categoryId: string
  tags?: string[]
  priority: number
  isActive: boolean
}

/**
 * Personal (userId-scoped, no workspaceId) syncable column-mapping preset. `accountId` is the exact
 * `LocalAccount._id` it belongs to; `''` means "any account". Built-in layouts are never persisted —
 * only user-saved presets live in this table. `mapping` is the same `ColumnMapping` the delivered
 * preview consumes.
 */
export interface LocalImportPreset extends SyncableRecord {
  userId: string
  accountId: string
  name: string
  format?: ImportFormat | null
  delimiter?: ImportDelimiter
  mapping: ColumnMapping
}

export interface LocalTag extends SyncableRecord {
  userId: string
  name: string
  color?: string
}

export interface LocalRecurringRule extends SyncableRecord {
  userId: string
  workspaceId?: string | null
  title: string
  type: Exclude<TransactionType, 'transfer'>
  amount: number
  currency: string
  accountId: string
  categoryId: string
  interval: 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly' | 'custom'
  customIntervalDays?: number
  nextDueDate: string
  description?: string
  paymentMethod?: string
  tags?: string[]
  isActive: boolean
  isArchived: boolean
  isCancelled: boolean
  /** Optional sinking-fund link (issue #24); rides inside the synced `data` document. */
  sinkingFundTargetType?: 'goal' | 'envelope' | null
  sinkingFundTargetId?: string | null
}

export interface LocalTransactionTemplate extends SyncableRecord {
  userId: string
  name: string
  type: Exclude<TransactionType, 'transfer'>
  amount: number
  accountId: string
  categoryId: string
  tags?: string[]
  description?: string
}

/**
 * Syncable envelope assignment (migration `0007_envelope_assignments.sql`, table `envelopeAssignments`,
 * singular sync entity `envelopeAssignment`). See `@domain/envelope` for the rule set.
 * `kind='assignment'`: at most one row per `(workspaceId, envelopeId, month)`; re-allocation updates it.
 * `kind='monthClose'`: at most one per `(workspaceId, month)`, `envelopeId=''`, `amountMinor=0`.
 */
export interface LocalEnvelopeAssignment extends SyncableRecord {
  userId: string
  workspaceId?: string | null
  kind: 'assignment' | 'monthClose'
  /** Category id; `''` for `kind='monthClose'`. */
  envelopeId: string
  /** `'YYYY-MM'`. */
  month: string
  /** Integer minor; may be negative (re-allocation); `0` for `kind='monthClose'`. */
  amountMinor: number
  currency: string
  source: 'manual' | 'income_split' | 'reallocate' | 'month_close'
  note?: string
  /** Income transaction id for `source='income_split'`. */
  linkedTransactionId?: string | null
  /** `kind='monthClose'` audit snapshot (`@domain/envelope` `EnvelopeMonthSnapshot` JSON). */
  snapshotJson?: string | null
  /** `kind='monthClose'` ISO time. */
  closedAt?: string | null
}
