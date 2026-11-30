/**
 * One deterministic renderer for a sinking-fund plan, used by the rule card (`rule`), the savings
 * goal card (`goal`) and the budget envelope row (`envelope`). Because all three views render the
 * same `LocalSinkingFundDerivation`, the numbers cannot drift between surfaces (issue #24).
 *
 * Presentation only: `fromMinorUnits` + `formatCurrency`, no data access.
 */

import React from 'react'
import { fromMinorUnits } from '@shared/money'
import { formatCurrency } from '@lib/format'
import type { LocalSinkingFundDerivation } from '@domain/sinkingFunds'

export type SinkingFundSummaryVariant = 'rule' | 'goal' | 'envelope'

export interface SinkingFundSummaryProps {
    plan: LocalSinkingFundDerivation
    variant: SinkingFundSummaryVariant
}

const money = (minor: number, currency: string): string =>
    formatCurrency(fromMinorUnits(minor), currency)

const SinkingFundSummary: React.FC<SinkingFundSummaryProps> = ({ plan, variant }) => {
    const catchUpNeeded = plan.requiredMonthlyToCatchUpMinor > plan.monthlySetAsideMinor

    return (
        <div
            data-testid={`sinking-fund-${variant}-${plan.ruleId}`}
            className="mt-2 rounded-lg border border-border-subtle bg-surface/30 px-3 py-2 space-y-0.5"
        >
            <p className="text-xs text-fg-secondary">
                <span className="text-fg-muted">{plan.ruleTitle} · </span>
                Set aside {money(plan.monthlySetAsideMinor, plan.currency)}/mo
            </p>
            <p className="text-[11px] text-fg-muted">
                Funded {money(plan.fundedMinor, plan.currency)} of{' '}
                {money(plan.amountMinor, plan.currency)}
                {' · '}
                {plan.isFunded ? (
                    <span className="text-emerald-300">fully funded</span>
                ) : (
                    <span className="text-expense">
                        {money(plan.gapMinor, plan.currency)} gap
                    </span>
                )}
            </p>
            {catchUpNeeded && (
                <p className="text-[11px] text-warning">
                    {plan.monthsUntilDue === 0
                        ? `Catch up ${money(plan.requiredMonthlyToCatchUpMinor, plan.currency)} this month`
                        : `Catch up ${money(plan.requiredMonthlyToCatchUpMinor, plan.currency)}/mo over ${plan.monthsUntilDue} months`}
                </p>
            )}
            {plan.isInArrears && (
                <span className="inline-block rounded-full bg-expense/10 border border-negative/20 px-2 py-0.5 text-[10px] text-expense">
                    In arrears
                </span>
            )}
            {plan.targetMissing && (
                <p className="text-[11px] text-fg-muted">Linked target not found</p>
            )}
        </div>
    )
}

export default SinkingFundSummary
