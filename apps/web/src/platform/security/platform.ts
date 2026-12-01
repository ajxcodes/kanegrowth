/**
 * Issue #43: mobile detection used to decide how aggressively to lock when the app is backgrounded.
 * Pure so it is unit-testable with literal user-agent strings.
 */
export const isMobilePlatform = (
  userAgent: string = typeof navigator !== 'undefined' ? navigator.userAgent : ''
): boolean => /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent)
