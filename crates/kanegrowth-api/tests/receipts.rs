//! Issue #25: receipt upload/download/attach/detach/delete against the real HTTP surface.
//!
//! Every case drives a freshly spawned API server (see `common.rs`) with its own SQLite file and
//! its own receipts directory, so the assertions can inspect the blob the server actually wrote.
//! Ports 18180-18192 are reserved for this suite (`PORT_BASE..=PORT_LAST` below). A case's port is
//! derived from its position in `CASES`, so the header and the call sites cannot drift apart.

mod common;
use common::*;
use reqwest::blocking::{multipart, Client, Response};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Child;

/// First port this suite owns. Every case takes `PORT_BASE + <its index in CASES>`.
const PORT_BASE: u16 = 18180;

/// Every case that binds a server, in port order. `TestServer::start` looks a case up here, so a
/// new case gets the next reserved port by being registered, and cannot collide with a sibling.
const CASES: [&str; 13] = [
    "receipts_roundtrip",
    "receipts_attach",
    "receipts_isolation",
    "receipts_delete",
    "receipts_limits",
    "receipts_idempotent",
    "receipts_push_guard",
    "receipts_forged_external",
    "receipts_size_mismatch",
    "receipts_adoption",
    "receipts_account_delete",
    "receipts_account_delete_shared",
    "receipts_account_delete_tombstone",
];

/// Number of ports the block reserves: `PORT_BASE..=PORT_LAST` (18180-18192).
const CASE_COUNT: usize = CASES.len();

/// Last reserved port, inclusive.
const PORT_LAST: u16 = PORT_BASE + CASE_COUNT as u16 - 1;

/// The 1x1 PNG the plan pins as the image fixture (exact bytes, so `assert_eq!` is meaningful).
const PNG_BYTES: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0xfc, 0xcf, 0xc0, 0x50,
    0x0f, 0x00, 0x04, 0x85, 0x01, 0x80, 0x84, 0xa9, 0x8c, 0x21, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
    0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

const PDF_BYTES: &[u8] =
    b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 0/Kids[]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

struct TestServer {
    child: Child,
    port: u16,
    db_path: String,
    receipts_dir: PathBuf,
}

impl TestServer {
    /// Starts the server reserved for `case`. The port comes from `CASES`, never a literal, so two
    /// cases cannot share a port and the module header cannot advertise a stale block.
    fn start(case: &str) -> Self {
        let offset = CASES
            .iter()
            .position(|registered| *registered == case)
            .unwrap_or_else(|| panic!("case {case:?} is not registered in CASES"));
        let port = PORT_BASE + offset as u16;
        let db = temp_db(case);
        let receipts_dir = PathBuf::from(format!("{}.receipts", db));
        let _ = std::fs::remove_dir_all(&receipts_dir);
        let receipts_dir_arg = receipts_dir.to_string_lossy().to_string();
        let child = start_server_with_env(
            &db,
            port,
            &[("KANEGROWTH_RECEIPTS_DIR", receipts_dir_arg.as_str())],
        );
        wait_health(port);
        Self {
            child,
            port,
            db_path: db,
            receipts_dir,
        }
    }

    fn client(&self) -> Client {
        Client::new()
    }

    fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{}", self.port, path)
    }

    fn db_path(&self) -> &str {
        &self.db_path
    }

    /// The owner of a workspace, so a crafted row can claim the attacker's own workspace.
    fn workspace_user_id(&self, workspace_id: &str) -> String {
        let conn = rusqlite::Connection::open(self.db_path()).unwrap();
        conn.query_row(
            "SELECT user_id FROM workspace_members WHERE workspace_id = ?1 LIMIT 1",
            rusqlite::params![workspace_id],
            |r| r.get(0),
        )
        .unwrap()
    }

    fn register(&self, email: &str) -> String {
        let response = self
            .client()
            .post(self.url("/api/v1/auth/register"))
            .json(&json!({"email": email, "password": "Password123!", "fullName": "Receipts"}))
            .send()
            .unwrap();
        let body: Value = response.json().unwrap();
        body["data"]["token"].as_str().unwrap().to_string()
    }

    fn register_full(&self, email: &str) -> (String, String) {
        let response = self
            .client()
            .post(self.url("/api/v1/auth/register"))
            .json(&json!({"email": email, "password": "Password123!", "fullName": "Receipts"}))
            .send()
            .unwrap();
        let body: Value = response.json().unwrap();
        let token = body["data"]["token"].as_str().unwrap().to_string();
        let user_id = body["data"]["user"]["_id"].as_str().unwrap().to_string();
        (token, user_id)
    }

    fn invite(&self, token: &str, workspace_id: &str, email: &str) -> String {
        let response = self
            .client()
            .post(self.url(&format!("/api/v1/workspaces/{}/members", workspace_id)))
            .bearer_auth(token)
            .json(&json!({"email": email, "role": "editor"}))
            .send()
            .unwrap();
        assert_eq!(response.status().as_u16(), 200, "invite must succeed");
        let body: Value = response.json().unwrap();
        body["data"]["_id"].as_str().unwrap().to_string()
    }

    fn accept_invite(&self, token: &str, invite_id: &str) {
        let response = self
            .client()
            .post(self.url(&format!("/api/v1/workspaces/invites/{}/accept", invite_id)))
            .bearer_auth(token)
            .send()
            .unwrap();
        assert_eq!(response.status().as_u16(), 200, "accept must succeed");
    }

    fn account_delete(&self, token: &str, password: &str) -> Response {
        self.client()
            .delete(self.url("/api/v1/auth/account"))
            .bearer_auth(token)
            .json(&json!({ "password": password }))
            .send()
            .unwrap()
    }

    fn default_workspace(&self, token: &str) -> String {
        let body: Value = self
            .client()
            .get(self.url("/api/v1/workspaces"))
            .bearer_auth(token)
            .send()
            .unwrap()
            .json()
            .unwrap();
        body["data"][0]["_id"].as_str().unwrap().to_string()
    }

    fn create_workspace(&self, token: &str, name: &str) -> String {
        let body: Value = self
            .client()
            .post(self.url("/api/v1/workspaces"))
            .bearer_auth(token)
            .json(&json!({ "name": name }))
            .send()
            .unwrap()
            .json()
            .unwrap();
        body["data"]["_id"].as_str().unwrap().to_string()
    }

    fn upload(&self, token: &str, filename: &str, mime: &str, bytes: &[u8]) -> Response {
        let part = multipart::Part::bytes(bytes.to_vec())
            .file_name(filename.to_string())
            .mime_str(mime)
            .unwrap();
        self.client()
            .post(self.url("/api/v1/receipts"))
            .bearer_auth(token)
            .multipart(multipart::Form::new().part("receipt", part))
            .send()
            .unwrap()
    }

    fn upload_ok(&self, token: &str, filename: &str, mime: &str, bytes: &[u8]) -> Value {
        let response = self.upload(token, filename, mime, bytes);
        assert_eq!(response.status().as_u16(), 200, "upload must succeed");
        let body: Value = response.json().unwrap();
        body["data"].clone()
    }

    fn upload_to(
        &self,
        token: &str,
        workspace_id: &str,
        filename: &str,
        mime: &str,
        bytes: &[u8],
    ) -> Response {
        let part = multipart::Part::bytes(bytes.to_vec())
            .file_name(filename.to_string())
            .mime_str(mime)
            .unwrap();
        self.client()
            .post(self.url("/api/v1/receipts"))
            .bearer_auth(token)
            .multipart(
                multipart::Form::new()
                    .text("workspaceId", workspace_id.to_string())
                    .part("receipt", part),
            )
            .send()
            .unwrap()
    }

    fn get_receipt(&self, token: &str, receipt_id: &str) -> Response {
        self.client()
            .get(self.url(&format!("/api/v1/receipts/{}", receipt_id)))
            .bearer_auth(token)
            .send()
            .unwrap()
    }

    fn delete_receipt(&self, token: &str, receipt_id: &str) -> Response {
        self.client()
            .delete(self.url(&format!("/api/v1/receipts/{}", receipt_id)))
            .bearer_auth(token)
            .send()
            .unwrap()
    }

    fn attach(&self, token: &str, transaction_id: &str, receipt_id: &str) -> Response {
        self.client()
            .post(self.url(&format!("/api/v1/transactions/{}/receipts", transaction_id)))
            .bearer_auth(token)
            .json(&json!({ "receiptId": receipt_id }))
            .send()
            .unwrap()
    }

    fn detach(&self, token: &str, transaction_id: &str, receipt_id: &str) -> Response {
        self.client()
            .delete(self.url(&format!(
                "/api/v1/transactions/{}/receipts/{}",
                transaction_id, receipt_id
            )))
            .bearer_auth(token)
            .send()
            .unwrap()
    }

    fn push_transaction(&self, token: &str, workspace_id: &str, transaction_id: &str) {
        let body = json!({
            "workspaceId": workspace_id,
            "ops": [{
                "opId": format!("op-{transaction_id}"),
                "entity": "transaction",
                "operation": "create",
                "payload": {
                    "_id": transaction_id,
                    "type": "expense",
                    "amount": 1234,
                    "date": "2026-11-30",
                    "workspaceId": workspace_id,
                    "updatedAt": "2026-11-30T00:00:00Z"
                }
            }]
        });
        let response = self
            .client()
            .post(self.url("/api/v1/sync/push"))
            .bearer_auth(token)
            .json(&body)
            .send()
            .unwrap();
        assert!(response.status().is_success());
        let value: Value = response.json().unwrap();
        assert_eq!(
            value["data"]["results"][0]["status"].as_str(),
            Some("applied")
        );
    }

    fn pull(&self, token: &str, workspace_id: &str) -> Value {
        self.client()
            .get(self.url(&format!("/api/v1/sync/pull?workspaceId={}", workspace_id)))
            .bearer_auth(token)
            .send()
            .unwrap()
            .json()
            .unwrap()
    }

    fn bootstrap(&self, token: &str) -> Value {
        self.client()
            .get(self.url("/api/v1/sync/bootstrap"))
            .bearer_auth(token)
            .send()
            .unwrap()
            .json()
            .unwrap()
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.receipts_dir);
    }
}

fn changes(page: &Value) -> Vec<Value> {
    page["data"]["changes"]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

fn tombstones(page: &Value) -> Vec<Value> {
    page["data"]["tombstones"]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

/// TR-10: a PDF round-trips byte-for-byte with its stored MIME type and original filename.
#[test]
fn upload_get_round_trip_preserves_bytes_and_mime() {
    let server = TestServer::start("receipts_roundtrip");
    let token = server.register("roundtrip@example.com");
    let pdf_bytes = PDF_BYTES;

    let uploaded = server.upload_ok(&token, "invoice.pdf", "application/pdf", pdf_bytes);
    let receipt_id = uploaded["_id"].as_str().unwrap().to_string();
    assert_eq!(uploaded["originalFilename"].as_str(), Some("invoice.pdf"));
    assert_eq!(uploaded["mimeType"].as_str(), Some("application/pdf"));
    assert_eq!(uploaded["size"].as_i64(), Some(PDF_BYTES.len() as i64));
    assert!(uploaded["createdAt"].as_str().is_some());
    assert!(uploaded["updatedAt"].as_str().is_some());
    assert!(uploaded["workspaceId"].as_str().is_some());

    let get_resp = server.get_receipt(&token, &receipt_id);
    assert_eq!(get_resp.status().as_u16(), 200);
    assert_eq!(
        get_resp.headers()["content-type"].to_str().unwrap(),
        "application/pdf"
    );
    let disposition = get_resp.headers()["content-disposition"]
        .to_str()
        .unwrap()
        .to_string();
    assert!(
        disposition.contains("invoice.pdf"),
        "Content-Disposition must carry the original filename: {disposition}"
    );
    let got = get_resp.bytes().unwrap().to_vec();
    assert_eq!(
        got, pdf_bytes,
        "download must return the exact uploaded bytes"
    );

    // One blob per upload, under the receipt's workspace.
    let workspace_id = uploaded["workspaceId"].as_str().unwrap().to_string();
    assert_eq!(
        std::fs::read_dir(server.receipts_dir.join(&workspace_id))
            .unwrap()
            .count(),
        1
    );

    // The same bytes uploaded twice dedupe to the same receipt (one blob, one row).
    let again = server.upload_ok(&token, "invoice-again.pdf", "application/pdf", PDF_BYTES);
    assert_eq!(again["_id"].as_str(), Some(receipt_id.as_str()));
    assert_eq!(
        std::fs::read_dir(server.receipts_dir.join(&workspace_id))
            .unwrap()
            .count(),
        1
    );

    // PNGs round-trip too (the accept list is not PDF-only).
    let png = server.upload_ok(&token, "receipt.png", "image/png", PNG_BYTES);
    let png_resp = server.get_receipt(&token, png["_id"].as_str().unwrap());
    assert_eq!(
        png_resp.headers()["content-type"].to_str().unwrap(),
        "image/png"
    );
    assert_eq!(png_resp.bytes().unwrap().to_vec(), PNG_BYTES);
}

/// TR-11: attach is visible in the pull; detach tombstones it.
#[test]
fn attach_detach_round_trips_through_sync_pull() {
    let server = TestServer::start("receipts_attach");
    let token = server.register("attach@example.com");
    let workspace_id = server.default_workspace(&token);
    server.push_transaction(&token, &workspace_id, "txn-receipt-1");

    let receipt = server.upload_ok(&token, "invoice.pdf", "application/pdf", PDF_BYTES);
    let receipt_id = receipt["_id"].as_str().unwrap().to_string();
    let link_id = format!("txn-receipt-1:{}", receipt_id);

    let attached = server.attach(&token, "txn-receipt-1", &receipt_id);
    assert_eq!(attached.status().as_u16(), 200);

    let page = server.pull(&token, &workspace_id);
    let changes = changes(&page);
    assert!(
        changes
            .iter()
            .any(|c| c["entity"] == "receipt" && c["doc"]["_id"] == receipt_id.as_str()),
        "receipt missing from pull: {changes:?}"
    );
    assert!(
        changes
            .iter()
            .any(|c| c["entity"] == "transactionReceipt" && c["doc"]["_id"] == link_id),
        "link missing from pull: {changes:?}"
    );

    // Bootstrap carries both new collections too, so a fresh client seeds the same state.
    let bootstrap = server.bootstrap(&token);
    assert!(bootstrap["data"]["receipts"].is_array());
    assert!(bootstrap["data"]["transactionReceipts"].is_array());
    assert_eq!(
        bootstrap["data"]["receipts"][0]["_id"].as_str(),
        Some(receipt_id.as_str())
    );

    let detached = server.detach(&token, "txn-receipt-1", &receipt_id);
    assert_eq!(detached.status().as_u16(), 200);

    let page = server.pull(&token, &workspace_id);
    let tombstones = tombstones(&page);
    assert!(
        tombstones
            .iter()
            .any(|t| t["entity"] == "transactionReceipt" && t["_id"] == link_id),
        "detach must emit a tombstone: {tombstones:?}"
    );

    // Detaching again is a no-op that still reports success (the queue may replay it).
    assert_eq!(
        server
            .detach(&token, "txn-receipt-1", &receipt_id)
            .status()
            .as_u16(),
        200
    );
}

/// TR-12: a non-member can neither read the blob nor attach the receipt.
#[test]
fn workspace_isolation_blocks_foreign_reads_and_attaches() {
    let server = TestServer::start("receipts_isolation");
    let token_a = server.register("owner@example.com");
    let token_b = server.register("stranger@example.com");

    let receipt = server.upload_ok(&token_a, "invoice.pdf", "application/pdf", PDF_BYTES);
    let receipt_id = receipt["_id"].as_str().unwrap().to_string();

    let foreign_get = server.get_receipt(&token_b, &receipt_id);
    assert_eq!(
        foreign_get.status().as_u16(),
        403,
        "a non-member must not read the blob"
    );
    let foreign_attach = server.attach(&token_b, "txn-not-mine", &receipt_id);
    assert_eq!(
        foreign_attach.status().as_u16(),
        403,
        "a non-member must not attach"
    );

    // Nor may they delete it.
    assert_eq!(
        server
            .delete_receipt(&token_b, &receipt_id)
            .status()
            .as_u16(),
        403
    );
    // The owner still can.
    assert_eq!(
        server.get_receipt(&token_a, &receipt_id).status().as_u16(),
        200
    );
}

/// TR-13: a referenced receipt is refused with 409 and its blob survives; once detached the
/// delete removes the blob and tombstones the row.
#[test]
fn delete_refuses_a_referenced_receipt_with_409() {
    let server = TestServer::start("receipts_delete");
    let token = server.register("delete@example.com");
    let workspace_id = server.default_workspace(&token);
    server.push_transaction(&token, &workspace_id, "txn-delete-1");

    let receipt = server.upload_ok(&token, "invoice.pdf", "application/pdf", PDF_BYTES);
    let receipt_id = receipt["_id"].as_str().unwrap().to_string();
    let receipts_dir = &server.receipts_dir;
    assert_eq!(
        server
            .attach(&token, "txn-delete-1", &receipt_id)
            .status()
            .as_u16(),
        200
    );

    let del = server.delete_receipt(&token, &receipt_id);
    assert_eq!(del.status().as_u16(), 409);
    let body: Value = del.json().unwrap();
    assert_eq!(body["success"], json!(false));
    assert!(body["message"].as_str().unwrap().contains("attached"));
    assert_eq!(
        std::fs::read_dir(receipts_dir.join(&workspace_id))
            .unwrap()
            .count(),
        1,
        "the blob must survive a refused delete"
    );
    assert_eq!(
        server.get_receipt(&token, &receipt_id).status().as_u16(),
        200
    );

    assert_eq!(
        server
            .detach(&token, "txn-delete-1", &receipt_id)
            .status()
            .as_u16(),
        200
    );

    let del = server.delete_receipt(&token, &receipt_id);
    assert_eq!(del.status().as_u16(), 200);
    assert_eq!(
        server.get_receipt(&token, &receipt_id).status().as_u16(),
        404
    );
    // Only an empty workspace directory remains.
    assert_eq!(
        std::fs::read_dir(receipts_dir.join(&workspace_id))
            .unwrap()
            .count(),
        0
    );

    let page = server.pull(&token, &workspace_id);
    let tombstones = tombstones(&page);
    assert!(
        tombstones
            .iter()
            .any(|t| t["entity"] == "receipt" && t["_id"] == receipt_id.as_str()),
        "a deleted receipt must tombstone: {tombstones:?}"
    );
}

/// TR-14: the size and type verdicts the upload queue turns into a terminal `rejected`.
#[test]
fn upload_rejects_oversize_and_disallowed_types_terminally() {
    let server = TestServer::start("receipts_limits");
    let token = server.register("limits@example.com");

    // Just under the 5 MiB limit passes (and proves the 2 MiB axum default was raised).
    let fits = vec![0u8; 5 * 1024 * 1024 - 1024];
    assert_eq!(
        server
            .upload(&token, "fits.pdf", "application/pdf", &fits)
            .status()
            .as_u16(),
        200
    );

    let too_big = vec![0u8; 5 * 1024 * 1024 + 1];
    let too_big = server.upload(&token, "toolarge.pdf", "application/pdf", &too_big);
    assert_eq!(too_big.status().as_u16(), 413);
    let json: Value = too_big.json().unwrap();
    assert_eq!(
        json["message"].as_str(),
        Some("Receipt file exceeds the 5 MB size limit")
    );

    let gif = server.upload(&token, "receipt.gif", "image/gif", b"GIF89a");
    assert_eq!(gif.status().as_u16(), 400);
    let body: Value = gif.json().unwrap();
    assert_eq!(
        body["message"].as_str(),
        Some("Receipt must be a JPEG, PNG, WebP image, or PDF")
    );

    // Nothing rejected was written to the store.
    let workspace_id = server.default_workspace(&token);
    assert_eq!(
        std::fs::read_dir(server.receipts_dir.join(&workspace_id))
            .unwrap()
            .count(),
        1
    );
}

/// TR-21: replaying an attach is idempotent, and a transaction that has not synced yet can still
/// take the link (the queue must not burn a receipt waiting for the transaction push).
#[test]
fn attach_is_idempotent_and_accepts_a_not_yet_synced_transaction() {
    let server = TestServer::start("receipts_idempotent");
    let token = server.register("idempotent@example.com");
    let workspace_id = server.default_workspace(&token);

    let receipt = server.upload_ok(&token, "invoice.pdf", "application/pdf", PDF_BYTES);
    let receipt_id = receipt["_id"].as_str().unwrap().to_string();

    let first = server.attach(&token, "txn-not-synced", &receipt_id);
    assert_eq!(first.status().as_u16(), 200);
    let second = server.attach(&token, "txn-not-synced", &receipt_id);
    assert_eq!(
        second.status().as_u16(),
        200,
        "a replayed attach must succeed"
    );

    let page = server.pull(&token, &workspace_id);
    let links: Vec<Value> = changes(&page)
        .into_iter()
        .filter(|c| c["entity"] == "transactionReceipt")
        .collect();
    assert_eq!(
        links.len(),
        1,
        "a replayed attach must not duplicate the link"
    );
    let expected_link_id = format!("txn-not-synced:{}", receipt_id);
    assert_eq!(
        links[0]["doc"]["_id"].as_str(),
        Some(expected_link_id.as_str())
    );
}

/// Issue #25 review remediation: receipt metadata is server-owned. A client push for either
/// entity is rejected, so it cannot mint a row (or rewrite `externalId`) that the blob routes
/// would later resolve.
#[test]
fn client_push_cannot_create_receipt_metadata() {
    let server = TestServer::start("receipts_push_guard");
    let token = server.register("pushguard@example.com");
    let workspace_id = server.default_workspace(&token);

    let body = json!({
        "workspaceId": workspace_id,
        "ops": [
            {
                "opId": "op-receipt-forged",
                "entity": "receipt",
                "operation": "create",
                "payload": {
                    "_id": "forged-receipt",
                    "workspaceId": workspace_id,
                    "externalId": format!("{}/victim.pdf", workspace_id),
                    "mimeType": "application/pdf",
                    "originalFilename": "victim.pdf",
                    "size": 32,
                    "updatedAt": "2026-11-30T00:00:00Z"
                }
            },
            {
                "opId": "op-link-forged",
                "entity": "transactionReceipt",
                "operation": "create",
                "payload": {
                    "_id": "txn-1:forged-receipt",
                    "transactionId": "txn-1",
                    "receiptId": "forged-receipt",
                    "workspaceId": workspace_id,
                    "updatedAt": "2026-11-30T00:00:00Z"
                }
            }
        ]
    });
    let response = server
        .client()
        .post(server.url("/api/v1/sync/push"))
        .bearer_auth(&token)
        .json(&body)
        .send()
        .unwrap();
    assert!(response.status().is_success());
    let value: Value = response.json().unwrap();
    let results = value["data"]["results"].as_array().unwrap();
    assert_eq!(results.len(), 2);
    for result in results {
        assert_eq!(result["status"].as_str(), Some("rejected"), "{result}");
        assert!(
            result["message"].as_str().unwrap().contains("server-owned"),
            "{result}"
        );
    }

    // The forged row was never created: no GET, no pull, no metadata.
    assert_eq!(
        server
            .get_receipt(&token, "forged-receipt")
            .status()
            .as_u16(),
        404
    );
    let page = server.pull(&token, &workspace_id);
    let changes = changes(&page);
    assert!(!changes.iter().any(|c| c["doc"]["_id"] == "forged-receipt"));
    assert!(!changes
        .iter()
        .any(|c| c["doc"]["_id"] == "txn-1:forged-receipt"));
}

/// Issue #25 review remediation (defense in depth): even a row seeded with a foreign `externalId`
/// must not let a workspace member read or delete another workspace's blob. Authorization passes
/// against the crafted row's workspace; the blob path must still be server-owned.
#[test]
fn crafted_external_id_cannot_read_or_delete_a_foreign_blob() {
    let server = TestServer::start("receipts_forged_external");
    let victim_token = server.register("victim@example.com");
    let attacker_token = server.register("attacker@example.com");
    let victim_workspace = server.default_workspace(&victim_token);
    let attacker_workspace = server.default_workspace(&attacker_token);

    let victim = server.upload_ok(&victim_token, "victim.pdf", "application/pdf", PDF_BYTES);
    let victim_id = victim["_id"].as_str().unwrap().to_string();
    let victim_external_id = format!("{}/{}.pdf", victim_workspace, victim_id);
    assert!(
        server.receipts_dir.join(&victim_external_id).exists(),
        "the victim blob must exist before the attack"
    );

    let attacker_user = server.workspace_user_id(&attacker_workspace);
    let conn = rusqlite::Connection::open(server.db_path()).unwrap();
    conn.execute(
        "INSERT INTO receipts (_id, userId, workspaceId, originalFilename, mimeType, size, sha256, \
         store, externalId, status, createdAt, data, updatedAt, deletedAt, _localUpdatedAt, _dirty, \
         _syncState) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,NULL,?13,0,'synced')",
        rusqlite::params![
            "crafted-receipt",
            attacker_user,
            attacker_workspace,
            "victim.pdf",
            "application/pdf",
            PDF_BYTES.len() as i64,
            "0".repeat(64),
            "local",
            victim_external_id,
            "available",
            "2026-11-30T00:00:00Z",
            "{}",
            "2026-11-30T00:00:00Z",
        ],
    )
    .unwrap();
    drop(conn);

    let foreign_get = server.get_receipt(&attacker_token, "crafted-receipt");
    assert!(
        matches!(foreign_get.status().as_u16(), 403 | 404),
        "an inconsistent externalId must not resolve: {}",
        foreign_get.status()
    );
    let body = foreign_get.bytes().unwrap();
    assert_ne!(
        body.as_ref(),
        PDF_BYTES,
        "no foreign blob bytes may leak through a crafted externalId"
    );

    let foreign_delete = server.delete_receipt(&attacker_token, "crafted-receipt");
    assert!(
        matches!(foreign_delete.status().as_u16(), 403 | 404),
        "a crafted externalId must not authorize a foreign delete: {}",
        foreign_delete.status()
    );
    assert!(
        server.receipts_dir.join(&victim_external_id).exists(),
        "the victim blob must survive the refused delete"
    );
    assert_eq!(
        server
            .get_receipt(&victim_token, &victim_id)
            .status()
            .as_u16(),
        200
    );
}

/// Issue #25 review remediation: `Content-Length` comes from the bytes actually served, so a row
/// with a forged `size` (which a client could once push) cannot desynchronise the body or panic
/// hyper.
#[test]
fn a_size_mismatch_serves_the_real_bytes_without_panicking() {
    let server = TestServer::start("receipts_size_mismatch");
    let token = server.register("sizemismatch@example.com");

    let uploaded = server.upload_ok(&token, "invoice.pdf", "application/pdf", PDF_BYTES);
    let receipt_id = uploaded["_id"].as_str().unwrap().to_string();

    let conn = rusqlite::Connection::open(server.db_path()).unwrap();
    conn.execute(
        "UPDATE receipts SET size = ?1 WHERE _id = ?2",
        rusqlite::params![9_000_000_000i64, &receipt_id],
    )
    .unwrap();
    drop(conn);

    let response = server.get_receipt(&token, &receipt_id);
    assert_eq!(response.status().as_u16(), 200);
    assert_eq!(
        response.headers()["content-length"].to_str().unwrap(),
        PDF_BYTES.len().to_string()
    );
    assert_eq!(response.bytes().unwrap().to_vec(), PDF_BYTES);

    // A second request proves the connection/task survived the mismatched row.
    let again = server.get_receipt(&token, &receipt_id);
    assert_eq!(again.status().as_u16(), 200);
    assert_eq!(again.bytes().unwrap().to_vec(), PDF_BYTES);
}

/// Adoption across workspaces must move the blob, because `externalId` is part of the server-owned
/// identity (`<workspaceId>/<receiptId><ext>`). A receipt that kept pointing at its old workspace
/// would be unreadable once the row's workspace changed.
#[test]
fn adoption_moves_the_blob_into_the_transaction_workspace() {
    let server = TestServer::start("receipts_adoption");
    let token = server.register("adoption@example.com");
    let oldest_workspace = server.default_workspace(&token);
    let second_workspace = server.create_workspace(&token, "Second household");
    assert_ne!(oldest_workspace, second_workspace);

    server.push_transaction(&token, &second_workspace, "txn-adopt-1");
    let receipt = server.upload_ok(&token, "invoice.pdf", "application/pdf", PDF_BYTES);
    let receipt_id = receipt["_id"].as_str().unwrap().to_string();
    assert_eq!(
        receipt["workspaceId"].as_str(),
        Some(oldest_workspace.as_str())
    );

    let old_external_id = format!("{}/{}.pdf", oldest_workspace, receipt_id);
    assert!(server.receipts_dir.join(&old_external_id).exists());

    assert_eq!(
        server
            .attach(&token, "txn-adopt-1", &receipt_id)
            .status()
            .as_u16(),
        200
    );

    let new_external_id = format!("{}/{}.pdf", second_workspace, receipt_id);
    assert!(
        server.receipts_dir.join(&new_external_id).exists(),
        "adoption must move the blob into the transaction's workspace"
    );
    assert!(
        !server.receipts_dir.join(&old_external_id).exists(),
        "the old blob must be removed after the move"
    );

    let response = server.get_receipt(&token, &receipt_id);
    assert_eq!(response.status().as_u16(), 200);
    assert_eq!(response.bytes().unwrap().to_vec(), PDF_BYTES);
}

/// TR-10 (issue #34): deleting an account reclaims the receipt bytes as well as the metadata row.
#[test]
fn account_deletion_removes_uploaded_receipt_blob() {
    let server = TestServer::start("receipts_account_delete");
    let (token, _user_id) = server.register_full("deleter@example.com");
    let workspace_id = server.default_workspace(&token);

    let uploaded = server.upload_ok(&token, "invoice.pdf", "application/pdf", PDF_BYTES);
    let receipt_id = uploaded["_id"].as_str().unwrap().to_string();
    let blob = server
        .receipts_dir
        .join(format!("{}/{}.pdf", workspace_id, receipt_id));
    assert!(blob.exists(), "the upload must write the blob");
    {
        let conn = rusqlite::Connection::open(server.db_path()).unwrap();
        let rows: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM receipts WHERE _id = ?1",
                rusqlite::params![&receipt_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(rows, 1, "the upload must write the row");
    }

    let response = server.account_delete(&token, "Password123!");
    assert_eq!(response.status().as_u16(), 200);

    assert!(!blob.exists(), "account deletion must remove the blob");
    assert_eq!(
        std::fs::read_dir(server.receipts_dir.join(&workspace_id))
            .unwrap()
            .count(),
        0,
        "the workspace directory must be left empty"
    );

    let conn = rusqlite::Connection::open(server.db_path()).unwrap();
    let receipt_rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM receipts", [], |r| r.get(0))
        .unwrap();
    assert_eq!(receipt_rows, 0);
    let user_rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))
        .unwrap();
    assert_eq!(user_rows, 0);
}

/// TR-11 (issue #34): a receipt inherited by a surviving shared-workspace owner keeps its blob and
/// stays readable by the new owner.
#[test]
fn account_deletion_keeps_a_reassigned_receipt_readable() {
    let server = TestServer::start("receipts_account_delete_shared");
    let (owner_token, owner_id) = server.register_full("owner34@example.com");
    let (member_token, _member_id) = server.register_full("member34@example.com");
    let workspace_id = server.create_workspace(&owner_token, "Shared household");
    let invite_id = server.invite(&owner_token, &workspace_id, "member34@example.com");
    server.accept_invite(&member_token, &invite_id);

    let uploaded = server.upload_to(
        &member_token,
        &workspace_id,
        "invoice.pdf",
        "application/pdf",
        PDF_BYTES,
    );
    assert_eq!(uploaded.status().as_u16(), 200);
    let body: Value = uploaded.json().unwrap();
    let receipt_id = body["data"]["_id"].as_str().unwrap().to_string();
    let blob = server
        .receipts_dir
        .join(format!("{}/{}.pdf", workspace_id, receipt_id));
    assert!(blob.exists(), "the upload must write the blob");

    let response = server.account_delete(&member_token, "Password123!");
    assert_eq!(response.status().as_u16(), 200);

    assert!(blob.exists(), "a reassigned receipt's blob must survive");
    {
        let conn = rusqlite::Connection::open(server.db_path()).unwrap();
        let row_user_id: String = conn
            .query_row(
                "SELECT userId FROM receipts WHERE _id = ?1",
                rusqlite::params![&receipt_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(row_user_id, owner_id);
    }

    let get = server.get_receipt(&owner_token, &receipt_id);
    assert_eq!(get.status().as_u16(), 200);
    assert_eq!(get.bytes().unwrap().to_vec(), PDF_BYTES);
}

/// TR-12 (issue #34): a receipt already tombstoned through `DELETE /receipts/:id` (blob gone, row
/// kept) makes the account-deletion sweep a no-op instead of an error.
#[test]
fn account_deletion_tolerates_a_previously_deleted_receipt() {
    let server = TestServer::start("receipts_account_delete_tombstone");
    let (token, _user_id) = server.register_full("tombstone34@example.com");

    let uploaded = server.upload_ok(&token, "invoice.pdf", "application/pdf", PDF_BYTES);
    let receipt_id = uploaded["_id"].as_str().unwrap().to_string();
    let workspace_id = uploaded["workspaceId"].as_str().unwrap().to_string();
    let blob = server
        .receipts_dir
        .join(format!("{}/{}.pdf", workspace_id, receipt_id));
    assert!(blob.exists());

    assert_eq!(
        server.delete_receipt(&token, &receipt_id).status().as_u16(),
        200
    );
    assert!(!blob.exists(), "the receipt delete must unlink the blob");

    let response = server.account_delete(&token, "Password123!");
    assert_eq!(response.status().as_u16(), 200);
    assert!(!blob.exists(), "the tombstoned blob must stay absent");

    let conn = rusqlite::Connection::open(server.db_path()).unwrap();
    let receipt_rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM receipts", [], |r| r.get(0))
        .unwrap();
    assert_eq!(receipt_rows, 0);
}

/// Returns this suite's source so the header and the call sites can be asserted mechanically.
fn suite_source() -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/receipts.rs");
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

/// Issue #36: the reserved block, the case registry and the module header are one fact. These
/// assertions make a stale header a failing test instead of a comment nobody re-reads.
#[test]
fn reserved_port_block_matches_the_module_header() {
    // A duplicate name would hand two tests the same port (the first match wins).
    let mut names = CASES.to_vec();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), CASE_COUNT, "duplicate case names in CASES");

    // Ports are consecutive from PORT_BASE and end exactly on PORT_LAST.
    let ports: Vec<u16> = (0..CASE_COUNT)
        .map(|offset| PORT_BASE + offset as u16)
        .collect();
    assert_eq!(ports.first().copied(), Some(PORT_BASE));
    assert_eq!(ports.last().copied(), Some(PORT_LAST));
    assert_eq!(PORT_LAST, PORT_BASE + CASE_COUNT as u16 - 1);
    let mut sorted = ports.clone();
    sorted.sort_unstable();
    sorted.dedup();
    assert_eq!(sorted, ports, "receipts ports must be unique");

    let source = suite_source();

    // Each registered case is started by exactly one test: no dead registry entry, no shared port.
    for name in CASES {
        let needle = format!("TestServer::start({name:?})");
        assert_eq!(
            source.matches(&needle).count(),
            1,
            "case {name:?} must be started by exactly one test"
        );
    }

    // The header must state the block this file actually reserves.
    let header = format!("Ports {PORT_BASE}-{PORT_LAST} are reserved for this suite");
    assert!(
        source.contains(&header),
        "module header must state: {header}"
    );
}

/// Issue #36: the block must stay clear of every other integration suite's ports.
#[test]
fn no_other_suite_claims_a_receipts_port() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    let mut offenders = Vec::new();
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        if path.file_name().and_then(|n| n.to_str()) == Some("receipts.rs")
            || path.extension().and_then(|e| e.to_str()) != Some("rs")
        {
            continue;
        }
        let text = std::fs::read_to_string(&path).unwrap();
        for token in text.split(|c: char| !c.is_ascii_digit()) {
            if token.len() != 5 {
                continue;
            }
            if let Ok(port) = token.parse::<u16>() {
                if (PORT_BASE..=PORT_LAST).contains(&port) {
                    offenders.push(format!("{}:{port}", path.display()));
                }
            }
        }
    }
    assert!(
        offenders.is_empty(),
        "another suite claims a port in {PORT_BASE}-{PORT_LAST}: {offenders:?}"
    );
}
