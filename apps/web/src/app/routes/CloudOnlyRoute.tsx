import React from 'react'
import { Navigate } from 'react-router-dom'
import { isLocalOnlyMode } from '@lib/appMode'
import SignInToSyncNotice from '@features/app-mode/components/SignInToSyncNotice'

/**
 * Issue #41 §2.6: auth entry points are cloud-only. In local mode they bounce to the app root
 * (which renders the desktop welcome / local dashboard) instead of posting to endpoints the mode
 * deliberately forbids.
 */
export const CloudOnlyRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    if (isLocalOnlyMode()) {
        return <Navigate to="/" replace />
    }
    return <>{children}</>
}

/**
 * Same rule for pages deep-linked from local mode: render an explicit "Sign in to sync"
 * affordance in place of the page rather than letting its data hooks error.
 */
export const CloudOnlyPage: React.FC<{ feature: string; children: React.ReactNode }> = ({
    feature,
    children,
}) => {
    if (isLocalOnlyMode()) {
        return <SignInToSyncNotice feature={feature} />
    }
    return <>{children}</>
}

export default CloudOnlyRoute
