import axios, { AxiosError, AxiosRequestConfig, InternalAxiosRequestConfig } from 'axios'
import { BASE_URL } from './apiPaths'
import { isLocalOnlyMode } from './appMode'
import { TOKEN_REVOKED_EVENT } from './tokenRevokedFlow'
import { getAccessToken, setAccessToken } from './tokenStore'
import { storeOfflineGrant } from './offlineGrant'
import { SESSION_EXPIRED_EVENT } from './sessionEvents'
import { getStoredRefreshToken, storeRefreshToken } from './refreshTokenStore'
import { getBuildMetadata } from './buildMetadata'
import { extractCompatibility, publishCompatibility } from './serverCompatibility'

const client = axios.create({
    baseURL: BASE_URL,
    timeout: 10000,
    headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
    },
    withCredentials: true,
})

/**
 * Issue #50 (AC9): every request identifies the build that sent it. The server enforces the
 * supported window on data routes from these headers, and rejected pairs are recorded with the
 * client version so deprecation decisions stay evidence-based.
 */
const applyCompatibilityHeaders = (headers: InternalAxiosRequestConfig['headers']): void => {
    const metadata = getBuildMetadata()
    headers['X-KG-Client-Version'] = metadata.displayVersion
    headers['X-KG-Api-Version'] = String(metadata.apiVersion)
}

/** Plain-object variant for requests that bypass the instance (the direct token refresh). */
const compatibilityHeaderObject = (): Record<string, string> => {
    const metadata = getBuildMetadata()
    return {
        'X-KG-Client-Version': metadata.displayVersion,
        'X-KG-Api-Version': String(metadata.apiVersion),
    }
}

interface RetryableRequest extends InternalAxiosRequestConfig {
    _retry?: boolean
}

const WRITE_METHODS = new Set(['post', 'put', 'patch', 'delete'])

/** Workspace-scoped writes are attached via `buildWorkspaceBodyFields`/`buildWorkspaceQueryParams`
 * (`utils/workspaceScope.ts`) as a plain `workspaceId` body field or query param - never on
 * `FormData` bodies (receipt upload has no workspace scoping of its own). */
const isWorkspaceScopedWrite = (config: InternalAxiosRequestConfig): boolean => {
    const method = config.method?.toLowerCase()
    if (!method || !WRITE_METHODS.has(method)) return false

    const bodyWorkspaceId =
        config.data && typeof config.data === 'object' && !(config.data instanceof FormData)
            ? (config.data as Record<string, unknown>).workspaceId
            : undefined
    const paramsWorkspaceId = (config.params as Record<string, unknown> | undefined)?.workspaceId

    return Boolean(bodyWorkspaceId || paramsWorkspaceId)
}

let isRefreshing = false
let refreshQueue: Array<(token: string | null) => void> = []

const processRefreshQueue = (token: string | null): void => {
    refreshQueue.forEach((callback) => callback(token))
    refreshQueue = []
}

const isAuthMutationRoute = (url?: string): boolean => {
    if (!url) return false
    return (
        url.includes('/auth/login') ||
        url.includes('/auth/register') ||
        url.includes('/auth/refresh') ||
        url.includes('/auth/password-reset')
    )
}

/** Distinct from the status-based refresh retry - this only fires the offline-recovery flow (`tokenRevokedFlow.ts`) for the backend's exact `TOKEN_REVOKED` message, not any expiry-adjacent wording. */
const isTokenRevokedMessage = (message: unknown): boolean =>
    typeof message === 'string' && message.toLowerCase().includes('session revoked')

const notifyTokenRevoked = (message: unknown): void => {
    if (isTokenRevokedMessage(message) && typeof window !== 'undefined') {
        window.dispatchEvent(new Event(TOKEN_REVOKED_EVENT))
    }
}

/** Fires for every session-ending 401, unlike `notifyTokenRevoked`'s narrower message match - see `SESSION_EXPIRED_EVENT`. */
const notifySessionExpired = (): void => {
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
    }
}

client.interceptors.request.use(
    (config) => {
        // Issue #41 §2.4: the transport-level backstop for local-only mode. A request-interceptor
        // rejection never reaches the adapter (no socket) and never reaches the 401/refresh
        // response interceptor, so a missed call site cannot produce an API request or a
        // session-expired event. `ERR_LOCAL_ONLY_MODE` is the machine-readable marker tests assert.
        if (isLocalOnlyMode()) {
            return Promise.reject(
                new AxiosError(
                    'Cloud requests are disabled in local-only mode',
                    'ERR_LOCAL_ONLY_MODE',
                    config
                )
            )
        }

        if (typeof navigator !== 'undefined' && !navigator.onLine && isWorkspaceScopedWrite(config)) {
            return Promise.reject(new Error('Workspace changes require an internet connection - you are offline.'))
        }

        const token = getAccessToken()
        if (token) {
            config.headers.Authorization = `Bearer ${token}`
        }
        if (config.data instanceof FormData) {
            delete config.headers['Content-Type']
        }
        applyCompatibilityHeaders(config.headers)
        return config
    },
    (error) => Promise.reject(error)
)

client.interceptors.response.use(
    (response) => response.data,
    async (error) => {
        const originalRequest = error.config as RetryableRequest | undefined
        const status = error.response?.status
        const message = error.response?.data?.message

        // Issue #50 (AC9/AC10): a `426` compatibility rejection is handled before any generic
        // error handling. Publish the compatibility event for the About panel, then preserve the
        // error for the caller. It must never clear tokens, fire session-expiry events, start a
        // refresh, or wipe local data - local-only mode keeps working through it.
        if (status === 426) {
            const compatibility = extractCompatibility(error)
            if (compatibility) {
                publishCompatibility(compatibility)
            }
            return Promise.reject(error)
        }

        // Reconnect recovery is status-based, not message-based: an offline-restored session has no
        // access token, so its first authenticated request (e.g. `sync/push`) returns a plain
        // 401 `{"error":"unauthorized"}`. Attempt exactly one refresh and retry the original
        // request before giving up on the session.
        if (
            status === 401 &&
            originalRequest &&
            !originalRequest._retry &&
            !isAuthMutationRoute(originalRequest.url)
        ) {
            if (isRefreshing) {
                return new Promise((resolve, reject) => {
                    refreshQueue.push((token) => {
                        if (!token) {
                            reject(error)
                            return
                        }
                        originalRequest.headers.Authorization = `Bearer ${token}`
                        resolve(client(originalRequest))
                    })
                })
            }

            originalRequest._retry = true
            isRefreshing = true

            try {
                // Desktop (Tauri) clients can't use the cross-site refresh cookie, so they send
                // the keychain-held refresh token in the body and get a rotated one back
                // (SEC-11 / BUG-24). On the web this is null and the cookie carries the session.
                const storedRefreshToken = await getStoredRefreshToken()
                const refreshResponse = await axios.post(
                    `${BASE_URL}/auth/refresh`,
                    storedRefreshToken ? { refreshToken: storedRefreshToken } : {},
                    { withCredentials: true, headers: compatibilityHeaderObject() }
                )
                const newToken = refreshResponse.data?.data?.token as string | undefined
                const newOfflineGrant = refreshResponse.data?.data?.offlineGrant as string | undefined
                const rotatedRefreshToken = refreshResponse.data?.data?.refreshToken as string | undefined

                if (!newToken) {
                    throw new Error('Refresh response missing token')
                }

                setAccessToken(newToken)
                await storeOfflineGrant(newOfflineGrant)
                // Only persist a rotated token we actually received - never let an unexpected
                // empty value wipe a still-usable keychain entry.
                if (rotatedRefreshToken) {
                    await storeRefreshToken(rotatedRefreshToken)
                }
                processRefreshQueue(newToken)
                originalRequest.headers.Authorization = `Bearer ${newToken}`
                return client(originalRequest)
            } catch (refreshError) {
                processRefreshQueue(null)
                setAccessToken(null)
                notifyTokenRevoked(message)
                notifySessionExpired()
                return Promise.reject(refreshError)
            } finally {
                isRefreshing = false
            }
        }

        if (status === 401 && !isAuthMutationRoute(originalRequest?.url)) {
            setAccessToken(null)
            notifyTokenRevoked(message)
            notifySessionExpired()
        }

        return Promise.reject(error)
    }
)

/** Axios instance whose interceptors unwrap `response.data` - methods return `T` directly. */
export interface ApiClient {
    get<T>(url: string, config?: AxiosRequestConfig): Promise<T>
    post<T>(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<T>
    put<T>(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<T>
    patch<T>(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<T>
    delete<T>(url: string, config?: AxiosRequestConfig): Promise<T>
}

const axiosInstance = client as unknown as ApiClient

export default axiosInstance
