import { describe, expect, it, vi } from 'vitest'
import { createHttpFxClient } from '../httpFxClient'
import { FxHttpError } from '../fxErrors'

const jsonResponse = (body: unknown, init: ResponseInit = {}): Response =>
    new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
        ...init,
    })

describe('adapters/fx/httpFxClient', () => {
    it('rejects non-HTTPS endpoints and caps response bodies', async () => {
        const rejectedFetch = vi.fn<typeof fetch>()
        const rejectedClient = createHttpFxClient({ fetchImpl: rejectedFetch })

        await expect(rejectedClient.fetchJson('http://api.frankfurter.dev/v2/rates')).rejects.toBeInstanceOf(
            FxHttpError
        )
        expect(rejectedFetch).not.toHaveBeenCalled()

        const largeBody = 'x'.repeat(513 * 1024)
        const largeClient = createHttpFxClient({
            fetchImpl: vi.fn<typeof fetch>(async () => new Response(largeBody, { status: 200 })),
        })
        await expect(
            largeClient.fetchJson('https://api.frankfurter.dev/v2/rates')
        ).rejects.toMatchObject({ code: 'size' })

        const timeoutFetch = vi.fn<typeof fetch>(
            (_input, init) =>
                new Promise<Response>((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => {
                        const error = new Error('Aborted')
                        error.name = 'AbortError'
                        reject(error)
                    })
                })
        )
        const timeoutClient = createHttpFxClient({ fetchImpl: timeoutFetch, timeoutMs: 5 })
        await expect(
            timeoutClient.fetchJson('https://api.frankfurter.dev/v2/rates')
        ).rejects.toBeInstanceOf(FxHttpError)
        expect(timeoutFetch).toHaveBeenCalledTimes(1)
    })

    it('honours 429 Retry-After and retries at most once', async () => {
        const fetchImpl = vi.fn<typeof fetch>(async () => {
            return new Response('', { status: 429, headers: { 'Retry-After': '0' } })
        })
        const client = createHttpFxClient({ fetchImpl })

        await expect(
            client.fetchJson('https://api.frankfurter.dev/v2/rates')
        ).rejects.toMatchObject({ status: 429 })
        expect(fetchImpl).toHaveBeenCalledTimes(2)
    })

    it('maps 5xx responses to an error after one retry', async () => {
        const secret = 'super-secret-response-body'
        const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ secret }, { status: 503 }))
        const info = vi.fn()
        const client = createHttpFxClient({
            fetchImpl,
            sleep: vi.fn(async () => {}),
            logger: { info },
        })

        await expect(
            client.fetchJson('https://api.frankfurter.dev/v2/rates', { provider: 'frankfurter' })
        ).rejects.toMatchObject({ status: 503 })
        expect(fetchImpl).toHaveBeenCalledTimes(2)

        const logged = JSON.stringify(info.mock.calls)
        expect(logged).not.toContain(secret)
    })
})
