import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalDb } from '../LocalDb'

vi.mock('@lib/localFirstFlag', () => ({ isLocalFirstEnabled: vi.fn() }))
vi.mock('@lib/localPinFlag', () => ({ isLocalPinEnabled: vi.fn() }))
vi.mock('@lib/standaloneLocalFlag', () => ({ isStandaloneLocalEnabled: vi.fn() }))
vi.mock('@lib/isTauri', () => ({ isTauriRuntime: vi.fn() }))

const tauriCreate = vi.fn()
vi.mock('../TauriSqlDriver', () => ({
    TauriSqlDriver: { create: (...args: unknown[]) => tauriCreate(...args) },
}))

const { isLocalFirstEnabled } = await import('@lib/localFirstFlag')
const { isLocalPinEnabled } = await import('@lib/localPinFlag')
const { isStandaloneLocalEnabled } = await import('@lib/standaloneLocalFlag')
const { isTauriRuntime } = await import('@lib/isTauri')
const { bootstrapLocalDb } = await import('../bootstrapLocalDb')
const { resetLocalDbForTests } = await import('../localDbInstance')
const { APP_MODE_STORAGE_KEY } = await import('@lib/appMode')

const fakeDb = (): LocalDb => ({
    exec: vi.fn().mockResolvedValue(undefined),
    select: vi.fn().mockResolvedValue([]),
    transaction: vi.fn(async (fn) => fn({ exec: vi.fn(), select: vi.fn(), transaction: vi.fn(), close: vi.fn() })),
    close: vi.fn(),
})

describe('bootstrapLocalDb app-mode filename', () => {
    beforeEach(() => {
        resetLocalDbForTests()
        tauriCreate.mockReset()
        vi.mocked(isLocalFirstEnabled).mockReset()
        vi.mocked(isLocalPinEnabled).mockReset()
        vi.mocked(isStandaloneLocalEnabled).mockReset()
        vi.mocked(isTauriRuntime).mockReset()
        vi.mocked(isLocalFirstEnabled).mockReturnValue(true)
        vi.mocked(isLocalPinEnabled).mockReturnValue(false)
        vi.mocked(isStandaloneLocalEnabled).mockReturnValue(false)
        vi.mocked(isTauriRuntime).mockReturnValue(true)
        localStorage.clear()
    })

    it('opens the local database file when local-only mode is active', async () => {
        localStorage.setItem(APP_MODE_STORAGE_KEY, 'local')
        tauriCreate.mockResolvedValue(fakeDb())

        await bootstrapLocalDb()

        expect(tauriCreate).toHaveBeenCalledWith('kanegrowth-local.sqlite3')
    })

    it('opens the cloud database file in cloud mode', async () => {
        localStorage.setItem(APP_MODE_STORAGE_KEY, 'cloud')
        tauriCreate.mockResolvedValue(fakeDb())

        await bootstrapLocalDb()

        expect(tauriCreate).toHaveBeenCalledWith('kanegrowth.sqlite3')
    })
})
