import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

type Layer =
  | 'domain'
  | 'ports'
  | 'adapters'
  | 'platform'
  | 'features'
  | 'app'
  | 'ui'
  | 'lib'
  | 'shared'
  | 'external'
  | 'unknown'

interface AllowlistEntry {
  path: string
  import: string
  reason: string
  owner: string
  expires: string
}

interface Violation {
  source: string
  specifier: string
  targetLayer: Layer
  message: string
}

const testDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(testDir, '../../../..')
const webSrc = path.resolve(repoRoot, 'apps/web/src')
const sharedSrc = path.resolve(repoRoot, 'shared/src')
const allowlistPath = path.resolve(repoRoot, 'docs/architecture/boundary-allowlist.json')

const SOURCE_ROOTS = [
  path.join(webSrc, 'domain'),
  path.join(webSrc, 'ports'),
  path.join(webSrc, 'adapters'),
  path.join(webSrc, 'platform'),
  path.join(webSrc, 'features'),
  path.join(webSrc, 'app'),
  path.join(webSrc, 'ui'),
  path.join(webSrc, 'lib'),
  sharedSrc,
]

const LAYER_RULES: Record<Layer, { allowed: Layer[]; forbidden: Layer[] }> = {
  domain: { allowed: ['domain', 'shared', 'external'], forbidden: ['platform', 'ports', 'adapters', 'features', 'app', 'ui', 'lib'] },
  ports: { allowed: ['domain', 'external'], forbidden: ['lib', 'adapters', 'platform', 'features', 'app', 'ui', 'ports', 'shared'] },
  adapters: { allowed: ['domain', 'ports', 'lib', 'shared', 'adapters', 'external'], forbidden: ['features', 'app', 'ui', 'platform'] },
  platform: { allowed: ['domain', 'ports', 'adapters', 'lib', 'shared', 'platform', 'external'], forbidden: ['features', 'app'] },
  features: { allowed: ['domain', 'ports', 'app', 'lib', 'ui', 'shared', 'features', 'external'], forbidden: ['adapters', 'platform'] },
  app: { allowed: ['domain', 'ports', 'adapters', 'platform', 'features', 'app', 'ui', 'lib', 'shared', 'external'], forbidden: [] },
  ui: { allowed: ['lib', 'ui', 'external'], forbidden: ['features', 'app', 'platform', 'domain', 'adapters', 'ports', 'shared'] },
  lib: { allowed: ['lib', 'shared', 'external'], forbidden: ['features', 'app', 'ui', 'platform', 'domain', 'adapters', 'ports'] },
  shared: { allowed: ['shared', 'external'], forbidden: ['domain', 'ports', 'adapters', 'platform', 'features', 'app', 'ui', 'lib'] },
  external: { allowed: ['external'], forbidden: [] },
  unknown: { allowed: ['domain', 'ports', 'adapters', 'platform', 'features', 'app', 'ui', 'lib', 'shared', 'external', 'unknown'], forbidden: [] },
}

const isProductionSource = (filePath: string): boolean => {
  if (!/\.(ts|tsx)$/.test(filePath)) return false
  const normalized = filePath.replace(/\\/g, '/')
  if (normalized.includes('/__tests__/')) return false
  if (/\.test\.[tj]sx?$/.test(normalized)) return false
  if (/\.spec\.[tj]sx?$/.test(normalized)) return false
  return true
}

const walk = (dir: string): string[] => {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

const layerForSource = (filePath: string): Layer => {
  const rel = path.relative(repoRoot, filePath).replace(/\\/g, '/')
  if (rel.startsWith('apps/web/src/domain/')) return 'domain'
  if (rel.startsWith('apps/web/src/ports/')) return 'ports'
  if (rel.startsWith('apps/web/src/adapters/')) return 'adapters'
  if (rel.startsWith('apps/web/src/platform/')) return 'platform'
  if (rel.startsWith('apps/web/src/features/')) return 'features'
  if (rel.startsWith('apps/web/src/app/')) return 'app'
  if (rel.startsWith('apps/web/src/ui/')) return 'ui'
  if (rel.startsWith('apps/web/src/lib/')) return 'lib'
  if (rel.startsWith('shared/src/')) return 'shared'
  return 'unknown'
}

const layerForSpecifier = (specifier: string, sourceFile: string): Layer => {
  if (specifier.startsWith('@domain/')) return 'domain'
  if (specifier.startsWith('@ports/')) return 'ports'
  if (specifier.startsWith('@adapters/')) return 'adapters'
  if (specifier.startsWith('@platform/')) return 'platform'
  if (specifier.startsWith('@features/')) return 'features'
  if (specifier.startsWith('@app/')) return 'app'
  if (specifier.startsWith('@ui/')) return 'ui'
  if (specifier.startsWith('@lib/')) return 'lib'
  if (specifier.startsWith('@shared/')) return 'shared'
  if (specifier.startsWith('@/')) {
    const rest = specifier.slice(2)
    if (rest.startsWith('app/')) return 'app'
    if (rest.startsWith('features/')) return 'features'
    if (rest.startsWith('platform/')) return 'platform'
    if (rest.startsWith('domain/')) return 'domain'
    if (rest.startsWith('adapters/')) return 'adapters'
    if (rest.startsWith('ports/')) return 'ports'
    if (rest.startsWith('ui/')) return 'ui'
    if (rest.startsWith('lib/')) return 'lib'
  }

  if (specifier.startsWith('.')) {
    const resolved = path.resolve(path.dirname(sourceFile), specifier)
    return layerForSource(resolved)
  }

  return 'external'
}

const parseImportSpecifiers = (content: string): string[] => {
  const specs: string[] = []
  const patterns = [
    /\bimport\s+(?:type\s+)?[\s\S]*?\bfrom\s*['"]([^'"]+)['"]/g,
    /\bexport\s+(?:type\s+)?[\s\S]*?\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  for (const re of patterns) {
    let m: RegExpExecArray | null
    while ((m = re.exec(content)) !== null) specs.push(m[1])
  }
  return specs
}

const normalizeAllowlistPath = (p: string): string => p.replace(/\\/g, '/').replace(/^apps\/web\//, 'src/')

const loadAllowlist = (): AllowlistEntry[] => {
  return JSON.parse(fs.readFileSync(allowlistPath, 'utf8')) as AllowlistEntry[]
}

export const collectViolations = (
  files: string[],
  allowlist: AllowlistEntry[]
): { violations: Violation[]; staleAllowlist: AllowlistEntry[] } => {
  const usedAllowlist = new Set<number>()
  const violations: Violation[] = []

  for (const file of files) {
    const sourceLayer = layerForSource(file)
    if (sourceLayer === 'unknown' || sourceLayer === 'external') continue
    const content = fs.readFileSync(file, 'utf8')
    const specs = parseImportSpecifiers(content)
    const relSource = path.relative(path.resolve(repoRoot, 'apps/web'), file).replace(/\\/g, '/')
    const relSourceFromRepo = path.relative(repoRoot, file).replace(/\\/g, '/')

    for (const spec of specs) {
      const target = layerForSpecifier(spec, file)
      if (target === 'external' || target === 'unknown') continue
      if (target === sourceLayer) continue
      const rule = LAYER_RULES[sourceLayer]
      if (!rule.forbidden.includes(target)) continue

      const allowIndex = allowlist.findIndex((entry, idx) => {
        if (usedAllowlist.has(idx)) return false
        const entryPath = normalizeAllowlistPath(entry.path)
        const sourceMatches =
          relSource === entryPath ||
          relSource.endsWith(entryPath) ||
          relSourceFromRepo.endsWith(entry.path.replace(/\\/g, '/'))
        return sourceMatches && entry.import === spec
      })
      if (allowIndex >= 0) {
        usedAllowlist.add(allowIndex)
        continue
      }

      violations.push({
        source: relSourceFromRepo,
        specifier: spec,
        targetLayer: target,
        message: `${relSourceFromRepo} imports ${spec} (${target}) but ${sourceLayer} must not import ${target}`,
      })
    }
  }

  const staleAllowlist = allowlist.filter((_, idx) => !usedAllowlist.has(idx))
  return { violations, staleAllowlist }
}

const collectProductionFiles = (): string[] =>
  SOURCE_ROOTS.flatMap((root) => walk(root)).filter(isProductionSource)

describe('Hexagonal architecture boundaries (TS)', () => {
  it('rejects a forbidden cross-layer import (negative control)', () => {
    const allowlist: AllowlistEntry[] = []
    const fakeSource = path.join(webSrc, 'features/foo.ts')
    const targetLayer = layerForSpecifier('@adapters/fx/openErApiProvider', fakeSource)
    expect(LAYER_RULES.features.forbidden.includes(targetLayer)).toBe(true)
    expect(targetLayer).toBe('adapters')

    const fixtureDir = path.join(webSrc, 'features/__arch_negative_control__')
    fs.mkdirSync(fixtureDir, { recursive: true })
    const fixtureFile = path.join(fixtureDir, 'BadImport.ts')
    try {
      fs.writeFileSync(
        fixtureFile,
        "import { OPEN_ER_API_ATTRIBUTION } from '@adapters/fx/openErApiProvider'\nexport const x = OPEN_ER_API_ATTRIBUTION\n",
        'utf8'
      )
      const { violations } = collectViolations([fixtureFile], allowlist)
      expect(violations.length).toBeGreaterThan(0)
      expect(violations[0].specifier).toBe('@adapters/fx/openErApiProvider')
      expect(violations[0].source).toContain('features/__arch_negative_control__/BadImport.ts')
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true })
    }
  })

  it('production TS/TSX files satisfy the hexagonal dependency matrix', () => {
    const allowlist = loadAllowlist()
    const files = collectProductionFiles()
    expect(files.length).toBeGreaterThan(0)

    const { violations, staleAllowlist } = collectViolations(files, allowlist)

    expect(staleAllowlist, `Stale allowlist entries (no longer match):\n${JSON.stringify(staleAllowlist, null, 2)}`).toEqual([])
    expect(violations, `Boundary violations:\n${violations.map((v) => v.message).join('\n')}`).toEqual([])
  })

  it('ports do not import lib, adapters, platform, features, app, or ui', () => {
    const files = collectProductionFiles().filter((f) => layerForSource(f) === 'ports')
    const { violations } = collectViolations(files, [])
    const relevant = violations.filter((v) => v.source.startsWith('apps/web/src/ports/'))
    expect(relevant).toEqual([])
  })

  it('domain does not import platform, adapters, ports, features, app, ui, or lib', () => {
    const allowlist = loadAllowlist()
    const files = collectProductionFiles().filter((f) => layerForSource(f) === 'domain')
    const { violations } = collectViolations(files, allowlist)
    const relevant = violations.filter((v) => v.source.startsWith('apps/web/src/domain/'))
    expect(relevant).toEqual([])
  })
})
