import { useEffect, useState } from 'react'
import { getAppModeSnapshot, subscribeAppMode, type AppModeSnapshot } from '@lib/appMode'

/**
 * React seam over the runtime app-mode store. No module-level cache: the initial read happens per
 * mount so tests that clear `localStorage` between cases see a fresh resolution.
 */
export const useAppMode = (): AppModeSnapshot => {
    const [snapshot, setSnapshot] = useState<AppModeSnapshot>(() => getAppModeSnapshot())

    useEffect(() => subscribeAppMode(() => setSnapshot(getAppModeSnapshot())), [])

    return snapshot
}
