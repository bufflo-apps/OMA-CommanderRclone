// OMA-CommanderRclone v5 - Total Commander-style rclone remote transfer.
// Same structure as Commander FTP v11; remote side is an rclone remote.
// Nothing connects/runs automatically: Connect / transfer / delete
// buttons start everything. Delete and overwrite ask first.
mod bookmarks;
mod rclone;

use serde_json::Value;

fn settings_path() -> std::path::PathBuf {
    omacommrclone_core::home_dir().join(".local/share/omacommrclone/settings.json")
}

#[tauri::command]
fn load_settings() -> Value {
    // Fall back to the .bak copy if the main file is corrupt (Explorer v28).
    let p = settings_path();
    for cand in [p.clone(), p.with_extension("json.bak")] {
        if let Some(v) = std::fs::read_to_string(&cand)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
        {
            return v;
        }
    }
    serde_json::json!({})
}

#[tauri::command]
fn save_settings(mut settings: Value) -> Result<(), String> {
    // Passwords live only in the 0600 bookmark file, never in settings.
    omacommrclone_core::strip_secrets(&mut settings);
    let p = settings_path();
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    if p.exists() {
        let _ = std::fs::copy(&p, p.with_extension("json.bak"));
    }
    std::fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

/// Own process RSS in MB (Linux /proc), for the version-corner display.
#[tauri::command]
fn memory_usage() -> u64 {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|t| {
            t.lines()
                .find(|l| l.starts_with("VmRSS:"))
                .and_then(|l| l.split_whitespace().nth(1))
                .and_then(|v| v.parse::<u64>().ok())
        })
        .map(|kb| kb / 1024)
        .unwrap_or(0)
}

#[tauri::command]
fn home() -> String {
    omacommrclone_core::home_dir().to_string_lossy().into_owned()
}

#[tauri::command]
fn local_list(path: String, show_hidden: bool) -> Result<Vec<omacommrclone_core::LocalEntry>, String> {
    omacommrclone_core::list_local(&path, show_hidden)
}

#[tauri::command]
async fn local_transfer_stats(paths: Vec<String>) -> Result<Vec<omacommrclone_core::TransferStats>, String> {
    tauri::async_runtime::spawn_blocking(move || omacommrclone_core::local_transfer_stats(&paths))
        .await.map_err(|e| e.to_string())
}

#[tauri::command]
fn local_mkdir(parent: String, name: String) -> Result<String, String> {
    omacommrclone_core::mkdir_local(&parent, &name)
}

/// Move to trash (never permanent delete). UI previews + confirms first.
#[tauri::command]
fn local_trash(paths: Vec<String>) -> Result<Vec<String>, String> {
    omacommrclone_core::trash_local(&paths)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(std::sync::Arc::new(rclone::RemoteJobs::default()))
        .invoke_handler(tauri::generate_handler![
            load_settings,
            save_settings,
            memory_usage,
            home,
            local_list,
            local_transfer_stats,
            rclone::rclone_remotes,
            rclone::rclone_test,
            rclone::rclone_list,
            rclone::rclone_transfer_stats,
            rclone::rclone_mkdir,
            rclone::rclone_delete,
            rclone::rclone_upload_many_job,
            rclone::rclone_compare,
            rclone::rclone_upload_files_job,
            rclone::rclone_download_many_job,
            rclone::remote_job_cancel,
            bookmarks::conn_bookmarks_load,
            bookmarks::conn_bookmarks_save,
        ])
        .run(tauri::generate_context!())
        .expect("error while running OMA-CommanderRclone");
}
