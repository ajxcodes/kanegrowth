import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import ReceiptAttachments from '../components/ReceiptAttachments'
import type { LocalDb } from '@platform/db/LocalDb'

vi.mock('@lib/appMode', () => ({ isLocalOnlyMode: () => true }))
vi.mock('@platform/offline/useOnlineStatus', () => ({ useOnlineStatus: () => true }))

const putReceiptBlob = vi.fn(async (_input: unknown) => ({ id: 'blob-1' }))
vi.mock('@platform/db/receiptBlobCache', () => ({
    putReceiptBlob: (input: unknown) => putReceiptBlob(input),
    deleteReceiptBlob: vi.fn(async () => {}),
    getReceiptBlob: vi.fn(async () => null),
}))

const enqueue = vi.fn(async (_input: unknown) => {})
vi.mock('@platform/sync/receiptUploadQueue', () => ({
    createReceiptUploadQueue: () => ({
        enqueue: (input: unknown) => enqueue(input),
        listForTransaction: vi.fn(async () => []),
        listPending: vi.fn(async () => []),
        remove: vi.fn(async () => {}),
        flush: vi.fn(async () => {}),
    }),
    createSqliteReceiptUploadStore: () => ({}),
    flushReceiptUploads: vi.fn(async () => {}),
}))

const uploadReceipt = vi.fn()
const attachReceiptToTransaction = vi.fn()
const fetchReceiptBlob = vi.fn(async (_id: string) => new Blob())
vi.mock('../../receiptApi', () => ({
    uploadReceipt: (file: unknown) => uploadReceipt(file),
    attachReceiptToTransaction: (transactionId: string, receiptId: string) =>
        attachReceiptToTransaction(transactionId, receiptId),
    detachReceiptFromTransaction: vi.fn(async () => {}),
    deleteReceipt: vi.fn(async () => {}),
    fetchReceiptBlob: (id: string) => fetchReceiptBlob(id),
    isImageReceipt: () => false,
    isPdfReceipt: () => false,
    RECEIPT_INPUT_ACCEPT: 'image/png',
    validateReceiptFile: () => null,
}))

const tx = {
    exec: vi.fn(async () => {}),
    select: vi.fn(async () => []),
    transaction: vi.fn(),
    close: vi.fn(),
}
const fakeDb: LocalDb = {
    exec: vi.fn(async () => {}),
    select: vi.fn(async () => []),
    transaction: vi.fn(async (fn) => fn(tx)),
    close: vi.fn(),
}
vi.mock('@platform/db/localDbInstance', () => ({
    getLocalDb: vi.fn(async () => fakeDb),
    setLocalDb: vi.fn(),
    resetLocalDbForTests: vi.fn(),
}))

describe('ReceiptAttachments local-only mode', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        putReceiptBlob.mockResolvedValue({ id: 'blob-1' })
    })

    it('stores an attached receipt locally without calling the receipts API', async () => {
        const { container } = render(
            <ReceiptAttachments transactionId="tx-1" receipts={[]} onChange={() => {}} />
        )

        const input = container.querySelector('input[type="file"]') as HTMLInputElement
        expect(input).not.toBeNull()

        const file = new File(['receipt-bytes'], 'receipt.png', { type: 'image/png' })
        fireEvent.change(input, { target: { files: [file] } })

        await waitFor(() => expect(putReceiptBlob).toHaveBeenCalledTimes(1))
        expect(enqueue).toHaveBeenCalledTimes(1)
        expect(uploadReceipt).not.toHaveBeenCalled()
        expect(attachReceiptToTransaction).not.toHaveBeenCalled()
        expect(await screen.findByText(/saved on this device/i)).toBeInTheDocument()
    })
})
