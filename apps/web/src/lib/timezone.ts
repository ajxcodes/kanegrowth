import { isValidTimezone } from '@shared/timezone'

/**
 * Issue #41: `lib/` is a leaf layer, so the timezone helper lives here and `platform/timezoneSync`
 * re-exports it. Keeps one implementation shared by session sync and the local household profile.
 */
export const detectTimezone = (): string | null => {
    try {
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
        return zone && isValidTimezone(zone) ? zone : null
    } catch {
        return null
    }
}
