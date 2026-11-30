import { describe, it, expect, beforeEach, afterEach } from 'vitest'

import { MemorySqliteDriver } from '../../MemorySqliteDriver'
import { runMigrations } from '../../migrations/runMigrations'
import { MIGRATIONS } from '../../migrations/schema'
import { Repository } from '../Repository'
import { setStoredOwnerId } from '../../localStoreOwner'
import { createOutbox } from '../../../sync/outbox'
import { createSqliteOutboxStore } from '../../../sync/sqliteOutboxStore'
import type { LocalDb } from '../../LocalDb'
import type { LocalTransaction } from '@domain/types'

/**
 * Issue #23 TR-5: the offline outbox and the optimistic local row both carry the signed-in
 * actor, so a reconciled edit is attributed to the person who made it.
 */
const buildDoc = (): LocalTransaction => ({
    _id: 'tx-attr-1',
    updatedAt: '2026-11-30T00:00:00.000Z',
    createdAt: '2026-11-30T00:00:00.000Z',
    userId: 'user-1',
    workspaceId: null,
    accountId: 'acc-1',
    categoryId: 'cat-1',
    type: 'expense',
    status: 'posted',
    amount: 1500,
    title: 'Groceries',
    date: '2026-11-30',
    clearedStatus: 'pending',
    splitTransactionId: null,
})

describe('Repository attribution (issue #23)', () => {
    let db: LocalDb
    let repo: Repository<LocalTransaction>

    beforeEach(async () => {
        db = await MemorySqliteDriver.create()
        await runMigrations(db, MIGRATIONS)
        repo = new Repository<LocalTransaction>('transactions')
        await setStoredOwnerId(db, 'user-1')
    })

    afterEach(async () => {
        await db.close()
    })

    const pendingOps = () => createOutbox(createSqliteOutboxStore(db)).listPending()

    it('stamps the signed-in owner on local writes and their outbox ops', async () => {
        const doc = buildDoc()
        await db.transaction(async (tx) => {
            await repo.create(tx, doc)
        })

        const [op] = await pendingOps()
        expect(op.actorId).toBe('user-1')

        const stored = await repo.findById(db, doc._id)
        expect(stored?.createdBy).toBe('user-1')
        expect(stored?.updatedBy).toBe('user-1')
    })

    it('preserves createdBy on update and stamps the new actor', async () => {
        const doc = buildDoc()
        await db.transaction(async (tx) => {
            await repo.create(tx, doc)
        })

        await db.transaction(async (tx) => {
            await repo.update(
                tx,
                { ...doc, createdBy: 'user-1', updatedBy: undefined, title: 'Weekly shop' },
                doc.updatedAt
            )
        })

        const ops = await pendingOps()
        const updateOp = ops.find((entry) => entry.operation === 'update')
        expect(updateOp?.actorId).toBe('user-1')

        const stored = await repo.findById(db, doc._id)
        expect(stored?.createdBy).toBe('user-1')
        expect(stored?.updatedBy).toBe('user-1')
        expect(stored?.title).toBe('Weekly shop')
    })

    it('carries the actor on a delete op too', async () => {
        const doc = buildDoc()
        await db.transaction(async (tx) => {
            await repo.create(tx, doc)
        })
        await db.transaction(async (tx) => {
            await repo.remove(tx, doc._id)
        })

        const ops = await pendingOps()
        const deleteOp = ops.find((entry) => entry.operation === 'delete')
        expect(deleteOp?.actorId).toBe('user-1')
    })

    it('still writes when no owner is seeded, just without attribution', async () => {
        await db.exec("DELETE FROM _sync_meta WHERE key = 'ownerId'")
        const doc = buildDoc()
        await db.transaction(async (tx) => {
            await repo.create(tx, doc)
        })

        const [op] = await pendingOps()
        expect(op.actorId).toBeUndefined()
        const stored = await repo.findById(db, doc._id)
        expect(stored?.createdBy).toBeUndefined()
        expect(stored?.updatedBy).toBeUndefined()
    })
})
