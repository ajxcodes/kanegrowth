/**
 * Immutable snapshot of one client build (issue #50). Vite injects the literal object via
 * `define: { __KG_BUILD_METADATA__ }`, so the client version can never be rewritten at runtime.
 * All consumers (headers, About panel, e2e expectations) read through this module instead of
 * scattering `import.meta.env` reads.
 */

export interface ClientBuildMetadata {
    /** Clean client semver from the root `VERSION` record. */
    version: string
    /**
     * What the About panel and headers report: clean semver for release builds, and
     * `version+channel.shortSha.yyyymmdd` for dev/debug builds.
     */
    displayVersion: string
    channel: 'release' | 'debug' | 'dev'
    /** Seven-character git sha, or `unknown` when the build context had none. */
    commit: string
    /** RFC3339 UTC build timestamp. */
    buildTime: string
    /** Baked platform (`TAURI_ENV_PLATFORM`) or empty for browser builds. */
    platform: string
    /** Baked arch (`TAURI_ENV_ARCH`) or empty for browser builds. */
    arch: string
    /** Integer API contract revision this client speaks (`VERSION.api`). */
    apiVersion: number
}

export const CLIENT_BUILD_METADATA_GLOBAL = '__KG_BUILD_METADATA__'

/** Tests only: swap the injected snapshot for a deterministic fixture. */
let override: ClientBuildMetadata | null = null

export const setBuildMetadataForTests = (metadata: ClientBuildMetadata | null): void => {
    override = metadata
}

const FALLBACK_METADATA: ClientBuildMetadata = {
    version: 'unknown',
    displayVersion: 'unknown',
    channel: 'release',
    commit: 'unknown',
    buildTime: '',
    platform: '',
    arch: '',
    apiVersion: 1,
}

// Vite's `define` substitutes the literal snapshot for this identifier at transform time. The
// `typeof` guard keeps the module loadable if a non-Vite consumer forgets the define.
const injected: ClientBuildMetadata | undefined =
    typeof __KG_BUILD_METADATA__ === 'undefined' ? undefined : __KG_BUILD_METADATA__

/** The build's immutable metadata, with browser platform/arch fallbacks applied. */
export const getBuildMetadata = (): ClientBuildMetadata => {
    const raw = override ?? injected ?? FALLBACK_METADATA
    return {
        ...raw,
        platform: raw.platform || resolveRuntimePlatform(),
        arch: raw.arch || resolveRuntimeArch(),
    }
}

const navigatorUa = (): string =>
    typeof navigator !== 'undefined' ? navigator.userAgent : ''

/** Browser fallback when no native platform was baked in: honest, coarse, and never a guess at
 * the CI host. Web builds may honestly report an unknown architecture. */
export const resolveRuntimePlatform = (): string => {
    const ua = navigatorUa()
    if (/android/i.test(ua)) return 'android'
    if (/iphone|ipad|ipod/i.test(ua)) return 'ios'
    if (typeof navigator === 'undefined') return 'web'
    const platform = (
        (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
            ?.platform ?? navigator.platform ?? ''
    ).toLowerCase()
    if (platform.includes('win') || ua.toLowerCase().includes('win')) return 'windows'
    if (platform.includes('mac') || ua.toLowerCase().includes('mac')) return 'macos'
    if (platform.includes('linux') || ua.toLowerCase().includes('linux')) return 'linux'
    return 'web'
}

export const resolveRuntimeArch = (): string => 'unknown'
