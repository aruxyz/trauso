use crate::terabox;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Aria2Options {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(rename = "max-connection-per-server")]
    pub max_connection_per_server: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub split: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(rename = "min-split-size")]
    pub min_split_size: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(rename = "user-agent")]
    pub user_agent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub out: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(rename = "file-allocation")]
    pub file_allocation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(rename = "continue")]
    pub continue_download: Option<String>,
}

impl Default for Aria2Options {
    fn default() -> Self {
        Self {
            dir: None,
            max_connection_per_server: Some("4".to_string()),
            split: Some("4".to_string()),
            min_split_size: Some("1M".to_string()),
            user_agent: Some(terabox::USER_AGENT.to_string()),
            out: None,
            header: None,
            timeout: Some("180".to_string()),
            file_allocation: Some("none".to_string()),
            // Partials with a .aria2 control file resume anyway. "true" would also
            // append to any same-named file, or call a holed partial complete.
            continue_download: Some("false".to_string()),
        }
    }
}

impl Aria2Options {
    pub fn for_download(
        header: Option<Vec<String>>,
        dir: String,
        out: Option<String>,
        single_connection: bool,
    ) -> Self {
        let mut options = Self {
            header,
            dir: Some(dir),
            out,
            ..Default::default()
        };
        if single_connection {
            options.split = Some("1".to_string());
            options.max_connection_per_server = Some("1".to_string());
        }
        options
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Aria2RpcRequest {
    pub jsonrpc: String,
    pub id: String,
    pub method: String,
    pub params: Vec<serde_json::Value>,
}

impl Aria2RpcRequest {
    pub fn new(method: &str, params: Vec<serde_json::Value>) -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            id: uuid::Uuid::new_v4().to_string(),
            method: format!("aria2.{}", method),
            params,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Aria2RpcResponse<T> {
    pub jsonrpc: String,
    pub id: String,
    pub result: Option<T>,
    pub error: Option<Aria2Error>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Aria2Error {
    pub code: i64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Aria2Status {
    pub gid: String,
    pub status: String,
    #[serde(rename = "totalLength")]
    pub total_length: Option<String>,
    #[serde(rename = "completedLength")]
    pub completed_length: Option<String>,
    #[serde(rename = "downloadSpeed")]
    pub download_speed: Option<String>,
    #[serde(rename = "uploadSpeed")]
    pub upload_speed: Option<String>,
    pub connections: Option<String>,
    #[serde(rename = "errorCode")]
    pub error_code: Option<String>,
    #[serde(rename = "errorMessage")]
    pub error_message: Option<String>,
    pub files: Option<Vec<Aria2File>>,
    pub dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Aria2File {
    pub index: String,
    pub path: String,
    pub length: String,
    #[serde(rename = "completedLength")]
    pub completed_length: String,
    pub selected: String,
    pub uris: Option<Vec<Aria2Uri>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Aria2Uri {
    pub uri: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadInfo {
    pub gid: String,
    pub filename: String,
    pub total_size: u64,
    pub downloaded: u64,
    pub speed: u64,
    pub progress: f64,
    pub status: DownloadStatus,
    pub error_message: Option<String>,
    pub error_kind: Option<String>,
}

/// What the app can do about a failed download, from aria2's errorCode and message.
pub fn error_kind(code: Option<&str>, message: Option<&str>) -> Option<&'static str> {
    let message = message.unwrap_or_default();
    match code? {
        "24" => Some("link_refused"),
        // Most HTTP failures share code 22, only the message has the status.
        "22" => match message.rsplit_once("status=")?.1.trim().parse::<u16>().ok()? {
            401 | 403 | 410 => Some("link_refused"),
            404 => Some("not_found"),
            429 | 500..=599 => Some("server_busy"),
            _ => None,
        },
        "29" => Some("server_busy"),
        "3" | "4" => Some("not_found"),
        "2" | "6" | "19" => Some("network"),
        // A refused or reset connection is reported as the unknown error 1.
        "1" if message.starts_with("Network problem") => Some("network"),
        "9" => Some("disk_full"),
        _ => None,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum DownloadStatus {
    Active,
    Waiting,
    Paused,
    Complete,
    Error,
    Removed,
}

impl From<&str> for DownloadStatus {
    fn from(s: &str) -> Self {
        match s {
            "active" => DownloadStatus::Active,
            "waiting" => DownloadStatus::Waiting,
            "paused" => DownloadStatus::Paused,
            "complete" => DownloadStatus::Complete,
            "error" => DownloadStatus::Error,
            "removed" => DownloadStatus::Removed,
            _ => DownloadStatus::Error,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Aria2GlobalStat {
    #[serde(rename = "downloadSpeed")]
    pub download_speed: String,
    #[serde(rename = "uploadSpeed")]
    pub upload_speed: String,
    #[serde(rename = "numActive")]
    pub num_active: String,
    #[serde(rename = "numWaiting")]
    pub num_waiting: String,
    #[serde(rename = "numStopped")]
    pub num_stopped: String,
    #[serde(rename = "numStoppedTotal")]
    pub num_stopped_total: String,
}
