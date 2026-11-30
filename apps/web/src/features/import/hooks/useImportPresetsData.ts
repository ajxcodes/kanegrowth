import { useCallback, useEffect, useRef } from 'react'
import { useLocalQuery } from '@platform/db/useLocalQuery'
import { getLocalDb } from '@platform/db/localDbInstance'
import type { LocalDb } from '@platform/db/LocalDb'
import { tableInvalidationBus } from '@lib/tableInvalidationBus'
import { useUser } from '@/app/providers/useUser'
import {
  listImportPresets,
  saveImportPreset,
  renameImportPreset,
  deleteImportPreset,
  type ImportPreset,
  type ImportPresetInput,
} from '@domain/importPresets'

export type { ImportPreset, ImportPresetInput } from '@domain/importPresets'

export interface UseImportPresetsDataResult {
  presets: ImportPreset[] | null
  loading: boolean
  error: string | null
  refetch: () => Promise<void>
  savePreset: (input: Omit<ImportPresetInput, 'userId'>) => Promise<ImportPreset>
  renamePreset: (id: string, name: string) => Promise<void>
  deletePreset: (id: string) => Promise<void>
}

/**
 * Local-first column-mapping presets. Presets are personal (`userId`-scoped), so there is no REST
 * branch: every write is a `Repository` mutation (which enqueues its own outbox op) followed by a
 * `tableInvalidationBus` publish so mounted selectors refetch.
 */
export const useImportPresetsData = (accountId: string): UseImportPresetsDataResult => {
  const { user } = useUser()

  const fetcher = useCallback(
    (db: LocalDb) => listImportPresets(db, accountId),
    [accountId]
  )
  const query = useLocalQuery<ImportPreset[]>('importPresets', fetcher)
  const { refetch } = query

  // `useLocalQuery` only refetches on mount / invalidation, so switching the preset account
  // (or the wizard's account resolving after mount) must trigger its own fetch.
  const lastAccountId = useRef(accountId)
  useEffect(() => {
    if (lastAccountId.current !== accountId) {
      lastAccountId.current = accountId
      void refetch()
    }
  }, [accountId, refetch])

  return {
    presets: query.data,
    loading: query.loading,
    error: query.error,
    refetch: query.refetch,
    savePreset: async (input) => {
      if (!user) throw new Error('Not authenticated')
      const db = await getLocalDb()
      const saved = await saveImportPreset(db, { ...input, userId: user._id })
      tableInvalidationBus.publish('importPresets')
      return saved
    },
    renamePreset: async (id, name) => {
      const db = await getLocalDb()
      await renameImportPreset(db, id, name)
      tableInvalidationBus.publish('importPresets')
    },
    deletePreset: async (id) => {
      const db = await getLocalDb()
      await deleteImportPreset(db, id)
      tableInvalidationBus.publish('importPresets')
    },
  }
}
