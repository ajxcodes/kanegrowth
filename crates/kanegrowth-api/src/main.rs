mod auth;
mod config;
mod db;
mod documents;
mod entity_map;
mod migrations;
mod models;
mod notifications;
mod ntfy;
mod offline_grant;
mod receipts;
mod sync;
mod util;
mod version;
mod workspaces;

use crate::auth::{extract_bearer, validate_access_token, Claims};
use crate::config::Config;
use crate::db::Db;
use crate::models::*;
use crate::ntfy::NtfyClient;
use axum::{
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Json},
    routing::{delete, get, patch, post},
    Router,
};
use serde::Deserialize;
use std::sync::Arc;

use tower_http::cors::{Any, CorsLayer};

#[derive(Clone)]
pub(crate) struct AppState {
    pub(crate) db: Db,
    pub(crate) config: Config,
    pub(crate) ntfy: NtfyClient,
    /// Issue #25: the swappable receipt-blob backend (`local` by default, Paperless in #29).
    pub(crate) documents: Arc<dyn documents::DocumentStore>,
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt::init();
    let config = Config::from_env();
    if config.offline_grant_private_key.is_none() {
        tracing::warn!(
            "KANEGROWTH_OFFLINE_GRANT_PRIVATE_KEY is not configured; auth responses will not carry an offline session grant"
        );
    }
    let db = db::open_db(&config.db_path).expect("db open");
    if !config.require_email_verification {
        // Existing accounts predate the renamed `isEmailVerified` field; without this backfill
        // they would be locked out by ProtectedRoute the moment the client starts reading it.
        auth::backfill_email_verified(&db).expect("email verification backfill");
    }
    let state = AppState {
        db: db.clone(),
        config: config.clone(),
        ntfy: NtfyClient::from_config(&config),
        documents: documents::from_config(&config)
            .expect("KANEGROWTH_DOCUMENT_STORE must name an implemented document store"),
    };
    if !state.ntfy.is_configured() {
        tracing::warn!(
            "NTFY_URL/NTFY_TOPIC are not configured; notifications will be stored in-app only"
        );
    }

    // CORS
    let cors = if config.cors_origins.iter().any(|o| o == "*") {
        CorsLayer::new()
            .allow_origin(Any)
            .allow_methods(Any)
            .allow_headers(Any)
    } else {
        let origins: Vec<axum::http::HeaderValue> = config
            .cors_origins
            .iter()
            .filter_map(|o| o.parse().ok())
            .collect();
        CorsLayer::new()
            .allow_origin(origins)
            .allow_methods(Any)
            .allow_headers(Any)
    };

    let app = Router::new()
        .route("/health", get(health))
        // Issue #50 (AC8): public, unauthenticated, closed-struct metadata. `/health` and
        // `/version` are the only root endpoints and are exempt from the compatibility gate.
        .route("/version", get(version_endpoint))
        .nest("/api/v1", open_api_router().merge(gated_api_router()))
        .layer(cors)
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(&config.bind).await.unwrap();
    tracing::info!("listening on {}", config.bind);
    axum::serve(listener, app).await.unwrap();
}

/// Auth routes stay outside the compatibility gate (AC9): an outdated client must still be able
/// to refresh its session, sign out, or recover its account.
fn open_api_router() -> Router<AppState> {
    Router::new()
        .route("/auth/register", post(auth_register))
        .route("/auth/login", post(auth_login))
        .route("/auth/refresh", post(auth_refresh))
        .route("/auth/logout", post(auth_logout))
        .route("/auth/logout-all", post(auth_logout_all))
        .route("/auth/user", get(auth_user).patch(auth_update_user))
        .route(
            "/auth/password-reset/request",
            post(auth_password_reset_request),
        )
        .route(
            "/auth/password-reset/confirm",
            post(auth_password_reset_confirm),
        )
        .route(
            "/auth/email-verification/confirm",
            post(auth_email_verify_confirm),
        )
        .route(
            "/auth/email-verification/resend",
            post(auth_email_verify_resend),
        )
        .route("/auth/account", delete(auth_account_delete))
        .route("/auth/account/deletion-impact", get(auth_account_impact))
        .route("/auth/legal/accept", post(auth_legal_accept))
}

/// Every non-auth data/workspace/sync/notification/receipt route sits behind the compatibility
/// middleware, applied before handler authorization so an unsupported pair receives `426`
/// rather than an auth-dependent response.
fn gated_api_router() -> Router<AppState> {
    Router::new()
        .route("/workspaces", get(ws_list).post(ws_create))
        .route("/workspaces/invites/received", get(ws_received_invites))
        .route(
            "/workspaces/invites/:invite_id/accept",
            post(ws_accept_invite),
        )
        .route(
            "/workspaces/invites/:invite_id/decline",
            post(ws_decline_invite),
        )
        .route("/workspaces/:id/members", post(ws_invite_member))
        .route("/workspaces/:id/invites", get(ws_pending_invites))
        .route(
            "/workspaces/:id/members/:user_id",
            patch(ws_update_member_role).delete(ws_remove_member),
        )
        .route("/workspaces/:id/activity", get(ws_activity))
        .route(
            "/workspaces/:id",
            get(ws_get).patch(ws_update).put(ws_update),
        )
        .route("/sync/bootstrap", get(sync_bootstrap))
        .route("/sync/pull", get(sync_pull))
        .route("/sync/push", post(sync_push))
        .route("/notifications", get(notifications_list))
        .route("/notifications/read-all", patch(notifications_read_all))
        .route(
            "/notifications/preferences",
            get(notifications_get_preferences).patch(notifications_patch_preferences),
        )
        .route("/notifications/events", post(notifications_create_event))
        .route("/notifications/:id/read", patch(notifications_mark_read))
        .route("/notifications/:id/dismiss", patch(notifications_dismiss))
        .route(
            "/receipts",
            post(receipts::upload).layer(DefaultBodyLimit::max(RECEIPT_BODY_LIMIT)),
        )
        .route(
            "/receipts/:id",
            get(receipts::get).delete(receipts::delete_receipt),
        )
        .route("/transactions/:id/receipts", post(receipts::attach))
        .route(
            "/transactions/:id/receipts/:receipt_id",
            delete(receipts::detach),
        )
        .layer(axum::middleware::from_fn(compatibility_gate))
}

/// Issue #50 (AC9): the compatibility gate. Requests outside the supported window receive
/// `426` with a machine-readable reason; `/health`, `/version` and every `/api/v1/auth` route
/// bypass this layer entirely.
async fn compatibility_gate(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let raw_api_version = req
        .headers()
        .get("x-kg-api-version")
        .and_then(|value| value.to_str().ok());
    let compatibility = version::classify_api_version(raw_api_version, version::api_version());
    if compatibility == version::ApiCompatibility::Supported {
        return next.run(req).await;
    }

    // Structured, bounded telemetry: the client version is recorded so the deprecation decision
    // (AC8/docs) is evidence-based. Never log authorization, cookies, hostnames or environment.
    let client_version = req
        .headers()
        .get("x-kg-client-version")
        .and_then(|value| value.to_str().ok())
        .map(|value| value.chars().take(32).collect::<String>())
        .unwrap_or_else(|| "unknown".to_string());
    let route = req.uri().path().to_string();
    let client_api = raw_api_version.map(|v| v.chars().take(8).collect::<String>());
    tracing::warn!(
        client_version = %client_version,
        client_api = ?client_api,
        reason = compatibility.reason().unwrap_or("unsupported"),
        route = %route,
        "rejected request outside the supported API window"
    );

    let reason = compatibility.reason().unwrap_or("unsupported");
    let body = serde_json::json!({
        "reason": reason,
        "message": compatibility.message(),
        "apiVersion": version::api_version(),
        "supportedApiVersions": version::supported_window(version::api_version()),
    });
    let status = if compatibility == version::ApiCompatibility::InvalidApiVersion {
        StatusCode::BAD_REQUEST
    } else {
        StatusCode::UPGRADE_REQUIRED
    };
    (status, Json(body)).into_response()
}

async fn version_endpoint() -> Json<version::ServerVersionPayload> {
    Json(version::version_payload())
}

/// Issue #25: axum's default 2 MiB extractor cap is below the 5 MiB receipt limit, so the upload
/// route raises it by exactly the multipart framing overhead. Every other route keeps the default.
const RECEIPT_BODY_LIMIT: usize = 6 * 1024 * 1024;

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({"status":"ok"}))
}

// --- refresh-token cookie helpers (web session persistence, PD-2) ---
const REFRESH_COOKIE: &str = "kg_refresh";
const REFRESH_COOKIE_PATH: &str = "/api/v1/auth";

fn is_secure_request(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(|v| v.eq_ignore_ascii_case("https"))
        .unwrap_or(false)
}

fn build_refresh_cookie(token: &str, max_age_secs: i64, secure: bool) -> String {
    let mut c = format!(
        "{}={}; HttpOnly; Path={}; SameSite=Lax; Max-Age={}",
        REFRESH_COOKIE, token, REFRESH_COOKIE_PATH, max_age_secs
    );
    if secure {
        c.push_str("; Secure");
    }
    c
}

fn clear_refresh_cookie(secure: bool) -> String {
    let mut c = format!(
        "{}=; HttpOnly; Path={}; SameSite=Lax; Max-Age=0",
        REFRESH_COOKIE, REFRESH_COOKIE_PATH
    );
    if secure {
        c.push_str("; Secure");
    }
    c
}

fn refresh_token_from_cookie(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    let prefix = format!("{}=", REFRESH_COOKIE);
    for part in raw.split(';') {
        let part = part.trim();
        if let Some(val) = part.strip_prefix(&prefix) {
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }
    None
}

fn set_cookie_headers(cookie: String) -> HeaderMap {
    let mut headers = HeaderMap::new();
    if let Ok(v) = HeaderValue::from_str(&cookie) {
        headers.insert(header::SET_COOKIE, v);
    }
    headers
}

// --- auth handlers ---
async fn auth_register(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<RegisterRequest>,
) -> Result<(HeaderMap, Json<ApiResponse<AuthData>>), (StatusCode, Json<serde_json::Value>)> {
    match crate::auth::register_user(&state.db, &state.config, &body) {
        Ok(data) => {
            let cookie = build_refresh_cookie(
                &data.refresh_token,
                state.config.refresh_ttl_days * 86_400,
                is_secure_request(&headers),
            );
            Ok((set_cookie_headers(cookie), Json(ApiResponse::data(data))))
        }
        Err(e) => Err((
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": e})),
        )),
    }
}

async fn auth_login(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<LoginRequest>,
) -> Result<(HeaderMap, Json<ApiResponse<AuthData>>), (StatusCode, Json<serde_json::Value>)> {
    match crate::auth::login_user(&state.db, &state.config, &body.email, &body.password) {
        Ok(data) => {
            let cookie = build_refresh_cookie(
                &data.refresh_token,
                state.config.refresh_ttl_days * 86_400,
                is_secure_request(&headers),
            );
            Ok((set_cookie_headers(cookie), Json(ApiResponse::data(data))))
        }
        Err(e) if e == "email not verified" => Err((
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({"message":"email not verified"})),
        )),
        Err(_) => Err((
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error":"invalid credentials"})),
        )),
    }
}

async fn auth_refresh(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<RefreshRequest>,
) -> Result<(HeaderMap, Json<ApiResponse<AuthData>>), (StatusCode, Json<serde_json::Value>)> {
    let rt = body
        .refresh_token
        .clone()
        .filter(|t| !t.is_empty())
        .or_else(|| refresh_token_from_cookie(&headers))
        .unwrap_or_default();
    if rt.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error":"missing refresh token"})),
        ));
    }
    match crate::auth::refresh_access(&state.db, &state.config, &rt) {
        Ok(data) => {
            let cookie = build_refresh_cookie(
                &data.refresh_token,
                state.config.refresh_ttl_days * 86_400,
                is_secure_request(&headers),
            );
            Ok((set_cookie_headers(cookie), Json(ApiResponse::data(data))))
        }
        Err(_) => Err((
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error":"invalid refresh token"})),
        )),
    }
}

async fn auth_logout(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<RefreshRequest>,
) -> Result<(HeaderMap, Json<ApiResponse<serde_json::Value>>), (StatusCode, Json<serde_json::Value>)>
{
    let rt = body
        .refresh_token
        .clone()
        .filter(|t| !t.is_empty())
        .or_else(|| refresh_token_from_cookie(&headers));
    if let Some(rt) = &rt {
        let _ = crate::auth::revoke_refresh(&state.db, rt);
    }
    let cookie = clear_refresh_cookie(is_secure_request(&headers));
    Ok((
        set_cookie_headers(cookie),
        Json(ApiResponse::data(serde_json::json!({"ok": true}))),
    ))
}

async fn auth_logout_all(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<serde_json::Value>>, (StatusCode, Json<serde_json::Value>)> {
    let token = extract_bearer(&headers).ok_or((
        StatusCode::UNAUTHORIZED,
        Json(serde_json::json!({"error":"unauthorized"})),
    ))?;
    let claims = validate_access_token(&state.config, &token).map_err(|_| {
        (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error":"unauthorized"})),
        )
    })?;
    let _ = crate::auth::revoke_all(&state.db, &claims.sub);
    Ok(Json(ApiResponse::data(serde_json::json!({"ok": true}))))
}

async fn auth_user(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<UserDto>>, (StatusCode, Json<serde_json::Value>)> {
    let token = extract_bearer(&headers).ok_or((
        StatusCode::UNAUTHORIZED,
        Json(serde_json::json!({"error":"unauthorized"})),
    ))?;
    let claims = validate_access_token(&state.config, &token).map_err(|_| {
        (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error":"unauthorized"})),
        )
    })?;
    match crate::auth::get_user(&state.db, &claims.sub) {
        Ok(u) => Ok(Json(ApiResponse::data(u))),
        Err(_) => Err((
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({"error":"not found"})),
        )),
    }
}

pub(crate) fn require_claims(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<Claims, (StatusCode, Json<serde_json::Value>)> {
    let token = extract_bearer(headers).ok_or_else(|| {
        (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"message":"unauthorized"})),
        )
    })?;
    validate_access_token(&state.config, &token).map_err(|_| {
        (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"message":"unauthorized"})),
        )
    })
}

async fn auth_update_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<UpdateUserRequest>,
) -> Result<Json<ApiResponse<UserDto>>, (StatusCode, Json<serde_json::Value>)> {
    let claims = require_claims(&state, &headers)?;
    crate::auth::patch_user(&state.db, &claims.sub, body)
        .map(|u| Json(ApiResponse::data(u)))
        .map_err(|e| {
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"message": e})),
            )
        })
}

async fn auth_password_reset_request(
    State(state): State<AppState>,
    Json(body): Json<PasswordResetRequest>,
) -> Result<Json<ApiResponse<AuthMessageResponse>>, (StatusCode, Json<serde_json::Value>)> {
    let token = crate::auth::create_password_reset(&state.db, &body.email).map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"message": e})),
        )
    })?;
    let dev_token = if state.config.dev_auth_tokens {
        token
    } else {
        None
    };
    Ok(Json(ApiResponse::data(AuthMessageResponse {
        message: "If that email is registered, a reset link has been sent.".to_string(),
        dev_token,
    })))
}

async fn auth_password_reset_confirm(
    State(state): State<AppState>,
    Json(body): Json<PasswordResetConfirmRequest>,
) -> Result<Json<ApiResponse<AuthMessageResponse>>, (StatusCode, Json<serde_json::Value>)> {
    crate::auth::reset_password(&state.db, &body.token, &body.password)
        .map(|_| {
            Json(ApiResponse::data(AuthMessageResponse {
                message: "Password updated".to_string(),
                dev_token: None,
            }))
        })
        .map_err(|e| {
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"message": e})),
            )
        })
}

async fn auth_email_verify_confirm(
    State(state): State<AppState>,
    Json(body): Json<EmailVerificationConfirmRequest>,
) -> Result<Json<ApiResponse<AuthMessageResponse>>, (StatusCode, Json<serde_json::Value>)> {
    crate::auth::confirm_email(&state.db, &body.token)
        .map(|_| {
            Json(ApiResponse::data(AuthMessageResponse {
                message: "Email verified".to_string(),
                dev_token: None,
            }))
        })
        .map_err(|e| {
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"message": e})),
            )
        })
}

async fn auth_email_verify_resend(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<EmailVerificationResendRequest>>,
) -> Result<Json<ApiResponse<AuthMessageResponse>>, (StatusCode, Json<serde_json::Value>)> {
    // Two client shapes share this route: a signed-in resend with only the bearer token, and a
    // signed-out resend (bounced from a 403 unverified login) that carries `{ email }`. Prefer the
    // authenticated subject, fall back to the address, and answer both identically so the route
    // never discloses whether an address is registered.
    let issued = match require_claims(&state, &headers) {
        Ok(claims) => crate::auth::create_email_verification(&state.db, &claims.sub).map(Some),
        Err(_) => {
            let requested_email = body
                .as_ref()
                .and_then(|Json(b)| b.email.clone())
                .map(|email| email.trim().to_string())
                .filter(|email| !email.is_empty());
            match requested_email {
                Some(email) => crate::auth::create_email_verification_by_email(&state.db, &email),
                None => Ok(None),
            }
        }
    };
    let dev_token = issued.map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"message": e})),
        )
    })?;
    let dev_token = if state.config.dev_auth_tokens {
        dev_token
    } else {
        None
    };
    Ok(Json(ApiResponse::data(AuthMessageResponse {
        message: "If that email is registered, a verification link has been sent.".to_string(),
        dev_token,
    })))
}

async fn auth_account_delete(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<DeleteAccountRequest>,
) -> Result<Json<ApiResponse<AuthMessageResponse>>, (StatusCode, Json<serde_json::Value>)> {
    let claims = require_claims(&state, &headers)?;
    crate::auth::delete_account(
        &state.db,
        state.documents.as_ref(),
        &claims.sub,
        &body.password,
    )
    .map(|_| {
        Json(ApiResponse::data(AuthMessageResponse {
            message: "Account deleted".to_string(),
            dev_token: None,
        }))
    })
    .map_err(|e| {
        // Deliberately 400, not 401: axiosInstance clears the session on a 401 outside
        // `isAuthMutationRoute`, which would sign the user out for a typo.
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"message": e})),
        )
    })
}

async fn auth_account_impact(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<AccountDeletionImpact>>, (StatusCode, Json<serde_json::Value>)> {
    let claims = require_claims(&state, &headers)?;
    crate::auth::deletion_impact(&state.db, &claims.sub)
        .map(|impact| Json(ApiResponse::data(impact)))
        .map_err(|e| {
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"message": e})),
            )
        })
}

async fn auth_legal_accept(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<serde_json::Value>>,
) -> Result<Json<ApiResponse<UserDto>>, (StatusCode, Json<serde_json::Value>)> {
    let claims = require_claims(&state, &headers)?;
    let age_attested = body
        .as_ref()
        .and_then(|Json(v)| v.get("ageAttested"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    crate::auth::accept_legal(&state.db, &claims.sub, age_attested)
        .map(|u| Json(ApiResponse::data(u)))
        .map_err(|e| {
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"message": e})),
            )
        })
}

// --- workspace handlers ---
async fn ws_list(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<Vec<WorkspaceDto>>>, (StatusCode, Json<serde_json::Value>)> {
    let token = extract_bearer(&headers).ok_or((
        StatusCode::UNAUTHORIZED,
        Json(serde_json::json!({"error":"unauthorized"})),
    ))?;
    let claims = validate_access_token(&state.config, &token).map_err(|_| {
        (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error":"unauthorized"})),
        )
    })?;
    match crate::workspaces::list_workspaces(&state.db, &claims.sub) {
        Ok(v) => Ok(Json(ApiResponse::data(v))),
        Err(e) => Err((
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": e})),
        )),
    }
}

async fn ws_create(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<WorkspaceCreateRequest>,
) -> Result<Json<ApiResponse<WorkspaceDto>>, (StatusCode, Json<serde_json::Value>)> {
    let token = extract_bearer(&headers).ok_or((
        StatusCode::UNAUTHORIZED,
        Json(serde_json::json!({"error":"unauthorized"})),
    ))?;
    let claims = validate_access_token(&state.config, &token).map_err(|_| {
        (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error":"unauthorized"})),
        )
    })?;
    match crate::workspaces::create_workspace(&state.db, &claims.sub, &body.name) {
        Ok(v) => Ok(Json(ApiResponse::data(v))),
        Err(e) => Err((
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": e})),
        )),
    }
}

async fn ws_get(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<ApiResponse<WorkspaceDto>>, (StatusCode, Json<serde_json::Value>)> {
    let token = extract_bearer(&headers).ok_or((
        StatusCode::UNAUTHORIZED,
        Json(serde_json::json!({"error":"unauthorized"})),
    ))?;
    let claims = validate_access_token(&state.config, &token).map_err(|_| {
        (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error":"unauthorized"})),
        )
    })?;
    match crate::workspaces::get_workspace(&state.db, &id, &claims.sub) {
        Ok(v) => Ok(Json(ApiResponse::data(v))),
        Err(e) => {
            if e == "forbidden" {
                Err((StatusCode::FORBIDDEN, Json(serde_json::json!({"error": e}))))
            } else {
                Err((StatusCode::NOT_FOUND, Json(serde_json::json!({"error": e}))))
            }
        }
    }
}

async fn ws_update(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<WorkspaceCreateRequest>,
) -> Result<Json<ApiResponse<WorkspaceDto>>, (StatusCode, Json<serde_json::Value>)> {
    let token = extract_bearer(&headers).ok_or((
        StatusCode::UNAUTHORIZED,
        Json(serde_json::json!({"error":"unauthorized"})),
    ))?;
    let claims = validate_access_token(&state.config, &token).map_err(|_| {
        (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error":"unauthorized"})),
        )
    })?;
    match crate::workspaces::update_workspace(&state.db, &id, &claims.sub, &body.name) {
        Ok(v) => Ok(Json(ApiResponse::data(v))),
        Err(e) => {
            if e == "forbidden" {
                Err((StatusCode::FORBIDDEN, Json(serde_json::json!({"error": e}))))
            } else {
                Err((
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({"error": e})),
                ))
            }
        }
    }
}

// --- household membership + activity handlers (issue #23) ---
fn api_error(err: String) -> (StatusCode, Json<serde_json::Value>) {
    let status = match err.as_str() {
        "forbidden" => StatusCode::FORBIDDEN,
        "not_found" => StatusCode::NOT_FOUND,
        _ => StatusCode::BAD_REQUEST,
    };
    (status, Json(serde_json::json!({ "error": err })))
}

async fn ws_invite_member(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<WorkspaceInviteCreateRequest>,
) -> Result<Json<ApiResponse<WorkspaceInviteDto>>, (StatusCode, Json<serde_json::Value>)> {
    let claims = require_claims(&state, &headers)?;
    crate::workspaces::create_invite(&state.db, &id, &claims.sub, &body.email, &body.role)
        .map(|v| Json(ApiResponse::data(v)))
        .map_err(api_error)
}

async fn ws_pending_invites(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<ApiResponse<Vec<WorkspaceInviteDto>>>, (StatusCode, Json<serde_json::Value>)> {
    let claims = require_claims(&state, &headers)?;
    crate::workspaces::list_pending_invites(&state.db, &id, &claims.sub)
        .map(|v| Json(ApiResponse::data(v)))
        .map_err(api_error)
}

async fn ws_received_invites(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<Vec<WorkspaceInviteDto>>>, (StatusCode, Json<serde_json::Value>)> {
    let claims = require_claims(&state, &headers)?;
    crate::workspaces::list_received_invites(&state.db, &claims.sub)
        .map(|v| Json(ApiResponse::data(v)))
        .map_err(api_error)
}

async fn ws_accept_invite(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(invite_id): Path<String>,
) -> Result<Json<ApiResponse<WorkspaceDto>>, (StatusCode, Json<serde_json::Value>)> {
    let claims = require_claims(&state, &headers)?;
    crate::workspaces::accept_invite(&state.db, &invite_id, &claims.sub)
        .map(|v| Json(ApiResponse::data(v)))
        .map_err(api_error)
}

async fn ws_decline_invite(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(invite_id): Path<String>,
) -> Result<Json<ApiResponse<WorkspaceInviteDto>>, (StatusCode, Json<serde_json::Value>)> {
    let claims = require_claims(&state, &headers)?;
    crate::workspaces::decline_invite(&state.db, &invite_id, &claims.sub)
        .map(|v| Json(ApiResponse::data(v)))
        .map_err(api_error)
}

async fn ws_update_member_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, user_id)): Path<(String, String)>,
    Json(body): Json<WorkspaceMemberRoleRequest>,
) -> Result<Json<ApiResponse<WorkspaceDto>>, (StatusCode, Json<serde_json::Value>)> {
    let claims = require_claims(&state, &headers)?;
    crate::workspaces::update_member_role(&state.db, &id, &claims.sub, &user_id, &body.role)
        .map(|v| Json(ApiResponse::data(v)))
        .map_err(api_error)
}

async fn ws_remove_member(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, user_id)): Path<(String, String)>,
) -> Result<Json<ApiResponse<WorkspaceDto>>, (StatusCode, Json<serde_json::Value>)> {
    let claims = require_claims(&state, &headers)?;
    crate::workspaces::remove_member(&state.db, &id, &claims.sub, &user_id)
        .map(|v| Json(ApiResponse::data(v)))
        .map_err(api_error)
}

#[derive(Deserialize)]
struct ActivityQuery {
    limit: Option<i64>,
}

async fn ws_activity(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<ActivityQuery>,
) -> Result<Json<ApiResponse<Vec<WorkspaceActivityDto>>>, (StatusCode, Json<serde_json::Value>)> {
    let claims = require_claims(&state, &headers)?;
    crate::workspaces::list_activity(&state.db, &id, &claims.sub, q.limit)
        .map(|v| Json(ApiResponse::data(v)))
        .map_err(api_error)
}

// --- sync handlers ---
#[derive(Deserialize)]
struct BootstrapQuery {
    #[serde(rename = "workspaceId")]
    workspace_id: Option<String>,
}

async fn sync_bootstrap(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<BootstrapQuery>,
) -> Result<Json<ApiResponse<BootstrapSnapshot>>, (StatusCode, Json<serde_json::Value>)> {
    let token = extract_bearer(&headers).ok_or((
        StatusCode::UNAUTHORIZED,
        Json(serde_json::json!({"error":"unauthorized"})),
    ))?;
    let claims = validate_access_token(&state.config, &token).map_err(|_| {
        (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error":"unauthorized"})),
        )
    })?;
    match sync::bootstrap(&state.db, &claims.sub, q.workspace_id) {
        Ok(v) => Ok(Json(ApiResponse::data(v))),
        Err(e) => {
            if e == "forbidden" {
                Err((StatusCode::FORBIDDEN, Json(serde_json::json!({"error": e}))))
            } else {
                Err((
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({"error": e})),
                ))
            }
        }
    }
}

#[derive(Deserialize)]
struct PullQuery {
    checkpoint: Option<String>,
    #[serde(rename = "workspaceId")]
    workspace_id: Option<String>,
}

async fn sync_pull(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<PullQuery>,
) -> Result<Json<ApiResponse<PullPage>>, (StatusCode, Json<serde_json::Value>)> {
    let token = extract_bearer(&headers).ok_or((
        StatusCode::UNAUTHORIZED,
        Json(serde_json::json!({"error":"unauthorized"})),
    ))?;
    let claims = validate_access_token(&state.config, &token).map_err(|_| {
        (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error":"unauthorized"})),
        )
    })?;
    match sync::pull(&state.db, &claims.sub, q.workspace_id, q.checkpoint) {
        Ok(v) => Ok(Json(ApiResponse::data(v))),
        Err(e) => {
            if e == "forbidden" {
                Err((StatusCode::FORBIDDEN, Json(serde_json::json!({"error": e}))))
            } else {
                Err((
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({"error": e})),
                ))
            }
        }
    }
}

async fn sync_push(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<SyncPushRequest>,
) -> Result<Json<ApiResponse<PushResponse>>, (StatusCode, Json<serde_json::Value>)> {
    let token = extract_bearer(&headers).ok_or((
        StatusCode::UNAUTHORIZED,
        Json(serde_json::json!({"error":"unauthorized"})),
    ))?;
    let claims = validate_access_token(&state.config, &token).map_err(|_| {
        (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error":"unauthorized"})),
        )
    })?;
    match sync::push(
        &state.db,
        &state.ntfy,
        &claims.sub,
        body.workspace_id.clone(),
        body,
    ) {
        Ok(v) => Ok(Json(ApiResponse::data(v))),
        Err(e) => {
            if e == "forbidden" {
                Err((StatusCode::FORBIDDEN, Json(serde_json::json!({"error": e}))))
            } else {
                Err((
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({"error": e})),
                ))
            }
        }
    }
}

// --- notification handlers ---
fn notification_error(
    status: StatusCode,
    message: impl Into<String>,
) -> (StatusCode, Json<serde_json::Value>) {
    (status, Json(serde_json::json!({"message": message.into()})))
}

fn truncate_chars(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

fn default_notification_title(kind: &str) -> &'static str {
    match kind {
        "budget_threshold" => "Budget alert",
        "budget_over_limit" => "Budget exceeded",
        "bill_due" => "Bill due",
        "maintenance_due" => "Maintenance due",
        "sync_completed" => "Sync complete",
        "import_completed" => "Import complete",
        "savings_milestone" => "Savings milestone",
        "workspace_invite" => "Workspace invitation",
        _ => "Notification",
    }
}

#[derive(Deserialize)]
struct NotificationEventRequest {
    #[serde(rename = "type")]
    kind: String,
    title: Option<String>,
    message: Option<String>,
    #[serde(rename = "referenceType")]
    reference_type: Option<String>,
    #[serde(rename = "referenceId")]
    reference_id: Option<String>,
    metadata: Option<serde_json::Value>,
    #[serde(rename = "dedupeKey")]
    dedupe_key: Option<String>,
    #[serde(rename = "workspaceId")]
    workspace_id: Option<String>,
}

fn clean_optional(value: Option<String>, max: usize) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .map(|v| truncate_chars(&v, max))
}

async fn notifications_list(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<
    Json<ApiResponse<crate::notifications::NotificationList>>,
    (StatusCode, Json<serde_json::Value>),
> {
    let claims = require_claims(&state, &headers)?;
    // Evaluation is idempotent (dedupe keys) and best-effort; the list must still render.
    crate::notifications::run_due_checks(&state.db, &state.ntfy, &claims.sub);
    crate::notifications::list(&state.db, &claims.sub)
        .map(|v| Json(ApiResponse::data(v)))
        .map_err(|e| notification_error(StatusCode::BAD_REQUEST, e))
}

async fn notifications_mark_read(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<
    Json<ApiResponse<crate::notifications::NotificationDto>>,
    (StatusCode, Json<serde_json::Value>),
> {
    let claims = require_claims(&state, &headers)?;
    crate::notifications::mark_read(&state.db, &claims.sub, &id)
        .map(|v| Json(ApiResponse::data(v)))
        .map_err(|e| {
            if e == "not found" {
                notification_error(StatusCode::NOT_FOUND, e)
            } else {
                notification_error(StatusCode::BAD_REQUEST, e)
            }
        })
}

async fn notifications_dismiss(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<
    Json<ApiResponse<crate::notifications::NotificationDto>>,
    (StatusCode, Json<serde_json::Value>),
> {
    let claims = require_claims(&state, &headers)?;
    crate::notifications::dismiss(&state.db, &claims.sub, &id)
        .map(|v| Json(ApiResponse::data(v)))
        .map_err(|e| {
            if e == "not found" {
                notification_error(StatusCode::NOT_FOUND, e)
            } else {
                notification_error(StatusCode::BAD_REQUEST, e)
            }
        })
}

async fn notifications_read_all(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<ApiResponse<serde_json::Value>>, (StatusCode, Json<serde_json::Value>)> {
    let claims = require_claims(&state, &headers)?;
    crate::notifications::mark_all_read(&state.db, &claims.sub)
        .map(|updated| Json(ApiResponse::data(serde_json::json!({"updated": updated}))))
        .map_err(|e| notification_error(StatusCode::BAD_REQUEST, e))
}

async fn notifications_get_preferences(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<
    Json<ApiResponse<crate::notifications::NotificationPreferences>>,
    (StatusCode, Json<serde_json::Value>),
> {
    let claims = require_claims(&state, &headers)?;
    crate::notifications::get_preferences(&state.db, &claims.sub)
        .map(|v| Json(ApiResponse::data(v)))
        .map_err(|e| notification_error(StatusCode::BAD_REQUEST, e))
}

async fn notifications_patch_preferences(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<crate::notifications::NotificationPreferencesPatch>,
) -> Result<
    Json<ApiResponse<crate::notifications::NotificationPreferences>>,
    (StatusCode, Json<serde_json::Value>),
> {
    let claims = require_claims(&state, &headers)?;
    crate::notifications::update_preferences(&state.db, &claims.sub, body)
        .map(|v| Json(ApiResponse::data(v)))
        .map_err(|e| notification_error(StatusCode::BAD_REQUEST, e))
}

async fn notifications_create_event(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<NotificationEventRequest>,
) -> Result<Json<ApiResponse<serde_json::Value>>, (StatusCode, Json<serde_json::Value>)> {
    let claims = require_claims(&state, &headers)?;
    let kind = body.kind.trim().to_string();
    if !crate::notifications::NOTIFICATION_TYPES.contains(&kind.as_str()) {
        return Err(notification_error(
            StatusCode::BAD_REQUEST,
            "invalid notification type",
        ));
    }
    if let Some(workspace_id) = body.workspace_id.as_deref().filter(|w| !w.is_empty()) {
        if !crate::workspaces::is_member(&state.db, workspace_id, &claims.sub) {
            return Err(notification_error(StatusCode::FORBIDDEN, "forbidden"));
        }
    }

    let title = clean_optional(body.title, 200)
        .unwrap_or_else(|| default_notification_title(&kind).to_string());
    let message = clean_optional(body.message, 2_000).unwrap_or_else(|| title.clone());
    let metadata = match body.metadata {
        Some(value) if value.is_object() => value,
        _ => serde_json::json!({}),
    };

    let event = crate::notifications::NotificationEvent {
        kind,
        title,
        message,
        reference_type: clean_optional(body.reference_type, 64),
        reference_id: clean_optional(body.reference_id, 64),
        metadata,
        dedupe_key: clean_optional(body.dedupe_key, 200),
        workspace_id: clean_optional(body.workspace_id, 64),
    };

    crate::notifications::emit(&state.db, &state.ntfy, &claims.sub, event)
        .map(|outcome| {
            Json(ApiResponse::data(serde_json::json!({
                "notification": outcome.notification,
                "deduped": outcome.deduped,
                "suppressed": outcome.suppressed,
            })))
        })
        .map_err(|e| notification_error(StatusCode::BAD_REQUEST, e))
}
