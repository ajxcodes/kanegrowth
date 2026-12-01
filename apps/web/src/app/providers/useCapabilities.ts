import { useMemo } from 'react'
import { deriveCapabilities, type Capabilities } from '@lib/capabilities'
import { isTauriRuntime } from '@lib/isTauri'
import { useAppMode } from './useAppMode'

/** Issue #41 §2.5: the React accessor every cloud-only surface gates on. */
export const useCapabilities = (): Capabilities => {
    const { mode } = useAppMode()
    const isTauri = isTauriRuntime()
    return useMemo(() => deriveCapabilities({ mode, isTauri }), [mode, isTauri])
}
