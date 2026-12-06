import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// BUG-27: on the desktop/mobile shells an external anchor silently no-ops, so ExternalLink hands
// the URL to the OS browser. Mock the same two seams ExternalLink.test.tsx uses.
const mockIsTauriRuntime = vi.fn()
vi.mock('@lib/isTauri', () => ({
    isTauriRuntime: () => mockIsTauriRuntime(),
}))

const openExternalUrl = vi.fn()
vi.mock('@lib/openExternal', () => ({
    openExternalUrl: (url: string) => openExternalUrl(url),
}))

import SupportSettings from '../SupportSettings'
import { SUPPORT_LINKS, type SupportLink } from '@lib/supportLinks'

const allDisabled = SUPPORT_LINKS.map((link) => ({ ...link, enabled: false }))

describe('SupportSettings', () => {
    beforeEach(() => {
        mockIsTauriRuntime.mockReset()
        mockIsTauriRuntime.mockReturnValue(false)
        openExternalUrl.mockReset()
    })

    it('renders the Support development card with an external Ko-fi link', () => {
        render(<SupportSettings />)

        expect(screen.getByText('Support development')).toBeInTheDocument()
        const kofi = screen.getByRole('link', { name: /ko-fi/i })
        expect(kofi).toHaveAttribute('href', 'https://ko-fi.com/ajxcodes')
        expect(kofi).toHaveAttribute('target', '_blank')
        expect(kofi).toHaveAttribute('rel', 'noopener noreferrer')
    })

    it('omits disabled providers', () => {
        render(<SupportSettings />)

        expect(screen.queryByRole('link', { name: /liberapay/i })).not.toBeInTheDocument()
        expect(screen.queryByRole('link', { name: /github sponsors/i })).not.toBeInTheDocument()
    })

    it('renders a newly enabled provider without component changes', () => {
        const links: readonly SupportLink[] = SUPPORT_LINKS.map((link) =>
            link.id === 'liberapay'
                ? { ...link, enabled: true, url: 'https://liberapay.com/ajxcodes' }
                : link
        )
        render(<SupportSettings links={links} />)

        expect(screen.getByRole('link', { name: /liberapay/i })).toHaveAttribute(
            'href',
            'https://liberapay.com/ajxcodes'
        )
        expect(screen.getByRole('link', { name: /ko-fi/i })).toBeInTheDocument()
    })

    it('renders nothing when no provider is enabled', () => {
        render(<SupportSettings links={allDisabled} />)

        expect(screen.queryByText('Support development')).not.toBeInTheDocument()
        expect(screen.queryByRole('region', { name: /support/i })).not.toBeInTheDocument()
    })

    it('hands the Ko-fi URL to the OS opener in the Tauri shell', async () => {
        mockIsTauriRuntime.mockReturnValue(true)
        const user = userEvent.setup()
        render(<SupportSettings />)

        await user.click(screen.getByRole('link', { name: /ko-fi/i }))

        expect(openExternalUrl).toHaveBeenCalledWith('https://ko-fi.com/ajxcodes')
    })
})
