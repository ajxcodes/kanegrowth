import React from 'react'
import BrandLogo from '@ui/BrandLogo'
import { useAppMode } from '@/app/providers/useAppMode'
import { chooseLocalOnly, chooseSignIn, switchToLocalOnly } from './appModeActions'

/**
 * Issue #41 §2.7: the desktop app's unauthenticated root. A fresh install gets the first-run
 * choice (local-only is the primary path); a desktop install already in cloud mode gets the
 * sign-in / create-account pair plus a way back to local-only.
 */
const DesktopWelcomePage: React.FC = () => {
    const { mode } = useAppMode()
    const cloudMode = mode === 'cloud'

    return (
        <div
            data-testid="desktop-welcome"
            className="relative min-h-screen bg-page text-text-primary flex items-center justify-center overflow-hidden kg-safe-pad-x kg-safe-pad-y"
        >
            <div className="landing-glow pointer-events-none absolute inset-0" aria-hidden="true" />
            <div className="relative w-full max-w-lg text-center px-4 py-8">
                <div className="mb-8 flex justify-center">
                    <BrandLogo size="md" showTagline linkTo="/" />
                </div>

                <div className="card-elevated p-6 sm:p-8">
                    <h1 className="font-display text-3xl font-bold tracking-tight text-balance">
                        Welcome to KaneGrowth
                    </h1>
                    <p className="mt-3 text-sm leading-relaxed text-text-secondary">
                        This app works fully on this device. Your household, budgets and transactions
                        stay here. Signing in is optional, and only needed if you want to sync across
                        devices.
                    </p>

                    <div className="mt-6 space-y-3">
                        {cloudMode ? (
                            <>
                                <button
                                    type="button"
                                    onClick={() => chooseSignIn({ next: '/login' })}
                                    className="btn-primary w-full"
                                >
                                    Sign in
                                </button>
                                <button
                                    type="button"
                                    onClick={() => chooseSignIn({ next: '/signup' })}
                                    className="btn-secondary w-full"
                                >
                                    Create account
                                </button>
                                <button
                                    type="button"
                                    onClick={switchToLocalOnly}
                                    className="btn-ghost w-full"
                                >
                                    Use KaneGrowth without an account
                                </button>
                            </>
                        ) : (
                            <>
                                <button
                                    type="button"
                                    onClick={chooseLocalOnly}
                                    className="btn-primary w-full"
                                >
                                    Continue without an account
                                </button>
                                <div className="flex flex-col gap-2 sm:flex-row">
                                    <button
                                        type="button"
                                        onClick={() => chooseSignIn({ next: '/login' })}
                                        className="btn-secondary flex-1"
                                    >
                                        Sign in
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => chooseSignIn({ next: '/signup' })}
                                        className="btn-secondary flex-1"
                                    >
                                        Create account
                                    </button>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            </div>
        </div>
    )
}

export default DesktopWelcomePage
