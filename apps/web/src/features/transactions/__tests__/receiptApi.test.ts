import { describe, expect, it } from 'vitest'

import { RECEIPT_INPUT_ACCEPT, validateReceiptFile } from '../receiptApi'

/**
 * Issue #25 (TR-8, TR-9): one shared MIME allow-list governs the accept filter and the client-side
 * validation, so a PDF (not just an image) is a first-class receipt.
 */
const fileOf = (name: string, type: string, size = 1024): File => {
    const file = new File([], name, { type })
    // `File` size is derived from its parts; pin it so the limit cases need no 5 MiB allocation.
    Object.defineProperty(file, 'size', { value: size })
    return file
}

describe('receiptApi.validateReceiptFile', () => {
    it('accepts every allow-listed mime type under the 5 MB limit', () => {
        const pdfFile = fileOf('invoice.pdf', 'application/pdf', 1024)
        const pngFile = fileOf('receipt.png', 'image/png', 1024)
        const jpegFile = fileOf('receipt.jpg', 'image/jpeg', 1024)
        const webpFile = fileOf('receipt.webp', 'image/webp', 1024)

        expect(validateReceiptFile(pdfFile)).toBeNull();
        expect(validateReceiptFile(pngFile)).toBeNull();
        expect(validateReceiptFile(jpegFile)).toBeNull();
        expect(validateReceiptFile(webpFile)).toBeNull()
    })

    it('accepts a file exactly at the 5 MB limit', () => {
        expect(validateReceiptFile(fileOf('exact.pdf', 'application/pdf', 5 * 1024 * 1024))).toBeNull()
    })

    it('rejects a disallowed mime type and an oversize file', () => {
        const gifFile = fileOf('receipt.gif', 'image/gif')
        const oversizePdf = fileOf('huge.pdf', 'application/pdf', 5 * 1024 * 1024 + 1)

        expect(validateReceiptFile(gifFile)).toBe('Receipt must be a JPEG, PNG, WebP image, or PDF');
        expect(validateReceiptFile(oversizePdf)).toBe('Receipt file exceeds the 5 MB size limit');
    })

    it('exposes the same allow-list to the file input', () => {
        expect(RECEIPT_INPUT_ACCEPT.split(',')).toEqual([
            'image/jpeg',
            'image/png',
            'image/webp',
            'application/pdf',
        ])
    })
})
