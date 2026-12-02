/**
 * Issue #50 (AC9, AC10): the client side of the API compatibility contract.
 *
 * The server answers unsupported data-route requests with `426` and a machine-readable
 * `reason`. This module owns the state union, the supported-window comparison against the
 * public `/version` metadata, the `426` extraction, the exact user copy, and the dedicated
 * browser event the transport publishes so UI can react without a second request.
 *
 * A `426` never ends the session: `axiosInstance.ts` publishes the event and rejects the
 * original error without clearing tokens, starting a refresh, or wiping local data.
 */

export type ServerCompatibilityReason = 'client_too_old' | 'server_too_old' | 'invalid_api_version'

export type CompatibilityStatus = 'compatible' | 'clientTooOld' | 'serverTooOld' | 'notConnected'

export interface ServerVersionMetadata {
    version: string
    commit: string
    buildTime: string
    apiVersion: number
    supportedApiVersions: number[]
}

export interface CompatibilityState {
    status: CompatibilityStatus
    message: string
    reason?: ServerCompatibilityReason
    server?: ServerVersionMetadata
}

export const COMPATIBILITY_EVENT = 'kanegrowth:server-compatibility'

export const COMPATIBLE_MESSAGE = 'Server: compatible'
export const CLIENT_TOO_OLD_MESSAGE = 'App needs updating'
export const SERVER_TOO_OLD_MESSAGE = 'Server needs updating'
export const NOT_CONNECTED_MESSAGE = 'Server: not connected'

/** The exact fallback copy a caller renders when a `426` surfaces as a plain error. */
export const mapReasonToMessage = (reason: unknown): string | null => {
    if (reason === 'client_too_old') return CLIENT_TOO_OLD_MESSAGE
    if (reason === 'server_too_old') return SERVER_TOO_OLD_MESSAGE
    return null
}

/** Compare the client's baked API revision against the server's advertised window. */
export const describeServerCompatibility = ({
    server,
    clientApiVersion,
}: {
    server: ServerVersionMetadata
    clientApiVersion: number
}): CompatibilityState => {
    const window = server.supportedApiVersions
    if (!Array.isArray(window) || window.length === 0) {
        return { status: 'notConnected', message: NOT_CONNECTED_MESSAGE }
    }
    const minimum = Math.min(...window)
    const maximum = Math.max(...window)
    if (clientApiVersion >= minimum && clientApiVersion <= maximum) {
        return { status: 'compatible', message: COMPATIBLE_MESSAGE, server }
    }
    if (clientApiVersion < minimum) {
        return { status: 'clientTooOld', message: CLIENT_TOO_OLD_MESSAGE, reason: 'client_too_old', server }
    }
    return { status: 'serverTooOld', message: SERVER_TOO_OLD_MESSAGE, reason: 'server_too_old', server }
}

/** Extract a compatibility state from a `426` failure. Anything else is not a compatibility failure. */
export const extractCompatibility = (error: unknown): CompatibilityState | null => {
    const status = (error as { response?: { status?: number } } | null)?.response?.status
    if (status !== 426) return null
    const reason = (error as { response?: { data?: { reason?: unknown } } } | null)?.response?.data
        ?.reason
    if (reason === 'client_too_old') {
        return { status: 'clientTooOld', message: CLIENT_TOO_OLD_MESSAGE, reason }
    }
    if (reason === 'server_too_old') {
        return { status: 'serverTooOld', message: SERVER_TOO_OLD_MESSAGE, reason }
    }
    return null
}

interface CustomEventDetail {
    detail?: CompatibilityState
}

export const publishCompatibility = (state: CompatibilityState): void => {
    if (typeof window === 'undefined') return
    window.dispatchEvent(new CustomEvent<CompatibilityState>(COMPATIBILITY_EVENT, { detail: state }))
}

export const subscribeCompatibility = (listener: (state: CompatibilityState) => void): (() => void) => {
    if (typeof window === 'undefined') return () => undefined
    const handler = (event: Event): void => {
        listener((event as CustomEvent<CompatibilityState> & CustomEventDetail).detail ?? {
            status: 'notConnected',
            message: NOT_CONNECTED_MESSAGE,
        })
    }
    window.addEventListener(COMPATIBILITY_EVENT, handler)
    return () => window.removeEventListener(COMPATIBILITY_EVENT, handler)
}
