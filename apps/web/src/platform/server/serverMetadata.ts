import { BASE_URL } from '@lib/apiPaths'
import type { ServerVersionMetadata } from '@lib/serverCompatibility'

/**
 * Issue #50 (AC6, AC8): fetch the public, unauthenticated `/version` payload for the About
 * panel. This is a diagnostic request: it is deliberately NOT routed through the local-only
 * blocked Axios instance (which would reject it in local-only mode before any socket), and it
 * carries no credentials.
 *
 * `BASE_URL` may be relative (`/api/v1` in the single container), so resolve it against the
 * page origin like `platform/offline/reachability.ts` does. Any failure - transport error,
 * non-2xx, or a payload that is not the closed five-field shape - resolves to `null`, which
 * the caller renders as `Server: not connected`.
 */

const BASE_ORIGIN =
    typeof window !== 'undefined' && window.location
        ? window.location.origin
        : 'http://localhost:5000'

export const SERVER_VERSION_PATH = '/version'

export const resolveServerVersionUrl = (): string =>
    `${new URL(BASE_URL, BASE_ORIGIN).origin}${SERVER_VERSION_PATH}`

const isServerVersionMetadata = (value: unknown): value is ServerVersionMetadata => {
    if (typeof value !== 'object' || value === null) return false
    const candidate = value as Record<string, unknown>
    return (
        typeof candidate.version === 'string' &&
        typeof candidate.commit === 'string' &&
        typeof candidate.buildTime === 'string' &&
        typeof candidate.apiVersion === 'number' &&
        Array.isArray(candidate.supportedApiVersions) &&
        candidate.supportedApiVersions.every((entry) => typeof entry === 'number')
    )
}

export const fetchServerVersion = async (timeoutMs = 5000): Promise<ServerVersionMetadata | null> => {
    if (typeof fetch === 'undefined') return null
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
        const response = await fetch(resolveServerVersionUrl(), {
            method: 'GET',
            signal: controller.signal,
        })
        if (!response.ok) return null
        const payload: unknown = await response.json()
        return isServerVersionMetadata(payload) ? payload : null
    } catch {
        return null
    } finally {
        clearTimeout(timer)
    }
}
