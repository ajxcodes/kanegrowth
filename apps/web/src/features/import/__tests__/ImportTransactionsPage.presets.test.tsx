import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderWithProviders, screen, waitFor, userEvent } from '@/test/test-utils'
import ImportTransactions from '../ImportTransactionsPage'
import axiosInstance from '@lib/axiosInstance'
import { setCachedUser } from '@platform/offline/cachedUser'
import { storeOfflineGrant } from '@lib/offlineGrant'
import { createTestOfflineGrant } from '@/test/offlineGrantFixture'
import { getLocalDb, resetLocalDbForTests } from '@platform/db/localDbInstance'
import { Repository } from '@platform/db/repositories/Repository'
import type { LocalAccount, LocalCategory, LocalImportPreset } from '@domain/types'
import type { User } from '@lib/types/api'

vi.mock('@lib/axiosInstance', () => ({
    default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))

const mockUser: User = {
    _id: 'user1',
    fullName: 'Jamie Rivera',
    email: 'jamie@example.com',
    timezone: 'UTC',
    preferredCurrency: 'USD',
    exchangeRates: {},
}

const accountsRepo = new Repository<LocalAccount & { isDefault: boolean }>('accounts')
const categoriesRepo = new Repository<LocalCategory & { isDefault: boolean; sortOrder: number }>('categories')
const presetsRepo = new Repository<LocalImportPreset>('importPresets')

const seed = async () => {
    const db = await getLocalDb()
    await accountsRepo.upsertFromServer(db, [
        {
            _id: 'acc-1',
            updatedAt: new Date().toISOString(),
            userId: 'user1',
            name: 'Checking',
            type: 'checking',
            currency: 'USD',
            currentBalance: 1000,
            openingBalance: 1000,
            isDefault: true,
            isArchived: false,
        },
    ])
    await categoriesRepo.upsertFromServer(db, [
        {
            _id: 'cat-food',
            updatedAt: new Date().toISOString(),
            userId: null,
            masterCategoryId: null,
            name: 'Food',
            isDefault: false,
            sortOrder: 0,
            isArchived: false,
        },
    ])
    return db
}

const fileInput = (container: HTMLElement) =>
    container.querySelector('input[type="file"]') as HTMLInputElement

beforeEach(async () => {
    vi.stubEnv('VITE_LOCAL_FIRST', 'true')
    resetLocalDbForTests()
    localStorage.removeItem('kanegrowth_active_workspace_id')
    setCachedUser(mockUser)
    await storeOfflineGrant(await createTestOfflineGrant(mockUser._id))
    Object.defineProperty(navigator, 'onLine', { value: false, writable: true, configurable: true })
    vi.mocked(axiosInstance.get).mockRejectedValue(new Error('Network Error'))
    vi.mocked(axiosInstance.post).mockRejectedValue(new Error('Network Error'))
})

afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
    Object.defineProperty(navigator, 'onLine', { value: true, writable: true, configurable: true })
})

describe('ImportTransactions — column mapping presets', () => {
    it('saves, renames, applies and deletes a column-mapping preset', async () => {
        const db = await seed()
        const user = userEvent.setup()
        const { container } = renderWithProviders(<ImportTransactions />, { route: '/transactions/import' })

        await waitFor(() => expect(screen.getByText(/Choose CSV/i)).toBeInTheDocument())
        const csv = ['Date;Description;Amount', '2026-01-05;Grocery;-45,50'].join('\n')
        await user.upload(fileInput(container), new File([csv], 'euro.csv', { type: 'text/csv' }))

        await waitFor(() => expect(screen.getByText(/semicolon-separated/i)).toBeInTheDocument())
        const presetSelect = screen.getByLabelText('Mapping preset') as HTMLSelectElement
        const nameInput = screen.getByLabelText('Preset name') as HTMLInputElement
        const dateSelect = screen.getByLabelText('Date column') as HTMLSelectElement

        // Built-ins are always present, even before anything is saved.
        await waitFor(() =>
            expect(Array.from(presetSelect.options).some((option) => option.textContent === 'Chase CSV')).toBe(true)
        )

        // Make the saved mapping distinct from the parser's suggestion.
        await user.selectOptions(dateSelect, 'Description')
        expect(dateSelect.value).toBe('Description')

        await user.type(nameInput, 'Euro bank')
        await user.click(screen.getByRole('button', { name: 'Save preset' }))

        await waitFor(() =>
            expect(Array.from(presetSelect.options).some((option) => option.textContent === 'Euro bank')).toBe(true)
        )
        const saved = (await presetsRepo.list(db)).find((preset) => preset.name === 'Euro bank')
        expect(saved).toBeDefined()

        // Applying the preset restores its stored Date mapping.
        await user.selectOptions(dateSelect, 'Date')
        expect(dateSelect.value).toBe('Date')
        await user.selectOptions(presetSelect, saved!._id)
        await waitFor(() => expect(dateSelect.value).toBe('Description'))

        // Built-ins have no Rename/Delete controls.
        await user.selectOptions(presetSelect, 'builtin:chase')
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Rename preset' })).not.toBeInTheDocument())
        expect(screen.queryByRole('button', { name: 'Delete preset' })).not.toBeInTheDocument()

        // Rename the saved preset.
        await user.selectOptions(presetSelect, saved!._id)
        await waitFor(() => expect(screen.getByRole('button', { name: 'Rename preset' })).toBeInTheDocument())
        await user.clear(nameInput)
        await user.type(nameInput, 'Euro bank v2')
        await user.click(screen.getByRole('button', { name: 'Rename preset' }))

        await waitFor(() =>
            expect(Array.from(presetSelect.options).some((option) => option.textContent === 'Euro bank v2')).toBe(true)
        )
        expect(Array.from(presetSelect.options).some((option) => option.textContent === 'Euro bank')).toBe(false)

        // Delete the saved preset (soft-delete tombstone).
        await user.click(screen.getByRole('button', { name: 'Delete preset' }))
        await waitFor(() =>
            expect(Array.from(presetSelect.options).some((option) => option.textContent === 'Euro bank v2')).toBe(false)
        )
        expect((await presetsRepo.list(db)).some((preset) => preset.name === 'Euro bank v2')).toBe(false)
    })
})
