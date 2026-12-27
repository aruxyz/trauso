//! Plays a shared video without saving it: the webview asks `stream://<id>` for
//! byte ranges and each one is fetched from TeraBox here.
//! The TeraBox address and cookie never leave Rust. Never log them.

use super::api::{reqwest_code, USER_AGENT};
use super::{auth, DownloadParams};
use reqwest::{header, redirect::Policy, Client, Response, StatusCode, Url};
use serde::Serialize;
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::http;
use tauri::{AppHandle, UriSchemeContext, UriSchemeResponder, Wry};
use tokio::sync::Semaphore;

pub const SCHEME: &str = "stream";
/// Most bytes in one reply. The player asks again for the rest.
const CHUNK: u64 = 2 * 1024 * 1024;
// Large files can take over a minute before TeraBox sends the first byte.
const CHUNK_TIMEOUT: Duration = Duration::from_secs(120);
/// An id unused this long is forgotten. Long enough for a paused video.
const IDLE_TTL: Duration = Duration::from_secs(6 * 60 * 60);
const MAX_STREAMS: usize = 16;
const MAX_REDIRECTS: usize = 6;
/// The most one player request may take, waiting included.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// How long a failed link renewal is not tried again.
const RENEW_PAUSE: Duration = Duration::from_secs(10);
// With CHUNK this caps the video data being fetched at once.
static PERMITS: Semaphore = Semaphore::const_new(6);

static STREAMS: LazyLock<Store> = LazyLock::new(Store::default);
static CLIENT: LazyLock<Client> = LazyLock::new(|| {
    client_builder()
        .build()
        .expect("Failed to create HTTP client")
});

fn client_builder() -> reqwest::ClientBuilder {
    Client::builder()
        .user_agent(USER_AGENT)
        // Byte ranges must count the file's own bytes.
        .no_gzip()
        .no_deflate()
        // Redirects are followed by hand so hosts are checked before each cookie.
        .redirect(Policy::none())
}

#[derive(Debug, Clone, Serialize)]
pub struct StreamError {
    #[serde(rename = "error_code")]
    code: String,
    #[serde(rename = "error_message")]
    message: String,
}

impl StreamError {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }

    /// TeraBox answered, but refused or sent something unusable.
    fn busy(message: impl Into<String>) -> Self {
        Self::new("busy", message)
    }

    fn status(&self) -> u16 {
        match self.code.as_str() {
            "login_required" | "password_required" => 401,
            "expired" => 410,
            "invalid_url" => 404,
            _ => 502,
        }
    }
}

impl From<reqwest::Error> for StreamError {
    fn from(e: reqwest::Error) -> Self {
        // The URL carries tokens, so it is dropped from the message.
        let code = reqwest_code(&e);
        Self::new(
            code,
            format!("Could not reach TeraBox: {}", e.without_url()),
        )
    }
}

enum Failure {
    /// The address stopped working, a new one may help.
    Refused,
    Other(StreamError),
}

impl<E: Into<StreamError>> From<E> for Failure {
    fn from(e: E) -> Self {
        Self::Other(e.into())
    }
}

#[derive(Clone)]
struct Link {
    url: String,
    total: u64,
    /// When renewing last failed, and why.
    failed: Option<(Instant, StreamError)>,
}

struct Stream {
    params: DownloadParams,
    content_type: &'static str,
    link: tokio::sync::Mutex<Link>,
    /// When a request for bytes last failed, and why, for `stream_error`.
    problem: Mutex<Option<(Instant, StreamError)>>,
}

impl Stream {
    fn record(&self, error: StreamError) {
        *self.problem.lock().unwrap() = Some((Instant::now(), error));
    }

    /// Only a request made after the failure shows that the video recovered.
    fn recovered(&self, started: Instant) {
        let mut problem = self.problem.lock().unwrap();
        problem.take_if(|(failed, _)| *failed <= started);
    }
}

struct Slot {
    stream: Arc<Stream>,
    used: Instant,
}

#[derive(Default)]
struct Slots {
    /// Goes up on every sign-out or new sign-in.
    session: u64,
    by_id: HashMap<String, Slot>,
}

#[derive(Default)]
struct Store(Mutex<Slots>);

impl Store {
    fn session(&self) -> u64 {
        self.0.lock().unwrap().session
    }

    /// `None` when the sign-in changed since `session` was read.
    fn insert(&self, stream: Stream, session: u64, now: Instant) -> Option<String> {
        let mut slots = self.0.lock().unwrap();
        if slots.session != session {
            return None;
        }
        let by_id = &mut slots.by_id;
        by_id.retain(|_, s| now.saturating_duration_since(s.used) < IDLE_TTL);
        while by_id.len() >= MAX_STREAMS {
            let oldest = by_id
                .iter()
                .min_by_key(|(_, s)| s.used)
                .map(|(id, _)| id.clone());
            let Some(oldest) = oldest else { break };
            by_id.remove(&oldest);
        }
        let id = uuid::Uuid::new_v4().simple().to_string();
        by_id.insert(
            id.clone(),
            Slot {
                stream: Arc::new(stream),
                used: now,
            },
        );
        Some(id)
    }

    fn get(&self, id: &str, now: Instant) -> Option<Arc<Stream>> {
        let by_id = &mut self.0.lock().unwrap().by_id;
        by_id.retain(|_, s| now.saturating_duration_since(s.used) < IDLE_TTL);
        let slot = by_id.get_mut(id)?;
        slot.used = now;
        Some(slot.stream.clone())
    }

    fn remove(&self, id: &str) {
        self.0.lock().unwrap().by_id.remove(id);
    }

    fn clear(&self) {
        let mut slots = self.0.lock().unwrap();
        slots.session += 1;
        slots.by_id.clear();
    }
}

struct Upstream<'a> {
    client: &'a Client,
    /// The `Cookie` header this address may get, if any.
    header: fn(&auth::CookieJar, &Url) -> Option<String>,
    https_only: bool,
}

impl Upstream<'_> {
    async fn get(
        &self,
        user: &auth::CookieJar,
        url: &str,
        start: u64,
        end: u64,
    ) -> Result<Response, StreamError> {
        let unexpected = || StreamError::busy("Unexpected redirect from TeraBox");
        let mut url = Url::parse(url).map_err(|_| unexpected())?;

        for _ in 0..MAX_REDIRECTS {
            if self.https_only && url.scheme() != "https" {
                return Err(unexpected());
            }
            let mut request = self
                .client
                .get(url.clone())
                .timeout(CHUNK_TIMEOUT)
                .header(header::RANGE, format!("bytes={start}-{end}"));
            if let Some(cookie) = (self.header)(user, &url) {
                let mut value = header::HeaderValue::from_str(&cookie)
                    .map_err(|_| StreamError::busy("The TeraBox session could not be used"))?;
                value.set_sensitive(true);
                request = request.header(header::COOKIE, value);
            }
            let response = request.send().await?;
            if !response.status().is_redirection() {
                return Ok(response);
            }
            url = response
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|location| url.join(location).ok())
                .ok_or_else(unexpected)?;
        }
        Err(StreamError::busy("Too many redirects from TeraBox"))
    }

    /// Bytes from `start` to at most `end`, and the size of the whole file.
    async fn read_range(
        &self,
        user: &auth::CookieJar,
        url: &str,
        start: u64,
        end: u64,
    ) -> Result<(Vec<u8>, u64), Failure> {
        let mut response = self.get(user, url, start, end).await?;
        match response.status() {
            StatusCode::PARTIAL_CONTENT => {}
            // Reading this body would pull the whole file into memory.
            StatusCode::OK => {
                return Err(StreamError::new(
                    "no_range",
                    "TeraBox does not allow playing this video, download it instead",
                )
                .into())
            }
            StatusCode::UNAUTHORIZED
            | StatusCode::FORBIDDEN
            | StatusCode::NOT_FOUND
            | StatusCode::GONE => return Err(Failure::Refused),
            status => {
                return Err(
                    StreamError::busy(format!("TeraBox refused the video ({status})")).into(),
                )
            }
        }

        let wrong = || StreamError::busy("TeraBox sent the wrong part of the video");
        let (first, last, total) = response
            .headers()
            .get(header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(content_range)
            .filter(|(first, last, total)| {
                *first == start && *last >= start && *last <= end && last < total
            })
            .ok_or_else(wrong)?;

        let length = (last - first + 1) as usize;
        let mut body = Vec::with_capacity(length);
        while let Some(chunk) = response.chunk().await? {
            if chunk.len() > length - body.len() {
                return Err(wrong().into());
            }
            body.extend_from_slice(&chunk);
        }
        if body.len() != length {
            return Err(wrong().into());
        }
        Ok((body, total))
    }
}

/// `bytes 0-9/100` as (0, 9, 100).
pub(super) fn content_range(value: &str) -> Option<(u64, u64, u64)> {
    let (range, total) = value.strip_prefix("bytes ")?.split_once('/')?;
    let (first, last) = range.split_once('-')?;
    Some((first.parse().ok()?, last.parse().ok()?, total.parse().ok()?))
}

/// The bytes to answer with, cut to `CHUNK`. `None` means the range is not valid.
fn wanted_range(value: Option<&str>, total: u64) -> Option<(u64, u64)> {
    let last = total.checked_sub(1)?;
    let (start, end) = match value {
        None => (0, last),
        Some(value) => {
            let (from, to) = value.strip_prefix("bytes=")?.split_once('-')?;
            if from.is_empty() {
                let count: u64 = to.parse().ok().filter(|n| *n > 0)?;
                (total.saturating_sub(count), last)
            } else {
                let start: u64 = from.parse().ok()?;
                let end = if to.is_empty() {
                    last
                } else {
                    to.parse().ok()?
                };
                if start > last || end < start {
                    return None;
                }
                (start, end.min(last))
            }
        }
    };
    Some((start, end.min(start.saturating_add(CHUNK - 1))))
}

fn reply(status: u16, headers: &[(&str, String)], body: Vec<u8>) -> http::Response<Vec<u8>> {
    let mut builder = http::Response::builder()
        .status(status)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff");
    for (name, value) in headers {
        builder = builder.header(*name, value);
    }
    builder.body(body).expect("fixed headers are valid")
}

fn empty(status: u16) -> http::Response<Vec<u8>> {
    reply(status, &[], Vec::new())
}

async fn within(
    limit: Duration,
    stream: &Stream,
    answer: impl Future<Output = http::Response<Vec<u8>>>,
) -> http::Response<Vec<u8>> {
    tokio::time::timeout(limit, answer)
        .await
        .unwrap_or_else(|_| {
            let error = StreamError::new("network", "TeraBox took too long to send the video");
            stream.record(error);
            empty(502)
        })
}

/// Reads from TeraBox while holding one of the `permits`, and only then.
async fn read_in_slot(
    upstream: &Upstream<'_>,
    permits: &Semaphore,
    session: &impl Fn() -> Result<auth::CookieJar, StreamError>,
    url: &str,
    start: u64,
    end: u64,
) -> Result<(Vec<u8>, u64), Failure> {
    let _permit = permits
        .acquire()
        .await
        .map_err(|_| StreamError::busy("Streaming stopped"))?;
    // Asked after the wait: the video may be released or the user signed out by now.
    let user = session()?;
    upstream.read_range(&user, url, start, end).await
}

/// Answers one request from the player. `session` gives the cookies while the
/// video may still be played, `renew` gets a new address for the file.
async fn serve<F, Fut>(
    upstream: Upstream<'_>,
    permits: &Semaphore,
    stream: &Stream,
    session: &impl Fn() -> Result<auth::CookieJar, StreamError>,
    renew: F,
    method: &str,
    range: Option<&str>,
) -> http::Response<Vec<u8>>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<String, StreamError>>,
{
    let started = Instant::now();
    let link = stream.link.lock().await.clone();
    let total = link.total;
    let kind = ("Content-Type", stream.content_type.to_string());
    let ranges = ("Accept-Ranges", "bytes".to_string());

    if method == "HEAD" {
        if let Err(e) = session() {
            return empty(e.status());
        }
        let length = ("Content-Length", total.to_string());
        return reply(200, &[kind, ranges, length], Vec::new());
    }
    let Some((start, end)) = wanted_range(range, total) else {
        return reply(
            416,
            &[("Content-Range", format!("bytes */{total}"))],
            Vec::new(),
        );
    };

    let mut result = read_in_slot(&upstream, permits, session, &link.url, start, end).await;
    if matches!(result, Err(Failure::Refused)) {
        result = async {
            let url = {
                let mut current = stream.link.lock().await;
                // Another request may have renewed it while this one waited.
                if current.url == link.url {
                    if let Some((at, error)) = &current.failed {
                        if at.elapsed() < RENEW_PAUSE {
                            return Err(error.clone().into());
                        }
                    }
                    match renew().await {
                        Ok(url) => {
                            current.url = url;
                            current.failed = None;
                        }
                        Err(e) => {
                            current.failed = Some((Instant::now(), e.clone()));
                            return Err(e.into());
                        }
                    }
                }
                current.url.clone()
            };
            let result = read_in_slot(&upstream, permits, session, &url, start, end).await;
            if matches!(result, Err(Failure::Refused)) {
                let mut current = stream.link.lock().await;
                if current.url == url {
                    let error = StreamError::busy("TeraBox refused this video");
                    current.failed = Some((Instant::now(), error));
                }
            }
            result
        }
        .await;
    }

    let (error, status) = match result {
        Ok((body, size)) if size == total => {
            stream.recovered(started);
            let part = format!(
                "bytes {}-{}/{}",
                start,
                start + body.len() as u64 - 1,
                total
            );
            let length = ("Content-Length", body.len().to_string());
            return reply(206, &[kind, ranges, length, ("Content-Range", part)], body);
        }
        Ok(_) => (
            StreamError::busy("TeraBox sent a different video size"),
            502,
        ),
        Err(Failure::Refused) => (StreamError::busy("TeraBox refused this video"), 502),
        Err(Failure::Other(e)) => {
            let status = e.status();
            (e, status)
        }
    };
    stream.record(error);
    empty(status)
}

pub fn protocol(
    context: UriSchemeContext<'_, Wry>,
    request: http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    // The sign-in window shows a remote page, so only the app window may ask.
    if context.webview_label() != "main" {
        return responder.respond(empty(403));
    }
    let app = context.app_handle().clone();
    // Cookie reads deadlock Windows on this thread.
    tauri::async_runtime::spawn(async move {
        responder.respond(answer(&app, request).await);
    });
}

async fn answer(app: &AppHandle, request: http::Request<Vec<u8>>) -> http::Response<Vec<u8>> {
    let method = request.method().as_str();
    if method != "GET" && method != "HEAD" {
        return empty(405);
    }
    let id = request.uri().path().trim_start_matches('/');
    let Some(stream) = STREAMS.get(id, Instant::now()) else {
        return empty(404);
    };
    let range = match request.headers().get("range").map(|v| v.to_str()) {
        Some(Err(_)) => Some(""),
        Some(Ok(value)) => Some(value),
        None => None,
    };
    let session = || {
        STREAMS
            .get(id, Instant::now())
            .ok_or_else(|| StreamError::new("invalid_url", "This video was closed"))?;
        signed_in(app)
    };
    // Only asked after TeraBox refused the address, so a cached one is no use.
    let renew = || async { link_for(&stream.params, &session()?, true).await };
    within(
        REQUEST_TIMEOUT,
        &stream,
        serve(
            upstream(),
            &PERMITS,
            &stream,
            &session,
            renew,
            method,
            range,
        ),
    )
    .await
}

fn signed_in(app: &AppHandle) -> Result<auth::CookieJar, StreamError> {
    auth::user_cookies(app)
        .ok_or_else(|| StreamError::new("login_required", "Sign in to TeraBox to play this video"))
}

fn upstream() -> Upstream<'static> {
    Upstream {
        client: &CLIENT,
        header: auth::CookieJar::header_for,
        https_only: true,
    }
}

async fn link_for(
    params: &DownloadParams,
    user: &auth::CookieJar,
    fresh: bool,
) -> Result<String, StreamError> {
    let link = crate::TERABOX_API
        .get_download_link(params.clone(), Some(user), fresh)
        .await;
    link.download_link.ok_or_else(|| {
        StreamError::new(
            link.error_code.as_deref().unwrap_or("busy"),
            link.error_message.unwrap_or_default(),
        )
    })
}

/// Only formats the webview has a chance to play.
fn content_type(name: &str) -> Option<&'static str> {
    let (_, extension) = name.rsplit_once('.')?;
    match extension.to_ascii_lowercase().as_str() {
        // QuickTime uses the MP4 layout, and the webview rejects its own type.
        "mp4" | "m4v" | "mov" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "mkv" => Some("video/x-matroska"),
        _ => None,
    }
}

#[derive(Debug, Default, Serialize)]
pub struct StreamInfo {
    pub ok: bool,
    pub stream_id: Option<String>,
    pub url: Option<String>,
    pub content_type: Option<String>,
    pub size: Option<u64>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
}

/// Checks that TeraBox serves ranges for `url`, then keeps it as a new stream.
async fn open(
    store: &Store,
    session: u64,
    upstream: &Upstream<'_>,
    user: &auth::CookieJar,
    url: String,
    params: DownloadParams,
    content_type: &'static str,
) -> Result<(String, u64), StreamError> {
    // One byte shows that ranges work and how big the file is.
    let total = match upstream.read_range(user, &url, 0, 0).await {
        Ok((_, total)) => total,
        Err(Failure::Refused) => return Err(StreamError::busy("TeraBox refused this video")),
        Err(Failure::Other(e)) => return Err(e),
    };
    let link = tokio::sync::Mutex::new(Link {
        url,
        total,
        failed: None,
    });
    let stream = Stream {
        params,
        content_type,
        link,
        problem: Mutex::new(None),
    };
    let id = store
        .insert(stream, session, Instant::now())
        .ok_or_else(|| {
            StreamError::new("login_required", "The TeraBox sign-in changed, try again")
        })?;
    Ok((id, total))
}

async fn prepare(
    app: &AppHandle,
    params: DownloadParams,
    name: &str,
) -> Result<StreamInfo, StreamError> {
    let content_type = content_type(name).ok_or_else(|| {
        StreamError::new(
            "unsupported_format",
            "This video format cannot play here, download it instead",
        )
    })?;
    // Read before the cookies, so a sign-out from here on is noticed.
    let session = STREAMS.session();
    let user = signed_in(app)?;
    let url = link_for(&params, &user, false).await?;
    let (id, total) = open(
        &STREAMS,
        session,
        &upstream(),
        &user,
        url,
        params,
        content_type,
    )
    .await?;
    let origin = if cfg!(windows) {
        format!("http://{SCHEME}.localhost")
    } else {
        format!("{SCHEME}://localhost")
    };
    Ok(StreamInfo {
        ok: true,
        url: Some(format!("{origin}/{id}")),
        stream_id: Some(id),
        content_type: Some(content_type.to_string()),
        size: Some(total),
        ..Default::default()
    })
}

#[tauri::command]
pub async fn prepare_stream(
    handle: AppHandle,
    params: DownloadParams,
    name: String,
) -> Result<StreamInfo, String> {
    Ok(prepare(&handle, params, &name)
        .await
        .unwrap_or_else(|e| StreamInfo {
            error_code: Some(e.code),
            error_message: Some(e.message),
            ..Default::default()
        }))
}

/// Why the player's last request failed. `None` when TeraBox was not the
/// problem, so ask before releasing the stream.
#[tauri::command]
pub fn stream_error(stream_id: String) -> Option<StreamError> {
    let stream = STREAMS.get(&stream_id, Instant::now())?;
    let problem = stream.problem.lock().unwrap().clone();
    problem.map(|(_, error)| error)
}

#[tauri::command]
pub fn release_stream(stream_id: String) {
    STREAMS.remove(&stream_id);
}

/// Forgets every stream, for sign-out or a new sign-in.
pub fn release_all() {
    STREAMS.clear();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::SocketAddr;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    const HOST: &str = "dm.terabox.com";
    const OTHER_HOST: &str = "cdn.example.com";

    #[derive(Clone, Copy)]
    enum Mock {
        Ranges,
        IgnoresRange,
        /// `/old` is refused, everything else serves ranges.
        OldExpired,
        AllRefused,
        /// `/file` redirects to another host.
        Redirects,
    }

    struct Server {
        addr: SocketAddr,
        /// Head of every request, lower case.
        seen: Arc<Mutex<Vec<String>>>,
        client: Client,
    }

    impl Server {
        async fn start(mock: Mock, total: u64) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let seen = Arc::new(Mutex::new(Vec::new()));
            let log = seen.clone();
            tokio::spawn(async move {
                loop {
                    let Ok((mut socket, _)) = listener.accept().await else {
                        break;
                    };
                    let mut head = Vec::new();
                    let mut buffer = [0; 1024];
                    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                        let read = socket.read(&mut buffer).await.unwrap_or(0);
                        if read == 0 {
                            break;
                        }
                        head.extend_from_slice(&buffer[..read]);
                    }
                    let head = String::from_utf8_lossy(&head).to_ascii_lowercase();
                    log.lock().unwrap().push(head.clone());
                    let response = respond(mock, total, addr.port(), &head);
                    let _ = socket.write_all(&response).await;
                    let _ = socket.shutdown().await;
                }
            });
            let client = client_builder()
                .no_proxy()
                .resolve(HOST, addr)
                .resolve(OTHER_HOST, addr)
                .build()
                .unwrap();
            Self { addr, seen, client }
        }

        fn url(&self, path: &str) -> String {
            format!("http://{HOST}:{}{path}", self.addr.port())
        }

        fn stream(&self, path: &str, total: u64) -> Stream {
            let params = serde_json::from_str(
                r#"{"shareid":1,"uk":2,"sign":"s","timestamp":3,"fs_id":"4"}"#,
            )
            .unwrap();
            let link = tokio::sync::Mutex::new(Link {
                url: self.url(path),
                total,
                failed: None,
            });
            Stream {
                params,
                content_type: "video/mp4",
                link,
                problem: Mutex::new(None),
            }
        }

        fn hits(&self) -> usize {
            self.seen.lock().unwrap().len()
        }
    }

    fn byte(position: u64) -> u8 {
        (position % 251) as u8
    }

    fn respond(mock: Mock, total: u64, port: u16, head: &str) -> Vec<u8> {
        let path = head.split_whitespace().nth(1).unwrap_or_default();
        let simple = |line: &str| {
            format!("HTTP/1.1 {line}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .into_bytes()
        };
        match mock {
            Mock::IgnoresRange => return simple("200 OK"),
            Mock::AllRefused => return simple("403 Forbidden"),
            Mock::OldExpired if path == "/old" => return simple("403 Forbidden"),
            Mock::Redirects if path == "/file" => {
                return simple(&format!(
                    "302 Found\r\nLocation: http://{OTHER_HOST}:{port}/moved"
                ))
            }
            _ => {}
        }
        let range = head
            .lines()
            .find_map(|l| l.strip_prefix("range: bytes="))
            .and_then(|r| r.trim().split_once('-'))
            .unwrap();
        let first: u64 = range.0.parse().unwrap();
        let last: u64 = range.1.parse::<u64>().unwrap().min(total - 1);
        let mut response = format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {first}-{last}/{total}\r\n\
             Content-Length: {}\r\nConnection: close\r\n\r\n",
            last - first + 1
        )
        .into_bytes();
        response.extend((first..=last).map(byte));
        response
    }

    fn jar() -> auth::CookieJar {
        let mut jar = auth::CookieJar::default();
        jar.set("ndus", "secret", "terabox.com");
        jar
    }

    fn signed() -> Result<auth::CookieJar, StreamError> {
        Ok(jar())
    }

    /// Cookies as the real jar would give them if the mock spoke https.
    fn mock_header(jar: &auth::CookieJar, url: &Url) -> Option<String> {
        let mut secure = url.clone();
        secure.set_scheme("https").unwrap();
        jar.header_for(&secure)
    }

    fn mock(server: &Server) -> Upstream<'_> {
        Upstream {
            client: &server.client,
            header: mock_header,
            https_only: false,
        }
    }

    async fn ask(
        server: &Server,
        stream: &Stream,
        renewed: &Mutex<u32>,
        range: Option<&str>,
    ) -> http::Response<Vec<u8>> {
        let renew = || async {
            *renewed.lock().unwrap() += 1;
            Ok(server.url("/new"))
        };
        let permits = Semaphore::new(1);
        serve(mock(server), &permits, stream, &signed, renew, "GET", range).await
    }

    fn header<'a>(response: &'a http::Response<Vec<u8>>, name: &str) -> &'a str {
        response.headers()[name].to_str().unwrap()
    }

    async fn expect_part(total: u64, range: &str, first: u64, last: u64) {
        let server = Server::start(Mock::Ranges, total).await;
        let stream = server.stream("/file", total);
        let response = ask(&server, &stream, &Mutex::new(0), Some(range)).await;
        assert_eq!(response.status(), 206);
        assert_eq!(
            header(&response, "content-range"),
            format!("bytes {first}-{last}/{total}")
        );
        assert_eq!(
            header(&response, "content-length"),
            (last - first + 1).to_string()
        );
        assert_eq!(header(&response, "accept-ranges"), "bytes");
        assert_eq!(header(&response, "content-type"), "video/mp4");
        assert_eq!(
            *response.body(),
            (first..=last).map(byte).collect::<Vec<_>>()
        );
    }

    #[tokio::test]
    async fn first_range_is_cut_to_one_chunk() {
        expect_part(CHUNK + 10, "bytes=0-", 0, CHUNK - 1).await;
    }

    #[tokio::test]
    async fn middle_range_seeks() {
        expect_part(1000, "bytes=100-199", 100, 199).await;
    }

    #[tokio::test]
    async fn end_of_file() {
        expect_part(1000, "bytes=990-", 990, 999).await;
        expect_part(1000, "bytes=-10", 990, 999).await;
        expect_part(1000, "bytes=990-5000", 990, 999).await;
    }

    #[tokio::test]
    async fn bad_ranges_get_416_without_asking_terabox() {
        let server = Server::start(Mock::Ranges, 1000).await;
        let stream = server.stream("/file", 1000);
        for bad in [
            "bytes=1000-",
            "bytes=5-2",
            "bytes=0-1,3-4",
            "items=0-1",
            "bytes=-0",
            "bytes=a-",
        ] {
            let response = ask(&server, &stream, &Mutex::new(0), Some(bad)).await;
            assert_eq!(response.status(), 416, "{bad}");
            assert_eq!(header(&response, "content-range"), "bytes */1000");
        }
        assert_eq!(server.hits(), 0);
    }

    #[tokio::test]
    async fn head_reports_the_size_only() {
        let server = Server::start(Mock::Ranges, 1000).await;
        let renew = || async { Ok(String::new()) };
        let stream = server.stream("/file", 1000);
        let permits = Semaphore::new(0);
        let response = serve(
            mock(&server),
            &permits,
            &stream,
            &signed,
            renew,
            "HEAD",
            None,
        )
        .await;
        assert_eq!(response.status(), 200);
        assert_eq!(header(&response, "content-length"), "1000");
        assert!(response.body().is_empty());
        assert_eq!(server.hits(), 0);
    }

    #[tokio::test]
    async fn server_ignoring_range_is_an_error() {
        let server = Server::start(Mock::IgnoresRange, 1000).await;
        let url = server.url("/file");
        let result = mock(&server).read_range(&jar(), &url, 0, 0).await;
        assert!(matches!(result, Err(Failure::Other(e)) if e.code == "no_range"));
        let stream = server.stream("/file", 1000);
        let response = ask(&server, &stream, &Mutex::new(0), Some("bytes=0-")).await;
        assert_eq!(response.status(), 502);
        assert!(response.body().is_empty());
    }

    #[tokio::test]
    async fn expired_link_is_renewed_once() {
        let server = Server::start(Mock::OldExpired, 1000).await;
        let stream = server.stream("/old", 1000);
        let renewed = Mutex::new(0);
        for _ in 0..2 {
            let response = ask(&server, &stream, &renewed, Some("bytes=0-9")).await;
            assert_eq!(response.status(), 206);
        }
        assert_eq!(*renewed.lock().unwrap(), 1);
        assert_eq!(server.hits(), 3);

        let server = Server::start(Mock::AllRefused, 1000).await;
        let stream = server.stream("/old", 1000);
        let renewed = Mutex::new(0);
        let response = ask(&server, &stream, &renewed, Some("bytes=0-9")).await;
        assert_eq!(response.status(), 502);
        assert_eq!(*renewed.lock().unwrap(), 1);
        assert_eq!(server.hits(), 2);
    }

    #[tokio::test]
    async fn cookie_is_not_sent_to_another_host() {
        let server = Server::start(Mock::Redirects, 1000).await;
        let stream = server.stream("/file", 1000);
        let response = ask(&server, &stream, &Mutex::new(0), Some("bytes=0-9")).await;
        assert_eq!(response.status(), 206);
        let seen = server.seen.lock().unwrap();
        assert!(seen[0].contains("cookie: ndus=secret"));
        assert!(seen[1].contains(OTHER_HOST));
        assert!(!seen[1].contains("cookie:"));
    }

    #[tokio::test]
    async fn the_app_only_follows_https() {
        let server = Server::start(Mock::Ranges, 1000).await;
        let upstream = Upstream {
            client: &server.client,
            header: mock_header,
            https_only: true,
        };
        assert!(upstream
            .read_range(&jar(), &server.url("/file"), 0, 0)
            .await
            .is_err());
        assert_eq!(server.hits(), 0);
    }

    #[tokio::test]
    async fn unknown_released_and_idle_ids_are_gone() {
        let server = Server::start(Mock::Ranges, 1000).await;
        let store = Store::default();
        let now = Instant::now();
        assert!(store.get("nope", now).is_none());

        let add = |now| store.insert(server.stream("/file", 1000), 0, now).unwrap();
        let id = add(now);
        assert!(store.get(&id, now).is_some());
        assert!(store.get(&id, now + IDLE_TTL).is_none());

        let id = add(now);
        store.remove(&id);
        assert!(store.get(&id, now).is_none());

        let ids: Vec<String> = (0..=MAX_STREAMS as u64)
            .map(|i| add(now + Duration::from_secs(i)))
            .collect();
        assert!(store.get(&ids[0], now + IDLE_TTL / 2).is_none());
        assert!(store.get(&ids[MAX_STREAMS], now + IDLE_TTL / 2).is_some());
    }

    #[tokio::test]
    async fn another_video_plays_during_a_renewal() {
        let server = Server::start(Mock::OldExpired, 1000).await;
        let expired = server.stream("/old", 1000);
        let other = server.stream("/file", 1000);
        // One slot: a request holding it while it waits would block the other video.
        let permits = Semaphore::new(1);
        let renewing = tokio::sync::Notify::new();
        let finish = tokio::sync::Notify::new();
        let slow = || async {
            renewing.notify_one();
            finish.notified().await;
            Ok(server.url("/new"))
        };
        let unused = || async { Ok(String::new()) };
        let get = Some("bytes=0-9");

        let first = serve(mock(&server), &permits, &expired, &signed, slow, "GET", get);
        let unneeded = Mutex::new(0);
        let queued = ask(&server, &expired, &unneeded, get);
        let third = async {
            renewing.notified().await;
            tokio::time::sleep(Duration::from_millis(50)).await;
            let response =
                serve(mock(&server), &permits, &other, &signed, unused, "GET", get).await;
            finish.notify_one();
            response
        };
        let all = async { tokio::join!(first, queued, third) };
        let (first, queued, third) = tokio::time::timeout(Duration::from_secs(10), all)
            .await
            .expect("the other video was blocked");
        assert_eq!(third.status(), 206);
        assert_eq!(first.status(), 206);
        assert_eq!(queued.status(), 206);
    }

    #[tokio::test]
    async fn queued_request_stops_after_release() {
        let server = Server::start(Mock::Ranges, 1000).await;
        let store = Store::default();
        let id = store
            .insert(server.stream("/file", 1000), 0, Instant::now())
            .unwrap();
        let stream = store.get(&id, Instant::now()).unwrap();
        let permits = Semaphore::new(1);
        let busy = permits.acquire().await.unwrap();
        let cookie_reads = Mutex::new(0);
        let session = || {
            store
                .get(&id, Instant::now())
                .ok_or_else(|| StreamError::new("invalid_url", "closed"))?;
            *cookie_reads.lock().unwrap() += 1;
            signed()
        };
        let renew = || async { Ok(String::new()) };

        let queued = serve(
            mock(&server),
            &permits,
            &stream,
            &session,
            renew,
            "GET",
            None,
        );
        let release = async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            store.clear();
            drop(busy);
        };
        let (response, ()) = tokio::join!(queued, release);
        assert_eq!(response.status(), 404);
        assert_eq!(*cookie_reads.lock().unwrap(), 0);
        assert_eq!(server.hits(), 0);
    }

    #[tokio::test]
    async fn a_failed_renewal_is_not_retried_at_once() {
        let server = Server::start(Mock::AllRefused, 1000).await;
        let stream = server.stream("/old", 1000);
        let permits = Semaphore::new(1);
        let renewals = Mutex::new(0);
        let get = || {
            let renew = || async {
                *renewals.lock().unwrap() += 1;
                Err(StreamError::new("expired", "gone"))
            };
            serve(
                mock(&server),
                &permits,
                &stream,
                &signed,
                renew,
                "GET",
                None,
            )
        };
        assert_eq!(get().await.status(), 410);
        assert_eq!(get().await.status(), 410);
        assert_eq!(*renewals.lock().unwrap(), 1);

        let long_ago = Instant::now().checked_sub(RENEW_PAUSE).unwrap();
        stream.link.lock().await.failed.as_mut().unwrap().0 = long_ago;
        get().await;
        assert_eq!(*renewals.lock().unwrap(), 2);
    }

    #[tokio::test]
    async fn a_request_has_a_total_time_limit() {
        let server = Server::start(Mock::Ranges, 1000).await;
        let stream = server.stream("/file", 1000);
        let permits = Semaphore::new(0);
        let renew = || async { Ok(String::new()) };
        let waiting = serve(
            mock(&server),
            &permits,
            &stream,
            &signed,
            renew,
            "GET",
            None,
        );
        let response = within(Duration::from_millis(50), &stream, waiting).await;
        assert_eq!(response.status(), 502);
        assert_eq!(problem(&stream).unwrap(), "network");
    }

    fn problem(stream: &Stream) -> Option<String> {
        stream
            .problem
            .lock()
            .unwrap()
            .as_ref()
            .map(|(_, e)| e.code.clone())
    }

    #[tokio::test]
    async fn a_failed_request_keeps_its_reason() {
        let server = Server::start(Mock::AllRefused, 1000).await;
        let stream = server.stream("/old", 1000);
        let response = ask(&server, &stream, &Mutex::new(0), Some("bytes=0-9")).await;
        assert_eq!(response.status(), 502);
        assert_eq!(problem(&stream).unwrap(), "busy");

        let server = Server::start(Mock::Ranges, 1000).await;
        stream.link.lock().await.url = server.url("/file");
        let response = ask(&server, &stream, &Mutex::new(0), Some("bytes=0-9")).await;
        assert_eq!(response.status(), 206);
        assert_eq!(problem(&stream), None);
    }

    #[tokio::test]
    async fn an_older_request_does_not_erase_a_newer_failure() {
        let server = Server::start(Mock::Ranges, 1000).await;
        let stream = server.stream("/file", 1000);
        let other = server.stream("/file", 1000);
        let permits = Semaphore::new(0);
        let none = Semaphore::new(0);
        let renew = || async { Ok(String::new()) };
        let get = Some("bytes=0-9");

        let older = serve(mock(&server), &permits, &stream, &signed, renew, "GET", get);
        let newer = async {
            let waiting = serve(mock(&server), &none, &stream, &signed, renew, "GET", get);
            let response = within(Duration::from_millis(50), &stream, waiting).await;
            permits.add_permits(1);
            response
        };
        let (older, newer) = tokio::join!(older, newer);
        assert_eq!(older.status(), 206);
        assert_eq!(newer.status(), 502);
        assert_eq!(problem(&stream).unwrap(), "network");
        assert_eq!(problem(&other), None);

        ask(&server, &other, &Mutex::new(0), get).await;
        assert_eq!(problem(&stream).unwrap(), "network");

        ask(&server, &stream, &Mutex::new(0), get).await;
        assert_eq!(problem(&stream), None);
    }

    #[tokio::test]
    async fn a_prepare_that_outlives_the_sign_in_is_not_kept() {
        let server = Server::start(Mock::Ranges, 1000).await;
        let store = Store::default();
        let params = server.stream("/file", 1000).params.clone();
        let prepare = |session| {
            let url = server.url("/file");
            let (store, server, params) = (&store, &server, params.clone());
            async move {
                let upstream = mock(server);
                open(store, session, &upstream, &jar(), url, params, "video/mp4").await
            }
        };

        let before = store.session();
        store.clear();
        let error = prepare(before).await.unwrap_err();
        assert_eq!(error.code, "login_required");
        assert!(store.0.lock().unwrap().by_id.is_empty());

        let (id, total) = prepare(store.session()).await.unwrap();
        assert_eq!(total, 1000);
        assert!(store.get(&id, Instant::now()).is_some());
    }

    #[tokio::test]
    async fn every_reply_forbids_sniffing() {
        let server = Server::start(Mock::Ranges, 1000).await;
        let stream = server.stream("/file", 1000);
        for (range, status) in [("bytes=0-9", 206), ("bytes=5-2", 416)] {
            let response = ask(&server, &stream, &Mutex::new(0), Some(range)).await;
            assert_eq!(response.status(), status);
            assert_eq!(header(&response, "x-content-type-options"), "nosniff");
        }
        assert_eq!(header(&empty(404), "x-content-type-options"), "nosniff");
    }

    #[test]
    fn only_playable_formats() {
        assert_eq!(content_type("a.MOV"), Some("video/mp4"));
        assert_eq!(content_type("a.webm"), Some("video/webm"));
        assert_eq!(content_type("a.avi"), None);
        assert_eq!(content_type("mp4"), None);
    }
}
