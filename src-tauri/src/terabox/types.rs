use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeraboxFileInfo {
    pub is_dir: bool,
    pub fs_id: String,
    pub name: String,
    pub file_type: String,
    pub size: Option<i64>,
    pub category: Option<String>,
    pub create_time: Option<i64>,
    pub thumb: Option<String>,
    /// Sub-folder inside the shared folder, "" at the top.
    pub path: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TeraboxInfo {
    pub ok: bool,
    pub shareid: i64,
    pub uk: i64,
    pub sign: String,
    pub timestamp: i64,
    pub list: Vec<TeraboxFileInfo>,
    pub title: Option<String>,
    /// Lets a later download open the share again, for example after a restart.
    pub share_key: String,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadParams {
    pub shareid: i64,
    pub uk: i64,
    pub sign: String,
    pub timestamp: i64,
    pub fs_id: String,
    /// Missing in queues saved by older builds.
    #[serde(default)]
    pub share_key: Option<String>,
    /// Old "Server 1/2" switch. Still accepted, no longer used.
    #[serde(default)]
    pub mode: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadLink {
    pub ok: bool,
    pub download_link: Option<String>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
}
