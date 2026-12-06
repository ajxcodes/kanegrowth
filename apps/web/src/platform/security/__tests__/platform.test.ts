import { describe, expect, it } from 'vitest'
import { isAndroidPlatform, isMobilePlatform } from '../platform'

describe('isMobilePlatform', () => {
  it('recognises Android and iOS user agents', () => {
    expect(
      isMobilePlatform(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36'
      )
    ).toBe(true)
    expect(
      isMobilePlatform(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
      )
    ).toBe(true)
    expect(isMobilePlatform('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) Mobile/15E148')).toBe(true)
  })

  it('treats desktop browsers as non-mobile', () => {
    expect(
      isMobilePlatform(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36'
      )
    ).toBe(false)
    expect(
      isMobilePlatform(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36'
      )
    ).toBe(false)
  })

  it('treats ipados desktop user agents as mobile', () => {
    const ipadDesktopUa =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
    expect(isMobilePlatform(ipadDesktopUa, 2)).toBe(true)
    expect(isMobilePlatform(ipadDesktopUa, 0)).toBe(false)

    expect(
      isAndroidPlatform(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36'
      )
    ).toBe(true)
    expect(
      isAndroidPlatform(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'
      )
    ).toBe(false)
  })
})
