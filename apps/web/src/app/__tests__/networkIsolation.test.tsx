import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderWithProviders, screen, waitFor } from '@/test/test-utils'
import DashboardLayout from '../layouts/DashboardLayout'
import axiosInstance from '@lib/axiosInstance'
import { APP_MODE_STORAGE_KEY } from '@lib/appMode'
import { MemorySqliteDriver } from '@platform/db/MemorySqliteDriver'
import { runMigrations } from '@platform/db/migrations/runMigrations'
import { MIGRATIONS } from '@platform/db/migrations/schema'
import { Repository } from '@platform/db/repositories/Repository'
import type { LocalDb } from '@platform/db/LocalDb'
import type { LocalTransaction } from '@domain/types'

vi.mock('@lib/isTauri', () => ({ isTauriRuntime: () => true }))

const { startSyncEngineMock, syncNowMock } = vi.hoisted(() => ({
    startSyncEngineMock: vi.fn(() => () => {}),
    syncNowMock: vi.fn(async () => {}),
}))
vi.mock('@platform/sync/syncEngine', () => ({
    startSyncEngine: startSyncEngineMock,
    syncNow: syncNowMock,
    getSyncStatus: vi.fn(async () => ({
        online: true,
        pendingCount: 0,
        conflictCount: 0,
        failedCount: 0,
        failedOps: [],
        lastSyncedAt: null,
    })),
}))
vi.mock('@platform/offline/signOutFlow', () => ({
    countUnsyncedChanges: vi.fn(async () => 0),
    syncBeforeSignOut: vi.fn(async () => 0),
}))
vi.mock('@platform/timezoneSync', () => ({
    syncTimezoneOncePerSession: vi.fn(async () => {}),
    detectTimezone: vi.fn(() => 'UTC'),
}))

const adapterSpy = vi.fn(async () => {
    throw new Error('network is unreachable in local-only mode')
})

const axiosClient = axiosInstance as unknown as { defaults: { adapter?: unknown } }

const localTransaction = (): LocalTransaction => ({
    _id: 'tx-local-1',
    updatedAt: '2026-11-30T00:00:00.000Z',
    createdAt: '2026-11-30T00:00:00.000Z',
    userId: 'user_kanegrowth_local',
    workspaceId: 'ws_kanegrowth_demo',
    accountId: 'acc-1',
    categoryId: 'cat-1',
    type: 'expense',
    status: 'posted',
    amount: 1500,
    title: 'Local groceries',
    date: '2026-11-30',
    clearedStatus: 'pending',
    splitTransactionId: null,
})

describe('local-only network isolation', () => {
    beforeEach(() => {
        localStorage.clear()
        localStorage.setItem(APP_MODE_STORAGE_KEY, 'local')
        adapterSpy.mockClear()
        axiosClient.defaults.adapter = adapterSpy
        startSyncEngineMock.mockClear()
        syncNowMock.mockClear()
    })

    it('issues no HTTP request when the dashboard boots in local-only mode', async () => {
        renderWithProviders(<DashboardLayout />)

        await waitFor(() => expect(screen.getByText('KaneGrowth Household')).toBeInTheDocument())

        expect(adapterSpy).not.toHaveBeenCalled()
        expect(screen.queryByText(/failed to load/i)).not.toBeInTheDocument()
    })

    it('never starts the sync engine or flushes the outbox in local-only mode', async () => {
        renderWithProviders(<DashboardLayout />)

        await waitFor(() => expect(screen.getByText('KaneGrowth Household')).toBeInTheDocument())

        expect(startSyncEngineMock).not.toHaveBeenCalled()

        const db: LocalDb = await MemorySqliteDriver.create()
        await runMigrations(db, MIGRATIONS)
        const repo = new Repository<LocalTransaction>('transactions')

        try {
            await db.transaction(async (tx) => {
                await repo.create(tx, localTransaction())
            })

            const rows = await db.select<{ total: number }>('SELECT count(*) AS total FROM _outbox')
            expect(rows[0]?.total ?? 0).toBe(0)
        } finally {
            await db.close()
        }
    })
})
