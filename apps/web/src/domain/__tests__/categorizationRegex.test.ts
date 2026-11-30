import { describe, expect, it } from 'vitest'
import { MemorySqliteDriver } from '@platform/db/MemorySqliteDriver'
import { runMigrations } from '@platform/db/migrations/runMigrations'
import { MIGRATIONS } from '@platform/db/migrations/schema'
import { Repository } from '@platform/db/repositories/Repository'
import type { LocalDb } from '@platform/db/LocalDb'
import {
  compileCategorizationRegex,
  matchCategorizationRule,
  validateCategorizationRegex,
} from '@shared/categorization'
import { previewLocalImport } from '../importTransactions'
import { ruleMatchesTransactionLocal } from '../categorizationRules'
import type { LocalAccount, LocalCategorizationRule, LocalCategory } from '../types'

const freshDb = async (): Promise<LocalDb> => {
  const db = await MemorySqliteDriver.create()
  await runMigrations(db, MIGRATIONS)
  return db
}

const nowIso = () => new Date().toISOString()

const accountsRepo = new Repository<LocalAccount>('accounts')
const categoriesRepo = new Repository<LocalCategory>('categories')
const rulesRepo = new Repository<LocalCategorizationRule>('categorizationRules')

const regexRule: LocalCategorizationRule = {
  _id: 'rule-regex',
  updatedAt: nowIso(),
  userId: 'u1',
  name: 'Costco warehouse',
  matchType: 'description_regex',
  matchValue: String.raw`^COSTCO #\d+`,
  categoryId: 'cat-a',
  priority: 10,
  isActive: true,
}

describe('description_regex categorization rules', () => {
  it('matches ^COSTCO #\\d+ regex rules without affecting non-matching imported rows', async () => {
    // Direct matcher: anchored, case-insensitive, digits required.
    expect(ruleMatchesTransactionLocal(regexRule, { title: 'COSTCO #1234', amount: 1, accountId: 'acc-1', type: 'expense' })).toBe(true)
    expect(ruleMatchesTransactionLocal(regexRule, { title: 'costco #9', amount: 1, accountId: 'acc-1', type: 'expense' })).toBe(true)
    expect(ruleMatchesTransactionLocal(regexRule, { title: 'TARGET #123', amount: 1, accountId: 'acc-1', type: 'expense' })).toBe(false)
    expect(ruleMatchesTransactionLocal(regexRule, { title: 'COSTCO warehouse', amount: 1, accountId: 'acc-1', type: 'expense' })).toBe(false)

    const db = await freshDb()
    await accountsRepo.upsertFromServer(db, [
      { _id: 'acc-1', updatedAt: nowIso(), userId: 'u1', name: 'Checking', type: 'checking', currency: 'USD', currentBalance: 0, isArchived: false },
    ])
    await categoriesRepo.upsertFromServer(db, [
      { _id: 'cat-a', updatedAt: nowIso(), userId: 'u1', masterCategoryId: null, name: 'Warehouse', isArchived: false },
      { _id: 'cat-default', updatedAt: nowIso(), userId: 'u1', masterCategoryId: null, name: 'Other', isArchived: false },
    ])
    await rulesRepo.upsertFromServer(db, [regexRule])

    const preview = await previewLocalImport(db, {
      accountId: 'acc-1',
      defaultCategoryId: 'cat-default',
      headers: ['Date', 'Description', 'Amount'],
      rows: [
        ['2026-01-01', 'COSTCO #1234', '-50.00'],
        ['2026-01-02', 'COSTCO warehouse', '-20.00'],
      ],
      mapping: { date: 'Date', description: 'Description', amount: 'Amount' },
    })

    expect(preview.items).toHaveLength(2)
    const matching = preview.items.find((item) => item.title === 'COSTCO #1234')!
    const nonMatching = preview.items.find((item) => item.title === 'COSTCO warehouse')!
    expect(matching.categoryId).toBe('cat-a')
    expect(matching.appliedRuleId).toBe('rule-regex')
    expect(nonMatching.categoryId).toBe('cat-default')
    expect(nonMatching.appliedRuleId).toBeUndefined()
  })

  it('rejects invalid, empty, oversized and nested-quantifier regex patterns', () => {
    expect(validateCategorizationRegex(String.raw`^COSTCO #\d+`)).toBeNull()
    expect(validateCategorizationRegex('')).toContain('required')
    expect(validateCategorizationRegex('[')).toMatch(/^Invalid regular expression:/)
    expect(validateCategorizationRegex('(a+)+')).toContain('nested quantifiers')
    expect(validateCategorizationRegex('a'.repeat(201))).toContain('200 characters')
    expect(validateCategorizationRegex('(a|aa)+')).toContain('nested quantifiers')

    // A stored invalid/unsafe pattern is inert: no throw, no match.
    expect(compileCategorizationRegex('[')).toBeNull()
    expect(
      matchCategorizationRule(
        { isActive: true, matchType: 'description_regex', matchValue: '[' },
        { title: 'anything', amount: 1, accountId: 'acc-1', type: 'expense' }
      )
    ).toBe(false)
    expect(
      matchCategorizationRule(
        { isActive: true, matchType: 'description_regex', matchValue: '(a+)+' },
        { title: 'aaaaaaaaaa', amount: 1, accountId: 'acc-1', type: 'expense' }
      )
    ).toBe(false)
  })
})
