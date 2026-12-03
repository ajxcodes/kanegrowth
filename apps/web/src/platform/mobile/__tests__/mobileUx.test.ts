import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * TR-10 / issue #42: the entry and lock screens own the safe-area seam on their root wrapper. The
 * classes must appear literally; `index.css` documents that a competing Tailwind padding utility on
 * the same side wins, so each screen moves `px-*`/`py-*` onto a child (checked by review, not this
 * source-contract test).
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')

const read = (relativePath: string): string =>
  fs.readFileSync(resolve(frontendRoot, relativePath), 'utf8')

describe('mobile first-run and lock UX', () => {
  it('welcome auth and lock screens apply the safe area padding', () => {
    for (const file of [
      'src/features/app-mode/DesktopWelcomePage.tsx',
      'src/ui/layouts/AuthLayout.tsx',
      'src/platform/security/LockScreen.tsx',
      'src/platform/security/LockSetupScreen.tsx',
    ]) {
      const source = read(file)
      expect(source, `${file} must pad the horizontal safe area`).toContain('kg-safe-pad-x')
      expect(source, `${file} must pad the vertical safe area`).toContain('kg-safe-pad-y')
    }
  })
})
