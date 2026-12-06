import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Issue #83 - pin the pnpm workspace migration: one package-manager pin, one lockfile, pnpm in
 * every workflow/Docker/build entry point and no npm delegation left in the root scripts.
 */

const testDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(testDir, '../../../../../..')

const read = (relativePath: string): string => readFileSync(resolve(repoRoot, relativePath), 'utf8')
const exists = (relativePath: string): boolean => existsSync(resolve(repoRoot, relativePath))

const workflowFiles = readdirSync(resolve(repoRoot, '.github/workflows'))
    .filter((file) => file.endsWith('.yml'))
    .sort()

describe('pnpm workspace migration (issue #83)', () => {
    it('pins one pnpm package manager and one workspace lockfile', () => {
        const pkg = JSON.parse(read('package.json')) as {
            packageManager?: string
            scripts: Record<string, string>
        }
        expect(pkg.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/)
        expect(read('pnpm-workspace.yaml')).toContain('- apps/web')
        expect(exists('pnpm-lock.yaml')).toBe(true)
        expect(exists('package-lock.json')).toBe(false)
        expect(exists('apps/web/package-lock.json')).toBe(false)
        for (const [name, script] of Object.entries(pkg.scripts)) {
            expect(script, `root script ${name} must not invoke npm`).not.toMatch(/\bnpm\b/)
        }
        const versionScript = read('apps/web/scripts/version.mjs')
        expect(versionScript).not.toContain('package-lock.json')
        // `pnpm` contains `npm` as a substring; only a bare npm invocation is a regression.
        expect(versionScript).not.toMatch(/\bnpm\b/)
    })

    it('every workflow that caches dependencies uses pnpm, never npm', () => {
        for (const file of workflowFiles) {
            const workflow = read(`.github/workflows/${file}`)
            expect(workflow, `${file} still invokes npm`).not.toMatch(
                /cache: npm|npm ci|npm --prefix|npx /,
            )
            if (!workflow.includes('cache: pnpm')) continue
            expect(workflow, `${file} must set up pnpm`).toContain('pnpm/action-setup')
            expect(
                workflow.indexOf('pnpm/action-setup'),
                `${file} must set up pnpm before Node`,
            ).toBeLessThan(workflow.indexOf('actions/setup-node'))
            expect(workflow, `${file} must cache the workspace lockfile`).toContain(
                'cache-dependency-path: pnpm-lock.yaml',
            )
        }
        expect(read('.github/workflows/ci.yml')).toContain('pnpm install --frozen-lockfile')
    })

    it('root scripts delegate through the pnpm workspace', () => {
        const { scripts } = JSON.parse(read('package.json')) as {
            scripts: Record<string, string>
        }
        expect(scripts.dev).toBe('pnpm --filter kanegrowth-web run dev')
        expect(scripts.lint).toBe('pnpm --filter kanegrowth-web run lint')
        expect(scripts.typecheck).toBe('pnpm --filter kanegrowth-web run typecheck')
        expect(scripts.test).toBe('pnpm --filter kanegrowth-web run test')
        expect(scripts.build).toBe('pnpm --filter kanegrowth-web run build:standalone')
        expect(scripts['test:e2e']).toBe('playwright test')
    })

    it('the Docker frontend stage installs with pnpm from the workspace lockfile', () => {
        const frontend = read('Dockerfile')
            .split(/^FROM /m)
            .find((stage) => stage.startsWith('node:22-alpine'))
        expect(frontend, 'Dockerfile has no node:22-alpine stage').toBeDefined()
        for (const needle of [
            'corepack enable',
            'corepack install',
            'COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./',
            'COPY apps/web/package.json ./apps/web/',
            'pnpm --filter kanegrowth-web install --frozen-lockfile',
            'pnpm --filter kanegrowth-web run build',
        ]) {
            expect(frontend, `Docker frontend stage is missing: ${needle}`).toContain(needle)
        }
        expect(frontend).not.toContain('npm ci')
        expect(frontend).not.toContain('npm --prefix')
    })

    it('build entry points invoke pnpm, never npm', () => {
        for (const file of [
            'playwright.config.ts',
            'apps/web/playwright.config.ts',
            'apps/web/scripts/build-android-debug.sh',
            'apps/web/scripts/test-version-compose.sh',
        ]) {
            expect(read(file), `${file} still invokes npm`).not.toMatch(/\bnpm |\bnpx /)
        }
        for (const file of [
            'apps/web/src-tauri/tauri.conf.json',
            'apps/web/src-tauri/tauri.android.conf.json',
            'apps/web/src-tauri/tauri.ios.conf.json',
            'apps/web/src-tauri/tauri.mobile-demo.conf.json',
        ]) {
            const build = (JSON.parse(read(file)) as { build?: Record<string, string> }).build ?? {}
            for (const key of ['beforeDevCommand', 'beforeBuildCommand']) {
                if (build[key]) {
                    expect(build[key], `${file} ${key}`).toMatch(/^pnpm /)
                }
            }
        }
        expect(
            read(
                'apps/web/src-tauri/gen/android/buildSrc/src/main/java/com/kanegrowth/app/kotlin/BuildTask.kt',
            ),
        ).toContain('"""pnpm"""')
    })
})
