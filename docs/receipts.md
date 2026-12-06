# Receipt & Document Attachments

Receipts, invoices, warranties and tax documents attach to transactions as a **blob** plus a
**metadata document**. Issue #25; the hybrid document-store design is described in
`ajxcodes/projects#161`.

## Architecture: the `DocumentStore` port

The server half sits behind a small port (`kind` / `put` / `get` / `delete`) so the storage backend is additive:

```
Tauri / Web client
  └─ POST /receipts (multipart)          ──┐
  └─ GET  /receipts/:id (blob)           ──┤  kanegrowth-api (axum)
  └─ POST /transactions/:id/receipts     ──┤    ├─ DocumentStore port
                                           │    ├─ LocalDocumentStore (default)
                                           │    └─ PaperlessStore ──HTTP──► paperless-ngx (#29)
                                           │                          ├─ Redis
                                           └─ receipts table          └─ Postgres
```

| Adapter | Status | Storage |
|---|---|---|
| `local` | **default, this issue** | files under `KANEGROWTH_RECEIPTS_DIR` + a `receipts` row |
| `paperless` | planned, issue #29 | Paperless-ngx (durable storage, OCR, thumbnails, full-text search) |

The trait (`crates/kanegrowth-api/src/documents.rs`) is `kind` / `put` / `get` / `delete`. An
unknown `KANEGROWTH_DOCUMENT_STORE` value **fails fast at startup** instead of silently falling
back to local storage.

`LocalDocumentStore` writes `<root>/<workspaceId>/<receiptId><ext>` with the extension taken from
the MIME allow-list - the user-supplied filename is never a path segment. Writes go to a `.tmp`
sibling and are renamed into place, files are created `0600` on Unix, and ids containing `/`, `\`,
`..` or a control character are rejected.

## Routes

All routes live under `/api/v1`.

| Method | Path | Body | Result |
|---|---|---|---|
| `POST` | `/receipts` | multipart: `receipt` file, optional `workspaceId` text | `{success, data: {_id, originalFilename, mimeType, size, createdAt, updatedAt, workspaceId}}` |
| `GET` | `/receipts/:id` | — | the blob, with the stored `Content-Type` and `Content-Disposition: inline; filename="…"` |
| `DELETE` | `/receipts/:id` | — | `200`, or `409` while a live `transactionReceipts` row references it |
| `POST` | `/transactions/:id/receipts` | `{"receiptId": "…"}` | the link id (idempotent) |
| `DELETE` | `/transactions/:id/receipts/:receiptId` | — | `200`; tombstones the link |

### Authorization

Every route resolves the receipt/link workspace and reuses the household membership helpers
(`workspaces::is_member_conn` / `can_edit_conn`):

| Route | Requirement |
|---|---|
| `POST /receipts` | member of the requested workspace, else of the caller's oldest workspace |
| `GET /receipts/:id` | `is_member_conn` on the receipt's workspace (403 for everyone else) |
| `DELETE /receipts/:id` | `can_edit_conn` (owner/editor) |
| attach / detach | `can_edit_conn` on the transaction's (or receipt's) workspace |

A receipt whose workspace the caller does not belong to is always `403`, never a byte stream.
`POST /transactions/:id/receipts` accepts a transaction that has not reached the server yet
(a local-only create): it authorizes against the receipt and stores the link anyway, so an offline
queue drain never burns a receipt waiting for the transaction push. An unattached receipt the
caller uploaded is **adopted** into the transaction's workspace; a receipt that already has a live
link never changes workspace.

## Persistence

- `receipts(id, workspace_id, store, external_id, sha256, filename, mime_type, size_bytes,
  status, created_at, created_by)` — implemented as the repo-conventional synced table
  (`_id`, `userId`, `workspaceId`, `originalFilename`, `mimeType`, `size`, `sha256`, `store`,
  `externalId`, `status`, `createdAt`, `data`, `updatedAt`, `deletedAt`, …) in
  `apps/web/src/platform/db/migrations/sql/0012_receipt_sync.sql`. The join is
  `transactionReceipts(_id = "<transactionId>:<receiptId>", transactionId, receiptId, …)` — a
  synced document rather than a bare join table, so an attach can travel through `/sync/pull`.
- **Dedupe:** `(workspaceId, sha256)` over live rows. Uploading the same invoice twice returns the
  existing `_id` and writes nothing, so several transactions can share one blob.
- **Delete is a tombstone:** the blob is removed immediately, the row is tombstoned, and
  `/sync/pull` emits a tombstone so other devices drop the tile instead of keeping a ghost.

## Sync: metadata yes, blobs no

Receipt metadata is an ordinary synced entity (`receipt` → `receipts`,
`transactionReceipt` → `transactionReceipts`) in `/sync/bootstrap` and `/sync/pull`. Blobs never
enter `/sync/push` or `_outbox`: that channel is JSON ops with no blob column. The binary transfer
has its own queue (`apps/web/src/platform/sync/receiptUploadQueue.ts`), and clients fetch a blob
lazily with `GET /receipts/:id`, caching it in `platform/db/receiptBlobCache.ts`.

The rows themselves are **server-owned**: `/sync/push` rejects ops for `receipt` and
`transactionReceipt`, because the upload and attach/detach routes are their only writers. Letting a
client push those rows would let it rewrite `externalId`, the path the blob routes resolve. In
addition, `GET`/`DELETE /receipts/:id` derive the blob path from the row's server-owned
`workspaceId` + receipt id and refuse a stored `externalId` that disagrees, so a tampered row can
never read or delete another workspace's blob.

Client-side metadata is written with `Repository.upsertFromServer` (see
`platform/db/receiptMetadata.ts`), which stores the row as `_syncState = 'synced'`, `_dirty = 0` -
so caching a receipt that the server just confirmed never enqueues an outbox op.

### Upload verdict contract

The queue keeps the contract it has always had:

- **4xx** (unsupported type, oversize, still referenced) → terminal `rejected`, with the server's
  `message` surfaced as `rejectionReason`.
- **No response at all** (transport failure) → `retry` with exponential backoff.
- **2xx** → `uploaded` + `serverReceiptId`.

## Limits and content types

- Allowed: `image/jpeg`, `image/png`, `image/webp`, `application/pdf` (the same allow-list is
  enforced in the API, in `apps/web/src/features/transactions/receiptApi.ts`, and by the file
  input's `accept` filter). `image/jpg` is normalised to `image/jpeg`.
- Maximum upload: **5 MiB**. The multipart extractor is raised to 6 MiB for `POST /receipts` only
  (axum's default is 2 MiB), and `nginx.conf` sets `client_max_body_size 6m;` for the same reason.
- PDFs get a document tile and open in the existing `<iframe>` viewer; images render an image
  preview.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `KANEGROWTH_DOCUMENT_STORE` | `local` | Adapter name. `paperless` is reserved for #29 and fails fast today. |
| `KANEGROWTH_RECEIPTS_DIR` | `<db directory>/receipts` | Blob root for the `local` adapter (`/data/receipts` in the container image). |

No new service is required for the default configuration.

## Tests

- `cargo test -p kanegrowth-api --test receipts` — upload/get/delete, attach/detach through
  `/sync/pull`, workspace isolation, the 409 conflict and the size/type verdicts.
- `cargo test -p kanegrowth-api --test migrations` — migration 12 creates both tables.
- `apps/web/src/platform/sync/__tests__/receiptUploadQueue.test.ts` — the terminal-vs-retry
  verdict contract.
- `apps/web/src/platform/db/__tests__/receiptMetadata.test.ts` — the metadata cache writes through
  `upsertFromServer` (0 outbox rows), lists pulled receipts and honours tombstones.
- `apps/web/src/features/transactions/__tests__/receiptApi.test.ts` — the shared MIME/size rules.
- `apps/web/src/features/transactions/components/__tests__/ReceiptPreviewTile.test.tsx` — PDF
  tiles and the `<iframe>` viewer.
