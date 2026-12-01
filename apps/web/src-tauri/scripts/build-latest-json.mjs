#!/usr/bin/env node
// Generate the Tauri v2 updater manifest (`latest.json`) from the updater `.sig` files that
// `tauri build` produced for a release. The release workflow runs this after downloading the
// draft release's assets and before verifying/publishing them, so the manifest is deterministic
// and unit-testable instead of being written by `tauri-action`'s concurrent matrix legs.
//
// Platform mapping (Tauri v2 updater artifact names):
//   *aarch64*.app.tar.gz.sig -> darwin-aarch64       + darwin-aarch64-app
//   *x64*.app.tar.gz.sig     -> darwin-x86_64        + darwin-x86_64-app
//   *.AppImage.sig           -> linux-x86_64         + linux-x86_64-appimage
//   *-setup.exe.sig          -> windows-x86_64       + windows-x86_64-nsis
//   *.msi.sig                -> windows-x86_64-msi   (never the primary Windows entry)

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const DEFAULT_REPO = 'ajxcodes/kanegrowth'

export const PRIMARY_PLATFORM_KEYS = [
    'darwin-aarch64',
    'darwin-x86_64',
    'linux-x86_64',
    'windows-x86_64',
]

const SIGNATURE_SUFFIX = '.sig'

/** Which platform keys one updater signature file populates (primary first). */
export function platformKeysFor(assetName) {
    if (/aarch64.*\.app\.tar\.gz$/i.test(assetName)) {
        return ['darwin-aarch64', 'darwin-aarch64-app']
    }
    if (/(?:x64|x86[_-]?64).*\.app\.tar\.gz$/i.test(assetName)) {
        return ['darwin-x86_64', 'darwin-x86_64-app']
    }
    if (/\.AppImage(\.tar\.gz)?$/i.test(assetName)) {
        // Tauri v2 wraps the AppImage updater payload in a `.tar.gz`; accept the plain
        // `.AppImage` spelling too so either bundler output maps to the same platform keys.
        return ['linux-x86_64', 'linux-x86_64-appimage']
    }
    if (/-setup\.exe$/i.test(assetName)) {
        return ['windows-x86_64', 'windows-x86_64-nsis']
    }
    if (/\.msi$/i.test(assetName)) {
        return ['windows-x86_64-msi']
    }
    return []
}

export function downloadUrl(repo, tag, assetName) {
    return `https://github.com/${repo}/releases/download/${tag}/${assetName}`
}

/** Build the manifest object from a directory of release assets. */
export function buildLatestJson({ assetsDir, tag, repo = DEFAULT_REPO, notes = '', pubDate }) {
    if (!existsSync(assetsDir)) {
        throw new Error(`assets directory does not exist: ${assetsDir}`)
    }

    const platforms = {}
    for (const entry of readdirSync(assetsDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith(SIGNATURE_SUFFIX)) continue
        const assetName = entry.name.slice(0, -SIGNATURE_SUFFIX.length)
        const keys = platformKeysFor(assetName)
        if (keys.length === 0) continue
        const signature = readFileSync(join(assetsDir, entry.name), 'utf8').trim()
        for (const key of keys) {
            platforms[key] = {
                signature,
                url: downloadUrl(repo, tag, assetName),
            }
        }
    }

    const missing = PRIMARY_PLATFORM_KEYS.filter((key) => !platforms[key])
    if (missing.length > 0) {
        throw new Error(`missing updater artifact for platform(s): ${missing.join(', ')}`)
    }

    return {
        version: tag.replace(/^v/, ''),
        notes: notes || `KaneGrowth ${tag}`,
        pub_date: pubDate ?? new Date().toISOString(),
        platforms,
    }
}

function parseArgs(argv) {
    const options = {
        assetsDir: null,
        tag: null,
        out: null,
        notes: '',
        repo: DEFAULT_REPO,
        pubDate: undefined,
    }
    const flags = {
        '--assets-dir': 'assetsDir',
        '--tag': 'tag',
        '--out': 'out',
        '--notes': 'notes',
        '--repo': 'repo',
        '--pub-date': 'pubDate',
    }
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index]
        const key = flags[arg]
        if (!key) return { error: `unknown argument: ${arg}` }
        const value = argv[index + 1]
        if (value === undefined) return { error: `missing value for ${arg}` }
        options[key] = value
        index += 1
    }
    for (const required of ['assetsDir', 'tag', 'out']) {
        if (!options[required]) return { error: `--${required.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)} is required` }
    }
    return options
}

export function main(argv = process.argv.slice(2)) {
    const options = parseArgs(argv)
    if (options.error) {
        console.error(`build-latest-json.mjs: ${options.error}`)
        return 2
    }

    let manifest
    try {
        manifest = buildLatestJson(options)
    } catch (error) {
        console.error(`build-latest-json.mjs: ${error.message}`)
        return 1
    }

    const outPath = resolve(process.cwd(), options.out)
    writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`)
    console.log(`Wrote ${outPath} (${Object.keys(manifest.platforms).length} platform key(s))`)
    return 0
}

const isDirectRun =
    process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
if (isDirectRun) {
    process.exitCode = main()
}
