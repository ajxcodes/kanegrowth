import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const testDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(testDir, '../../../../../..')
const scriptPath = resolve(repoRoot, 'apps/web/scripts/test-version-compose.sh')

const writeExecutable = (filePath: string, content: string): void => {
  writeFileSync(filePath, content, 'utf8')
  chmodSync(filePath, 0o755)
}

const makeBinDir = (): { root: string; binDir: string } => {
  const root = mkdtempSync(resolve(tmpdir(), 'kg-compose-engine-'))
  const binDir = resolve(root, 'bin')
  mkdirSync(binDir)
  return { root, binDir }
}

const runEngineOnly = (
  binDir: string,
  extraEnv: Record<string, string | undefined> = {}
): { status: number | null; stdout: string; stderr: string } => {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value
  }
  // Controlled PATH: only the fake bin dir. bash is invoked by absolute path so PATH isolation holds.
  env.PATH = binDir
  delete env.CONTAINER_ENGINE
  delete env.KANEGROWTH_COMPOSE_ENGINE_ONLY
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) {
      delete env[key]
    } else {
      env[key] = value
    }
  }

  const result = spawnSync('/bin/bash', [scriptPath], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  })

  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  }
}

describe('test-version-compose.sh container engine selection (issue #73)', () => {
  it('selects docker when docker info succeeds', () => {
    const { root, binDir } = makeBinDir()
    try {
      writeExecutable(
        resolve(binDir, 'docker'),
        [
          '#!/bin/bash',
          'if [ "${1:-}" = "info" ]; then echo "ok"; exit 0; fi',
          'if [ "${1:-}" = "compose" ] && [ "${2:-}" = "version" ]; then echo "Docker Compose version v2.27.0"; exit 0; fi',
          'exit 0',
          '',
        ].join('\n')
      )

      const result = runEngineOnly(binDir, { KANEGROWTH_COMPOSE_ENGINE_ONLY: '1' })
      expect(result.status).toBe(0)
      expect(result.stdout.trim()).toBe('docker')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('falls back to podman when docker daemon is unavailable', () => {
    const { root, binDir } = makeBinDir()
    try {
      writeExecutable(
        resolve(binDir, 'docker'),
        [
          '#!/bin/bash',
          'if [ "${1:-}" = "info" ]; then echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock" >&2; exit 1; fi',
          'if [ "${1:-}" = "compose" ] && [ "${2:-}" = "version" ]; then echo "Docker Compose version v2.27.0"; exit 0; fi',
          'exit 0',
          '',
        ].join('\n')
      )
      writeExecutable(
        resolve(binDir, 'podman'),
        [
          '#!/bin/bash',
          'if [ "${1:-}" = "compose" ] && [ "${2:-}" = "version" ]; then echo "Docker Compose version v2.32.1"; exit 0; fi',
          'if [ "${1:-}" = "info" ]; then echo "host: ok"; exit 0; fi',
          'exit 0',
          '',
        ].join('\n')
      )

      const result = runEngineOnly(binDir, { KANEGROWTH_COMPOSE_ENGINE_ONLY: '1' })
      expect(result.status).toBe(0)
      expect(result.stdout.trim()).toBe('podman')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails with a clear message when neither engine is usable', () => {
    const { root, binDir } = makeBinDir()
    try {
      const result = runEngineOnly(binDir, { KANEGROWTH_COMPOSE_ENGINE_ONLY: '1' })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('No usable container engine found.')
      expect(result.stderr).toContain('CONTAINER_ENGINE=docker|podman')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('honors CONTAINER_ENGINE override', () => {
    const { root, binDir } = makeBinDir()
    try {
      writeExecutable(
        resolve(binDir, 'docker'),
        [
          '#!/bin/bash',
          'if [ "${1:-}" = "info" ]; then echo "ok"; exit 0; fi',
          'if [ "${1:-}" = "compose" ] && [ "${2:-}" = "version" ]; then echo "Docker Compose version v2.27.0"; exit 0; fi',
          'exit 0',
          '',
        ].join('\n')
      )
      writeExecutable(
        resolve(binDir, 'podman'),
        [
          '#!/bin/bash',
          'if [ "${1:-}" = "compose" ] && [ "${2:-}" = "version" ]; then echo "Docker Compose version v2.32.1"; exit 0; fi',
          'exit 0',
          '',
        ].join('\n')
      )

      const overrideResult = runEngineOnly(binDir, {
        KANEGROWTH_COMPOSE_ENGINE_ONLY: '1',
        CONTAINER_ENGINE: 'podman',
      })
      expect(overrideResult.status).toBe(0)
      expect(overrideResult.stdout.trim()).toBe('podman')

      const missingResult = runEngineOnly(binDir, {
        KANEGROWTH_COMPOSE_ENGINE_ONLY: '1',
        CONTAINER_ENGINE: 'nonexistent-engine',
      })
      expect(missingResult.status).not.toBe(0)
      expect(missingResult.stderr).toContain('No usable container engine found.')
      expect(missingResult.stderr).toContain('CONTAINER_ENGINE=docker|podman')
      expect(missingResult.stderr).toContain('nonexistent-engine')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
