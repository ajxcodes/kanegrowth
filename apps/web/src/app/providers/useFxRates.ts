import { useContext } from 'react'
import { FxRatesContext, type FxRatesContextValue } from './FxRatesContext'

export const useFxRates = (): FxRatesContextValue => {
  const context = useContext(FxRatesContext)
  if (!context) {
    throw new Error('useFxRates must be used within FxRatesProvider')
  }
  return context
}
