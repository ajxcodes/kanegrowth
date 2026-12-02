mod common;

use common::*;
use serde_json::Value;

const PORT_METADATA: u16 = 18300;
const PORT_COMPAT: u16 = 18301;

/// TR-12 - the public metadata endpoint is open, exact, and contains no runtime secrets.
#[test]
fn version_endpoint_is_public_exact_and_contains_no_runtime_secrets() {
    let db = temp_db("version_metadata");
    let mut srv = start_server(&db, PORT_METADATA);
    wait_health(PORT_METADATA);

    let resp = reqwest::blocking::get(format!("http://127.0.0.1:{PORT_METADATA}/version")).unwrap();
    assert_eq!(resp.status().as_u16(), 200);
    let body: Value = resp.json().unwrap();

    // Exactly the five required keys, nothing else (no environment, hostname, path or secret).
    let object = body.as_object().unwrap();
    let mut keys: Vec<String> = object.keys().cloned().collect();
    keys.sort();
    assert_eq!(
        keys,
        vec![
            "apiVersion",
            "buildTime",
            "commit",
            "supportedApiVersions",
            "version"
        ]
    );
    assert_eq!(body["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(body["apiVersion"], 1);
    assert_eq!(body["supportedApiVersions"], serde_json::json!([1]));
    assert!(!body["commit"].as_str().unwrap().is_empty());
    assert!(!body["buildTime"].as_str().unwrap().is_empty());
    for key in keys {
        let value = body[&key].as_str().unwrap_or("");
        for secret in [
            "jwt",
            "secret",
            "password",
            "token",
            "hostname",
            "127.0.0.1",
        ] {
            assert!(
                !value.to_lowercase().contains(secret),
                "{key} looks sensitive: {value}"
            );
        }
    }
    let _ = srv.kill();
    let _ = srv.wait();
}

/// TR-14 - unsupported pairs return `426` with a machine-readable reason on data routes, while
/// `/health`, `/version` and the auth session routes (refresh, logout) stay open.
#[test]
fn unsupported_pairs_return_426_while_diagnostics_and_auth_session_routes_stay_open() {
    let db = temp_db("version_compat");
    let mut srv = start_server(&db, PORT_COMPAT);
    wait_health(PORT_COMPAT);
    let base = format!("http://127.0.0.1:{PORT_COMPAT}");

    let client = reqwest::blocking::Client::new();

    let probe = |api_version: &str| -> (u16, Value) {
        let resp = client
            .get(format!("{base}/api/v1/workspaces"))
            .header("X-KG-Client-Version", "0.1.0")
            .header("X-KG-Api-Version", api_version)
            .send()
            .unwrap();
        let status = resp.status().as_u16();
        let body: Value = resp.json().unwrap();
        (status, body)
    };

    // Data routes: below the window is client_too_old, above it server_too_old.
    let (status, old) = probe("0");
    assert_eq!(status, 426);
    assert_eq!(old["reason"], "client_too_old");
    assert_eq!(old["apiVersion"], 1);
    assert_eq!(old["supportedApiVersions"], serde_json::json!([1]));

    let (status, new) = probe("2");
    assert_eq!(status, 426);
    assert_eq!(new["reason"], "server_too_old");

    // A supported pair must not be rejected: the response is auth-dependent (401), not 426.
    let (status, _) = probe("1");
    assert_eq!(status, 401);

    // A malformed API version header has its own machine-readable rejection.
    let resp = client
        .get(format!("{base}/api/v1/workspaces"))
        .header("X-KG-Api-Version", "abc")
        .send()
        .unwrap();
    assert_eq!(resp.status().as_u16(), 400);
    let body: Value = resp.json().unwrap();
    assert_eq!(body["reason"], "invalid_api_version");

    // Diagnostics stay open regardless of the headers a mismatched client sends.
    let health = client
        .get(format!("{base}/health"))
        .header("X-KG-Api-Version", "0")
        .send()
        .unwrap();
    assert_eq!(health.status().as_u16(), 200);
    let version = client
        .get(format!("{base}/version"))
        .header("X-KG-Api-Version", "2")
        .send()
        .unwrap();
    assert_eq!(version.status().as_u16(), 200);

    // Auth session routes (refresh, logout) must remain reachable for an outdated client.
    let refresh = client
        .post(format!("{base}/api/v1/auth/refresh"))
        .header("X-KG-Api-Version", "0")
        .body("{\"refreshToken\":\"nope\"}")
        .header("Content-Type", "application/json")
        .send()
        .unwrap();
    assert_eq!(
        refresh.status().as_u16(),
        401,
        "refresh must bypass the gate"
    );

    let logout = client
        .post(format!("{base}/api/v1/auth/logout"))
        .header("X-KG-Api-Version", "0")
        .header("Content-Type", "application/json")
        .body("{}")
        .send()
        .unwrap();
    assert_eq!(logout.status().as_u16(), 200, "logout must bypass the gate");

    let _ = srv.kill();
    let _ = srv.wait();
}
