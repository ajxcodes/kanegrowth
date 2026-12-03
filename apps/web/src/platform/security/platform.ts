/**
 * Issue #43: mobile detection used to decide how aggressively to lock when the app is backgrounded.
 * Pure so it is unit-testable with literal user-agent strings.
 *
 * Issue #42 adds the iPadOS desktop-class user agent: an iPad running Safari (and the Tauri WKWebView
 * on iPadOS) reports `Macintosh; Intel Mac OS X`, so the plain Android/iPhone/iPad test misses it
 * and the desktop 30-second grace period would apply. A real Mac reports `maxTouchPoints` 0, so the
 * touch-point signal separates the two.
 */

const defaultUserAgent = (): string =>
  typeof navigator !== 'undefined' ? navigator.userAgent : ''

const defaultMaxTouchPoints = (): number =>
  typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0

export const isMobilePlatform = (
  userAgent: string = defaultUserAgent(),
  maxTouchPoints: number = defaultMaxTouchPoints()
): boolean => {
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(userAgent)) return true
  return /Macintosh/i.test(userAgent) && maxTouchPoints > 1
}

/** Android-only runtime signal for the hardware back-button listener (`onBackButtonPress`). */
export const isAndroidPlatform = (userAgent: string = defaultUserAgent()): boolean =>
  /Android/i.test(userAgent)
