#!/usr/bin/env node
// Run by .github/workflows/release.yml after `tauri-action` produces installers, so the
// published SHA-256 checksums have real content to publish.
//
// The Tauri app is a member of the root Cargo workspace, so `tauri build` writes bundles to the
// repo-root `target/` (not `apps/web/src-tauri/target/`). Bundle lookup therefore honours
// `CARGO_TARGET_DIR` first and otherwise falls back to `<repo-root>/target` and then
// `<src-tauri>/target`, covering both a native build (`target/release/bundle`) and a
// cross-compiled one (`target/<triple>/release/bundle`).
//
// Two modes:
//   * default (target-dir mode) - hash every installer the bundler produced;
//   * `--from-dir <dir>` - hash every regular file in a downloaded release-assets directory,
//     except `SHA256SUMS.txt` itself.
//
// Output lines are `<sha256>  <basename>` sorted by filename, so the file can be verified with
// `sha256sum -c SHA256SUMS.txt` from inside the assets directory.

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const srcTauriDir = resolve(scriptDir, '..')
const repoRoot = resolve(srcTauriDir, '..', '..', '..')

export const CHECKSUM_FILE_NAME = 'SHA256SUMS.txt'
export const INSTALLER_EXTENSIONS = new Set([
    '.msi',
    '.exe',
    '.dmg',
    '.deb',
    '.rpm',
    '.appimage',
])

/** Target directories to scan, in priority order. `CARGO_TARGET_DIR` is an override. */
export function resolveTargetDirs(env = process.env, cwd = process.cwd()) {
    if (env.CARGO_TARGET_DIR) {
        return [resolve(cwd, env.CARGO_TARGET_DIR)].filter((dir) => existsSync(dir))
    }
    return [join(repoRoot, 'target'), join(srcTauriDir, 'target')].filter((dir) => existsSync(dir))
}

/** Every `<target>/release/bundle` and `<target>/<triple>/release/bundle` directory. */
export function findBundleDirs(targetDirs) {
    const dirs = []
    for (const targetDir of targetDirs) {
        if (!existsSync(targetDir)) continue
        const direct = join(targetDir, 'release', 'bundle')
        if (existsSync(direct)) dirs.push(direct)
        for (const entry of readdirSync(targetDir, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue
            const triplePath = join(targetDir, entry.name, 'release', 'bundle')
            if (existsSync(triplePath)) dirs.push(triplePath)
        }
    }
    return dirs
}

function collectFiles(dir, predicate, out = []) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) collectFiles(full, predicate, out)
        else if (entry.isFile() && predicate(entry.name)) out.push(full)
    }
    return out
}

/** Recursively collect installer bundles. */
export function collectInstallers(dir) {
    return collectFiles(dir, (name) => INSTALLER_EXTENSIONS.has(extname(name).toLowerCase()))
}

/** Recursively collect every regular file except `SHA256SUMS.txt`. */
export function collectReleaseAssets(dir) {
    return collectFiles(dir, (name) => name !== CHECKSUM_FILE_NAME)
}

export function sha256File(file) {
    return createHash('sha256').update(readFileSync(file)).digest('hex')
}

/** `<sha256>  <basename>` lines, sorted by filename. */
export function buildChecksumLines(files) {
    return files
        .map((file) => ({ name: basename(file), file }))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(({ name, file }) => `${sha256File(file)}  ${name}`)
}

function parseArgs(argv) {
    const options = { fromDir: null, outPath: null }
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index]
        if (arg === '--from-dir') {
            options.fromDir = argv[index + 1]
            index += 1
        } else if (arg === '--out') {
            options.outPath = argv[index + 1]
            index += 1
        } else {
            return { error: `unknown argument: ${arg}` }
        }
    }
    if (options.fromDir === undefined || options.outPath === undefined) {
        return { error: 'missing value for --from-dir/--out' }
    }
    return options
}

export function main(argv = process.argv.slice(2)) {
    const options = parseArgs(argv)
    if (options.error) {
        console.error(`generate-checksums.mjs: ${options.error}`)
        return 2
    }

    let files
    if (options.fromDir) {
        const dir = resolve(process.cwd(), options.fromDir)
        if (!existsSync(dir) || !statSync(dir).isDirectory()) {
            console.error(`generate-checksums.mjs: --from-dir is not a directory: ${dir}`)
            return 1
        }
        files = collectReleaseAssets(dir)
    } else {
        files = findBundleDirs(resolveTargetDirs()).flatMap((dir) => collectInstallers(dir))
    }

    if (files.length === 0) {
        console.error(
            'generate-checksums.mjs: no installer artifacts found under target/**/release/bundle'
        )
        return 1
    }

    const lines = buildChecksumLines(files)
    const outPath = resolve(process.cwd(), options.outPath ?? join(srcTauriDir, 'checksums.sha256.txt'))
    writeFileSync(outPath, `${lines.join('\n')}\n`)
    console.log(lines.join('\n'))
    console.log(`\nWrote ${files.length} checksum(s) to ${outPath}`)
    return 0
}

const isDirectRun = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
if (isDirectRun) {
    process.exitCode = main()
}
