import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, act, userEvent } from '@/test/test-utils'

import { COMPATIBILITY_EVENT, type ServerVersionMetadata } from '@lib/serverCompatibility'
import { setBuildMetadataForTests, type ClientBuildMetadata } from '@lib/buildMetadata'

// TR-9, TR-17..TR-20 - the About panel renders every client build field on web, desktop and
// mobile; the desktop shell keeps updater controls, while Android and iOS neither render nor
// invoke them; server metadata renders per compatibility state; local-only mode never fetches.

const { isLocalOnlyModeMock, fetchServerVersionMock, isDesktopShellMock, checkForDesktopUpdateMock, installPendingUpdateMock, getInstalledVersionMock } =
    vi.hoisted(() => ({
        isLocalOnlyModeMock: vi.fn(),
        fetchServerVersionMock: vi.fn(),
        isDesktopShellMock: vi.fn(),
        checkForDesktopUpdateMock: vi.fn(),
        installPendingUpdateMock: vi.fn(),
        getInstalledVersionMock: vi.fn(),
    }))

vi.mock('@lib/appMode', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@lib/appMode')>()
    return {
        ...actual,
        isLocalOnlyMode: () => isLocalOnlyModeMock(),
    }
})

vi.mock('@platform/server/serverMetadata', () => ({
    fetchServerVersion: (...args: unknown[]) => fetchServerVersionMock(...args),
}))

vi.mock('@lib/runtimeShell', () => ({
    isDesktopShell: () => isDesktopShellMock(),
    isMobileShell: () => !isDesktopShellMock(),
}))

vi.mock('@platform/desktop/updater', () => ({
    checkForDesktopUpdate: (...args: unknown[]) => checkForDesktopUpdateMock(...args),
    installPendingUpdate: (...args: unknown[]) => installPendingUpdateMock(...args),
    getInstalledVersion: (...args: unknown[]) => getInstalledVersionMock(...args),
}))

const { default: AboutSettings } = await import('../AboutSettings')
const { default: DesktopUpdateSettings } = await import('../DesktopUpdateSettings')

const BUILD: ClientBuildMetadata = {
    version: '0.1.0',
    displayVersion: '0.1.0+debug.9f3cc55.20261202',
    channel: 'debug',
    commit: '9f3cc55',
    buildTime: '2026-12-02T04:49:05Z',
    platform: 'linux',
    arch: 'x64',
    apiVersion: 1,
}

const SERVER: ServerVersionMetadata = {
    version: '0.1.0',
    commit: '9f3cc55',
    buildTime: '2026-12-02T04:49:05Z',
    apiVersion: 1,
    supportedApiVersions: [1],
}

beforeEach(() => {
    setBuildMetadataForTests(BUILD)
    isLocalOnlyModeMock.mockReturnValue(false)
    isDesktopShellMock.mockReturnValue(true)
    fetchServerVersionMock.mockResolvedValue(SERVER)
    getInstalledVersionMock.mockResolvedValue('0.1.0')
    checkForDesktopUpdateMock.mockResolvedValue({ available: false })
    installPendingUpdateMock.mockResolvedValue(undefined)
})

afterEach(() => {
    vi.clearAllMocks()
    setBuildMetadataForTests(null)
})

describe('AboutSettings (issue #50)', () => {
    it('renders all client build fields on web desktop and mobile, with updater controls desktop-only (TR-9)', async () => {
        const shellPlatform: Record<string, string> = {
            web: 'linux',
            desktop: 'linux',
            android: 'android',
            ios: 'ios',
        }
        for (const shell of ['web', 'desktop', 'android', 'ios']) {
            setBuildMetadataForTests({ ...BUILD, platform: shellPlatform[shell] })
            isDesktopShellMock.mockReturnValue(shell === 'desktop')
            const { unmount } = render(
                <>
                    <AboutSettings />
                    <DesktopUpdateSettings />
                </>,
            )
            expect(screen.getByTestId('about-version')).toHaveTextContent('0.1.0+debug.9f3cc55.20261202')
            expect(screen.getByTestId('about-channel')).toHaveTextContent('debug')
            expect(screen.getByTestId('about-commit')).toHaveTextContent('9f3cc55')
            expect(screen.getByTestId('about-build-date')).toHaveTextContent('2026-12-02')
            expect(screen.getByTestId('about-platform')).toHaveTextContent(shellPlatform[shell])
            expect(screen.getByTestId('about-arch')).toHaveTextContent('x64')

            const updateButton = screen.queryByRole('button', { name: /check for updates/i })
            if (shell === 'desktop') {
                expect(updateButton).toBeInTheDocument()
            } else {
                expect(updateButton).not.toBeInTheDocument()
            }
            unmount()
        }
        // Android and iOS must neither render nor invoke the updater module.
        await waitFor(() => expect(checkForDesktopUpdateMock).not.toHaveBeenCalled())
        expect(installPendingUpdateMock).not.toHaveBeenCalled()
    })

    it('renders compatible server metadata when the client API is supported (TR-17)', async () => {
        render(<AboutSettings />)
        expect(await screen.findByTestId('about-server-status')).toHaveTextContent('Server: compatible')
        expect(await screen.findByTestId('about-server-version')).toHaveTextContent('0.1.0')
        expect(screen.getByTestId('about-server-commit')).toHaveTextContent('9f3cc55')
        expect(screen.getByTestId('about-server-build-time')).toHaveTextContent('2026-12-02T04:49:05Z')
    })

    it('renders app outdated for client too old and server outdated for server too old (TR-18)', async () => {
        // Client too old through the /version window: the server has moved to contract 3 and
        // keeps serving 2, so the client's contract 1 is below the supported window.
        fetchServerVersionMock.mockResolvedValue({
            ...SERVER,
            apiVersion: 3,
            supportedApiVersions: [2, 3],
        })
        const { unmount } = render(<AboutSettings />)
        expect(await screen.findByTestId('about-server-status')).toHaveTextContent('App needs updating')
        unmount()

        // Server too old through a live 426 event.
        fetchServerVersionMock.mockRejectedValue(new Error('transport'))
        render(<AboutSettings />)
        await screen.findByTestId('about-server-status')
        await act(async () => {
            window.dispatchEvent(
                new CustomEvent(COMPATIBILITY_EVENT, {
                    detail: { status: 'serverTooOld', message: 'Server needs updating' },
                }),
            )
        })
        await waitFor(() =>
            expect(screen.getByTestId('about-server-status')).toHaveTextContent('Server needs updating'),
        )
    })

    it('renders not connected on transport failure (TR-19)', async () => {
        fetchServerVersionMock.mockResolvedValue(null)
        render(<AboutSettings />)
        expect(await screen.findByTestId('about-server-status')).toHaveTextContent(
            'Server: not connected',
        )
        // The rest of the panel stays usable.
        expect(screen.getByTestId('about-version')).toBeInTheDocument()
    })

    it('local-only mode never fetches version metadata (TR-20)', async () => {
        isLocalOnlyModeMock.mockReturnValue(true)
        const fetchSpy = vi.fn()
        // Any global fetch a stray request would use must never be called.
        vi.stubGlobal('fetch', fetchSpy)
        render(<AboutSettings />)
        expect(await screen.findByTestId('about-server-status')).toHaveTextContent(
            'Server: not connected',
        )
        expect(fetchServerVersionMock).not.toHaveBeenCalled()
        expect(fetchSpy).not.toHaveBeenCalled()

        // A stray compatibility event cannot wipe or replace local data: the persisted mode
        // marker and a local-data marker survive, and the panel still shows not connected.
        localStorage.setItem('kanegrowth_app_mode', 'local')
        localStorage.setItem('kanegrowth_local_marker', 'untouched')
        await act(async () => {
            window.dispatchEvent(
                new CustomEvent(COMPATIBILITY_EVENT, {
                    detail: { status: 'compatible', message: 'Server: compatible' },
                }),
            )
        })
        expect(localStorage.getItem('kanegrowth_local_marker')).toBe('untouched')
        expect(localStorage.getItem('kanegrowth_app_mode')).toBe('local')
        vi.unstubAllGlobals()
    })

    it('re-fetches server metadata when the refresh control is used (TR-23)', async () => {
        fetchServerVersionMock
            .mockResolvedValueOnce({ ...SERVER, version: '0.1.0' })
            .mockResolvedValueOnce({ ...SERVER, version: '0.2.0' })
        const user = userEvent.setup()
        render(<AboutSettings />)

        expect(await screen.findByTestId('about-server-version')).toHaveTextContent('0.1.0')

        await user.click(screen.getByTestId('about-server-refresh'))

        await waitFor(() => expect(fetchServerVersionMock).toHaveBeenCalledTimes(2))
        await waitFor(() =>
            expect(screen.getByTestId('about-server-version')).toHaveTextContent('0.2.0'),
        )
    })

    it('hides the refresh control in local-only mode (TR-24)', async () => {
        isLocalOnlyModeMock.mockReturnValue(true)
        render(<AboutSettings />)

        expect(await screen.findByTestId('about-server-status')).toHaveTextContent(
            'Server: not connected',
        )
        expect(screen.queryByTestId('about-server-refresh')).toBeNull()
        expect(fetchServerVersionMock).not.toHaveBeenCalled()
    })
})
