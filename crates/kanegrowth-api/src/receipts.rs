//! Issue #25: receipt & document attachments.
//!
//! A receipt is a blob plus a metadata row. The blob lives behind the
//! [`crate::documents::DocumentStore`] port (default: the `local` adapter); this module owns the
//! metadata (`receipts`), the attach links (`transactionReceipts`) and every SQL statement the
//! routes need - `tests/arch_boundaries.rs::no_sql_in_handlers` keeps that SQL out of `main.rs`.
//!
//! Routes (wire paths, all under `/api/v1`):
//!
//! | Method | Path | Authorization |
//! |---|---|---|
//! | POST | `/receipts` | any workspace member (uploads into their oldest workspace by default) |
//! | GET | `/receipts/:id` | `is_member_conn` on the receipt's workspace |
//! | DELETE | `/receipts/:id` | `can_edit_conn`, refused with 409 while a live link exists |
//! | POST | `/transactions/:id/receipts` | `can_edit_conn` on the transaction's (or receipt's) workspace |
//! | DELETE | `/transactions/:id/receipts/:receiptId` | `can_edit_conn` on the link's workspace |
//!
//! Metadata is a synced document (it travels through `/sync/pull`); bytes never do. That is why an
//! attach shows up on a second device while the blob is fetched lazily from `GET /receipts/:id`.

use crate::models::{ApiResponse, AttachReceiptRequest, ReceiptDto};
use crate::util::now_iso;
use axum::{
    body::Body,
    extract::{Multipart, Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{Json, Response},
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::documents::{extension_for_mime, DocumentStore, ALLOWED_MIME_TYPES};
use crate::{require_claims, AppState};

/// Application-level upload ceiling. The multipart extractor is capped one MiB higher
/// (`RECEIPT_BODY_LIMIT` in `main.rs`) so a 5 MiB file plus multipart framing still fits.
const MAX_RECEIPT_BYTES: usize = 5 * 1024 * 1024;

const SIZE_LIMIT_MESSAGE: &str = "Receipt file exceeds the 5 MB size limit";
const TYPE_MESSAGE: &str = "Receipt must be a JPEG, PNG, WebP image, or PDF";

type ApiError = (StatusCode, Json<Value>);

fn api_error(status: StatusCode, message: impl Into<String>) -> ApiError {
    (
        status,
        Json(json!({"success": false, "message": message.into()})),
    )
}

/// Normalises the multipart `Content-Type`: lowercased, parameters stripped, and `image/jpg`
/// folded onto the canonical `image/jpeg`.
fn normalise_mime(raw: &str) -> String {
    let base = raw
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match base.as_str() {
        "image/jpg" | "image/pjpeg" => "image/jpeg".to_string(),
        other => other.to_string(),
    }
}

/// A live (`deletedAt IS NULL`) `receipts` row.
struct ReceiptRow {
    id: String,
    user_id: String,
    workspace_id: Option<String>,
    original_filename: String,
    mime_type: String,
    size: i64,
    external_id: Option<String>,
    created_at: String,
    updated_at: String,
}

impl ReceiptRow {
    fn dto(&self) -> ReceiptDto {
        ReceiptDto {
            id: self.id.clone(),
            original_filename: self.original_filename.clone(),
            mime_type: self.mime_type.clone(),
            size: self.size,
            created_at: self.created_at.clone(),
            updated_at: self.updated_at.clone(),
            workspace_id: self.workspace_id.clone(),
        }
    }

    fn workspace_or_empty(&self) -> String {
        self.workspace_id.clone().unwrap_or_default()
    }
}

/// The only blob path the server resolves for a receipt.
///
/// `externalId` is a promoted column in a synced table, so it must never be trusted on its own:
/// the path is derived from the row's server-owned workspace/receipt ids plus the allow-listed MIME
/// extension, and a stored value that disagrees is treated as an inconsistent row. That keeps a
/// crafted `externalId` from redirecting `GET`/`DELETE` into another workspace's blobs.
fn server_owned_external_id(receipt: &ReceiptRow) -> Option<String> {
    let workspace_id = receipt
        .workspace_id
        .as_deref()
        .filter(|workspace| !workspace.is_empty())?;
    let extension = extension_for_mime(&receipt.mime_type)?;
    Some(format!("{workspace_id}/{}{extension}", receipt.id))
}

/// Returns the blob path only when the stored `externalId` is exactly the server-owned one.
fn verified_external_id(receipt: &ReceiptRow) -> Option<String> {
    let expected = server_owned_external_id(receipt)?;
    match receipt.external_id.as_deref() {
        Some(stored) if stored == expected => Some(expected),
        stored => {
            tracing::warn!(
                receipt_id = %receipt.id,
                stored_external_id = stored.unwrap_or("<none>"),
                expected_external_id = %expected,
                "refusing receipt blob access: externalId is not the server-owned path"
            );
            None
        }
    }
}

/// Issue #34: blob ids for every receipt row an account deletion is about to remove.
///
/// Call this *after* the shared-workspace `userId` reassignment pass: only rows still owned by the
/// departing user are returned, so a receipt inherited by a surviving owner keeps its blob. Ids are
/// derived through `verified_external_id`, never taken from a bare `externalId`, and `store` keeps
/// one adapter's ids away from another's `delete`.
pub(crate) fn receipt_blob_ids_owned_by(
    conn: &Connection,
    user_id: &str,
    store: &str,
) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT _id, userId, workspaceId, originalFilename, mimeType, size, externalId, \
             createdAt, updatedAt FROM receipts WHERE userId = ?1 AND store = ?2",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![user_id, store], |r| {
            Ok(ReceiptRow {
                id: r.get(0)?,
                user_id: r.get(1)?,
                workspace_id: r.get(2)?,
                original_filename: r.get(3)?,
                mime_type: r.get(4)?,
                size: r.get(5)?,
                external_id: r.get(6)?,
                created_at: r.get(7)?,
                updated_at: r.get(8)?,
            })
        })
        .map_err(|e| e.to_string())?;

    let mut ids = Vec::new();
    for row in rows {
        let row = row.map_err(|e| e.to_string())?;
        if let Some(external_id) = verified_external_id(&row) {
            ids.push(external_id);
        }
    }
    Ok(ids)
}

fn select_receipt(conn: &Connection, id: &str, include_deleted: bool) -> Option<ReceiptRow> {
    let deleted_clause = if include_deleted {
        ""
    } else {
        " AND deletedAt IS NULL"
    };
    conn.query_row(
        &format!(
            "SELECT _id, userId, workspaceId, originalFilename, mimeType, size, externalId, \
             createdAt, updatedAt FROM receipts WHERE _id = ?1{deleted_clause}"
        ),
        params![id],
        |r| {
            Ok(ReceiptRow {
                id: r.get(0)?,
                user_id: r.get(1)?,
                workspace_id: r.get(2)?,
                original_filename: r.get(3)?,
                mime_type: r.get(4)?,
                size: r.get(5)?,
                external_id: r.get(6)?,
                created_at: r.get(7)?,
                updated_at: r.get(8)?,
            })
        },
    )
    .ok()
}

/// Dedupe lookup: `(workspaceId, sha256)` over live rows, so the same invoice uploaded twice shares
/// one blob and can be attached to several transactions.
fn find_receipt_by_sha(conn: &Connection, workspace_id: &str, sha256: &str) -> Option<ReceiptRow> {
    let id: String = conn
        .query_row(
            "SELECT _id FROM receipts WHERE workspaceId = ?1 AND sha256 = ?2 AND deletedAt IS NULL LIMIT 1",
            params![workspace_id, sha256],
            |r| r.get(0),
        )
        .ok()?;
    select_receipt(conn, &id, false)
}

fn insert_receipt(
    conn: &Connection,
    row: &ReceiptRow,
    user_id: &str,
    sha256: &str,
    store: &str,
    status: &str,
) -> Result<(), String> {
    let data = json!({
        "_id": row.id,
        "originalFilename": row.original_filename,
        "mimeType": row.mime_type,
        "size": row.size,
        "sha256": sha256,
        "store": store,
        "status": status,
        "createdAt": row.created_at,
        "updatedAt": row.updated_at,
        "workspaceId": row.workspace_id,
        "userId": user_id,
        "createdBy": user_id,
    });
    conn.execute(
        "INSERT INTO receipts (_id, userId, workspaceId, originalFilename, mimeType, size, sha256, \
         store, externalId, status, createdAt, data, updatedAt, deletedAt, _localUpdatedAt, _dirty, \
         _syncState) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,NULL,?14,0,'synced')",
        params![
            row.id,
            user_id,
            row.workspace_id,
            row.original_filename,
            row.mime_type,
            row.size,
            sha256,
            store,
            row.external_id,
            status,
            row.created_at,
            serde_json::to_string(&data).map_err(|e| e.to_string())?,
            row.updated_at,
            row.updated_at,
        ],
    )
    .map_err(|e| format!("insert receipt: {e}"))?;
    Ok(())
}

/// The caller's oldest workspace membership - the implicit target of a bare multipart upload (the
/// client posts only the file, see `apps/web/src/lib/axiosInstance.ts`).
fn default_workspace_conn(conn: &Connection, user_id: &str) -> Option<String> {
    conn.query_row(
        "SELECT workspace_id FROM workspace_members WHERE user_id = ?1 ORDER BY created_at ASC \
         LIMIT 1",
        params![user_id],
        |r| r.get(0),
    )
    .ok()
}

fn transaction_workspace(conn: &Connection, transaction_id: &str) -> Option<String> {
    conn.query_row(
        "SELECT workspaceId FROM transactions WHERE _id = ?1 AND deletedAt IS NULL",
        params![transaction_id],
        |r| r.get::<_, Option<String>>(0),
    )
    .ok()
    .flatten()
}

fn live_link_count_for_receipt(conn: &Connection, receipt_id: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM transactionReceipts WHERE receiptId = ?1 AND deletedAt IS NULL",
        params![receipt_id],
        |r| r.get(0),
    )
    .unwrap_or(0)
}

fn upsert_link(
    conn: &Connection,
    transaction_id: &str,
    receipt_id: &str,
    workspace_id: &str,
    user_id: &str,
) -> Result<String, String> {
    let link_id = format!("{transaction_id}:{receipt_id}");
    let now = now_iso();
    let data = json!({
        "_id": link_id,
        "transactionId": transaction_id,
        "receiptId": receipt_id,
        "workspaceId": workspace_id,
        "userId": user_id,
        "createdBy": user_id,
        "updatedAt": now,
    });
    conn.execute(
        "INSERT INTO transactionReceipts (_id, userId, workspaceId, transactionId, receiptId, data, \
         updatedAt, deletedAt, _localUpdatedAt, _dirty, _syncState) \
         VALUES (?1,?2,?3,?4,?5,?6,?7,NULL,?8,0,'synced') \
         ON CONFLICT(_id) DO UPDATE SET deletedAt = NULL, updatedAt = excluded.updatedAt, \
         data = excluded.data, workspaceId = excluded.workspaceId, _syncState = 'synced', _dirty = 0",
        params![
            link_id,
            user_id,
            workspace_id,
            transaction_id,
            receipt_id,
            serde_json::to_string(&data).map_err(|e| e.to_string())?,
            now,
            now,
        ],
    )
    .map_err(|e| format!("upsert transaction receipt: {e}"))?;
    Ok(link_id)
}

fn tombstone_link(conn: &Connection, link_id: &str) -> Result<(), String> {
    let now = now_iso();
    conn.execute(
        "UPDATE transactionReceipts SET deletedAt = ?1, updatedAt = ?1, _localUpdatedAt = ?1, \
         _syncState = 'synced', _dirty = 0 WHERE _id = ?2",
        params![now, link_id],
    )
    .map_err(|e| format!("detach transaction receipt: {e}"))?;
    Ok(())
}

fn tombstone_receipt(conn: &Connection, receipt_id: &str) -> Result<(), String> {
    let now = now_iso();
    conn.execute(
        "UPDATE receipts SET deletedAt = ?1, updatedAt = ?1, _localUpdatedAt = ?1, \
         _syncState = 'synced', _dirty = 0 WHERE _id = ?2",
        params![now, receipt_id],
    )
    .map_err(|e| format!("delete receipt: {e}"))?;
    Ok(())
}

/// `inline; filename="…"`, with an RFC 5987 `filename*` for a non-ASCII original name. Quotes,
/// backslashes and CR/LF can never reach the header, so a crafted filename cannot split it.
fn content_disposition(filename: &str) -> String {
    let sanitised: String = filename
        .chars()
        .map(|c| {
            if c.is_ascii_graphic() && c != '"' && c != '\\' {
                c
            } else if c == ' ' {
                ' '
            } else {
                '_'
            }
        })
        .collect();
    let mut value = format!("inline; filename=\"{sanitised}\"");
    if !filename.is_ascii() {
        let encoded: String = filename
            .bytes()
            .map(|b| {
                if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
                    (b as char).to_string()
                } else {
                    format!("%{b:02X}")
                }
            })
            .collect();
        value.push_str(&format!("; filename*=UTF-8''{encoded}"));
    }
    value
}

/// POST `/receipts`: multipart upload (`receipt` file field, optional `workspaceId` text field).
pub async fn upload(
    State(state): State<AppState>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<Json<ApiResponse<ReceiptDto>>, ApiError> {
    let claims = require_claims(&state, &headers)?;

    let mut requested_workspace: Option<String> = None;
    let mut file: Option<(String, String, Vec<u8>)> = None;

    // Every field is drained (not just the first two): a client may put `workspaceId` after the
    // file, and multipart ordering is not part of the contract.
    while let Some(field) = multipart.next_field().await.map_err(|e| {
        api_error(
            StatusCode::BAD_REQUEST,
            format!("invalid multipart body: {e}"),
        )
    })? {
        let name = field.name().unwrap_or_default().to_string();
        match name.as_str() {
            "workspaceId" => {
                let text = field.text().await.map_err(|e| {
                    api_error(
                        StatusCode::BAD_REQUEST,
                        format!("invalid workspaceId field: {e}"),
                    )
                })?;
                let trimmed = text.trim().to_string();
                if !trimmed.is_empty() {
                    requested_workspace = Some(trimmed);
                }
            }
            "receipt" => {
                if file.is_some() {
                    return Err(api_error(
                        StatusCode::BAD_REQUEST,
                        "only one receipt file may be uploaded per request",
                    ));
                }
                let filename = field.file_name().unwrap_or("receipt").to_string();
                let mime = normalise_mime(field.content_type().unwrap_or(""));
                let bytes = field.bytes().await.map_err(|e| {
                    api_error(
                        StatusCode::BAD_REQUEST,
                        format!("invalid receipt field: {e}"),
                    )
                })?;
                file = Some((filename, mime, bytes.to_vec()));
            }
            _ => {}
        }
    }

    let (filename, mime_type, bytes) = file.ok_or(api_error(
        StatusCode::BAD_REQUEST,
        "expected a multipart file field named 'receipt'",
    ))?;

    if !ALLOWED_MIME_TYPES.contains(&mime_type.as_str()) || extension_for_mime(&mime_type).is_none()
    {
        return Err(api_error(StatusCode::BAD_REQUEST, TYPE_MESSAGE));
    }
    if bytes.len() > MAX_RECEIPT_BYTES {
        return Err(api_error(StatusCode::PAYLOAD_TOO_LARGE, SIZE_LIMIT_MESSAGE));
    }

    let workspace_id = match requested_workspace {
        Some(workspace_id) => {
            let allowed = {
                let conn = crate::db::conn(&state.db);
                crate::workspaces::is_member_conn(&conn, &workspace_id, &claims.sub)
            };
            if !allowed {
                return Err(api_error(StatusCode::FORBIDDEN, "forbidden"));
            }
            workspace_id
        }
        None => {
            let conn = crate::db::conn(&state.db);
            default_workspace_conn(&conn, &claims.sub).ok_or_else(|| {
                api_error(
                    StatusCode::BAD_REQUEST,
                    "no workspace available; create a workspace before uploading receipts",
                )
            })?
        }
    };

    let sha256 = hex::encode(Sha256::digest(&bytes));
    {
        let conn = crate::db::conn(&state.db);
        if let Some(existing) = find_receipt_by_sha(&conn, &workspace_id, &sha256) {
            return Ok(Json(ApiResponse::data(existing.dto())));
        }
    }

    let receipt_id = Uuid::new_v4().to_string();
    let now = now_iso();
    let store = state.documents.kind();
    let external_id = state
        .documents
        .put(&workspace_id, &receipt_id, &filename, &mime_type, &bytes)
        .map_err(|e| {
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("failed to store receipt: {e}"),
            )
        })?;

    let row = ReceiptRow {
        id: receipt_id,
        user_id: claims.sub.clone(),
        workspace_id: Some(workspace_id),
        original_filename: filename,
        mime_type,
        size: bytes.len() as i64,
        external_id: Some(external_id),
        created_at: now.clone(),
        updated_at: now,
    };

    {
        let conn = crate::db::conn(&state.db);
        insert_receipt(&conn, &row, &claims.sub, &sha256, store, "available")
            .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    }

    Ok(Json(ApiResponse::data(row.dto())))
}

/// GET `/receipts/:id`: the exact bytes with the stored MIME type and original filename.
pub async fn get(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let claims = require_claims(&state, &headers)?;

    let receipt = {
        let conn = crate::db::conn(&state.db);
        let receipt = select_receipt(&conn, &id, false)
            .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "receipt not found"))?;
        if !crate::workspaces::is_member_conn(&conn, &receipt.workspace_or_empty(), &claims.sub) {
            // A receipt in a workspace the caller does not belong to is reported as forbidden -
            // never as a byte stream, and without disclosing whether the id resolved.
            return Err(api_error(StatusCode::FORBIDDEN, "forbidden"));
        }
        receipt
    };

    let external_id = verified_external_id(&receipt)
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "receipt blob not found"))?;
    let bytes = state.documents.get(&external_id).map_err(|e| {
        api_error(
            StatusCode::NOT_FOUND,
            format!("receipt blob not found: {e}"),
        )
    })?;

    let byte_len = bytes.len();
    if receipt.size != byte_len as i64 {
        // `size` is metadata, not the transport contract. Serving `Content-Length` from a forged
        // row would desynchronise the body (and can panic hyper); the actual byte length wins.
        tracing::warn!(
            receipt_id = %receipt.id,
            stored_size = receipt.size,
            actual_size = byte_len,
            "receipt size metadata does not match the stored blob; serving the actual bytes"
        );
    }

    let mut response = Response::new(Body::from(bytes));
    let headers_mut = response.headers_mut();
    let header_value = |value: String| {
        HeaderValue::from_str(&value).map_err(|_| {
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "invalid receipt metadata",
            )
        })
    };
    headers_mut.insert(
        header::CONTENT_TYPE,
        header_value(receipt.mime_type.clone())?,
    );
    headers_mut.insert(header::CONTENT_LENGTH, header_value(byte_len.to_string())?);
    headers_mut.insert(
        header::CONTENT_DISPOSITION,
        header_value(content_disposition(&receipt.original_filename))?,
    );
    Ok(response)
}

/// DELETE `/receipts/:id`: removes the blob and tombstones the row, but only once nothing live
/// references it (409 otherwise, so a shared receipt cannot vanish from another transaction).
pub async fn delete_receipt(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<ApiResponse<Value>>, ApiError> {
    let claims = require_claims(&state, &headers)?;

    let receipt = {
        let conn = crate::db::conn(&state.db);
        let receipt = select_receipt(&conn, &id, false)
            .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "receipt not found"))?;
        if !crate::workspaces::can_edit_conn(&conn, &receipt.workspace_or_empty(), &claims.sub) {
            return Err(api_error(StatusCode::FORBIDDEN, "forbidden"));
        }
        if live_link_count_for_receipt(&conn, &receipt.id) > 0 {
            return Err(api_error(
                StatusCode::CONFLICT,
                "Receipt is still attached to a transaction; detach it before deleting",
            ));
        }
        receipt
    };

    // Resolve the blob from server-owned ids only: a tampered `externalId` must never let a
    // workspace member delete another workspace's blob.
    let external_id = verified_external_id(&receipt)
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "receipt blob not found"))?;

    state.documents.delete(&external_id).map_err(|e| {
        api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("failed to delete receipt blob: {e}"),
        )
    })?;

    {
        let conn = crate::db::conn(&state.db);
        tombstone_receipt(&conn, &receipt.id)
            .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    }

    Ok(Json(ApiResponse::data(json!({"deleted": true, "_id": id}))))
}

/// POST `/transactions/:id/receipts`: idempotent attach.
///
/// A locally created transaction may not have reached the server yet, so a missing transaction row
/// authorizes against the receipt's workspace and stores the link anyway - the queue must never burn
/// a receipt because the transaction syncs a moment later.
pub async fn attach(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(transaction_id): Path<String>,
    Json(body): Json<AttachReceiptRequest>,
) -> Result<Json<ApiResponse<Value>>, ApiError> {
    let claims = require_claims(&state, &headers)?;

    let conn = crate::db::conn(&state.db);
    let receipt = select_receipt(&conn, &body.receipt_id, false)
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "receipt not found"))?;

    let workspace_id = match transaction_workspace(&conn, &transaction_id) {
        Some(transaction_workspace) => {
            if !crate::workspaces::can_edit_conn(&conn, &transaction_workspace, &claims.sub) {
                return Err(api_error(StatusCode::FORBIDDEN, "forbidden"));
            }
            if receipt.workspace_or_empty() != transaction_workspace {
                // Adoption: the uploader can pull an unattached receipt into the transaction's
                // workspace. A receipt with a live link never changes workspace.
                let adoptable = receipt.user_id == claims.sub
                    && live_link_count_for_receipt(&conn, &receipt.id) == 0;
                if !adoptable {
                    return Err(api_error(StatusCode::FORBIDDEN, "forbidden"));
                }
                adopt_receipt(
                    &conn,
                    state.documents.as_ref(),
                    &receipt,
                    &transaction_workspace,
                )
                .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
            }
            transaction_workspace
        }
        None => {
            let workspace_id = receipt.workspace_or_empty();
            if !crate::workspaces::can_edit_conn(&conn, &workspace_id, &claims.sub) {
                return Err(api_error(StatusCode::FORBIDDEN, "forbidden"));
            }
            workspace_id
        }
    };

    let link_id = upsert_link(
        &conn,
        &transaction_id,
        &receipt.id,
        &workspace_id,
        &claims.sub,
    )
    .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    Ok(Json(ApiResponse::data(json!({
        "linkId": link_id,
        "transactionId": transaction_id,
        "receiptId": receipt.id,
    }))))
}

fn adopt_receipt(
    conn: &Connection,
    documents: &dyn DocumentStore,
    receipt: &ReceiptRow,
    workspace_id: &str,
) -> Result<(), String> {
    let old_external_id = receipt
        .external_id
        .as_deref()
        .ok_or_else(|| "receipt has no stored blob".to_string())?;
    let expected_old = server_owned_external_id(receipt)
        .ok_or_else(|| "receipt has no server-owned blob path".to_string())?;
    if old_external_id != expected_old {
        return Err("receipt external id does not match its workspace".to_string());
    }

    // The blob path is part of the server-owned identity (`<workspaceId>/<receiptId><ext>`), so
    // adoption moves the bytes rather than leaving `externalId` pointing at the old workspace.
    let bytes = documents.get(old_external_id)?;
    let new_external_id = documents.put(
        workspace_id,
        &receipt.id,
        &receipt.original_filename,
        &receipt.mime_type,
        &bytes,
    )?;

    let now = now_iso();
    let data: String = conn
        .query_row(
            "SELECT data FROM receipts WHERE _id = ?1",
            params![receipt.id],
            |r| r.get(0),
        )
        .unwrap_or_else(|_| "{}".to_string());
    let mut doc: Value = serde_json::from_str(&data).unwrap_or_else(|_| json!({}));
    doc["workspaceId"] = json!(workspace_id);
    doc["updatedAt"] = json!(now);
    conn.execute(
        "UPDATE receipts SET workspaceId = ?1, externalId = ?2, data = ?3, updatedAt = ?4, \
         _localUpdatedAt = ?4 WHERE _id = ?5",
        params![
            workspace_id,
            new_external_id,
            serde_json::to_string(&doc).map_err(|e| e.to_string())?,
            now,
            receipt.id,
        ],
    )
    .map_err(|e| format!("adopt receipt: {e}"))?;

    if new_external_id != old_external_id {
        if let Err(e) = documents.delete(old_external_id) {
            // The row already points at the new blob; a leftover old file is garbage, not data
            // loss, so this must not fail the attach.
            tracing::warn!(
                receipt_id = %receipt.id,
                external_id = %old_external_id,
                "failed to remove old receipt blob after adoption: {e}"
            );
        }
    }
    Ok(())
}

/// DELETE `/transactions/:id/receipts/:receiptId`: tombstones the link so `/sync/pull` emits a
/// tombstone instead of leaving a ghost tile on other devices. Already-absent links still 200.
pub async fn detach(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((transaction_id, receipt_id)): Path<(String, String)>,
) -> Result<Json<ApiResponse<Value>>, ApiError> {
    let claims = require_claims(&state, &headers)?;
    let link_id = format!("{transaction_id}:{receipt_id}");

    let conn = crate::db::conn(&state.db);
    let link_workspace: Option<String> = conn
        .query_row(
            "SELECT workspaceId FROM transactionReceipts WHERE _id = ?1 AND deletedAt IS NULL",
            params![link_id],
            |r| r.get::<_, Option<String>>(0),
        )
        .ok()
        .flatten();

    let workspace_id = match link_workspace {
        Some(workspace_id) if !workspace_id.is_empty() => workspace_id,
        _ => {
            // No live link: authorize against the receipt so a replayed detach cannot act as an
            // oracle for someone else's workspace.
            let receipt = select_receipt(&conn, &receipt_id, true)
                .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "receipt not found"))?;
            receipt.workspace_or_empty()
        }
    };

    if !crate::workspaces::can_edit_conn(&conn, &workspace_id, &claims.sub) {
        return Err(api_error(StatusCode::FORBIDDEN, "forbidden"));
    }

    tombstone_link(&conn, &link_id).map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    Ok(Json(ApiResponse::data(json!({
        "detached": true,
        "linkId": link_id,
    }))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalise_mime_folds_jpg_and_strips_parameters() {
        assert_eq!(normalise_mime("image/jpg"), "image/jpeg");
        assert_eq!(normalise_mime("IMAGE/PNG; charset=binary"), "image/png");
        assert_eq!(normalise_mime("application/pdf"), "application/pdf");
    }

    #[test]
    fn content_disposition_sanitises_quotes_and_line_breaks() {
        let header = content_disposition("in\"voice\r\n.pdf");
        assert!(header.starts_with("inline; filename=\""));
        assert!(!header.contains('\r'));
        assert!(!header.contains('\n'));
        assert!(header.contains("in_voice__.pdf"));
        // A non-ASCII name keeps a usable ASCII form and gains the RFC 5987 variant.
        let utf8 = content_disposition("beleg_ü.pdf");
        assert!(utf8.contains("filename*=UTF-8''"));
    }
}
