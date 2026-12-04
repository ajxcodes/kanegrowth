// Issue #50: `VERSION` at the repository root is the ONLY hand-edited version record. Every
// release manifest (both npm manifests, both lockfiles, `tauri.conf.json`, both component
// `Cargo.toml` files, the two named `Cargo.lock` packages and the Android `versionName`
// fallback) is derived from it by this module.
//
// Everything here is pure (input text in, output text/data out) so Vite, Vitest and this CLI can
// share one implementation. CLI execution only happens when this file is the entry point, so
// `vite.config.ts` can `import` the builders without triggering any side effect.

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = resolve(THIS_DIR, '..', '..', '..')
const VERSION_FILE = join(REPO_ROOT, 'VERSION')

const VERSION_KEYS = ['client', 'server', 'api']
const CLEAN_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const POSITIVE_INT = /^(0|[1-9]\d*)$/
const BUILD_CHANNELS = ['release', 'debug', 'dev']

// Android's `versionCode` ceiling is 2,100,000,000 (Google Play); `yyMMddNN` peaks at 99123199.
// The format is only defined through 2099 - later dates must fail, not wrap to a smaller `yy`.
export const ANDROID_VERSION_CODE_CEILING = 2_100_000_000
export const ANDROID_DATE_CEILING_YEAR = 2099
// MSI/WiX `ProductVersion` field bounds: the first three fields cap at 255, the build field at 65535.
export const MSI_FIELD_CEILING = 255
export const MSI_BUILD_CEILING = 65_535

/** Strictly parse the three-key root record. Rejects duplicates, unknown/missing keys, comments,
 * prerelease/build metadata, leading-zero components and a non-positive or non-integer `api`. */
export const parseVersionRecord = (text) => {
    if (typeof text !== 'string') throw new Error('VERSION content must be a string')
    const normalized = text.replace(/\r\n/g, '\n')
    const lines = normalized.split('\n')
    const seen = new Map()
    for (const line of lines) {
        if (line.trim() === '') continue
        const match = /^([A-Za-z0-9_]+)=(.*)$/.exec(line)
        if (!match) throw new Error(`VERSION: malformed line "${line}"`)
        const [, key, value] = match
        if (seen.has(key)) throw new Error(`VERSION: duplicate key "${key}"`)
        if (!VERSION_KEYS.includes(key)) throw new Error(`VERSION: unknown key "${key}"`)
        seen.set(key, value.trim())
    }
    for (const key of VERSION_KEYS) {
        if (!seen.has(key)) throw new Error(`VERSION: missing key "${key}"`)
    }
    const client = seen.get('client')
    const server = seen.get('server')
    const api = seen.get('api')
    if (!CLEAN_SEMVER.test(client)) {
        throw new Error(`VERSION: client "${client}" must be clean x.y.z semver without prerelease or build metadata`)
    }
    if (!CLEAN_SEMVER.test(server)) {
        throw new Error(`VERSION: server "${server}" must be clean x.y.z semver without prerelease or build metadata`)
    }
    if (!POSITIVE_INT.test(api) || Number(api) < 1) {
        throw new Error(`VERSION: api "${api}" must be a positive integer`)
    }
    return { client, server, api: Number(api) }
}

/** Read + parse the root record from a repository root (defaults to the real repo). */
export const readVersionRecord = (root = REPO_ROOT) =>
    parseVersionRecord(readFileSync(join(root, 'VERSION'), 'utf8'))

/** The supported API window: contract 1 supports only itself; later contracts also keep serving
 * exactly one predecessor. At most two concurrent contracts, never more. */
export const supportedApiVersions = (api) => {
    if (!Number.isInteger(api) || api < 1) throw new Error(`api must be a positive integer, got ${api}`)
    return api === 1 ? [api] : [api - 1, api]
}

/** SemVer build identifiers only allow [0-9A-Za-z-] dot-separated parts. */
export const sanitizeSemverBuildId = (raw) => {
    const parts = String(raw)
        .split('.')
        .map((part) => part.replace(/[^0-9A-Za-z-]/g, '-'))
        .filter((part) => part !== '')
    const sanitized = parts.join('.')
    if (!/^[0-9A-Za-z-.]+$/.test(sanitized) || sanitized === '') {
        throw new Error(`cannot build a SemVer identifier from "${raw}"`)
    }
    return sanitized
}

const utcDateStamp = (date) => {
    const y = String(date.getUTCFullYear()).padStart(4, '0')
    const m = String(date.getUTCMonth() + 1).padStart(2, '0')
    const d = String(date.getUTCDate()).padStart(2, '0')
    return `${y}${m}${d}`
}

const shortUtcDate = (date) => {
    const y = String(date.getUTCFullYear()).padStart(4, '0')
    const m = String(date.getUTCMonth() + 1).padStart(2, '0')
    const d = String(date.getUTCDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
}

/** Resolve the build channel for a native build. `KG_BUILD_CHANNEL` is authoritative (CI sets
 * `release` for a tag), and a conflicting CLI mode is rejected instead of silently choosing one.
 * With no env value the CLI flags keep their historical meaning. */
export const resolveBuildChannel = ({ envChannel, isDev = false, isDebug = false } = {}) => {
    const cliChannel = isDev ? 'dev' : isDebug ? 'debug' : 'release'
    const raw = String(envChannel ?? '').trim()
    if (raw === '') return cliChannel
    if (!BUILD_CHANNELS.includes(raw)) {
        throw new Error(`KG_BUILD_CHANNEL "${raw}" must be one of ${BUILD_CHANNELS.join(', ')}`)
    }
    if (raw !== cliChannel) {
        throw new Error(`KG_BUILD_CHANNEL=${raw} conflicts with the CLI build mode ${cliChannel}`)
    }
    return raw
}

/** Client build metadata: release builds report the clean semver; dev/debug builds append
 * `+channel.shortSha.yyyymmdd`. Commit and build time stay available as separate fields. */
export const createClientBuildMetadata = ({
    client,
    channel,
    commit,
    buildTime,
    platform = '',
    arch = '',
    api,
}) => {
    if (!CLEAN_SEMVER.test(client)) throw new Error(`client "${client}" must be clean semver`)
    if (!BUILD_CHANNELS.includes(channel)) {
        throw new Error(`channel "${channel}" must be one of ${BUILD_CHANNELS.join(', ')}`)
    }
    if (!Number.isInteger(api) || api < 1) throw new Error(`api must be a positive integer, got ${api}`)
    const trimmedCommit = String(commit ?? '').trim()
    // `unknown` is the honest value when no commit can be determined (e.g. a Docker context
    // without .git); every other value must look like a git sha.
    if (trimmedCommit !== 'unknown' && !/^[0-9a-f]{7,40}$/i.test(trimmedCommit)) {
        throw new Error(`commit "${trimmedCommit}" must be a git sha or "unknown"`)
    }
    const shortCommit = trimmedCommit.slice(0, 7)
    const parsedBuildTime = new Date(buildTime)
    if (Number.isNaN(parsedBuildTime.getTime())) {
        throw new Error(`buildTime "${buildTime}" is not an RFC3339 timestamp`)
    }
    // Second-precision RFC3339, matching the format the server's build stamp uses.
    const isoBuildTime = parsedBuildTime.toISOString().replace(/\.\d{3}Z$/, 'Z')

    const displayVersion =
        channel === 'release'
            ? client
            : `${client}+${sanitizeSemverBuildId(channel)}.${sanitizeSemverBuildId(shortCommit)}.${utcDateStamp(parsedBuildTime)}`

    return {
        version: client,
        displayVersion,
        channel,
        commit: shortCommit,
        buildTime: isoBuildTime,
        platform: String(platform ?? ''),
        arch: String(arch ?? ''),
        apiVersion: api,
    }
}

/**
 * Android `versionCode` allocation: `yyMMddNN` from the UTC build time. Strictly increasing
 * within a day (sequence increments), rolls over at UTC midnight to the new day's `00`, rejects
 * more than 100 builds on one day (sequence 99), a previous code dated in the future (backward
 * clock) and any date after 2099. Int32-safe: 99123199 <= 2100000000.
 */
export const nextAndroidVersionCode = ({ buildTime, previousCode, sequence }) => {
    const build = new Date(buildTime)
    if (Number.isNaN(build.getTime())) throw new Error(`buildTime "${buildTime}" is not a valid date`)
    const year = build.getUTCFullYear()
    if (year > ANDROID_DATE_CEILING_YEAR) {
        throw new Error(`Android versionCode is only defined through ${ANDROID_DATE_CEILING_YEAR}; got ${year}`)
    }

    let seq = sequence
    if (previousCode !== undefined && previousCode !== null) {
        const raw = String(previousCode).trim()
        if (!/^\d{8}$/.test(raw)) throw new Error(`previous versionCode "${raw}" is not yyMMddNN`)
        if (Number(raw) > ANDROID_VERSION_CODE_CEILING) {
            throw new Error(`previous versionCode ${raw} exceeds Android's ceiling ${ANDROID_VERSION_CODE_CEILING}`)
        }
        const prevYear = 2000 + Number(raw.slice(0, 2))
        const prevStamp = Date.UTC(prevYear, Number(raw.slice(2, 4)) - 1, Number(raw.slice(4, 6)))
        const prevDay = new Date(prevStamp)
        if (prevYear > ANDROID_DATE_CEILING_YEAR || prevDay.getUTCFullYear() !== prevYear) {
            throw new Error(`previous versionCode ${raw} is not a real date`)
        }
        const prevSeq = Number(raw.slice(6, 8))
        const buildDayStart = Date.UTC(year, build.getUTCMonth(), build.getUTCDate())
        if (prevStamp > buildDayStart) {
            throw new Error(`previous versionCode ${raw} is dated in the future (backward clock)`)
        }
        if (prevStamp === buildDayStart) {
            if (prevSeq >= 99) {
                throw new Error(`daily build sequence exhausted: ${raw} already used sequence 99`)
            }
            seq = prevSeq + 1
        }
    }
    if (seq === undefined || seq === null) seq = 0
    if (!Number.isInteger(seq) || seq < 0 || seq > 99) {
        throw new Error(`sequence must be an integer in 00..99, got ${seq}`)
    }

    const code =
        (year % 100) * 1_000_000 +
        (build.getUTCMonth() + 1) * 10_000 +
        build.getUTCDate() * 100 +
        seq
    if (code > ANDROID_VERSION_CODE_CEILING) {
        throw new Error(`versionCode ${code} exceeds Android's ceiling ${ANDROID_VERSION_CODE_CEILING}`)
    }
    return code
}

/** MSI/WiX `ProductVersion`: numeric `major.minor.patch.build`, every field inside its grammar. */
export const createMsiVersion = (client, build) => {
    const match = CLEAN_SEMVER.exec(client)
    if (!match) throw new Error(`MSI version requires clean semver, got "${client}"`)
    const fields = match.slice(1).map((field) => Number(field))
    for (const field of fields) {
        if (field > MSI_FIELD_CEILING) throw new Error(`MSI field ${field} exceeds ${MSI_FIELD_CEILING}`)
    }
    if (!Number.isInteger(build) || build < 0 || build > MSI_BUILD_CEILING) {
        throw new Error(`MSI build field must be an integer in 0..${MSI_BUILD_CEILING}, got ${build}`)
    }
    return [...fields, build].join('.')
}

/** deb/rpm native package version. Date+sequence ordering replaces SHA lexical ordering, so
 * packages sort by build time: `client+channel.yyyymmdd.NN.sha`. */
export const createNativePackageVersion = ({ client, channel = 'debug', buildTime, sequence, sha }) => {
    if (!CLEAN_SEMVER.test(client)) throw new Error(`native package version requires clean semver, got "${client}"`)
    if (!Number.isInteger(sequence) || sequence < 1 || sequence > 99) {
        throw new Error(`native package sequence must be an integer in 01..99, got ${sequence}`)
    }
    const date = new Date(buildTime)
    if (Number.isNaN(date.getTime())) throw new Error(`buildTime "${buildTime}" is not a valid date`)
    const stamp = utcDateStamp(date)
    const shortSha = sanitizeSemverBuildId(String(sha ?? '').trim().slice(0, 7))
    return `${client}+${sanitizeSemverBuildId(channel)}.${stamp}.${String(sequence).padStart(2, '0')}.${shortSha}`
}

/** Which component tags a VERSION change produces. A release is described by which components
 * moved - there is deliberately no repository-wide version. */
export const computeChangedReleaseTags = (previous, next) => {
    const result = { clientTag: null, serverTag: null }
    if (previous.client !== next.client) result.clientTag = `client-v${next.client}`
    if (previous.server !== next.server) result.serverTag = `server-v${next.server}`
    return result
}

// ---------------------------------------------------------------------------
// Derived consumers: one table drives both `check` (read-only) and `sync`.
// ---------------------------------------------------------------------------

const parseJsonFile = (text, path) => {
    try {
        return JSON.parse(text)
    } catch (error) {
        throw new Error(`${path}: invalid JSON (${error.message})`)
    }
}

const serializeJson = (value) => `${JSON.stringify(value, null, 2)}\n`

const setPackageJsonVersion = (text, path, version) => {
    const parsed = parseJsonFile(text, path)
    parsed.version = version
    return serializeJson(parsed)
}

const setLockfileVersions = (text, path, version) => {
    const parsed = parseJsonFile(text, path)
    let changed = false
    if (parsed.version !== undefined && parsed.version !== version) {
        parsed.version = version
        changed = true
    }
    const self = parsed.packages?.['']
    if (self && self.version !== undefined && self.version !== version) {
        self.version = version
        changed = true
    }
    if (!changed) return text
    return serializeJson(parsed)
}

/** Replace the `version` key of the `[package]` section of a Cargo manifest. */
const setCargoManifestVersion = (text, version) => {
    const pattern = /(^|\n)\[package\]\n([\s\S]*?)(\n\[)/
    const match = pattern.exec(text)
    if (!match) throw new Error('Cargo manifest has no [package] section')
    const section = match[2].replace(/^version = "[^"]*"\n?/m, `version = "${version}"\n`)
    return text.replace(pattern, (_full, nl, _body, tail) => `${nl}[package]\n${section}${tail}`)
}

const setCargoLockVersion = (text, packageName, version) => {
    const blocks = text.split('\n\n')
    let matched = false
    const rewritten = blocks.map((block) => {
        if (!block.startsWith('[[package]]')) return block
        const name = /^name = "([^"]+)"$/m.exec(block)?.[1]
        if (name !== packageName) return block
        matched = true
        return block.replace(/^version = "[^"]*"$/m, `version = "${version}"`)
    })
    if (!matched) throw new Error(`Cargo.lock has no ${packageName} package`)
    return rewritten.join('\n\n')
}

const ANDROID_FALLBACK_PATTERN = /tauri\.android\.versionName", "([^"]*)"\)/

/** The consumers table. `inspect` returns a drift reason or null; `rewrite` returns the new text. */
const buildConsumers = (version) => {
    const { client, server } = version
    const gradlePath = 'apps/web/src-tauri/gen/android/app/build.gradle.kts'
    return [
        {
            path: 'package.json',
            rewrite: (text) => setPackageJsonVersion(text, 'package.json', client),
        },
        {
            path: 'package-lock.json',
            rewrite: (text) => setLockfileVersions(text, 'package-lock.json', client),
        },
        {
            path: 'apps/web/package.json',
            rewrite: (text) => setPackageJsonVersion(text, 'apps/web/package.json', client),
        },
        {
            path: 'apps/web/package-lock.json',
            rewrite: (text) => setLockfileVersions(text, 'apps/web/package-lock.json', client),
        },
        {
            path: 'apps/web/src-tauri/tauri.conf.json',
            rewrite: (text) => {
                const parsed = parseJsonFile(text, 'apps/web/src-tauri/tauri.conf.json')
                parsed.version = client
                return serializeJson(parsed)
            },
        },
        {
            path: 'apps/web/src-tauri/Cargo.toml',
            rewrite: (text) => setCargoManifestVersion(text, client),
        },
        {
            path: 'crates/kanegrowth-api/Cargo.toml',
            rewrite: (text) => setCargoManifestVersion(text, server),
        },
        {
            path: 'Cargo.lock',
            rewrite: (text) =>
                setCargoLockVersion(setCargoLockVersion(text, 'kanegrowth', client), 'kanegrowth-api', server),
        },
        {
            path: gradlePath,
            rewrite: (text) => {
                if (!ANDROID_FALLBACK_PATTERN.test(text)) {
                    throw new Error(`${gradlePath}: no tauri.android.versionName fallback found`)
                }
                return text.replace(
                    new RegExp(ANDROID_FALLBACK_PATTERN.source),
                    `tauri.android.versionName", "${client}")`,
                )
            },
        },
    ]
}

/** Read-only drift report: one entry per consumer that disagrees with the root record. */
export const computeVersionDrift = (root = REPO_ROOT, record = readVersionRecord(root)) =>
    buildConsumers(record)
        .map(({ path, rewrite }) => {
            const file = join(root, path)
            let current
            try {
                current = readFileSync(file, 'utf8')
            } catch {
                return { path, reason: 'file is missing' }
            }
            let expected
            try {
                expected = rewrite(current)
            } catch (error) {
                return { path, reason: error.message }
            }
            return expected === current ? null : { path, reason: 'derived version is out of date' }
        })
        .filter(Boolean)

/** Derive every consumer from the root record, writing only the drifted files. Idempotent. */
export const applyVersionSync = (root = REPO_ROOT) => {
    const record = readVersionRecord(root)
    const changed = []
    for (const { path, rewrite } of buildConsumers(record)) {
        const file = join(root, path)
        const current = readFileSync(file, 'utf8')
        const expected = rewrite(current)
        if (expected !== current) {
            writeFileSync(file, expected, 'utf8')
            changed.push(path)
        }
    }
    return changed
}

const runCli = () => {
    const [command] = process.argv.slice(2)
    if (command === 'check') {
        const record = readVersionRecord()
        const drift = computeVersionDrift(undefined, record)
        if (drift.length > 0) {
            for (const { path, reason } of drift) {
                console.error(`version drift: ${path} (${reason})`)
            }
            console.error(
                `Run \`npm run version:sync\` after editing VERSION, or edit only VERSION (client=${record.client} server=${record.server} api=${record.api}).`,
            )
            process.exitCode = 1
            return
        }
        return
    }
    if (command === 'sync') {
        const changed = applyVersionSync()
        for (const path of changed) console.log(`synced ${path}`)
        return
    }
    console.error('usage: node scripts/version.mjs [check|sync]')
    process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    runCli()
}
