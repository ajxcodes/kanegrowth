/**
 * Local-first read hook for the derived sinking-fund plans (issue #24).
 *
 * `useLocalQuery` over every table the derivation touches. Returns empty results when
 * `VITE_LOCAL_FIRST` is off (or the local read fails) so the page cannot gain a new blocking read,
 * and refetches when the viewed month, workspace or timezone changes — the `useLocalQuery` table
 * key alone does not react to those.
 */

import { useCallback, useEffect } from 'react'
import { useLocalQuery } from '@platform/db/useLocalQuery'
import { useUser } from '@/app/providers/useUser'
import { useWorkspace } from '@/app/providers/useWorkspace'
import { isLocalFirstEnabled } from '@lib/localFirstFlag'
import { monthKeyForDate } from '@domain/envelope'
import { DEFAULT_TIMEZONE } from '@shared/timezone'
import {
    listLocalSinkingFunds,
    type LocalSinkingFundDerivation,
    type LocalSinkingFundOptions,
    type LocalSinkingFundsResult,
} from '@domain/sinkingFunds'
import type { LocalDb } from '@platform/db/LocalDb'

const TABLES = [
    'recurringRules',
    'savingsGoals',
    'categories',
    'transactions',
    'envelopeAssignments',
] as const

const EMPTY_OPTIONS: LocalSinkingFundOptions = { goals: [], envelopes: [] }
const EMPTY_RESULT: LocalSinkingFundsResult = { plans: [], options: EMPTY_OPTIONS }

export interface UseSinkingFundsOptions {
    /** `'YYYY-MM'` month the envelope balances are evaluated for; defaults to the current month. */
    month?: string
}

export interface UseSinkingFundsResult {
    plans: LocalSinkingFundDerivation[]
    options: LocalSinkingFundOptions
    loading: boolean
    error: string | null
    refetch: () => Promise<void>
}

export const useSinkingFunds = (options: UseSinkingFundsOptions = {}): UseSinkingFundsResult => {
    const { user } = useUser()
    const { activeWorkspaceId } = useWorkspace()
    const localFirst = isLocalFirstEnabled()
    const workspaceId = activeWorkspaceId ?? null
    const timezone = user?.timezone?.trim() || DEFAULT_TIMEZONE
    const month = options.month || monthKeyForDate(new Date().toISOString(), timezone)

    const fetcher = useCallback(
        async (db: LocalDb): Promise<LocalSinkingFundsResult> => {
            if (!localFirst) return EMPTY_RESULT
            return listLocalSinkingFunds(db, { month, workspaceId, timezone, now: new Date() })
        },
        [localFirst, month, workspaceId, timezone]
    )

    const localQuery = useLocalQuery<LocalSinkingFundsResult>([...TABLES], fetcher)

    // `useLocalQuery` only keys on the table list, so month/workspace/timezone changes need an
    // explicit refetch.
    useEffect(() => {
        void localQuery.refetch()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [month, workspaceId, timezone])

    return {
        plans: localQuery.data?.plans ?? EMPTY_RESULT.plans,
        options: localQuery.data?.options ?? EMPTY_OPTIONS,
        loading: localQuery.loading,
        error: localQuery.error,
        refetch: localQuery.refetch,
    }
}
