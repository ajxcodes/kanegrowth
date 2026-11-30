import { RecurringInterval } from './types'
import { dateStringInTimezone, startOfDayInTimezone } from './timezone'

export type CategorizationMatchType =
    | 'description_contains'
    | 'description_equals'
    | 'description_regex'
    | 'amount_range'
    | 'account_id'

/** Caps that keep user-supplied regexes cheap to compile and to run at import time (no RE2 dependency). */
export const REGEX_PATTERN_MAX_LENGTH = 200
export const REGEX_INPUT_MAX_LENGTH = 2000
const REGEX_CACHE_MAX_ENTRIES = 100

/**
 * Rejects patterns that are invalid, oversized, or exhibit the classic catastrophic-backtracking
 * signatures (`(a+)+`, `(a*)*`, `(a|aa)+`): a quantifier applied to a group that already contains a
 * quantifier, or to a group whose alternation branches overlap. Returns `null` when the pattern is
 * safe to compile, otherwise a human-readable reason suitable for a form error.
 */
export const validateCategorizationRegex = (pattern: string): string | null => {
    if (!pattern.trim()) {
        return 'Match pattern is required'
    }
    if (pattern.length > REGEX_PATTERN_MAX_LENGTH) {
        return `Regex pattern must be ${REGEX_PATTERN_MAX_LENGTH} characters or fewer`
    }
    try {
        new RegExp(pattern, 'i')
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return `Invalid regular expression: ${message}`
    }
    return hasUnsafeNestedQuantifier(pattern)
        ? 'Regex pattern uses nested quantifiers and may be unsafe; simplify it'
        : null
}

/**
 * Lightweight scanner for nested-quantifier ReDoS signatures. Walks the pattern while tracking each
 * open group's quantifier state and alternation branches, skipping escapes and character classes so
 * literal `+`/`*` inside them are not mistaken for quantifiers.
 */
const hasUnsafeNestedQuantifier = (pattern: string): boolean => {
    interface GroupFrame {
        hasQuantifier: boolean
        branches: string[]
        currentBranch: string
    }
    const QUANTIFIER_CHARS = new Set(['+', '*', '?'])
    const isBraceQuantifier = (at: number): { next: number; matched: boolean } => {
        const close = pattern.indexOf('}', at + 1)
        if (close === -1) return { next: at + 1, matched: false }
        const matched = /^\{\d+(,\d*)?\}$/.test(pattern.slice(at, close + 1))
        return { next: matched ? close + 1 : at + 1, matched }
    }
    const stack: GroupFrame[] = []
    const newFrame = (): GroupFrame => ({ hasQuantifier: false, branches: [], currentBranch: '' })
    let index = 0
    while (index < pattern.length) {
        const char = pattern[index]
        if (char === '\\') {
            if (stack.length) stack[stack.length - 1].currentBranch += char + (pattern[index + 1] ?? '')
            index += 2
            continue
        }
        if (char === '[') {
            let cursor = index + 1
            if (pattern[cursor] === '^') cursor += 1
            if (pattern[cursor] === ']') cursor += 1
            while (cursor < pattern.length && pattern[cursor] !== ']') {
                if (pattern[cursor] === '\\') cursor += 1
                cursor += 1
            }
            if (stack.length) stack[stack.length - 1].currentBranch += pattern.slice(index, Math.min(cursor + 1, pattern.length))
            index = cursor + 1
            continue
        }
        if (char === '(') {
            stack.push(newFrame())
            index += 1
            // Group prefixes (`?:`, `?=`, `?!`, `?<=`, `?<!`) are syntax, not a quantifier on the group.
            if (pattern[index] === '?') {
                const rest = pattern.slice(index)
                if (rest.startsWith('?:') || rest.startsWith('?=') || rest.startsWith('?!')) index += 2
                else if (rest.startsWith('?<=') || rest.startsWith('?<!')) index += 3
                else if (rest.startsWith('?P<')) {
                    const greater = pattern.indexOf('>', index)
                    index = greater === -1 ? index + 1 : greater + 1
                } else {
                    index += 1
                }
            }
            continue
        }
        if (char === ')') {
            const frame = stack.pop()
            if (!frame) {
                index += 1
                continue
            }
            frame.branches.push(frame.currentBranch)
            const next = pattern[index + 1]
            let quantifierAfterGroup = QUANTIFIER_CHARS.has(next)
            if (!quantifierAfterGroup && next === '{') {
                quantifierAfterGroup = isBraceQuantifier(index + 1).matched
            }
            if (quantifierAfterGroup) {
                if (frame.hasQuantifier) return true
                const branches = frame.branches.filter((branch) => branch.length > 0)
                for (let a = 0; a < branches.length; a += 1) {
                    for (let b = a + 1; b < branches.length; b += 1) {
                        const shorter = branches[a].length <= branches[b].length ? branches[a] : branches[b]
                        const longer = branches[a].length <= branches[b].length ? branches[b] : branches[a]
                        if (longer.startsWith(shorter)) return true
                    }
                }
            }
            if (stack.length && frame.hasQuantifier) stack[stack.length - 1].hasQuantifier = true
            index += 1
            continue
        }
        if (char === '|') {
            if (stack.length) {
                const frame = stack[stack.length - 1]
                frame.branches.push(frame.currentBranch)
                frame.currentBranch = ''
            }
            index += 1
            continue
        }
        if (QUANTIFIER_CHARS.has(char)) {
            if (stack.length) stack[stack.length - 1].hasQuantifier = true
            index += 1
            continue
        }
        if (char === '{') {
            const brace = isBraceQuantifier(index)
            if (brace.matched) {
                if (stack.length) stack[stack.length - 1].hasQuantifier = true
                index = brace.next
                continue
            }
        }
        if (stack.length) stack[stack.length - 1].currentBranch += char
        index += 1
    }
    return false
}

/**
 * Compiles a validated pattern with the case-insensitive flag only (never `g`, which would make
 * `.test()` stateful via `lastIndex`). Successful and rejected compilations are memoized in a
 * bounded FIFO cache so import-time matching never recompiles the same pattern.
 */
export const compileCategorizationRegex = (pattern: string): RegExp | null => {
    if (regexCache.has(pattern)) {
        return regexCache.get(pattern) ?? null
    }
    let compiled: RegExp | null = null
    if (validateCategorizationRegex(pattern) === null) {
        try {
            compiled = new RegExp(pattern, 'i')
        } catch {
            compiled = null
        }
    }
    regexCache.set(pattern, compiled)
    if (regexCache.size > REGEX_CACHE_MAX_ENTRIES) {
        const oldest = regexCache.keys().next().value
        if (oldest !== undefined) regexCache.delete(oldest)
    }
    return compiled
}

const regexCache = new Map<string, RegExp | null>()

export interface TransactionMatchInput {
    title: string
    description?: string
    amount: number
    accountId: string
    type: string
}

export interface RuleLike {
    isActive: boolean
    matchType: CategorizationMatchType
    matchValue?: string
    amountMin?: number
    amountMax?: number
    accountId?: string
}

const normalizeMatchText = (value: string | undefined): string => (value ?? '').trim().toLowerCase()

const getSearchableText = (input: TransactionMatchInput): string[] => {
    const parts = [input.title, input.description].filter(Boolean) as string[]
    return parts.map((part) => normalizeMatchText(part))
}

export const matchCategorizationRule = (rule: RuleLike, input: TransactionMatchInput): boolean => {
    if (!rule.isActive || input.type === 'transfer') {
        return false
    }

    switch (rule.matchType) {
        case 'description_contains': {
            const needle = normalizeMatchText(rule.matchValue)
            if (!needle) return false
            return getSearchableText(input).some((haystack) => haystack.includes(needle))
        }
        case 'description_equals': {
            const needle = normalizeMatchText(rule.matchValue)
            if (!needle) return false
            return getSearchableText(input).some((haystack) => haystack === needle)
        }
        case 'description_regex': {
            const compiled = compileCategorizationRegex(rule.matchValue ?? '')
            if (!compiled) return false
            // Fail closed: an invalid/unsafe stored pattern is inert, never an exception or a hang.
            return getSearchableText(input).some((text) =>
                compiled.test(text.slice(0, REGEX_INPUT_MAX_LENGTH))
            )
        }
        case 'amount_range': {
            if (rule.amountMin !== undefined && input.amount < rule.amountMin) {
                return false
            }
            if (rule.amountMax !== undefined && input.amount > rule.amountMax) {
                return false
            }
            return true
        }
        case 'account_id': {
            if (!rule.accountId) return false
            return rule.accountId === String(input.accountId)
        }
        default:
            return false
    }
}

/**
 * Advances a recurring rule's next due date by one interval, staying on
 * local midnight in `timezone` for the new date.
 *
 * `current` is expected to already be a local-midnight instant (as produced
 * by `startOfDayInTimezone`). The interval arithmetic runs on the calendar
 * date in `timezone`, via a UTC-anchored proxy date, then converts the
 * result back to a real instant with `startOfDayInTimezone`. Anchoring the
 * arithmetic in plain UTC (rather than adding milliseconds to the instant
 * directly) is what keeps a DST transition inside the interval from
 * shifting the result by the DST delta.
 */
export const advanceNextDueDate = (
    current: Date,
    interval: RecurringInterval,
    customIntervalDays: number | undefined,
    timezone: string
): Date => {
    const [year, month, day] = dateStringInTimezone(current, timezone).split('-').map(Number)
    const anchor = new Date(Date.UTC(year, month - 1, day))

    switch (interval) {
        case 'daily':
            anchor.setUTCDate(anchor.getUTCDate() + 1)
            break
        case 'weekly':
            anchor.setUTCDate(anchor.getUTCDate() + 7)
            break
        case 'biweekly':
            anchor.setUTCDate(anchor.getUTCDate() + 14)
            break
        case 'monthly':
            anchor.setUTCMonth(anchor.getUTCMonth() + 1)
            break
        case 'quarterly':
            anchor.setUTCMonth(anchor.getUTCMonth() + 3)
            break
        case 'yearly':
            anchor.setUTCFullYear(anchor.getUTCFullYear() + 1)
            break
        case 'custom': {
            const days = customIntervalDays
            if (!days || days < 1) {
                throw new Error('customIntervalDays is required for custom intervals')
            }
            anchor.setUTCDate(anchor.getUTCDate() + days)
            break
        }
    }

    return startOfDayInTimezone(anchor.toISOString().slice(0, 10), timezone)
}
