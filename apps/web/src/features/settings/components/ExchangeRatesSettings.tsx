import React from 'react'
import { useCapabilities } from '@/app/providers/useCapabilities'
import AutomaticRatesSettings from './AutomaticRatesSettings'
import CurrencyConverterCard from './CurrencyConverterCard'
import ManualRatesSettings from './ManualRatesSettings'

/**
 * All-modes Exchange rates section (issue #60). Automatic rates, status and the
 * converter are available in every mode; manual pair editing stays cloud-only
 * (local manual-editing parity is a follow-up).
 */
const ExchangeRatesSettings: React.FC = () => {
    const caps = useCapabilities()

    return (
        <div className="space-y-5">
            <p className="section-label">Exchange rates</p>
            <AutomaticRatesSettings />
            <CurrencyConverterCard />
            {caps.manualExchangeRates && <ManualRatesSettings />}
        </div>
    )
}

export default ExchangeRatesSettings
