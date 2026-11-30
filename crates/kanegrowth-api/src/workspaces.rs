use crate::db::Db;
use crate::models::{WorkspaceActivityDto, WorkspaceDto, WorkspaceInviteDto, WorkspaceMemberDto};
use crate::util::now_iso;
use rusqlite::params;
use uuid::Uuid;

fn normalise_role(role: &str) -> String {
    match role {
        "owner" => "owner".to_string(),
        "editor" => "editor".to_string(),
        _ => "viewer".to_string(),
    }
}

fn load_members(conn: &rusqlite::Connection, workspace_id: &str) -> Vec<WorkspaceMemberDto> {
    let mut stmt = match conn.prepare(
        "SELECT wm.user_id, wm.role, u.full_name, u.email FROM workspace_members wm \
         LEFT JOIN users u ON u.id = wm.user_id WHERE wm.workspace_id = ?1 \
         ORDER BY wm.created_at ASC, wm.user_id ASC",
    ) {
        Ok(stmt) => stmt,
        Err(_) => return Vec::new(),
    };
    let rows = match stmt.query_map(params![workspace_id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, Option<String>>(2)?,
            r.get::<_, Option<String>>(3)?,
        ))
    }) {
        Ok(rows) => rows,
        Err(_) => return Vec::new(),
    };
    rows.filter_map(|row| row.ok())
        .map(|(user_id, role, full_name, email)| WorkspaceMemberDto {
            user_id,
            role: normalise_role(&role),
            full_name,
            email,
        })
        .collect()
}

fn workspace_dto(
    conn: &rusqlite::Connection,
    id: String,
    name: String,
    owner_id: String,
    created_at: String,
    updated_at: String,
) -> WorkspaceDto {
    let members = load_members(conn, &id);
    WorkspaceDto {
        id,
        name,
        owner_id,
        members,
        created_at,
        updated_at,
    }
}

pub fn create_workspace(db: &Db, user_id: &str, name: &str) -> Result<WorkspaceDto, String> {
    let conn = crate::db::conn(db);
    let id = Uuid::new_v4().to_string();
    let now = now_iso();
    conn.execute(
        "INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES (?1,?2,?3,?4,?4)",
        params![id, name, user_id, now],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?1,?2,'owner',?3)",
        params![id, user_id, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(workspace_dto(
        &conn,
        id,
        name.to_string(),
        user_id.to_string(),
        now.clone(),
        now,
    ))
}

pub fn list_workspaces(db: &Db, user_id: &str) -> Result<Vec<WorkspaceDto>, String> {
    let conn = crate::db::conn(db);
    let rows: Vec<(String, String, String, String, String)> = {
        let mut stmt = conn
            .prepare("SELECT w.id, w.name, w.owner_user_id, w.created_at, w.updated_at FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id WHERE wm.user_id = ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![user_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };

    Ok(rows
        .into_iter()
        .map(|(id, name, owner_id, created_at, updated_at)| {
            workspace_dto(&conn, id, name, owner_id, created_at, updated_at)
        })
        .collect())
}

pub fn role_for_conn(
    conn: &rusqlite::Connection,
    workspace_id: &str,
    user_id: &str,
) -> Option<String> {
    conn.query_row(
        "SELECT role FROM workspace_members WHERE workspace_id = ?1 AND user_id = ?2",
        params![workspace_id, user_id],
        |r| r.get::<_, String>(0),
    )
    .ok()
    .map(|role| normalise_role(&role))
}

pub fn role_for(db: &Db, workspace_id: &str, user_id: &str) -> Option<String> {
    let conn = crate::db::conn(db);
    role_for_conn(&conn, workspace_id, user_id)
}

pub fn is_member_conn(conn: &rusqlite::Connection, workspace_id: &str, user_id: &str) -> bool {
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM workspace_members WHERE workspace_id = ?1 AND user_id = ?2",
            params![workspace_id, user_id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    count > 0
}

pub fn is_member(db: &Db, workspace_id: &str, user_id: &str) -> bool {
    let conn = crate::db::conn(db);
    is_member_conn(&conn, workspace_id, user_id)
}

pub fn can_edit_conn(conn: &rusqlite::Connection, workspace_id: &str, user_id: &str) -> bool {
    matches!(
        role_for_conn(conn, workspace_id, user_id).as_deref(),
        Some("owner") | Some("editor")
    )
}

pub fn can_edit(db: &Db, workspace_id: &str, user_id: &str) -> bool {
    let conn = crate::db::conn(db);
    can_edit_conn(&conn, workspace_id, user_id)
}

fn workspace_dto_by_id_conn(
    conn: &rusqlite::Connection,
    workspace_id: &str,
) -> Result<WorkspaceDto, String> {
    let (id, name, owner_id, created_at, updated_at): (String, String, String, String, String) =
        conn.query_row(
            "SELECT id, name, owner_user_id, created_at, updated_at FROM workspaces WHERE id = ?1",
            params![workspace_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .map_err(|_| "not_found".to_string())?;
    Ok(workspace_dto(
        conn, id, name, owner_id, created_at, updated_at,
    ))
}

/// Builds the workspace DTO without a requester check. Internal only: `remove_member` captures
/// the response before a self-leave deletes the caller's membership, so the caller is no longer a
/// member by the time the handler would otherwise call `get_workspace` (which would return 403).
fn workspace_dto_by_id(db: &Db, workspace_id: &str) -> Result<WorkspaceDto, String> {
    let conn = crate::db::conn(db);
    workspace_dto_by_id_conn(&conn, workspace_id)
}

pub fn get_workspace(db: &Db, workspace_id: &str, user_id: &str) -> Result<WorkspaceDto, String> {
    if !is_member(db, workspace_id, user_id) {
        return Err("forbidden".to_string());
    }
    let conn = crate::db::conn(db);
    let (id, name, owner_id, created_at, updated_at): (String, String, String, String, String) =
        conn.query_row(
            "SELECT id, name, owner_user_id, created_at, updated_at FROM workspaces WHERE id = ?1",
            params![workspace_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .map_err(|e| e.to_string())?;
    Ok(workspace_dto(
        &conn, id, name, owner_id, created_at, updated_at,
    ))
}

pub fn update_workspace(
    db: &Db,
    workspace_id: &str,
    user_id: &str,
    name: &str,
) -> Result<WorkspaceDto, String> {
    if role_for(db, workspace_id, user_id).as_deref() != Some("owner") {
        return Err("forbidden".to_string());
    }
    {
        let conn = crate::db::conn(db);
        let now = now_iso();
        conn.execute(
            "UPDATE workspaces SET name = ?1, updated_at = ?2 WHERE id = ?3",
            params![name, now, workspace_id],
        )
        .map_err(|e| e.to_string())?;
    }
    get_workspace(db, workspace_id, user_id)
}

// --- household invites (issue #23) ---

fn invite_dto_by_id_conn(
    conn: &rusqlite::Connection,
    invite_id: &str,
) -> Result<WorkspaceInviteDto, String> {
    conn.query_row(
        "SELECT i.id, i.workspace_id, w.name, i.inviter_user_id, \
         COALESCE(NULLIF(TRIM(u.full_name),''), u.email), u.email, \
         i.invitee_user_id, i.invitee_email, i.role, i.status, i.created_at \
         FROM workspace_invites i \
         JOIN workspaces w ON w.id = i.workspace_id \
         LEFT JOIN users u ON u.id = i.inviter_user_id \
         WHERE i.id = ?1",
        params![invite_id],
        |r| {
            Ok(WorkspaceInviteDto {
                id: r.get(0)?,
                workspace_id: r.get(1)?,
                workspace_name: r.get(2)?,
                inviter_user_id: r.get(3)?,
                inviter_name: r.get(4)?,
                inviter_email: r.get(5)?,
                invitee_user_id: r.get(6)?,
                invitee_email: r.get(7)?,
                role: normalise_role(&r.get::<_, String>(8)?),
                status: r.get(9)?,
                created_at: r.get(10)?,
            })
        },
    )
    .map_err(|_| "not_found".to_string())
}

fn query_invite_ids(
    conn: &rusqlite::Connection,
    sql: &str,
    arg: &str,
) -> Result<Vec<String>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![arg], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn create_invite(
    db: &Db,
    workspace_id: &str,
    inviter_id: &str,
    email: &str,
    role: &str,
) -> Result<WorkspaceInviteDto, String> {
    let conn = crate::db::conn(db);
    if role_for_conn(&conn, workspace_id, inviter_id).as_deref() != Some("owner") {
        return Err("forbidden".to_string());
    }
    let role = match role.trim() {
        "editor" => "editor",
        "viewer" => "viewer",
        _ => return Err("invalid role".to_string()),
    };
    let email = email.trim();
    if email.is_empty() {
        return Err("user not found".to_string());
    }
    let invitee: Option<(String, String)> = conn
        .query_row(
            "SELECT id, email FROM users WHERE lower(email) = lower(?1)",
            params![email],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();
    let (invitee_id, invitee_email) = invitee.ok_or_else(|| "user not found".to_string())?;
    if is_member_conn(&conn, workspace_id, &invitee_id) {
        return Err("already a member".to_string());
    }
    let pending: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM workspace_invites WHERE workspace_id = ?1 AND invitee_user_id = ?2 AND status = 'pending'",
            params![workspace_id, invitee_id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    if pending > 0 {
        return Err("invite already pending".to_string());
    }
    let id = Uuid::new_v4().to_string();
    let now = now_iso();
    conn.execute(
        "INSERT INTO workspace_invites (id, workspace_id, inviter_user_id, invitee_user_id, invitee_email, role, status, created_at, updated_at) \
         VALUES (?1,?2,?3,?4,?5,?6,'pending',?7,?7)",
        params![id, workspace_id, inviter_id, invitee_id, invitee_email, role, now],
    )
    .map_err(|e| e.to_string())?;
    invite_dto_by_id_conn(&conn, &id)
}

pub fn list_pending_invites(
    db: &Db,
    workspace_id: &str,
    requester_id: &str,
) -> Result<Vec<WorkspaceInviteDto>, String> {
    let conn = crate::db::conn(db);
    if role_for_conn(&conn, workspace_id, requester_id).as_deref() != Some("owner") {
        return Err("forbidden".to_string());
    }
    let ids = query_invite_ids(
        &conn,
        "SELECT id FROM workspace_invites WHERE workspace_id = ?1 AND status = 'pending' \
         ORDER BY created_at DESC, rowid DESC",
        workspace_id,
    )?;
    ids.iter()
        .map(|id| invite_dto_by_id_conn(&conn, id))
        .collect()
}

pub fn list_received_invites(db: &Db, user_id: &str) -> Result<Vec<WorkspaceInviteDto>, String> {
    let conn = crate::db::conn(db);
    let ids = query_invite_ids(
        &conn,
        "SELECT id FROM workspace_invites WHERE invitee_user_id = ?1 AND status = 'pending' \
         ORDER BY created_at DESC, rowid DESC",
        user_id,
    )?;
    ids.iter()
        .map(|id| invite_dto_by_id_conn(&conn, id))
        .collect()
}

pub fn accept_invite(db: &Db, invite_id: &str, user_id: &str) -> Result<WorkspaceDto, String> {
    let conn = crate::db::conn(db);
    let (workspace_id, invitee_user_id, role, status): (String, String, String, String) = conn
        .query_row(
            "SELECT workspace_id, invitee_user_id, role, status FROM workspace_invites WHERE id = ?1",
            params![invite_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|_| "not_found".to_string())?;
    if status != "pending" {
        return Err("not_found".to_string());
    }
    if invitee_user_id != user_id {
        return Err("forbidden".to_string());
    }
    // Never downgrade an existing owner row with an invite role.
    if role_for_conn(&conn, &workspace_id, user_id).as_deref() != Some("owner") {
        conn.execute(
            "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?1,?2,?3,?4) \
             ON CONFLICT(workspace_id, user_id) DO UPDATE SET role = excluded.role",
            params![workspace_id, user_id, normalise_role(&role), now_iso()],
        )
        .map_err(|e| e.to_string())?;
    }
    conn.execute(
        "UPDATE workspace_invites SET status = 'accepted', updated_at = ?1 WHERE id = ?2",
        params![now_iso(), invite_id],
    )
    .map_err(|e| e.to_string())?;
    workspace_dto_by_id_conn(&conn, &workspace_id)
}

pub fn decline_invite(
    db: &Db,
    invite_id: &str,
    user_id: &str,
) -> Result<WorkspaceInviteDto, String> {
    let conn = crate::db::conn(db);
    let (invitee_user_id, status): (String, String) = conn
        .query_row(
            "SELECT invitee_user_id, status FROM workspace_invites WHERE id = ?1",
            params![invite_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "not_found".to_string())?;
    if status != "pending" {
        return Err("not_found".to_string());
    }
    if invitee_user_id != user_id {
        return Err("forbidden".to_string());
    }
    conn.execute(
        "UPDATE workspace_invites SET status = 'declined', updated_at = ?1 WHERE id = ?2",
        params![now_iso(), invite_id],
    )
    .map_err(|e| e.to_string())?;
    invite_dto_by_id_conn(&conn, invite_id)
}

pub fn update_member_role(
    db: &Db,
    workspace_id: &str,
    requester_id: &str,
    member_id: &str,
    role: &str,
) -> Result<WorkspaceDto, String> {
    let conn = crate::db::conn(db);
    if role_for_conn(&conn, workspace_id, requester_id).as_deref() != Some("owner") {
        return Err("forbidden".to_string());
    }
    let role = match role.trim() {
        "editor" => "editor",
        "viewer" => "viewer",
        _ => return Err("invalid role".to_string()),
    };
    let target_role =
        role_for_conn(&conn, workspace_id, member_id).ok_or_else(|| "not_found".to_string())?;
    if target_role == "owner" {
        return Err("forbidden".to_string());
    }
    conn.execute(
        "UPDATE workspace_members SET role = ?1 WHERE workspace_id = ?2 AND user_id = ?3",
        params![role, workspace_id, member_id],
    )
    .map_err(|e| e.to_string())?;
    workspace_dto_by_id_conn(&conn, workspace_id)
}

pub fn remove_member(
    db: &Db,
    workspace_id: &str,
    requester_id: &str,
    member_id: &str,
) -> Result<WorkspaceDto, String> {
    let requester_role = role_for(db, workspace_id, requester_id);
    if requester_id == member_id {
        // A member may leave, but the owner cannot remove themselves: a workspace must never
        // lose its owner through this endpoint.
        match requester_role.as_deref() {
            Some("owner") | None => return Err("forbidden".to_string()),
            Some(_) => {}
        }
    } else {
        if requester_role.as_deref() != Some("owner") {
            return Err("forbidden".to_string());
        }
        let target_role =
            role_for(db, workspace_id, member_id).ok_or_else(|| "not_found".to_string())?;
        if target_role == "owner" {
            return Err("forbidden".to_string());
        }
    }
    // Capture the response before deleting: after a self-leave the caller is no longer a member,
    // so a post-delete `get_workspace` would answer forbidden.
    let dto = workspace_dto_by_id(db, workspace_id)?;
    let conn = crate::db::conn(db);
    conn.execute(
        "DELETE FROM workspace_members WHERE workspace_id = ?1 AND user_id = ?2",
        params![workspace_id, member_id],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM workspace_invites WHERE workspace_id = ?1 AND invitee_user_id = ?2 AND status = 'pending'",
        params![workspace_id, member_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(dto)
}

// --- workspace activity log (issue #23) ---

pub fn user_display_name(conn: &rusqlite::Connection, user_id: &str) -> Option<String> {
    conn.query_row(
        "SELECT COALESCE(NULLIF(TRIM(full_name),''), email) FROM users WHERE id = ?1",
        params![user_id],
        |r| r.get::<_, Option<String>>(0),
    )
    .ok()
    .flatten()
}

pub fn activity_summary(
    entity: &str,
    operation: &str,
    payload: &serde_json::Value,
    record_id: &str,
) -> String {
    let verb = match operation {
        "create" => "added",
        "update" => "updated",
        "delete" => "deleted",
        _ => "changed",
    };
    let noun = match entity {
        "savingsGoal" => "savings goal",
        "recurringRule" => "recurring rule",
        "envelopeAssignment" => "envelope assignment",
        "categorizationRule" => "categorization rule",
        "savingsGoalContribution" => "savings goal contribution",
        "transactionTemplate" => "transaction template",
        "importPreset" => "import preset",
        other => other,
    };
    let label = payload
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            payload
                .get("name")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
        });
    match label {
        Some(label) => format!("{verb} {noun} \"{label}\""),
        None => format!("{verb} {noun} {record_id}"),
    }
}

#[allow(clippy::too_many_arguments)]
pub fn record_activity(
    conn: &rusqlite::Connection,
    workspace_id: &str,
    actor_id: &str,
    actor_name: Option<&str>,
    entity: &str,
    record_id: &str,
    operation: &str,
    summary: &str,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO activity_log (id, workspace_id, actor_id, actor_name, entity, record_id, operation, summary, created_at) \
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![
            Uuid::new_v4().to_string(),
            workspace_id,
            actor_id,
            actor_name,
            entity,
            record_id,
            operation,
            summary,
            now_iso()
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn list_activity(
    db: &Db,
    workspace_id: &str,
    requester_id: &str,
    limit: Option<i64>,
) -> Result<Vec<WorkspaceActivityDto>, String> {
    if !is_member(db, workspace_id, requester_id) {
        return Err("forbidden".to_string());
    }
    let limit = limit.unwrap_or(50).clamp(1, 200);
    let conn = crate::db::conn(db);
    let mut stmt = conn
        .prepare(
            "SELECT a.id, a.workspace_id, a.actor_id, \
             COALESCE(NULLIF(TRIM(u.full_name),''), u.email, a.actor_name, a.actor_id), \
             a.entity, a.record_id, a.operation, a.summary, a.created_at \
             FROM activity_log a LEFT JOIN users u ON u.id = a.actor_id \
             WHERE a.workspace_id = ?1 \
             ORDER BY a.created_at DESC, a.rowid DESC LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![workspace_id, limit], |r| {
            Ok(WorkspaceActivityDto {
                id: r.get(0)?,
                workspace_id: r.get(1)?,
                actor_id: r.get(2)?,
                actor_name: r.get(3)?,
                entity: r.get(4)?,
                record_id: r.get(5)?,
                operation: r.get(6)?,
                summary: r.get(7)?,
                created_at: r.get(8)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}
