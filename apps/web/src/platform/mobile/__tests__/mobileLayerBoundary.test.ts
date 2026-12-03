import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * TR-13 / AC4: mobile is adapters and UX only. No production file under `src/platform/mobile` may
 * reach into `features/`/`app/`, or fork the shared repository/domain implementations.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const mobileRoot = resolve(testDir, '..')

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : walk(path)
    }
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : []
  })

describe('mobile layer boundary', () => {
  it('mobile adapters do not fork domain or repository logic', () => {
    const files = walk(mobileRoot)
    expect(files.length).toBeGreaterThan(0)

    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8')
      const name = relative(mobileRoot, file)
      expect(source, `${name} must not import @features`).not.toMatch(
        /from\s+['"]@features\//
      )
      expect(source, `${name} must not import @app`).not.toMatch(/from\s+['"]@app\//)
      expect(source, `${name} must not fork the repository implementation`).not.toMatch(
        /\bclass\s+Repository\b/
      )
      expect(source, `${name} must not fork LocalDb`).not.toMatch(
        /\bclass\s+(LocalDb|LocalTransaction)\b/
      )
    }
  })
})
