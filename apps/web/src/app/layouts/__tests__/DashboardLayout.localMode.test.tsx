import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderWithProviders, screen, waitFor, userEvent } from '@/test/test-utils'
import DashboardLayout from '../DashboardLayout'
import { APP_MODE_STORAGE_KEY } from '@lib/appMode'

vi.mock('@lib/isTauri', () => ({ isTauriRuntime: () => true }))

vi.mock('@platform/sync/syncEngine', () => ({
    startSyncEngine: vi.fn(() => () => {}),
    syncNow: vi.fn(async () => {}),
    getSyncStatus: vi.fn(async () => ({
        online: true,
        pendingCount: 0,
        conflictCount: 0,
        failedCount: 0,
        failedOps: [],
        lastSyncedAt: null,
    })),
}))
vi.mock('@platform/offline/signOutFlow', () => ({
    countUnsyncedChanges: vi.fn(async () => 0),
    syncBeforeSignOut: vi.fn(async () => 0),
}))
vi.mock('@platform/timezoneSync', () => ({
    syncTimezoneOncePerSession: vi.fn(async () => {}),
    detectTimezone: vi.fn(() => 'UTC'),
}))

describe('DashboardLayout local-only mode', () => {
    beforeEach(() => {
        localStorage.clear()
        localStorage.setItem(APP_MODE_STORAGE_KEY, 'local')
    })

    it('hides cloud-only surfaces and shows the sign-in-to-sync affordance in local-only mode', async () => {
        renderWithProviders(<DashboardLayout />)

        await waitFor(() => expect(screen.getByText('KaneGrowth Household')).toBeInTheDocument())

        expect(screen.queryByTestId('notification-center-bell')).toBeNull()
        expect(screen.queryByRole('link', { name: 'Workspaces' })).toBeNull()
        expect(screen.queryByRole('link', { name: 'Saver' })).toBeNull()

        const user = userEvent.setup()
        await user.click(screen.getByRole('button', { name: /open settings/i }))

        expect(screen.queryByRole('link', { name: /get the desktop app/i })).toBeNull()
        expect(await screen.findByRole('button', { name: /sign in to sync/i })).toBeInTheDocument()
    })
})
