import type { SupportedCurrency, User } from '@lib/types/api'
import type { DateFormat } from '@lib/userPreferences'
import { DEFAULT_CURRENCY } from '@lib/currencies'
import { DEFAULT_DATE_FORMAT, DEFAULT_PAGE_SIZE } from '@lib/userPreferences'
import { detectTimezone } from '@lib/timezone'
import householdFixture from '@fixtures/analytics/household_fixture.json'

/**
 * Issue #41: the local household's reserved identity. Reuses the canonical analytics fixture's ids
 * so a demo-seeded standalone build and a user-created local profile can never drift apart.
 */
export const LOCAL_USER_ID: string = householdFixture.userId
export const LOCAL_WORKSPACE_ID: string = householdFixture.workspaceId
export const LOCAL_PROFILE_STORAGE_KEY = 'kanegrowth_local_profile'

export interface LocalProfile {
    userId: string
    workspaceId: string
    fullName: string
    email: string
    preferredCurrency: SupportedCurrency
    dateFormat: DateFormat
    pageSize: number
    timezone: string
    createdAt: string
}

/**
 * Structural equivalent of `features/workspaces`' `Workspace`. Declared here (rather than imported)
 * because `lib/` is a leaf layer and may not reach into features/.
 */
export interface LocalWorkspace {
    _id: string
    name: string
    ownerId: string
    members: { userId: string; role: 'owner' | 'editor' | 'viewer'; fullName?: string; email?: string }[]
    createdAt?: string
    updatedAt?: string
}

export const createDefaultLocalProfile = (now: Date = new Date()): LocalProfile => ({
    userId: LOCAL_USER_ID,
    workspaceId: LOCAL_WORKSPACE_ID,
    fullName: 'KaneGrowth Household',
    email: 'household@kanegrowth.local',
    preferredCurrency: DEFAULT_CURRENCY,
    dateFormat: DEFAULT_DATE_FORMAT,
    pageSize: DEFAULT_PAGE_SIZE,
    timezone: detectTimezone() ?? 'UTC',
    createdAt: now.toISOString(),
})

export const readLocalProfile = (): LocalProfile | null => {
    try {
        const raw = localStorage.getItem(LOCAL_PROFILE_STORAGE_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw) as Partial<LocalProfile> | null
        if (!parsed || typeof parsed !== 'object') return null
        if (!parsed.userId || !parsed.workspaceId) return null
        return parsed as LocalProfile
    } catch {
        return null
    }
}

export const writeLocalProfile = (profile: LocalProfile): void => {
    try {
        localStorage.setItem(LOCAL_PROFILE_STORAGE_KEY, JSON.stringify(profile))
    } catch {
        // Storage unavailable: the in-memory identity still works for this session.
    }
}

/** Stable across reads: the first call persists the household identity, later calls reuse it. */
export const getOrCreateLocalProfile = (): LocalProfile => {
    const existing = readLocalProfile()
    if (existing) return existing
    const created = createDefaultLocalProfile()
    writeLocalProfile(created)
    return created
}

/**
 * Deliberately omits `isEmailVerified`, `legalAcceptance` and `legalVersions`:
 * `ProtectedRoute` only diverts on `isEmailVerified === false`, and `LegalGate` is a passthrough
 * when there is no acceptance/version payload.
 */
export const toLocalUser = (profile: LocalProfile): User => ({
    _id: profile.userId,
    fullName: profile.fullName,
    email: profile.email,
    timezone: profile.timezone,
    preferredCurrency: profile.preferredCurrency,
    dateFormat: profile.dateFormat,
    pageSize: profile.pageSize,
})

export const toLocalWorkspace = (profile: LocalProfile): LocalWorkspace => ({
    _id: profile.workspaceId,
    name: 'Household',
    ownerId: profile.userId,
    members: [
        {
            userId: profile.userId,
            role: 'owner',
            fullName: profile.fullName,
            email: profile.email,
        },
    ],
    createdAt: profile.createdAt,
    updatedAt: profile.createdAt,
})
