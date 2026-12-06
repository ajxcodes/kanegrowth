#!/usr/bin/env node
// Verify a release's assets before the release workflow un-drafts and publishes it.
//
// Checks, in order:
//   1. every installer format the acceptance criteria promise is attached
//      (`.msi`, `.exe`, two `.dmg` - aarch64/arm64 and x64/x86_64, `.deb`, `.rpm`, `.AppImage`);
//   2. `SHA256SUMS.txt` covers every regular asset (except itself) exactly once and every line
//      matches the bytes on disk;
//   3. the signing-status file exists and records the macOS, Windows, Linux, updater, Android
//      and iOS state, with a reason for every unsigned/unavailable/preview-signed value;
//   4. the mobile asset rules hold: an AAB is rejected, and `--require-android`,
//      `--require-android-signed` and `--require-ipa` demand the matching APK/IPA and status line;
//   5. the Linux signature rules hold: a `linux=signed` status (or `--require-linux-signed`)
//      demands a detached `.asc` for every Linux package, the checksum signature and the
//      published public key, and a stray package signature with an unsigned status is an error;
//   6. with `--expect-updaters`, `latest.json` names the four primary platform keys, every URL
//      targets an existing asset on the matching tag, and every signature equals `<asset>.sig`.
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

export const CHECKSUM_SIGNATURE_NAME = `${CHECKSUM_FILE_NAME}.asc`

export const LINUX_PUBLIC_KEY_NAME = 'KaneGrowth-linux-release-key.asc'

export const STATUS_COMPONENTS = [
    'macos=',
    'windows=',
    'linux=',
    'updater=',
    'android=',
    'ios=',
]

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
        if (name === CHECKSUM_FILE_NAME || name === CHECKSUM_SIGNATURE_NAME) continue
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

function parseStatus(statusText) {
    const values = new Map()
    for (const line of statusText.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (trimmed === '') continue
        const index = trimmed.indexOf('=')
        if (index === -1) {
            throw new Error(`SIGNING-STATUS.txt has a malformed line: ${trimmed}`)
        }
        const key = trimmed.slice(0, index).trim()
        const value = trimmed.slice(index + 1).trim()
        if (values.has(key)) {
            throw new Error(`SIGNING-STATUS.txt has a duplicate "${key}=" line`)
        }
        values.set(key, value)
    }
    return values
}

function verifyStatus(statusText) {
    const values = parseStatus(statusText)
    for (const component of STATUS_COMPONENTS) {
        if (!values.has(component.slice(0, -1))) {
            throw new Error(`SIGNING-STATUS.txt is missing "${component}"`)
        }
    }
    for (const [key, value] of values) {
        if (/^(unsigned|unavailable|preview-signed)\b/.test(value) && !value.includes('reason=')) {
            throw new Error(`SIGNING-STATUS.txt "${key}=${value}" is missing reason=`)
        }
    }
}

const hasAsset = (assets, pattern) => assets.some((name) => pattern.test(name))

/**
 * Mobile-asset rules, independent of the desktop installer matrix:
 *   - an `.aab` is a CI artifact and never a release asset;
 *   - `--require-android` demands an APK, `--require-android-signed` also an `android=signed`;
 *   - `--require-ipa` demands an IPA and an `ios=adhoc` claim;
 *   - an IPA and `ios=unavailable`/`ios=testflight` never coexist (a TestFlight build is not a
 *     sideloadable asset), and an `ios=adhoc` claim with no IPA is a lie.
 */
function verifyMobileAssets({ assets, statusText, options }) {
    if (hasAsset(assets, /\.aab$/i)) {
        throw new Error('the AAB is a CI artifact and must not be a release asset')
    }

    const status = statusText ? parseStatus(statusText) : null
    const androidValue = status?.get('android') ?? ''
    const iosValue = status?.get('ios') ?? ''
    const hasApk = hasAsset(assets, /\.apk$/i)
    const hasIpa = hasAsset(assets, /\.ipa$/i)

    if (options.requireAndroidSigned && !hasApk) {
        throw new Error('missing mobile asset: .apk (--require-android-signed)')
    }
    if (options.requireAndroid && !hasApk) {
        throw new Error('missing mobile asset: .apk (--require-android)')
    }
    if (options.requireAndroidSigned && !/^signed\b/.test(androidValue)) {
        throw new Error(
            `SIGNING-STATUS.txt records android=${androidValue} but --require-android-signed demands android=signed`
        )
    }

    if (options.requireIpa && !hasIpa) {
        throw new Error('missing mobile asset: .ipa (--require-ipa)')
    }
    if (options.requireIpa && !/^adhoc\b/.test(iosValue)) {
        throw new Error(
            `SIGNING-STATUS.txt records ios=${iosValue} but --require-ipa demands ios=adhoc`
        )
    }

    if (hasIpa && /^(unavailable|testflight)\b/.test(iosValue)) {
        throw new Error(
            `an .ipa asset is attached but SIGNING-STATUS.txt records ios=${iosValue}; no unsigned or TestFlight IPA may be a release asset`
        )
    }
    if (/^adhoc\b/.test(iosValue) && !hasIpa) {
        throw new Error('SIGNING-STATUS.txt claims ios=adhoc but no .ipa asset is attached')
    }
}

const LINUX_PACKAGE_PATTERN = /\.(deb|rpm|appimage)$/i

/**
 * Linux GPG signature rules:
 *   - `--require-linux-signed` demands a `linux=signed` status;
 *   - a `linux=signed` status requires a detached `.asc` for every Linux package, the checksum
 *     signature and the published public key;
 *   - a package `.asc` with an unsigned status is a lie and is rejected.
 */
function verifyLinuxSignatures({ assets, statusText, options }) {
    const status = statusText ? parseStatus(statusText) : null
    const linuxValue = status?.get('linux') ?? ''
    const signed = /^signed\b/.test(linuxValue)

    if (options.requireLinuxSigned && !signed) {
        throw new Error(
            `SIGNING-STATUS.txt records linux=${linuxValue || 'missing'} but --require-linux-signed demands linux=signed`
        )
    }

    if (!signed) {
        const stray = assets.find((name) => LINUX_PACKAGE_PATTERN.test(name.replace(/\.asc$/i, '')) && /\.asc$/i.test(name))
        if (stray) {
            throw new Error(
                `a Linux signature (${stray}) is attached but SIGNING-STATUS.txt records linux=${linuxValue || 'missing'}`
            )
        }
        return
    }

    const missing = assets
        .filter((asset) => LINUX_PACKAGE_PATTERN.test(asset))
        .map((name) => `${name}.asc`)
        .filter((name) => !assets.includes(name))
    if (missing.length > 0) {
        throw new Error(`missing Linux signature(s): ${missing.join(', ')}`)
    }
    if (!assets.includes(CHECKSUM_SIGNATURE_NAME)) {
        throw new Error(`missing Linux checksum signature: ${CHECKSUM_SIGNATURE_NAME}`)
    }
    if (!assets.includes(LINUX_PUBLIC_KEY_NAME)) {
        throw new Error(`missing Linux release public key: ${LINUX_PUBLIC_KEY_NAME}`)
    }
}


export function verifyRelease(options) {
    const assetsDir = resolve(options.assetsDir)
    if (!existsSync(assetsDir) || !statSync(assetsDir).isDirectory()) {
        throw new Error(`assets directory does not exist: ${assetsDir}`)
    }

    const assets = listAssets(assetsDir)

    let statusText = null
    if (options.status) {
        const statusPath = resolve(options.status)
        if (!isFile(statusPath)) {
            throw new Error(`signing-status file does not exist: ${statusPath}`)
        }
        statusText = readFileSync(statusPath, 'utf8')
        verifyStatus(statusText)
    }

    verifyInstallers(assets)
    verifyMobileAssets({ assets, statusText, options })
    verifyLinuxSignatures({ assets, statusText, options })

    const checksumPath = resolve(options.checksums ?? join(assetsDir, CHECKSUM_FILE_NAME))
    if (!isFile(checksumPath)) {
        throw new Error(`checksum file does not exist: ${checksumPath}`)
    }
    verifyChecksums(assetsDir, assets, checksumPath)

    if (options.expectUpdaters) {
        const latestPath = resolve(options.latest ?? join(assetsDir, 'latest.json'))
        if (!isFile(latestPath)) {
            throw new Error(`latest.json does not exist: ${latestPath}`)
        }
        verifyLatestJson({ assetsDir, tag: options.tag, latestPath, assets })
    }

    const formats = ['msi', 'exe', 'dmg (aarch64 + x64)', 'deb', 'rpm', 'appimage']
    if (options.requireAndroid) formats.push('apk')
    if (options.requireAndroidSigned) formats.push('signed apk')
    if (options.requireIpa) formats.push('ipa')
    return `verified installers: ${formats.join(', ')}`
}

function parseArgs(argv) {
    const options = {
        assetsDir: null,
        tag: null,
        latest: null,
        checksums: null,
        status: null,
        expectUpdaters: false,
        requireAndroid: false,
        requireAndroidSigned: false,
        requireIpa: false,
        requireLinuxSigned: false,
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
        if (arg === '--require-android') {
            options.requireAndroid = true
            continue
        }
        if (arg === '--require-android-signed') {
            options.requireAndroidSigned = true
            continue
        }
        if (arg === '--require-ipa') {
            options.requireIpa = true
            continue
        }
        if (arg === '--require-linux-signed') {
            options.requireLinuxSigned = true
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
