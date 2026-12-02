import { describe, it, expect, vi, beforeEach } from 'vitest'

// TR-15 - both build-identity headers ride on every request: the shared Axios instance (request
// interceptor) AND the direct `axios.post` refresh call, which bypasses the instance entirely.
// The module is imported fresh per test so the build metadata override applies deterministically.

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

import { setBuildMetadataForTests, type ClientBuildMetadata } from '@lib/buildMetadata'
import { describeServerCompatibility, type ServerVersionMetadata } from '../serverCompatibility'

const FIXTURE: ClientBuildMetadata = {
    version: '0.1.0',
    displayVersion: '0.1.0+debug.9f3cc55.20261202',
    channel: 'debug',
    commit: '9f3cc55',
    buildTime: '2026-12-02T04:49:05Z',
    platform: 'linux',
    arch: 'x64',
    apiVersion: 1,
}

const getRequestInterceptor = (): ((config: unknown) => Promise<unknown>) => {
    const call = interceptors.request.use.mock.calls[0]
    return call[0] as (config: unknown) => Promise<unknown>
}

const getResponseErrorHandler = (): ((error: unknown) => Promise<unknown>) => {
    const call = interceptors.response.use.mock.calls[0]
    return call[1] as (error: unknown) => Promise<unknown>
}

beforeEach(() => {
    // Do NOT clear `interceptors.*.use`: the module-level registration is a one-time side effect
    // shared by every test in this file (see `axiosInstance.test.ts` for the same pattern).
    clientMock.mockReset()
    postMock.mockReset()
    setBuildMetadataForTests(FIXTURE)
})

describe('build identity headers (TR-15)', () => {
    it('instance and direct refresh requests carry both build identity headers', async () => {
        await import('../axiosInstance')

        // Request interceptor: captured config carries both headers.
        const requestInterceptor = getRequestInterceptor()
        const config = await requestInterceptor({
            url: '/workspaces',
            method: 'get',
            headers: {} as Record<string, string>,
        })
        const headers = (config as { headers: Record<string, string> }).headers
        expect(headers['X-KG-Client-Version']).toBe('0.1.0+debug.9f3cc55.20261202')
        expect(headers['X-KG-Api-Version']).toBe('1')

        // Direct refresh: the 401-driven refresh bypasses the instance and must still carry them.
        postMock.mockResolvedValue({
            data: { data: { token: 'new-access', offlineGrant: null } },
        })
        clientMock.mockResolvedValue({ data: 'ok' })
        const errorHandler = getResponseErrorHandler()
        await errorHandler({
            config: { url: '/sync/push', headers: {} as Record<string, string> },
            response: { status: 401, data: { message: 'unauthorized' } },
        }).catch(() => undefined)

        expect(postMock).toHaveBeenCalledTimes(1)
        const refreshConfig = postMock.mock.calls[0][2] as {
            headers: Record<string, string>
            withCredentials: boolean
        }
        expect(refreshConfig.withCredentials).toBe(true)
        expect(refreshConfig.headers['X-KG-Client-Version']).toBe('0.1.0+debug.9f3cc55.20261202')
        expect(refreshConfig.headers['X-KG-Api-Version']).toBe('1')
    })

    it('the About evaluation agrees with the baked API revision on a supported window', () => {
        const server: ServerVersionMetadata = {
            version: '0.1.0',
            commit: '9f3cc55',
            buildTime: '2026-12-02T04:49:05Z',
            apiVersion: 1,
            supportedApiVersions: [1],
        }
        expect(describeServerCompatibility({ server, clientApiVersion: FIXTURE.apiVersion }).status).toBe(
            'compatible',
        )
    })
})
