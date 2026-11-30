import { describe, expect, it } from 'vitest'
import { MemorySqliteDriver } from '@platform/db/MemorySqliteDriver'
import { runMigrations } from '@platform/db/migrations/runMigrations'
import { MIGRATIONS } from '@platform/db/migrations/schema'
import { Repository } from '@platform/db/repositories/Repository'
import type { LocalDb } from '@platform/db/LocalDb'
import { BUILTIN_IMPORT_PRESETS } from '@shared/csvImport'
import {
  listImportPresets,
  saveImportPreset,
  renameImportPreset,
  deleteImportPreset,
} from '../importPresets'
import type { LocalImportPreset } from '../types'

const freshDb = async (): Promise<LocalDb> => {
  const db = await MemorySqliteDriver.create()
  await runMigrations(db, MIGRATIONS)
  return db
}

const presetsRepo = new Repository<LocalImportPreset>('importPresets')

const chaseMapping = {
  date: 'Transaction Date',
  description: 'Description',
  amount: 'Amount',
  dateFormat: 'MDY' as const,
}

const outboxOps = async (db: LocalDb) =>
  db.select<{ entity: string; operation: string }>(
    'SELECT entity, operation FROM _outbox ORDER BY rowid ASC'
  )

describe('per-account import presets', () => {
  it('persists per-account presets with create/update/delete outbox ops and built-ins', async () => {
    expect(BUILTIN_IMPORT_PRESETS.length).toBeGreaterThanOrEqual(3)
    expect(BUILTIN_IMPORT_PRESETS.map((preset) => preset.id)).toEqual([
      'builtin:chase',
      'builtin:bofa',
      'builtin:capitalOne',
    ])

    const db = await freshDb()
    const acc1 = await saveImportPreset(db, {
      userId: 'u1',
      accountId: 'acc-1',
      name: 'Chase RL',
      format: 'chase',
      delimiter: ',',
      mapping: chaseMapping,
    })
    await saveImportPreset(db, {
      userId: 'u1',
      accountId: 'acc-2',
      name: 'Other bank',
      format: 'generic',
      delimiter: ';',
      mapping: { date: 'Date', description: 'Description', amount: 'Amount' },
    })

    const acc1List = await listImportPresets(db, 'acc-1')
    expect(acc1List.map((preset) => preset.name)).toEqual([
      'Chase CSV',
      'Bank of America CSV',
      'Capital One CSV',
      'Chase RL',
    ])
    expect(acc1List.every((preset) => preset.isBuiltin || preset.accountId === 'acc-1')).toBe(true)

    const savedRow = await db.select<{ _dirty: number; _syncState: string }>(
      'SELECT _dirty, _syncState FROM importPresets WHERE _id = ?',
      [acc1._id]
    )
    expect(savedRow[0]._dirty).toBe(1)
    expect(savedRow[0]._syncState).toBe('pending')

    // duplicate name for the same account is rejected
    await expect(
      saveImportPreset(db, {
        userId: 'u1',
        accountId: 'acc-1',
        name: '  chase rl  ',
        format: 'chase',
        delimiter: ',',
        mapping: chaseMapping,
      })
    ).rejects.toThrow(/already exists/i)

    // rename updates the view and enqueues an update op
    await renameImportPreset(db, acc1._id, 'Chase Renamed')
    const renamedList = await listImportPresets(db, 'acc-1')
    expect(renamedList.map((preset) => preset.name)).toContain('Chase Renamed')
    expect(renamedList.map((preset) => preset.name)).not.toContain('Chase RL')

    // delete soft-deletes the row (tombstone) and removes it from the list
    await deleteImportPreset(db, acc1._id)
    const deleted = await presetsRepo.findById(db, acc1._id)
    expect(deleted).toBeNull()
    const raw = await db.select<{ deletedAt: string | null }>(
      'SELECT deletedAt FROM importPresets WHERE _id = ?',
      [acc1._id]
    )
    expect(raw[0].deletedAt).not.toBeNull()
    expect((await listImportPresets(db, 'acc-1')).map((preset) => preset.name)).not.toContain('Chase Renamed')

    const ops = await outboxOps(db)
    const opsForAcc1 = ops.filter((op) => op.entity.endsWith(`:${acc1._id}`))
    expect(opsForAcc1.map((op) => op.operation)).toEqual(['create', 'update', 'delete'])
    expect(opsForAcc1.every((op) => op.entity.startsWith('importPreset:'))).toBe(true)

    // built-ins are immutable
    await expect(renameImportPreset(db, 'builtin:chase', 'Nope')).rejects.toThrow(/built-in/i)
    await expect(deleteImportPreset(db, 'builtin:chase')).rejects.toThrow(/built-in/i)
  })
})
