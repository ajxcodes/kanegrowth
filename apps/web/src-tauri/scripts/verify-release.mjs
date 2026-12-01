#!/usr/bin/env node
// Verify a release's assets before the release workflow un-drafts and publishes it.
//
// Checks, in order:
//   1. every installer format the acceptance criteria promise is attached
//      (`.msi`, `.exe`, two `.dmg` - aarch64/arm64 and x64/x86_64, `.deb`, `.rpm`, `.AppImage`);
//   2. `SHA256SUMS.txt` covers every regular asset (except itself) exactly once and every line
//      matches the bytes on disk;
//   3. with `--expect-updaters`, `latest.json` names the four primary platform keys, every URL
//      targets an existing asset on the matching tag, and every signature equals `<asset>.sig`;
//   4. the signing-status file exists and records the macOS, Windows and updater state.
//
// Exits 1 with a precise message on the first failure, and writes one summary line on success.

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const PRIMARY_PLATFORM_KEYS = [
    'darwin-aarch64',
    'darwin-x86_64',
    'linux-x86_64',
    'windows-x86_64',
]

export const CHECKSUM_FILE_NAME = 'SHA256SUMS.txt'

const isFile = (path) => existsSync(path) && statSync(path).isFile()

function listAssets(assetsDir) {
    return readdirSync(assetsDir, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
}

function sha256(file) {
    return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function requireInstaller(assets, predicate, description) {
    if (!assets.some(predicate)) {
        throw new Error(`missing installer format: ${description}`)
    }
}

function verifyInstallers(assets) {
    requireInstaller(assets, (name) => /\.msi$/i.test(name), '.msi')
    requireInstaller(assets, (name) => /\.exe$/i.test(name), '.exe')
    requireInstaller(
        assets,
        (name) => /\.dmg$/i.test(name) && /(aarch64|arm64)/i.test(name),
        '.dmg (aarch64)'
    )
    requireInstaller(
        assets,
        (name) => /\.dmg$/i.test(name) && /(x64|x86[_-]?64)/i.test(name),
        '.dmg (x64)'
    )
    requireInstaller(assets, (name) => /\.deb$/i.test(name), '.deb')
    requireInstaller(assets, (name) => /\.rpm$/i.test(name), '.rpm')
    requireInstaller(assets, (name) => /\.appimage$/i.test(name), '.appimage')
}

function parseChecksums(checksumPath) {
    const lines = readFileSync(checksumPath, 'utf8')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)

    const entries = new Map()
    for (const line of lines) {
        const match = /^([0-9a-f]{64}) {2}(.+)$/i.exec(line)
        if (!match) {
            throw new Error(`malformed checksum line: ${line}`)
        }
        const [, digest, name] = match
        if (entries.has(name)) {
            throw new Error(`duplicate checksum entry: ${name}`)
        }
        entries.set(name, digest.toLowerCase())
    }
    return entries
}

function verifyChecksums(assetsDir, assets, checksumPath) {
    const entries = parseChecksums(checksumPath)

    for (const [name, digest] of entries) {
        const file = join(assetsDir, name)
        if (!isFile(file)) {
            throw new Error(`checksum entry has no matching asset: ${name}`)
        }
        const actual = sha256(file)
        if (actual !== digest) {
            throw new Error(`checksum mismatch for asset: ${name}`)
        }
    }

    for (const name of assets) {
        if (name === CHECKSUM_FILE_NAME) continue
        if (!entries.has(name)) {
            throw new Error(`asset is missing from ${CHECKSUM_FILE_NAME}: ${name}`)
        }
    }
}

function verifyLatestJson({ assetsDir, tag, latestPath, assets }) {
    const manifest = JSON.parse(readFileSync(latestPath, 'utf8'))
    const expectedVersion = tag.replace(/^v/, '')
    if (manifest.version !== expectedVersion) {
        throw new Error(
            `latest.json version ${manifest.version} does not match tag ${tag} (expected ${expectedVersion})`
        )
    }

    const platforms = manifest.platforms ?? {}
    for (const key of PRIMARY_PLATFORM_KEYS) {
        if (!platforms[key]) {
            throw new Error(`latest.json is missing platform key: ${key}`)
        }
    }

    for (const [key, entry] of Object.entries(platforms)) {
        if (!entry || typeof entry.url !== 'string' || typeof entry.signature !== 'string') {
            throw new Error(`latest.json platform ${key} is missing url/signature`)
        }
        const expectedPrefix = `https://github.com/`
        if (!entry.url.startsWith(expectedPrefix) || !entry.url.includes(`/releases/download/${tag}/`)) {
            throw new Error(`latest.json platform ${key} has an unexpected url: ${entry.url}`)
        }
        const assetName = decodeURIComponent(entry.url.split('/').pop())
        if (!assets.includes(assetName)) {
            throw new Error(`latest.json platform ${key} points at a missing asset: ${assetName}`)
        }
        const sigPath = join(assetsDir, `${assetName}.sig`)
        if (!isFile(sigPath)) {
            throw new Error(`latest.json platform ${key} has no signature asset: ${assetName}.sig`)
        }
        const expectedSignature = readFileSync(sigPath, 'utf8').trim()
        if (entry.signature.trim() !== expectedSignature) {
            throw new Error(`latest.json platform ${key} signature does not match ${assetName}.sig`)
        }
    }
}

function verifyStatus(statusPath) {
    const status = readFileSync(statusPath, 'utf8')
    for (const key of ['macos=', 'windows=', 'updater=']) {
        if (!status.includes(key)) {
            throw new Error(`SIGNING-STATUS.txt is missing "${key}"`)
        }
    }
}

export function verifyRelease(options) {
    const assetsDir = resolve(options.assetsDir)
    if (!existsSync(assetsDir) || !statSync(assetsDir).isDirectory()) {
        throw new Error(`assets directory does not exist: ${assetsDir}`)
    }

    const assets = listAssets(assetsDir)
    verifyInstallers(assets)

    const checksumPath = resolve(options.checksums ?? join(assetsDir, CHECKSUM_FILE_NAME))
    if (!isFile(checksumPath)) {
        throw new Error(`checksum file does not exist: ${checksumPath}`)
    }
    verifyChecksums(assetsDir, assets, checksumPath)

    if (options.status) {
        const statusPath = resolve(options.status)
        if (!isFile(statusPath)) {
            throw new Error(`signing-status file does not exist: ${statusPath}`)
        }
        verifyStatus(statusPath)
    }

    if (options.expectUpdaters) {
        const latestPath = resolve(options.latest ?? join(assetsDir, 'latest.json'))
        if (!isFile(latestPath)) {
            throw new Error(`latest.json does not exist: ${latestPath}`)
        }
        verifyLatestJson({ assetsDir, tag: options.tag, latestPath, assets })
    }

    return 'verified installers: msi, exe, dmg (aarch64 + x64), deb, rpm, appimage'
}

function parseArgs(argv) {
    const options = {
        assetsDir: null,
        tag: null,
        latest: null,
        checksums: null,
        status: null,
        expectUpdaters: false,
    }
    const flags = {
        '--assets-dir': 'assetsDir',
        '--tag': 'tag',
        '--latest': 'latest',
        '--checksums': 'checksums',
        '--status': 'status',
    }
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index]
        if (arg === '--expect-updaters') {
            options.expectUpdaters = true
            continue
        }
        const key = flags[arg]
        if (!key) return { error: `unknown argument: ${arg}` }
        const value = argv[index + 1]
        if (value === undefined) return { error: `missing value for ${arg}` }
        options[key] = value
        index += 1
    }
    if (!options.assetsDir) return { error: '--assets-dir is required' }
    if (!options.tag) return { error: '--tag is required' }
    return options
}

export function main(argv = process.argv.slice(2)) {
    const options = parseArgs(argv)
    if (options.error) {
        console.error(`verify-release.mjs: ${options.error}`)
        return 2
    }

    try {
        const summary = verifyRelease(options)
        console.log(`verify-release: OK ${options.tag} - ${summary}`)
        return 0
    } catch (error) {
        console.error(`verify-release.mjs: ${error.message}`)
        return 1
    }
}

const isDirectRun = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
if (isDirectRun) {
    process.exitCode = main()
}
