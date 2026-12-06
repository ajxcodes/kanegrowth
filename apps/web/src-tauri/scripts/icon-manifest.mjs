#!/usr/bin/env node
// Decode the committed bundle icons and write `apps/web/src-tauri/icons/icon-manifest.json`.
//
// `bundleIcons.test.ts` reads the manifest and re-computes every value, so the icons cannot drift
// away from the gold/green source logo without failing the suite. Run with `--write` after
// regenerating the bundle icons (`pnpm --filter kanegrowth-web run tauri:icon`); the test never writes.
//
// Only 8-bit RGBA, non-interlaced PNGs are supported - which is what Tauri's icon pipeline emits
// for this project. Everything else (`.icns`, `.ico`) is pinned by file hash only.

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const srcTauriDir = resolve(scriptDir, '..')
const repoRoot = resolve(srcTauriDir, '..', '..', '..')
const sourceLogoPath = join(repoRoot, 'apps/web/public/icons/kanegrowth_logo_gold_green_transparent.png')
const iconsDir = join(srcTauriDir, 'icons')
const manifestPath = join(iconsDir, 'icon-manifest.json')

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export function sha256(buffer) {
    return createHash('sha256').update(buffer).digest('hex')
}

function paeth(a, b, c) {
    const p = a + b - c
    const pa = Math.abs(p - a)
    const pb = Math.abs(p - b)
    const pc = Math.abs(p - c)
    if (pa <= pb && pa <= pc) return a
    if (pb <= pc) return b
    return c
}

/** Decode an 8-bit RGBA, non-interlaced PNG into `{ width, height, data }`. */
export function decodePng(buffer) {
    if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
        throw new Error('not a PNG file')
    }

    let offset = 8
    let width = 0
    let height = 0
    let bitDepth = 0
    let colorType = 0
    let interlace = 0
    const idat = []

    while (offset < buffer.length) {
        const length = buffer.readUInt32BE(offset)
        const type = buffer.toString('ascii', offset + 4, offset + 8)
        const data = buffer.subarray(offset + 8, offset + 8 + length)
        offset += 12 + length

        if (type === 'IHDR') {
            width = data.readUInt32BE(0)
            height = data.readUInt32BE(4)
            bitDepth = data[8]
            colorType = data[9]
            interlace = data[12]
        } else if (type === 'IDAT') {
            idat.push(data)
        } else if (type === 'IEND') {
            break
        }
    }

    if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
        throw new Error(`unsupported PNG: bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace}`)
    }

    const raw = inflateSync(Buffer.concat(idat))
    const stride = width * 4
    const data = Buffer.alloc(stride * height)

    for (let y = 0; y < height; y += 1) {
        const filter = raw[y * (stride + 1)]
        const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
        const out = data.subarray(y * stride, (y + 1) * stride)
        const prev = y === 0 ? null : data.subarray((y - 1) * stride, y * stride)

        for (let x = 0; x < stride; x += 1) {
            const left = x >= 4 ? out[x - 4] : 0
            const up = prev ? prev[x] : 0
            const upLeft = prev && x >= 4 ? prev[x - 4] : 0
            let value = row[x]
            if (filter === 1) value += left
            else if (filter === 2) value += up
            else if (filter === 3) value += Math.floor((left + up) / 2)
            else if (filter === 4) value += paeth(left, up, upLeft)
            else if (filter !== 0) throw new Error(`unsupported PNG filter: ${filter}`)
            out[x] = value & 0xff
        }
    }

    return { width, height, data }
}

/** Mean RGB of pixels with alpha > 16 and the ratio of majority-opaque pixels. */
export function pixelStats({ width, height, data }) {
    let count = 0
    let opaque = 0
    let r = 0
    let g = 0
    let b = 0
    for (let index = 0; index < data.length; index += 4) {
        if (data[index + 3] <= 16) continue
        count += 1
        if (data[index + 3] > 128) opaque += 1
        r += data[index]
        g += data[index + 1]
        b += data[index + 2]
    }
    return {
        meanRgb: count === 0 ? [0, 0, 0] : [r / count, g / count, b / count],
        // Coverage of pixels that are more opaque than transparent. A plain alpha > 16 count is
        // dominated by antialias fringe at small icon sizes, so it is not a stable palette check.
        opaqueRatio: opaque / (width * height),
    }
}

function describePng(file) {
    const buffer = readFileSync(file)
    const decoded = decodePng(buffer)
    const stats = pixelStats(decoded)
    return {
        fileSha256: sha256(buffer),
        width: decoded.width,
        height: decoded.height,
        rawRgbaSha256: sha256(decoded.data),
        meanRgb: stats.meanRgb.map((value) => Math.round(value)),
        opaqueRatio: Number(stats.opaqueRatio.toFixed(6)),
    }
}

export function buildManifest(tauriConfig) {
    const icons = tauriConfig.bundle?.icon ?? []
    const entries = new Set([...icons, 'icons/icon.png'])

    const manifestIcons = {}
    for (const entry of [...entries].sort()) {
        const file = join(srcTauriDir, entry)
        if (!existsSync(file)) {
            throw new Error(`bundle icon does not exist: ${entry}`)
        }
        manifestIcons[entry] = entry.toLowerCase().endsWith('.png')
            ? describePng(file)
            : { fileSha256: sha256(readFileSync(file)) }
    }

    return {
        sourcePath: relative(repoRoot, sourceLogoPath).replace(/\\/g, '/'),
        sourceSha256: sha256(readFileSync(sourceLogoPath)),
        icons: manifestIcons,
    }
}

export function main(argv = process.argv.slice(2)) {
    const config = JSON.parse(readFileSync(join(srcTauriDir, 'tauri.conf.json'), 'utf8'))
    const manifest = buildManifest(config)

    if (argv.includes('--write')) {
        writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
        console.log(`Wrote ${manifestPath}`)
    } else {
        console.log(JSON.stringify(manifest, null, 2))
    }
    return 0
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
    process.exitCode = main()
}
