import { FxHttpError } from './fxErrors'
import type { FxHttpClient, FxHttpRequestOptions } from '@ports/fx/FxRateProvider'

/**
 * Dedicated external HTTP client for public FX APIs.
 *
 * Deliberately NOT `axiosInstance`: that client attaches API auth/version
 * headers and the offline write guard, both wrong for a keyless public GET.
 * Here we enforce HTTPS-only, an 8s AbortController timeout, a 512 KiB response
 * cap, one backoff retry for 429/5xx/network failures, and sanitized logging
 * (`provider`/`status`/`latencyMs` only - never bodies or financial data).
 */
export interface FxHttpClientOptions {
  fetchImpl?: typeof fetch
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  timeoutMs?: number
  maxBytes?: number
  maxRetryDelayMs?: number
  logger?: Pick<Console, 'info'>
}

const defaultSleep = (ms: number): Promise<void> =>
  ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms))

const parseRetryAfterMs = (value: string | null, nowMs: number): number | undefined => {
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const timestamp = Date.parse(value)
  if (!Number.isNaN(timestamp)) return Math.max(0, timestamp - nowMs)
  return undefined
}

const abortError = (): FxHttpError =>
  new FxHttpError('FX request timed out', { code: 'timeout' })

export const createHttpFxClient = (options: FxHttpClientOptions = {}): FxHttpClient => {
  const fetchImpl = options.fetchImpl ?? fetch
  const now = options.now ?? (() => Date.now())
  const sleep = options.sleep ?? defaultSleep
  const timeoutMs = options.timeoutMs ?? 8_000
  const maxBytes = options.maxBytes ?? 512 * 1024
  const maxRetryDelayMs = options.maxRetryDelayMs ?? 30_000
  const logger = options.logger ?? console

  const fetchJson = async (url: string, requestOptions: FxHttpRequestOptions = {}): Promise<unknown> => {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new FxHttpError('FX endpoint is not a valid URL', { code: 'protocol' })
    }
    if (parsed.protocol !== 'https:') {
      throw new FxHttpError('FX requests must use HTTPS', { code: 'protocol' })
    }

    let attempt = 0
    // At most one retry. Timeouts are intentionally not retried (a hard timeout
    // already consumed the whole budget).
    while (attempt < 2) {
      const startedAt = now()
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      const externalSignal = requestOptions.signal
      const forwardAbort = (): void => controller.abort()

      if (externalSignal) {
        if (externalSignal.aborted) {
          clearTimeout(timer)
          throw abortError()
        }
        externalSignal.addEventListener('abort', forwardAbort, { once: true })
      }

      try {
        const response = await fetchImpl(url, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        })

        const latencyMs = Math.max(0, now() - startedAt)
        logger.info('[fx] provider request', {
          provider: requestOptions.provider ?? 'unknown',
          status: response.status,
          latencyMs,
        })

        if (!response.ok) {
          throw new FxHttpError(`FX provider responded ${response.status}`, {
            code: 'http',
            status: response.status,
            retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after'), now()),
          })
        }

        const contentLength = Number(response.headers.get('content-length') ?? '')
        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
          throw new FxHttpError('FX response exceeded the size limit', { code: 'size' })
        }

        const text = await response.text()
        const byteLength =
          typeof TextEncoder === 'undefined' ? text.length : new TextEncoder().encode(text).length
        if (byteLength > maxBytes) {
          throw new FxHttpError('FX response exceeded the size limit', { code: 'size' })
        }

        try {
          return JSON.parse(text) as unknown
        } catch (cause) {
          throw new FxHttpError('FX provider returned invalid JSON', { code: 'invalid-json', cause })
        }
      } catch (error) {
        const normalized =
          error instanceof FxHttpError
            ? error
            : controller.signal.aborted
              ? abortError()
              : new FxHttpError('FX request failed', { code: 'network', cause: error })

        const retryable =
          normalized.code === 'network' ||
          (normalized.code === 'http' &&
            (normalized.status === 429 || (normalized.status ?? 0) >= 500))

        if (attempt === 0 && retryable) {
          const requestedDelay = normalized.retryAfterMs
          const backoff = Math.min(maxRetryDelayMs, 250 * 2 ** attempt)
          await sleep(Math.min(maxRetryDelayMs, requestedDelay ?? backoff))
          attempt += 1
          continue
        }

        throw normalized
      } finally {
        clearTimeout(timer)
        externalSignal?.removeEventListener('abort', forwardAbort)
      }
    }

    // Unreachable: the loop returns or throws, but keeps TypeScript satisfied.
    throw new FxHttpError('FX request failed', { code: 'network' })
  }

  return { fetchJson }
}
