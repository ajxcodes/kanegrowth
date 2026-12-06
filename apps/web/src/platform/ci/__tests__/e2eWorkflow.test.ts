import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Issue #17: the real feature E2E suites under `e2e/` must run on every relevant PR, on both the
// Desktop (1280x800) and Mobile (390x844) projects, against the standalone bundle built once by
// the `frontend` CI job. These are static guards: they fail when the workflow stops running the
// whole suite, when the root Playwright config stops discovering `e2e/`, when the bundle is
// rebuilt inside the E2E job instead of reused, or when operator documentation drops a required
// check name.

const testDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(testDir, '../../../../../..')

const read = (relativePath: string): string => readFileSync(resolve(repoRoot, relativePath), 'utf8')

const REQUIRED_STANDALONE_SPECS = [
  'analytics.spec.ts',
  'appearance.spec.ts',
  'branding.spec.ts',
  'currency-exchange-rates.spec.ts',
  'envelope-budgeting.spec.ts',
  'import-export.spec.ts',
  'settings.spec.ts',
  'standalone-demo-data.spec.ts',
  'transactions.spec.ts',
  'version.spec.ts',
]

const REQUIRED_COMPOSE_SPECS = [
  'auth-sync.spec.ts',
  'notifications.spec.ts',
  'offline-grant.spec.ts',
  'receipts-documents.spec.ts',
  'sync.spec.ts',
  'version.spec.ts',
  'workspaces.spec.ts',
]

/** Slice one `jobs.<id>` mapping out of the workflow so assertions cannot match a sibling job. */
const jobBlock = (workflow: string, jobId: string): string => {
  const lines = workflow.split('\n')
  const start = lines.findIndex((line) => line === `  ${jobId}:`)
  if (start === -1) throw new Error(`job "${jobId}" is missing from .github/workflows/ci.yml`)
  const body = lines.slice(start + 1)
  const end = body.findIndex((line) => /^ {2}[a-z0-9-]+:$/.test(line))
  return (end === -1 ? body : body.slice(0, end)).join('\n')
}

describe('CI runs the real feature E2E suites (issue #17)', () => {
  const workflow = read('.github/workflows/ci.yml')
  const rootPackage = JSON.parse(read('package.json')) as { scripts: Record<string, string> }
  const playwrightConfig = read('playwright.config.ts')
  const composePlaywrightConfig = read('apps/web/playwright.config.ts')
  const docs = read('docs/testing.md')
  const matrix = read('docs/testing/e2e-matrix.md')

  it('runs every root e2e spec through the standalone job with no spec or project filter', () => {
    const job = jobBlock(workflow, 'e2e-standalone')
    expect(job).toContain('run: pnpm run test:e2e')
    expect(job).not.toContain('spec.ts')
    expect(job).not.toContain('--grep')
    expect(job).not.toContain('--project')
    expect(job).not.toContain('continue-on-error')
    expect(job).toMatch(/needs:\s*\[[^\]]*frontend[^\]]*\]/)
    expect(rootPackage.scripts['test:e2e']).toBe('playwright test')
  })

  it('discovers e2e/ on both the Desktop and Mobile projects', () => {
    expect(playwrightConfig).toContain("testDir: './e2e'")
    expect(playwrightConfig).not.toContain('testIgnore')
    expect(playwrightConfig).toContain("name: 'Desktop'")
    expect(playwrightConfig).toContain("name: 'Mobile'")

    const specs = readdirSync(resolve(repoRoot, 'e2e'))
      .filter((file) => file.endsWith('.spec.ts'))
      .sort()
    for (const spec of REQUIRED_STANDALONE_SPECS) {
      expect(specs).toContain(spec)
      expect(existsSync(resolve(repoRoot, 'e2e', spec))).toBe(true)
    }
    // The matrix-driven required list must not silently omit a real spec file.
    expect(specs).toEqual([...REQUIRED_STANDALONE_SPECS].sort())
  })

  it('reuses the prebuilt standalone bundle the frontend job produced', () => {
    const frontend = jobBlock(workflow, 'frontend')
    expect(frontend).toContain('name: standalone-frontend-dist')
    expect(frontend).toContain('if-no-files-found: error')

    const job = jobBlock(workflow, 'e2e-standalone')
    expect(job).toContain('actions/download-artifact@v4')
    expect(job).toContain('name: standalone-frontend-dist')
    expect(job).toContain('path: dist/frontend')
    expect(job).toContain('test -f dist/frontend/index.html')
    expect(job).not.toContain('docker compose')
    expect(job).not.toContain('PLAYWRIGHT_BASE_URL')
  })

  it('runs deterministically: serial workers, no accidental .only, localhost base URL', () => {
    expect(playwrightConfig).toContain('forbidOnly: !!process.env.CI')
    expect(playwrightConfig).toContain('workers: process.env.CI ? 1 : undefined')
    expect(playwrightConfig).toContain("baseURL: 'http://127.0.0.1:4173'")
    expect(playwrightConfig).toContain('reuseExistingServer: !process.env.CI')
    expect(jobBlock(workflow, 'e2e-standalone')).toContain("CI: 'true'")
  })

  it('documents both E2E jobs as required status checks', () => {
    expect(docs).toContain('Playwright E2E Compose (Desktop & Mobile)')
    expect(docs).toContain('Playwright E2E Standalone Suites (Desktop & Mobile)')
  })

  it('documents the e2e matrix and matrix-aligned required job names', () => {
    expect(existsSync(resolve(repoRoot, 'docs/testing/e2e-matrix.md'))).toBe(true)
    for (const scenario of [
      'webapp-only',
      'webapp+server',
      'Tauri desktop',
      'Tauri mobile',
      'Tauri desktop+server',
      'Tauri mobile+server',
    ]) {
      expect(matrix).toContain(scenario)
    }
    for (const jobName of [
      'Playwright E2E Compose (Desktop & Mobile)',
      'Playwright E2E Standalone Suites (Desktop & Mobile)',
    ]) {
      expect(matrix).toContain(jobName)
      expect(docs).toContain(jobName)
    }
    expect(docs).toContain('e2e-matrix.md')
  })

  it('runs the compose Playwright suite on Desktop and Mobile with no spec or project filter', () => {
    expect(composePlaywrightConfig).toContain("name: 'Desktop'")
    expect(composePlaywrightConfig).toContain("name: 'Mobile'")

    const job = jobBlock(workflow, 'e2e')
    expect(job).toContain('run: pnpm --filter kanegrowth-web run test:e2e')
    expect(job).toContain('PLAYWRIGHT_BASE_URL')
    expect(job).not.toContain('--project')
    expect(job).not.toContain('--grep')
    expect(job).not.toContain('spec.ts')

    const composeSpecs = readdirSync(resolve(repoRoot, 'apps/web/e2e'))
      .filter((file) => file.endsWith('.spec.ts'))
      .sort()
    for (const spec of REQUIRED_COMPOSE_SPECS) {
      expect(composeSpecs).toContain(spec)
      expect(existsSync(resolve(repoRoot, 'apps/web/e2e', spec))).toBe(true)
    }
    // The matrix-driven required list must not silently omit a real compose spec.
    expect(composeSpecs).toEqual([...REQUIRED_COMPOSE_SPECS].sort())
  })

  it('keeps the existing unit, Rust and container gates intact', () => {
    const frontend = jobBlock(workflow, 'frontend')
    expect(frontend).toContain('run: pnpm run lint')
    expect(frontend).toContain('run: pnpm run typecheck')
    expect(frontend).toContain('run: pnpm run test')
    expect(frontend).toContain('run: pnpm run build')
    // Issue #50: the auto-tag job is gone, so the gates are asserted individually instead of
    // through the removed aggregator `needs` list.
    expect(jobBlock(workflow, 'rust')).toContain('cargo test --workspace')
    expect(jobBlock(workflow, 'container-build')).toContain('docker build -t kanegrowth:ci .')
    // The root VERSION record is checked before anything is built.
    expect(jobBlock(workflow, 'frontend')).toContain('pnpm run version:check')
  })

  it('has no repository-wide auto-tag and no path filter that can skip a VERSION change', () => {
    expect(workflow).not.toContain('ajxcodes/auto-tag')
    expect(workflow).not.toContain('tag-prefix: v')
    // `on:` in ci.yml must stay a plain branch/pull_request trigger: a `paths:` filter here
    // could exclude a version-only change from the compose e2e pairing (issue #50).
    const trigger = workflow.split('jobs:')[0]
    expect(trigger).not.toMatch(/\n\s+paths:/)
  })

  it('documents Docker/Podman compose engine support and override for local compose e2e', () => {
    expect(docs).toContain('CONTAINER_ENGINE')
    expect(docs).toContain('Podman')
    expect(docs).toContain('Docker or Podman')

    expect(matrix).toContain('CONTAINER_ENGINE')
    expect(matrix).toContain('Podman')
    expect(matrix).toContain('Docker or Podman')
  })

  it('documents the e2e gate execution contract and gate dispatch rule', () => {
    expect(docs).toContain('`--list` is discovery-only')
    expect(docs).toContain('E2e-focused plans/gates must run the declared Playwright e2e command(s)')
    expect(docs).toContain('explicit blocked-skip reason')
    expect(docs).toContain('evidence')
    expect(docs).toContain('not a silent green pass')
    expect(docs).toContain('gate/reviewer subagent')
    expect(docs).toContain('manual `codeloop` CLI transition is not a substitute')
  })
})
