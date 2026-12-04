// Cross-cutting API types consumed by every layer (lib/domain/platform/app included).
// Feature-specific shapes live in `src/features/<feature>/types.ts` (RF11).

import type { SupportedCurrency } from '../currencies'

// Re-exported so every existing `import type { SupportedCurrency } from '@lib/types/api'`
// call-site keeps working while `lib/currencies.ts` stays the single source of truth.
export type { SupportedCurrency }

export interface ApiResponse<T> {
    success: boolean
    data: T
}

export type DateFormat = 'dd/mm/yy' | 'yy/mm/dd' | 'mm/dd/yy'

export interface LegalAcceptance {
    termsVersion: string
    privacyVersion: string
    acceptedAt: string
    ageAttested: boolean
}

export interface LegalVersions {
    termsVersion: string
    privacyVersion: string
}

export interface NotificationPreferences {
    billRemindersEnabled: boolean
    billReminderDaysBefore: number
    /** Master switch for every notification type. Defaults to `true`. */
    enabled?: boolean
    budgetAlertsEnabled?: boolean
    /** Percentage of a budget that triggers a `budget_threshold` alert (server clamps 1..=100). */
    budgetAlertThresholdPercent?: number
    maintenanceRemindersEnabled?: boolean
    /** Off by default so a sync burst cannot spam the notification centre. */
    syncNotificationsEnabled?: boolean
    savingsMilestoneEnabled?: boolean
    workspaceInviteEnabled?: boolean
}

export interface User {
    _id: string
    fullName: string
    email: string
    timezone?: string
    preferredCurrency?: SupportedCurrency
    dateFormat?: DateFormat
    pageSize?: number
    notificationPreferences?: NotificationPreferences
    exchangeRates?: Record<string, number>
    isEmailVerified?: boolean
    /** Absent for accounts created before versioned consent shipped - they re-accept once. */
    legalAcceptance?: LegalAcceptance
    /** The currently published versions, sent by the server so the client can spot a stale one. */
    legalVersions?: LegalVersions
}

export type ExchangeRateMap = Record<string, number>

export interface PaginationMeta {
    totalIncomes?: number
    totalExpenses?: number
    totalTransactions?: number
    pageNumber: number
    totalPages: number
    limit: number
}

export interface Receipt {
    _id: string
    originalFilename: string
    mimeType: string
    size: number
    createdAt?: string
    /** Issue #25: server-assigned metadata version, present on synced/pulled receipts. */
    updatedAt?: string
    /** Issue #25: the owning workspace; the upload response and pulled metadata both carry it. */
    workspaceId?: string
}

// --- Legacy Income/Expense models (frozen; superseded by the unified Transaction) ---

export interface Income {
    _id: string
    userId: string
    title: string
    amount: number
    date: string
    source?: string
    description?: string
    category?: string
    icon?: string
}

export interface Expense {
    _id: string
    userId: string
    title: string
    amount: number
    category: string
    date: string
    description?: string
    paymentMethod?: string
    recurring?: string
    tags?: string[]
}

export interface PaginatedIncome {
    data: Income[]
    meta: PaginationMeta
}

export interface PaginatedExpense {
    data: Expense[]
    meta: PaginationMeta
}

export interface IncomeFormData {
    title: string
    amount: string
    date: string
    source: string
    description: string
    category: string
}

export interface ExpenseFormData {
    title: string
    amount: string
    category: string
    date: string
    description: string
    paymentMethod: string
    recurring: string
    tags: string
}

// --- Backup (consumed by the local-first engine in domain/ as well as the settings UI) ---

export interface BackupEntityCounts {
    accounts: number
    categories: number
    tags: number
    budgets: number
    savingsGoals: number
    savingsGoalContributions: number
    recurringRules: number
    categorizationRules: number
    transactionTemplates: number
    transactions: number
    receipts: number
}

export interface BackupRestorePreview {
    valid: boolean
    version: number
    exportedAt: string | null
    sourceScope: { workspaceId: string | null }
    targetScope: { workspaceId: string | null }
    counts: BackupEntityCounts
    warnings: string[]
    errors: string[]
}

export interface BackupRestoreResult {
    created: BackupEntityCounts
    idMapping: Record<string, string>
}
