import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalDb } from '../LocalDb'

// Issue #43 AC3: unlocking re-opens the already-migrated store. It must never run migrations (which
// would be a second boot in the middle of a session) or seed anything.

const runMigrationsMock = vi.fn()
vi.mock('../migrations/runMigrations', () => ({
  runMigrations: (...args: unknown[]) => runMigrationsMock(...args),
}))

const tauriCreate = vi.fn()
vi.mock('../TauriSqlDriver', () => ({
  TauriSqlDriver: { create: (...args: unknown[]) => tauriCreate(...args) },
}))

vi.mock('@lib/isTauri', () => ({ isTauriRuntime: () => true }))

const fakeDb = (): LocalDb => ({
  exec: vi.fn().mockResolvedValue(undefined),
  select: vi.fn().mockResolvedValue([]),
  transaction: vi.fn(),
  close: vi.fn(),
})

const { reopenLocalDb, closeLocalDb } = await import('../bootstrapLocalDb')
const { getLocalDb, peekLocalDb, resetLocalDbForTests, setLocalDb } = await import('../localDbInstance')

describe('reopenLocalDb', () => {
  beforeEach(() => {
    resetLocalDbForTests()
    runMigrationsMock.mockReset()
    tauriCreate.mockReset()
  })

  it('reopenLocalDb re-opens the store without running migrations', async () => {
    const db = fakeDb()
    tauriCreate.mockResolvedValue(db)

    await reopenLocalDb()

    expect(runMigrationsMock).not.toHaveBeenCalled()
    expect(tauriCreate).toHaveBeenCalledTimes(1)
    await expect(getLocalDb()).resolves.toBe(db)
  })

  it('closeLocalDb closes the installed driver and is a no-op when none is installed', async () => {
    const db = fakeDb()
    setLocalDb(db)

    await closeLocalDb()
    expect(db.close).toHaveBeenCalledTimes(1)

    resetLocalDbForTests()
    await expect(closeLocalDb()).resolves.toBeUndefined()
    expect(peekLocalDb()).toBeNull()
  })
})
