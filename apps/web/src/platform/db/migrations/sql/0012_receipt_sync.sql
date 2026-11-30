-- Migration 0012: synced receipt metadata + transaction receipts (issue #25).
--
-- A receipt is a blob (owned by the server's `DocumentStore`) plus this metadata row. Only the
-- metadata is a synced document: `/sync/push` is a JSON-op channel, so the bytes travel through
-- the purpose-built multipart upload queue instead (`sync/receiptUploadQueue.ts`). The
-- `transactionReceipts` join is a synced document rather than a bare join table so an attach on
-- one device reaches another through `/sync/pull`. Shared with `crates/kanegrowth-api`
-- `MIGRATION_0012` (`include_str!`).

CREATE TABLE IF NOT EXISTS receipts (
  _id TEXT PRIMARY KEY,
  userId TEXT NOT NULL,
  workspaceId TEXT,
  originalFilename TEXT NOT NULL DEFAULT '',
  mimeType TEXT NOT NULL DEFAULT 'application/octet-stream',
  size INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  store TEXT NOT NULL DEFAULT 'local',
  externalId TEXT,
  status TEXT NOT NULL DEFAULT 'available',
  createdAt TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL DEFAULT '{}',
  updatedAt TEXT NOT NULL,
  deletedAt TEXT,
  _localUpdatedAt TEXT NOT NULL DEFAULT '',
  _dirty INTEGER NOT NULL DEFAULT 0,
  _syncState TEXT NOT NULL DEFAULT 'synced'
);
CREATE INDEX IF NOT EXISTS idx_receipts_workspace_sha ON receipts (workspaceId, sha256);
CREATE INDEX IF NOT EXISTS idx_receipts_workspace_updated ON receipts (workspaceId, updatedAt, _id);

CREATE TABLE IF NOT EXISTS transactionReceipts (
  _id TEXT PRIMARY KEY,
  userId TEXT NOT NULL,
  workspaceId TEXT,
  transactionId TEXT NOT NULL,
  receiptId TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  updatedAt TEXT NOT NULL,
  deletedAt TEXT,
  _localUpdatedAt TEXT NOT NULL DEFAULT '',
  _dirty INTEGER NOT NULL DEFAULT 0,
  _syncState TEXT NOT NULL DEFAULT 'synced'
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_transaction_receipts_pair ON transactionReceipts (transactionId, receiptId);
CREATE INDEX IF NOT EXISTS idx_transaction_receipts_receipt ON transactionReceipts (receiptId);
CREATE INDEX IF NOT EXISTS idx_transaction_receipts_workspace_updated ON transactionReceipts (workspaceId, updatedAt, _id);
