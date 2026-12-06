// Issue #50: replaces the internals of the `tauri:android` script while preserving its public
// CLI shape (`pnpm --filter kanegrowth-web run tauri:android build --apk --debug --target aarch64`).
// The wrapper derives
// `versionName` from the root `VERSION` record - clean semver for release builds, the full
// `client+channel.shortSha.yyyymmdd` stamp for debug builds - and allocates a strictly increasing
// `yyMMddNN` `versionCode` (see `scripts/version.mjs`). Both values are written to a temporary
// merged Tauri config; nothing hand-edited changes. The previous generated `tauri.properties`
// supplies the previous local build code, so local package sequences cannot regress, and an
// explicit CI `KG_BUILD_SEQUENCE` (00..99) overrides the same-day sequence.

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

import {
    createClientBuildMetadata,
    nextAndroidVersionCode,
    readVersionRecord,
    resolveBuildChannel,
} from './version.mjs'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const appRoot = resolve(scriptDir, '..')
const TAURI_PROPERTIES = join(appRoot, 'src-tauri', 'gen', 'android', 'app', 'tauri.properties')

const fail = (message) => {
    console.error(`tauri-android: ${message}`)
    process.exit(1)
}

const readPreviousVersionCode = () => {
    if (!existsSync(TAURI_PROPERTIES)) return null
    const match = /^tauri\.android\.versionCode=(\d+)$/m.exec(readFileSync(TAURI_PROPERTIES, 'utf8'))
    return match ? match[1] : null
}

const resolveBuildTime = () => {
    if (process.env.KG_BUILD_TIME) return process.env.KG_BUILD_TIME
    if (process.env.SOURCE_DATE_EPOCH && /^\d+$/.test(process.env.SOURCE_DATE_EPOCH)) {
        return new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString()
    }
    return new Date().toISOString()
}

const args = process.argv.slice(2)
// pnpm v12 forwards a script delimiter (`--`) as a literal argv token; strip it so
// `tauri android -- build ...` never reaches the CLI (Clap rejects the stray `--`).
if (args[0] === '--') args.shift()
const isDev = args[0] === 'dev'
const isDebug = !isDev && args.includes('--debug')
let channel
try {
    channel = resolveBuildChannel({
        envChannel: process.env.KG_BUILD_CHANNEL,
        isDev,
        isDebug,
    })
} catch (error) {
    fail(error.message)
}

const record = readVersionRecord()
let commit = process.env.KG_BUILD_COMMIT || process.env.GITHUB_SHA || ''
if (!commit) {
    try {
        commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: appRoot, encoding: 'utf8' }).trim()
    } catch {
        commit = 'unknown'
    }
}
const buildTime = resolveBuildTime()

const metadata = createClientBuildMetadata({
    client: record.client,
    channel,
    commit,
    buildTime,
    platform: 'android',
    arch: '',
    api: record.api,
})

let sequence
if (process.env.KG_BUILD_SEQUENCE !== undefined) {
    sequence = Number(process.env.KG_BUILD_SEQUENCE)
    if (!Number.isInteger(sequence) || sequence < 0 || sequence > 99) {
        fail(`KG_BUILD_SEQUENCE must be an integer in 00..99, got "${process.env.KG_BUILD_SEQUENCE}"`)
    }
}

let versionCode
try {
    versionCode = nextAndroidVersionCode({
        buildTime,
        previousCode: readPreviousVersionCode(),
        sequence,
    })
} catch (error) {
    fail(error.message)
}

const mergedConfig = {
    ...JSON.parse(readFileSync(join(appRoot, 'src-tauri', 'tauri.android.conf.json'), 'utf8')),
    version: metadata.displayVersion,
    bundle: {
        ...JSON.parse(readFileSync(join(appRoot, 'src-tauri', 'tauri.android.conf.json'), 'utf8'))
            .bundle,
        android: {
            ...JSON.parse(readFileSync(join(appRoot, 'src-tauri', 'tauri.android.conf.json'), 'utf8'))
                .bundle?.android,
            versionCode,
        },
    },
}

const tempDir = mkdtempSync(join(tmpdir(), 'kanegrowth-android-config-'))
const tempConfig = join(tempDir, 'tauri.android.conf.json')
writeFileSync(tempConfig, JSON.stringify(mergedConfig, null, 2), 'utf8')
process.on('exit', () => {
    try {
        rmSync(tempDir, { recursive: true, force: true })
    } catch {
        // Best effort cleanup; the temp dir is outside the repo.
    }
})

console.log(
    `tauri-android: channel=${channel} versionName=${metadata.displayVersion} versionCode=${versionCode}`,
)

const tauriBin = join(appRoot, 'node_modules', '.bin', 'tauri')
if (!existsSync(tauriBin)) fail(`Tauri CLI not found at ${tauriBin}; run pnpm install from the repo root`)

// `build` and `dev` take the merged config; other subcommands (init, icon) pass through unchanged.
const passthrough = !(args[0] === 'build' || isDev)
const childArgs = passthrough ? [...args] : [...args, '--config', tempConfig]
const result = spawnSync(tauriBin, ['android', ...childArgs], {
    stdio: 'inherit',
    cwd: appRoot,
    shell: process.platform === 'win32',
    env: process.env,
})
process.exit(result.status ?? 1)
