use std::fs;
use std::path::{Path, PathBuf};

fn collect_rs_files(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if !dir.exists() {
        return out;
    }
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        if path.is_dir() {
            out.extend(collect_rs_files(&path));
        } else if path.extension().and_then(|s| s.to_str()) == Some("rs") {
            out.push(path);
        }
    }
    out.sort();
    out
}

fn find_forbidden_tokens(content: &str, forbidden: &[&str]) -> Vec<String> {
    forbidden
        .iter()
        .filter(|token| content.contains(**token))
        .map(|token| (*token).to_string())
        .collect()
}

fn find_forbidden_cargo_deps(cargo_toml: &str, forbidden: &[&str]) -> Vec<String> {
    forbidden
        .iter()
        .filter(|dep| {
            // Match dependency table keys/lines conservatively.
            cargo_toml.lines().any(|line| {
                let trimmed = line.trim();
                trimmed.starts_with(&format!("{dep} "))
                    || trimmed.starts_with(&format!("{dep}="))
                    || trimmed.starts_with(&format!("{dep}."))
            })
        })
        .map(|dep| (*dep).to_string())
        .collect()
}

#[test]
fn analytics_domain_has_no_forbidden_deps_or_infra_imports() {
    let domain_src = Path::new("../analytics-domain/src");
    let files = collect_rs_files(domain_src);
    assert!(
        !files.is_empty(),
        "expected analytics-domain/src to contain Rust source files"
    );

    let forbidden_tokens = [
        "rusqlite",
        "sqlx",
        "axum",
        "tokio",
        "tauri",
        "hyper",
        "reqwest",
        "tower::",
        "LocalDb",
    ];

    for path in files {
        let content = fs::read_to_string(&path).unwrap();
        let hits = find_forbidden_tokens(&content, &forbidden_tokens);
        assert!(
            hits.is_empty(),
            "{} contains forbidden infra token(s): {:?}",
            path.display(),
            hits
        );
    }

    let cargo = fs::read_to_string("../analytics-domain/Cargo.toml").unwrap();
    let forbidden_deps = [
        "rusqlite",
        "sqlx",
        "axum",
        "tokio",
        "tauri",
        "hyper",
        "reqwest",
        "tower",
    ];
    let dep_hits = find_forbidden_cargo_deps(&cargo, &forbidden_deps);
    assert!(
        dep_hits.is_empty(),
        "analytics-domain/Cargo.toml contains forbidden dependency crate(s): {:?}",
        dep_hits
    );
}

#[test]
fn analytics_sqlite_depends_on_analytics_domain() {
    let cargo = fs::read_to_string("../analytics-sqlite/Cargo.toml").unwrap();
    assert!(
        cargo.contains("analytics-domain"),
        "analytics-sqlite must depend on analytics-domain"
    );
}

#[test]
fn arch_boundary_checker_rejects_forbidden_dependency_token() {
    let forbidden_tokens = [
        "rusqlite",
        "sqlx",
        "axum",
        "tokio",
        "tauri",
        "hyper",
        "reqwest",
        "tower::",
        "LocalDb",
    ];
    let synthetic = "use rusqlite::Connection; fn main() {}";
    let hits = find_forbidden_tokens(synthetic, &forbidden_tokens);
    assert!(
        hits.contains(&"rusqlite".to_string()),
        "checker must flag forbidden token in synthetic source, got: {:?}",
        hits
    );

    let forbidden_deps = [
        "rusqlite",
        "sqlx",
        "axum",
        "tokio",
        "tauri",
        "hyper",
        "reqwest",
        "tower",
    ];
    let synthetic_cargo = "[dependencies]\nrusqlite = \"0.31\"\n";
    let dep_hits = find_forbidden_cargo_deps(synthetic_cargo, &forbidden_deps);
    assert!(
        dep_hits.contains(&"rusqlite".to_string()),
        "checker must flag forbidden dependency in synthetic Cargo.toml, got: {:?}",
        dep_hits
    );
}

#[test]
fn no_sql_in_handlers() {
    let api_src = Path::new("src");
    let files = collect_rs_files(api_src);
    assert!(!files.is_empty(), "expected kanegrowth-api/src to contain Rust source files");

    let forbidden_sql = ["SELECT ", "INSERT ", "UPDATE ", "DELETE "];
    for path in files {
        let rel = path.to_string_lossy();
        // Migrations are SQL by definition; they are not HTTP handlers.
        if rel.contains("/migrations/") || rel.contains("\\migrations\\") {
            continue;
        }
        // auth.rs and db.rs are data-access modules (not HTTP handlers). The invariant is:
        // handlers/routes must not contain raw SQL. Keep this check on handler-facing sources.
        let file_name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        let is_handler_facing = file_name == "main.rs"
            || file_name.contains("handler")
            || file_name.contains("route");
        if !is_handler_facing {
            continue;
        }
        let content = fs::read_to_string(&path).unwrap();
        for kw in forbidden_sql {
            assert!(
                !content.contains(kw),
                "{} contains SQL keyword {} (handlers must not contain raw SQL)",
                path.display(),
                kw
            );
        }
    }
}
