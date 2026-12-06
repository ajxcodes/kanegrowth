export type RecurringInterval =
    | 'daily'
    | 'weekly'
    | 'biweekly'
    | 'monthly'
    | 'quarterly'
    | 'yearly'
    | 'custom'

export type RecurringRuleType = 'income' | 'expense'

export interface RecurringRule {
    _id: string
    userId: string
    workspaceId?: string | null
    title: string
    type: RecurringRuleType
    amount: number
    currency: string
    accountId: string
    categoryId: string
    interval: RecurringInterval
    customIntervalDays?: number
    nextDueDate: string
    description?: string
    paymentMethod?: string
    tags?: string[]
    isActive: boolean
    isArchived: boolean
    isCancelled: boolean
    /** Optional sinking-fund link (issue #24): the goal or envelope this bill funds. */
    sinkingFundTargetType?: 'goal' | 'envelope' | null
    sinkingFundTargetId?: string | null
    createdAt?: string
    updatedAt?: string
}

export interface RecurringRuleFormData {
    title: string
    type: RecurringRuleType
    amount: string
    currency: string
    accountId: string
    categoryId: string
    interval: RecurringInterval
    customIntervalDays: string
    nextDueDate: string
    description: string
    paymentMethod: string
    tags: string[]
    isActive: boolean
    /** `''` means "not linked"; otherwise the target kind chosen in the "Sinking fund target" select. */
    sinkingFundTargetType: '' | 'goal' | 'envelope'
    /** Target record id; `''` when unlinked. */
    sinkingFundTargetId: string
}
