//! Issue #50 (AC8, AC9): server build metadata and the API compatibility boundary.
//!
//! `build.rs` bakes the server commit, build time and API revision from the root `VERSION`
//! record. `version_payload()` serializes a **closed** struct - never a runtime-built map - so
//! the public `/version` response cannot accidentally acquire environment values, hostnames or
//! secrets. The compatibility classifier turns request headers into the machine-readable
//! `client_too_old` / `server_too_old` decisions the middleware enforces on data routes.

use serde::Serialize;

/// Missing `X-KG-Api-Version` means the legacy contract: today's clients predate the header, so
/// they speak contract `1` and must not be broken during this transition.
const LEGACY_API_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ApiCompatibility {
    Supported,
    ClientTooOld,
    ServerTooOld,
    InvalidApiVersion,
}

impl ApiCompatibility {
    pub(crate) fn reason(self) -> Option<&'static str> {
        match self {
            ApiCompatibility::Supported => None,
            ApiCompatibility::ClientTooOld => Some("client_too_old"),
            ApiCompatibility::ServerTooOld => Some("server_too_old"),
            ApiCompatibility::InvalidApiVersion => Some("invalid_api_version"),
        }
    }

    pub(crate) fn message(self) -> &'static str {
        match self {
            ApiCompatibility::Supported => "compatible",
            ApiCompatibility::ClientTooOld => "The app needs updating to talk to this server",
            ApiCompatibility::ServerTooOld => {
                "This client is newer than the server; the server needs updating"
            }
            ApiCompatibility::InvalidApiVersion => "The API version header is malformed",
        }
    }
}

/// The supported window: contract `1` supports only itself; every later contract also serves
/// exactly one predecessor. At most two concurrent contracts.
pub(crate) fn supported_window(api: u32) -> Vec<u32> {
    if api == 1 {
        vec![api]
    } else {
        vec![api - 1, api]
    }
}

pub(crate) fn api_version() -> u32 {
    env!("KG_API_VERSION")
        .parse()
        .expect("build script emits a positive integer KG_API_VERSION")
}

/// Classify the client's `X-KG-Api-Version` header against the supported window. A missing
/// header is the legacy contract; a malformed value is its own rejection (`invalid_api_version`).
pub(crate) fn classify_api_version(raw: Option<&str>, api: u32) -> ApiCompatibility {
    let value = match raw {
        None => LEGACY_API_VERSION,
        Some(value) => {
            let trimmed = value.trim();
            match trimmed.parse::<u32>() {
                Ok(parsed) if !trimmed.is_empty() => parsed,
                _ => return ApiCompatibility::InvalidApiVersion,
            }
        }
    };
    let window = supported_window(api);
    if window.contains(&value) {
        ApiCompatibility::Supported
    } else if value < window[0] {
        ApiCompatibility::ClientTooOld
    } else {
        ApiCompatibility::ServerTooOld
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ServerVersionPayload {
    pub(crate) version: String,
    pub(crate) commit: String,
    pub(crate) build_time: String,
    pub(crate) api_version: u32,
    pub(crate) supported_api_versions: Vec<u32>,
}

/// The exact public payload for `GET /version`. No environment, hostname, path or secret may
/// enter this struct - it is assembled only from compile-time build metadata.
pub(crate) fn version_payload() -> ServerVersionPayload {
    let api = api_version();
    ServerVersionPayload {
        version: env!("CARGO_PKG_VERSION").to_string(),
        commit: env!("KG_BUILD_COMMIT").to_string(),
        build_time: env!("KG_BUILD_TIME").to_string(),
        api_version: api,
        supported_api_versions: supported_window(api),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// TR-13 - the window always contains the current contract and at most one predecessor.
    #[test]
    fn supported_window_contains_current_and_at_most_one_predecessor() {
        assert_eq!(supported_window(1), vec![1]);
        assert_eq!(supported_window(2), vec![1, 2]);
        assert_eq!(supported_window(7), vec![6, 7]);
    }

    /// TR-13 - below the window is `client_too_old`, above it `server_too_old`, and missing
    /// headers mean legacy contract `1`.
    #[test]
    fn classification_maps_every_boundary() {
        // api = 1: the window is [1].
        assert_eq!(classify_api_version(None, 1), ApiCompatibility::Supported);
        assert_eq!(
            classify_api_version(Some("1"), 1),
            ApiCompatibility::Supported
        );
        assert_eq!(
            classify_api_version(Some("0"), 1),
            ApiCompatibility::ClientTooOld
        );
        assert_eq!(
            classify_api_version(Some("2"), 1),
            ApiCompatibility::ServerTooOld
        );
        assert_eq!(
            classify_api_version(Some("abc"), 1),
            ApiCompatibility::InvalidApiVersion
        );
        assert_eq!(
            classify_api_version(Some(""), 1),
            ApiCompatibility::InvalidApiVersion
        );
        assert_eq!(
            classify_api_version(Some(" 1 "), 1),
            ApiCompatibility::Supported
        );
        assert_eq!(
            classify_api_version(Some("-1"), 1),
            ApiCompatibility::InvalidApiVersion
        );

        // api = 2: the window is [1, 2].
        assert_eq!(classify_api_version(None, 2), ApiCompatibility::Supported);
        assert_eq!(
            classify_api_version(Some("1"), 2),
            ApiCompatibility::Supported
        );
        assert_eq!(
            classify_api_version(Some("2"), 2),
            ApiCompatibility::Supported
        );
        assert_eq!(
            classify_api_version(Some("3"), 2),
            ApiCompatibility::ServerTooOld
        );
    }

    #[test]
    fn reasons_are_machine_readable() {
        assert_eq!(
            ApiCompatibility::ClientTooOld.reason(),
            Some("client_too_old")
        );
        assert_eq!(
            ApiCompatibility::ServerTooOld.reason(),
            Some("server_too_old")
        );
        assert_eq!(
            ApiCompatibility::InvalidApiVersion.reason(),
            Some("invalid_api_version")
        );
        assert_eq!(ApiCompatibility::Supported.reason(), None);
    }

    #[test]
    fn payload_exposes_only_the_five_public_fields() {
        let payload = version_payload();
        let serialized = serde_json::to_value(&payload).unwrap();
        let object = serialized.as_object().unwrap();
        assert_eq!(object.len(), 5);
        assert_eq!(payload.version, env!("CARGO_PKG_VERSION"));
        assert_eq!(payload.api_version, 1);
        assert_eq!(payload.supported_api_versions, vec![1]);
        assert!(!payload.commit.is_empty());
        assert!(!payload.build_time.is_empty());
    }
}
