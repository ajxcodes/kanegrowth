import { describe, expect, it } from 'vitest'
import {
    enabledSupportLinks,
    primarySupportLink,
    SUPPORT_LINKS,
    type SupportLink,
} from '../supportLinks'

const entry = (id: SupportLink['id']): SupportLink => {
    const found = SUPPORT_LINKS.find((link) => link.id === id)
    if (!found) throw new Error(`missing support link: ${id}`)
    return found
}

const withLiberapay = (overrides: Partial<SupportLink>): readonly SupportLink[] =>
    SUPPORT_LINKS.map((link) =>
        link.id === 'liberapay' ? { ...link, ...overrides } : link
    )

describe('supportLinks', () => {
    it('enables Ko-fi with the canonical support URL', () => {
        expect(entry('kofi').enabled).toBe(true)
        expect(entry('kofi').url).toBe('https://ko-fi.com/ajxcodes')
        expect(primarySupportLink()?.id).toBe('kofi')
    })

    it('keeps Liberapay and GitHub Sponsors as disabled placeholders', () => {
        for (const id of ['liberapay', 'github-sponsors'] as const) {
            expect(entry(id).enabled).toBe(false)
            expect(entry(id).url).toBe('')
        }
    })

    it('includes future providers automatically once enabled with a URL', () => {
        const links = withLiberapay({ enabled: true, url: 'https://liberapay.com/ajxcodes' })

        expect(enabledSupportLinks(links).map((link) => link.id)).toEqual(['kofi', 'liberapay'])
    })

    it('never includes an enabled entry without a URL', () => {
        expect(enabledSupportLinks(withLiberapay({ enabled: true, url: '' })).map((link) => link.id))
            .toEqual(['kofi'])
        expect(enabledSupportLinks(withLiberapay({ enabled: true, url: '   ' })).map((link) => link.id))
            .toEqual(['kofi'])
    })

    it('keeps every enabled URL https', () => {
        for (const link of enabledSupportLinks()) {
            expect(link.url.startsWith('https://')).toBe(true)
        }
    })
})
