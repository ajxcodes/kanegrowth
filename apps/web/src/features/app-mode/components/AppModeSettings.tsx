import React from 'react'
import toast from 'react-hot-toast'
import { FiDownload, FiLogIn } from 'react-icons/fi'
import { getApiErrorMessage } from '@lib/apiError'
import { useAppMode } from '@/app/providers/useAppMode'
import { useCapabilities } from '@/app/providers/useCapabilities'
import { useLocalBackup } from '@features/settings/hooks/useLocalBackup'
import { chooseSignIn, switchToLocalOnly } from '../appModeActions'

/**
 * Issue #41 §2.8: the Settings section that explains where the data lives and owns the explicit
 * "Sign in to sync" upgrade. It never wipes anything: signing in opens a *separate* account
 * workspace, and moving data across is a user-driven export then import.
 */
const AppModeSettings: React.FC = () => {
    const { mode } = useAppMode()
    const caps = useCapabilities()
    const { exportLocal } = useLocalBackup()

    const handleExport = async () => {
        try {
            await exportLocal()
            toast.success('Backup saved')
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Failed to export a backup'))
        }
    }

    if (mode === 'cloud') {
        // Switching back is a desktop-only transition: the web build is account-first by design.
        if (!caps.switchToLocalOnly) return null
        return (
            <div>
                <p className="section-label mb-3">This device</p>
                <div className="rounded-lg border border-border-subtle bg-bg-secondary/40 p-4">
                    <p className="text-sm text-text-primary">You&apos;re signed in to sync</p>
                    <p className="mt-1 text-sm leading-relaxed text-text-secondary">
                        Your account workspace is synced. A local-only household from this device is
                        kept separately and is never merged or overwritten by signing in.
                    </p>
                    <button
                        type="button"
                        onClick={switchToLocalOnly}
                        className="mt-3 inline-flex items-center gap-2 rounded-lg border border-border-subtle px-3 py-2 text-sm font-medium text-text-muted hover:border-accent/40 hover:text-accent transition-colors"
                    >
                        <FiLogIn size={16} />
                        Switch to local-only mode
                    </button>
                </div>
            </div>
        )
    }

    return (
        <div>
            <p className="section-label mb-3">This device</p>
            <div className="rounded-lg border border-border-subtle bg-bg-secondary/40 p-4">
                <p className="text-sm text-text-primary">Your data lives on this device</p>
                <p className="mt-1 text-sm leading-relaxed text-text-secondary">
                    Nothing leaves this device in local-only mode. Export a backup first if you want
                    a copy of your household records before signing in.
                </p>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <button
                        type="button"
                        onClick={() => void handleExport()}
                        className="inline-flex items-center justify-center gap-2 rounded-lg border border-border-subtle px-3 py-2 text-sm font-medium text-text-muted hover:border-accent/40 hover:text-accent transition-colors"
                    >
                        <FiDownload size={16} />
                        Export a backup
                    </button>
                    {caps.signInToSync && (
                        <button
                            type="button"
                            onClick={() => chooseSignIn({ next: '/login' })}
                            className="inline-flex items-center justify-center gap-2 rounded-lg border border-accent/30 bg-accent-subtle px-3 py-2 text-sm font-medium text-accent hover:bg-accent-subtle transition-colors"
                        >
                            <FiLogIn size={16} />
                            Sign in to sync
                        </button>
                    )}
                </div>
                <p className="mt-3 text-xs leading-relaxed text-text-quiet">
                    Signing in opens a separate account workspace. Your local data is kept intact -
                    bring it across afterwards with Settings → Backup &amp; Restore → Import.
                </p>
            </div>
        </div>
    )
}

export default AppModeSettings
