use crate::aria2::types::*;
use rand::{distributions::Alphanumeric, Rng};
use regex::Regex;
use reqwest::Client;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

const ARIA2_START_UP_TIMEOUT: Duration = Duration::from_secs(5);

static URL_IN_TEXT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\b[a-z][a-z0-9+.-]*://\S+").unwrap());

/// aria2 errors can quote the download link with its tokens, and the UI keeps them.
fn without_urls(message: &str) -> String {
    URL_IN_TEXT.replace_all(message, "[link]").into_owned()
}

/// The aria2c process this app started, with the only way to talk to it.
struct Daemon {
    child: Child,
    rpc_url: String,
    secret: String,
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub struct Aria2Client {
    client: Client,
    daemon: Mutex<Option<Daemon>>,
    max_overall_download_limit_kb_per_sec: Mutex<u64>,
    max_download_limit_kb_per_sec: Mutex<u64>,
}

impl Default for Aria2Client {
    fn default() -> Self {
        Self::new()
    }
}

impl Aria2Client {
    pub fn new() -> Self {
        let client = Client::builder()
            .timeout(Duration::from_secs(30))
            .no_proxy()
            .build()
            .expect("Failed to create HTTP client");

        Self {
            client,
            daemon: Mutex::new(None),
            max_overall_download_limit_kb_per_sec: Mutex::new(0),
            max_download_limit_kb_per_sec: Mutex::new(0),
        }
    }

    pub fn set_bandwidth_limit(&self, max_overall_limit_kb_per_sec: u64, max_download_limit_kb_per_sec: u64) {
        *self.max_overall_download_limit_kb_per_sec.lock().unwrap() = max_overall_limit_kb_per_sec;
        *self.max_download_limit_kb_per_sec.lock().unwrap() = max_download_limit_kb_per_sec;
    }

    pub fn get_bandwidth_limit(&self) -> (u64, u64) {
        let overall = *self.max_overall_download_limit_kb_per_sec.lock().unwrap();
        let per_download = *self.max_download_limit_kb_per_sec.lock().unwrap();
        (overall, per_download)
    }

    /// Pushes the stored limits to the running daemon without restarting it.
    pub async fn apply_bandwidth_limit(&self) -> Result<(), String> {
        if !self.is_running().await {
            return Ok(());
        }

        let (overall, per_download) = self.get_bandwidth_limit();
        let per_download = format!("{}K", per_download);

        let _: String = self
            .call(
                "changeGlobalOption",
                vec![serde_json::json!({
                    "max-overall-download-limit": format!("{}K", overall),
                    "max-download-limit": per_download,
                })],
            )
            .await?;

        // The global per-download value only covers new downloads.
        let mut current = self.tell_active().await?;
        current.extend(self.tell_waiting(0, 1000).await?);
        for download in current {
            // A download can finish in between, so a failure here is fine.
            let _ = self
                .call::<String>(
                    "changeOption",
                    vec![
                        serde_json::json!(download.gid),
                        serde_json::json!({ "max-download-limit": per_download }),
                    ],
                )
                .await;
        }

        Ok(())
    }

    pub async fn start_daemon(&self, aria2_path: &Path) -> Result<(), String> {
        if self.is_running().await {
            return Ok(());
        }
        self.daemon.lock().unwrap().take();

        let (overall_limit, download_limit) = self.get_bandwidth_limit();

        // A free port and a fresh secret per launch, so nothing else can steer aria2.
        let port = TcpListener::bind("127.0.0.1:0")
            .and_then(|listener| listener.local_addr())
            .map_err(|e| format!("No free local port: {}", e))?
            .port();
        let secret: String = rand::thread_rng()
            .sample_iter(&Alphanumeric)
            .take(32)
            .map(char::from)
            .collect();

        let args = [
            "--no-conf=true".to_string(),
            "--enable-rpc".to_string(),
            "--rpc-listen-all=false".to_string(),
            format!("--rpc-listen-port={}", port),
            format!("--rpc-secret={}", secret),
            format!("--stop-with-process={}", std::process::id()),
            "--max-concurrent-downloads=5".to_string(),
            "--max-connection-per-server=4".to_string(),
            "--split=4".to_string(),
            "--min-split-size=1M".to_string(),
            format!("--max-overall-download-limit={}K", overall_limit),
            format!("--max-download-limit={}K", download_limit),
            "--file-allocation=none".to_string(),
            "--continue=false".to_string(),
            "--auto-file-renaming=true".to_string(),
            "--allow-overwrite=false".to_string(),
        ];

        let mut cmd = Command::new(aria2_path);
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }

        let child = cmd.spawn()
            .map_err(|e| format!("Failed to start aria2c: {}", e))?;

        *self.daemon.lock().unwrap() = Some(Daemon {
            child,
            rpc_url: format!("http://127.0.0.1:{}/jsonrpc", port),
            secret,
        });

        let start = std::time::Instant::now();
        while start.elapsed() < ARIA2_START_UP_TIMEOUT {
            if self.is_running().await {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }

        self.daemon.lock().unwrap().take();
        Err("aria2c failed to start within timeout".to_string())
    }

    pub async fn stop_daemon(&self) -> Result<(), String> {
        let _ = self.shutdown().await;
        self.daemon.lock().unwrap().take();
        Ok(())
    }

    pub async fn is_running(&self) -> bool {
        self.get_version().await.is_ok()
    }

    async fn call<T: serde::de::DeserializeOwned>(
        &self,
        method: &str,
        mut params: Vec<serde_json::Value>,
    ) -> Result<T, String> {
        let (rpc_url, secret) = self
            .daemon
            .lock()
            .unwrap()
            .as_ref()
            .map(|d| (d.rpc_url.clone(), d.secret.clone()))
            .ok_or("aria2 is not running")?;
        params.insert(0, serde_json::json!(format!("token:{}", secret)));
        let request = Aria2RpcRequest::new(method, params);

        let response = self
            .client
            .post(&rpc_url)
            .json(&request)
            .send()
            .await
            .map_err(|e| format!("RPC request failed: {}", e.without_url()))?;

        let rpc_response: Aria2RpcResponse<T> = response
            .json()
            .await
            .map_err(|e| format!("Failed to parse RPC response: {}", e.without_url()))?;

        if let Some(error) = rpc_response.error {
            let message = without_urls(&error.message);
            return Err(format!("aria2 error: {} (code: {})", message, error.code));
        }

        rpc_response.result.ok_or("Empty response from aria2".to_string())
    }

    pub async fn get_version(&self) -> Result<serde_json::Value, String> {
        self.call("getVersion", vec![]).await
    }

    pub async fn add_uri(
        &self,
        url: &str,
        options: Option<Aria2Options>,
    ) -> Result<String, String> {
        let uris = serde_json::json!([url]);
        let opts = options.unwrap_or_default();
        let opts_json = serde_json::to_value(&opts).unwrap_or(serde_json::json!({}));

        self.call("addUri", vec![uris, opts_json]).await
    }

    pub async fn get_status(&self, gid: &str) -> Result<Aria2Status, String> {
        self.call("tellStatus", vec![serde_json::json!(gid)]).await
    }

    pub async fn get_download_info(&self, gid: &str) -> Result<DownloadInfo, String> {
        let status = self.get_status(gid).await?;

        let total_size: u64 = status.total_length.as_ref()
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let downloaded: u64 = status.completed_length.as_ref()
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let speed: u64 = status.download_speed.as_ref()
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);

        let progress = if total_size > 0 {
            (downloaded as f64 / total_size as f64) * 100.0
        } else {
            0.0
        };

        let filename = status.files
            .and_then(|files| files.first().cloned())
            .map(|f| {
                PathBuf::from(&f.path)
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| f.path.clone())
            })
            .unwrap_or_else(|| "unknown".to_string());

        let download_status = DownloadStatus::from(status.status.as_str());
        let error_kind = (download_status == DownloadStatus::Error)
            .then(|| error_kind(status.error_code.as_deref(), status.error_message.as_deref()))
            .flatten()
            .map(String::from);

        Ok(DownloadInfo {
            gid: status.gid,
            filename,
            total_size,
            downloaded,
            speed,
            progress,
            status: download_status,
            error_message: status.error_message.as_deref().map(without_urls),
            error_kind,
        })
    }

    pub async fn pause(&self, gid: &str) -> Result<String, String> {
        self.call("pause", vec![serde_json::json!(gid)]).await
    }

    pub async fn unpause(&self, gid: &str) -> Result<String, String> {
        self.call("unpause", vec![serde_json::json!(gid)]).await
    }

    pub async fn remove(&self, gid: &str) -> Result<String, String> {
        self.call("remove", vec![serde_json::json!(gid)]).await
    }

    pub async fn force_remove(&self, gid: &str) -> Result<String, String> {
        self.call("forceRemove", vec![serde_json::json!(gid)]).await
    }

    pub async fn pause_all(&self) -> Result<String, String> {
        self.call("pauseAll", vec![]).await
    }

    pub async fn unpause_all(&self) -> Result<String, String> {
        self.call("unpauseAll", vec![]).await
    }

    pub async fn get_global_stat(&self) -> Result<Aria2GlobalStat, String> {
        self.call("getGlobalStat", vec![]).await
    }

    pub async fn tell_active(&self) -> Result<Vec<Aria2Status>, String> {
        self.call("tellActive", vec![]).await
    }

    pub async fn tell_waiting(&self, offset: i32, num: i32) -> Result<Vec<Aria2Status>, String> {
        self.call("tellWaiting", vec![
            serde_json::json!(offset),
            serde_json::json!(num),
        ]).await
    }

    pub async fn tell_stopped(&self, offset: i32, num: i32) -> Result<Vec<Aria2Status>, String> {
        self.call("tellStopped", vec![
            serde_json::json!(offset),
            serde_json::json!(num),
        ]).await
    }

    pub async fn purge_download_result(&self) -> Result<String, String> {
        self.call("purgeDownloadResult", vec![]).await
    }

    pub async fn shutdown(&self) -> Result<String, String> {
        self.call("shutdown", vec![]).await
    }

    pub async fn get_all_downloads(&self) -> Result<Vec<DownloadInfo>, String> {
        let mut all_downloads = Vec::new();

        if let Ok(active) = self.tell_active().await {
            for status in active {
                if let Ok(info) = self.get_download_info(&status.gid).await {
                    all_downloads.push(info);
                }
            }
        }

        if let Ok(waiting) = self.tell_waiting(0, 100).await {
            for status in waiting {
                if let Ok(info) = self.get_download_info(&status.gid).await {
                    all_downloads.push(info);
                }
            }
        }

        if let Ok(stopped) = self.tell_stopped(0, 100).await {
            for status in stopped {
                if let Ok(info) = self.get_download_info(&status.gid).await {
                    all_downloads.push(info);
                }
            }
        }

        Ok(all_downloads)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    #[test]
    fn links_are_removed_from_error_messages() {
        assert_eq!(
            without_urls("Failed: URI=https://d.example.com/f?sign=secret (403)"),
            "Failed: URI=[link] (403)"
        );
        assert_eq!(without_urls("Network problem"), "Network problem");
    }

    #[test]
    fn errors_get_the_kind_measured_on_the_bundled_aria2() {
        let status = |n: u16| format!("The response status is not successful. status={}", n);
        let kind = |code: &str, message: &str| error_kind(Some(code), Some(message));

        for n in [403, 410] {
            assert_eq!(kind("22", &status(n)), Some("link_refused"));
        }
        for n in [429, 500] {
            assert_eq!(kind("22", &status(n)), Some("server_busy"));
        }
        assert_eq!(kind("22", &status(416)), None);
        assert_eq!(kind("24", "Authorization failed."), Some("link_refused"));
        assert_eq!(kind("29", &status(503)), Some("server_busy"));
        assert_eq!(kind("3", "Resource not found"), Some("not_found"));
        assert_eq!(kind("1", "Network problem has occurred. cause:refused"), Some("network"));
        assert_eq!(kind("19", "Name resolution failed"), Some("network"));
        assert_eq!(kind("9", ""), Some("disk_full"));
        assert_eq!(kind("1", "Download aborted."), None);
        assert_eq!(kind("8", "No URI available."), None);
        assert_eq!(error_kind(None, None), None);
    }

    #[test]
    fn download_options_follow_the_app() {
        let json = |single| {
            serde_json::to_value(Aria2Options::for_download(None, "d".into(), None, single)).unwrap()
        };
        for (single, connections) in [(false, "4"), (true, "1")] {
            let options = json(single);
            assert_eq!(options["split"], connections);
            assert_eq!(options["max-connection-per-server"], connections);
            assert_eq!(options["continue"], "false");
            assert_eq!(options["user-agent"], crate::terabox::USER_AGENT);
        }
        assert_eq!(
            crate::settings::types::AppSettings::default().user_agent,
            crate::terabox::USER_AGENT
        );
    }

    const SIZE: usize = 8 * 1024 * 1024;

    #[derive(Default)]
    struct Link {
        /// Bytes served before the link starts answering 403.
        budget: Option<usize>,
        sent: AtomicUsize,
        range_starts: Mutex<Vec<usize>>,
    }

    async fn serve(mut socket: TcpStream, data: Arc<Vec<u8>>, link: Arc<Link>) {
        let mut request = Vec::new();
        let mut buffer = [0; 1024];
        while !request.windows(4).any(|w| w == b"\r\n\r\n") {
            match socket.read(&mut buffer).await {
                Ok(n) if n > 0 => request.extend_from_slice(&buffer[..n]),
                _ => return,
            }
        }
        let spent = || link.budget.is_some_and(|b| link.sent.load(SeqCst) >= b);
        if spent() {
            let refusal = b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            let _ = socket.write_all(refusal).await;
            return;
        }
        let request = String::from_utf8_lossy(&request).to_ascii_lowercase();
        let range = request
            .lines()
            .find_map(|line| line.strip_prefix("range: bytes="))
            .and_then(|range| range.split_once('-'));
        let (mut position, end, status) = match range {
            Some((start, end)) => {
                let start: usize = start.parse().unwrap();
                let end = end.trim().parse().unwrap_or(SIZE - 1);
                link.range_starts.lock().unwrap().push(start);
                let status = format!(
                    "206 Partial Content\r\nContent-Range: bytes {}-{}/{}",
                    start, end, SIZE
                );
                (start, end + 1, status)
            }
            None => (0, SIZE, "200 OK".to_string()),
        };
        let head = format!(
            "HTTP/1.1 {}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n",
            status,
            end - position
        );
        if socket.write_all(head.as_bytes()).await.is_err() {
            return;
        }
        while position < end && !spent() {
            let next = end.min(position + 64 * 1024);
            link.sent.fetch_add(next - position, SeqCst);
            if socket.write_all(&data[position..next]).await.is_err() {
                return;
            }
            position = next;
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    async fn mock_link(data: Arc<Vec<u8>>, budget: Option<usize>) -> (String, Arc<Link>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/file", listener.local_addr().unwrap());
        let link = Arc::new(Link { budget, ..Default::default() });
        let shared = link.clone();
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(serve(socket, data.clone(), shared.clone()));
            }
        });
        (url, link)
    }

    async fn download(client: &Aria2Client, url: &str, dir: &Path, single: bool) -> DownloadInfo {
        let dir = dir.to_string_lossy().into_owned();
        let options = Aria2Options::for_download(None, dir, Some("file.bin".into()), single);
        let gid = client.add_uri(url, Some(options)).await.unwrap();
        for _ in 0..400 {
            let info = client.get_download_info(&gid).await.unwrap();
            if matches!(info.status, DownloadStatus::Complete | DownloadStatus::Error) {
                return info;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("download did not finish");
    }

    struct TempDir(PathBuf);

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[tokio::test]
    async fn a_new_link_continues_the_partial_file() {
        let aria2 = Path::new(env!("CARGO_MANIFEST_DIR")).join("../aria2/aria2c.exe");
        if !cfg!(windows) || !aria2.is_file() {
            eprintln!("skipped: no bundled aria2c for this system");
            return;
        }
        let data: Arc<Vec<u8>> =
            Arc::new((0..SIZE as u32).map(|i| (i.wrapping_mul(2_654_435_761) >> 24) as u8).collect());
        let dir = TempDir(std::env::temp_dir().join(format!("trauso-test-{}", uuid::Uuid::new_v4())));
        std::fs::create_dir_all(&dir.0).unwrap();
        let file = dir.0.join("file.bin");
        let control = dir.0.join("file.bin.aria2");
        // Dropping the client kills its aria2c, also when an assert fails.
        let client = Aria2Client::new();
        client.start_daemon(&aria2).await.unwrap();

        let (first, _) = mock_link(data.clone(), Some(3 * 1024 * 1024)).await;
        let refused = download(&client, &first, &dir.0, false).await;
        assert_eq!(refused.error_kind.as_deref(), Some("link_refused"));
        assert!(refused.downloaded > 0 && (refused.downloaded as usize) < SIZE);
        assert!(control.is_file());
        let partial = std::fs::read(&file).unwrap();

        let (second, link) = mock_link(data.clone(), None).await;
        let done = download(&client, &second, &dir.0, true).await;
        assert_eq!(done.status, DownloadStatus::Complete);
        assert_eq!(done.filename, "file.bin");
        assert!(std::fs::read(&file).unwrap() == *data, "wrong bytes");
        assert!(!link.range_starts.lock().unwrap().is_empty(), "started over");
        assert!(link.range_starts.lock().unwrap().iter().all(|&start| start > 0));
        assert!(link.sent.load(SeqCst) < SIZE - 1024 * 1024, "downloaded again");

        // Without its control file the holed partial must not pass as progress.
        std::fs::write(&file, &partial).unwrap();
        assert!(!control.exists());
        let (third, _) = mock_link(data.clone(), None).await;
        let renamed = download(&client, &third, &dir.0, true).await;
        assert_eq!(renamed.filename, "file.1.bin");
        assert!(std::fs::read(dir.0.join("file.1.bin")).unwrap() == *data, "wrong bytes");
        assert!(std::fs::read(&file).unwrap() == partial, "old file changed");
    }
}
