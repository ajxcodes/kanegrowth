import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderWithProviders as render, screen, userEvent } from '@/test/test-utils'
import DesktopWelcomePage from '../DesktopWelcomePage'
import { APP_MODE_STORAGE_KEY } from '@lib/appMode'

vi.mock('@lib/isTauri', () => ({ isTauriRuntime: () => true }))
vi.mock('@lib/appReload', () => ({ reloadApp: vi.fn() }))

const { reloadApp } = await import('@lib/appReload')

describe('DesktopWelcomePage', () => {
    beforeEach(() => {
        localStorage.clear()
        sessionStorage.clear()
        vi.clearAllMocks()
    })

    it('offers local-only, sign in and create account actions on a fresh install', async () => {
        render(<DesktopWelcomePage />, { withUser: false, withWorkspace: false })

        expect(screen.getByTestId('desktop-welcome')).toBeInTheDocument()
        expect(screen.getByRole('heading', { name: /welcome to kanegrowth/i })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Continue without an account' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Create account' })).toBeInTheDocument()

        const user = userEvent.setup()
        await user.click(screen.getByRole('button', { name: 'Continue without an account' }))

        expect(localStorage.getItem(APP_MODE_STORAGE_KEY)).toBe('local')
        expect(reloadApp).toHaveBeenCalledTimes(1)
    })

    it('sends Sign in to the login route after switching to cloud mode', async () => {
        const user = userEvent.setup()
        render(<DesktopWelcomePage />, { withUser: false, withWorkspace: false })

        await user.click(screen.getByRole('button', { name: 'Sign in' }))

        expect(localStorage.getItem(APP_MODE_STORAGE_KEY)).toBe('cloud')
        expect(sessionStorage.getItem('kanegrowth_post_mode_path')).toBe('/login')
        expect(reloadApp).toHaveBeenCalledTimes(1)
    })

    it('switching to sign in does not clear local data or profile', async () => {
        const profile = JSON.stringify({ userId: 'user_kanegrowth_local', displayName: 'Local' })
        localStorage.setItem('kanegrowth_local_profile', profile)
        const user = userEvent.setup()
        render(<DesktopWelcomePage />, { withUser: false, withWorkspace: false })

        await user.click(screen.getByRole('button', { name: 'Sign in' }))

        expect(localStorage.getItem(APP_MODE_STORAGE_KEY)).toBe('cloud')
        expect(localStorage.getItem('kanegrowth_local_profile')).toBe(profile)
        expect(reloadApp).toHaveBeenCalledTimes(1)
    })
})
