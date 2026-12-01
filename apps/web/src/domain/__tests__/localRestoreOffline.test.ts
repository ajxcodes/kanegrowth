import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { MemorySqliteDriver } from '@platform/db/MemorySqliteDriver'
import { runMigrations } from '@platform/db/migrations/runMigrations'
import { MIGRATIONS } from '@platform/db/migrations/schema'
import { restoreLocalBackup, type KaneGrowthBackupPayload } from '../backup'
import { isLocalOnlyMode } from '@lib/appMode'
import { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } from '@lib/localProfile'
import type { LocalDb } from '@platform/db/LocalDb'

vi.mock('@lib/appMode', () => ({ isLocalOnlyMode: vi.fn() }))

const emptyCounts = {
    accounts: 0,
    categories: 0,
    tags: 0,
    budgets: 0,
    savingsGoals: 0,
    savingsGoalContributions: 0,
    recurringRules: 0,
    categorizationRules: 0,
    transactionTemplates: 0,
    transactions: 0,
    receipts: 0,
}

const buildPayload = (): KaneGrowthBackupPayload => ({
    version: 1,
    exportedAt: '2026-11-30T00:00:00.000Z',
    scope: { workspaceId: LOCAL_WORKSPACE_ID },
    counts: { ...emptyCounts },
    accounts: [
        {
            id: 'src-account-1',
            name: 'Local Checking',
            type: 'checking',
            currency: 'USD',
            openingBalance: 0,
            currentBalance: 2500,
        },
    ],
    categories: [],
    tags: [],
    budgets: [],
    savingsGoals: [],
    savingsGoalContributions: [],
    recurringRules: [],
    categorizationRules: [],
    transactionTemplates: [],
    transactions: [],
    receipts: [],
})

const setOnline = (online: boolean): void => {
    Object.defineProperty(navigator, 'onLine', { value: online, writable: true, configurable: true })
}

const freshDb = async (): Promise<LocalDb> => {
    const db = await MemorySqliteDriver.create()
    await runMigrations(db, MIGRATIONS)
    return db
}

describe('restoreLocalBackup offline in local-only mode', () => {
    let db: LocalDb

    beforeEach(async () => {
        setOnline(false)
        db = await freshDb()
    })

    afterEach(async () => {
        await db.close()
        setOnline(true)
        vi.clearAllMocks()
    })

    it('restores a workspace-scoped backup offline in local-only mode', async () => {
        vi.mocked(isLocalOnlyMode).mockReturnValue(true)

        const result = await restoreLocalBackup(db, buildPayload(), {
            userId: LOCAL_USER_ID,
            targetWorkspaceId: LOCAL_WORKSPACE_ID,
        })

        expect(result.created.accounts).toBe(1)
    })

    it('still refuses a workspace-scoped restore offline in cloud mode', async () => {
        vi.mocked(isLocalOnlyMode).mockReturnValue(false)

        await expect(
            restoreLocalBackup(db, buildPayload(), {
                userId: LOCAL_USER_ID,
                targetWorkspaceId: LOCAL_WORKSPACE_ID,
            })
        ).rejects.toThrow(/require connectivity/i)
    })
})
