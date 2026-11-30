import { describe, expect, it } from 'vitest'
import { MemorySqliteDriver } from '@platform/db/MemorySqliteDriver'
import { runMigrations } from '@platform/db/migrations/runMigrations'
import { MIGRATIONS } from '@platform/db/migrations/schema'
import { Repository } from '@platform/db/repositories/Repository'
import type { LocalDb } from '@platform/db/LocalDb'
import {
    computeMonthlyCatchUpMinor,
    computeMonthlySetAsideMinor,
    computeMonthsUntilDue,
    computeSinkingFundPlan,
} from '@shared/sinkingFunds'
import { listLocalSinkingFunds } from '../sinkingFunds'
import type {
    LocalCategory,
    LocalEnvelopeAssignment,
    LocalRecurringRule,
    LocalSavingsGoal,
} from '../types'

/**
 * Issue #24 acceptance criteria for sinking-fund derivation: interval math, ceiling rounding,
 * leap-day month counting, arrears, the zero-floor gap, goal/envelope parity and a pull-shaped seed
 * into a second local database.
 */

const freshDb = async (): Promise<LocalDb> => {
    const db = await MemorySqliteDriver.create()
    await runMigrations(db, MIGRATIONS)
    return db
}

const updatedAt = '2026-11-01T00:00:00.000Z'

const recurringRepo = new Repository<LocalRecurringRule>('recurringRules')
const goalsRepo = new Repository<LocalSavingsGoal>('savingsGoals')
const categoriesRepo = new Repository<LocalCategory>('categories')
const assignmentsRepo = new Repository<LocalEnvelopeAssignment>('envelopeAssignments')

const rule = (
    overrides: Partial<LocalRecurringRule> & { _id: string; title: string }
): LocalRecurringRule => ({
    updatedAt,
    userId: 'user1',
    workspaceId: null,
    type: 'expense',
    amount: 120000,
    currency: 'USD',
    accountId: 'acc-1',
    categoryId: 'cat-insurance',
    interval: 'yearly',
    nextDueDate: '2027-03-01',
    isActive: true,
    isArchived: false,
    isCancelled: false,
    ...overrides,
})

const goal = (overrides: Partial<LocalSavingsGoal> & { _id: string; name: string }): LocalSavingsGoal => ({
    updatedAt,
    userId: 'user1',
    workspaceId: null,
    targetAmount: 120000,
    currentAmount: 30000,
    targetDate: null,
    status: 'active',
    autoContribution: { enabled: false, amount: 0, interval: 'monthly' },
    ...overrides,
})

const envelopeCategory = (
    overrides: Partial<LocalCategory> & { _id: string; name: string }
): LocalCategory => ({
    updatedAt,
    userId: null,
    masterCategoryId: null,
    isArchived: false,
    envelopeType: 'sinking_fund',
    monthlyTargetMinor: 0,
    ...overrides,
})

const assignment = (overrides: Partial<LocalEnvelopeAssignment> & { envelopeId: string }): LocalEnvelopeAssignment => ({
    _id: `assign-${overrides.envelopeId}`,
    updatedAt,
    userId: 'user1',
    workspaceId: null,
    kind: 'assignment',
    month: '2026-11',
    amountMinor: 30000,
    currency: 'USD',
    source: 'manual',
    ...overrides,
})

const options = { month: '2026-11', workspaceId: null, timezone: 'UTC', now: new Date('2026-11-30T00:00:00Z') }

describe('sinking funds: pure derivation', () => {
    it('derives a monthly set-aside from the bill interval and amount', () => {
        expect(computeMonthlySetAsideMinor(120000, 'yearly')).toBe(10000);
        expect(computeMonthlySetAsideMinor(30000, 'quarterly')).toBe(10000);
        expect(computeMonthlySetAsideMinor(12000, 'monthly')).toBe(12000)
        expect(computeMonthlySetAsideMinor(120000, 'weekly')).toBe(520000)
        expect(computeMonthlySetAsideMinor(1200, 'daily')).toBe(36500)
        expect(computeMonthlySetAsideMinor(30000, 'custom', 90)).toBe(10139)
    })

    it('rounds set-asides up so twelve monthly deposits never underfund the bill', () => {
        expect(computeMonthlySetAsideMinor(1000, 'yearly')).toBe(84);
        expect(computeMonthlySetAsideMinor(1000, 'yearly') * 12).toBeGreaterThanOrEqual(1000);
    })

    it('counts a leap-day due date as one calendar month away', () => {
        expect(computeMonthsUntilDue('2028-02-29', new Date('2028-01-31T00:00:00Z'))).toBe(1);
    })

    it('treats a due date today or in the past as zero months away', () => {
        expect(computeMonthsUntilDue('2026-11-30', new Date('2026-11-30T12:00:00Z'))).toBe(0)
        expect(computeMonthsUntilDue('2026-10-01', new Date('2026-11-30T00:00:00Z'))).toBe(0)
    })

    it('requires the full outstanding gap when the bill is in arrears', () => {
        const plan = computeSinkingFundPlan({
            amountMinor: 120000,
            interval: 'yearly',
            nextDueDate: '2026-11-01',
            fundedMinor: 62000,
            now: new Date('2026-11-30T00:00:00Z'),
        })
        expect(plan.requiredMonthlyToCatchUpMinor).toBe(58000);
        expect(plan.isInArrears).toBe(true);
    })

    it('spreads a future gap across the remaining months', () => {
        expect(computeMonthlyCatchUpMinor(90000, 3)).toBe(30000)
        expect(computeMonthlyCatchUpMinor(0, 3)).toBe(0)
    })

    it('never reports a negative funded-vs-due gap', () => {
        const plan = computeSinkingFundPlan({
            amountMinor: 120000,
            interval: 'yearly',
            nextDueDate: '2027-03-01',
            fundedMinor: 150000,
            now: new Date('2026-11-30T00:00:00Z'),
        })
        expect(plan.gapMinor).toBe(0);
        expect(plan.isFunded).toBe(true);
    })
})

describe('sinking funds: local read model', () => {
    it('goal and envelope links derive identical set-asides for identical bills and funding', async () => {
        const db = await freshDb()
        await categoriesRepo.upsertFromServer(db, [
            envelopeCategory({ _id: 'env-insurance', name: 'Insurance envelope' }),
        ])
        await goalsRepo.upsertFromServer(db, [goal({ _id: 'goal-insurance', name: 'Insurance' })])
        await assignmentsRepo.upsertFromServer(db, [
            assignment({ envelopeId: 'env-insurance', amountMinor: 30000 }),
        ])
        await recurringRepo.upsertFromServer(db, [
            rule({
                _id: 'rule-insurance-goal',
                title: 'Home insurance',
                interval: 'yearly',
                amount: 120000,
                sinkingFundTargetType: 'goal',
                sinkingFundTargetId: 'goal-insurance',
            }),
            rule({
                _id: 'rule-insurance-envelope',
                title: 'Home insurance (envelope)',
                interval: 'yearly',
                amount: 120000,
                sinkingFundTargetType: 'envelope',
                sinkingFundTargetId: 'env-insurance',
            }),
        ])

        const { plans } = await listLocalSinkingFunds(db, options)
        const goalPlan = plans.find((plan) => plan.ruleId === 'rule-insurance-goal')!
        const envelopePlan = plans.find((plan) => plan.ruleId === 'rule-insurance-envelope')!

        expect(goalPlan.monthlySetAsideMinor).toBe(envelopePlan.monthlySetAsideMinor);
        expect(goalPlan.gapMinor).toBe(envelopePlan.gapMinor);
        expect(goalPlan.fundedMinor).toBe(30000)
        expect(envelopePlan.fundedMinor).toBe(30000)
        expect(goalPlan.gapMinor).toBe(90000)
    })

    it('a pull-applied rule document yields the same set-aside on a second local database', async () => {
        const firstDb = await freshDb()
        await goalsRepo.upsertFromServer(firstDb, [
            goal({ _id: 'goal-insurance', name: 'Insurance', currentAmount: 30000 }),
        ])
        await recurringRepo.upsertFromServer(firstDb, [
            rule({
                _id: 'rule-insurance',
                title: 'Home insurance',
                sinkingFundTargetType: 'goal',
                sinkingFundTargetId: 'goal-insurance',
            }),
        ])

        const firstClientPlan = (await listLocalSinkingFunds(firstDb, options)).plans.find(
            (plan) => plan.ruleId === 'rule-insurance'
        )!

        // A pull delivers the stored documents verbatim; `upsertFromServer` is the same function the
        // pull loop calls, so the second database sees exactly what a second client would.
        const pulledRules = await recurringRepo.list(firstDb)
        const pulledGoals = await goalsRepo.list(firstDb)

        const secondDb = await freshDb()
        await goalsRepo.upsertFromServer(secondDb, pulledGoals)
        await recurringRepo.upsertFromServer(secondDb, pulledRules)

        const secondClientPlan = (await listLocalSinkingFunds(secondDb, options)).plans.find(
            (plan) => plan.ruleId === 'rule-insurance'
        )!

        expect(secondClientPlan.monthlySetAsideMinor).toBe(firstClientPlan.monthlySetAsideMinor);
        expect(secondClientPlan.gapMinor).toBe(firstClientPlan.gapMinor);
    })

    it('shows unlinked expense rules with a set-aside but skips income, archived and cancelled rules', async () => {
        const db = await freshDb()
        await recurringRepo.upsertFromServer(db, [
            rule({ _id: 'rule-unlinked', title: 'Property tax' }),
            rule({ _id: 'rule-income', title: 'Salary', type: 'income' }),
            rule({ _id: 'rule-archived', title: 'Old bill', isArchived: true }),
            rule({ _id: 'rule-cancelled', title: 'Cancelled bill', isCancelled: true }),
        ])

        const { plans } = await listLocalSinkingFunds(db, options)
        expect(plans.map((plan) => plan.ruleId)).toEqual(['rule-unlinked'])
        expect(plans[0].targetType).toBeNull()
        expect(plans[0].monthlySetAsideMinor).toBe(10000)
    })

    it('reports a missing link target as ungranted funding instead of throwing', async () => {
        const db = await freshDb()
        await recurringRepo.upsertFromServer(db, [
            rule({
                _id: 'rule-orphan',
                title: 'Orphaned bill',
                sinkingFundTargetType: 'envelope',
                sinkingFundTargetId: 'env-missing',
            }),
        ])

        const { plans } = await listLocalSinkingFunds(db, options)
        expect(plans).toHaveLength(1)
        expect(plans[0].targetMissing).toBe(true)
        expect(plans[0].fundedMinor).toBe(0)
        expect(plans[0].gapMinor).toBe(120000)
    })
})
