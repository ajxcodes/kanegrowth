-- Migration 0010: per-account column-mapping presets.
--
-- New personal (userId-scoped, no workspaceId) syncable entity `importPreset` / `importPresets`,
-- offline-first and queued through the same outbox/sync pipeline as `categorizationRules`. Built-in
-- bank layouts are shipped as pure data in `shared/src/csvImport.ts` and are never persisted here;
-- only user-saved presets live in this table. Additive `CREATE TABLE IF NOT EXISTS` + indexes; no
-- data rewrite. Shared with `crates/kanegrowth-api` `MIGRATION_0010` (`include_str!`).

CREATE TABLE IF NOT EXISTS importPresets (
  _id TEXT PRIMARY KEY,
  userId TEXT NOT NULL,
  accountId TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  deletedAt TEXT,
  _localUpdatedAt TEXT NOT NULL,
  _dirty INTEGER NOT NULL DEFAULT 0,
  _syncState TEXT NOT NULL DEFAULT 'synced'
);
CREATE INDEX IF NOT EXISTS idx_importPresets_user_account_deleted ON importPresets (userId, accountId, deletedAt);
CREATE INDEX IF NOT EXISTS idx_importPresets_user_updated ON importPresets (userId, updatedAt, _id);
