import axiosInstance from '@lib/axiosInstance'
import { API_PATHS } from '@lib/apiPaths'
import { unwrapApiData } from '@lib/apiHelpers'
import { isLocalOnlyMode } from '@lib/appMode'
import type { ApiResponse, User } from '@lib/types/api'
import {
    getOrCreateLocalProfile,
    toLocalUser,
    writeLocalProfile,
    type LocalProfile,
} from '@lib/localProfile'

const PROFILE_KEYS = [
    'fullName',
    'email',
    'timezone',
    'preferredCurrency',
    'dateFormat',
    'pageSize',
] as const

/** Local mode mutates the on-device household profile; cloud mode PATCHes `/auth/user`. */
export const updateUserProfile = async (patch: Partial<User>): Promise<User> => {
    if (isLocalOnlyMode()) {
        const profile = getOrCreateLocalProfile()
        const next: LocalProfile = { ...profile }
        for (const key of PROFILE_KEYS) {
            const value = patch[key]
            if (value !== undefined) {
                // The keys line up one-for-one with `LocalProfile`'s preference fields.
                ;(next as unknown as Record<string, unknown>)[key] = value
            }
        }
        writeLocalProfile(next)
        return toLocalUser(next)
    }

    const response = await axiosInstance.patch<ApiResponse<User>>(API_PATHS.AUTH.UPDATE_USER, patch)
    return unwrapApiData(response)
}
