import React, { useEffect, useState } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { FiDownloadCloud, FiX } from 'react-icons/fi'
import { BRAND } from '@lib/brand'
import { publishPwaUpdate } from '@lib/pwaUpdateState'

/**
 * Registers the service worker (Sprint 13.8) and surfaces the two states `virtual:pwa-register/react`
 * tracks: a new version waiting to activate ("needRefresh" - `registerType: 'prompt'` in
 * vite.config.ts means we must ask, not auto-reload out from under the user mid-edit) and the
 * first-install precache finishing ("offlineReady").
 *
 * This is the web-only prompt (`App.tsx` renders `DesktopUpdatePrompt` under Tauri instead), and
 * the web build runs with `VITE_LOCAL_FIRST=false` - so "offlineReady" means the app *shell* is
 * cached and will open without a connection, NOT that your data is available offline. The copy
 * below is worded for that (V6): it promises a load, not a working offline session.
 *
 * Issue #77: this component is the only service-worker registration call site. It publishes the
 * update state into `@lib/pwaUpdateState` so Settings can show it after this toast is dismissed,
 * and dismissal is local state - the waiting worker is still there, so `needRefresh` must stay
 * true.
 */
const UpdatePrompt: React.FC = () => {
    const {
        offlineReady: [offlineReady],
        needRefresh: [needRefresh],
        updateServiceWorker,
    } = useRegisterSW({
        onRegisterError: (error) => {
            console.error('Service worker registration failed', error)
        },
    })
    const [dismissed, setDismissed] = useState<'offline' | 'refresh' | null>(null)

    useEffect(() => {
        publishPwaUpdate({
            needRefresh,
            offlineReady,
            applyUpdate: () => updateServiceWorker(true),
        })
    }, [needRefresh, offlineReady, updateServiceWorker])

    // A dismissal only hides the state that was showing; a later update brings the prompt back.
    useEffect(() => {
        setDismissed((current) => {
            if (current === 'refresh' && !needRefresh) return null
            if (current === 'offline' && !offlineReady) return null
            return current
        })
    }, [needRefresh, offlineReady])

    const showRefresh = needRefresh && dismissed !== 'refresh'
    const showOffline = offlineReady && dismissed !== 'offline'

    if (!showOffline && !showRefresh) return null

    return (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 rounded-xl border border-border bg-surface px-4 py-3 shadow-xl max-w-[calc(100vw-2rem)]">
            <FiDownloadCloud size={18} className="shrink-0 text-accent" />
            <p className="text-sm text-fg">
                {showRefresh
                    ? `A new version of ${BRAND.name} is available.`
                    : `${BRAND.name} is installed and will open even without a connection.`}
            </p>
            {showRefresh && (
                <button
                    type="button"
                    onClick={() => void updateServiceWorker(true)}
                    className="shrink-0 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-on-accent hover:bg-accent-hover transition-colors"
                >
                    Reload
                </button>
            )}
            <button
                type="button"
                onClick={() => setDismissed(showRefresh ? 'refresh' : 'offline')}
                aria-label="Dismiss"
                className="shrink-0 text-fg-muted hover:text-fg transition-colors"
            >
                <FiX size={16} />
            </button>
        </div>
    )
}

export default UpdatePrompt
