import { afterEach, describe, expect, it } from 'vitest'
import { MemorySqliteDriver } from '@platform/db/MemorySqliteDriver'
import { runMigrations } from '@platform/db/migrations/runMigrations'
import { MIGRATIONS } from '@platform/db/migrations/schema'
import { Repository } from '@platform/db/repositories/Repository'
import { generateLocalObjectId } from '@platform/db/generateLocalId'
import type { LocalDb } from '@platform/db/LocalDb'
import { exportLocalBackup, restoreLocalBackup } from '@domain/backup'
import type { LocalAccount, LocalCategory, LocalTransaction } from '@domain/types'
import {
  DEFAULT_BACKUP_KDF_ITERATIONS,
  openEncryptedBackup,
  sealEncryptedBackup,
} from '../encryptedBackup'

const PASSPHRASE = 'correct horse battery staple'
const FAST = { iterations: 1_000 }

const freshDb = async (): Promise<LocalDb> => {
  const db = await MemorySqliteDriver.create()
  await runMigrations(db, MIGRATIONS)
  return db
}

const nowIso = (): string => new Date().toISOString()

const seed = async (db: LocalDb): Promise<{ title: string }> => {
  const accounts = new Repository<LocalAccount>('accounts')
  const categories = new Repository<LocalCategory>('categories')
  const transactions = new Repository<LocalTransaction>('transactions')

  const category: LocalCategory = {
    _id: generateLocalObjectId(),
    updatedAt: nowIso(),
    userId: 'user-1',
    masterCategoryId: null,
    name: 'Groceries',
    color: '#d4af37',
    isArchived: false,
  }
  const account: LocalAccount = {
    _id: generateLocalObjectId(),
    updatedAt: nowIso(),
    userId: 'user-1',
    workspaceId: null,
    name: 'Chequing',
    type: 'checking',
    currency: 'USD',
    openingBalance: 0,
    openingBalanceDate: null,
    currentBalance: 0,
    isArchived: false,
  }
  const title = 'Encrypted coffee beans'
  const transaction: LocalTransaction = {
    _id: generateLocalObjectId(),
    updatedAt: nowIso(),
    userId: 'user-1',
    workspaceId: null,
    accountId: account._id,
    categoryId: category._id,
    type: 'expense',
    status: 'posted',
    amount: 1234,
    currency: 'USD',
    title,
    description: 'A backup round-trip',
    date: nowIso(),
    splitTransactionId: null,
  }

  await db.transaction(async (tx) => {
    await categories.create(tx, category)
    await accounts.create(tx, account)
    await transactions.create(tx, transaction)
  })

  return { title }
}

const openDbs: LocalDb[] = []

const makeDb = async (): Promise<LocalDb> => {
  const db = await freshDb()
  openDbs.push(db)
  return db
}

afterEach(async () => {
  while (openDbs.length > 0) {
    const db = openDbs.pop()
    await db?.close().catch(() => undefined)
  }
})

describe('encrypted backup envelope', () => {
  it('round-trips a local backup through the passphrase envelope', async () => {
    const source = await makeDb()
    const { title } = await seed(source)
    const payload = await exportLocalBackup(source, { workspaceId: null })

    const sealed = await sealEncryptedBackup(payload, PASSPHRASE, FAST)
    const opened = await openEncryptedBackup(sealed, PASSPHRASE)

    const target = await makeDb()
    await restoreLocalBackup(target, opened, { userId: 'user-1', targetWorkspaceId: null })

    const rows = await target.select<{ data: string }>('SELECT data FROM transactions')
    expect(rows).toHaveLength(1)
    expect((JSON.parse(rows[0].data) as { title: string }).title).toBe(title)
  })

  it('rejects a wrong passphrase with a clear error', async () => {
    const source = await makeDb()
    await seed(source)
    const payload = await exportLocalBackup(source, { workspaceId: null })
    const file = await sealEncryptedBackup(payload, PASSPHRASE, FAST)

    await expect(openEncryptedBackup(file, 'wrong-passphrase')).rejects.toThrow(/tampered|passphrase/i)
  })

  it('rejects a tampered ciphertext or header', async () => {
    const source = await makeDb()
    await seed(source)
    const payload = await exportLocalBackup(source, { workspaceId: null })
    const file = await sealEncryptedBackup(payload, PASSPHRASE, FAST)
    const parsed = JSON.parse(file) as {
      kdf: { iterations: number }
      payload: string
    }

    const ciphertext = Uint8Array.from(atob(parsed.payload), (char) => char.charCodeAt(0))
    ciphertext[0] ^= 0xff
    const tamperedCiphertext = JSON.stringify({
      ...parsed,
      payload: btoa(String.fromCharCode(...ciphertext)),
    })

    const tamperedHeader = JSON.stringify({
      ...parsed,
      kdf: { ...parsed.kdf, iterations: 2_000 },
    })

    const cipherError = openEncryptedBackup(tamperedCiphertext, PASSPHRASE).catch(
      (error: Error) => error.message
    )
    const headerError = openEncryptedBackup(tamperedHeader, PASSPHRASE).catch(
      (error: Error) => error.message
    )

    const [cipherMessage, headerMessage] = await Promise.all([cipherError, headerError])
    expect(cipherMessage).toMatch(/tampered|passphrase/i)
    expect(headerMessage).toMatch(/tampered|passphrase/i)
    expect(cipherMessage).toBe(headerMessage)
  })

  it('uses the 600k-iteration production KDF by default', async () => {
    expect(DEFAULT_BACKUP_KDF_ITERATIONS).toBe(600_000)

    const source = await makeDb()
    await seed(source)
    const payload = await exportLocalBackup(source, { workspaceId: null })
    const file = await sealEncryptedBackup(payload, PASSPHRASE)
    const parsed = JSON.parse(file) as { kdf: { iterations: number } }

    expect(parsed.kdf.iterations).toBe(600_000)
  })

  it('rejects a plaintext JSON backup with a clear message', async () => {
    await expect(openEncryptedBackup('{"version":1}', PASSPHRASE)).rejects.toThrow(
      /not an encrypted KaneGrowth backup/i
    )
  })
})
