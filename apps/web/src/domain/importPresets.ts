import type { LocalDb } from '@platform/db/LocalDb'
import { Repository } from '@platform/db/repositories/Repository'
import { generateLocalObjectId } from '@platform/db/generateLocalId'
import {
  BUILTIN_IMPORT_PRESETS,
  type ColumnMapping,
  type ImportDelimiter,
  type ImportFormat,
} from '@shared/csvImport'
import type { LocalImportPreset } from './types'

/**
 * View shape consumed by the mapping step. Built-ins are pure data (never persisted); user presets
 * are `LocalImportPreset` rows scoped to one account and synced through the outbox.
 */
export interface ImportPreset {
  _id: string
  name: string
  format?: ImportFormat | null
  delimiter?: ImportDelimiter
  mapping: ColumnMapping
  isBuiltin: boolean
  accountId?: string
}

export interface ImportPresetInput {
  userId: string
  accountId: string
  name: string
  format?: ImportFormat | null
  delimiter?: ImportDelimiter
  mapping: ColumnMapping
}

const PRESET_NAME_MAX_LENGTH = 60

const presetsRepo = new Repository<LocalImportPreset>('importPresets')

const isBuiltinId = (id: string): boolean => id.startsWith('builtin:')

const toView = (preset: LocalImportPreset): ImportPreset => ({
  _id: preset._id,
  name: preset.name,
  format: preset.format ?? null,
  delimiter: preset.delimiter,
  mapping: preset.mapping,
  isBuiltin: false,
  accountId: preset.accountId,
})

const builtinViews = (): ImportPreset[] =>
  BUILTIN_IMPORT_PRESETS.map((preset) => ({
    _id: preset.id,
    name: preset.name,
    format: preset.format,
    delimiter: preset.delimiter,
    mapping: preset.mapping,
    isBuiltin: true,
    accountId: '',
  }))

const assertValidName = (
  name: string,
  accountId: string,
  existing: LocalImportPreset[],
  excludeId?: string
): string => {
  const trimmed = name.trim()
  if (!trimmed) {
    throw new Error('Preset name is required')
  }
  if (trimmed.length > PRESET_NAME_MAX_LENGTH) {
    throw new Error(`Preset name must be ${PRESET_NAME_MAX_LENGTH} characters or fewer`)
  }
  const duplicate = existing.some(
    (preset) =>
      preset._id !== excludeId &&
      preset.accountId === accountId &&
      preset.name.trim().toLowerCase() === trimmed.toLowerCase()
  )
  if (duplicate) {
    throw new Error('A preset with this name already exists for this account')
  }
  return trimmed
}

/** Built-ins first, then the account's saved presets ordered by name (case-insensitive). */
export const listImportPresets = async (db: LocalDb, accountId: string): Promise<ImportPreset[]> => {
  const saved = (await presetsRepo.list(db))
    .filter((preset) => preset.accountId === accountId)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    .map(toView)
  return [...builtinViews(), ...saved]
}

/** Creates one user preset for an account; writes the optimistic row + outbox op in one transaction. */
export const saveImportPreset = async (db: LocalDb, input: ImportPresetInput): Promise<ImportPreset> => {
  await db.transaction(async (tx) => {
    const existing = (await presetsRepo.list(tx)).filter((preset) => !preset.deletedAt)
    const name = assertValidName(input.name, input.accountId, existing)
    const doc: LocalImportPreset = {
      _id: generateLocalObjectId(),
      updatedAt: new Date().toISOString(),
      userId: input.userId,
      accountId: input.accountId,
      name,
      format: input.format ?? null,
      delimiter: input.delimiter,
      mapping: input.mapping,
    }
    await presetsRepo.create(tx, doc)
  })
  // Return a fresh view of the saved row (the id is generated inside the transaction above).
  const saved = (await presetsRepo.list(db)).filter((preset) => preset.accountId === input.accountId)
  const match = saved.find((preset) => preset.name === input.name.trim())
  if (!match) {
    throw new Error('Failed to save preset')
  }
  return toView(match)
}

/** Renames a user preset, refusing built-ins. The name stays unique per account. */
export const renameImportPreset = async (
  db: LocalDb,
  presetId: string,
  name: string
): Promise<ImportPreset> => {
  if (isBuiltinId(presetId)) {
    throw new Error('Built-in presets cannot be renamed')
  }
  let renamed: LocalImportPreset
  await db.transaction(async (tx) => {
    const existing = await presetsRepo.findById(tx, presetId)
    if (!existing) throw new Error('Preset not found')
    const all = (await presetsRepo.list(tx)).filter((preset) => !preset.deletedAt)
    const validName = assertValidName(name, existing.accountId, all, presetId)
    renamed = {
      ...existing,
      name: validName,
      updatedAt: new Date().toISOString(),
    }
    await presetsRepo.update(tx, renamed, existing.updatedAt)
  })
  return toView(renamed!)
}

/** Soft-deletes a user preset (tombstone), refusing built-ins. */
export const deleteImportPreset = async (db: LocalDb, presetId: string): Promise<void> => {
  if (isBuiltinId(presetId)) {
    throw new Error('Built-in presets cannot be deleted')
  }
  await db.transaction(async (tx) => {
    const existing = await presetsRepo.findById(tx, presetId)
    if (!existing) throw new Error('Preset not found')
    await presetsRepo.remove(tx, presetId)
  })
}
