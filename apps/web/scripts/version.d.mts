// Type declarations for `scripts/version.mjs` so Vite/Vitest entry points (and editors) can import
// the pure builders from TypeScript while the implementation stays plain JavaScript.

export interface VersionRecord {
    client: string
    server: string
    api: number
}

export interface ClientBuildMetadata {
    version: string
    displayVersion: string
    channel: 'release' | 'debug' | 'dev'
    commit: string
    buildTime: string
    platform: string
    arch: string
    apiVersion: number
}

export declare function parseVersionRecord(text: string): VersionRecord
export declare function readVersionRecord(root?: string): VersionRecord
export declare function supportedApiVersions(api: number): number[]
export declare function sanitizeSemverBuildId(raw: string): string
export declare function resolveBuildChannel(input?: {
    envChannel?: string | null
    isDev?: boolean
    isDebug?: boolean
}): 'release' | 'debug' | 'dev'
export declare function createClientBuildMetadata(input: {
    client: string
    channel: 'release' | 'debug' | 'dev'
    commit: string
    buildTime: string
    platform?: string
    arch?: string
    api: number
}): ClientBuildMetadata
export declare function nextAndroidVersionCode(input: {
    buildTime: string
    previousCode?: string | number | null
    sequence?: number
}): number
export declare function createMsiVersion(client: string, build: number): string
export declare function createNativePackageVersion(input: {
    client: string
    channel?: string
    buildTime: string
    sequence: number
    sha: string
}): string
export declare function computeChangedReleaseTags(
    previous: Pick<VersionRecord, 'client' | 'server'>,
    next: Pick<VersionRecord, 'client' | 'server'>,
): { clientTag: string | null; serverTag: string | null }
export declare function computeVersionDrift(
    root?: string,
    record?: VersionRecord,
): Array<{ path: string; reason: string }>
export declare function applyVersionSync(root?: string): string[]
