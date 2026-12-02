// Issue #50 (AC8, AC3): compile-time server build metadata. The build script reads the root
// `VERSION` record, proves the API crate version still agrees with it, and exposes the server
// commit, an RFC3339 build time and the integer API revision to `src/version.rs` via
// `cargo:rustc-env`. `KG_BUILD_COMMIT` / `KG_BUILD_TIME` / `SOURCE_DATE_EPOCH` win when a build
// context (Docker, CI) provides them; git is only a local fallback, never a Docker requirement.

use std::path::PathBuf;
use std::process::Command;

const VERSION_KEYS: [&str; 3] = ["client", "server", "api"];

fn is_clean_semver(value: &str) -> bool {
    let parts: Vec<&str> = value.split('.').collect();
    parts.len() == 3
        && parts.iter().all(|part| {
            !part.is_empty()
                && part.chars().all(|c| c.is_ascii_digit())
                && (*part == "0" || !part.starts_with('0'))
        })
}

/// Strict-ish parse of the root record, mirroring `apps/web/scripts/version.mjs`: exactly the
/// three keys, clean semver for both components, positive integer `api`.
fn parse_version_record(text: &str) -> Result<(String, String, u32), String> {
    let mut seen: Vec<(&str, String)> = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let (key, value) = line
            .split_once('=')
            .ok_or_else(|| format!("malformed VERSION line \"{line}\""))?;
        if !VERSION_KEYS.contains(&key) {
            return Err(format!("unknown VERSION key \"{key}\""));
        }
        if seen.iter().any(|(seen_key, _)| *seen_key == key) {
            return Err(format!("duplicate VERSION key \"{key}\""));
        }
        seen.push((key, value.trim().to_string()));
    }
    let take = |key: &str| -> Result<String, String> {
        seen.iter()
            .find(|(seen_key, _)| *seen_key == key)
            .map(|(_, value)| value.clone())
            .ok_or_else(|| format!("missing VERSION key \"{key}\""))
    };
    let client = take("client")?;
    let server = take("server")?;
    let api_raw = take("api")?;
    if !is_clean_semver(&client) {
        return Err(format!("client \"{client}\" must be clean x.y.z semver"));
    }
    if !is_clean_semver(&server) {
        return Err(format!("server \"{server}\" must be clean x.y.z semver"));
    }
    let api: u32 = api_raw
        .parse()
        .map_err(|_| format!("api \"{api_raw}\" must be a positive integer"))?;
    if api == 0 {
        return Err("api must be a positive integer".to_string());
    }
    Ok((client, server, api))
}

fn git_short_sha() -> Option<String> {
    let output = Command::new("git")
        .args(["rev-parse", "--short", "HEAD"])
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let sha = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if sha.is_empty() {
        None
    } else {
        Some(sha)
    }
}

fn main() {
    let manifest_dir =
        PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let version_file = manifest_dir.join("../../VERSION");
    println!("cargo:rerun-if-changed={}", version_file.display());
    for variable in ["KG_BUILD_COMMIT", "KG_BUILD_TIME", "SOURCE_DATE_EPOCH"] {
        println!("cargo:rerun-if-env-changed={variable}");
    }

    let content = std::fs::read_to_string(&version_file)
        .unwrap_or_else(|error| panic!("cannot read {}: {error}", version_file.display()));
    let (_client, server, api) =
        parse_version_record(&content).unwrap_or_else(|error| panic!("invalid VERSION: {error}"));

    // The server release version is Cargo's own package version; the record must not drift.
    let package_version = std::env::var("CARGO_PKG_VERSION").expect("CARGO_PKG_VERSION");
    assert_eq!(
        server, package_version,
        "VERSION server ({server}) must match crates/kanegrowth-api/Cargo.toml ({package_version})"
    );
    assert!(api >= 1, "VERSION api must be a positive integer");

    let commit = std::env::var("KG_BUILD_COMMIT")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(git_short_sha)
        .unwrap_or_else(|| "unknown".to_string());
    let build_time = std::env::var("KG_BUILD_TIME")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            std::env::var("SOURCE_DATE_EPOCH")
                .ok()
                .and_then(|value| value.trim().parse::<i64>().ok())
                .and_then(epoch_to_rfc3339)
        })
        .unwrap_or_else(now_rfc3339);

    println!("cargo:rustc-env=KG_BUILD_COMMIT={commit}");
    println!("cargo:rustc-env=KG_BUILD_TIME={build_time}");
    println!("cargo:rustc-env=KG_API_VERSION={api}");
}

fn epoch_to_rfc3339(epoch_seconds: i64) -> Option<String> {
    chrono::DateTime::from_timestamp(epoch_seconds, 0)
        .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
}

fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_three_keys_strictly() {
        let (client, server, api) =
            parse_version_record("client=0.1.0\nserver=0.2.0\napi=1\n").unwrap();
        assert_eq!(
            (client.as_str(), server.as_str(), api),
            ("0.1.0", "0.2.0", 1)
        );
        // CRLF tolerated.
        let (client, _, api) =
            parse_version_record("client=0.1.0\r\nserver=0.2.0\r\napi=7\r\n").unwrap();
        assert_eq!((client.as_str(), api), ("0.1.0", 7));
    }

    #[test]
    fn rejects_duplicate_unknown_missing_and_invalid_records() {
        assert!(parse_version_record("client=0.1.0\nclient=0.1.1\nserver=0.2.0\napi=1").is_err());
        assert!(parse_version_record("client=0.1.0\nserver=0.2.0\napi=1\nextra=1").is_err());
        assert!(parse_version_record("client=0.1.0\napi=1").is_err());
        assert!(parse_version_record("client=0.1.0-beta\nserver=0.2.0\napi=1").is_err());
        assert!(parse_version_record("client=0.01.0\nserver=0.2.0\napi=1").is_err());
        assert!(parse_version_record("client=0.1.0\nserver=0.2.0\napi=0").is_err());
        assert!(parse_version_record("client=0.1.0\nserver=0.2.0\napi=abc").is_err());
    }

    #[test]
    fn build_time_helpers_produce_rfc3339() {
        let formatted = epoch_to_rfc3339(1_765_000_000).unwrap();
        assert!(formatted.ends_with('Z'), "{formatted}");
        assert!(!formatted.contains('.'));
        assert!(now_rfc3339().ends_with('Z'));
    }
}
