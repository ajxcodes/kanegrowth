# Hexagonal Architecture Audit

**Date:** 2026-12-05
**Scope:** `apps/web/src/{domain,ports,adapters,platform,features,app,ui,lib}` (production TS/TSX), `shared/src` (production TS), and Rust workspace crates (`analytics-domain`, `analytics-sqlite`, `kanegrowth-api`).
**Method:** Manual import audit + automated checker in `apps/web/src/__tests__/architecture.boundaries.test.ts` (walks all production TS/TSX files, resolves aliases/relative imports, enforces matrix, honors allowlist, negative control) + ESLint `import-x/no-restricted-paths` zones + expanded Rust `crates/kanegrowth-api/tests/arch_boundaries.rs`.

## Summary

- #60 named leaks (ports->lib, feature->adapter, service->concrete cache, domain->platform DB, adapter location, port presentation metadata): **fixed in this issue**.
- Pre-existing `features -> platform` coupling: **127 import edges**. Allowlisted.
- Pre-existing `domain -> platform/lib` coupling (local DB-backed domain services / backup): **41 import edges**. Allowlisted; #60 `domain/currency.ts` DB leak fixed.
- Pre-existing `adapters -> platform` coupling: **11 import edges**. Allowlisted.
- Pre-existing `lib -> ports` coupling: **1 import edge**. Allowlisted.
- `shared/src`: no app/platform/React/Tauri/DB/network imports found.
- Rust analytics domain: no forbidden infra deps/imports found; Cargo.toml clean; analytics-sqlite depends on analytics-domain.

## #60 leak dispositions (fixed)

| Path | Import / issue | Target layer | Severity | Disposition |
|---|---|---|---|---|
| `apps/web/src/ports/fx/FxRateProvider.ts` | `@lib/currencies` (SupportedCurrency) | ports -> lib | high | **fixed in this issue** (uses domain `CurrencyCode`) |
| `apps/web/src/features/settings/components/AutomaticRatesSettings.tsx` | `@adapters/fx/openErApiProvider` (OPEN_ER_API_ATTRIBUTION) | features -> adapters | high | **fixed in this issue** (reads attribution from FxRatesContext) |
| `apps/web/src/platform/fx/fxService.ts` | `./fxCache` concrete read/write/types | platform service -> concrete cache | high | **fixed in this issue** (depends on `FxRateCachePort`; cache policy moved to domain) |
| `apps/web/src/domain/currency.ts` | `@platform/db/LocalDb`, `@platform/db/localUserPrefs` | domain -> platform | high | **fixed in this issue** (moved to `platform/currency/convertAmountLocal.ts`; domain conversion remains pure) |
| `apps/web/src/platform/fx/fxCache.ts` | localStorage adapter lived under platform | adapter location / no port | medium | **fixed in this issue** (split into `domain/fxCache.ts` pure policy + `ports/fx/FxRateCachePort.ts` + `adapters/fx/localStorageFxRateCache.ts`) |
| `apps/web/src/ports/fx/FxRateProvider.ts` | `label`/`attribution` UI metadata on port | port presentation metadata | medium | **fixed in this issue** (port narrowed to `id + fetchRates`; attribution exposed via context/composition root using domain `FxProviderAttribution`) |

## Pre-existing allowlisted violations (not fixed)

All entries below are recorded in `docs/architecture/boundary-allowlist.json` (owner `#64-followup`, expires 2026-12-31).

| Path | Import | Target layer | Severity | Disposition |
|---|---|---|---|---|
| `src/features/accounts/AccountsPage.tsx` | `@platform/offline/useOnlineStatus` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/accounts/hooks/useAccountsData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/accounts/hooks/useAccountsData.ts` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/accounts/hooks/useAccountsData.ts` | `@platform/db/repositories/Repository` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/accounts/hooks/useAccountsData.ts` | `@platform/db/generateLocalId` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/accounts/hooks/useAccountsData.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/analytics/hooks/useAnalyticsData.ts` | `@platform/db/repositories/analyticsSeed` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/auth/ForgotPasswordPage.tsx` | `@platform/offline/useOnlineStatus` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/auth/LoginPage.tsx` | `@platform/offline/useOnlineStatus` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/auth/ResetPasswordPage.tsx` | `@platform/offline/useOnlineStatus` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/auth/SignupPage.tsx` | `@platform/offline/useOnlineStatus` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/auth/SignupPage.tsx` | `@platform/timezoneSync` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/auth/VerifyEmailPage.tsx` | `@platform/offline/useOnlineStatus` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/budgets/components/AddIncomeDialog.tsx` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/budgets/components/AddIncomeDialog.tsx` | `@platform/db/repositories/Repository` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/budgets/components/AddIncomeDialog.tsx` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/budgets/hooks/useBudgetsData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/budgets/hooks/useBudgetsData.ts` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/budgets/hooks/useBudgetsData.ts` | `@platform/db/repositories/Repository` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/budgets/hooks/useBudgetsData.ts` | `@platform/db/generateLocalId` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/budgets/hooks/useBudgetsData.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/budgets/hooks/useEnvelopeLedger.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/calendar/hooks/useCalendarData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/calendar/hooks/useCalendarData.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/categories/CategoriesPage.tsx` | `@platform/offline/useOnlineStatus` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/categories/hooks/useCategoriesData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/categories/hooks/useCategoriesData.ts` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/categories/hooks/useCategoriesData.ts` | `@platform/db/repositories/Repository` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/categories/hooks/useCategoriesData.ts` | `@platform/db/generateLocalId` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/categories/hooks/useCategoriesData.ts` | `@platform/sync/syncEngine` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/categories/hooks/useCategoriesData.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/categories/hooks/useCategorizationRulesData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/categories/hooks/useCategorizationRulesData.ts` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/categories/hooks/useCategorizationRulesData.ts` | `@platform/db/repositories/Repository` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/categories/hooks/useCategorizationRulesData.ts` | `@platform/db/generateLocalId` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/categories/hooks/useCategorizationRulesData.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/dashboard/hooks/useDashboardSummaryData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/debts/hooks/useDebtPayoffData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/debts/hooks/useDebtPayoffData.ts` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/debts/hooks/useDebtPayoffData.ts` | `@platform/db/repositories/Repository` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/debts/hooks/useDebtPayoffData.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/download/DownloadPage.tsx` | `@platform/desktop/releaseManifest` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/forecast/hooks/useForecastData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/forecast/hooks/useForecastData.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/forecast/hooks/useForecastData.ts` | `@platform/db/repositories/Repository` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/import/hooks/useImportPresetsData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/import/hooks/useImportPresetsData.ts` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/import/hooks/useImportPresetsData.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/import/hooks/useImportTransactionsData.ts` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/onboarding/components/PinSetupPrompt.tsx` | `@platform/offline/pinStorage` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/recurring/RecurringPage.tsx` | `@platform/offline/useOnlineStatus` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/recurring/hooks/useRecurringData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/recurring/hooks/useRecurringData.ts` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/recurring/hooks/useRecurringData.ts` | `@platform/db/repositories/Repository` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/recurring/hooks/useRecurringData.ts` | `@platform/db/generateLocalId` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/recurring/hooks/useRecurringData.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/recurring/hooks/useRecurringDrafts.ts` | `@platform/sync/syncEngine` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/reports/ReportsPage.tsx` | `@platform/desktop/downloadExport` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/reports/hooks/useReportsData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/reports/hooks/useReportsData.ts` | `@platform/db/repositories/Repository` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/reports/hooks/useReportsData.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/savings-goals/hooks/useSavingsGoalsData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/savings-goals/hooks/useSavingsGoalsData.ts` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/savings-goals/hooks/useSavingsGoalsData.ts` | `@platform/db/repositories/Repository` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/savings-goals/hooks/useSavingsGoalsData.ts` | `@platform/db/generateLocalId` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/savings-goals/hooks/useSavingsGoalsData.ts` | `@platform/offline/useOnlineStatus` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/savings-goals/hooks/useSavingsGoalsData.ts` | `@platform/sync/syncEngine` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/savings-goals/hooks/useSavingsGoalsData.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/backupApi.ts` | `@platform/desktop/downloadExport` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/AboutSettings.tsx` | `@platform/server/serverMetadata` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/DesktopUpdateSettings.tsx` | `@platform/desktop/updater` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/EncryptedBackupSettings.tsx` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/EncryptedBackupSettings.tsx` | `@platform/desktop/downloadExport` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/EncryptedBackupSettings.tsx` | `@platform/security/encryptedBackup` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/FailedSyncOps.tsx` | `@platform/sync/syncEngine` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/FailedSyncOps.tsx` | `@platform/sync/entityMap` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/PinSettings.tsx` | `@platform/offline/pinStorage` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/SecuritySettings.tsx` | `@platform/security/lockConfig` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/SecuritySettings.tsx` | `@platform/security/lockVerifier` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/SecuritySettings.tsx` | `@platform/security/securityServices` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/SecuritySettings.tsx` | `@platform/security/lockEvents` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/SecuritySettings.tsx` | `@platform/security/lockStateMachine` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/SecuritySettings.tsx` | `@platform/security/RecoveryCodeEntry` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/SyncSettings.tsx` | `@platform/sync/useSyncStatus` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/SyncStatusBadge.tsx` | `@platform/sync/useSyncStatus` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/SyncStatusBadge.tsx` | `@platform/offline/useOnlineStatus` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/SyncStatusBadge.tsx` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/components/SyncStatusBadge.tsx` | `@platform/sync/conflicts` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/hooks/useLocalBackup.ts` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/hooks/useLocalBackup.ts` | `@platform/desktop/downloadExport` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/hooks/useTransactionTemplatesData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/hooks/useTransactionTemplatesData.ts` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/hooks/useTransactionTemplatesData.ts` | `@platform/db/repositories/Repository` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/hooks/useTransactionTemplatesData.ts` | `@platform/db/generateLocalId` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/hooks/useTransactionTemplatesData.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/personalBackupExport.ts` | `@platform/desktop/downloadExport` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/settings/personalBackupExport.ts` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/sinking-funds/hooks/useSinkingFunds.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/sinking-funds/hooks/useSinkingFunds.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/subscriptions/hooks/useSubscriptionsData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/subscriptions/hooks/useSubscriptionsData.ts` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/subscriptions/hooks/useSubscriptionsData.ts` | `@platform/db/repositories/Repository` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/subscriptions/hooks/useSubscriptionsData.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/tags/TagsPage.tsx` | `@platform/offline/useOnlineStatus` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/tags/hooks/useTagsData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/tags/hooks/useTagsData.ts` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/tags/hooks/useTagsData.ts` | `@platform/db/repositories/Repository` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/tags/hooks/useTagsData.ts` | `@platform/db/generateLocalId` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/tags/hooks/useTagsData.ts` | `@platform/sync/syncEngine` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/tags/hooks/useTagsData.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/TransactionsPage.tsx` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/TransactionsPage.tsx` | `@platform/db/receiptMetadata` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/TransactionsPage.tsx` | `@platform/desktop/downloadExport` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/components/QuickAddDropdown.tsx` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/components/QuickAddDropdown.tsx` | `@platform/db/repositories/Repository` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/components/QuickAddDropdown.tsx` | `@platform/db/generateLocalId` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/components/ReceiptAttachments.tsx` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/components/ReceiptAttachments.tsx` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/components/ReceiptAttachments.tsx` | `@platform/db/receiptBlobCache` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/components/ReceiptAttachments.tsx` | `@platform/sync/receiptUploadQueue` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/components/ReceiptAttachments.tsx` | `@platform/db/receiptMetadata` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/components/ReceiptAttachments.tsx` | `@platform/offline/useOnlineStatus` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/hooks/useTransactionsData.ts` | `@platform/db/useLocalQuery` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/hooks/useTransactionsData.ts` | `@platform/db/localDbInstance` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/hooks/useTransactionsData.ts` | `@platform/db/repositories/Repository` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/hooks/useTransactionsData.ts` | `@platform/db/generateLocalId` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/features/transactions/hooks/useTransactionsData.ts` | `@platform/db/LocalDb` | features -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/accountBalances.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/accountBalances.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/backup.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/backup.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/backup.ts` | `@platform/db/generateLocalId` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/budgetProgress.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/budgetProgress.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/calendar.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/calendar.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/categorizationRules.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/categorizationRules.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/dashboard.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/dashboard.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/debtPayoff.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/debtPayoff.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/forecast.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/forecast.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/importPresets.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/importPresets.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/importPresets.ts` | `@platform/db/generateLocalId` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/importTransactions.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/importTransactions.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/importTransactions.ts` | `@platform/db/generateLocalId` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/reports.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/reports.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/savingsGoalProgress.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/savingsGoalProgress.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/sinkingFunds.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/sinkingFunds.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/splits.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/splits.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/splits.ts` | `@platform/db/generateLocalId` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/subscriptions.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/subscriptions.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/transactionSearch.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/transactionSearch.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/transfers.ts` | `@platform/db/LocalDb` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/transfers.ts` | `@platform/db/repositories/Repository` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/transfers.ts` | `@platform/db/generateLocalId` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/backup.ts` | `@lib/types/api` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/domain/backup.ts` | `@lib/appMode` | domain -> platform/lib (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/adapters/analytics/SqliteAnalyticsAdapter.ts` | `@platform/db/LocalDb` | adapters -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/adapters/analytics/TauriAnalyticsAdapter.ts` | `@platform/db/LocalDb` | adapters -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/adapters/analytics/createAnalyticsService.ts` | `@platform/db/bootstrapLocalDb` | adapters -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/adapters/analytics/createAnalyticsService.ts` | `@platform/db/localDbInstance` | adapters -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/adapters/demoData/SqliteStandaloneDemoDataAdapter.ts` | `@platform/db/LocalDb` | adapters -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/adapters/demoData/SqliteStandaloneDemoDataAdapter.ts` | `@platform/db/repositories/analyticsSeed` | adapters -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/adapters/demoData/createStandaloneDemoDataService.ts` | `@platform/db/localDbInstance` | adapters -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/adapters/envelope/SqliteEnvelopeLedgerAdapter.ts` | `@platform/db/LocalDb` | adapters -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/adapters/envelope/SqliteEnvelopeLedgerAdapter.ts` | `@platform/db/generateLocalId` | adapters -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/adapters/envelope/SqliteEnvelopeLedgerAdapter.ts` | `@platform/db/repositories/Repository` | adapters -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/adapters/envelope/createEnvelopeLedgerService.ts` | `@platform/db/localDbInstance` | adapters -> platform (pre-existing) | medium | allowlisted (follow-up #64) |
| `src/lib/secureStore.ts` | `@ports/security/SecureStore` | lib -> ports (pre-existing) | medium | allowlisted (follow-up #64) |

## Rust workspace findings

| Path | Finding | Severity | Disposition |
|---|---|---|---|
| `crates/analytics-domain/src/*` | No `rusqlite`/`sqlx`/`axum`/`tokio`/`tauri`/`hyper`/`reqwest`/`tower` imports found by expanded scan | n/a | pass |
| `crates/analytics-domain/Cargo.toml` | No forbidden infra dependencies | n/a | pass |
| `crates/analytics-sqlite/Cargo.toml` | Depends on `analytics-domain`; owns SQLite/sqlcipher adapter dependency | n/a | pass (expected) |
| `crates/kanegrowth-api/src/*` | No SQL keywords in non-migration source (existing invariant, expanded to all source files) | n/a | pass |

## Residual follow-ups

- Migrate allowlisted `features -> platform` imports behind ports/context/application services (tracked as #64 follow-up; see allowlist).
- Migrate allowlisted `domain -> platform/lib` local-DB-backed domain services to platform/application layer or extract ports (tracked as #64 follow-up; see allowlist).
- Migrate allowlisted `adapters -> platform` DB couplings behind ports (tracked as #64 follow-up; see allowlist).
- Invert `lib/secureStore.ts -> ports` dependency (tracked as #64 follow-up; see allowlist).
- Consider moving `platform/fx/fxSettings.ts` and `platform/fx/fxStorageEvents.ts` behind a small port if FX platform surface is further hardened (not required for #64).
- Add CI-level required-check wiring in repository settings if branch protection does not already require the existing `frontend`/`rust` jobs (workflow already runs the checks).
