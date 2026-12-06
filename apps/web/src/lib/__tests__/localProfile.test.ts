import { describe, it, expect } from 'vitest'
import {
    createDefaultLocalProfile,
    getOrCreateLocalProfile,
    LOCAL_PROFILE_STORAGE_KEY,
    LOCAL_USER_ID,
    LOCAL_WORKSPACE_ID,
    readLocalProfile,
    toLocalUser,
    toLocalWorkspace,
    writeLocalProfile,
} from '../localProfile'

describe('localProfile', () => {
    it('returns a stable household identity and workspace across reads', () => {
        const first = getOrCreateLocalProfile()
        const second = getOrCreateLocalProfile()

        expect(first.userId).toBe(LOCAL_USER_ID)
        expect(second.userId).toBe(LOCAL_USER_ID)
        expect(first.workspaceId).toBe(LOCAL_WORKSPACE_ID)
        expect(second.workspaceId).toBe(LOCAL_WORKSPACE_ID)
        expect(localStorage.getItem(LOCAL_PROFILE_STORAGE_KEY)).not.toBeNull()
        expect(readLocalProfile()).toEqual(first)
    })

    it('projects a local user without cloud verification or legal gates', () => {
        const user = toLocalUser(getOrCreateLocalProfile())

        expect(user._id).toBe(LOCAL_USER_ID)
        expect(user.isEmailVerified).toBeUndefined()
        expect(user.legalAcceptance).toBeUndefined()
        expect(user.legalVersions).toBeUndefined()
    })

    it('projects a single-member owner workspace', () => {
        const workspace = toLocalWorkspace(getOrCreateLocalProfile())

        expect(workspace._id).toBe(LOCAL_WORKSPACE_ID)
        expect(workspace.ownerId).toBe(LOCAL_USER_ID)
        expect(workspace.members).toHaveLength(1)
        expect(workspace.members[0]).toMatchObject({ userId: LOCAL_USER_ID, role: 'owner' })
    })

    it('round-trips a newly added currency code through the local profile', () => {
        writeLocalProfile({ ...createDefaultLocalProfile(), preferredCurrency: 'PHP' })

        expect(readLocalProfile()?.preferredCurrency).toBe('PHP')
        expect(toLocalUser(getOrCreateLocalProfile()).preferredCurrency).toBe('PHP')
    })
})
