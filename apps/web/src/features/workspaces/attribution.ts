import type { WorkspaceMember } from './types'

/**
 * Pure attribution helpers (issue #23). They stay IO-free so the transactions and budgets pages
 * can resolve an actor name from the already-loaded workspace member list without pulling a data
 * layer into their render path.
 */
export type ActorFields = { createdBy?: string | null; updatedBy?: string | null }

type CurrentUser = { _id: string; fullName?: string; email?: string }

/** Current-user id -> their name/email -> workspace member full name -> email -> `null`. */
export const resolveActorName = (
    actorId: string | null | undefined,
    members: WorkspaceMember[],
    currentUser?: CurrentUser | null
): string | null => {
    if (!actorId) return null

    if (currentUser && currentUser._id === actorId) {
        const name = currentUser.fullName?.trim()
        if (name) return name
        const email = currentUser.email?.trim()
        if (email) return email
        return 'You'
    }

    const member = members.find((entry) => entry.userId === actorId)
    if (!member) return null
    const name = member.fullName?.trim()
    if (name) return name
    const email = member.email?.trim()
    if (email) return email
    return null
}

export const attributionPrefix = (record: ActorFields): 'Added by' | 'Updated by' =>
    record.updatedBy && record.createdBy && record.updatedBy !== record.createdBy
        ? 'Updated by'
        : 'Added by'

export const attributionActorId = (record: ActorFields): string | null =>
    record.updatedBy ?? record.createdBy ?? null
