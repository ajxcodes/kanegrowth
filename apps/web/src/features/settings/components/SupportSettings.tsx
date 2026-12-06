import React from 'react'
import { FiHeart } from 'react-icons/fi'
import ExternalLink from '@ui/ExternalLink'
import { enabledSupportLinks, SUPPORT_LINKS, type SupportLink } from '@lib/supportLinks'

interface SupportSettingsProps {
    /** Overridable for tests and future surfaces; defaults to the app-wide registry. */
    links?: readonly SupportLink[]
}

/**
 * "Support development" card in Settings. Data-driven from `supportLinks.ts`: it maps over every
 * enabled entry, so adding a provider is a config change, never a component change. Renders
 * nothing when no provider is configured (instead of an empty section).
 */
const SupportSettings: React.FC<SupportSettingsProps> = ({ links = SUPPORT_LINKS }) => {
    const enabled = enabledSupportLinks(links)
    if (enabled.length === 0) return null

    return (
        <section aria-label="Support">
            <p className="section-label mb-3 flex items-center gap-2">
                <FiHeart size={14} aria-hidden="true" />
                Support
            </p>
            <div className="rounded-lg bg-bg-secondary px-3 py-2 text-sm text-text-muted">
                <p className="font-medium text-text-primary">Support development</p>
                <p className="mt-1 text-xs">
                    KaneGrowth is free and open source. If it helps you, you can support its
                    development.
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                    {enabled.map((link) => {
                        const Icon = link.icon
                        return (
                            <ExternalLink
                                key={link.id}
                                href={link.url}
                                data-testid={`support-link-${link.id}`}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-border-subtle px-2.5 py-1.5 text-xs font-medium text-text-muted transition-colors hover:border-accent/40 hover:text-accent"
                            >
                                <Icon size={14} aria-hidden="true" />
                                {link.label}
                            </ExternalLink>
                        )
                    })}
                </div>
            </div>
        </section>
    )
}

export default SupportSettings
