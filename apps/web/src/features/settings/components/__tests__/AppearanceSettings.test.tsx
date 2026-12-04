import React from 'react'
import { describe, it, expect, beforeEach } from 'vitest'
import { renderWithProviders, screen, userEvent } from '@/test/test-utils'
import AppearanceSettings from '../AppearanceSettings'
import { THEME_STORAGE_KEY } from '@lib/theme'

describe('AppearanceSettings', () => {
    beforeEach(() => {
        localStorage.clear()
        document.documentElement.removeAttribute('data-theme')
    })

    it('renders appearance radiogroup and applies selected preference', async () => {
        localStorage.setItem(THEME_STORAGE_KEY, 'system')

        renderWithProviders(<AppearanceSettings />)

        expect(screen.getByRole('radiogroup', { name: /appearance/i })).toBeInTheDocument()

        const light = screen.getByRole('radio', { name: /light/i })
        const dark = screen.getByRole('radio', { name: /dark/i })
        const system = screen.getByRole('radio', { name: /system/i })

        expect(light).toBeInTheDocument()
        expect(dark).toBeInTheDocument()
        expect(system).toBeInTheDocument()

        expect(light).not.toBeChecked()
        expect(dark).not.toBeChecked()
        expect(system).toBeChecked()

        const user = userEvent.setup()
        await user.click(light)

        expect(light).toBeChecked()
        expect(document.documentElement.getAttribute('data-theme')).toBe('light')
        expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
    })
})
