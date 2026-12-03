import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderWithProviders, screen, waitFor } from '@/test/test-utils'
import { useUser } from '../useUser'
import axiosInstance from '@lib/axiosInstance'
import { API_PATHS } from '@lib/apiPaths'
import { APP_MODE_STORAGE_KEY } from '@lib/appMode'

vi.mock('@lib/isTauri', () => ({ isTauriRuntime: () => true }))

vi.mock('@lib/axiosInstance', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
    },
}))

const UserProbe = () => {
    const { user, isAuthenticated, isInitializing } = useUser()
    if (isInitializing) return <div data-testid="probe">initializing</div>
    return (
        <div data-testid="probe">
            {isAuthenticated ? `authed:${user?._id}` : 'guest'}
        </div>
    )
}

describe('UserProvider local-mode hydration', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        localStorage.clear()
    })

    it('hydrates the local household profile without any auth request', async () => {
        localStorage.setItem(APP_MODE_STORAGE_KEY, 'local')

        renderWithProviders(<UserProbe />, { withWorkspace: false })

        await waitFor(() =>
            expect(screen.getByTestId('probe')).toHaveTextContent('authed:user_kanegrowth_local')
        )
        expect(axiosInstance.post).not.toHaveBeenCalledWith(API_PATHS.AUTH.REFRESH, expect.anything())
        expect(axiosInstance.post).not.toHaveBeenCalled()
    })

    it('stays a guest on a fresh install so the first-run choice is shown', async () => {
        renderWithProviders(<UserProbe />, { withWorkspace: false })

        await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent('guest'))
        expect(axiosInstance.post).toHaveBeenCalledTimes(0)
    })

    it('hydrates the local profile when the api is unreachable', async () => {
        localStorage.setItem(APP_MODE_STORAGE_KEY, 'local')
        vi.mocked(axiosInstance.post).mockRejectedValue(new Error('network unreachable'))

        renderWithProviders(<UserProbe />, { withWorkspace: false })

        await waitFor(() =>
            expect(screen.getByTestId('probe')).toHaveTextContent('authed:user_kanegrowth_local')
        )
        expect(axiosInstance.post).not.toHaveBeenCalledWith(
            API_PATHS.AUTH.REFRESH,
            expect.anything()
        )
    })
})
