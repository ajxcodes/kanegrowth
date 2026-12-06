import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// X1/BUG-07: a 401 must clear the in-memory token AND tell UserContext to clear its own state,
// for every reason a session ends - not just the narrow "explicit server revocation" case that
// TOKEN_REVOKED_EVENT already covered. This file drives the real response interceptor directly
// (captured off a mocked `axios.create()`) so the refresh-attempt/no-refresh branches and the
// SESSION_EXPIRED_EVENT/TOKEN_REVOKED_EVENT dispatch can be asserted without a live HTTP layer.
//
// Issue #18: refresh recovery is status-based, so a plain 401 from a sync route (the first request
// after an offline restore) refreshes once and retries instead of wiping the outbox.

const { interceptors, clientMock, postMock, getStoredRefreshTokenMock, storeRefreshTokenMock, storeOfflineGrantMock } =
    vi.hoisted(() => ({
        interceptors: {
            request: { use: vi.fn() },
            response: { use: vi.fn() },
        },
        clientMock: vi.fn(),
        postMock: vi.fn(),
        getStoredRefreshTokenMock: vi.fn(),
        storeRefreshTokenMock: vi.fn(),
        storeOfflineGrantMock: vi.fn(),
    }))

// SEC-11 / BUG-24: on the desktop the refresh token comes from the keychain, rides in the
// request body, and the rotated one is written back. On the web all three are inert.
vi.mock('../refreshTokenStore', () => ({
    getStoredRefreshToken: getStoredRefreshTokenMock,
    storeRefreshToken: storeRefreshTokenMock,
    clearStoredRefreshToken: vi.fn(),
}))

// Issue #18: a successful refresh rotates the offline grant; the interceptor must persist it.
vi.mock('../offlineGrant', () => ({
    storeOfflineGrant: storeOfflineGrantMock,
}))

vi.mock('axios', async () => {
    const actual = await vi.importActual<typeof import('axios')>('axios')
    const mockClient = clientMock as unknown as {
        interceptors: typeof interceptors
        defaults: Record<string, unknown>
    }
    mockClient.interceptors = interceptors
    mockClient.defaults = {}
    return {
        ...actual,
        default: {
            ...actual.default,
            create: vi.fn(() => mockClient),
            post: postMock,
        },
    }
})

import { getAccessToken, setAccessToken } from '../tokenStore'
import { SESSION_EXPIRED_EVENT } from '../sessionEvents'
import { TOKEN_REVOKED_EVENT } from '../tokenRevokedFlow'
import '../axiosInstance'

const getResponseErrorHandler = (): ((error: unknown) => Promise<unknown>) => {
    const call = interceptors.response.use.mock.calls[0]
    return call[1] as (error: unknown) => Promise<unknown>
}

const makeError = (status: number, message: string, url = '/transactions') => ({
    config: { url, headers: {} as Record<string, string> },
    response: { status, data: { message } },
})

describe('axiosInstance response interceptor - session clearing (BUG-07)', () => {
    let dispatchedEventTypes: string[]

    beforeEach(() => {
        setAccessToken('existing-token')
        clientMock.mockReset()
        postMock.mockReset()
        getStoredRefreshTokenMock.mockReset()
        getStoredRefreshTokenMock.mockResolvedValue(null)
        storeRefreshTokenMock.mockReset()
        storeRefreshTokenMock.mockResolvedValue(undefined)
        storeOfflineGrantMock.mockReset()
        storeOfflineGrantMock.mockResolvedValue(undefined)
        dispatchedEventTypes = []
        vi.spyOn(window, 'dispatchEvent').mockImplementation((event: Event) => {
            dispatchedEventTypes.push(event.type)
            return true
        })
    })

    afterEach(() => {
        // Not vi.restoreAllMocks(): it would also reset interceptors.response.use's recorded
        // call, and axiosInstance's module-level `client.interceptors.response.use(...)` only
        // runs once (on the side-effect import above), not per-test.
        vi.mocked(window.dispatchEvent).mockRestore?.()
        setAccessToken(null)
    })

    it('clears the token and fires SESSION_EXPIRED_EVENT when a refresh-eligible 401 fails to refresh', async () => {
        postMock.mockRejectedValue(new Error('refresh failed'))
        const handler = getResponseErrorHandler()

        await expect(handler(makeError(401, 'jwt expired'))).rejects.toBeTruthy()

        expect(getAccessToken()).toBeNull()
        expect(dispatchedEventTypes).toContain(SESSION_EXPIRED_EVENT)
        expect(dispatchedEventTypes).not.toContain(TOKEN_REVOKED_EVENT)
    })

    it('fires both SESSION_EXPIRED_EVENT and TOKEN_REVOKED_EVENT for an explicit session revocation', async () => {
        postMock.mockRejectedValue(new Error('refresh failed'))
        const handler = getResponseErrorHandler()

        await expect(handler(makeError(401, 'Not authorized, session revoked'))).rejects.toBeTruthy()

        expect(getAccessToken()).toBeNull()
        expect(dispatchedEventTypes).toContain(SESSION_EXPIRED_EVENT)
        expect(dispatchedEventTypes).toContain(TOKEN_REVOKED_EVENT)
    })

    it('refreshes a plain 401 from a sync route, retries with the new token, and does not expire the session', async () => {
        postMock.mockResolvedValue({
            data: { data: { token: 'new-access', offlineGrant: 'rotated-grant' } },
        })
        clientMock.mockResolvedValue({ data: 'ok' })
        const handler = getResponseErrorHandler()

        await handler(makeError(401, 'unauthorized', '/sync/push'))

        expect(postMock).toHaveBeenCalledTimes(1)
        expect(postMock).toHaveBeenCalledWith(
            expect.stringContaining('/auth/refresh'),
            {},
            {
                withCredentials: true,
                // Issue #50: the direct refresh bypasses the instance but still identifies the
                // build to the server (see `axiosVersionHeaders.test.ts` for the exact header
                // values driven through the real metadata override).
                headers: expect.objectContaining({
                    'X-KG-Api-Version': expect.any(String),
                }),
            }
        )
        expect(clientMock).toHaveBeenCalledTimes(1)
        const retriedRequest = clientMock.mock.calls[0][0] as {
            headers: Record<string, string>
        }
        expect(retriedRequest.headers.Authorization).toBe('Bearer new-access')
        expect(storeOfflineGrantMock).toHaveBeenCalledWith('rotated-grant')
        expect(dispatchedEventTypes).not.toContain(SESSION_EXPIRED_EVENT)
    })

    it('ends the session when a plain 401 cannot be recovered by a refresh', async () => {
        postMock.mockRejectedValue(new Error('refresh failed'))
        const handler = getResponseErrorHandler()

        await expect(handler(makeError(401, 'unauthorized', '/sync/push'))).rejects.toBeTruthy()

        expect(getAccessToken()).toBeNull()
        expect(dispatchedEventTypes).toContain(SESSION_EXPIRED_EVENT)
    })

    it('does not clear the token or fire any session event for a 401 on an auth-mutation route', async () => {
        const handler = getResponseErrorHandler()

        await expect(handler(makeError(401, 'Invalid email or password', '/auth/login'))).rejects.toBeTruthy()

        expect(getAccessToken()).toBe('existing-token')
        expect(dispatchedEventTypes).not.toContain(SESSION_EXPIRED_EVENT)
        expect(dispatchedEventTypes).not.toContain(TOKEN_REVOKED_EVENT)
    })

    it('refreshes with an empty body and stores nothing when no refresh token is held (web)', async () => {
        postMock.mockResolvedValue({ data: { data: { token: 'new-access', offlineGrant: null } } })
        const handler = getResponseErrorHandler()

        await handler(makeError(401, 'jwt expired')).catch(() => undefined)

        expect(postMock).toHaveBeenCalledWith(
            expect.stringContaining('/auth/refresh'),
            {},
            {
                withCredentials: true,
                headers: expect.objectContaining({ 'X-KG-Api-Version': expect.any(String) }),
            }
        )
        expect(storeRefreshTokenMock).not.toHaveBeenCalled()
    })

    it('sends the keychain refresh token in the body and persists the rotated one (desktop)', async () => {
        getStoredRefreshTokenMock.mockResolvedValue('stored-rt')
        postMock.mockResolvedValue({
            data: { data: { token: 'new-access', offlineGrant: null, refreshToken: 'rotated-rt' } },
        })
        const handler = getResponseErrorHandler()

        await handler(makeError(401, 'jwt expired')).catch(() => undefined)

        expect(postMock).toHaveBeenCalledWith(
            expect.stringContaining('/auth/refresh'),
            { refreshToken: 'stored-rt' },
            {
                withCredentials: true,
                headers: expect.objectContaining({ 'X-KG-Api-Version': expect.any(String) }),
            }
        )
        expect(storeRefreshTokenMock).toHaveBeenCalledWith('rotated-rt')
        expect(getAccessToken()).toBe('new-access')
    })
})
