mod common;
use common::*;
use rusqlite::Connection;
use std::process::Command;

#[test]
fn migrations_initialize_cleanly() {
    let db = temp_db("mig_init");
    // trigger server boot to run migrations
    let mut srv = start_server(&db, 18091);
    wait_health(18091);
    let conn = Connection::open(&db).unwrap();
    let v: i64 = conn
        .query_row("PRAGMA user_version;", [], |r| r.get(0))
        .unwrap();
    assert_eq!(v, 12);
    let user_columns: Vec<String> = {
        let mut stmt = conn.prepare("PRAGMA table_info(users)").unwrap();
        let rows = stmt.query_map([], |r| r.get::<_, String>(1)).unwrap();
        rows.filter_map(|r| r.ok()).collect()
    };
    assert!(user_columns.iter().any(|c| c == "settings"));
    for table in [
        "password_reset_tokens",
        "email_verification_tokens",
        "notifications",
    ] {
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name = ?1",
                [table],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 1, "missing table {table}");
    }
    let dedupe_index: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name = 'idx_notifications_user_dedupe'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(dedupe_index, 1, "missing notifications dedupe index");
    let _ = srv.kill();
    let _ = srv.wait();
}

#[test]
fn migrations_persist_across_reopen() {
    let db = temp_db("mig_persist");
    let mut srv = start_server(&db, 18092);
    wait_health(18092);
    // register a user
    let client = reqwest::blocking::Client::new();
    let _ = client
        .post("http://127.0.0.1:18092/api/v1/auth/register")
        .json(
            &serde_json::json!({"email":"p@example.com","password":"Password123!","fullName":"P"}),
        )
        .send()
        .unwrap();
    let _ = srv.kill();
    let _ = srv.wait();

    // second boot on same db file (must NOT delete it)
    let bin = env!("CARGO_BIN_EXE_kanegrowth-api");
    let mut srv2 = Command::new(bin)
        .env("KANEGROWTH_BIND", "127.0.0.1:18093")
        .env("KANEGROWTH_DB_PATH", &db)
        .env("KANEGROWTH_JWT_SECRET", "test-secret")
        .env("KANEGROWTH_CORS_ORIGINS", "http://localhost:8080")
        .spawn()
        .unwrap();
    // wait health
    for _ in 0..60 {
        if reqwest::blocking::get("http://127.0.0.1:18093/health").is_ok() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let _ = srv2.kill();
    let _ = srv2.wait();

    let conn = Connection::open(&db).unwrap();
    let v: i64 = conn
        .query_row("PRAGMA user_version;", [], |r| r.get(0))
        .unwrap();
    assert_eq!(v, 12);
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM users WHERE email='p@example.com'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(count >= 1);
}

/// Issue #23 TR-15: migration 11 adds household invites, the activity log and the sync op actor.
#[test]
fn migration_0011_creates_household_attribution_schema() {
    let db = temp_db("mig_attribution");
    let mut srv = start_server(&db, 18094);
    wait_health(18094);
    let conn = Connection::open(&db).unwrap();
    let v: i64 = conn
        .query_row("PRAGMA user_version;", [], |r| r.get(0))
        .unwrap();
    assert_eq!(v, 12);
    for table in ["workspace_invites", "activity_log"] {
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name = ?1",
                [table],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 1, "missing table {table}");
    }
    let columns: Vec<String> = {
        let mut stmt = conn.prepare("PRAGMA table_info(sync_operations)").unwrap();
        let rows = stmt.query_map([], |r| r.get::<_, String>(1)).unwrap();
        rows.filter_map(|r| r.ok()).collect()
    };
    assert!(columns.iter().any(|c| c == "actor_id"));
    let _ = srv.kill();
    let _ = srv.wait();
}

/// Issue #25: migration 12 adds the synced receipt metadata and its transaction links.
#[test]
fn receipt_tables_exist_after_migrations() {
    let db = temp_db("mig_receipts");
    let mut srv = start_server(&db, 18095);
    wait_health(18095);
    let conn = Connection::open(&db).unwrap();
    let v: i64 = conn
        .query_row("PRAGMA user_version;", [], |r| r.get(0))
        .unwrap();
    assert_eq!(v, 12);
    for table in ["receipts", "transactionReceipts"] {
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name = ?1",
                [table],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 1, "missing table {table}");
    }
    let receipt_columns: Vec<String> = {
        let mut stmt = conn.prepare("PRAGMA table_info(receipts)").unwrap();
        let rows = stmt.query_map([], |r| r.get::<_, String>(1)).unwrap();
        rows.filter_map(|r| r.ok()).collect()
    };
    for column in [
        "userId",
        "workspaceId",
        "originalFilename",
        "mimeType",
        "size",
        "sha256",
        "store",
        "externalId",
        "status",
        "createdAt",
    ] {
        assert!(
            receipt_columns.iter().any(|c| c == column),
            "missing receipts column {column}"
        );
    }
    let link_columns: Vec<String> = {
        let mut stmt = conn
            .prepare("PRAGMA table_info(transactionReceipts)")
            .unwrap();
        let rows = stmt.query_map([], |r| r.get::<_, String>(1)).unwrap();
        rows.filter_map(|r| r.ok()).collect()
    };
    for column in ["transactionId", "receiptId"] {
        assert!(
            link_columns.iter().any(|c| c == column),
            "missing transactionReceipts column {column}"
        );
    }
    let _ = srv.kill();
    let _ = srv.wait();
}
