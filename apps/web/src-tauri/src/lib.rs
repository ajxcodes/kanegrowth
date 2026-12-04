mod analytics_commands;
#[cfg(target_os = "android")]
mod android_keystore;
mod backup;
mod db;
mod db_key;
mod device_credential;
// The file backend is only selected on Android; it is compiled everywhere so its invariants are
// unit-tested on Linux. On other platforms it is intentionally unreachable.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
mod file_secret_store;
mod keychain;
mod path_safety;
mod recovery;
mod secret_store;

use db::DbState;
use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        // BUG-30: writes to stdout and a rotating file in the OS app-log dir
        // (`%LOCALAPPDATA%\com.kanegrowth.app\logs` / `~/Library/Logs/com.kanegrowth.app` /
        // `~/.local/share/com.kanegrowth.app/logs`), so an opaque local-store failure on a user's
        // machine leaves a readable trail. Only Rust-side `log::*` records reach that file — the
        // WebView console is NOT forwarded to disk (P10), and must not be: axios errors there
        // carry `Authorization` headers. `attachConsole()` on the JS side goes the other way,
        // surfacing these Rust records in the WebView devtools console.
        .plugin(
            tauri_plugin_log::Builder::new()
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::Stdout,
                ))
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("kanegrowth".into()),
                    },
                ))
                .level(log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        // BUG-27: opens external URLs in the user's default browser (external `<a>` clicks
        // otherwise silently no-op inside the webview).
        .plugin(tauri_plugin_opener::init())
        // Issue #43: OS biometrics / device credential (Touch ID, Windows Hello, Face ID, Android
        // BiometricPrompt). Only `status`/`authenticate` permissions are granted in the capability
        // file; the plugin's own storage commands are not.
        .plugin(tauri_plugin_biometry::init())
        .manage(DbState::default());

    // The updater is a desktop concern: Android and iOS are distributed through their own stores
    // (or sideloading), so `tauri-plugin-updater` is a desktop-only Cargo target dependency and its
    // registration is gated to desktop builds. The mobile build therefore neither compiles nor
    // initialises it.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .setup(|app| {
            // Issue #27: Android has no OS credential-store backend in `keyring`; give the
            // file-backed secret store its app-private root before any `db_open` can read it.
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            #[cfg(target_os = "android")]
            crate::secret_store::init(dir.join("secure"));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            db::db_open,
            db::db_exec,
            db::db_select,
            db::db_set_key,
            db::db_reset_file,
            db::db_close,
            backup::save_file,
            backup::open_backup_file,
            keychain::keychain_set,
            keychain::keychain_get,
            keychain::keychain_delete,
            keychain::offline_grant_set,
            keychain::offline_grant_get,
            keychain::offline_grant_delete,
            keychain::secure_store_set,
            keychain::secure_store_get,
            keychain::secure_store_delete,
            recovery::recovery_create,
            recovery::recovery_restore,
            recovery::recovery_status,
            recovery::recovery_clear,
            device_credential::device_credential_available,
            analytics_commands::analytics_get_cash_flow_sankey,
            analytics_commands::analytics_get_category_trends,
            analytics_commands::analytics_get_net_worth_projection,
            analytics_commands::analytics_list_drilldown_transactions,
            analytics_commands::analytics_list_saved_views,
            analytics_commands::analytics_save_view,
            analytics_commands::analytics_delete_view,
        ])
        .build(tauri::generate_context!())
        .expect("error while running the KaneGrowth desktop application")
        .run(|app, event| {
            // Issue #43 AC3: lock on OS sleep/suspend. The webview's timers freeze while suspended,
            // so the gate cannot rely on wall-clock alone. Tauri exposes `Suspended` as a window
            // event on mobile only (see `WindowEvent`'s platform notes); desktop wake is covered by
            // the frontend's wall-clock tick and visibility handling.
            #[cfg(mobile)]
            if let tauri::RunEvent::WindowEvent {
                event: tauri::WindowEvent::Suspended,
                ..
            } = &event
            {
                let _ = app.emit("security://suspend", ());
            }
            if let tauri::RunEvent::Resumed = event {
                let _ = app.emit("security://resume", ());
            }
        });
}

#[cfg(test)]
mod tests {
    /// TR-26: the updater is desktop-only, while mobile still needs the biometry plugin.
    #[test]
    fn registers_the_updater_only_for_desktop() {
        let source = include_str!("lib.rs");
        let lines: Vec<&str> = source.lines().collect();
        let registration = lines
            .iter()
            .position(|line| line.contains("tauri_plugin_updater::Builder::new().build()"))
            .expect("the updater registration must stay in lib.rs");
        let previous = lines[..registration]
            .iter()
            .rev()
            .find(|line| !line.trim().is_empty())
            .expect("the updater registration has a preceding line");

        assert_eq!(previous.trim(), "#[cfg(desktop)]");
        assert!(source.contains("tauri_plugin_biometry::init()"));
    }
}
