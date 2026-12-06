import { AUTHOR } from './brand'

/**
 * Issue #77: read-only GitHub Releases client for the Settings > Updates card. Sideloaded APKs
 * bypass the Play Store, so Android offers a manual check against the latest `client-v*` release
 * (the release workflow publishes the universal APK there). There is no Tauri dependency here, so
 * the module is testable in happy-dom and usable from any shell. The payload is untrusted: every
 * asset URL must be https, and a malformed payload degrades to `null` rather than throwing.
 */

export const GITHUB_RELEASES_API_URL =
    'https://api.github.com/repos/ajxcodes/kanegrowth/releases?per_page=30'
export const GITHUB_RELEASES_PAGE_URL = `${AUTHOR.github}/releases`

export interface GithubReleaseAsset {
    name: string
    url: string
}

export interface GithubClientRelease {
    tag: string
    version: string
    notesUrl: string
    apk: GithubReleaseAsset | null
}

export type ReleaseComparison = 'available' | 'current' | 'ahead'

const CLIENT_TAG_PATTERN = /^client-v(\d+\.\d+\.\d+)$/
const NUMERIC_VERSION_PATTERN = /^\d+(\.\d+)*$/
const CLEAN_SEMVER_PATTERN = /^\d+\.\d+\.\d+$/

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)

/** `client-v0.2.0` -> `0.2.0`; every other tag (`server-v*`, unrelated names) -> `null`. */
export const parseClientVersionTag = (tag: unknown): string | null => {
    if (typeof tag !== 'string') return null
    const match = CLIENT_TAG_PATTERN.exec(tag.trim())
    return match ? match[1] : null
}

const versionSegments = (version: string): number[] | null => {
    if (typeof version !== 'string') return null
    const trimmed = version.trim()
    if (!NUMERIC_VERSION_PATTERN.test(trimmed)) return null
    return trimmed.split('.').map((segment) => Number.parseInt(segment, 10))
}

/** Numeric per-segment comparison - `0.10.0` is newer than `0.9.0`, never the reverse. */
export const compareVersions = (a: string, b: string): number => {
    const left = versionSegments(a) ?? []
    const right = versionSegments(b) ?? []
    const length = Math.max(left.length, right.length)
    for (let index = 0; index < length; index += 1) {
        const l = left[index] ?? 0
        const r = right[index] ?? 0
        if (l !== r) return l > r ? 1 : -1
    }
    return 0
}

/**
 * `available` when the installed build is not clean semver (a dev/unknown build can always offer
 * the download), `current` when equal and `ahead` when the installed build is newer than GitHub.
 */
export const classifyRelease = (
    releaseVersion: string,
    installedVersion: string,
): ReleaseComparison => {
    if (!CLEAN_SEMVER_PATTERN.test(installedVersion.trim())) {
        return 'available'
    }
    const comparison = compareVersions(releaseVersion, installedVersion)
    if (comparison > 0) return 'available'
    if (comparison < 0) return 'ahead'
    return 'current'
}

const selectApkAsset = (assets: unknown): GithubReleaseAsset | null => {
    if (!Array.isArray(assets)) return null
    const candidates: GithubReleaseAsset[] = []
    for (const asset of assets) {
        if (!isRecord(asset)) continue
        const name = asset.name
        const url = asset.browser_download_url
        if (typeof name !== 'string' || !/\.apk$/i.test(name)) continue
        if (typeof url !== 'string' || !url.startsWith('https://')) continue
        candidates.push({ name, url })
    }
    if (candidates.length === 0) return null
    // The release workflow publishes `KaneGrowth_<version>_universal.apk`; prefer it over a
    // per-arch APK when a release carries both.
    return candidates.find((candidate) => /universal/i.test(candidate.name)) ?? candidates[0]
}

/**
 * Picks the newest published `client-v*` release. Drafts, prereleases and `server-v*` tags are
 * ignored; a non-array payload is `null`.
 */
export const selectLatestClientRelease = (payload: unknown): GithubClientRelease | null => {
    if (!Array.isArray(payload)) return null
    let latest: GithubClientRelease | null = null
    for (const entry of payload) {
        if (!isRecord(entry)) continue
        if (entry.draft === true || entry.prerelease === true) continue
        const version = parseClientVersionTag(entry.tag_name)
        if (!version) continue
        const htmlUrl = entry.html_url
        const release: GithubClientRelease = {
            tag: (entry.tag_name as string).trim(),
            version,
            notesUrl:
                typeof htmlUrl === 'string' && htmlUrl.startsWith('https://')
                    ? htmlUrl
                    : GITHUB_RELEASES_PAGE_URL,
            apk: selectApkAsset(entry.assets),
        }
        if (!latest || compareVersions(release.version, latest.version) > 0) {
            latest = release
        }
    }
    return latest
}

export type ReleaseFetch = (url: string, init?: RequestInit) => Promise<Response>

/**
 * One public, unauthenticated request per explicit user action (never on mount). Transport
 * failure, a non-2xx response, malformed JSON or a non-array payload all resolve to `null`.
 */
export const fetchLatestClientRelease = async (
    fetchImpl: ReleaseFetch = fetch,
    timeoutMs = 8000,
): Promise<GithubClientRelease | null> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
        const response = await fetchImpl(GITHUB_RELEASES_API_URL, {
            method: 'GET',
            headers: { Accept: 'application/vnd.github+json' },
            signal: controller.signal,
        })
        if (!response.ok) return null
        const payload: unknown = await response.json()
        return selectLatestClientRelease(payload)
    } catch {
        return null
    } finally {
        clearTimeout(timer)
    }
}
