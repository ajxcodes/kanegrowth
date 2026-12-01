import { inflateSync } from 'node:zlib'

export interface DecodedPng {
    width: number
    height: number
    /** Unfiltered 8-bit RGBA pixels, row-major, `width * height * 4` bytes. */
    data: Buffer
}

export interface PngStats {
    /** Mean RGB over pixels with alpha > 16. */
    meanRgb: [number, number, number]
    /** Fraction of pixels with alpha > 16. */
    opaqueRatio: number
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function paeth(a: number, b: number, c: number): number {
    const p = a + b - c
    const pa = Math.abs(p - a)
    const pb = Math.abs(p - b)
    const pc = Math.abs(p - c)
    if (pa <= pb && pa <= pc) return a
    if (pb <= pc) return b
    return c
}

/** Decode an 8-bit RGBA, non-interlaced PNG without adding a dependency. */
export function decodePng(buffer: Buffer): DecodedPng {
    if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
        throw new Error('not a PNG file')
    }

    let offset = 8
    let width = 0
    let height = 0
    let bitDepth = 0
    let colorType = 0
    let interlace = 0
    const idat: Buffer[] = []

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
        throw new Error(
            `unsupported PNG: bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace}`
        )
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

export function pixelStats({ width, height, data }: DecodedPng): PngStats {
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
        // Majority-opaque coverage: stable across icon downsampling, unlike an alpha > 16 count
        // which balloons at 32x32 because thin strokes pick up antialias fringe.
        opaqueRatio: opaque / (width * height),
    }
}
