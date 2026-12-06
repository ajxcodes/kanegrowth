import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, userEvent, waitFor } from '@/test/test-utils'

import { setBuildMetadataForTests, type ClientBuildMetadata } from '@lib/buildMetadata'
import type { GithubClientRelease } from '@lib/githubRelease'
import { publishPwaUpdate, resetPwaUpdateStateForTests } from '@lib/pwaUpdateState'

/**
 * Issue #77: the shell-aware Updates card. Web renders the shared PWA state, Android renders the
 * store note plus the click-only GitHub Releases check, iOS renders the store note, and desktop
 * renders nothing so `DesktopUpdateSettings` stays the single updater home.
 */

const { resolveRuntimeShellMock, fetchLatestClientReleaseMock, isTauriRuntimeMock, openExternalUrlMock } =
    vi.hoisted(() => ({
        resolveRuntimeShellMock: vi.fn(),
        fetchLatestClientReleaseMock: vi.fn(),
        isTauriRuntimeMock: vi.fn(),
        openExternalUrlMock: vi.fn(),
    }))

vi.mock('@lib/runtimeShell', () => ({
    resolveRuntimeShell: () => resolveRuntimeShellMock(),
}))

vi.mock('@lib/githubRelease', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@lib/githubRelease')>()
    return {
        ...actual,
        fetchLatestClientRelease: (...args: unknown[]) => fetchLatestClientReleaseMock(...args),
    }
})

vi.mock('@lib/isTauri', () => ({
    isTauriRuntime: () => isTauriRuntimeMock(),
}))

vi.mock('@lib/openExternal', () => ({
    openExternalUrl: (...args: unknown[]) => openExternalUrlMock(...args),
}))

const { default: UpdateStatusSettings } = await import('../UpdateStatusSettings')

const BUILD: ClientBuildMetadata = {
    version: '0.1.0',
    displayVersion: '0.1.0+debug.9f3cc55.20261202',
    channel: 'debug',
    commit: '9f3cc55',
    buildTime: '2026-12-02T04:49:05Z',
    platform: 'android',
    arch: 'aarch64',
    apiVersion: 1,
}

const APK_URL =
    'https://github.com/ajxcodes/kanegrowth/releases/download/client-v0.2.0/KaneGrowth_0.2.0_universal.apk'

const RELEASE: GithubClientRelease = {
    tag: 'client-v0.2.0',
    version: '0.2.0',
    notesUrl: 'https://github.com/ajxcodes/kanegrowth/releases/tag/client-v0.2.0',
    apk: {
        name: 'KaneGrowth_0.2.0_universal.apk',
        url: APK_URL,
    },
}

beforeEach(() => {
    setBuildMetadataForTests({ ...BUILD })
    resolveRuntimeShellMock.mockReturnValue('android')
    fetchLatestClientReleaseMock.mockResolvedValue(RELEASE)
    isTauriRuntimeMock.mockReturnValue(false)
    openExternalUrlMock.mockResolvedValue(undefined)
})

afterEach(() => {
    vi.clearAllMocks()
    setBuildMetadataForTests(null)
    act(() => resetPwaUpdateStateForTests())
})

describe('UpdateStatusSettings (issue #77)', () => {
    it('renders the Play Store note and the GitHub check on Android (TR-12)', () => {
        render(<UpdateStatusSettings />)

        expect(screen.getByTestId('update-mobile-note')).toHaveTextContent(/Play Store/)
        expect(screen.getByRole('button', { name: /Check GitHub releases/ })).toBeVisible()
    })

    it('renders the App Store note and no GitHub check on iOS (TR-13)', () => {
        resolveRuntimeShellMock.mockReturnValue('ios')
        render(<UpdateStatusSettings />)

        expect(screen.getByTestId('update-mobile-note')).toHaveTextContent(/App Store/)
        expect(screen.queryByRole('button', { name: /Check GitHub releases/ })).toBeNull()
    })

    it('renders nothing on the desktop shell (TR-14)', () => {
        resolveRuntimeShellMock.mockReturnValue('desktop')
        const { container } = render(<UpdateStatusSettings />)

        expect(container).toBeEmptyDOMElement()
    })

    it('offers the newer GitHub release APK for download (TR-15)', async () => {
        const user = userEvent.setup()
        render(<UpdateStatusSettings />)

        await user.click(screen.getByTestId('update-github-check'))

        expect(await screen.findByTestId('update-github-available')).toHaveTextContent('0.2.0')
        expect(screen.getByRole('link', { name: 'Download APK' })).toHaveAttribute('href', APK_URL)
    })

    it('reports when the installed APK matches the latest release (TR-16)', async () => {
        fetchLatestClientReleaseMock.mockResolvedValue({ ...RELEASE, version: '0.1.0' })
        const user = userEvent.setup()
        render(<UpdateStatusSettings />)

        await user.click(screen.getByTestId('update-github-check'))

        expect(await screen.findByTestId('update-github-current')).toHaveTextContent(
            /latest GitHub release \(0\.1\.0\)/,
        )
    })

    it('reports when the installed build is ahead of GitHub (TR-17)', async () => {
        setBuildMetadataForTests({ ...BUILD, version: '0.2.0' })
        fetchLatestClientReleaseMock.mockResolvedValue({ ...RELEASE, version: '0.1.0' })
        const user = userEvent.setup()
        render(<UpdateStatusSettings />)

        await user.click(screen.getByTestId('update-github-check'))

        expect(await screen.findByTestId('update-github-ahead')).toHaveTextContent(
            /newer than the latest GitHub release/,
        )
    })

    it('shows an error when the GitHub check fails (TR-18)', async () => {
        fetchLatestClientReleaseMock.mockRejectedValue(new Error('rate limited'))
        const user = userEvent.setup()
        render(<UpdateStatusSettings />)

        await user.click(screen.getByTestId('update-github-check'))

        expect(await screen.findByTestId('update-github-error')).toHaveTextContent(
            /Couldn't check GitHub releases/,
        )
        expect(screen.getByRole('link', { name: /GitHub releases/ })).toHaveAttribute(
            'href',
            'https://github.com/ajxcodes/kanegrowth/releases',
        )
    })

    it('does not fetch GitHub releases until asked (TR-19)', async () => {
        const user = userEvent.setup()
        render(<UpdateStatusSettings />)

        expect(fetchLatestClientReleaseMock).not.toHaveBeenCalled()

        await user.click(screen.getByTestId('update-github-check'))
        await waitFor(() => expect(fetchLatestClientReleaseMock).toHaveBeenCalledTimes(1))
    })

    it('hands the APK URL to the OS opener in the Tauri shell (TR-20)', async () => {
        isTauriRuntimeMock.mockReturnValue(true)
        const user = userEvent.setup()
        render(<UpdateStatusSettings />)

        await user.click(screen.getByTestId('update-github-check'))
        await user.click(await screen.findByRole('link', { name: 'Download APK' }))

        await waitFor(() => expect(openExternalUrlMock).toHaveBeenCalledWith(APK_URL))
    })

    it('surfaces a waiting PWA update and applies it on demand (TR-21)', async () => {
        resolveRuntimeShellMock.mockReturnValue('web')
        const applyUpdate = vi.fn().mockResolvedValue(undefined)
        publishPwaUpdate({ needRefresh: true, applyUpdate })
        const user = userEvent.setup()
        render(<UpdateStatusSettings />)

        expect(screen.getByTestId('update-pwa-status')).toHaveTextContent(/new version/i)

        await user.click(screen.getByRole('button', { name: 'Update now' }))
        expect(applyUpdate).toHaveBeenCalledTimes(1)
    })

    it('shows a neutral PWA state when no update is waiting (TR-22)', () => {
        resolveRuntimeShellMock.mockReturnValue('web')
        render(<UpdateStatusSettings />)

        expect(screen.getByTestId('update-pwa-status')).toHaveTextContent(/No update waiting/)
        expect(screen.queryByRole('button', { name: 'Update now' })).toBeNull()
    })
})
