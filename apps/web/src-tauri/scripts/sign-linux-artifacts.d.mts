export const CHECKSUM_FILE_NAME: string

export type LinuxSigningMode = 'packages' | 'checksums'

export interface RunResult {
    status: number | null
    stdout?: string | Buffer | null
    stderr?: string | Buffer | null
}

export interface RunOptions {
    env?: Record<string, string | undefined>
    input?: string
}

export type Run = (command: string, args: string[], options?: RunOptions) => RunResult

export interface SignLinuxArtifactsOptions {
    assetsDir?: string
    env?: Record<string, string | undefined>
    mode?: LinuxSigningMode
    publicKey?: string | null
    gpg?: string
    rpm?: string
    run?: Run
    tmpRoot?: string
    log?: (message: string) => void
}

export interface SignLinuxArtifactsResult {
    signed: boolean
}

export function selectLinuxArtifacts(names: string[]): string[]

export function gpgSignArgs(file: string, fingerprint: string): string[]

export function rpmAddSignArgs(
    file: string,
    fingerprint: string,
    gpgHome: string,
    gpg: string
): string[]

export function signLinuxArtifacts(
    options?: SignLinuxArtifactsOptions
): SignLinuxArtifactsResult

export function main(
    argv?: string[],
    env?: Record<string, string | undefined>
): number
