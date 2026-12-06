import React, { useEffect, useMemo, useState } from 'react'
import { FiRefreshCw } from 'react-icons/fi'

import { getBuildMetadata } from '@lib/buildMetadata'
import { isLocalOnlyMode } from '@lib/appMode'
import {
    describeServerCompatibility,
    NOT_CONNECTED_MESSAGE,
    subscribeCompatibility,
    type CompatibilityState,
} from '@lib/serverCompatibility'
import { fetchServerVersion } from '@platform/server/serverMetadata'

/**
 * Issue #50 (AC6, AC10): the About panel. Diagnostic UI only - it mounts inside the settings
 * modal, so opening it is never a boot-time dependency, and in local-only mode it selects
 * `Server: not connected` on mount with zero fetches. In cloud mode one public `/version`
 * request determines compatible / app-outdated / server-outdated; a transport failure is
 * `not connected`. A `426` published by the transport while the panel is mounted updates the
 * state without ever touching local data.
 */

const shortBuildDate = (buildTime: string): string => {
    if (!buildTime) return 'unknown'
    const date = new Date(buildTime)
    if (Number.isNaN(date.getTime())) return 'unknown'
    const y = date.getUTCFullYear()
    const m = String(date.getUTCMonth() + 1).padStart(2, '0')
    const d = String(date.getUTCDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
}

const AboutSettings: React.FC = () => {
    const metadata = useMemo(() => getBuildMetadata(), [])
    const [serverState, setServerState] = useState<CompatibilityState | null>(null)
    // Issue #77: bumping the token re-runs the /version effect so the compatibility status can be
    // refreshed without closing and reopening Settings.
    const [refreshToken, setRefreshToken] = useState(0)
    const [serverLoading, setServerLoading] = useState(false)

    useEffect(() => {
        if (isLocalOnlyMode()) {
            // Local-only short-circuits before network access: not connected, zero fetches.
            setServerState({ status: 'notConnected', message: NOT_CONNECTED_MESSAGE })
            return undefined
        }
        let cancelled = false
        setServerLoading(true)
        void fetchServerVersion()
            .then((payload) => {
                if (cancelled) return
                setServerState(
                    payload
                        ? describeServerCompatibility({
                              server: payload,
                              clientApiVersion: metadata.apiVersion,
                          })
                        : { status: 'notConnected', message: NOT_CONNECTED_MESSAGE },
                )
            })
            .catch(() => {
                if (cancelled) return
                setServerState({ status: 'notConnected', message: NOT_CONNECTED_MESSAGE })
            })
            .finally(() => {
                if (cancelled) return
                setServerLoading(false)
            })
        return () => {
            cancelled = true
        }
    }, [metadata.apiVersion, refreshToken])

    useEffect(
        () =>
            subscribeCompatibility((state) => {
                setServerState(state)
            }),
        []
    )

    return (
        <div>
            <p className="section-label mb-3">About</p>
            <div className="rounded-lg bg-bg-secondary px-3 py-2 text-sm text-text-muted">
                <dl data-testid="about-client-metadata">
                    <div className="flex justify-between">
                        <dt>Version</dt>
                        <dd data-testid="about-version">{metadata.displayVersion}</dd>
                    </div>
                    <div className="flex justify-between">
                        <dt>Channel</dt>
                        <dd data-testid="about-channel">{metadata.channel}</dd>
                    </div>
                    <div className="flex justify-between">
                        <dt>Commit</dt>
                        <dd data-testid="about-commit">{metadata.commit || 'unknown'}</dd>
                    </div>
                    <div className="flex justify-between">
                        <dt>Build date</dt>
                        <dd data-testid="about-build-date">{shortBuildDate(metadata.buildTime)}</dd>
                    </div>
                    <div className="flex justify-between">
                        <dt>Platform</dt>
                        <dd data-testid="about-platform">{metadata.platform || 'unknown'}</dd>
                    </div>
                    <div className="flex justify-between">
                        <dt>Architecture</dt>
                        <dd data-testid="about-arch">{metadata.arch || 'unknown'}</dd>
                    </div>
                </dl>
            </div>

            <div className="mt-3 rounded-lg bg-bg-secondary px-3 py-2 text-sm text-text-muted">
                <div className="flex items-center justify-between gap-2">
                    <p data-testid="about-server-status">
                        {serverState?.message ?? 'Checking server…'}
                    </p>
                    {!isLocalOnlyMode() && (
                        <button
                            type="button"
                            onClick={() => setRefreshToken((token) => token + 1)}
                            aria-label="Refresh server version"
                            title="Refresh server version"
                            data-testid="about-server-refresh"
                            disabled={serverLoading}
                            className="shrink-0 rounded-lg p-1 text-text-muted hover:text-accent hover:bg-accent-subtle transition-colors disabled:opacity-50"
                        >
                            <FiRefreshCw
                                size={14}
                                className={serverLoading ? 'animate-spin' : ''}
                            />
                        </button>
                    )}
                </div>
                {serverState?.server && (
                    <dl data-testid="about-server-metadata" className="mt-2">
                        <div className="flex justify-between">
                            <dt>Server version</dt>
                            <dd data-testid="about-server-version">{serverState.server.version}</dd>
                        </div>
                        <div className="flex justify-between">
                            <dt>Server commit</dt>
                            <dd data-testid="about-server-commit">{serverState.server.commit}</dd>
                        </div>
                        <div className="flex justify-between">
                            <dt>Server build time</dt>
                            <dd data-testid="about-server-build-time">{serverState.server.buildTime}</dd>
                        </div>
                    </dl>
                )}
            </div>
        </div>
    )
}

export default AboutSettings
