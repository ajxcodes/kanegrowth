-- Household membership invites, workspace activity attribution (issue #23).

CREATE TABLE IF NOT EXISTS workspace_invites (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  inviter_user_id TEXT NOT NULL,
  invitee_user_id TEXT NOT NULL,
  invitee_email TEXT,
  role TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (workspace_id) REFERENCES workspaces (id) ON DELETE CASCADE,
  FOREIGN KEY (inviter_user_id) REFERENCES users (id) ON DELETE CASCADE,
  FOREIGN KEY (invitee_user_id) REFERENCES users (id) ON DELETE CASCADE
);
-- At most one outstanding invite per person per workspace; accepted/declined rows are history.
CREATE UNIQUE INDEX IF NOT EXISTS idx_workspace_invites_pending
  ON workspace_invites (workspace_id, invitee_user_id)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_workspace_invites_invitee
  ON workspace_invites (invitee_user_id, status);

CREATE TABLE IF NOT EXISTS activity_log (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT,
  entity TEXT NOT NULL,
  record_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (workspace_id) REFERENCES workspaces (id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_activity_workspace_created
  ON activity_log (workspace_id, created_at DESC);

ALTER TABLE sync_operations ADD COLUMN actor_id TEXT;
