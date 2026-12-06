// Issue #50 (AC5): builds native DEBUG bundles with the full client display stamp baked into the
// web bundle while mapping the native package versions into each target's grammar:
//   - deb/rpm: `client+debug.yyyymmdd.NN.sha` (date/sequence ordering, not SHA lexical order)
//   - macOS dmg: CFBundleShortVersionString = clean semver, CFBundleVersion = numeric build
//   - Windows MSI: `bundle.windows.wix.version` = numeric `major.minor.patch.build` (<=65535)
//
// CLI: `node scripts/build-desktop-debug.mjs -- --bundles deb,rpm` (comma list; run from the repo
// root or apps/web). One shared commit/build-time is exported to the Vite child build so the
// About metadata, the artifact names and this evidence all describe the same build.
//
// Sequences come from the generated native-stamp state under the ignored Cargo target directory
// (`target/.kanegrowth-native-state.json`, never hand-edited), or an explicit CI
// `KG_BUILD_SEQUENCE` for the numeric build field. The workspace target dir is the repo root, so
// bundles appear in `target/debug/bundle/<kind>/`.

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

import {
    createClientBuildMetadata,
    createMsiVersion,
    createNativePackageVersion,
    readVersionRecord,
} from './version.mjs'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const appRoot = resolve(scriptDir, '..')
const repoRoot = resolve(appRoot, '..', '..')
const stateFile = join(repoRoot, 'target', '.kanegrowth-native-state.json')
const tauriBin = join(appRoot, 'node_modules', '.bin', 'tauri')

const fail = (message) => {
    console.error(`build-desktop-debug: ${message}`)
    process.exit(1)
}

const argList = process.argv.slice(2).filter((arg, index) => !(index === 0 && arg === '--'))
const bundlesIndex = argList.indexOf('--bundles')
if (bundlesIndex === -1 || !argList[bundlesIndex + 1]) {
    fail('usage: node scripts/build-desktop-debug.mjs [--] --bundles <kind[,kind...]>')
}
const bundles = argList[bundlesIndex + 1].split(',').map((kind) => kind.trim())
const SUPPORTED = ['deb', 'rpm', 'appimage', 'dmg', 'msi', 'nsis']
for (const kind of bundles) {
    if (!SUPPORTED.includes(kind)) {
        fail(`unsupported bundle kind "${kind}"; expected one of ${SUPPORTED.join(', ')}`)
    }
}

const record = readVersionRecord()
let commit = process.env.KG_BUILD_COMMIT || process.env.GITHUB_SHA || ''
if (!commit) {
    try {
        commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim()
    } catch {
        commit = 'unknown'
    }
}
const buildTime = process.env.KG_BUILD_TIME || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')

const metadata = createClientBuildMetadata({
    client: record.client,
    channel: 'debug',
    commit,
    buildTime,
    platform: process.env.TAURI_ENV_PLATFORM ?? '',
    arch: process.env.TAURI_ENV_ARCH ?? '',
    api: record.api,
})

// --- generated native-stamp state -------------------------------------------------------------
const utcDateStamp = (date) => {
    const y = String(date.getUTCFullYear()).padStart(4, '0')
    const m = String(date.getUTCMonth() + 1).padStart(2, '0')
    const d = String(date.getUTCDate()).padStart(2, '0')
    return `${y}${m}${d}`
}

const buildDate = utcDateStamp(new Date(buildTime))
let state = { clientVersion: '', buildDate: '', dailySequence: 0, buildSequence: 0 }
if (existsSync(stateFile)) {
    try {
        state = JSON.parse(readFileSync(stateFile, 'utf8'))
    } catch {
        fail(`native build state at ${stateFile} is not valid JSON`)
    }
}

// Numeric build field for MSI/WiX and macOS CFBundleVersion: monotonic per client semver.
let buildSequence
if (process.env.KG_BUILD_SEQUENCE !== undefined) {
    buildSequence = Number(process.env.KG_BUILD_SEQUENCE)
    if (!Number.isInteger(buildSequence) || buildSequence < 1 || buildSequence > 65535) {
        fail(`KG_BUILD_SEQUENCE must be an integer in 1..65535, got "${process.env.KG_BUILD_SEQUENCE}"`)
    }
} else {
    buildSequence =
        state.clientVersion === record.client && state.buildSequence > 0 ? state.buildSequence + 1 : 1
    if (buildSequence > 65535) fail(`MSI build sequence exhausted for client ${record.client}`)
}

// Daily sequence for the deb/rpm date-ordered package version: 01..99 per UTC day.
const dailySequence =
    state.buildDate === buildDate && state.dailySequence > 0 ? state.dailySequence + 1 : 1
if (dailySequence > 99) {
    fail(`more than 100 debug builds on ${buildDate}; the daily sequence is capped at 99`)
}

state = { clientVersion: record.client, buildDate, dailySequence, buildSequence }
mkdirSync(join(repoRoot, 'target'), { recursive: true })
writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8')

const nativePackageVersion = createNativePackageVersion({
    client: record.client,
    buildTime,
    sequence: dailySequence,
    sha: commit,
})

const baseConfig = JSON.parse(readFileSync(join(appRoot, 'src-tauri', 'tauri.conf.json'), 'utf8'))
const mergeConfig = (over) => {
    const merged = JSON.parse(JSON.stringify(baseConfig))
    for (const [key, value] of Object.entries(over)) merged[key] = value
    // Debug bundles are install-over only and never sign or publish any update artifact, so the
    // release config's updater artifacts are disabled here (issue #50).
    merged.bundle = { ...merged.bundle, createUpdaterArtifacts: false }
    return merged
}

// Groups share one child build when the native version mapping is identical.
const groups = []
const debRpm = bundles.filter((kind) => kind === 'deb' || kind === 'rpm')
if (debRpm.length > 0) {
    // rpm-rs' default gzip is pathologically slow on a debug binary with symbols (hundreds of
    // MB); zstd keeps the debug packaging evidence loop usable. Debug-only: this lives in the
    // temporary merged config, never in tauri.conf.json (issue #50).
    groups.push({
        kinds: debRpm,
        config: mergeConfig({
            version: nativePackageVersion,
            bundle: {
                ...baseConfig.bundle,
                linux: {
                    ...baseConfig.bundle?.linux,
                    rpm: { ...baseConfig.bundle?.linux?.rpm, compression: { type: 'zstd', level: 3 } },
                },
            },
        }),
    })
}
const macKinds = bundles.filter((kind) => kind === 'dmg' || kind === 'appimage')
if (macKinds.length > 0) {
    groups.push({
        kinds: macKinds,
        config: mergeConfig({
            version: record.client,
            bundle: {
                ...baseConfig.bundle,
                macOS: { ...baseConfig.bundle?.macOS, bundleVersion: String(buildSequence) },
            },
        }),
    })
}
const windowsKinds = bundles.filter((kind) => kind === 'msi' || kind === 'nsis')
if (windowsKinds.length > 0) {
    const bundleOverride = { ...baseConfig.bundle }
    if (windowsKinds.includes('msi')) {
        bundleOverride.windows = {
            ...baseConfig.bundle?.windows,
            wix: {
                ...baseConfig.bundle?.windows?.wix,
                version: createMsiVersion(record.client, buildSequence),
            },
        }
    }
    groups.push({ kinds: windowsKinds, config: mergeConfig({ version: record.client, bundle: bundleOverride }) })
}

console.log(
    `build-desktop-debug: client=${metadata.displayVersion} deb/rpm=${nativePackageVersion} ` +
        `numericBuild=${buildSequence} commit=${metadata.commit} buildTime=${metadata.buildTime}`,
)

mkdirSync(join(repoRoot, 'target'), { recursive: true })
if (!existsSync(tauriBin)) fail(`Tauri CLI not found at ${tauriBin}; run pnpm install from the repo root`)

const childEnv = {
    ...process.env,
    KG_BUILD_CHANNEL: 'debug',
    KG_BUILD_COMMIT: metadata.commit,
    KG_BUILD_TIME: metadata.buildTime,
}

for (const group of groups) {
    const tempConfig = join(
        repoRoot,
        'target',
        `.kanegrowth-debug-${group.kinds.join('-')}.tauri.conf.json`,
    )
    writeFileSync(tempConfig, JSON.stringify(group.config, null, 2), 'utf8')
    // Upstream tauri-bundler #15698: the rpm bundler can hang indefinitely (a race in rpm-rs'
    // compression path with the pinned CLI); the maintainer-endorsed mitigation is
    // retry-on-timeout. Each attempt is capped, and the wrapper retries the whole child build.
    const ATTEMPTS = 4
    const ATTEMPT_TIMEOUT_MS = 45 * 60 * 1000
    let result = { status: -1 }
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
        if (attempt > 1) {
            console.log(`build-desktop-debug: retrying ${group.kinds.join(',')} (attempt ${attempt}/${ATTEMPTS}) after upstream bundler hang/failure`)
        }
        result = spawnSync(
            tauriBin,
            ['build', '--debug', '--bundles', group.kinds.join(','), '--config', tempConfig],
            {
                stdio: 'inherit',
                cwd: appRoot,
                shell: process.platform === 'win32',
                env: childEnv,
                timeout: ATTEMPT_TIMEOUT_MS,
                killSignal: 'SIGKILL',
            },
        )
        if (result.status === 0) break
    }
    if (result.status !== 0) {
        fail(`tauri build ${group.kinds.join(',')} failed after ${ATTEMPTS} attempts (status ${result.status})`)
    }
}
