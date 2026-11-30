import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { MemorySqliteDriver } from '../MemorySqliteDriver'
import { MIGRATIONS } from '../migrations/schema'
import { runMigrations } from '../migrations/runMigrations'
import type { LocalDb } from '../LocalDb'
import { Repository } from '../repositories/Repository'
import {
    cacheAttachedReceiptMetadata,
    forgetReceiptMetadata,
    listReceiptsForTransaction,
    transactionReceiptLinkId,
} from '../receiptMetadata'

/**
 * Issue #25 (TR-15, TR-16, TR-17): receipt *metadata* is a synced document written through
 * `Repository.upsertFromServer`, so caching a server-confirmed attach never enqueues an outbox op,
 * a pulled `transactionReceipt` document lists its receipt, and tombstones are honoured.
 */
describe('receiptMetadata', () => {
    let db: LocalDb

    const freshDb = async (): Promise<LocalDb> => {
        const instance = await MemorySqliteDriver.create()
        await runMigrations(instance, MIGRATIONS)
        return instance
    }

    const outboxCount = async (): Promise<number> => {
        const rows = await db.select<{ total: number }>('SELECT COUNT(*) as total FROM _outbox')
        return rows[0]?.total ?? 0
    }

    const receipt = {
        _id: 'receipt-1',
        originalFilename: 'invoice.pdf',
        mimeType: 'application/pdf',
        size: 4567,
    }

    beforeEach(async () => {
        db = await freshDb()
    })

    afterEach(async () => {
        await db.close()
    })

    it('caches an attached receipt without enqueuing an outbox op', async () => {
        await cacheAttachedReceiptMetadata(db, { transactionId: 'txn-1', receipt })

        const rows = await db.select<{ total: number }>('SELECT COUNT(*) as total FROM _outbox')
        expect(rows[0].total).toBe(0);

        const stored = await db.select<{ _syncState: string; _dirty: number }>(
            'SELECT _syncState, _dirty FROM receipts WHERE _id = ?',
            ['receipt-1']
        )
        expect(stored[0]._syncState).toBe('synced');
        expect(stored[0]._dirty).toBe(0)

        const links = await db.select<{ _id: string }>('SELECT _id FROM transactionReceipts')
        expect(links.map((link) => link._id)).toEqual([transactionReceiptLinkId('txn-1', 'receipt-1')])
    })

    it('lists a receipt attached by a pulled transactionReceipt document', async () => {
        // Exactly the pull path: `/sync/pull` hands both documents to `Repository.upsertFromServer`.
        const receipts = new Repository('receipts')
        const links = new Repository('transactionReceipts')
        await receipts.upsertFromServer(db, [
            {
                _id: 'receipt-1',
                originalFilename: 'invoice.pdf',
                mimeType: 'application/pdf',
                size: 4567,
                sha256: 'a'.repeat(64),
                store: 'local',
                externalId: 'ws-1/receipt-1.pdf',
                status: 'available',
                workspaceId: 'ws-1',
                userId: 'user-1',
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
            },
        ])
        await links.upsertFromServer(db, [
            {
                _id: transactionReceiptLinkId('txn-1', 'receipt-1'),
                transactionId: 'txn-1',
                receiptId: 'receipt-1',
                workspaceId: 'ws-1',
                userId: 'user-1',
                updatedAt: '2026-01-01T00:00:00.000Z',
            },
        ])

        const listed = await listReceiptsForTransaction(db, 'txn-1')
        expect(listed.map((r) => r._id)).toEqual(['receipt-1']);
        expect(listed[0].mimeType).toBe('application/pdf');
        expect(listed[0].workspaceId).toBe('ws-1')
        expect(await outboxCount()).toBe(0)
    })

    it('excludes tombstoned receipts and links', async () => {
        await cacheAttachedReceiptMetadata(db, { transactionId: 'txn-1', receipt })
        expect(await listReceiptsForTransaction(db, 'txn-1')).toHaveLength(1)

        // A detach tombstones the link; a pull tombstone on the receipt removes it entirely.
        await forgetReceiptMetadata(db, { transactionId: 'txn-1', receiptId: 'receipt-1' })
        await new Repository('receipts').applyTombstone(db, 'receipt-1', '2026-02-01T00:00:00.000Z')

        expect(await listReceiptsForTransaction(db, 'txn-1')).toEqual([]);
    })

    it('tombstones an orphan receipt when no transaction is given', async () => {
        await cacheAttachedReceiptMetadata(db, { transactionId: 'txn-1', receipt })
        await forgetReceiptMetadata(db, { receiptId: 'receipt-1' })

        const stored = await db.select<{ deletedAt: string | null }>(
            'SELECT deletedAt FROM receipts WHERE _id = ?',
            ['receipt-1']
        )
        expect(stored[0].deletedAt).toBeTruthy()
        expect(await outboxCount()).toBe(0)
    })
})
