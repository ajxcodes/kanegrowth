import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, userEvent } from '@/test/test-utils'
import AppModeSettings from '../components/AppModeSettings'
import { APP_MODE_STORAGE_KEY } from '@lib/appMode'

vi.mock('@lib/isTauri', () => ({ isTauriRuntime: () => true }))
vi.mock('@lib/appReload', () => ({ reloadApp: vi.fn() }))

const exportLocal = vi.fn(async () => {})
vi.mock('@features/settings/hooks/useLocalBackup', () => ({
    useLocalBackup: () => ({ exportLocal }),
}))

const wipeLocalData = vi.fn()
vi.mock('@platform/offline/wipeLocalData', () => ({ wipeLocalData: (...args: unknown[]) => wipeLocalData(...args) }))
const resetLocalData = vi.fn()
vi.mock('@platform/sync/syncEngine', () => ({ resetLocalData: (...args: unknown[]) => resetLocalData(...args) }))

const { reloadApp } = await import('@lib/appReload')

describe('AppModeSettings', () => {
    beforeEach(() => {
        localStorage.clear()
        sessionStorage.clear()
        vi.clearAllMocks()
    })

    it('offers an export before sign-in and never wipes the local profile', async () => {
        localStorage.setItem(APP_MODE_STORAGE_KEY, 'local')
        render(<AppModeSettings />)

        expect(screen.getByRole('button', { name: /export a backup/i })).toBeInTheDocument()
        const signIn = screen.getByRole('button', { name: /sign in to sync/i })

        const user = userEvent.setup()
        await user.click(signIn)

        expect(localStorage.getItem(APP_MODE_STORAGE_KEY)).toBe('cloud')
        expect(reloadApp).toHaveBeenCalledTimes(1)
        expect(wipeLocalData).not.toHaveBeenCalled()
        expect(resetLocalData).not.toHaveBeenCalled()
    })

    it('switches back to local-only mode from cloud mode without touching local data', async () => {
        localStorage.setItem(APP_MODE_STORAGE_KEY, 'cloud')
        render(<AppModeSettings />)

        const switchButton = screen.getByRole('button', { name: /switch to local-only mode/i })

        const user = userEvent.setup()
        await user.click(switchButton)

        expect(localStorage.getItem(APP_MODE_STORAGE_KEY)).toBe('local')
        expect(resetLocalData).not.toHaveBeenCalled()
        expect(wipeLocalData).not.toHaveBeenCalled()
        expect(reloadApp).toHaveBeenCalledTimes(1)
    })
})
