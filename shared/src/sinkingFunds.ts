/**
 * Sinking-fund derivation — pure, dependency-free math shared by every view that shows a
 * recurring bill's monthly set-aside (issue #24).
 *
 * A recurring rule is the source of truth for an irregular expense (insurance, holidays,
 * property tax, maintenance). All amounts are **integer minor units**; nothing here persists a
 * derived value, so two clients reading the same synced rule compute identical numbers.
 *
 * Only `RecurringInterval` is imported, mirroring `./subscriptions`, so this module stays usable
 * from either workspace without pulling platform code in.
 */

import { RecurringInterval } from './types'

/** Occurrences per calendar year for each fixed recurring interval. */
const OCCURRENCES_PER_YEAR: Partial<Record<RecurringInterval, number>> = {
    daily: 365,
    weekly: 52,
    biweekly: 26,
    monthly: 12,
    quarterly: 4,
    yearly: 1,
}

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * Reduces a date-only `YYYY-MM-DD` value or an RFC 3339 timestamp to a UTC calendar date, matching
 * the server's `parse_due_date`. Returns `null` for anything unparseable.
 */
const toUtcCalendarDate = (value: string): Date | null => {
    const trimmed = value.trim()
    const dateOnly = DATE_ONLY_PATTERN.exec(trimmed)
    if (dateOnly) {
        const year = Number(dateOnly[1])
        const month = Number(dateOnly[2])
        const day = Number(dateOnly[3])
        if (month < 1 || month > 12 || day < 1 || day > 31) return null
        const date = new Date(Date.UTC(year, month - 1, day))
        if (Number.isNaN(date.getTime())) return null
        return date
    }
    const parsed = new Date(trimmed)
    if (Number.isNaN(parsed.getTime())) return null
    return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()))
}

/** Strips the time-of-day from an instant, keeping its UTC calendar date. */
const utcDateOnly = (value: Date): Date =>
    new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()))

/**
 * Occurrences per year for an interval: daily 365, weekly 52, biweekly 26, monthly 12,
 * quarterly 4, yearly 1, and custom `365 / customIntervalDays`. `null` when the interval is
 * unknown or a custom interval has no positive day count.
 */
const occurrencesPerYearFor = (
    interval: RecurringInterval,
    customIntervalDays?: number
): number | null => {
    if (interval === 'custom') {
        const days = customIntervalDays ?? 0
        return Number.isFinite(days) && days > 0 ? 365 / days : null
    }
    return OCCURRENCES_PER_YEAR[interval] ?? null
}

/**
 * `monthlySetAsideMinor = ceil(amountMinor × occurrencesPerYear ÷ 12)`.
 *
 * Ceiling rounding means twelve monthly deposits never underfund a yearly bill (`1000` yearly →
 * `84`/mo, not `83.33`). Both the amount and the day count must be positive; anything else
 * derives `0` so a malformed rule can never crash a read model.
 */
export const computeMonthlySetAsideMinor = (
    amountMinor: number,
    interval: RecurringInterval,
    customIntervalDays?: number
): number => {
    if (!Number.isFinite(amountMinor) || amountMinor <= 0) return 0
    const occurrencesPerYear = occurrencesPerYearFor(interval, customIntervalDays)
    if (occurrencesPerYear === null) return 0
    return Math.ceil((amountMinor * occurrencesPerYear) / 12)
}

/**
 * `monthsUntilDue` is the UTC calendar-month difference from today to `nextDueDate`. A future due
 * date is at least 1; a due date today or in the past is 0. Calendar components are used, so a
 * leap-day due date (`2028-02-29` seen from `2028-01-31`) is one month away, not `30`-day math.
 */
export const computeMonthsUntilDue = (nextDueDate: string, now: Date): number => {
    const due = toUtcCalendarDate(nextDueDate)
    if (!due) return 0
    const today = utcDateOnly(now)
    if (due.getTime() <= today.getTime()) return 0
    const months =
        (due.getUTCFullYear() - today.getUTCFullYear()) * 12 +
        (due.getUTCMonth() - today.getUTCMonth())
    return Math.max(1, months)
}

/**
 * `requiredMonthlyToCatchUpMinor = gap === 0 ? 0 : monthsUntilDue === 0 ? gap : ceil(gap ÷ monthsUntilDue)`.
 * A bill due today is not in arrears, but its whole gap is this month's catch-up.
 */
export const computeMonthlyCatchUpMinor = (gapMinor: number, monthsUntilDue: number): number => {
    if (!Number.isFinite(gapMinor) || gapMinor <= 0) return 0
    if (!Number.isFinite(monthsUntilDue) || monthsUntilDue <= 0) return Math.ceil(gapMinor)
    return Math.ceil(gapMinor / monthsUntilDue)
}

export interface SinkingFundPlanInput {
    amountMinor: number
    interval: RecurringInterval
    customIntervalDays?: number
    nextDueDate: string
    fundedMinor: number
    now: Date
}

/** Numeric subset of the derivation shared by the rule, goal and envelope views. */
export interface SinkingFundPlan {
    monthlySetAsideMinor: number
    fundedMinor: number
    gapMinor: number
    monthsUntilDue: number
    requiredMonthlyToCatchUpMinor: number
    isInArrears: boolean
    isFunded: boolean
}

/**
 * Derives the full funding plan for one bill.
 *
 * `fundedMinor = max(0, funded)`, `gapMinor = max(0, amountMinor − fundedMinor)`,
 * `isInArrears = dueDate < today`, `isFunded = gapMinor === 0`. No derived value is persisted.
 */
export const computeSinkingFundPlan = (input: SinkingFundPlanInput): SinkingFundPlan => {
    const amountMinor = Number.isFinite(input.amountMinor)
        ? Math.max(0, Math.trunc(input.amountMinor))
        : 0
    const fundedMinor = Number.isFinite(input.fundedMinor) ? Math.max(0, Math.trunc(input.fundedMinor)) : 0
    const gapMinor = Math.max(0, amountMinor - fundedMinor)
    const monthsUntilDue = computeMonthsUntilDue(input.nextDueDate, input.now)

    const due = toUtcCalendarDate(input.nextDueDate)
    const today = utcDateOnly(input.now)
    const isInArrears = due !== null && due.getTime() < today.getTime()

    return {
        monthlySetAsideMinor: computeMonthlySetAsideMinor(
            amountMinor,
            input.interval,
            input.customIntervalDays
        ),
        fundedMinor,
        gapMinor,
        monthsUntilDue,
        requiredMonthlyToCatchUpMinor: computeMonthlyCatchUpMinor(gapMinor, monthsUntilDue),
        isInArrears,
        isFunded: gapMinor === 0,
    }
}
