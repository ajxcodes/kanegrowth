import type { LocalDb } from './LocalDb'
import { Repository, type SyncableRecord } from './repositories/Repository'
import { getStoredOwnerId } from './localStoreOwner'
import type { Receipt } from '@lib/types/api'

/**
 * Issue #25: the local read/write path for receipt *metadata*.
 *
 * A receipt is a synced document (metadata) plus a server-owned blob. The blob never travels
 * through `/sync/push` or `_outbox` - it is uploaded by `sync/receiptUploadQueue.ts` and fetched
 * lazily by `platform/db/receiptBlobCache.ts`. Everything here goes through
 * `Repository.upsertFromServer` / `Repository.applyTombstone`, which write a row as already
 * `_syncState = 'synced'`, `_dirty = 0`, so caching a receipt the server just confirmed never
 * enqueues an outbox op (and can never re-push receipt metadata the server already owns).
 */

const receiptsRepository = new Repository<SyncableRecord>('receipts')
const linksRepository = new Repository<SyncableRecord>('transactionReceipts')

/** `_id = "<transactionId>:<receiptId>"` - the server's link id (see `receipts.rs`). */
export const transactionReceiptLinkId = (transactionId: string, receiptId: string): string =>
  `${transactionId}:${receiptId}`

export interface CacheReceiptMetadataInput {
  transactionId: string
  receipt: Receipt
  /** The receipt's workspace; the server always knows it, the optimistic upload path may not. */
  workspaceId?: string | null
  userId?: string | null
  createdAt?: string
}

const toReceiptDocument = async (
  db: LocalDb,
  input: CacheReceiptMetadataInput
): Promise<SyncableRecord> => {
  const { receipt } = input
  const updatedAt = receipt.updatedAt ?? new Date().toISOString()
  // `receipts.userId` is NOT NULL; fall back to the store owner so an optimistic write on a device
  // that has not pulled the server row yet still lands (a later pull overwrites it).
  const userId = input.userId ?? (await getStoredOwnerId(db)) ?? ''
  return {
    _id: receipt._id,
    originalFilename: receipt.originalFilename,
    mimeType: receipt.mimeType,
    size: receipt.size,
    // The optimistic path only knows what the upload response returned; the server-owned columns
    // are placeholders the next pull overwrites (the upload response's `Receipt` shape has no
    // sha256/store/externalId).
    sha256: '',
    store: 'local',
    externalId: null,
    status: 'available',
    createdAt: receipt.createdAt ?? updatedAt,
    updatedAt,
    deletedAt: null,
    workspaceId: receipt.workspaceId ?? input.workspaceId ?? null,
    userId,
    createdBy: userId,
  }
}

/**
 * Caches a receipt the server confirmed plus the link that attaches it to `transactionId`, so the
 * edit modal can list it offline and a pull on another device converges on the same rows.
 */
export const cacheAttachedReceiptMetadata = async (
  db: LocalDb,
  input: CacheReceiptMetadataInput
): Promise<void> => {
  const receiptDoc = await toReceiptDocument(db, input)
  const updatedAt = String(receiptDoc.updatedAt)

  await receiptsRepository.upsertFromServer(db, [receiptDoc])
  await linksRepository.upsertFromServer(db, [
    {
      _id: transactionReceiptLinkId(input.transactionId, input.receipt._id),
      transactionId: input.transactionId,
      receiptId: input.receipt._id,
      workspaceId: receiptDoc.workspaceId ?? null,
      userId: receiptDoc.userId ?? null,
      createdBy: receiptDoc.createdBy ?? null,
      updatedAt,
      deletedAt: null,
    },
  ])
}

/**
 * The receipts attached to a transaction, read from the two synced tables. Only `_id` is selected
 * from the link table (the encrypted `data` column is read through `Repository.findById`, which
 * decrypts), and tombstoned links/receipts are excluded.
 */
export const listReceiptsForTransaction = async (
  db: LocalDb,
  transactionId: string
): Promise<Receipt[]> => {
  const links = await db.select<{ _id: string; receiptId: string }>(
    'SELECT _id, receiptId FROM transactionReceipts WHERE transactionId = ? AND deletedAt IS NULL',
    [transactionId]
  )

  const receipts: Receipt[] = []
  for (const link of links) {
    const record = await receiptsRepository.findById(db, link.receiptId)
    if (!record) continue
    receipts.push({
      _id: String(record._id),
      originalFilename: String(record.originalFilename ?? ''),
      mimeType: String(record.mimeType ?? 'application/octet-stream'),
      size: Number(record.size ?? 0),
      createdAt: record.createdAt as string | undefined,
      updatedAt: record.updatedAt as string | undefined,
      workspaceId: (record.workspaceId as string | null | undefined) ?? undefined,
    })
  }
  return receipts
}

/**
 * Tombstones the local link after a detach, and (optionally) the receipt metadata after an orphan
 * delete. `applyTombstone` is a no-op for a row that was never cached, so a delete on a device
 * that never saw the metadata still succeeds.
 */
export const forgetReceiptMetadata = async (
  db: LocalDb,
  input: { transactionId?: string | null; receiptId: string }
): Promise<void> => {
  const deletedAt = new Date().toISOString()
  if (input.transactionId) {
    await linksRepository.applyTombstone(
      db,
      transactionReceiptLinkId(input.transactionId, input.receiptId),
      deletedAt
    )
  }
  if (!input.transactionId) {
    await receiptsRepository.applyTombstone(db, input.receiptId, deletedAt)
  }
}
