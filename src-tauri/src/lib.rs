mod aria2;
mod settings;
mod terabox;

use aria2::{Aria2Client, Aria2Options, DownloadInfo};
use settings::types::AppSettings;
use terabox::{auth, DownloadLink, DownloadParams, TeraboxApi, TeraboxInfo};
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;
use tauri::{path::BaseDirectory, Manager};
use tauri_plugin_store::StoreExt;
use tokio::sync::Mutex;

static TERABOX_API: LazyLock<TeraboxApi> = LazyLock::new(TeraboxApi::new);
static ARIA2_CLIENT: LazyLock<Mutex<Aria2Client>> = LazyLock::new(|| Mutex::new(Aria2Client::new()));

fn get_settings(handle: &tauri::AppHandle) -> AppSettings {
    handle
        .store("settings")
        .ok()
        .and_then(|store| store.get("app_settings"))
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default()
}

fn save_settings(handle: &tauri::AppHandle, settings: &AppSettings) -> Result<(), String> {
    let store = handle
        .store("settings")
        .map_err(|e| format!("Failed to open settings: {}", e))?;
    let value = serde_json::to_value(settings)
        .map_err(|e| format!("Failed to serialize settings: {}", e))?;
    store.set("app_settings", value);
    Ok(())
}

#[tauri::command]
async fn get_terabox_info(
    handle: tauri::AppHandle,
    url: String,
    password: Option<String>,
) -> Result<TeraboxInfo, String> {
    let user = auth::user_cookies(&handle);
    Ok(TERABOX_API.get_info(&url, password.as_deref(), user.as_ref()).await)
}

#[tauri::command]
async fn get_download_link(
    handle: tauri::AppHandle,
    params: DownloadParams,
    fresh: Option<bool>,
) -> Result<DownloadLink, String> {
    let user = auth::user_cookies(&handle);
    Ok(TERABOX_API.get_download_link(params, user.as_ref(), fresh.unwrap_or(false)).await)
}

// Cookie reads and new windows deadlock Windows in sync commands, keep these async.
#[tauri::command]
async fn terabox_account(handle: tauri::AppHandle) -> auth::Account {
    auth::Account {
        signed_in: auth::user_cookies(&handle).is_some(),
    }
}

#[tauri::command]
async fn terabox_login(handle: tauri::AppHandle) -> Result<(), String> {
    // The cached list and share password are kept: the next download sees the
    // new sign-in and opens a fresh session for them.
    let opened = auth::open_login(&handle);
    // After the old cookies are gone, so no stream can start with them again.
    terabox::stream::release_all();
    opened
}

#[tauri::command]
async fn terabox_logout(handle: tauri::AppHandle) -> Result<auth::Account, String> {
    TERABOX_API.forget_sessions();
    let signed_out = auth::logout(&handle);
    terabox::stream::release_all();
    signed_out
}

#[tauri::command]
fn extract_shorturl(url: String) -> Option<String> {
    TeraboxApi::extract_shorturl(&url)
}

/// The bundled aria2c, else (development) the repo copy, else one on PATH.
fn aria2_path(handle: &tauri::AppHandle) -> PathBuf {
    let bundled = handle
        .path()
        .resolve("aria2/aria2c.exe", BaseDirectory::Resource)
        .ok();
    let repo = cfg!(debug_assertions)
        .then(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../aria2/aria2c.exe"));

    bundled
        .into_iter()
        .chain(repo)
        .find(|path| path.is_file())
        .unwrap_or_else(|| PathBuf::from("aria2c"))
}

#[tauri::command]
async fn start_aria2(handle: tauri::AppHandle) -> Result<(), String> {
    let settings = get_settings(&handle);
    let client = ARIA2_CLIENT.lock().await;
    client.set_bandwidth_limit(
        settings.max_overall_download_limit_kb_per_sec,
        settings.max_download_limit_kb_per_sec,
    );
    client.start_daemon(&aria2_path(&handle)).await
}

#[tauri::command]
async fn stop_aria2() -> Result<(), String> {
    let client = ARIA2_CLIENT.lock().await;
    client.stop_daemon().await
}

#[tauri::command]
async fn is_aria2_running() -> bool {
    let client = ARIA2_CLIENT.lock().await;
    client.is_running().await
}

/// A relative folder lands inside Downloads; an absolute one is the user's pick.
fn target_dir(downloads: &Path, dir: Option<&str>) -> Result<PathBuf, String> {
    let dir = Path::new(dir.map(str::trim).unwrap_or_default());
    if dir.components().any(|c| c == Component::ParentDir) {
        return Err("Download folder must not contain '..'".to_string());
    }
    if dir.is_absolute() {
        return Ok(dir.to_path_buf());
    }
    Ok(dir
        .components()
        .filter_map(|c| match c {
            Component::Normal(part) => Some(part.to_string_lossy()),
            _ => None,
        })
        .fold(downloads.to_path_buf(), |path, part| path.join(safe_name(&part))))
}

/// Turns a name chosen by a stranger into one plain file name Windows accepts.
fn safe_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c })
        .collect();
    let cleaned = cleaned.trim().trim_end_matches(['.', ' ']);
    if cleaned.is_empty() {
        return "download".to_string();
    }

    let stem = cleaned.split('.').next().unwrap_or_default().to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.ends_with(|c: char| c.is_ascii_digit()));
    if reserved {
        format!("_{}", cleaned)
    } else {
        cleaned.to_string()
    }
}

#[tauri::command]
async fn add_download(
    handle: tauri::AppHandle,
    url: String,
    dir: Option<String>,
    filename: Option<String>,
    single_connection: Option<bool>,
) -> Result<String, String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("Only http(s) links can be downloaded".to_string());
    }
    let downloads = handle
        .path()
        .download_dir()
        .map_err(|e| format!("No Downloads folder: {}", e))?;

    let user = auth::user_cookies(&handle);
    let header = TERABOX_API.download_headers(&url, user.as_ref())?;

    let options = Aria2Options::for_download(
        header,
        target_dir(&downloads, dir.as_deref())?.to_string_lossy().into_owned(),
        filename.as_deref().map(safe_name),
        single_connection.unwrap_or(false),
    );

    let client = ARIA2_CLIENT.lock().await;
    client.add_uri(&url, Some(options)).await
}

#[tauri::command]
async fn get_download_status(gid: String) -> Result<DownloadInfo, String> {
    let client = ARIA2_CLIENT.lock().await;
    client.get_download_info(&gid).await
}

#[tauri::command]
async fn pause_download(gid: String) -> Result<String, String> {
    let client = ARIA2_CLIENT.lock().await;
    client.pause(&gid).await
}

#[tauri::command]
async fn resume_download(gid: String) -> Result<String, String> {
    let client = ARIA2_CLIENT.lock().await;
    client.unpause(&gid).await
}

#[tauri::command]
async fn cancel_download(gid: String) -> Result<String, String> {
    let client = ARIA2_CLIENT.lock().await;
    client.force_remove(&gid).await
}

#[tauri::command]
async fn get_all_downloads() -> Result<Vec<DownloadInfo>, String> {
    let client = ARIA2_CLIENT.lock().await;
    client.get_all_downloads().await
}

#[tauri::command]
async fn pause_all_downloads() -> Result<String, String> {
    let client = ARIA2_CLIENT.lock().await;
    client.pause_all().await
}

#[tauri::command]
async fn resume_all_downloads() -> Result<String, String> {
    let client = ARIA2_CLIENT.lock().await;
    client.unpause_all().await
}

#[tauri::command]
async fn set_bandwidth_limit(
    handle: tauri::AppHandle,
    max_overall_limit_kb_per_sec: u64,
    max_download_limit_kb_per_sec: u64,
) -> Result<(), String> {
    let mut settings = get_settings(&handle);
    settings.max_overall_download_limit_kb_per_sec = max_overall_limit_kb_per_sec;
    settings.max_download_limit_kb_per_sec = max_download_limit_kb_per_sec;
    save_settings(&handle, &settings)?;

    let client = ARIA2_CLIENT.lock().await;
    client.set_bandwidth_limit(max_overall_limit_kb_per_sec, max_download_limit_kb_per_sec);
    client.apply_bandwidth_limit().await
}

#[tauri::command]
async fn get_bandwidth_limit(handle: tauri::AppHandle) -> (u64, u64) {
    let settings = get_settings(&handle);
    let client = ARIA2_CLIENT.lock().await;
    client.set_bandwidth_limit(
        settings.max_overall_download_limit_kb_per_sec,
        settings.max_download_limit_kb_per_sec,
    );
    client.get_bandwidth_limit()
}

#[tauri::command]
async fn get_app_settings(handle: tauri::AppHandle) -> Result<AppSettings, String> {
    Ok(get_settings(&handle))
}

#[tauri::command]
async fn save_app_settings(handle: tauri::AppHandle, settings: AppSettings) -> Result<(), String> {
    save_settings(&handle, &settings)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let commands: fn(tauri::ipc::Invoke) -> bool = tauri::generate_handler![
        get_terabox_info,
        get_download_link,
        terabox::stream::prepare_stream,
        terabox::stream::release_stream,
        terabox::stream::stream_error,
        terabox_account,
        terabox_login,
        terabox_logout,
        extract_shorturl,
        start_aria2,
        stop_aria2,
        is_aria2_running,
        add_download,
        get_download_status,
        pause_download,
        resume_download,
        cancel_download,
        get_all_downloads,
        pause_all_downloads,
        resume_all_downloads,
        set_bandwidth_limit,
        get_bandwidth_limit,
        get_app_settings,
        save_app_settings,
    ];

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .register_asynchronous_uri_scheme_protocol(
            terabox::stream::SCHEME,
            terabox::stream::protocol,
        )
        // App commands are for the app window only. Tauri does not check them by
        // itself, and the sign-in window shows a remote page.
        .invoke_handler(move |invoke| {
            if invoke.message.webview_ref().label() != "main" {
                invoke.resolver.reject("Not allowed");
                return true;
            }
            commands(invoke)
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                auth::close_login(window.app_handle());
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn download_paths_stay_inside_their_folder() {
        let base = Path::new("base");
        assert_eq!(target_dir(base, None).unwrap(), base);
        assert_eq!(target_dir(base, Some("a/b")).unwrap(), base.join("a").join("b"));
        assert!(target_dir(base, Some("a/../../b")).is_err());
        assert_eq!(safe_name("../x.mp4"), ".._x.mp4");
        assert_eq!(safe_name("CON.txt"), "_CON.txt");
    }
}
