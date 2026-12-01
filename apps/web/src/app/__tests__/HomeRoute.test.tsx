import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderWithProviders, screen, waitFor } from '@/test/test-utils'
import { AppRoutes } from '../App'
import { isTauriRuntime } from '@lib/isTauri'
import axiosInstance from '@lib/axiosInstance'

vi.mock('@lib/isTauri', () => ({ isTauriRuntime: vi.fn() }))

vi.mock('@lib/axiosInstance', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
    },
}))

vi.mock('@platform/offline/wipeLocalData', () => ({
    wipeLocalData: vi.fn(async () => ({ pinCleared: false })),
}))

// The download page updates its manifest from GitHub on mount; keep the route test network-free.
vi.mock('@platform/desktop/releaseManifest', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@platform/desktop/releaseManifest')>()
    return {
        ...actual,
        fetchLiveReleaseManifest: vi.fn(async () => {
            throw new Error('offline in tests')
        }),
    }
})

describe('HomeRoute desktop vs web (issue #41)', () => {
    beforeEach(() => {
        localStorage.clear()
        vi.mocked(isTauriRuntime).mockReset()
        vi.mocked(axiosInstance.post).mockRejectedValue(new Error('Network Error'))
        vi.mocked(axiosInstance.get).mockRejectedValue(new Error('Network Error'))
    })

    afterEach(() => {
        vi.clearAllMocks()
    })

    it('renders the desktop welcome for an unauthenticated Tauri visitor and the landing page on the web', async () => {
        vi.mocked(isTauriRuntime).mockReturnValue(true)
        const desktop = renderWithProviders(<AppRoutes />, { route: '/', withWorkspace: false })

        expect(await screen.findByTestId('desktop-welcome')).toBeInTheDocument()
        expect(
            screen.queryByRole('heading', { level: 1, name: /know where every dollar went/i })
        ).toBeNull()
        desktop.unmount()

        vi.mocked(isTauriRuntime).mockReturnValue(false)
        renderWithProviders(<AppRoutes />, { route: '/', withWorkspace: false })

        await waitFor(() =>
            expect(
                screen.getByRole('heading', { level: 1, name: /know where every dollar went/i })
            ).toBeInTheDocument()
        )
        expect(screen.queryByTestId('desktop-welcome')).toBeNull()
    })

    it('redirects /download to the app root inside the Tauri runtime', async () => {
        vi.mocked(isTauriRuntime).mockReturnValue(true)
        const desktop = renderWithProviders(<AppRoutes />, { route: '/download', withWorkspace: false })

        expect(await screen.findByTestId('desktop-welcome')).toBeInTheDocument()
        desktop.unmount()

        vi.mocked(isTauriRuntime).mockReturnValue(false)
        renderWithProviders(<AppRoutes />, { route: '/download', withWorkspace: false })

        expect(
            await screen.findByRole('heading', { name: /download kanegrowth for desktop/i })
        ).toBeInTheDocument()
    })
})
