import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { KaneGrowthBackupPayload } from '@domain/backup'
import type { BackupEntityCounts } from '@lib/types/api'

const sealEncryptedBackupMock = vi.fn()
const openEncryptedBackupMock = vi.fn()
vi.mock('@platform/security/encryptedBackup', () => ({
  MIN_BACKUP_PASSPHRASE_LENGTH: 8,
  ENCRYPTED_BACKUP_ACCEPT: '.kgbackup,application/json',
  sealEncryptedBackup: (...args: unknown[]) => sealEncryptedBackupMock(...args),
  openEncryptedBackup: (...args: unknown[]) => openEncryptedBackupMock(...args),
}))

const exportLocalBackupMock = vi.fn()
const previewLocalRestoreMock = vi.fn()
const restoreLocalBackupMock = vi.fn()
vi.mock('@domain/backup', () => ({
  exportLocalBackup: (...args: unknown[]) => exportLocalBackupMock(...args),
  previewLocalRestore: (...args: unknown[]) => previewLocalRestoreMock(...args),
  restoreLocalBackup: (...args: unknown[]) => restoreLocalBackupMock(...args),
}))

const getLocalDbMock = vi.fn()
vi.mock('@platform/db/localDbInstance', () => ({
  getLocalDb: (...args: unknown[]) => getLocalDbMock(...args),
}))

const saveExportedFileMock = vi.fn()
vi.mock('@platform/desktop/downloadExport', () => ({
  saveExportedFile: (...args: unknown[]) => saveExportedFileMock(...args),
}))

const toastSuccessMock = vi.fn()
vi.mock('react-hot-toast', () => ({
  default: { success: (...args: unknown[]) => toastSuccessMock(...args), error: vi.fn() },
}))

const { default: EncryptedBackupSettings } = await import(
  '../EncryptedBackupSettings'
)

const counts: BackupEntityCounts = {
  accounts: 1,
  categories: 1,
  tags: 0,
  budgets: 0,
  savingsGoals: 0,
  savingsGoalContributions: 0,
  recurringRules: 0,
  categorizationRules: 0,
  transactionTemplates: 0,
  transactions: 3,
  receipts: 0,
}

const payload: KaneGrowthBackupPayload = {
  version: 1,
  exportedAt: '2026-12-01T00:00:00.000Z',
  scope: { workspaceId: null },
  counts,
  accounts: [],
  categories: [],
  tags: [],
  budgets: [],
  savingsGoals: [],
  savingsGoalContributions: [],
  recurringRules: [],
  categorizationRules: [],
  transactionTemplates: [],
  transactions: [],
  receipts: [],
}

describe('EncryptedBackupSettings', () => {
  const sealEncryptedBackup = sealEncryptedBackupMock

  beforeEach(() => {
    sealEncryptedBackupMock.mockReset().mockResolvedValue('{"format":"kanegrowth-encrypted-backup"}')
    openEncryptedBackupMock.mockReset().mockResolvedValue(payload)
    exportLocalBackupMock.mockReset().mockResolvedValue(payload)
    previewLocalRestoreMock.mockReset().mockReturnValue({
      valid: true,
      version: 1,
      exportedAt: payload.exportedAt,
      sourceScope: { workspaceId: null },
      targetScope: { workspaceId: null },
      counts,
      warnings: [],
      errors: [],
    })
    restoreLocalBackupMock.mockReset().mockResolvedValue({ created: counts, idMapping: {} })
    getLocalDbMock.mockReset().mockResolvedValue({})
    saveExportedFileMock.mockReset().mockResolvedValue(true)
    toastSuccessMock.mockReset()
  })

  it('exports an encrypted backup and restores it into a fresh store', async () => {
    const user = userEvent.setup()
    render(<EncryptedBackupSettings workspaceId={null} userId="user-1" />)

    await user.type(screen.getByLabelText('Passphrase'), 'correct horse')
    await user.type(screen.getByLabelText('Confirm passphrase'), 'correct horse')
    await user.click(screen.getByRole('button', { name: /export encrypted backup/i }))

    await waitFor(() => expect(sealEncryptedBackup).toHaveBeenCalled())
    expect(exportLocalBackupMock).toHaveBeenCalledWith({}, { workspaceId: null })
    expect(saveExportedFileMock).toHaveBeenCalled()

    const file = new File(['{"format":"kanegrowth-encrypted-backup"}'], 'backup.kgbackup', {
      type: 'application/json',
    })
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    await user.upload(fileInput, file)
    await user.type(screen.getByLabelText('Backup passphrase'), 'correct horse')
    await user.click(screen.getByRole('button', { name: /decrypt/i }))

    await waitFor(() => expect(screen.getByText('This backup contains')).toBeInTheDocument())
    expect(screen.getByText('Transactions')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
    expect(restoreLocalBackupMock).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: /confirm restore/i }))

    await waitFor(() =>
      expect(restoreLocalBackupMock).toHaveBeenCalledWith(
        {},
        payload,
        { userId: 'user-1', targetWorkspaceId: null }
      )
    )
  })

  it('shows the auth error verbatim when the passphrase is wrong', async () => {
    openEncryptedBackupMock.mockRejectedValue(
      new Error('Incorrect passphrase, or the backup file has been tampered with')
    )
    const user = userEvent.setup()
    render(<EncryptedBackupSettings workspaceId={null} />)

    const file = new File(['nope'], 'backup.kgbackup', { type: 'application/json' })
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    await user.upload(fileInput, file)
    await user.type(screen.getByLabelText('Backup passphrase'), 'wrong-pass')
    await user.click(screen.getByRole('button', { name: /decrypt/i }))

    expect(
      await screen.findByText(/Incorrect passphrase, or the backup file has been tampered with/i)
    ).toBeInTheDocument()
    expect(restoreLocalBackupMock).not.toHaveBeenCalled()
  })
})
