import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderWithProviders, screen, waitFor } from '@/test/test-utils'
import { useWorkspace } from '../useWorkspace'
import { APP_MODE_STORAGE_KEY } from '@lib/appMode'
import { LOCAL_WORKSPACE_ID } from '@lib/localProfile'

vi.mock('@lib/isTauri', () => ({ isTauriRuntime: () => true }))

const fetchWorkspaces = vi.fn()
vi.mock('@features/workspaces/workspaceApi', () => ({
    fetchWorkspaces: (...args: unknown[]) => fetchWorkspaces(...args),
}))

const WorkspaceProbe = () => {
    const { activeWorkspaceId, workspaces, canEdit, isPersonal } = useWorkspace()
    return (
        <div data-testid="probe">
            {`${activeWorkspaceId ?? 'none'}|${workspaces.length}|${canEdit ? 'edit' : 'read'}|${
                isPersonal ? 'personal' : 'workspace'
            }`}
        </div>
    )
}

describe('WorkspaceProvider local mode', () => {
    beforeEach(() => {
        localStorage.clear()
        localStorage.setItem(APP_MODE_STORAGE_KEY, 'local')
        fetchWorkspaces.mockReset()
    })

    it('exposes the local household workspace without fetching workspaces', async () => {
        renderWithProviders(<WorkspaceProbe />)

        await waitFor(() =>
            expect(screen.getByTestId('probe')).toHaveTextContent(
                `${LOCAL_WORKSPACE_ID}|1|edit|workspace`
            )
        )
        expect(fetchWorkspaces).not.toHaveBeenCalled()
    })
})
