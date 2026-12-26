//! Talks to TeraBox's own web API, signed in with the user's session when there is one.
//! Never print responses, links or cookies from this module.

use crate::terabox::auth::{is_terabox_host, CookieJar};
use crate::terabox::types::*;
use regex::Regex;
use reqwest::{header, redirect::Policy, Client, RequestBuilder, Response, Url};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

const BASE_URL: &str = "https://www.terabox.com";
pub(super) const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const COMMON_QUERY: [(&str, &str); 4] = [
    ("app_id", "250528"),
    ("web", "1"),
    ("channel", "dubox"),
    ("clienttype", "0"),
];
const PAGE_SIZE: usize = 100;
// Listed links are signed and expire, so they are only reused briefly.
const LINK_TTL: Duration = Duration::from_secs(300);
// Large files can take over a minute before TeraBox sends the first byte.
const FIRST_BYTE_TIMEOUT: Duration = Duration::from_secs(120);
// Upper bound for getting one download link, all attempts together.
const LINK_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_ERROR_BODY: usize = 4096;
// Safety stops so a broken or hostile share cannot loop forever.
const MAX_FILES: usize = 20_000;
const MAX_FOLDERS: usize = 1_000;

static SHORTURL_SURL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[?&]surl=([^&#]+)").unwrap());
static SHORTURL_PATH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"/s/([^/?&#]+)").unwrap());
static SHORTURL_DIRECT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[a-zA-Z0-9_-]{10,40}$").unwrap());
static SHORTURL_KEY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[a-zA-Z0-9_-]{5,64}$").unwrap());
static JS_TOKEN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"fn%28%22([0-9A-Fa-f]+)%22%29").unwrap());

#[derive(Debug)]
struct ShareError {
    code: &'static str,
    message: String,
}

impl ShareError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }

    /// TeraBox answered, but refused or sent something unusable.
    fn busy(message: impl Into<String>) -> Self {
        Self::new("busy", message)
    }
}

impl From<reqwest::Error> for ShareError {
    fn from(e: reqwest::Error) -> Self {
        // The URL carries tokens, so it is dropped from the message.
        let code = reqwest_code(&e);
        Self::new(code, format!("Could not reach TeraBox: {}", e.without_url()))
    }
}

/// A builder error means TeraBox gave an address that cannot be requested.
/// Anything else is the connection failing or timing out.
pub(super) fn reqwest_code(error: &reqwest::Error) -> &'static str {
    if error.is_builder() {
        "busy"
    } else {
        "network"
    }
}

#[derive(Clone, Default)]
struct Session {
    cookies: CookieJar,
    js_token: String,
    /// Extra key TeraBox wants for this share (set after a password, among others).
    sekey: Option<String>,
    /// The host TeraBox sent us to. It can differ per account.
    base: String,
    /// The signed-in cookie this session was opened with.
    owner: Option<String>,
}

impl Session {
    fn absorb(&mut self, response: &Response) {
        let Some(host) = response.url().host_str() else { return };
        for value in response.headers().get_all(header::SET_COOKIE) {
            let Ok(value) = value.to_str() else { continue };
            let mut parts = value.split(';');
            let Some((name, value)) = parts.next().and_then(|p| p.split_once('=')) else {
                continue;
            };
            // A server may only widen a cookie to a parent of its own host.
            let domain = parts
                .filter_map(|p| p.split_once('='))
                .find(|(k, _)| k.trim().eq_ignore_ascii_case("domain"))
                .map(|(_, d)| d.trim().trim_start_matches('.'))
                .filter(|d| host == *d || host.ends_with(&format!(".{}", d)))
                .unwrap_or(host);
            self.cookies.set(name.trim(), value.trim(), domain);
        }
    }
}

#[derive(Clone)]
struct FileRef {
    /// Folder to list to find the file again, `None` for the share root.
    dir: Option<String>,
    link: Option<String>,
    listed: Instant,
}

impl FileRef {
    fn new(entry: &Value, dir: Option<&str>) -> Self {
        Self {
            dir: dir.map(str::to_string),
            link: entry["dlink"].as_str().filter(|l| !l.is_empty()).map(str::to_string),
            listed: Instant::now(),
        }
    }

    fn fresh_link(&self) -> Option<String> {
        self.link.clone().filter(|_| self.listed.elapsed() < LINK_TTL)
    }
}

#[derive(Clone)]
struct Share {
    key: String,
    session: Session,
    files: HashMap<String, FileRef>,
}

struct Opened {
    id: (i64, i64),
    info: Value,
    title: Option<String>,
    list: Vec<TeraboxFileInfo>,
    share: Share,
}

pub struct TeraboxApi {
    client: Client,
    /// Opened shares, keyed by (shareid, uk), reused for download links.
    shares: Mutex<HashMap<(i64, i64), Share>>,
    /// Download addresses handed to the UI, and whether each needs the cookie.
    prepared: Mutex<HashMap<String, bool>>,
    /// Lets files that start together share one new session and listing.
    refresh: tokio::sync::Mutex<()>,
}

impl Default for TeraboxApi {
    fn default() -> Self {
        Self::new()
    }
}

impl TeraboxApi {
    pub fn new() -> Self {
        let client = Client::builder()
            .timeout(Duration::from_secs(30))
            .user_agent(USER_AGENT)
            .gzip(true)
            .deflate(true)
            // Redirects are followed by hand so cookies are kept and hosts checked.
            .redirect(Policy::none())
            .build()
            .expect("Failed to create HTTP client");

        Self {
            client,
            shares: Mutex::new(HashMap::new()),
            prepared: Mutex::new(HashMap::new()),
            refresh: tokio::sync::Mutex::new(()),
        }
    }

    pub fn extract_shorturl(url: &str) -> Option<String> {
        let url = url.trim();
        for pattern in [&*SHORTURL_SURL, &*SHORTURL_PATH] {
            if let Some(m) = pattern.captures(url).and_then(|c| c.get(1)) {
                return Some(m.as_str().to_string());
            }
        }
        SHORTURL_DIRECT.is_match(url).then(|| url.to_string())
    }

    /// The share key without the leading "1" that `/s/1xxxx` links carry.
    fn share_key(url: &str) -> Option<String> {
        let shorturl = Self::extract_shorturl(url)?;
        let key = if SHORTURL_SURL.is_match(url) {
            shorturl
        } else {
            shorturl.strip_prefix('1').unwrap_or(&shorturl).to_string()
        };
        SHORTURL_KEY.is_match(&key).then_some(key)
    }

    pub async fn get_info(
        &self,
        url: &str,
        password: Option<&str>,
        user: Option<&CookieJar>,
    ) -> TeraboxInfo {
        let password = password.filter(|p| !p.is_empty());
        let mut result = self.fetch_info(url, password, user).await;
        // A stale sign-in must not stop a listing that works without one.
        if user.is_some() && matches!(&result, Err(e) if e.code == "login_required") {
            result = self.fetch_info(url, password, None).await;
        }
        result.unwrap_or_else(|e| TeraboxInfo {
            ok: false,
            error_code: Some(e.code.to_string()),
            error_message: Some(e.message),
            ..Default::default()
        })
    }

    pub async fn get_download_link(
        &self,
        params: DownloadParams,
        user: Option<&CookieJar>,
    ) -> DownloadLink {
        let result = match user {
            Some(user) => {
                tokio::time::timeout(LINK_TIMEOUT, self.fetch_download_link(&params, user))
                    .await
                    .unwrap_or_else(|_| {
                        Err(ShareError::new(
                            "network",
                            "TeraBox took more than 3 minutes to give the download link, try again",
                        ))
                    })
            }
            None => Err(login_required()),
        };
        match result {
            Ok(link) => DownloadLink {
                ok: true,
                download_link: Some(link),
                error_code: None,
                error_message: None,
            },
            Err(e) => DownloadLink {
                ok: false,
                download_link: None,
                error_code: Some(e.code.to_string()),
                error_message: Some(e.message),
            },
        }
    }

    /// Extra request headers aria2 needs for this address. TeraBox addresses
    /// require a session, and only those found to need it get the cookie.
    pub fn download_headers(
        &self,
        url: &str,
        user: Option<&CookieJar>,
    ) -> Result<Option<Vec<String>>, &'static str> {
        let needs_cookie = self.prepared.lock().unwrap().get(url).copied();
        let parsed = Url::parse(url).map_err(|_| "invalid_url")?;
        if needs_cookie.is_none() && !is_terabox_host(parsed.host_str()) {
            return Ok(None);
        }
        let user = user.ok_or("login_required")?;
        Ok(match needs_cookie {
            Some(true) => user
                .header_for(&parsed)
                .map(|cookie| vec![format!("Cookie: {}", cookie)]),
            _ => None,
        })
    }

    /// Drops everything tied to the signed-in account.
    pub fn forget_sessions(&self) {
        self.shares.lock().unwrap().clear();
        self.prepared.lock().unwrap().clear();
    }

    async fn send(
        &self,
        session: &mut Session,
        request: RequestBuilder,
    ) -> Result<Response, ShareError> {
        let mut request = request.header(header::ACCEPT_LANGUAGE, "en-US,en;q=0.9");
        let (client, built) = request.build_split();
        let mut built = built?;
        if let Some(cookie) = session.cookies.header_for(built.url()) {
            built.headers_mut().insert(header::COOKIE, cookie_value(&cookie)?);
        }
        request = RequestBuilder::from_parts(client, built);
        let response = request.send().await?;
        session.absorb(&response);
        Ok(response)
    }

    /// Opens the share page to get cookies and the `jsToken` the API asks for.
    async fn open_session(
        &self,
        key: Option<&str>,
        user: Option<&CookieJar>,
    ) -> Result<Session, ShareError> {
        let mut session = Session {
            cookies: user.cloned().unwrap_or_default(),
            owner: user.and_then(|u| u.session_value()).map(str::to_string),
            ..Default::default()
        };
        let mut url = match key {
            Some(key) => format!("{}/sharing/link?surl={}", BASE_URL, key),
            None => format!("{}/", BASE_URL),
        };

        for _ in 0..6 {
            let request = self.client.get(&url);
            let response = self.send(&mut session, request).await?;

            if response.status().is_redirection() {
                let next = response
                    .headers()
                    .get(header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|location| response.url().join(location).ok())
                    .filter(|next| next.scheme() == "https" && is_terabox_host(next.host_str()))
                    .ok_or_else(|| ShareError::busy("Unexpected redirect from TeraBox"))?;
                url = next.to_string();
                continue;
            }

            let page = response.text().await?;
            session.js_token = JS_TOKEN
                .captures(&page)
                .and_then(|c| c.get(1))
                .map(|m| m.as_str().to_string())
                .ok_or_else(|| ShareError::busy("TeraBox did not give a session token"))?;
            let url = Url::parse(&url)
                .map_err(|_| ShareError::busy("Unexpected redirect from TeraBox"))?;
            session.base = url.origin().ascii_serialization();
            return Ok(session);
        }

        Err(ShareError::busy("Too many redirects from TeraBox"))
    }

    async fn json(
        &self,
        session: &mut Session,
        request: RequestBuilder,
    ) -> Result<Value, ShareError> {
        let request = request
            .query(&COMMON_QUERY)
            .header(header::REFERER, session.base.as_str());
        let response = self.send(session, request).await?;
        let status = response.status();
        let body = response.bytes().await?;
        serde_json::from_slice(&body)
            .map_err(|_| ShareError::busy(format!("Unexpected reply from TeraBox ({})", status)))
    }

    async fn fetch_info(
        &self,
        url: &str,
        password: Option<&str>,
        user: Option<&CookieJar>,
    ) -> Result<TeraboxInfo, ShareError> {
        let key = Self::share_key(url)
            .ok_or_else(|| ShareError::new("invalid_url", "This is not a TeraBox share link"))?;

        let Opened { id, info, title, list, share } =
            self.open_share(&key, password, user).await?;
        self.shares.lock().unwrap().insert(id, share);

        Ok(TeraboxInfo {
            ok: true,
            shareid: id.0,
            uk: id.1,
            sign: info["sign"].as_str().unwrap_or_default().to_string(),
            timestamp: int(&info["timestamp"]).unwrap_or(0),
            list,
            title,
            share_key: key,
            error_code: None,
            error_message: None,
        })
    }

    /// Opens a share and lists all of it. The caller decides whether to keep it.
    async fn open_share(
        &self,
        key: &str,
        password: Option<&str>,
        user: Option<&CookieJar>,
    ) -> Result<Opened, ShareError> {
        let mut attempt = 0;
        let (mut session, info) = loop {
            let mut session = self.open_session(Some(key), user).await?;
            if let Some(password) = password {
                self.verify_password(&mut session, key, password).await?;
            }
            let request = self
                .client
                .get(format!("{}/api/shorturlinfo", session.base))
                .query(&[
                    ("shorturl", format!("1{}", key)),
                    ("root", "1".to_string()),
                    ("jsToken", session.js_token.clone()),
                ]);
            let info = self.json(&mut session, request).await?;
            match errno(&info) {
                0 => break (session, info),
                code if attempt == 0 && is_token_error(code) => attempt += 1,
                code => return Err(share_error(code, password.is_some())),
            }
        };

        let shareid = int(&info["shareid"]).or_else(|| int(&info["share_id"]));
        let (Some(shareid), Some(uk)) = (shareid, int(&info["uk"])) else {
            return Err(ShareError::busy("TeraBox reply is missing the share id"));
        };
        if let Some(randsk) = info["randsk"].as_str().filter(|s| !s.is_empty()) {
            session.sekey = Some(url_decode(randsk));
        }

        let (title, list, files) = self.list_files(&mut session, key).await?;
        let share = Share { key: key.to_string(), session, files };
        Ok(Opened { id: (shareid, uk), info, title, list, share })
    }

    /// Stores the unlock cookie when the password is accepted. A rejection is not
    /// final here: shares without a password also reject, so the listing decides.
    async fn verify_password(
        &self,
        session: &mut Session,
        key: &str,
        password: &str,
    ) -> Result<(), ShareError> {
        let request = self
            .client
            .post(format!("{}/share/verify", session.base))
            .query(&[("surl", key), ("jsToken", session.js_token.as_str())])
            .form(&[("pwd", password), ("vcode", ""), ("vcode_str", "")]);
        let reply = self.json(session, request).await?;
        // A captcha here would otherwise show up later as a wrong password.
        if errno(&reply) == -62 {
            return Err(share_error(-62, true));
        }
        if errno(&reply) == 0 {
            if let Some(randsk) = reply["randsk"].as_str().filter(|s| !s.is_empty()) {
                let host = Url::parse(&session.base).ok();
                let host = host.as_ref().and_then(Url::host_str).unwrap_or_default();
                session.cookies.set("BDCLND", randsk, host);
                session.sekey = Some(url_decode(randsk));
            }
        }
        Ok(())
    }

    /// Lists every file of the share, walking sub-folders and all pages.
    async fn list_files(
        &self,
        session: &mut Session,
        key: &str,
    ) -> Result<(Option<String>, Vec<TeraboxFileInfo>, HashMap<String, FileRef>), ShareError> {
        let mut root = self.list_folder(session, key, None).await?;
        let mut title = None;
        let mut current: Option<String> = None;
        let mut folders: Vec<(String, String)> = Vec::new();

        // A share that is one folder: show its content, named after that folder.
        if root.len() == 1 && is_folder(&root[0]) {
            title = root[0]["server_filename"].as_str().map(str::to_string);
            let dir = root[0]["path"].as_str().unwrap_or_default().to_string();
            root = self.list_folder(session, key, Some(&dir)).await?;
            current = Some(dir);
        } else if let Some(first) = root.first() {
            title = if root.len() == 1 {
                first["server_filename"].as_str().map(str::to_string)
            } else {
                first["path"].as_str().and_then(parent_name)
            };
        }

        let mut files = Vec::new();
        let mut refs = HashMap::new();
        let mut visited = 0;
        let mut entries = root;
        let mut prefix = String::new();

        loop {
            for entry in &entries {
                let name = entry["server_filename"].as_str().unwrap_or_default();
                if is_folder(entry) {
                    if let Some(dir) = entry["path"].as_str() {
                        folders.push((dir.to_string(), join_folder(&prefix, name)));
                    }
                } else if files.len() < MAX_FILES {
                    files.push(to_file(entry, &prefix));
                    refs.insert(text(&entry["fs_id"]), FileRef::new(entry, current.as_deref()));
                }
            }

            let Some((dir, next_prefix)) = folders.pop() else { break };
            visited += 1;
            if visited > MAX_FOLDERS || files.len() >= MAX_FILES {
                return Err(ShareError::new("too_large", "This share is too large to list"));
            }
            prefix = next_prefix;
            entries = self.list_folder(session, key, Some(&dir)).await?;
            current = Some(dir);
        }

        Ok((title, files, refs))
    }

    async fn list_folder(
        &self,
        session: &mut Session,
        key: &str,
        dir: Option<&str>,
    ) -> Result<Vec<Value>, ShareError> {
        let mut entries = Vec::new();
        let mut seen = HashSet::new();

        for page in 1.. {
            let mut request = self
                .client
                .get(format!("{}/share/list", session.base))
                .query(&[
                    ("shorturl", key),
                    ("jsToken", session.js_token.as_str()),
                    ("order", "name"),
                    ("desc", "0"),
                ])
                .query(&[("page", page), ("num", PAGE_SIZE)]);
            request = match dir {
                Some(dir) => request.query(&[("dir", dir)]),
                None => request.query(&[("root", "1")]),
            };

            let reply = self.json(session, request).await?;
            let code = errno(&reply);
            if code != 0 {
                return Err(share_error(code, session.sekey.is_some()));
            }

            let batch = reply["list"].as_array().cloned().unwrap_or_default();
            let full_page = batch.len() >= PAGE_SIZE;
            let before = entries.len();
            for entry in batch {
                if seen.insert(text(&entry["fs_id"])) {
                    entries.push(entry);
                }
            }
            if !full_page || entries.len() == before || entries.len() >= MAX_FILES {
                break;
            }
        }

        Ok(entries)
    }

    async fn fetch_download_link(
        &self,
        params: &DownloadParams,
        user: &CookieJar,
    ) -> Result<String, ShareError> {
        if params.fs_id.is_empty() || !params.fs_id.chars().all(|c| c.is_ascii_digit()) {
            return Err(ShareError::new("invalid_url", "Unknown file id"));
        }

        let (listed, session) = {
            let _one_at_a_time = self.refresh.lock().await;
            match self.usable_share(params, user).await {
                Ok(Some(mut share)) => {
                    let listed = self.listed_link(&mut share, &params.fs_id).await;
                    let id = (params.shareid, params.uk);
                    self.shares.lock().unwrap().insert(id, share.clone());
                    (Some(listed), Some(share.session))
                }
                Ok(None) => (None, None),
                Err(e) => (Some(Err(e)), None),
            }
        };

        // First the link from the file list, which is known to play when signed in.
        let first = match listed {
            Some(Ok(link)) => match self.resolve(&link, user).await {
                Ok(url) => return Ok(url),
                Err(e) => Some(e),
            },
            Some(Err(e)) => Some(e),
            None => None,
        };

        let second = async {
            let mut session = match session {
                Some(session) => session,
                None => self.open_session(None, Some(user)).await?,
            };
            let link = self.share_download(&mut session, params).await?;
            self.resolve(&link, user).await
        }
        .await;
        second.map_err(|e| first.unwrap_or(e))
    }

    /// The cached share, opened again if needed for this sign-in. `None` when
    /// nothing is cached and the request has no share key (an old queue entry).
    async fn usable_share(
        &self,
        params: &DownloadParams,
        user: &CookieJar,
    ) -> Result<Option<Share>, ShareError> {
        let id = (params.shareid, params.uk);
        let cached = self.shares.lock().unwrap().get(&id).cloned();
        let Some(mut share) = cached else {
            let Some(key) = params.share_key.as_deref() else {
                return Ok(None);
            };
            let unknown = || ShareError::new("invalid_url", "Unknown share, open the link again");
            if !SHORTURL_KEY.is_match(key) {
                return Err(unknown());
            }
            // The password is never kept, so a locked share has to be opened again.
            let opened = self
                .open_share(key, None, Some(user))
                .await
                .map_err(|e| match e.code {
                    "wrong_password" => share_error(-9, false),
                    _ => e,
                })?;
            if opened.id != id {
                return Err(unknown());
            }
            return Ok(Some(opened.share));
        };

        // Signed in (again) since the share was opened: start a new session.
        if share.session.owner.as_deref() != user.session_value() {
            let mut session = self.open_session(Some(&share.key), Some(user)).await?;
            if let Some(sekey) = share.session.sekey.take() {
                let host = Url::parse(&session.base).ok();
                let host = host.as_ref().and_then(Url::host_str).unwrap_or_default();
                session
                    .cookies
                    .set("BDCLND", &urlencoding::encode(&sekey), host);
                session.sekey = Some(sekey);
            }
            share.session = session;
            share.files.values_mut().for_each(|f| f.link = None);
        }
        Ok(Some(share))
    }

    /// The file's link from the list, listing its folder again when it is old.
    async fn listed_link(&self, share: &mut Share, fs_id: &str) -> Result<String, ShareError> {
        let file = share
            .files
            .get(fs_id)
            .ok_or_else(|| ShareError::new("invalid_url", "Unknown file id"))?;
        if let Some(link) = file.fresh_link() {
            return Ok(link);
        }

        let dir = file.dir.clone();
        let entries = self
            .list_folder(&mut share.session, &share.key, dir.as_deref())
            .await?;
        for entry in entries.iter().filter(|e| !is_folder(e)) {
            share
                .files
                .insert(text(&entry["fs_id"]), FileRef::new(entry, dir.as_deref()));
        }
        if !entries.iter().any(|e| text(&e["fs_id"]) == fs_id) {
            return Err(ShareError::new("expired", "This file is no longer in the share"));
        }
        share
            .files
            .get(fs_id)
            .and_then(FileRef::fresh_link)
            .ok_or_else(login_required)
    }

    async fn share_download(
        &self,
        session: &mut Session,
        params: &DownloadParams,
    ) -> Result<String, ShareError> {
        let mut form = vec![
            ("product", "share".to_string()),
            ("uk", params.uk.to_string()),
            ("primaryid", params.shareid.to_string()),
            ("fid_list", format!("[{}]", params.fs_id)),
            ("encrypt", "0".to_string()),
        ];
        if let Some(sekey) = &session.sekey {
            form.push(("extra", serde_json::json!({ "sekey": sekey }).to_string()));
        }
        let request = self
            .client
            .post(format!("{}/api/sharedownload", session.base))
            .query(&[
                ("jsToken", session.js_token.clone()),
                ("sign", params.sign.clone()),
                ("timestamp", params.timestamp.to_string()),
            ])
            .form(&form);
        let reply = self.json(session, request).await?;

        let code = errno(&reply);
        if code != 0 {
            return Err(share_error(code, session.sekey.is_some()));
        }
        reply["list"][0]["dlink"]
            .as_str()
            .filter(|l| !l.is_empty())
            .map(str::to_string)
            .ok_or_else(login_required)
    }

    /// Follows the link's redirects here, checking the host before each cookie,
    /// and returns the final address for aria2.
    async fn resolve(&self, link: &str, user: &CookieJar) -> Result<String, ShareError> {
        let unexpected = || ShareError::busy("Unexpected redirect from TeraBox");
        let mut url = Url::parse(link).map_err(|_| unexpected())?;

        for _ in 0..6 {
            let cookie = user.header_for(&url);
            let response = self.first_byte(&url, cookie.as_deref()).await?;
            let status = response.status();
            if status.is_success() {
                // Hand aria2 the cookie only when the address fails without it.
                let needs_cookie = cookie.is_some()
                    && !self
                        .first_byte(&url, None)
                        .await
                        .is_ok_and(|r| r.status().is_success());
                let url = url.to_string();
                self.prepared.lock().unwrap().insert(url.clone(), needs_cookie);
                return Ok(url);
            }
            if status.is_redirection() {
                url = response
                    .headers()
                    .get(header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|location| url.join(location).ok())
                    .filter(|next| next.scheme() == "https")
                    .ok_or_else(unexpected)?;
                continue;
            }
            return Err(match status.as_u16() {
                401 | 403 => refusal_error(&small_body(response).await),
                _ => ShareError::busy(format!("TeraBox refused the file ({})", status)),
            });
        }
        Err(ShareError::busy("Too many redirects from TeraBox"))
    }

    async fn first_byte(&self, url: &Url, cookie: Option<&str>) -> Result<Response, ShareError> {
        let mut request = self
            .client
            .get(url.clone())
            .timeout(FIRST_BYTE_TIMEOUT)
            .header(header::RANGE, "bytes=0-0");
        if let Some(cookie) = cookie {
            request = request.header(header::COOKIE, cookie_value(cookie)?);
        }
        Ok(request.send().await?)
    }
}

/// The start of an error reply. It is only inspected, never logged or shown.
async fn small_body(mut response: Response) -> Vec<u8> {
    let mut body = Vec::new();
    while body.len() < MAX_ERROR_BODY {
        let Ok(Some(chunk)) = response.chunk().await else { break };
        let room = MAX_ERROR_BODY - body.len();
        body.extend_from_slice(&chunk[..chunk.len().min(room)]);
    }
    body
}

/// Why a signed-in request for a file got 401 or 403. Anything not clearly
/// about the file itself is treated as a sign-in problem.
fn refusal_error(body: &[u8]) -> ShareError {
    let reply = serde_json::from_slice::<Value>(body).unwrap_or_default();
    let Some(code) = int(&reply["error_code"]).or_else(|| int(&reply["errno"])) else {
        return login_required();
    };
    let (kind, message) = match code {
        31360 | 31362 => ("busy", "The TeraBox download link expired, try again"),
        31066 => ("expired", "This file is no longer on TeraBox"),
        31034 => ("busy", "TeraBox is limiting downloads, try again later"),
        31326 => ("busy", "TeraBox refused to serve this file"),
        _ => return login_required(),
    };
    ShareError::new(kind, format!("{message} (error {code})"))
}

fn cookie_value(cookie: &str) -> Result<header::HeaderValue, ShareError> {
    let mut value = header::HeaderValue::from_str(cookie)
        .map_err(|_| ShareError::busy("The TeraBox session could not be used"))?;
    value.set_sensitive(true);
    Ok(value)
}

fn login_required() -> ShareError {
    ShareError::new(
        "login_required",
        "TeraBox only lets signed-in accounts download this file",
    )
}

fn share_error(code: i64, has_password: bool) -> ShareError {
    match code {
        -9 | -12 | 400141 if has_password => {
            ShareError::new("wrong_password", "Wrong password for this share")
        }
        -9 | -12 | 400141 => ShareError::new("password_required", "This share needs a password"),
        105 | 140 => ShareError::new(
            "invalid_url",
            format!("This share link does not exist (error {code})"),
        ),
        // -4 is what TeraBox sends for content that was deleted.
        -4 | -21 | -7 | 10 | 117 | 133 | 145 => ShareError::new(
            "expired",
            format!("This share has expired or was removed (error {code})"),
        ),
        -6 | 31045 => login_required(),
        -62 => ShareError::busy("TeraBox is asking for a captcha, try again later (error -62)"),
        _ => ShareError::busy(format!("TeraBox returned error {}", code)),
    }
}

fn is_token_error(code: i64) -> bool {
    matches!(code, 4000020 | 400210 | 460030)
}

fn errno(reply: &Value) -> i64 {
    int(&reply["errno"]).unwrap_or(-1)
}

/// TeraBox sends numbers sometimes as numbers and sometimes as strings.
fn int(value: &Value) -> Option<i64> {
    value.as_i64().or_else(|| value.as_str()?.parse().ok())
}

fn text(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

fn url_decode(value: &str) -> String {
    urlencoding::decode(value)
        .map(|s| s.into_owned())
        .unwrap_or_else(|_| value.to_string())
}

fn is_folder(entry: &Value) -> bool {
    int(&entry["isdir"]) == Some(1)
}

fn parent_name(path: &str) -> Option<String> {
    let (parent, _) = path.rsplit_once('/')?;
    let name = parent.rsplit('/').next()?;
    (!name.is_empty()).then(|| name.to_string())
}

/// Folder names come from a stranger, so they must not climb or split paths.
fn join_folder(prefix: &str, name: &str) -> String {
    let name = name.replace(['/', '\\'], "_");
    let name = if name.trim_matches(['.', ' ']).is_empty() {
        "_".to_string()
    } else {
        name
    };
    if prefix.is_empty() {
        name
    } else {
        format!("{}/{}", prefix, name)
    }
}

fn to_file(entry: &Value, folder: &str) -> TeraboxFileInfo {
    let name = entry["server_filename"].as_str().unwrap_or_default().to_string();
    let category = text(&entry["category"]);
    let thumbs = &entry["thumbs"];
    let thumb = ["url3", "url2", "url1"]
        .iter()
        .find_map(|k| thumbs[*k].as_str())
        .filter(|url| url.starts_with("https://"))
        .map(str::to_string);

    TeraboxFileInfo {
        is_dir: false,
        fs_id: text(&entry["fs_id"]),
        file_type: file_type(&name, &category).to_string(),
        name,
        size: int(&entry["size"]),
        category: (!category.is_empty()).then_some(category),
        create_time: int(&entry["server_ctime"]),
        thumb,
        path: folder.to_string(),
    }
}

fn file_type(name: &str, category: &str) -> &'static str {
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "mp4" | "mov" | "m4v" | "mkv" | "asf" | "avi" | "wmv" | "m2ts" | "3g2" | "webm" => "video",
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "svg" | "heic" | "bmp" => "image",
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "txt" | "zip" | "rar" | "7z" => {
            "file"
        }
        // TeraBox categories: 1 video, 3 image, 4 document.
        _ => match category {
            "1" => "video",
            "3" => "image",
            "4" => "file",
            _ => "other",
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn share_key_is_the_same_for_both_link_forms() {
        let key = Some("cAzTSk18lVLfVju0Drbshg".to_string());
        assert_eq!(
            TeraboxApi::share_key("https://1024terabox.com/s/1cAzTSk18lVLfVju0Drbshg"),
            key
        );
        assert_eq!(
            TeraboxApi::share_key(
                "https://www.terabox.com/sharing/link?surl=cAzTSk18lVLfVju0Drbshg"
            ),
            key
        );
        assert_eq!(TeraboxApi::share_key("hello"), None);
    }

    #[test]
    fn folder_names_cannot_climb() {
        assert_eq!(join_folder("", ".."), "_");
        assert_eq!(join_folder("a", "../b"), "a/.._b");
    }

    #[test]
    fn share_keys_from_the_queue_are_checked() {
        assert!(SHORTURL_KEY.is_match("cAzTSk18lVLfVju0Drbshg"));
        for bad in ["", "abc", "a b c d e", "abcde&dir=/", "../secret", &"a".repeat(65)] {
            assert!(!SHORTURL_KEY.is_match(bad), "{bad}");
        }
    }

    #[test]
    fn old_queue_entries_have_no_share_key() {
        let old = r#"{"shareid":1,"uk":2,"sign":"s","timestamp":3,"fs_id":"4","mode":1}"#;
        let params: DownloadParams = serde_json::from_str(old).unwrap();
        assert_eq!(params.share_key, None);
    }

    #[test]
    fn only_file_problems_are_not_sign_in_problems() {
        let code = |body: &str| refusal_error(body.as_bytes()).code;
        assert_eq!(code(r#"{"error_code":31045}"#), "login_required");
        assert_eq!(code("not json"), "login_required");
        assert_eq!(code(r#"{"error_code":31360}"#), "busy");
        assert_eq!(code(r#"{"errno":31034}"#), "busy");
        assert_eq!(code(r#"{"errno":31066}"#), "expired");
    }

    #[test]
    fn share_errors_say_what_happened() {
        for (errno, code) in [(-4, "expired"), (-21, "expired"), (-62, "busy"), (-999, "busy")] {
            let error = share_error(errno, false);
            assert_eq!(error.code, code, "{errno}");
            assert!(error.message.contains(&errno.to_string()), "{errno}");
        }
    }

    #[tokio::test]
    async fn only_connection_failures_are_network_errors() {
        let client = Client::builder().no_proxy().build().unwrap();
        // Nothing listens on port 1.
        let refused = client.get("http://127.0.0.1:1/").send().await.unwrap_err();
        assert_eq!(ShareError::from(refused).code, "network");
        let unusable = client.get("not a url").send().await.unwrap_err();
        assert_eq!(ShareError::from(unusable).code, "busy");
    }

    #[test]
    fn password_errors() {
        assert_eq!(share_error(-9, false).code, "password_required");
        assert_eq!(share_error(-9, true).code, "wrong_password");
        assert_eq!(share_error(105, false).code, "invalid_url");
    }
}
