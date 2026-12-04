export type SigningGroup = 'macos' | 'windows' | 'updater' | 'android' | 'ios' | 'testflight'

export type IosMode = 'testflight' | 'adhoc' | 'unavailable'

export const SECRET_GROUPS: Record<SigningGroup, readonly string[]>

export const REQUIRED_ON_TAG: readonly Array<'macos' | 'windows' | 'android'>

export interface SigningGroupState {
    ok: boolean
    missing: string[]
}

export interface IosState {
    mode: IosMode
    missing: string[]
    testflightMissing: string[]
}

export interface SigningState {
    macos: SigningGroupState
    windows: SigningGroupState
    updater: SigningGroupState
    android: SigningGroupState
    ios: IosState
}

export function missingSecrets(
    env: Record<string, string | undefined>,
    group: SigningGroup
): string[]

export function detectSigningState(env?: Record<string, string | undefined>): SigningState

export function collectStrictBlockers(state: SigningState): string[]

export function renderSigningStatus(state: SigningState): string

export function main(
    argv?: string[],
    env?: Record<string, string | undefined>
): number
