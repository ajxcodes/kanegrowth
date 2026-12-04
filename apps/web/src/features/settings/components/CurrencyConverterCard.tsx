import React, { useMemo, useState } from 'react'
import { resolveConversion } from '@domain/fxRates'
import { DEFAULT_CURRENCY, SUPPORTED_CURRENCIES } from '@lib/currencies'
import { formatCurrency } from '@lib/format'
import { useFxRates } from '@/app/providers/useFxRates'
import { useUser } from '@/app/providers/useUser'
import CurrencySelect from '@ui/inputs/CurrencySelect'
import FormField from '@ui/forms/FormField'

const SOURCE_LABELS = {
    manual: 'Manual',
    auto: 'Automatic',
    fallback: 'Not configured (1:1)',
} as const

const formatRate = (value: number): string =>
    new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 }).format(value)

/**
 * Small all-modes converter (issue #60) driven by the same manual → auto →
 * fallback resolver as aggregation, so users get a direct conversion surface
 * instead of only seeing converted totals.
 */
const CurrencyConverterCard: React.FC = () => {
    const { user } = useUser()
    const { manualRates, automaticUsdRates, status } = useFxRates()

    const initialFrom = user?.preferredCurrency ?? DEFAULT_CURRENCY
    const [from, setFrom] = useState<string>(initialFrom)
    const [to, setTo] = useState<string>(
        () => SUPPORTED_CURRENCIES.find((code) => code !== initialFrom) ?? 'EUR'
    )
    const [amount, setAmount] = useState('100')

    const parsedAmount = Number(amount)
    const safeAmount = Number.isFinite(parsedAmount) ? parsedAmount : 0

    const conversion = useMemo(
        () =>
            resolveConversion(safeAmount, from, to, {
                manualRates,
                autoUsdRates: automaticUsdRates,
                autoAsOf: status.providerDate ?? undefined,
            }),
        [safeAmount, from, to, manualRates, automaticUsdRates, status.providerDate]
    )

    return (
        <div className="space-y-3" data-testid="fx-converter">
            <p className="text-sm font-medium text-text-primary">Currency converter</p>

            <FormField
                label="Amount"
                type="number"
                value={amount}
                onChange={setAmount}
                placeholder="100.00"
                step="0.01"
                testId="fx-converter-amount"
            />

            <div className="grid grid-cols-2 gap-3">
                <CurrencySelect
                    label="From"
                    value={from}
                    onChange={setFrom}
                    selectTestId="fx-converter-from"
                />
                <CurrencySelect
                    label="To"
                    value={to}
                    onChange={setTo}
                    selectTestId="fx-converter-to"
                />
            </div>

            <div className="rounded-lg border border-border-subtle bg-bg-secondary px-3 py-2">
                <p className="text-sm font-semibold text-accent" data-testid="fx-converter-result">
                    {formatCurrency(conversion.convertedAmount, to)}
                </p>
                <p className="text-xs text-text-muted" data-testid="fx-converter-rate">
                    1 {from} = {formatRate(conversion.rateApplied)} {to}
                </p>
                <p className="text-[11px] text-text-muted">
                    <span data-testid="fx-converter-source">{SOURCE_LABELS[conversion.source]}</span>
                    {conversion.asOf && (
                        <>
                            {' '}
                            · as of <span data-testid="fx-converter-asof">{conversion.asOf}</span>
                        </>
                    )}
                </p>
            </div>
        </div>
    )
}

export default CurrencyConverterCard
