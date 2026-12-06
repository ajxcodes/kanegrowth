import type { Migration } from './runMigrations'
import initSql from './sql/0001_init.sql?raw'
import localDomainEntitiesSql from './sql/0002_local_domain_entities.sql?raw'
import transactionTemplatesSql from './sql/0003_transaction_templates.sql?raw'
import receiptsSql from './sql/0004_receipts.sql?raw'
import analyticsExtensionsSql from './sql/0005_analytics_extensions.sql?raw'
import envelopeAssignmentsSql from './sql/0007_envelope_assignments.sql?raw'
import importPresetsSql from './sql/0010_import_presets.sql?raw'
import outboxActorSql from './sql/0011_outbox_actor.sql?raw'
import receiptSyncSql from './sql/0012_receipt_sync.sql?raw'

/**
 * The app's real, versioned schema history. Each entry's `up` runs the
 * matching `.sql` file (loaded as raw text via Vite's `?raw` import) inside
 * the single transaction `runMigrations` wraps around it. Add new versions by
 * appending a new `.sql` file + migration entry here - never edit a
 * previously-shipped version in place, since devices may already be at it.
 */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    up: async (tx) => {
      await tx.exec(initSql)
    },
  },
  {
    version: 2,
    up: async (tx) => {
      await tx.exec(localDomainEntitiesSql)
    },
  },
  {
    version: 3,
    up: async (tx) => {
      await tx.exec(transactionTemplatesSql)
    },
  },
  {
    version: 4,
    up: async (tx) => {
      await tx.exec(receiptsSql)
    },
  },
  {
    version: 5,
    up: async (tx) => {
      await tx.exec(analyticsExtensionsSql)
    },
  },
  {
    version: 7,
    up: async (tx) => {
      await tx.exec(envelopeAssignmentsSql)
    },
  },
  {
    version: 10,
    up: async (tx) => {
      await tx.exec(importPresetsSql)
    },
  },
  {
    version: 11,
    up: async (tx) => {
      await tx.exec(outboxActorSql)
    },
  },
  {
    version: 12,
    up: async (tx) => {
      await tx.exec(receiptSyncSql)
    },
  },
]
