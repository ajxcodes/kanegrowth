/**
 * Sinking funds — local read model (issue #24).
 *
 * Reads a recurring expense rule's interval + amount, derives the monthly set-aside, resolves the
 * funded balance of the linked savings goal or sinking-fund/savings envelope, and returns one
 * normalized plan per eligible rule. Follows the `@domain/subscriptions` pattern: a pure-ish read
 * model over `LocalDb` with no React and no SQL.
 *
 * No derived value is persisted — the rule document only carries the optional link fields
 * (`sinkingFundTargetType` / `sinkingFundTargetId`), which ride inside the synced `data` blob, so a
 * second client pulling the same rule, goal and envelope computes identical numbers.
 */

import type { LocalDb } from '@platform/db/LocalDb'
import { Repository } from '@platform/db/repositories/Repository'
import { computeEnvelopeMonthView, monthKeyForDate } from '@domain/envelope'
import { computeSinkingFundPlan } from '@shared/sinkingFunds'
import { DEFAULT_TIMEZONE } from '@shared/timezone'
import type { RecurringInterval } from '@shared/types'
import type {
    LocalCategory,
    LocalEnvelopeAssignment,
    LocalRecurringRule,
    LocalSavingsGoal,
    LocalTransaction,
} from './types'

const recurringRepo = new Repository<LocalRecurringRule>('recurringRules')
const goalsRepo = new Repository<LocalSavingsGoal>('savingsGoals')
const categoriesRepo = new Repository<LocalCategory>('categories')
const transactionsRepo = new Repository<LocalTransaction>('transactions')
const assignmentsRepo = new Repository<LocalEnvelopeAssignment>('envelopeAssignments')

export type SinkingFundTargetType = 'goal' | 'envelope'

/** One bill's derivation, shared verbatim by the rule card, goal card and envelope row. */
export interface LocalSinkingFundDerivation {
    ruleId: string
    ruleTitle: string
    currency: string
    interval: RecurringInterval
    nextDueDate: string
    amountMinor: number
    monthlySetAsideMinor: number
    targetType: SinkingFundTargetType | null
    targetId: string | null
    targetName: string | null
    targetMissing: boolean
    fundedMinor: number
    gapMinor: number
    monthsUntilDue: number
    requiredMonthlyToCatchUpMinor: number
    isInArrears: boolean
    isFunded: boolean
}

export interface SinkingFundTargetOption {
    id: string
    name: string
}

export interface LocalSinkingFundOptions {
    goals: SinkingFundTargetOption[]
    envelopes: SinkingFundTargetOption[]
}

export interface LocalSinkingFundsResult {
    plans: LocalSinkingFundDerivation[]
    options: LocalSinkingFundOptions
}

export interface SinkingFundsLocalOptions {
    /** `'YYYY-MM'` month whose envelope balances are evaluated; defaults to the current month. */
    month?: string
    workspaceId?: string | null
    timezone?: string
    now?: Date
}

const workspaceMatch = (
    record: { workspaceId?: string | null },
    workspaceId: string | null
): boolean => (record.workspaceId ?? null) === workspaceId

const isSinkingFundEnvelope = (category: LocalCategory): boolean =>
    !category.isArchived && (category.envelopeType === 'sinking_fund' || category.envelopeType === 'savings')

const normalizeTargetType = (value: unknown): SinkingFundTargetType | null =>
    value === 'goal' || value === 'envelope' ? value : null

/**
 * Local counterpart to the derived sinking-fund view. Eligible rules are expense, non-archived,
 * non-cancelled rules in the active workspace (paused rules still show a set-aside because the bill
 * remains an obligation). Unlinked rules are included so the rule card can still show the derived
 * set-aside; plans whose monthly set-aside is `0` are dropped.
 */
export const listLocalSinkingFunds = async (
    db: LocalDb,
    options: SinkingFundsLocalOptions = {}
): Promise<LocalSinkingFundsResult> => {
    const workspaceId = options.workspaceId ?? null
    const timezone = options.timezone ?? DEFAULT_TIMEZONE
    const now = options.now ?? new Date()
    const month = options.month ?? monthKeyForDate(now.toISOString(), timezone)

    const [rules, goals, categories, transactions, assignments] = await Promise.all([
        recurringRepo.list(db),
        goalsRepo.list(db),
        categoriesRepo.list(db),
        transactionsRepo.list(db),
        assignmentsRepo.list(db),
    ])

    const envelopeView = computeEnvelopeMonthView({
        month,
        timezone,
        workspaceId,
        categories,
        transactions,
        assignments,
    })

    const goalById = new Map<string, LocalSavingsGoal>()
    for (const goal of goals) {
        if (workspaceMatch(goal, workspaceId)) goalById.set(goal._id, goal)
    }
    const envelopeRowById = new Map(envelopeView.envelopes.map((row) => [row.envelopeId, row]))

    const optionsGoals: SinkingFundTargetOption[] = goals
        .filter((goal) => workspaceMatch(goal, workspaceId) && goal.status !== 'archived')
        .map((goal) => ({ id: goal._id, name: goal.name }))
        .sort((a, b) => a.name.localeCompare(b.name))

    const optionsEnvelopes: SinkingFundTargetOption[] = categories
        .filter(isSinkingFundEnvelope)
        .map((category) => ({ id: category._id, name: category.name }))
        .sort((a, b) => a.name.localeCompare(b.name))

    const eligibleRules = rules
        .filter((rule) => workspaceMatch(rule, workspaceId))
        .filter((rule) => rule.type === 'expense' && !rule.isArchived && !rule.isCancelled)
        .sort((a, b) => {
            const byDate = a.nextDueDate.localeCompare(b.nextDueDate)
            return byDate !== 0 ? byDate : a._id.localeCompare(b._id)
        })

    const plans: LocalSinkingFundDerivation[] = []
    for (const rule of eligibleRules) {
        const targetType = normalizeTargetType(rule.sinkingFundTargetType)
        const targetId = targetType && rule.sinkingFundTargetId ? rule.sinkingFundTargetId : null
        const resolvedType = targetId ? targetType : null

        let targetName: string | null = null
        let targetMissing = false
        let fundedMinor = 0

        if (resolvedType === 'goal' && targetId) {
            const goal = goalById.get(targetId)
            const usableGoal = goal && goal.status !== 'archived' ? goal : null
            targetMissing = usableGoal === null
            targetName = usableGoal?.name ?? null
            fundedMinor = usableGoal ? Math.max(0, usableGoal.currentAmount) : 0
        } else if (resolvedType === 'envelope' && targetId) {
            const row = envelopeRowById.get(targetId)
            targetMissing = !row
            targetName = row?.name ?? null
            fundedMinor = row ? Math.max(0, row.availableMinor) : 0
        }

        const plan = computeSinkingFundPlan({
            amountMinor: rule.amount,
            interval: rule.interval,
            customIntervalDays: rule.customIntervalDays,
            nextDueDate: rule.nextDueDate,
            fundedMinor,
            now,
        })

        if (plan.monthlySetAsideMinor <= 0) continue

        plans.push({
            ruleId: rule._id,
            ruleTitle: rule.title,
            currency: rule.currency,
            interval: rule.interval,
            nextDueDate: rule.nextDueDate,
            amountMinor: rule.amount,
            monthlySetAsideMinor: plan.monthlySetAsideMinor,
            targetType: resolvedType,
            targetId: resolvedType ? targetId : null,
            targetName,
            targetMissing,
            fundedMinor: plan.fundedMinor,
            gapMinor: plan.gapMinor,
            monthsUntilDue: plan.monthsUntilDue,
            requiredMonthlyToCatchUpMinor: plan.requiredMonthlyToCatchUpMinor,
            isInArrears: plan.isInArrears,
            isFunded: plan.isFunded,
        })
    }

    return {
        plans,
        options: { goals: optionsGoals, envelopes: optionsEnvelopes },
    }
}
