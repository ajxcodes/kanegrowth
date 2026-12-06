import { describe, it, expect, vi, beforeEach } from 'vitest'
import axiosInstance from '@lib/axiosInstance'
import { isLocalOnlyMode } from '@lib/appMode'
import { LOCAL_PROFILE_STORAGE_KEY, readLocalProfile } from '@lib/localProfile'
import { updateUserProfile } from '../userPreferencesApi'

vi.mock('@lib/appMode', () => ({ isLocalOnlyMode: vi.fn() }))
vi.mock('@lib/axiosInstance', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
    },
}))

describe('userPreferencesApi', () => {
    beforeEach(() => {
        localStorage.clear()
        vi.clearAllMocks()
    })

    it('persists preference changes to the local profile without a PATCH request', async () => {
        vi.mocked(isLocalOnlyMode).mockReturnValue(true)

        const user = await updateUserProfile({ preferredCurrency: 'EUR' })

        expect(user.preferredCurrency).toBe('EUR')
        expect(readLocalProfile()?.preferredCurrency).toBe('EUR')
        expect(localStorage.getItem(LOCAL_PROFILE_STORAGE_KEY)).not.toBeNull()
        expect(axiosInstance.patch).not.toHaveBeenCalled()
    })

    it('PATCHes /auth/user in cloud mode', async () => {
        vi.mocked(isLocalOnlyMode).mockReturnValue(false)
        vi.mocked(axiosInstance.patch).mockResolvedValue({
            success: true,
            data: { _id: 'user1', fullName: 'Jamie', email: 'jamie@example.com', preferredCurrency: 'KRW' },
        })

        const user = await updateUserProfile({ preferredCurrency: 'KRW' })

        expect(user.preferredCurrency).toBe('KRW')
        expect(axiosInstance.patch).toHaveBeenCalledWith('/auth/user', { preferredCurrency: 'KRW' })
    })

    it('persists a newly added currency code in the local profile', async () => {
        vi.mocked(isLocalOnlyMode).mockReturnValue(true)

        const user = await updateUserProfile({ preferredCurrency: 'CAD' })

        expect(user.preferredCurrency).toBe('CAD')
        expect(readLocalProfile()?.preferredCurrency).toBe('CAD')
        expect(localStorage.getItem(LOCAL_PROFILE_STORAGE_KEY)).not.toBeNull()
        expect(axiosInstance.patch).not.toHaveBeenCalled()
    })

    it('PATCHes a newly added currency code in cloud mode', async () => {
        vi.mocked(isLocalOnlyMode).mockReturnValue(false)
        vi.mocked(axiosInstance.patch).mockResolvedValue({
            success: true,
            data: { _id: 'user1', fullName: 'Jamie', email: 'jamie@example.com', preferredCurrency: 'CAD' },
        })

        const user = await updateUserProfile({ preferredCurrency: 'CAD' })

        expect(user.preferredCurrency).toBe('CAD')
        expect(axiosInstance.patch).toHaveBeenCalledWith('/auth/user', { preferredCurrency: 'CAD' })
    })
})
