import React, { useId } from 'react'
import { CURRENCY_OPTIONS } from '@lib/currencies'

interface CurrencySelectProps {
    label?: string
    value: string
    onChange: (value: string) => void
    required?: boolean
    disabled?: boolean
    className?: string
    /** Optional stable test id for control-level e2e/component assertions. */
    selectTestId?: string
}

const CurrencySelect: React.FC<CurrencySelectProps> = ({
    label = 'Currency',
    value,
    onChange,
    required,
    disabled,
    className,
    selectTestId,
}) => {
    const selectId = useId()
    return (
        <div className={className}>
            <label htmlFor={selectId} className="text-[13px] text-fg-secondary">
                {label}
                {required && <span className="text-expense ml-0.5">*</span>}
            </label>
            <div className="input-box mb-0 mt-1">
                <select
                    id={selectId}
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                    required={required}
                    disabled={disabled}
                    data-testid={selectTestId}
                    className="w-full bg-transparent outline-none text-fg"
                >
                    {CURRENCY_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value} className="bg-surface">
                            {option.label}
                        </option>
                    ))}
                </select>
            </div>
        </div>
    )
}

export default CurrencySelect
