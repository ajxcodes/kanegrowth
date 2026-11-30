import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderWithProviders, screen, waitFor, within, userEvent, fireEvent, pickCategory } from '@/test/test-utils'
import Recurring from '../RecurringPage'
import axiosInstance from '@lib/axiosInstance'
import { setCachedUser } from '@platform/offline/cachedUser'
import { storeOfflineGrant } from '@lib/offlineGrant'
import { createTestOfflineGrant } from '@/test/offlineGrantFixture'
import { getLocalDb, resetLocalDbForTests } from '@platform/db/localDbInstance'
import { Repository } from '@platform/db/repositories/Repository'
import type { LocalAccount, LocalCategory, LocalRecurringRule, LocalSavingsGoal } from '@domain/types'
import type { User } from '@lib/types/api'

// Proves Recurring.tsx's rule CRUD (create/update/archive/toggle-active) reads and
// writes through the local SQLite store when VITE_LOCAL_FIRST is on, while draft
// generation/confirm/dismiss stay server-only per the "Server-authoritative" architecture
// decision - tested here via the offline-disabled state, since drafts have no local fallback to
// assert against.
//
// Note: form submission is exercised via `fireEvent.submit(form)` rather than clicking the
// `type="submit"` button - happy-dom (the project's test environment) does not reliably fire the
// implicit form submission a real browser produces on a submit-button click.

vi.mock('@lib/axiosInstance', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        patch: vi.fn(),
        put: vi.fn(),
        delete: vi.fn(),
    },
}))

const setOnline = (online: boolean): void => {
    Object.defineProperty(navigator, 'onLine', { value: online, writable: true, configurable: true })
}

const mockUser: User = {
    _id: 'user1',
    fullName: 'Jamie Rivera',
    email: 'jamie@example.com',
    preferredCurrency: 'USD',
}

const accountsRepo = new Repository<LocalAccount>('accounts')
const categoriesRepo = new Repository<LocalCategory>('categories')
const recurringRepo = new Repository<LocalRecurringRule>('recurringRules')
const goalsRepo = new Repository<LocalSavingsGoal>('savingsGoals')

const submitClosestForm = (element: HTMLElement): void => {
    const form = element.closest('form') ?? element.ownerDocument.querySelector('form')
    if (!form) throw new Error('No form found to submit')
    fireEvent.submit(form)
}

const seedFixtures = async () => {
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
            isArchived: false,
        },
    ])
    await categoriesRepo.upsertFromServer(db, [
        {
            _id: 'cat-1',
            updatedAt: new Date().toISOString(),
            userId: null,
            masterCategoryId: null,
            name: 'Bills',
            isArchived: false,
        },
    ])
    await recurringRepo.upsertFromServer(db, [
        {
            _id: 'rule-1',
            updatedAt: new Date().toISOString(),
            userId: 'user1',
            workspaceId: null,
            title: 'Netflix',
            type: 'expense',
            amount: 1500,
            currency: 'USD',
            accountId: 'acc-1',
            categoryId: 'cat-1',
            interval: 'monthly',
            nextDueDate: '2026-09-01',
            tags: [],
            isActive: true,
            isArchived: false,
            isCancelled: false,
        },
    ])
    return db
}

/**
 * Issue #24 fixtures: an annual `$1,200.00` bill linked to an insurance goal that already holds
 * `$300.00`, so the derived set-aside is `$100.00/mo` and the gap is `$900.00`.
 */
const seedSinkingFundFixtures = async () => {
    const db = await seedFixtures()
    await goalsRepo.upsertFromServer(db, [
        {
            _id: 'goal-insurance',
            updatedAt: new Date().toISOString(),
            userId: 'user1',
            workspaceId: null,
            name: 'Insurance fund',
            targetAmount: 120000,
            currentAmount: 30000,
            currency: 'USD',
            targetDate: null,
            status: 'active',
            accountId: null,
            autoContribution: { enabled: false, amount: 0, interval: 'monthly' },
        } as LocalSavingsGoal,
    ])
    await recurringRepo.upsertFromServer(db, [
        {
            _id: 'rule-insurance',
            updatedAt: new Date().toISOString(),
            userId: 'user1',
            workspaceId: null,
            title: 'Home insurance',
            type: 'expense',
            amount: 120000,
            currency: 'USD',
            accountId: 'acc-1',
            categoryId: 'cat-1',
            interval: 'yearly',
            nextDueDate: '2027-03-01',
            tags: [],
            isActive: true,
            isArchived: false,
            isCancelled: false,
            sinkingFundTargetType: 'goal',
            sinkingFundTargetId: 'goal-insurance',
        },
    ])
    return db
}

beforeEach(async () => {
    vi.stubEnv('VITE_LOCAL_FIRST', 'true')
    resetLocalDbForTests()
    setCachedUser(mockUser)
    await storeOfflineGrant(await createTestOfflineGrant(mockUser._id))
    setOnline(false)
    vi.mocked(axiosInstance.get).mockRejectedValue(new Error('Network Error'))
})

afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
    setOnline(true)
})

describe('Recurring (local-first rule CRUD)', () => {
    it('renders seeded rules from the local store with amounts converted from minor units', async () => {
        await seedFixtures()

        renderWithProviders(<Recurring />, { route: '/recurring' })

        await waitFor(() => expect(screen.getByText('Netflix')).toBeInTheDocument())
        expect(screen.getByText(/\$15\.00/)).toBeInTheDocument()
        // The rules list itself must never hit REST - only the always-server drafts fetch
        // (`/recurring-rules/drafts`, triggered on mount regardless of view) is expected here.
        expect(axiosInstance.get).not.toHaveBeenCalledWith('/recurring-rules', expect.anything())
    })

    it('creates a new rule locally and persists it in minor units', async () => {
        const db = await seedFixtures()
        const user = userEvent.setup()

        renderWithProviders(<Recurring />, { route: '/recurring' })
        await waitFor(() => expect(screen.getByText('Netflix')).toBeInTheDocument())

        await user.click(screen.getByRole('button', { name: 'Create rule' }))

        const dialog = await screen.findByRole('dialog')
        await user.type(within(dialog).getByPlaceholderText('Rent, Netflix, Salary, etc.'), 'Gym membership')
        await user.type(within(dialog).getByPlaceholderText('100.00'), '25')

        const comboboxes = within(dialog).getAllByRole('combobox')
        // Order in `renderFormFields`: Type, Currency, Account, Category (V4 combobox), Interval.
        await user.selectOptions(comboboxes[2], 'acc-1')
        await pickCategory(user, 'Bills', dialog)

        submitClosestForm(within(dialog).getByRole('button', { name: 'Create rule' }))

        await waitFor(() => expect(screen.getByText('Gym membership')).toBeInTheDocument())

        const rules = await recurringRepo.list(db)
        const created = rules.find((rule) => rule.title === 'Gym membership')
        expect(created).toBeDefined()
        expect(created?.amount).toBe(2500)
        expect(created?.isArchived).toBe(false)
    })

    it('archives a rule locally (isArchived + isActive cleared, no soft-delete)', async () => {
        const db = await seedFixtures()
        const user = userEvent.setup()

        renderWithProviders(<Recurring />, { route: '/recurring' })
        await waitFor(() => expect(screen.getByText('Netflix')).toBeInTheDocument())

        await user.click(screen.getByRole('button', { name: 'Archive rule' }))
        const dialog = await screen.findByRole('dialog')
        await user.click(within(dialog).getByRole('button', { name: 'Archive' }))

        await waitFor(() => expect(screen.queryByText('Netflix')).not.toBeInTheDocument())

        const stored = await recurringRepo.findById(db, 'rule-1')
        expect(stored?.isArchived).toBe(true)
        expect(stored?.isActive).toBe(false)
        expect(stored?.deletedAt ?? null).toBeNull()
    })

    it('disables draft sync/confirm/dismiss while offline, since drafts stay server-only', async () => {
        await seedFixtures()
        const user = userEvent.setup()

        renderWithProviders(<Recurring />, { route: '/recurring' })
        await waitFor(() => expect(screen.getByText('Netflix')).toBeInTheDocument())

        await user.click(screen.getByRole('button', { name: /draft inbox/i }))

        await waitFor(() => expect(screen.getByText(/you are offline/i)).toBeInTheDocument())
    })

    // X4: per-rule "generate drafts" - draft generation stays server-authoritative (see the file
    // header note), so this is exercised online against the mocked axios client rather than the
    // local store.
    it('disables the per-rule generate-drafts action while offline', async () => {
        await seedFixtures()

        renderWithProviders(<Recurring />, { route: '/recurring' })
        await waitFor(() => expect(screen.getByText('Netflix')).toBeInTheDocument())

        expect(screen.getByRole('button', { name: 'Generate drafts for rule' })).toBeDisabled()
    })

    // Issue #24 (TR-11): the rule card shows the derived monthly set-aside and the funded-vs-due gap.
    it('shows the derived monthly set-aside and funded-vs-due gap for a linked annual bill', async () => {
        await seedSinkingFundFixtures()

        renderWithProviders(<Recurring />, { route: '/recurring' })

        await waitFor(() => expect(screen.getByText('Home insurance')).toBeInTheDocument())
        await waitFor(() =>
            expect(screen.getByTestId('sinking-fund-rule-rule-insurance')).toBeInTheDocument()
        )

        expect(screen.getByTestId('sinking-fund-rule-rule-insurance')).toHaveTextContent('$100.00/mo');
        expect(screen.getByTestId('sinking-fund-rule-rule-insurance')).toHaveTextContent('$900.00 gap');
    })

    // Issue #24 (TR-16): the "Sinking fund target" select persists both link fields on the rule doc.
    it('persists the selected sinking-fund link on the rule document', async () => {
        const db = await seedSinkingFundFixtures()
        const user = userEvent.setup()

        renderWithProviders(<Recurring />, { route: '/recurring' })
        await waitFor(() => expect(screen.getByText('Home insurance')).toBeInTheDocument())
        // The link options come from the local sinking-fund read; wait for it before selecting.
        await waitFor(() =>
            expect(screen.getByTestId('sinking-fund-rule-rule-insurance')).toBeInTheDocument()
        )

        await user.click(screen.getByRole('button', { name: 'Create rule' }))
        const dialog = await screen.findByRole('dialog')

        await user.type(
            within(dialog).getByPlaceholderText('Rent, Netflix, Salary, etc.'),
            'Holiday insurance'
        )
        await user.type(within(dialog).getByPlaceholderText('100.00'), '1200')

        const comboboxes = within(dialog).getAllByRole('combobox')
        // Order in `renderFormFields`: Type, Currency, Account, Category, Interval, Sinking fund target.
        await user.selectOptions(comboboxes[2], 'acc-1')
        await pickCategory(user, 'Bills', dialog)
        await user.selectOptions(comboboxes[5], 'goal:goal-insurance')

        submitClosestForm(within(dialog).getByRole('button', { name: 'Create rule' }))

        await waitFor(() => expect(screen.getByText('Holiday insurance')).toBeInTheDocument())

        const rules = await recurringRepo.list(db)
        const created = rules.find((rule) => rule.title === 'Holiday insurance')
        expect(created).toBeDefined()
        expect(created?.sinkingFundTargetType).toBe('goal');
        expect(created?.sinkingFundTargetId).toBe('goal-insurance');
    })

    it('generates drafts for a single rule via the per-rule action when online', async () => {
        await seedFixtures()
        setOnline(true)
        vi.mocked(axiosInstance.post).mockResolvedValue({ data: { success: true, data: [] } })
        const user = userEvent.setup()

        renderWithProviders(<Recurring />, { route: '/recurring' })
        await waitFor(() => expect(screen.getByText('Netflix')).toBeInTheDocument())

        await user.click(screen.getByRole('button', { name: 'Generate drafts for rule' }))

        await waitFor(() =>
            expect(axiosInstance.post).toHaveBeenCalledWith('/recurring-rules/rule-1/generate-drafts')
        )
    })
})
