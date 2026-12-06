import { describe, expect, it, vi } from 'vitest'

import {
    classifyRelease,
    compareVersions,
    fetchLatestClientRelease,
    GITHUB_RELEASES_API_URL,
    parseClientVersionTag,
    selectLatestClientRelease,
} from '../githubRelease'

/**
 * Issue #77: the GitHub Releases client behind the Android Settings > Updates check. The payload
 * is untrusted release JSON, so every test here pins a defensive behaviour: only `client-v*`
 * tags, numeric version ordering, a universal APK preference, and `null` instead of a throw.
 */

const releaseEntry = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    tag_name: 'client-v0.1.0',
    draft: false,
    prerelease: false,
    html_url: 'https://github.com/ajxcodes/kanegrowth/releases/tag/client-v0.1.0',
    assets: [],
    ...overrides,
})

describe('githubRelease', () => {
    it('parses only client release tags into versions (TR-1)', () => {
        expect(parseClientVersionTag('client-v0.2.0')).toBe('0.2.0')
        expect(parseClientVersionTag('server-v0.2.0')).toBeNull()
        expect(parseClientVersionTag('client-v0.2')).toBeNull()
        expect(parseClientVersionTag(undefined)).toBeNull()
    })

    it('compares semantic versions numerically (TR-2)', () => {
        expect(compareVersions('0.10.0', '0.9.0')).toBeGreaterThan(0)
        expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
        expect(compareVersions('0.9.0', '0.10.0')).toBeLessThan(0)
    })

    it('classifies a release against the installed version (TR-3)', () => {
        expect(classifyRelease('0.2.0', '0.1.0')).toBe('available')
        expect(classifyRelease('0.1.0', '0.1.0')).toBe('current')
        expect(classifyRelease('0.1.0', '0.2.0')).toBe('ahead')
        expect(classifyRelease('0.1.0', 'unknown')).toBe('available')
    })

    it('selects the newest client release and its universal APK (TR-4)', () => {
        const payload = [
            releaseEntry({ tag_name: 'client-v0.1.0' }),
            releaseEntry({
                tag_name: 'client-v0.2.0',
                assets: [
                    {
                        name: 'KaneGrowth_0.2.0_x86_64.apk',
                        browser_download_url:
                            'https://github.com/ajxcodes/kanegrowth/releases/download/client-v0.2.0/KaneGrowth_0.2.0_x86_64.apk',
                    },
                    {
                        name: 'KaneGrowth_0.2.0_universal.apk',
                        browser_download_url:
                            'https://github.com/ajxcodes/kanegrowth/releases/download/client-v0.2.0/KaneGrowth_0.2.0_universal.apk',
                    },
                ],
            }),
        ]

        const latest = selectLatestClientRelease(payload)

        expect(latest?.version).toBe('0.2.0')
        expect(latest?.apk?.name).toBe('KaneGrowth_0.2.0_universal.apk')
    })

    it('ignores drafts, prereleases and non-client releases (TR-5)', () => {
        const payload = [
            releaseEntry({ tag_name: 'client-v0.9.0', draft: true }),
            releaseEntry({ tag_name: 'client-v0.8.0', prerelease: true }),
            releaseEntry({ tag_name: 'server-v0.7.0' }),
        ]

        expect(selectLatestClientRelease(payload)).toBeNull()
    })

    it('returns null for a malformed payload (TR-6)', () => {
        expect(selectLatestClientRelease({ not: 'an array' })).toBeNull()

        const release = selectLatestClientRelease([
            releaseEntry({ tag_name: 'client-v0.2.0', assets: 'not-an-array' }),
        ])
        expect(release?.version).toBe('0.2.0')
        expect(release?.apk).toBeNull()

        const unsafe = selectLatestClientRelease([
            releaseEntry({
                tag_name: 'client-v0.2.0',
                assets: [
                    {
                        name: 'KaneGrowth_0.2.0_universal.apk',
                        browser_download_url: 'javascript:alert(1)',
                    },
                ],
            }),
        ])
        expect(unsafe?.apk).toBeNull()
    })

    it('returns null when the GitHub request fails (TR-7)', async () => {
        const rejectingFetch = vi.fn().mockRejectedValue(new Error('network down'))
        await expect(fetchLatestClientRelease(rejectingFetch)).resolves.toBeNull()

        const forbiddenFetch = vi.fn().mockResolvedValue({ ok: false, status: 403 })
        await expect(fetchLatestClientRelease(forbiddenFetch)).resolves.toBeNull()
    })

    it('requests the releases endpoint with a JSON accept header (TR-8)', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => [],
        })

        await fetchLatestClientRelease(fetchMock)

        expect(fetchMock).toHaveBeenCalledWith(
            GITHUB_RELEASES_API_URL,
            expect.objectContaining({
                headers: { Accept: 'application/vnd.github+json' },
            }),
        )
    })
})
