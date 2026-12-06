import { describe, expect, it } from 'vitest'

import { resolvedVersions } from './pnpmLockfile'

/**
 * TR-1 - the pnpm reader must survive the two shapes a real lockfile has: a boot document
 * before the project document, and peer-suffixed snapshot keys repeating a version. It must
 * also match names exactly, so `vite-node` or `@vitejs/plugin-react` never counts as `vite`.
 */
const LOCK = `---
lockfileVersion: '9.0'
packageManagerDependencies:
  pnpm:
    specifier: 9.9.9
    version: 9.9.9
packages:
  '@pnpm/exe.linux-x64@9.9.9':
    resolution: {integrity: sha512-boot}
---
lockfileVersion: '9.0'
importers:
  apps/web:
    dependencies:
      '@tauri-apps/api':
        specifier: ~2.12.5
        version: 2.12.5
      vite:
        specifier: ^6.3.1
        version: 6.4.6(@types/node@22.19.0)(terser@5.52.0)
packages:
  '@tauri-apps/api@2.12.5':
    resolution: {integrity: sha512-tauri}
  '@vitejs/plugin-react@4.3.4':
    resolution: {integrity: sha512-vitejs}
  vite-node@3.0.0:
    resolution: {integrity: sha512-vite-node}
  vite@6.4.6:
    resolution: {integrity: sha512-vite}
snapshots:
  '@tauri-apps/api@2.12.5': {}
  '@vitejs/plugin-react@4.3.4(vite@6.4.6(@types/node@22.19.0))': {}
  vite-node@3.0.0: {}
  vite@6.4.6:
    dependencies:
      esbuild: 0.25.12
  vite@6.4.6(@types/node@22.19.0)(terser@5.52.0):
    dependencies:
      esbuild: 0.25.12
`

describe('pnpm lockfile reader', () => {
    it('reads every resolved version of a package from a pnpm lockfile', () => {
        expect(resolvedVersions(LOCK, 'vite')).toEqual(['6.4.6'])
        expect(resolvedVersions(LOCK, '@tauri-apps/api')).toEqual(['2.12.5'])
        // Prefix-similar names are different packages, never matches for `vite`.
        expect(resolvedVersions(LOCK, 'vite')).not.toContain('3.0.0')
        expect(resolvedVersions(LOCK, 'vite')).not.toContain('4.3.4')
    })
})
