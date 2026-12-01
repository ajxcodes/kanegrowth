import React, { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import axiosInstance from '@lib/axiosInstance'
import { API_PATHS } from '@lib/apiPaths'
import type { ApiResponse, User } from '@lib/types/api'
import type { AuthPayload } from '@features/auth/types'
import { parseAuthPayload } from '@features/auth/parseAuthPayload'
import { getApiErrorMessage } from '@lib/apiError'
import { resetPreferredCurrency, resetDateFormat, setDateFormat, setPreferredCurrency } from '@lib/format'
import { getCachedUser, setCachedUser } from '@platform/offline/cachedUser'
import { setAccessToken } from '@lib/tokenStore'
import { clearStoredRefreshToken, getStoredRefreshToken, storeRefreshToken } from '@lib/refreshTokenStore'
import { clearOfflineGrant, getStoredOfflineGrant, storeOfflineGrant, verifyOfflineGrant } from '@lib/offlineGrant'
import { isNetworkError } from '@platform/offline/reachability'
import { wipeLocalData, type WipeResult } from '@platform/offline/wipeLocalData'
import { exportUnsyncedOps } from '@platform/offline/exportUnsyncedOps'
import { handleTokenRevoked, TOKEN_REVOKED_EVENT } from '@lib/tokenRevokedFlow'
import { getSyncStatus } from '@platform/sync/syncEngine'
import { provisionLocalDb } from '@platform/db/provisionLocalDb'
import { SESSION_EXPIRED_EVENT } from '@lib/sessionEvents'
import { getAppModeSnapshot, isLocalOnlyMode } from '@lib/appMode'
import { getOrCreateLocalProfile, toLocalUser } from '@lib/localProfile'

interface UserContextType {
    user: User | null
    isAuthenticated: boolean
    isInitializing: boolean
    updateUser: (user: User) => void
    clearUser: () => void
    logout: () => Promise<void>
    logoutAllSessions: () => Promise<void>
    deleteAccount: (password: string) => Promise<void>
    restoreSession: () => Promise<void>
}

export const UserContext = createContext<UserContextType | null>(null)

/** BUG-30(d): a local wipe silently cleared a configured PIN - say so, since it's a real change
 *  to how this device unlocks (harmless while the PIN feature is dormant: `pinCleared` is false). */
const notifyIfPinCleared = ({ pinCleared }: WipeResult): void => {
    if (pinCleared) {
        toast.success('The local PIN on this device was removed.')
    }
}

const UserProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [user, setUser] = useState<User | null>(null)
    const [isInitializing, setIsInitializing] = useState(true)
    // SEC-38: set synchronously while the TOKEN_REVOKED flow is running so the SESSION_EXPIRED
    // handler (which fires alongside it) doesn't start a second, racing wipe - the revoked flow
    // already wipes, after offering to export unsynced changes first.
    const revocationInProgress = useRef(false)

    const applyUser = useCallback((userData: User | null) => {
        setUser(userData)
        setCachedUser(userData)
        if (userData?.preferredCurrency) {
            setPreferredCurrency(userData.preferredCurrency)
        } else {
            resetPreferredCurrency()
        }

        if (userData?.dateFormat) {
            setDateFormat(userData.dateFormat)
        } else {
            resetDateFormat()
        }
    }, [])

    const clearUser = useCallback(() => {
        applyUser(null)
        setAccessToken(null)
        void clearOfflineGrant()
        // Desktop keychain-held refresh token (SEC-11 / BUG-24); no-op on the web.
        void clearStoredRefreshToken()
    }, [applyUser])

    /**
     * Issue #41: hydrate the reserved local household identity straight from device storage. No
     * `setCachedUser` - the local profile is the durable source, and caching it would let a later
     * cloud boot mistake it for a server session. Preferences are applied directly so the local
     * user still drives currency/date formatting.
     */
    const applyLocalUser = useCallback(() => {
        const profile = getOrCreateLocalProfile()
        setUser(toLocalUser(profile))
        setPreferredCurrency(profile.preferredCurrency)
        setDateFormat(profile.dateFormat)
    }, [])

    const updateUser = useCallback(
        (userData: User) => {
            // Issue #41: the local profile is the durable source of truth. Caching it as the
            // last-known *server* user would let a later cloud boot treat household preferences
            // as a session remnant, so local mode updates in-memory state only.
            if (isLocalOnlyMode()) {
                setUser(userData)
                if (userData.preferredCurrency) {
                    setPreferredCurrency(userData.preferredCurrency)
                } else {
                    resetPreferredCurrency()
                }
                if (userData.dateFormat) {
                    setDateFormat(userData.dateFormat)
                } else {
                    resetDateFormat()
                }
                return
            }
            applyUser(userData)
        },
        [applyUser]
    )

    const logout = useCallback(async () => {
        if (isLocalOnlyMode()) {
            toast.error('Sign in to sync to manage an account session.')
            return
        }
        try {
            // Desktop sends its keychain-held refresh token so the server can revoke it
            // (SEC-11 / BUG-24); on the web this is null and the cookie is revoked instead.
            const refreshToken = await getStoredRefreshToken()
            await axiosInstance.post(API_PATHS.AUTH.LOGOUT, refreshToken ? { refreshToken } : {})
        } catch {
            // Clear local session even if the server call fails (e.g. offline)
        }
        clearUser()
        notifyIfPinCleared(await wipeLocalData())
    }, [clearUser])

    const logoutAllSessions = useCallback(async () => {
        if (isLocalOnlyMode()) {
            toast.error('Sign in to sync to manage an account session.')
            return
        }
        try {
            await axiosInstance.post(API_PATHS.AUTH.LOGOUT_ALL)
        } catch {
            // Clear local session even if the server call fails (e.g. offline)
        }
        clearUser()
        notifyIfPinCleared(await wipeLocalData())
    }, [clearUser])

    const deleteAccount = useCallback(async (password: string) => {
        if (isLocalOnlyMode()) {
            throw new Error('Account deletion requires an account. Sign in to sync first.')
        }
        await axiosInstance.delete(API_PATHS.AUTH.DELETE_ACCOUNT, { data: { password } })
        clearUser()
        notifyIfPinCleared(await wipeLocalData())
    }, [clearUser])

    const restoreSession = useCallback(async () => {
        const appMode = getAppModeSnapshot()
        if (appMode.mode === 'local') {
            // Fresh Tauri install: stay a guest so the desktop welcome can offer the first-run
            // choice. Isolation is already on (the resolved mode is local) - we just do not
            // hydrate an identity yet.
            if (!appMode.needsFirstRunChoice) {
                applyLocalUser()
            }
            setIsInitializing(false)
            return
        }

        // The access token lives in memory only (S16, SEC-18) and is gone after a reload, so
        // boot always goes through the httpOnly refresh cookie rather than checking for a
        // stored token first. The response carries a fresh token, the user, and a rolled-forward
        // offline grant in one round trip.
        try {
            const storedRefreshToken = await getStoredRefreshToken()
            const response = await axiosInstance.post<ApiResponse<AuthPayload>>(
                API_PATHS.AUTH.REFRESH,
                storedRefreshToken ? { refreshToken: storedRefreshToken } : {}
            )
            const payload = parseAuthPayload(response)
            setAccessToken(payload.token)
            applyUser(payload.user)
            await storeOfflineGrant(payload.offlineGrant)
            if (payload.refreshToken) {
                await storeRefreshToken(payload.refreshToken)
            }
        } catch (error) {
            // A network failure (no server response reached us) is not proof the session is
            // invalid - it just means we can't check. Fall back to the last-known cached user,
            // but only when the signed offline grant actually verifies for that cached user -
            // unlike the old plain expiry date, there is no default-allow path here. A genuine
            // auth rejection (401 with a response, e.g. no/expired refresh cookie) is not a
            // network failure and still clears the session normally.
            const offline = !navigator.onLine || isNetworkError(error)
            const cached = offline ? getCachedUser() : null
            const storedGrant = cached ? await getStoredOfflineGrant() : null
            const grantValid = cached ? await verifyOfflineGrant(storedGrant, cached._id) : false

            if (cached && grantValid) {
                applyUser(cached)
            } else {
                clearUser()
                // SEC-38: a genuine auth rejection at boot (the server answered and the
                // refresh cookie/token is expired or revoked) must also clear the local store,
                // or the next account to sign in on this device reads this one's data. An
                // offline boot where we simply can't check is not a rejection - leave the store
                // for a later online restore, and the sign-in owner check backstops it anyway.
                if (!offline) {
                    notifyIfPinCleared(await wipeLocalData())
                }
            }
            console.error('Session restore failed:', getApiErrorMessage(error))
        } finally {
            setIsInitializing(false)
        }
    }, [applyUser, applyLocalUser, clearUser])

    useEffect(() => {
        void restoreSession()
    }, [restoreSession])

    useEffect(() => {
        const onTokenRevoked = () => {
            // Local-only mode has no server session to revoke, and must never wipe local data.
            if (isLocalOnlyMode()) return
            revocationInProgress.current = true
            void (async () => {
                let hasUnsyncedChanges = false
                try {
                    const status = await getSyncStatus()
                    hasUnsyncedChanges = status.pendingCount > 0
                } catch {
                    // Local-first disabled / local DB unavailable - nothing to check or export.
                }
                try {
                    await handleTokenRevoked({
                        hasUnsyncedChanges,
                        onExportOffer: exportUnsyncedOps,
                        wipe: wipeLocalData,
                    })
                } finally {
                    revocationInProgress.current = false
                }
                clearUser()
            })()
        }

        window.addEventListener(TOKEN_REVOKED_EVENT, onTokenRevoked)
        return () => window.removeEventListener(TOKEN_REVOKED_EVENT, onTokenRevoked)
    }, [clearUser])

    useEffect(() => {
        const onSessionExpired = () => {
            if (isLocalOnlyMode()) return
            clearUser()
            toast.error('Your session has expired. Please sign in again.')
            // SEC-38: an involuntary logout must also clear the local store so it can't be read by
            // the next account on this device. Skipped when the TOKEN_REVOKED flow is handling it -
            // that path wipes too, after offering an export of unsynced changes.
            if (!revocationInProgress.current) {
                void wipeLocalData().then(notifyIfPinCleared)
            }
        }

        window.addEventListener(SESSION_EXPIRED_EVENT, onSessionExpired)
        return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onSessionExpired)
    }, [clearUser])

    const value = useMemo(
        () => ({
            user,
            isAuthenticated: !!user,
            isInitializing,
            updateUser,
            clearUser,
            logout,
            logoutAllSessions,
            deleteAccount,
            restoreSession,
        }),
        [
            user,
            isInitializing,
            updateUser,
            clearUser,
            logout,
            logoutAllSessions,
            deleteAccount,
            restoreSession,
        ]
    )

    return <UserContext.Provider value={value}>{children}</UserContext.Provider>
}

export default UserProvider

/** Called on Login/Signup - the "online sign-in" moment D5's local DB provisioning hooks into. */
export const setAuthSession = async (payload: AuthPayload): Promise<void> => {
    setAccessToken(payload.token)
    await storeOfflineGrant(payload.offlineGrant)
    // Desktop only (SEC-11 / BUG-24): stash the refresh token in the OS keychain so the session
    // survives past the access-token TTL and across relaunches. No-op on the web.
    await storeRefreshToken(payload.refreshToken)
    // SEC-38: pass the signed-in user's id so provisioning wipes-and-reseeds if the local store
    // was last seeded for a different account on this device.
    await provisionLocalDb(payload.user._id)
}

export { parseAuthPayload } from '@features/auth/parseAuthPayload'
