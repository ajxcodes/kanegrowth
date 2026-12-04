import React from 'react'
import { FiRefreshCw } from 'react-icons/fi'
import { useFxRates } from '@/app/providers/useFxRates'
import { formatDisplayDateTime } from '@lib/format'
import type { FxRateSource } from '@domain/fxRates'
import { OPEN_ER_API_ATTRIBUTION } from '@adapters/fx/openErApiProvider'
import ExternalLink from '@ui/ExternalLink'

const SOURCE_LABELS: Record<FxRateSource, string> = {
    frankfurter: 'Frankfurter',
    'open-er-api': 'ExchangeRate-API',
    fawazahmed0: 'currency-api (fawazahmed0)',
}

/**
 * All-modes automatic-rates panel (issue #60): toggle, source/date/staleness,
 * "Refresh now", privacy note and the indicative-rates disclaimer. Manual pair
 * editing stays in the cloud-only `ManualRatesSettings`.
 */
const AutomaticRatesSettings: React.FC = () => {
    const { autoEnabled, setAutoEnabled, status, cache, refresh } = useFxRates()

    const sourceLabel = status.source ? SOURCE_LABELS[status.source] : null
    const noCacheOffline = !cache && !status.online
    const showAttribution = status.usedSources.includes('open-er-api')

    return (
        <div className="space-y-3" data-testid="fx-automatic-settings">
            <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-medium text-text-primary">Automatic exchange rates</p>
                <button
                    type="button"
                    data-testid="fx-refresh-now"
                    onClick={() => void refresh(true)}
                    disabled={status.loading || !status.online || !autoEnabled}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-accent hover:text-accent/80 transition-colors disabled:opacity-50"
                >
                    <FiRefreshCw size={14} className={status.loading ? 'animate-spin' : undefined} />
                    {status.loading ? 'Refreshing...' : 'Refresh now'}
                </button>
            </div>

            <label className="flex items-start justify-between gap-3 text-sm text-text-secondary">
                <span>
                    Update rates automatically
                    <span className="mt-0.5 block text-[11px] text-text-muted">
                        Only currency codes and the USD base leave this device — never amounts,
                        account names or personal data.
                    </span>
                </span>
                <input
                    type="checkbox"
                    data-testid="fx-auto-toggle"
                    checked={autoEnabled}
                    onChange={(event) => setAutoEnabled(event.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-border bg-elevated text-accent focus:ring-accent/40"
                    aria-label="Update rates automatically"
                />
            </label>

            {/* Reserve the status height so the controls above never shift when rates load. */}
            <div className="min-h-[72px] rounded-lg border border-border-subtle bg-bg-secondary px-3 py-2 text-xs text-text-muted">
                {autoEnabled ? (
                    <div className="space-y-1" data-testid="fx-status">
                        <div className="flex flex-wrap items-center gap-2">
                            {sourceLabel ? (
                                <span className="font-medium text-text-primary" data-testid="fx-source">
                                    {sourceLabel}
                                </span>
                            ) : (
                                <span data-testid="fx-source">No automatic rates cached</span>
                            )}
                            {status.providerDate && (
                                <span data-testid="fx-provider-date">Provider date {status.providerDate}</span>
                            )}
                            {!status.online && (
                                <span
                                    className="rounded-full border border-warning/40 px-2 py-0.5 text-warning"
                                    data-testid="fx-offline-badge"
                                >
                                    Offline
                                </span>
                            )}
                            {status.stale && (
                                <span
                                    className="rounded-full border border-warning/40 px-2 py-0.5 text-warning"
                                    data-testid="fx-stale-badge"
                                >
                                    Stale — older than 7 days
                                </span>
                            )}
                        </div>
                        {status.fetchedAt && (
                            <p>Last updated {formatDisplayDateTime(status.fetchedAt)}</p>
                        )}
                        {status.nextRefreshAt && (
                            <p>Next refresh {formatDisplayDateTime(status.nextRefreshAt)}</p>
                        )}
                        {status.error && <p className="text-warning">{status.error}</p>}
                        {noCacheOffline && (
                            <p className="text-warning" data-testid="fx-no-cache-warning">
                                No cached rates are available offline. Manual rates, or a 1:1
                                fallback, will be used until the next connection.
                            </p>
                        )}
                    </div>
                ) : (
                    <p data-testid="fx-status">
                        Automatic updates are off. Manual rates and the 1:1 fallback are used for
                        converted totals.
                    </p>
                )}
            </div>

            {showAttribution && (
                <p className="text-xs text-text-muted" data-testid="fx-attribution">
                    <ExternalLink href={OPEN_ER_API_ATTRIBUTION.url} className="underline hover:text-accent">
                        {OPEN_ER_API_ATTRIBUTION.label}
                    </ExternalLink>
                </p>
            )}

            <p className="text-[11px] text-text-muted">
                Indicative rates — not for tax or accounting. Cached on this device only; never
                synced or included in backups.
            </p>
        </div>
    )
}

export default AutomaticRatesSettings
