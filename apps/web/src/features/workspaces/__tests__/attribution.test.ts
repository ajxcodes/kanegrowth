import { describe, expect, it } from 'vitest'
import { attributionActorId, attributionPrefix, resolveActorName } from '../attribution'
import type { WorkspaceMember } from '../types'

const members: WorkspaceMember[] = [
    { userId: 'user1', role: 'owner', fullName: 'Jamie Rivera', email: 'jamie@example.com' },
    { userId: 'user2', role: 'editor', fullName: 'Alex Kim', email: 'alex@example.com' },
    { userId: 'user3', role: 'viewer', email: 'sam@example.com' },
]

const currentUser = {
    _id: 'user1',
    fullName: 'Jamie Rivera',
    email: 'jamie@example.com',
}

describe('workspace attribution helpers', () => {
    it('resolves the latest editor name and labels edited records', () => {
        expect(resolveActorName('user2', members, currentUser)).toBe('Alex Kim')
        expect(attributionPrefix({ createdBy: 'u1', updatedBy: 'u2' })).toBe('Updated by')
    })

    it('resolves the signed-in user first, then falls back to email and refuses unknown actors', () => {
        expect(resolveActorName('user1', members, currentUser)).toBe('Jamie Rivera')
        expect(resolveActorName('user3', members, currentUser)).toBe('sam@example.com')
        expect(resolveActorName('outsider', members, currentUser)).toBeNull()
        expect(resolveActorName(null, members, currentUser)).toBeNull()
    })

    it('prefers updatedBy, then createdBy, and defaults to an added-by label', () => {
        expect(attributionActorId({ createdBy: 'u1', updatedBy: 'u2' })).toBe('u2')
        expect(attributionActorId({ createdBy: 'u1' })).toBe('u1')
        expect(attributionActorId({})).toBeNull()
        expect(attributionPrefix({ createdBy: 'u1', updatedBy: 'u1' })).toBe('Added by')
        expect(attributionPrefix({ createdBy: 'u1' })).toBe('Added by')
    })
})
