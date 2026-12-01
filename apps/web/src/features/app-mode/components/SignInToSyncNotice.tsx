import React from 'react'
import { FiCloud } from 'react-icons/fi'
import { chooseSignIn } from '../appModeActions'

/**
 * Issue #41 §2.6: the in-page affordance for a cloud-only surface reached in local mode. Kept
 * deliberately explicit ("Sign in to sync") so a deep link never reads as a broken page.
 */
const SignInToSyncNotice: React.FC<{ feature: string }> = ({ feature }) => (
    <div
        data-testid="sign-in-to-sync-notice"
        className="card mx-auto my-8 max-w-xl text-center"
    >
        <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-lg bg-accent-subtle text-accent">
            <FiCloud size={20} />
        </div>
        <h2 className="font-display text-lg font-semibold text-text-primary">
            {feature} needs an account
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-text-secondary">
            You&apos;re using KaneGrowth on this device without an account. Sign in to sync to open
            your account workspace - your local household data stays on this device untouched.
        </p>
        <button
            type="button"
            onClick={() => chooseSignIn({ next: '/login' })}
            className="btn-primary mt-4 inline-flex w-auto px-4"
        >
            Sign in to sync
        </button>
    </div>
)

export default SignInToSyncNotice
