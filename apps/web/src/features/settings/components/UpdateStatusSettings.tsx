import React, { useState } from 'react'
import { FiRefreshCw } from 'react-icons/fi'

import { BRAND } from '@lib/brand'
import { getBuildMetadata } from '@lib/buildMetadata'
import {
    classifyRelease,
    fetchLatestClientRelease,
    GITHUB_RELEASES_PAGE_URL,
    type GithubClientRelease,
    type ReleaseComparison,
} from '@lib/githubRelease'
import { usePwaUpdate } from '@lib/pwaUpdateState'
import { resolveRuntimeShell } from '@lib/runtimeShell'
import ExternalLink from '@ui/ExternalLink'

type GithubCheckState =
    | { status: 'idle' }
    | { status: 'checking' }
    | { status: 'done'; release: GithubClientRelease; comparison: ReleaseComparison }
    | { status: 'error' }

/**
 * Issue #77: the shell-aware Updates card in Settings.
 *
 * - web/PWA: the waiting service-worker state shared from `UpdatePrompt` through
 *   `@lib/pwaUpdateState`, with an "Update now" action that reloads through the same
 *   `updateServiceWorker(true)` path.
 * - Android: the Play Store note plus a click-only GitHub Releases check for sideloaded APKs
 *   (no fetch on mount - the unauthenticated API is rate-limited and this must work offline).
 * - iOS: the App Store/TestFlight note (no GitHub check - iOS has no APK).
 * - desktop: nothing; `DesktopUpdateSettings` stays the single desktop updater home so there is
 *   exactly one "Check for updates" button.
 */
const UpdateStatusSettings: React.FC = () => {
    const shell = resolveRuntimeShell()
    const pwa = usePwaUpdate()
    const [check, setCheck] = useState<GithubCheckState>({ status: 'idle' })
    const installedVersion = getBuildMetadata().version

    if (shell === 'desktop') return null

    const handleGithubCheck = async () => {
        setCheck({ status: 'checking' })
        try {
            const release = await fetchLatestClientRelease()
            if (!release) {
                setCheck({ status: 'error' })
                return
            }
            setCheck({
                status: 'done',
                release,
                comparison: classifyRelease(release.version, installedVersion),
            })
        } catch {
            setCheck({ status: 'error' })
        }
    }

    const pwaStatus = pwa.needRefresh
        ? `A new version of ${BRAND.name} is available.`
        : pwa.offlineReady
          ? `${BRAND.name} is installed and will open without a connection.`
          : 'No update waiting.'

    return (
        <div>
            <p className="section-label mb-3">Updates</p>

            {shell === 'web' && (
                <div className="rounded-lg bg-bg-secondary px-3 py-2 text-sm text-text-muted">
                    <p data-testid="update-pwa-status">{pwaStatus}</p>
                    {pwa.needRefresh && pwa.applyUpdate && (
                        <button
                            type="button"
                            data-testid="update-pwa-apply"
                            onClick={() => void pwa.applyUpdate?.()}
                            className="mt-2 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-on-accent hover:bg-accent-hover transition-colors"
                        >
                            Update now
                        </button>
                    )}
                </div>
            )}

            {shell === 'android' && (
                <div className="rounded-lg bg-bg-secondary px-3 py-2 text-sm text-text-muted">
                    <p data-testid="update-mobile-note">
                        Android updates arrive through the Play Store. If you installed this APK
                        from GitHub releases (sideload), check for a newer release below.
                    </p>
                    <button
                        type="button"
                        data-testid="update-github-check"
                        onClick={() => void handleGithubCheck()}
                        disabled={check.status === 'checking'}
                        className="mt-2 flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold text-text-muted hover:text-accent hover:bg-accent-subtle transition-colors disabled:opacity-50"
                    >
                        <FiRefreshCw
                            size={14}
                            className={check.status === 'checking' ? 'animate-spin' : ''}
                        />
                        {check.status === 'checking' ? 'Checking…' : 'Check GitHub releases'}
                    </button>

                    {check.status === 'done' && check.comparison === 'available' && (
                        <div
                            data-testid="update-github-available"
                            className="mt-2 rounded-lg bg-accent-subtle px-3 py-2 text-text-primary"
                        >
                            <p className="font-medium">
                                {BRAND.name} {check.release.version} is available on GitHub.
                            </p>
                            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs font-semibold">
                                {check.release.apk && (
                                    <ExternalLink
                                        data-testid="update-github-download"
                                        href={check.release.apk.url}
                                        className="text-accent hover:underline"
                                    >
                                        Download APK
                                    </ExternalLink>
                                )}
                                <ExternalLink
                                    data-testid="update-github-notes"
                                    href={check.release.notesUrl}
                                    className="text-accent hover:underline"
                                >
                                    Release notes
                                </ExternalLink>
                            </div>
                        </div>
                    )}

                    {check.status === 'done' && check.comparison === 'current' && (
                        <p data-testid="update-github-current" className="mt-2 px-1">
                            You&apos;re on the latest GitHub release ({check.release.version}).
                        </p>
                    )}

                    {check.status === 'done' && check.comparison === 'ahead' && (
                        <p data-testid="update-github-ahead" className="mt-2 px-1">
                            Your build is newer than the latest GitHub release (
                            {check.release.version}).
                        </p>
                    )}

                    {check.status === 'error' && (
                        <p data-testid="update-github-error" className="mt-2 px-1 text-destructive">
                            Couldn&apos;t check GitHub releases.{' '}
                            <ExternalLink
                                href={GITHUB_RELEASES_PAGE_URL}
                                className="underline hover:text-accent"
                            >
                                Open GitHub releases
                            </ExternalLink>
                        </p>
                    )}
                </div>
            )}

            {shell === 'ios' && (
                <div className="rounded-lg bg-bg-secondary px-3 py-2 text-sm text-text-muted">
                    <p data-testid="update-mobile-note">
                        iOS updates arrive through the App Store (TestFlight during beta).
                    </p>
                </div>
            )}
        </div>
    )
}

export default UpdateStatusSettings
