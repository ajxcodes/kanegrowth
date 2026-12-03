import React, { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import BrandLogo from '../BrandLogo'
import LedgerPulse from '../LedgerPulse'
import { deriveCapabilities } from '@lib/capabilities'
import { getAppModeSnapshot } from '@lib/appMode'
import { isTauriRuntime } from '@lib/isTauri'

interface AuthLayoutProps {
    children: ReactNode
}

const AuthLayout: React.FC<AuthLayoutProps> = ({ children }) => {
    // `ui/` may not import the app-layer hook. Mode changes always reload, so a one-shot
    // derivation is sufficient here (same capability table, no subscription needed).
    const caps = deriveCapabilities({
        mode: getAppModeSnapshot().mode,
        isTauri: isTauriRuntime(),
    })
    return (
        <div className="relative min-h-screen bg-page flex items-center justify-center overflow-hidden kg-safe-pad-x kg-safe-pad-y">
            <div className="landing-glow pointer-events-none absolute inset-0" aria-hidden="true" />
            <div className="relative w-full max-w-md px-4 py-8">
                <div className="mb-8 text-center">
                    <BrandLogo showTagline size="md" linkTo="/" />
                    <LedgerPulse className="max-w-[120px] mx-auto mt-4" />
                </div>

                <div className="card-elevated p-6 sm:p-8">
                    {children}
                </div>

                {caps.desktopDownloadCta && (
                    <p className="mt-6 text-center text-xs text-text-muted-bright">
                        Prefer an installed app?{' '}
                        <Link to="/download" className="font-semibold text-accent hover:underline">
                            Get the desktop app
                        </Link>
                    </p>
                )}
            </div>
        </div>
    )
}

export default AuthLayout
