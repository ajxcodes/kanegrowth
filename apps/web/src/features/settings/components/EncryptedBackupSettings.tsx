import React, { useContext, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { IoLockClosedOutline, IoLockOpenOutline } from 'react-icons/io5'
import { WorkspaceContext } from '@/app/providers/WorkspaceContext'
import type { BackupEntityCounts, BackupRestoreResult } from '@lib/types/api'
import { getApiErrorMessage } from '@lib/apiError'
import { LOCAL_USER_ID } from '@lib/localProfile'
import {
  exportLocalBackup,
  previewLocalRestore,
  restoreLocalBackup,
  type KaneGrowthBackupPayload,
} from '@domain/backup'
import { getLocalDb } from '@platform/db/localDbInstance'
import { saveExportedFile } from '@platform/desktop/downloadExport'
import {
  MIN_BACKUP_PASSPHRASE_LENGTH,
  openEncryptedBackup,
  sealEncryptedBackup,
} from '@platform/security/encryptedBackup'

export const ENCRYPTED_BACKUP_ACCEPT = '.kgbackup,application/json'

const countLabels: { key: keyof BackupEntityCounts; label: string }[] = [
  { key: 'accounts', label: 'Accounts' },
  { key: 'categories', label: 'Categories' },
  { key: 'tags', label: 'Tags' },
  { key: 'budgets', label: 'Budgets' },
  { key: 'savingsGoals', label: 'Savings goals' },
  { key: 'savingsGoalContributions', label: 'Goal contributions' },
  { key: 'recurringRules', label: 'Recurring rules' },
  { key: 'categorizationRules', label: 'Categorization rules' },
  { key: 'transactionTemplates', label: 'Templates' },
  { key: 'transactions', label: 'Transactions' },
  { key: 'receipts', label: 'Receipts' },
]

const CountGrid: React.FC<{ counts: BackupEntityCounts }> = ({ counts }) => (
  <dl className="grid grid-cols-2 gap-2 text-sm">
    {countLabels.map(({ key, label }) =>
      counts[key] > 0 ? (
        <div key={key} className="flex justify-between gap-2 rounded-lg bg-bg-secondary px-3 py-2">
          <dt className="text-text-muted">{label}</dt>
          <dd className="font-medium text-text-primary">{counts[key]}</dd>
        </div>
      ) : null
    )}
  </dl>
)

export interface EncryptedBackupSettingsProps {
  /** Hide the export half (used by the fresh-install restore on the lock setup screen). */
  restoreOnly?: boolean
  workspaceId?: string | null
  userId?: string
  /** Overrides the restore target based on the decrypted payload's own scope. */
  resolveTargetWorkspaceId?: (payload: KaneGrowthBackupPayload) => string | null
  onRestored?: (result: BackupRestoreResult) => void
}

/**
 * Issue #43: passphrase-encrypted `.kgbackup` export/import. The envelope is PBKDF2-SHA256
 * (600k) + AES-256-GCM over the existing `KaneGrowthBackupPayload`, so it restores on a fresh
 * install and doubles as the standalone → account migration path.
 */
const EncryptedBackupSettings: React.FC<EncryptedBackupSettingsProps> = ({
  restoreOnly = false,
  workspaceId,
  userId = LOCAL_USER_ID,
  resolveTargetWorkspaceId,
  onRestored,
}) => {
  const workspace = useContext(WorkspaceContext)
  const targetWorkspaceId = workspaceId !== undefined ? workspaceId : (workspace?.activeWorkspaceId ?? null)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const [passphrase, setPassphrase] = useState('')
  const [confirmPassphrase, setConfirmPassphrase] = useState('')
  const [exporting, setExporting] = useState(false)

  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [importPassphrase, setImportPassphrase] = useState('')
  const [opened, setOpened] = useState<KaneGrowthBackupPayload | null>(null)
  const [previewCounts, setPreviewCounts] = useState<BackupEntityCounts | null>(null)
  const [restoring, setRestoring] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const passphraseError =
    passphrase.length > 0 && passphrase.length < MIN_BACKUP_PASSPHRASE_LENGTH
      ? `Passphrase must be at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters`
      : confirmPassphrase.length > 0 && passphrase !== confirmPassphrase
        ? 'Passphrases do not match'
        : null

  const handleExport = async () => {
    if (passphraseError || passphrase.length < MIN_BACKUP_PASSPHRASE_LENGTH) return
    setExporting(true)
    setError(null)
    try {
      const db = await getLocalDb()
      const payload = await exportLocalBackup(db, { workspaceId: targetWorkspaceId })
      const sealed = await sealEncryptedBackup(payload, passphrase)
      const scope = payload.scope.workspaceId ? 'workspace' : 'personal'
      const filename = `kanegrowth-backup-${scope}-${payload.exportedAt.slice(0, 10)}.kgbackup`
      await saveExportedFile(new Blob([sealed], { type: 'application/json' }), filename)
      toast.success('Encrypted backup downloaded')
      setPassphrase('')
      setConfirmPassphrase('')
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to export encrypted backup'))
    } finally {
      setExporting(false)
    }
  }

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setSelectedFile(event.target.files?.[0] ?? null)
    setOpened(null)
    setPreviewCounts(null)
    setError(null)
  }

  const handlePreview = async () => {
    if (!selectedFile) {
      setError('Choose an encrypted backup file first')
      return
    }
    setError(null)
    try {
      const db = await getLocalDb()
      const text = await selectedFile.text()
      const payload = await openEncryptedBackup(text, importPassphrase)
      const target = resolveTargetWorkspaceId
        ? resolveTargetWorkspaceId(payload)
        : targetWorkspaceId
      const preview = previewLocalRestore(db, payload, target)
      if (!preview.valid) {
        setError(preview.errors[0] ?? 'Backup could not be restored')
        return
      }
      setOpened(payload)
      setPreviewCounts(preview.counts)
    } catch (err) {
      setOpened(null)
      setPreviewCounts(null)
      setError(getApiErrorMessage(err, 'Failed to open encrypted backup'))
    }
  }

  const handleRestore = async () => {
    if (!opened) return
    setRestoring(true)
    setError(null)
    try {
      const db = await getLocalDb()
      const target = resolveTargetWorkspaceId
        ? resolveTargetWorkspaceId(opened)
        : targetWorkspaceId
      const result = await restoreLocalBackup(db, opened, { userId, targetWorkspaceId: target })
      const totalCreated = Object.values(result.created).reduce((sum, count) => sum + count, 0)
      toast.success(`Encrypted backup restored — ${totalCreated} records created`)
      setSelectedFile(null)
      setOpened(null)
      setPreviewCounts(null)
      setImportPassphrase('')
      if (fileInputRef.current) fileInputRef.current.value = ''
      onRestored?.(result)
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to restore encrypted backup'))
    } finally {
      setRestoring(false)
    }
  }

  return (
    <div>
      <p className="section-label mb-3">Encrypted backup</p>
      <p className="text-sm text-text-muted mb-4">
        Export a passphrase-encrypted <code>.kgbackup</code> file, or restore one on this device.
        The file is authenticated, so a wrong passphrase or a tampered file is rejected. This is the
        safest way to move standalone local data into an account.
      </p>

      {error && (
        <p className="mb-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      {!restoreOnly && (
        <div className="rounded-lg border border-border-subtle p-4 space-y-3">
          <p className="text-sm font-medium text-text-primary">Export encrypted backup</p>
          <label className="block text-sm text-text-secondary">
            Passphrase
            <input
              type="password"
              autoComplete="new-password"
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
              className="mt-2 w-full rounded-lg border border-border-subtle bg-bg-secondary px-3 py-2 text-sm text-text-primary focus:border-accent/40 focus:outline-none"
            />
          </label>
          <label className="block text-sm text-text-secondary">
            Confirm passphrase
            <input
              type="password"
              autoComplete="new-password"
              value={confirmPassphrase}
              onChange={(event) => setConfirmPassphrase(event.target.value)}
              className="mt-2 w-full rounded-lg border border-border-subtle bg-bg-secondary px-3 py-2 text-sm text-text-primary focus:border-accent/40 focus:outline-none"
            />
          </label>
          {passphraseError && <p className="text-xs text-destructive">{passphraseError}</p>}
          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={
              exporting ||
              Boolean(passphraseError) ||
              passphrase.length < MIN_BACKUP_PASSPHRASE_LENGTH ||
              passphrase !== confirmPassphrase
            }
            className="inline-flex items-center gap-2 rounded-lg border border-border-subtle px-3 py-2 text-sm font-medium text-text-primary hover:border-accent/40 hover:bg-accent-subtle disabled:opacity-50"
          >
            <IoLockClosedOutline size={16} />
            {exporting ? 'Encrypting…' : 'Export encrypted backup'}
          </button>
        </div>
      )}

      <div className={`rounded-lg border border-border-subtle p-4 space-y-3 ${restoreOnly ? '' : 'mt-3'}`}>
        <p className="text-sm font-medium text-text-primary">Restore encrypted backup</p>
        <input
          ref={fileInputRef}
          type="file"
          accept={ENCRYPTED_BACKUP_ACCEPT}
          onChange={handleFileChange}
          disabled={restoring}
          className="block w-full text-sm text-text-muted file:mr-3 file:rounded-lg file:border-0 file:bg-accent-subtle file:px-3 file:py-2 file:text-sm file:font-medium file:text-accent hover:file:bg-accent/20"
        />
        {selectedFile && <p className="text-xs text-text-quiet truncate">{selectedFile.name}</p>}
        <label className="block text-sm text-text-secondary">
          Backup passphrase
          <input
            type="password"
            autoComplete="off"
            value={importPassphrase}
            onChange={(event) => setImportPassphrase(event.target.value)}
            className="mt-2 w-full rounded-lg border border-border-subtle bg-bg-secondary px-3 py-2 text-sm text-text-primary focus:border-accent/40 focus:outline-none"
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void handlePreview()}
            disabled={!selectedFile || importPassphrase.length === 0 || restoring}
            className="inline-flex items-center gap-2 rounded-lg border border-border-subtle px-3 py-2 text-sm font-medium text-text-primary hover:border-accent/40 disabled:opacity-50"
          >
            <IoLockOpenOutline size={16} />
            Decrypt &amp; preview
          </button>
          <button
            type="button"
            onClick={() => void handleRestore()}
            disabled={!opened || restoring}
            className="inline-flex items-center gap-2 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-white hover:bg-accent/90 disabled:opacity-50"
          >
            {restoring ? 'Restoring…' : 'Confirm restore'}
          </button>
        </div>

        {previewCounts && (
          <div className="space-y-3 border-t border-border-subtle pt-3">
            <p className="text-sm font-medium text-text-primary">This backup contains</p>
            <CountGrid counts={previewCounts} />
          </div>
        )}
      </div>
    </div>
  )
}

export default EncryptedBackupSettings
