mod common;
use common::*;
use serde_json::json;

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

#[test]
fn bootstrap_returns_checkpoint() {
    let db = temp_db("sync_boot");
    let mut srv = start_server(&db, 18111);
    wait_health(18111);
    let token = register_token(18111, "s@example.com");
    let client = reqwest::blocking::Client::new();
    let resp = client
        .get("http://127.0.0.1:18111/api/v1/sync/bootstrap")
        .bearer_auth(&token)
        .send()
        .unwrap();
    assert!(resp.status().is_success());
    let v: serde_json::Value = resp.json().unwrap();
    let ckpt = v["data"]["checkpoint"].as_str().unwrap();
    assert!(!ckpt.is_empty());
    // all 12 entity arrays
    for field in [
        "accounts",
        "transactions",
        "categories",
        "budgets",
        "savingsGoals",
        "tags",
        "recurringRules",
        "categorizationRules",
        "savingsGoalContributions",
        "transactionTemplates",
        "envelopeAssignments",
        "importPresets",
    ] {
        assert!(v["data"][field].is_array(), "missing {}", field);
    }
    let _ = srv.kill();
    let _ = srv.wait();
}

#[test]
fn push_idempotent_replay() {
    let db = temp_db("sync_idem");
    let mut srv = start_server(&db, 18112);
    wait_health(18112);
    let token = register_token(18112, "i@example.com");
    let client = reqwest::blocking::Client::new();
    let op = json!({
        "opId": "op1",
        "entity": "account",
        "operation": "create",
        "baseUpdatedAt": null,
        "payload": {"_id":"acc1","name":"Cash","type":"bank","currency":"USD","currentBalance":10,"userId":"x","updatedAt":"2026-01-01T00:00:00Z"}
    });
    let body = json!({"ops":[op.clone()]});
    let r1 = client
        .post("http://127.0.0.1:18112/api/v1/sync/push")
        .bearer_auth(&token)
        .json(&body)
        .send()
        .unwrap();
    assert!(r1.status().is_success());
    let v1: serde_json::Value = r1.json().unwrap();
    let res1 = &v1["data"]["results"][0];
    assert_eq!(res1["status"].as_str(), Some("applied"));
    let rid1 = res1["resultId"].as_str().map(|s| s.to_string());

    // replay same opId
    let r2 = client
        .post("http://127.0.0.1:18112/api/v1/sync/push")
        .bearer_auth(&token)
        .json(&body)
        .send()
        .unwrap();
    let v2: serde_json::Value = r2.json().unwrap();
    let res2 = &v2["data"]["results"][0];
    assert_eq!(res2["status"].as_str(), Some("noop"));
    assert_eq!(res2["resultId"].as_str().map(|s| s.to_string()), rid1);
    let _ = srv.kill();
    let _ = srv.wait();
}

#[test]
fn push_update_conflict_returns_server_doc() {
    let db = temp_db("sync_conflict");
    let mut srv = start_server(&db, 18113);
    wait_health(18113);
    let token = register_token(18113, "c@example.com");
    let client = reqwest::blocking::Client::new();
    // create initial
    let op_create = json!({
        "opId": "oc",
        "entity": "account",
        "operation": "create",
        "payload": {"_id":"acc2","name":"Cash","type":"bank","currency":"USD","currentBalance":10,"updatedAt":"2026-01-01T00:00:00Z"}
    });
    let _ = client
        .post("http://127.0.0.1:18113/api/v1/sync/push")
        .bearer_auth(&token)
        .json(&json!({"ops":[op_create]}))
        .send()
        .unwrap();
    // update with stale baseUpdatedAt
    let op_update = json!({
        "opId": "ou",
        "entity": "account",
        "operation": "update",
        "baseUpdatedAt": "2025-01-01T00:00:00Z",
        "payload": {"_id":"acc2","name":"Cash2","type":"bank","currency":"USD","currentBalance":20,"updatedAt":"2026-02-02T00:00:00Z"}
    });
    let r = client
        .post("http://127.0.0.1:18113/api/v1/sync/push")
        .bearer_auth(&token)
        .json(&json!({"ops":[op_update]}))
        .send()
        .unwrap();
    let v: serde_json::Value = r.json().unwrap();
    let res = &v["data"]["results"][0];
    assert_eq!(res["status"].as_str(), Some("conflict"));
    assert_eq!(res["conflict"]["serverDoc"]["_id"].as_str(), Some("acc2"));
    let _ = srv.kill();
    let _ = srv.wait();
}

#[test]
fn push_delete_always_applies() {
    let db = temp_db("sync_delete");
    let mut srv = start_server(&db, 18114);
    wait_health(18114);
    let token = register_token(18114, "d@example.com");
    let client = reqwest::blocking::Client::new();
    let op_create = json!({
        "opId": "ocd",
        "entity": "account",
        "operation": "create",
        "payload": {"_id":"acc3","name":"Cash","type":"bank","currency":"USD","currentBalance":10,"updatedAt":"2026-01-01T00:00:00Z"}
    });
    let _ = client
        .post("http://127.0.0.1:18114/api/v1/sync/push")
        .bearer_auth(&token)
        .json(&json!({"ops":[op_create]}))
        .send()
        .unwrap();
    let op_delete = json!({
        "opId": "odd",
        "entity": "account",
        "operation": "delete",
        "payload": {"_id":"acc3","deletedAt":"2026-02-02T00:00:00Z"}
    });
    let r = client
        .post("http://127.0.0.1:18114/api/v1/sync/push")
        .bearer_auth(&token)
        .json(&json!({"ops":[op_delete]}))
        .send()
        .unwrap();
    let v: serde_json::Value = r.json().unwrap();
    let res = &v["data"]["results"][0];
    assert_eq!(res["status"].as_str(), Some("applied"));
    // check db deletedAt set
    let conn = rusqlite::Connection::open(&db).unwrap();
    let del: Option<String> = conn
        .query_row("SELECT deletedAt FROM accounts WHERE _id='acc3'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert!(del.is_some());
    let _ = srv.kill();
    let _ = srv.wait();
}

#[test]
fn empty_user_id_is_repaired_on_push() {
    let db = temp_db("sync_empty_user");
    let mut srv = start_server(&db, 18138);
    wait_health(18138);
    let client = reqwest::blocking::Client::new();
    let reg = client
        .post("http://127.0.0.1:18138/api/v1/auth/register")
        .json(&json!({"email":"stale@example.com","password":"Password123!","fullName":"Stale"}))
        .send()
        .unwrap();
    let regv: serde_json::Value = reg.json().unwrap();
    let token = regv["data"]["token"].as_str().unwrap().to_string();
    let user_id = regv["data"]["user"]["_id"].as_str().unwrap().to_string();

    let op = json!({
        "opId": "op-empty-user",
        "entity": "account",
        "operation": "create",
        "payload": {
            "_id": "acc-empty-user",
            "userId": "",
            "name": "Cash",
            "type": "bank",
            "currency": "USD",
            "updatedAt": "2026-11-27T00:00:00Z"
        }
    });
    let pushed = client
        .post("http://127.0.0.1:18138/api/v1/sync/push")
        .bearer_auth(&token)
        .json(&json!({"ops":[op]}))
        .send()
        .unwrap();
    let pushedv: serde_json::Value = pushed.json().unwrap();
    assert_eq!(
        pushedv["data"]["results"][0]["status"].as_str(),
        Some("applied")
    );

    let pulled = client
        .get("http://127.0.0.1:18138/api/v1/sync/pull")
        .bearer_auth(&token)
        .send()
        .unwrap();
    let pulledv: serde_json::Value = pulled.json().unwrap();
    let changes = pulledv["data"]["changes"].as_array().unwrap();
    let record = changes
        .iter()
        .find(|c| c["doc"]["_id"].as_str() == Some("acc-empty-user"))
        .expect("pushed account is returned on pull");
    assert_eq!(record["doc"]["userId"].as_str(), Some(user_id.as_str()));

    let _ = srv.kill();
    let _ = srv.wait();
}

#[test]
fn pull_cursor_pagination_and_tombstones() {
    let db = temp_db("sync_pull");
    let mut srv = start_server(&db, 18115);
    wait_health(18115);
    let token = register_token(18115, "p@example.com");
    let client = reqwest::blocking::Client::new();
    // bootstrap checkpoint
    let boot = client
        .get("http://127.0.0.1:18115/api/v1/sync/bootstrap")
        .bearer_auth(&token)
        .send()
        .unwrap();
    let bootv: serde_json::Value = boot.json().unwrap();
    let ckpt = bootv["data"]["checkpoint"].as_str().unwrap().to_string();
    // push a record
    let op = json!({
        "opId": "opp",
        "entity": "account",
        "operation": "create",
        "payload": {"_id":"accP","name":"Cash","type":"bank","currency":"USD","currentBalance":10,"updatedAt":"2026-03-03T00:00:00Z"}
    });
    let _ = client
        .post("http://127.0.0.1:18115/api/v1/sync/push")
        .bearer_auth(&token)
        .json(&json!({"ops":[op]}))
        .send()
        .unwrap();
    // pull from old checkpoint
    let pull1 = client
        .get(format!(
            "http://127.0.0.1:18115/api/v1/sync/pull?checkpoint={}",
            ckpt
        ))
        .bearer_auth(&token)
        .send()
        .unwrap();
    let p1: serde_json::Value = pull1.json().unwrap();
    assert!(!p1["data"]["changes"].as_array().unwrap().is_empty());
    let newckpt = p1["data"]["checkpoint"].as_str().unwrap().to_string();
    assert_ne!(newckpt, ckpt);
    // second pull empty
    let pull2 = client
        .get(format!(
            "http://127.0.0.1:18115/api/v1/sync/pull?checkpoint={}",
            newckpt
        ))
        .bearer_auth(&token)
        .send()
        .unwrap();
    let p2: serde_json::Value = pull2.json().unwrap();
    assert_eq!(p2["data"]["changes"].as_array().unwrap().len(), 0);
    assert_eq!(p2["data"]["hasMore"], false);
    let _ = srv.kill();
    let _ = srv.wait();
}

#[test]
fn import_preset_ops_round_trip_across_two_clients_in_a_workspace() {
    let db = temp_db("sync_import_presets");
    let mut srv = start_server(&db, 18116);
    wait_health(18116);
    let token = register_token(18116, "presets-a@example.com");
    let client = reqwest::blocking::Client::new();

    // create
    let create = json!({
        "opId": "preset-create",
        "entity": "importPreset",
        "operation": "create",
        "baseUpdatedAt": null,
        "payload": {
            "_id": "preset-roundtrip",
            "updatedAt": "2026-01-01T00:00:00.000Z",
            "userId": "",
            "accountId": "acc-1",
            "name": "Chase RL",
            "format": "chase",
            "delimiter": ",",
            "mapping": {"date": "Transaction Date", "description": "Description", "amount": "Amount", "dateFormat": "MDY"}
        }
    });
    let pushed = client
        .post("http://127.0.0.1:18116/api/v1/sync/push")
        .bearer_auth(&token)
        .json(&json!({"ops":[create]}))
        .send()
        .unwrap();
    let pushedv: serde_json::Value = pushed.json().unwrap();
    assert_eq!(
        pushedv["data"]["results"][0]["status"].as_str(),
        Some("applied")
    );

    // visible in bootstrap (another client of the same user)
    let boot = client
        .get("http://127.0.0.1:18116/api/v1/sync/bootstrap")
        .bearer_auth(&token)
        .send()
        .unwrap();
    let bootv: serde_json::Value = boot.json().unwrap();
    let presets = bootv["data"]["importPresets"].as_array().unwrap();
    let created = presets
        .iter()
        .find(|p| p["_id"].as_str() == Some("preset-roundtrip"))
        .expect("preset visible in bootstrap");
    assert_eq!(created["name"].as_str(), Some("Chase RL"));

    // not visible to a second registered user (personal scoping)
    let other_token = register_token(18116, "presets-b@example.com");
    let other_boot = client
        .get("http://127.0.0.1:18116/api/v1/sync/bootstrap")
        .bearer_auth(&other_token)
        .send()
        .unwrap();
    let other_v: serde_json::Value = other_boot.json().unwrap();
    assert!(!other_v["data"]["importPresets"]
        .as_array()
        .unwrap()
        .iter()
        .any(|p| p["_id"].as_str() == Some("preset-roundtrip")));

    // rename
    let update = json!({
        "opId": "preset-rename",
        "entity": "importPreset",
        "operation": "update",
        "baseUpdatedAt": "2026-01-01T00:00:00.000Z",
        "payload": {
            "_id": "preset-roundtrip",
            "updatedAt": "2026-01-02T00:00:00.000Z",
            "userId": "",
            "accountId": "acc-1",
            "name": "Chase Renamed",
            "format": "chase",
            "delimiter": ",",
            "mapping": {"date": "Transaction Date", "description": "Description", "amount": "Amount"}
        }
    });
    let renamed = client
        .post("http://127.0.0.1:18116/api/v1/sync/push")
        .bearer_auth(&token)
        .json(&json!({"ops":[update]}))
        .send()
        .unwrap();
    let renamedv: serde_json::Value = renamed.json().unwrap();
    assert_eq!(
        renamedv["data"]["results"][0]["status"].as_str(),
        Some("applied")
    );
    let boot2 = client
        .get("http://127.0.0.1:18116/api/v1/sync/bootstrap")
        .bearer_auth(&token)
        .send()
        .unwrap();
    let boot2v: serde_json::Value = boot2.json().unwrap();
    let renamed_preset = boot2v["data"]["importPresets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["_id"].as_str() == Some("preset-roundtrip"))
        .expect("renamed preset still in bootstrap");
    assert_eq!(renamed_preset["name"].as_str(), Some("Chase Renamed"));

    // delete -> tombstone on a fresh pull
    let delete = json!({
        "opId": "preset-delete",
        "entity": "importPreset",
        "operation": "delete",
        "baseUpdatedAt": null,
        "payload": {"_id": "preset-roundtrip"}
    });
    let _ = client
        .post("http://127.0.0.1:18116/api/v1/sync/push")
        .bearer_auth(&token)
        .json(&json!({"ops":[delete]}))
        .send()
        .unwrap();
    let pulled = client
        .get("http://127.0.0.1:18116/api/v1/sync/pull")
        .bearer_auth(&token)
        .send()
        .unwrap();
    let pulledv: serde_json::Value = pulled.json().unwrap();
    let tombstones = pulledv["data"]["tombstones"].as_array().unwrap();
    assert!(tombstones.iter().any(|t| {
        t["entity"].as_str() == Some("importPreset")
            && t["_id"].as_str() == Some("preset-roundtrip")
    }));

    let _ = srv.kill();
    let _ = srv.wait();
}

/// Issue #24 TR-15: the optional sinking-fund link fields ride inside the rule document, so a normal
/// pull returns them byte-for-byte for a second client — no migration or promoted column involved.
#[test]
fn recurring_rule_sinking_fund_link_round_trips_through_pull() {
    let db = temp_db("sync_sinking_fund_link");
    let mut srv = start_server(&db, 18162);
    wait_health(18162);
    let token = register_token(18162, "sinking-link@example.com");
    let client = reqwest::blocking::Client::new();

    // Bootstrap first so the pull below sees the pushed rule as a change from a real cursor.
    let boot = client
        .get("http://127.0.0.1:18162/api/v1/sync/bootstrap")
        .bearer_auth(&token)
        .send()
        .unwrap();
    let bootv: serde_json::Value = boot.json().unwrap();
    let checkpoint = bootv["data"]["checkpoint"].as_str().unwrap().to_string();

    let create = json!({
        "opId": "rule-link-create",
        "entity": "recurringRule",
        "operation": "create",
        "baseUpdatedAt": null,
        "payload": {
            "_id": "rule-insurance",
            "updatedAt": "2026-11-01T00:00:00.000Z",
            "userId": "",
            "workspaceId": null,
            "title": "Home insurance",
            "type": "expense",
            "amount": 120000,
            "currency": "USD",
            "accountId": "acc-checking",
            "categoryId": "cat-insurance",
            "interval": "yearly",
            "nextDueDate": "2027-03-01",
            "isActive": true,
            "isArchived": false,
            "isCancelled": false,
            "sinkingFundTargetType": "goal",
            "sinkingFundTargetId": "goal-insurance"
        }
    });
    let pushed = client
        .post("http://127.0.0.1:18162/api/v1/sync/push")
        .bearer_auth(&token)
        .json(&json!({ "ops": [create] }))
        .send()
        .unwrap();
    let pushedv: serde_json::Value = pushed.json().unwrap();
    assert_eq!(
        pushedv["data"]["results"][0]["status"].as_str(),
        Some("applied"),
        "{pushedv}"
    );

    let pulled = client
        .get(format!(
            "http://127.0.0.1:18162/api/v1/sync/pull?checkpoint={checkpoint}"
        ))
        .bearer_auth(&token)
        .send()
        .unwrap();
    let pulledv: serde_json::Value = pulled.json().unwrap();
    let record = pulledv["data"]["changes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|change| {
            change["entity"].as_str() == Some("recurringRule")
                && change["doc"]["_id"].as_str() == Some("rule-insurance")
        })
        .expect("pushed recurring rule visible in pull");

    assert_eq!(
        record["doc"]["sinkingFundTargetType"].as_str(),
        Some("goal")
    );
    assert_eq!(
        record["doc"]["sinkingFundTargetId"].as_str(),
        Some("goal-insurance")
    );

    let _ = srv.kill();
    let _ = srv.wait();
}

fn sync_client() -> reqwest::blocking::Client {
    reqwest::blocking::Client::new()
}

fn register_value(port: u16, email: &str, full_name: &str) -> serde_json::Value {
    let reg = sync_client()
        .post(format!("http://127.0.0.1:{}/api/v1/auth/register", port))
        .json(&json!({"email":email,"password":"Password123!","fullName":full_name}))
        .send()
        .unwrap();
    reg.json().unwrap()
}

fn new_workspace(port: u16, token: &str, name: &str) -> String {
    let resp = sync_client()
        .post(format!("http://127.0.0.1:{}/api/v1/workspaces", port))
        .bearer_auth(token)
        .json(&json!({ "name": name }))
        .send()
        .unwrap();
    let v: serde_json::Value = resp.json().unwrap();
    v["data"]["_id"].as_str().unwrap().to_string()
}

fn invite(port: u16, token: &str, workspace_id: &str, email: &str, role: &str) -> String {
    let resp = sync_client()
        .post(format!(
            "http://127.0.0.1:{}/api/v1/workspaces/{}/members",
            port, workspace_id
        ))
        .bearer_auth(token)
        .json(&json!({ "email": email, "role": role }))
        .send()
        .unwrap();
    let v: serde_json::Value = resp.json().unwrap();
    v["data"]["_id"].as_str().unwrap().to_string()
}

fn accept(port: u16, token: &str, invite_id: &str) {
    let resp = sync_client()
        .post(format!(
            "http://127.0.0.1:{}/api/v1/workspaces/invites/{}/accept",
            port, invite_id
        ))
        .bearer_auth(token)
        .send()
        .unwrap();
    assert!(resp.status().is_success());
}

fn push_tx(
    port: u16,
    token: &str,
    workspace_id: &str,
    op_id: &str,
    operation: &str,
    actor_id: Option<&str>,
    payload: serde_json::Value,
) -> reqwest::blocking::Response {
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
    sync_client()
        .post(format!("http://127.0.0.1:{}/api/v1/sync/push", port))
        .bearer_auth(token)
        .json(&json!({ "workspaceId": workspace_id, "ops": [op] }))
        .send()
        .unwrap()
}

fn pull_doc(port: u16, token: &str, workspace_id: &str, id: &str) -> serde_json::Value {
    let pulled = sync_client()
        .get(format!(
            "http://127.0.0.1:{}/api/v1/sync/pull?workspaceId={}",
            port, workspace_id
        ))
        .bearer_auth(token)
        .send()
        .unwrap();
    let v: serde_json::Value = pulled.json().unwrap();
    v["data"]["changes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["doc"]["_id"].as_str() == Some(id))
        .map(|c| c["doc"].clone())
        .expect("doc exists in pull")
}

/// Issue #23 TR-3: any member may bootstrap/pull; only owner/editor may push.
#[test]
fn workspace_viewer_cannot_push_but_editor_can() {
    let db = temp_db("sync_viewer_editor");
    let mut srv = start_server(&db, 18175);
    wait_health(18175);
    let a = register_value(18175, "view-a@example.com", "Owner");
    let b = register_value(18175, "view-b@example.com", "Viewer");
    let c = register_value(18175, "view-c@example.com", "Editor");
    let a_token = a["data"]["token"].as_str().unwrap().to_string();
    let b_token = b["data"]["token"].as_str().unwrap().to_string();
    let c_token = c["data"]["token"].as_str().unwrap().to_string();

    let ws_id = new_workspace(18175, &a_token, "Household");
    let inv_b = invite(18175, &a_token, &ws_id, "view-b@example.com", "viewer");
    let inv_c = invite(18175, &a_token, &ws_id, "view-c@example.com", "editor");
    accept(18175, &b_token, &inv_b);
    accept(18175, &c_token, &inv_c);

    let boot = sync_client()
        .get(format!(
            "http://127.0.0.1:18175/api/v1/sync/bootstrap?workspaceId={}",
            ws_id
        ))
        .bearer_auth(&b_token)
        .send()
        .unwrap();
    assert_eq!(boot.status().as_u16(), 200);
    let pull = sync_client()
        .get(format!(
            "http://127.0.0.1:18175/api/v1/sync/pull?workspaceId={}",
            ws_id
        ))
        .bearer_auth(&b_token)
        .send()
        .unwrap();
    assert_eq!(pull.status().as_u16(), 200);

    let viewer_payload = json!({
        "_id": "tx-viewer-denied",
        "title": "Nope",
        "type": "expense",
        "status": "posted",
        "amount": 100,
        "date": "2026-11-30",
        "accountId": "acc-view",
        "categoryId": "cat-view",
        "updatedAt": "2026-11-30T00:00:00Z"
    });
    let viewer_push = push_tx(
        18175,
        &b_token,
        &ws_id,
        "viewer-op",
        "create",
        None,
        viewer_payload,
    );
    assert_eq!(viewer_push.status().as_u16(), 403);

    let editor_payload = json!({
        "_id": "tx-editor-allowed",
        "title": "Groceries",
        "type": "expense",
        "status": "posted",
        "amount": 1500,
        "date": "2026-11-30",
        "accountId": "acc-view",
        "categoryId": "cat-view",
        "updatedAt": "2026-11-30T00:00:00Z"
    });
    let editor_push = push_tx(
        18175,
        &c_token,
        &ws_id,
        "editor-op",
        "create",
        None,
        editor_payload,
    );
    assert_eq!(editor_push.status().as_u16(), 200);
    let editor_push_v: serde_json::Value = editor_push.json().unwrap();
    assert_eq!(
        editor_push_v["data"]["results"][0]["status"].as_str(),
        Some("applied")
    );

    let _ = srv.kill();
    let _ = srv.wait();
}

/// Issue #23 TR-4: server-owned authorship - create stamps the creator, update preserves it.
#[test]
fn sync_push_stamps_created_and_updated_by() {
    let db = temp_db("sync_stamps_attribution");
    let mut srv = start_server(&db, 18176);
    wait_health(18176);
    let a = register_value(18176, "stamp-owner@example.com", "Owner");
    let c = register_value(18176, "stamp-editor@example.com", "Editor");
    let a_token = a["data"]["token"].as_str().unwrap().to_string();
    let c_token = c["data"]["token"].as_str().unwrap().to_string();
    let owner_id = a["data"]["user"]["_id"].as_str().unwrap().to_string();
    let editor_id = c["data"]["user"]["_id"].as_str().unwrap().to_string();

    let ws_id = new_workspace(18176, &a_token, "Household");
    let inv = invite(
        18176,
        &a_token,
        &ws_id,
        "stamp-editor@example.com",
        "editor",
    );
    accept(18176, &c_token, &inv);

    let created_payload = json!({
        "_id": "tx-stamped",
        "title": "Groceries",
        "type": "expense",
        "status": "posted",
        "amount": 1500,
        "date": "2026-11-30",
        "accountId": "acc-stamp",
        "categoryId": "cat-stamp",
        "updatedAt": "2026-11-30T00:00:00Z"
    });
    let created = push_tx(
        18176,
        &c_token,
        &ws_id,
        "stamp-op-create",
        "create",
        Some(&editor_id),
        created_payload,
    );
    let createdv: serde_json::Value = created.json().unwrap();
    assert_eq!(
        createdv["data"]["results"][0]["status"].as_str(),
        Some("applied")
    );

    let update_payload = json!({
        "_id": "tx-stamped",
        "title": "Groceries",
        "type": "expense",
        "status": "posted",
        "amount": 2500,
        "date": "2026-11-30",
        "accountId": "acc-stamp",
        "categoryId": "cat-stamp",
        "createdBy": "outsider",
        "updatedBy": "outsider",
        "updatedAt": "2026-11-30T01:00:00Z"
    });
    let updated_op = push_tx(
        18176,
        &a_token,
        &ws_id,
        "stamp-op-update",
        "update",
        Some(&owner_id),
        update_payload,
    );
    let updated_opv: serde_json::Value = updated_op.json().unwrap();
    assert_eq!(
        updated_opv["data"]["results"][0]["status"].as_str(),
        Some("applied")
    );

    let updated = pull_doc(18176, &a_token, &ws_id, "tx-stamped");
    assert_eq!(updated["createdBy"].as_str(), Some(editor_id.as_str()));
    assert_eq!(updated["updatedBy"].as_str(), Some(owner_id.as_str()));

    let _ = srv.kill();
    let _ = srv.wait();
}

/// Issue #23 TR-8: an actor id naming a non-member cannot spoof attribution.
#[test]
fn sync_push_rejects_a_foreign_actor() {
    let db = temp_db("sync_foreign_actor");
    let mut srv = start_server(&db, 18177);
    wait_health(18177);
    let a = register_value(18177, "foreign-owner@example.com", "Owner");
    let b = register_value(18177, "foreign-pusher@example.com", "Pusher");
    let f = register_value(18177, "foreign-outsider@example.com", "Outsider");
    let a_token = a["data"]["token"].as_str().unwrap().to_string();
    let b_token = b["data"]["token"].as_str().unwrap().to_string();
    let pusher_id = b["data"]["user"]["_id"].as_str().unwrap().to_string();
    let outsider_id = f["data"]["user"]["_id"].as_str().unwrap().to_string();

    let ws_id = new_workspace(18177, &a_token, "Household");
    let inv = invite(
        18177,
        &a_token,
        &ws_id,
        "foreign-pusher@example.com",
        "editor",
    );
    accept(18177, &b_token, &inv);

    let payload = json!({
        "_id": "tx-foreign",
        "title": "Groceries",
        "type": "expense",
        "status": "posted",
        "amount": 1500,
        "date": "2026-11-30",
        "accountId": "acc-foreign",
        "categoryId": "cat-foreign",
        "updatedAt": "2026-11-30T00:00:00Z"
    });
    let pushed = push_tx(
        18177,
        &b_token,
        &ws_id,
        "foreign-op",
        "create",
        Some(&outsider_id),
        payload,
    );
    let pushedv: serde_json::Value = pushed.json().unwrap();
    assert_eq!(
        pushedv["data"]["results"][0]["status"].as_str(),
        Some("applied")
    );

    let foreign = pull_doc(18177, &a_token, &ws_id, "tx-foreign");
    assert_eq!(foreign["updatedBy"].as_str(), Some(pusher_id.as_str()));

    let _ = srv.kill();
    let _ = srv.wait();
}
