mod common;
use common::*;
use serde_json::{json, Value};

fn register_token(port: u16, email: &str) -> String {
    let client = reqwest::blocking::Client::new();
    let reg = client
        .post(format!("http://127.0.0.1:{}/api/v1/auth/register", port))
        .json(&json!({"email":email,"password":"Password123!","fullName":"U"}))
        .send()
        .unwrap();
    let v: serde_json::Value = reg.json().unwrap();
    v["data"]["token"].as_str().unwrap().to_string()
}

fn register(port: u16, email: &str) -> Value {
    let client = reqwest::blocking::Client::new();
    let reg = client
        .post(format!("http://127.0.0.1:{}/api/v1/auth/register", port))
        .json(&json!({"email":email,"password":"Password123!","fullName":"U"}))
        .send()
        .unwrap();
    reg.json().unwrap()
}

#[test]
fn workspace_scope_isolation() {
    let db = temp_db("ws_iso");
    let mut srv = start_server(&db, 18121);
    wait_health(18121);
    let token_a = register_token(18121, "a@example.com");
    let token_b = register_token(18121, "b@example.com");
    let client = reqwest::blocking::Client::new();
    // create workspace as user a
    let ws_resp = client
        .post("http://127.0.0.1:18121/api/v1/workspaces")
        .bearer_auth(&token_a)
        .json(&json!({"name":"WS"}))
        .send()
        .unwrap();
    let wsv: serde_json::Value = ws_resp.json().unwrap();
    let ws_id = wsv["data"]["_id"].as_str().unwrap().to_string();

    // user b tries bootstrap with workspaceId -> 403
    let r = client
        .get(format!(
            "http://127.0.0.1:18121/api/v1/sync/bootstrap?workspaceId={}",
            ws_id
        ))
        .bearer_auth(&token_b)
        .send()
        .unwrap();
    assert_eq!(r.status().as_u16(), 403);

    // user b tries push with workspaceId -> 403
    let op = json!({
        "opId": "opx",
        "entity": "account",
        "operation": "create",
        "payload": {"_id":"accx","name":"Cash","type":"bank","currency":"USD","updatedAt":"2026-01-01T00:00:00Z"}
    });
    let r2 = client
        .post("http://127.0.0.1:18121/api/v1/sync/push")
        .bearer_auth(&token_b)
        .json(&json!({"workspaceId": ws_id, "ops":[op]}))
        .send()
        .unwrap();
    assert_eq!(r2.status().as_u16(), 403);
    let _ = srv.kill();
    let _ = srv.wait();
}

#[test]
fn workspace_dto_exposes_id_owner_and_members() {
    let db = temp_db("ws_dto");
    let mut srv = start_server(&db, 18137);
    wait_health(18137);
    let client = reqwest::blocking::Client::new();
    let reg = register(18137, "shape@example.com");
    let token = reg["data"]["token"].as_str().unwrap().to_string();
    let user_id = reg["data"]["user"]["_id"].as_str().unwrap().to_string();

    let list = client
        .get("http://127.0.0.1:18137/api/v1/workspaces")
        .bearer_auth(&token)
        .send()
        .unwrap();
    assert_eq!(list.status().as_u16(), 200);
    let listv: Value = list.json().unwrap();
    let workspace = &listv["data"][0];
    let workspace_id = workspace["_id"].as_str().unwrap().to_string();
    assert!(!workspace_id.is_empty());
    assert_eq!(workspace["ownerId"].as_str(), Some(user_id.as_str()));
    assert!(workspace.get("id").is_none());
    assert!(workspace.get("ownerUserId").is_none());
    let members = workspace["members"].as_array().unwrap();
    assert_eq!(members.len(), 1);
    assert_eq!(members[0]["userId"].as_str(), Some(user_id.as_str()));
    assert_eq!(members[0]["role"].as_str(), Some("owner"));

    let patched = client
        .patch(format!(
            "http://127.0.0.1:18137/api/v1/workspaces/{}",
            workspace_id
        ))
        .bearer_auth(&token)
        .json(&json!({"name":"Renamed Household"}))
        .send()
        .unwrap();
    assert_eq!(patched.status().as_u16(), 200);
    let patchedv: Value = patched.json().unwrap();
    assert_eq!(patchedv["data"]["name"].as_str(), Some("Renamed Household"));
    assert_eq!(
        patchedv["data"]["members"][0]["role"].as_str(),
        Some("owner")
    );

    let _ = srv.kill();
    let _ = srv.wait();
}

fn client() -> reqwest::blocking::Client {
    reqwest::blocking::Client::new()
}

fn create_workspace_for(port: u16, token: &str, name: &str) -> String {
    let resp = client()
        .post(format!("http://127.0.0.1:{}/api/v1/workspaces", port))
        .bearer_auth(token)
        .json(&json!({ "name": name }))
        .send()
        .unwrap();
    assert!(resp.status().is_success());
    let v: Value = resp.json().unwrap();
    v["data"]["_id"].as_str().unwrap().to_string()
}

fn invite_member(port: u16, token: &str, workspace_id: &str, email: &str, role: &str) -> Value {
    let resp = client()
        .post(format!(
            "http://127.0.0.1:{}/api/v1/workspaces/{}/members",
            port, workspace_id
        ))
        .bearer_auth(token)
        .json(&json!({ "email": email, "role": role }))
        .send()
        .unwrap();
    assert!(resp.status().is_success());
    resp.json().unwrap()
}

fn accept_invite(port: u16, token: &str, invite_id: &str) -> Value {
    let resp = client()
        .post(format!(
            "http://127.0.0.1:{}/api/v1/workspaces/invites/{}/accept",
            port, invite_id
        ))
        .bearer_auth(token)
        .send()
        .unwrap();
    assert!(resp.status().is_success());
    resp.json().unwrap()
}

/// Issue #23 TR-1: invite -> accept -> role change -> remove -> re-invite -> decline.
#[test]
fn workspace_invite_accept_and_member_management() {
    let db = temp_db("ws_invite_lifecycle");
    let mut srv = start_server(&db, 18171);
    wait_health(18171);
    let a = register(18171, "a@example.com");
    let b = register(18171, "b@example.com");
    let a_token = a["data"]["token"].as_str().unwrap().to_string();
    let b_token = b["data"]["token"].as_str().unwrap().to_string();
    let b_id = b["data"]["user"]["_id"].as_str().unwrap().to_string();

    let ws_id = create_workspace_for(18171, &a_token, "Household");
    let invite = invite_member(18171, &a_token, &ws_id, "b@example.com", "editor");
    assert_eq!(invite["data"]["role"].as_str(), Some("editor"));
    assert_eq!(invite["data"]["status"].as_str(), Some("pending"));

    let received = client()
        .get("http://127.0.0.1:18171/api/v1/workspaces/invites/received")
        .bearer_auth(&b_token)
        .send()
        .unwrap();
    let receivedv: Value = received.json().unwrap();
    assert_eq!(receivedv["data"].as_array().unwrap().len(), 1);
    let invite_id = receivedv["data"][0]["_id"].as_str().unwrap().to_string();

    let accepted = accept_invite(18171, &b_token, &invite_id);
    assert_eq!(accepted["data"]["members"].as_array().unwrap().len(), 2);
    assert!(accepted["data"]["members"]
        .as_array()
        .unwrap()
        .iter()
        .any(
            |m| m["userId"].as_str() == Some(b_id.as_str()) && m["role"].as_str() == Some("editor")
        ));

    // Owner demotes B to viewer, then removes them.
    let patched = client()
        .patch(format!(
            "http://127.0.0.1:18171/api/v1/workspaces/{}/members/{}",
            ws_id, b_id
        ))
        .bearer_auth(&a_token)
        .json(&json!({ "role": "viewer" }))
        .send()
        .unwrap();
    assert!(patched.status().is_success());
    let patchedv: Value = patched.json().unwrap();
    assert!(patchedv["data"]["members"]
        .as_array()
        .unwrap()
        .iter()
        .any(
            |m| m["userId"].as_str() == Some(b_id.as_str()) && m["role"].as_str() == Some("viewer")
        ));

    let removed = client()
        .delete(format!(
            "http://127.0.0.1:18171/api/v1/workspaces/{}/members/{}",
            ws_id, b_id
        ))
        .bearer_auth(&a_token)
        .send()
        .unwrap();
    assert!(removed.status().is_success());
    // The response is the pre-delete DTO (self-leave must still answer 200); the authoritative
    // member list comes from the next read.
    let owner_view = client()
        .get(format!(
            "http://127.0.0.1:18171/api/v1/workspaces/{}",
            ws_id
        ))
        .bearer_auth(&a_token)
        .send()
        .unwrap();
    let owner_viewv: Value = owner_view.json().unwrap();
    assert_eq!(owner_viewv["data"]["members"].as_array().unwrap().len(), 1);

    let b_list = client()
        .get("http://127.0.0.1:18171/api/v1/workspaces")
        .bearer_auth(&b_token)
        .send()
        .unwrap();
    let b_listv: Value = b_list.json().unwrap();
    assert!(!b_listv["data"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w["_id"].as_str() == Some(ws_id.as_str())));

    // Re-invite as viewer and decline.
    let re_invite = invite_member(18171, &a_token, &ws_id, "b@example.com", "viewer");
    let re_invite_id = re_invite["data"]["_id"].as_str().unwrap().to_string();
    let declined = client()
        .post(format!(
            "http://127.0.0.1:18171/api/v1/workspaces/invites/{}/decline",
            re_invite_id
        ))
        .bearer_auth(&b_token)
        .send()
        .unwrap();
    assert!(declined.status().is_success());
    let declined: Value = declined.json().unwrap();
    assert_eq!(declined["data"]["status"].as_str(), Some("declined"));

    let pending = client()
        .get(format!(
            "http://127.0.0.1:18171/api/v1/workspaces/{}/invites",
            ws_id
        ))
        .bearer_auth(&a_token)
        .send()
        .unwrap();
    let pendingv: Value = pending.json().unwrap();
    assert_eq!(pendingv["data"].as_array().unwrap().len(), 0);

    let _ = srv.kill();
    let _ = srv.wait();
}

/// Issue #23 TR-2: every management verb except accept/decline/self-leave is owner-only.
#[test]
fn workspace_management_rejects_non_owner() {
    let db = temp_db("ws_non_owner");
    let mut srv = start_server(&db, 18172);
    wait_health(18172);
    let a = register(18172, "owner-mgmt@example.com");
    let b = register(18172, "editor-mgmt@example.com");
    let a_token = a["data"]["token"].as_str().unwrap().to_string();
    let b_token = b["data"]["token"].as_str().unwrap().to_string();
    let a_id = a["data"]["user"]["_id"].as_str().unwrap().to_string();
    let b_id = b["data"]["user"]["_id"].as_str().unwrap().to_string();

    let ws_id = create_workspace_for(18172, &a_token, "Household");
    let invite = invite_member(18172, &a_token, &ws_id, "editor-mgmt@example.com", "editor");
    let invite_id = invite["data"]["_id"].as_str().unwrap().to_string();
    accept_invite(18172, &b_token, &invite_id);

    let invite = client()
        .post(format!(
            "http://127.0.0.1:18172/api/v1/workspaces/{}/members",
            ws_id
        ))
        .bearer_auth(&b_token)
        .json(&json!({ "email": "c@example.com", "role": "viewer" }))
        .send()
        .unwrap();
    assert_eq!(invite.status().as_u16(), 403);

    let pending = client()
        .get(format!(
            "http://127.0.0.1:18172/api/v1/workspaces/{}/invites",
            ws_id
        ))
        .bearer_auth(&b_token)
        .send()
        .unwrap();
    assert_eq!(pending.status().as_u16(), 403);

    let self_role = client()
        .patch(format!(
            "http://127.0.0.1:18172/api/v1/workspaces/{}/members/{}",
            ws_id, b_id
        ))
        .bearer_auth(&b_token)
        .json(&json!({ "role": "viewer" }))
        .send()
        .unwrap();
    assert_eq!(self_role.status().as_u16(), 403);

    let remove_owner = client()
        .delete(format!(
            "http://127.0.0.1:18172/api/v1/workspaces/{}/members/{}",
            ws_id, a_id
        ))
        .bearer_auth(&b_token)
        .send()
        .unwrap();
    assert_eq!(remove_owner.status().as_u16(), 403);

    let rename = client()
        .patch(format!(
            "http://127.0.0.1:18172/api/v1/workspaces/{}",
            ws_id
        ))
        .bearer_auth(&b_token)
        .json(&json!({ "name": "Hijacked" }))
        .send()
        .unwrap();
    assert_eq!(rename.status().as_u16(), 403);

    let leave = client()
        .delete(format!(
            "http://127.0.0.1:18172/api/v1/workspaces/{}/members/{}",
            ws_id, b_id
        ))
        .bearer_auth(&b_token)
        .send()
        .unwrap();
    assert_eq!(leave.status().as_u16(), 200);

    let owner_view = client()
        .get(format!(
            "http://127.0.0.1:18172/api/v1/workspaces/{}",
            ws_id
        ))
        .bearer_auth(&a_token)
        .send()
        .unwrap();
    let owner_viewv: Value = owner_view.json().unwrap();
    assert_eq!(owner_viewv["data"]["members"].as_array().unwrap().len(), 1);

    let _ = srv.kill();
    let _ = srv.wait();
}

fn push_transaction(
    port: u16,
    token: &str,
    workspace_id: &str,
    op_id: &str,
    operation: &str,
    actor_id: Option<&str>,
    payload: Value,
) -> Value {
    let mut op = json!({
        "opId": op_id,
        "entity": "transaction",
        "operation": operation,
        "baseUpdatedAt": null,
        "payload": payload,
    });
    if let Some(actor) = actor_id {
        op["actorId"] = json!(actor);
    }
    let resp = client()
        .post(format!("http://127.0.0.1:{}/api/v1/sync/push", port))
        .bearer_auth(token)
        .json(&json!({ "workspaceId": workspace_id, "ops": [op] }))
        .send()
        .unwrap();
    resp.json().unwrap()
}

/// Issue #23 TR-9: one activity row per applied op, newest-first, replay-deduplicated.
#[test]
fn workspace_activity_log_lists_attributed_ops_without_replay_duplicates() {
    let db = temp_db("ws_activity_log");
    let mut srv = start_server(&db, 18173);
    wait_health(18173);
    let a = register(18173, "act-a@example.com");
    let b = register(18173, "act-b@example.com");
    let a_token = a["data"]["token"].as_str().unwrap().to_string();
    let b_token = b["data"]["token"].as_str().unwrap().to_string();
    let b_id = b["data"]["user"]["_id"].as_str().unwrap().to_string();

    let ws_id = create_workspace_for(18173, &a_token, "Household");
    let invite = invite_member(18173, &a_token, &ws_id, "act-b@example.com", "editor");
    let invite_id = invite["data"]["_id"].as_str().unwrap().to_string();
    accept_invite(18173, &b_token, &invite_id);

    let created = json!({
        "_id": "tx-activity",
        "title": "Groceries",
        "type": "expense",
        "status": "posted",
        "amount": 1500,
        "date": "2026-11-30",
        "accountId": "acc-activity",
        "categoryId": "cat-activity",
        "updatedAt": "2026-11-30T00:00:00Z"
    });
    let pushed = push_transaction(
        18173,
        &b_token,
        &ws_id,
        "act-op-create",
        "create",
        Some(&b_id),
        created.clone(),
    );
    assert_eq!(
        pushed["data"]["results"][0]["status"].as_str(),
        Some("applied")
    );

    let activity = client()
        .get(format!(
            "http://127.0.0.1:18173/api/v1/workspaces/{}/activity",
            ws_id
        ))
        .bearer_auth(&a_token)
        .send()
        .unwrap();
    let v: Value = activity.json().unwrap();
    assert_eq!(v["data"].as_array().unwrap().len(), 1);
    assert_eq!(v["data"][0]["actorId"].as_str(), Some(b_id.as_str()));
    assert_eq!(v["data"][0]["entity"].as_str(), Some("transaction"));
    assert_eq!(v["data"][0]["operation"].as_str(), Some("create"));
    assert_eq!(
        v["data"][0]["summary"].as_str(),
        Some("added transaction \"Groceries\"")
    );

    // Replaying the same opId is a noop and adds no second row.
    let replayed = push_transaction(
        18173,
        &b_token,
        &ws_id,
        "act-op-create",
        "create",
        Some(&b_id),
        created,
    );
    assert_eq!(
        replayed["data"]["results"][0]["status"].as_str(),
        Some("noop")
    );
    let after_replay = client()
        .get(format!(
            "http://127.0.0.1:18173/api/v1/workspaces/{}/activity",
            ws_id
        ))
        .bearer_auth(&a_token)
        .send()
        .unwrap();
    let after_replayv: Value = after_replay.json().unwrap();
    assert_eq!(after_replayv["data"].as_array().unwrap().len(), 1);

    // A second applied op appends a newer row.
    let updated = json!({
        "_id": "tx-activity",
        "title": "Groceries",
        "type": "expense",
        "status": "posted",
        "amount": 2500,
        "date": "2026-11-30",
        "accountId": "acc-activity",
        "categoryId": "cat-activity",
        "updatedAt": "2026-11-30T01:00:00Z"
    });
    let pushed_update = push_transaction(
        18173,
        &b_token,
        &ws_id,
        "act-op-update",
        "update",
        Some(&b_id),
        updated,
    );
    assert_eq!(
        pushed_update["data"]["results"][0]["status"].as_str(),
        Some("applied")
    );

    let activity2 = client()
        .get(format!(
            "http://127.0.0.1:18173/api/v1/workspaces/{}/activity",
            ws_id
        ))
        .bearer_auth(&a_token)
        .send()
        .unwrap();
    let v: Value = activity2.json().unwrap();
    assert_eq!(v["data"].as_array().unwrap().len(), 2);
    assert_eq!(v["data"][0]["operation"].as_str(), Some("update"));
    assert_eq!(
        v["data"][1]["summary"].as_str(),
        Some("added transaction \"Groceries\"")
    );

    let _ = srv.kill();
    let _ = srv.wait();
}

/// Issue #23 TR-10: the activity log is member-only, not an empty 200 for outsiders.
#[test]
fn workspace_activity_requires_membership() {
    let db = temp_db("ws_activity_forbidden");
    let mut srv = start_server(&db, 18174);
    wait_health(18174);
    let a = register(18174, "act-owner@example.com");
    let outsider = register(18174, "act-outsider@example.com");
    let a_token = a["data"]["token"].as_str().unwrap().to_string();
    let outsider_token = outsider["data"]["token"].as_str().unwrap().to_string();
    let ws_id = create_workspace_for(18174, &a_token, "Household");

    let r = client()
        .get(format!(
            "http://127.0.0.1:18174/api/v1/workspaces/{}/activity",
            ws_id
        ))
        .bearer_auth(&outsider_token)
        .send()
        .unwrap();
    assert_eq!(r.status().as_u16(), 403);

    let _ = srv.kill();
    let _ = srv.wait();
}
