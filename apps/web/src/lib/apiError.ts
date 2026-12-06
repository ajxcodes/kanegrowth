import { AxiosError } from 'axios'

import { mapReasonToMessage } from './serverCompatibility'

interface ApiErrorBody {
    message?: string
    success?: boolean
    reason?: unknown
}

export const getApiErrorMessage = (error: unknown, fallback = 'Something went wrong. Please try again.'): string => {
    if (error instanceof AxiosError) {
        const data = error.response?.data as ApiErrorBody | undefined

        // Issue #50 (AC9): when a `426` compatibility rejection is rendered by a caller that
        // knows nothing about the compatibility flow, the fallback copy is the exact update
        // message - never a generic "something went wrong".
        if (error.response?.status === 426 && data) {
            const compatibilityMessage = mapReasonToMessage(data.reason)
            if (compatibilityMessage) {
                return compatibilityMessage
            }
        }

        if (data?.message) {
            return data.message
        }
    }

    if (error instanceof Error && error.message) {
        return error.message
    }

    return fallback
}
