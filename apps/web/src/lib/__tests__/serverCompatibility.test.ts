import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

import { getAccessToken, setAccessToken } from '../tokenStore'
import { SESSION_EXPIRED_EVENT } from '../sessionEvents'
import { TOKEN_REVOKED_EVENT } from '../tokenRevokedFlow'
import {
    COMPATIBILITY_EVENT,
    CLIENT_TOO_OLD_MESSAGE,
    SERVER_TOO_OLD_MESSAGE,
    describeServerCompatibility,
    extractCompatibility,
    mapReasonToMessage,
    publishCompatibility,
    subscribeCompatibility,
    type ServerVersionMetadata,
} from '../serverCompatibility'

// TR-16 - a `426` maps to the exact update copy without ending the session: neither
// SESSION_EXPIRED_EVENT nor TOKEN_REVOKED_EVENT fires, and no token is cleared. The response
// interceptor is driven through the same mocked-axios.create pattern as `axiosInstance.test.ts`.

const { interceptors, clientMock, postMock } = vi.hoisted(() => ({
    interceptors: {
        request: { use: vi.fn() },
        response: { use: vi.fn() },
    },
    clientMock: vi.fn(),
    postMock: vi.fn(),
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

vi.mock('../refreshTokenStore', () => ({
    getStoredRefreshToken: vi.fn(),
    storeRefreshToken: vi.fn(),
    clearStoredRefreshToken: vi.fn(),
}))

vi.mock('../offlineGrant', () => ({
    storeOfflineGrant: vi.fn(),
}))

import '../axiosInstance'

const server: ServerVersionMetadata = {
    version: '0.1.0',
    commit: '9f3cc55',
    buildTime: '2026-12-02T04:49:05Z',
    apiVersion: 1,
    supportedApiVersions: [1],
}

const getResponseErrorHandler = (): ((error: unknown) => Promise<unknown>) => {
    const call = interceptors.response.use.mock.calls[0]
    return call[1] as (error: unknown) => Promise<unknown>
}

describe('426 compatibility mapping (TR-16)', () => {
    let dispatchedEventTypes: string[]

    beforeEach(() => {
        clientMock.mockReset()
        postMock.mockReset()
        setAccessToken('existing-token')
        dispatchedEventTypes = []
        // Record AND propagate: the compatibility subscribers must still receive the event while
        // the test asserts which event types were dispatched.
        const realDispatch = window.dispatchEvent.bind(window)
        vi.spyOn(window, 'dispatchEvent').mockImplementation((event: Event) => {
            dispatchedEventTypes.push(event.type)
            return realDispatch(event)
        })
    })

    afterEach(() => {
        vi.mocked(window.dispatchEvent).mockRestore?.()
        setAccessToken(null)
    })

    it('426 reasons map to update copy without ending the session', () => {
        expect(mapReasonToMessage('client_too_old')).toBe(CLIENT_TOO_OLD_MESSAGE)
        expect(mapReasonToMessage('server_too_old')).toBe(SERVER_TOO_OLD_MESSAGE)
        expect(mapReasonToMessage('invalid_api_version')).toBeNull()
        expect(mapReasonToMessage(undefined)).toBeNull()

        // The window evaluation mirrors the server's rule.
        expect(describeServerCompatibility({ server, clientApiVersion: 1 }).message).toBe(
            'Server: compatible',
        )
        expect(describeServerCompatibility({ server, clientApiVersion: 0 }).message).toBe(
            CLIENT_TOO_OLD_MESSAGE,
        )
        expect(describeServerCompatibility({ server, clientApiVersion: 2 }).message).toBe(
            SERVER_TOO_OLD_MESSAGE,
        )
    })

    it('extractCompatibility reads only 426 responses with a known reason', () => {
        const clientTooOld = extractCompatibility({
            response: { status: 426, data: { reason: 'client_too_old' } },
        })
        expect(clientTooOld?.status).toBe('clientTooOld')
        expect(clientTooOld?.message).toBe(CLIENT_TOO_OLD_MESSAGE)

        const serverTooOld = extractCompatibility({
            response: { status: 426, data: { reason: 'server_too_old' } },
        })
        expect(serverTooOld?.status).toBe('serverTooOld')

        expect(extractCompatibility({ response: { status: 426, data: {} } })).toBeNull()
        expect(extractCompatibility({ response: { status: 401, data: { reason: 'client_too_old' } } })).toBeNull()
        expect(extractCompatibility(new Error('transport'))).toBeNull()
    })

    it('the response interceptor publishes the event and ends no session on 426', async () => {
        const handler = getResponseErrorHandler()
        const compatibilityStates: unknown[] = []
        const unsubscribe = subscribeCompatibility((state) => compatibilityStates.push(state))

        const error = {
            config: { url: '/sync/push', headers: {} as Record<string, string> },
            response: { status: 426, data: { reason: 'client_too_old' } },
        }
        await expect(handler(error)).rejects.toBe(error)

        expect(compatibilityStates).toHaveLength(1)
        expect((compatibilityStates[0] as { message: string }).message).toBe(CLIENT_TOO_OLD_MESSAGE)
        expect(dispatchedEventTypes).toContain(COMPATIBILITY_EVENT)
        expect(dispatchedEventTypes).not.toContain(SESSION_EXPIRED_EVENT)
        expect(dispatchedEventTypes).not.toContain(TOKEN_REVOKED_EVENT)
        expect(getAccessToken()).toBe('existing-token')

        unsubscribe()
    })

    it('publishCompatibility reaches subscribers with the event detail', () => {
        const received: unknown[] = []
        const unsubscribe = subscribeCompatibility((state) => received.push(state))
        publishCompatibility({ status: 'serverTooOld', message: SERVER_TOO_OLD_MESSAGE })
        expect(received).toHaveLength(1)
        expect((received[0] as { status: string }).status).toBe('serverTooOld')
        unsubscribe()
    })
})
