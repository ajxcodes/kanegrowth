import type { IconType } from 'react-icons'
import { SiGithubsponsors, SiKofi, SiLiberapay } from 'react-icons/si'

/**
 * Single source of truth for the "Support development" links. Surfaces (Settings today, any
 * future About/landing row) render from this list instead of hardcoding a provider URL, so
 * enabling Liberapay or GitHub Sponsors later is a one-line config change with no UI edits.
 *
 * An entry renders only when it is `enabled` AND has a non-empty URL: a half-configured
 * provider (enabled but no URL yet) is silently skipped rather than rendered as a dead link.
 */
export type SupportLinkId = 'kofi' | 'liberapay' | 'github-sponsors'

export interface SupportLink {
    id: SupportLinkId
    label: string
    url: string
    icon: IconType
    enabled: boolean
}

export const SUPPORT_LINKS: readonly SupportLink[] = [
    { id: 'kofi', label: 'Ko-fi', url: 'https://ko-fi.com/ajxcodes', icon: SiKofi, enabled: true },
    { id: 'liberapay', label: 'Liberapay', url: '', icon: SiLiberapay, enabled: false },
    {
        id: 'github-sponsors',
        label: 'GitHub Sponsors',
        url: '',
        icon: SiGithubsponsors,
        enabled: false,
    },
]

export const isSupportLinkEnabled = (link: SupportLink): boolean =>
    link.enabled && link.url.trim().length > 0

export const enabledSupportLinks = (
    links: readonly SupportLink[] = SUPPORT_LINKS
): SupportLink[] => links.filter(isSupportLinkEnabled)

export const primarySupportLink = (
    links: readonly SupportLink[] = SUPPORT_LINKS
): SupportLink | null => enabledSupportLinks(links)[0] ?? null
