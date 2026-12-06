import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * TR-11 / TR-12 / issue #42: the mobile bundle and native manifests carry no private signing
 * material, the SQLCipher-key envelope is never backed up off-device, and iOS declares the Face ID
 * usage string the biometry plugin requires.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const frontendRoot = resolve(testDir, '../../../..')

const read = (relativePath: string): string =>
  fs.readFileSync(resolve(frontendRoot, relativePath), 'utf8')

const parseEnv = (relativePath: string): Record<string, string> => {
  const entries = read(relativePath)
    .split('\n')
    .filter((line) => /^[A-Z0-9_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
  return Object.fromEntries(entries)
}

describe('mobile build secrecy and native security', () => {
  it('mobile build inputs contain no private signing material', () => {
    for (const file of [
      '.env.mobile',
      '.env.mobile-demo',
      'src-tauri/tauri.conf.json',
      'src-tauri/tauri.android.conf.json',
      'src-tauri/tauri.ios.conf.json',
    ]) {
      const source = read(file)
      for (const secret of [
        'PRIVATE KEY',
        'ANDROID_KEYSTORE_PASSWORD',
        'APPLE_API_PRIVATE_KEY',
      ]) {
        expect(source, `${file} must not contain ${secret}`).not.toContain(secret)
      }
    }

    const mobile = parseEnv('.env.mobile')
    expect(mobile.VITE_APP_LOCK).toBe('true')
    expect(mobile.VITE_STANDALONE_LOCAL).toBeUndefined()
  })

  it('android manifest disables backups and ios plist declares face id', () => {
    const manifest = read('src-tauri/gen/android/app/src/main/AndroidManifest.xml')
    expect(manifest).toContain('android:allowBackup="false"')

    const plist = read('src-tauri/Info.ios.plist')
    const match = /<key>NSFaceIDUsageDescription<\/key>\s*<string>([^<]*)<\/string>/.exec(plist)
    expect(match, 'NSFaceIDUsageDescription must be declared').not.toBeNull()
    expect(match?.[1]?.trim().length ?? 0).toBeGreaterThan(0)

    const capabilities = JSON.parse(read('src-tauri/capabilities/default.json')) as {
      permissions: string[]
    }
    expect(capabilities.permissions.filter((permission) => permission.startsWith('biometry:'))).toEqual([
      'biometry:allow-status',
      'biometry:allow-authenticate',
    ])
  })
})
