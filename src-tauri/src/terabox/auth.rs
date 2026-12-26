//! The user's own TeraBox sign-in.
//!
//! The session lives only in the webview's cookie store on this computer. It is
//! read on demand and never logged, saved elsewhere or sent to the UI.

use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindowBuilder};

const MAIN_WINDOW: &str = "main";
const LOGIN_WINDOW: &str = "terabox-login";
const LOGIN_URL: &str = "https://www.terabox.com/";
const EVENT: &str = "terabox-account";
const SESSION_COOKIE: &str = "ndus";

pub fn is_terabox_host(host: Option<&str>) -> bool {
    const DOMAINS: [&str; 7] = [
        "terabox.com",
        "terabox.app",
        "teraboxapp.com",
        "1024tera.com",
        "1024terabox.com",
        "4funbox.com",
        "mirrobox.com",
    ];
    host.is_some_and(|host| DOMAINS.iter().any(|d| domain_matches(host, d)))
}

fn domain_matches(host: &str, domain: &str) -> bool {
    host == domain
        || host
            .strip_suffix(domain)
            .is_some_and(|rest| rest.ends_with('.'))
}

#[derive(Clone)]
struct Cookie {
    name: String,
    value: String,
    domain: String,
}

/// Cookies with their domains. It has no `Debug` so values cannot be printed.
#[derive(Clone, Default)]
pub struct CookieJar(Vec<Cookie>);

impl CookieJar {
    /// Keeps only TeraBox cookies. An empty value removes the cookie.
    pub fn set(&mut self, name: &str, value: &str, domain: &str) {
        let domain = domain.trim_start_matches('.').to_ascii_lowercase();
        let unsafe_text = |s: &str| s.contains(|c: char| c.is_control() || c == ';');
        if !is_terabox_host(Some(&domain)) || unsafe_text(name) || unsafe_text(value) {
            return;
        }
        self.0.retain(|c| c.name != name || c.domain != domain);
        if !value.is_empty() {
            self.0.push(Cookie {
                name: name.to_string(),
                value: value.to_string(),
                domain,
            });
        }
    }

    pub fn session_value(&self) -> Option<&str> {
        self.0
            .iter()
            .find(|c| c.name == SESSION_COOKIE)
            .map(|c| c.value.as_str())
    }

    /// The `Cookie` header for this address: https and matching TeraBox hosts only.
    pub fn header_for(&self, url: &Url) -> Option<String> {
        let host = url.host_str()?;
        if url.scheme() != "https" || !is_terabox_host(Some(host)) {
            return None;
        }
        let pairs: Vec<String> = self
            .0
            .iter()
            .filter(|c| domain_matches(host, &c.domain))
            .map(|c| format!("{}={}", c.name, c.value))
            .collect();
        (!pairs.is_empty()).then(|| pairs.join("; "))
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Account {
    pub signed_in: bool,
}

/// The signed-in cookies, or `None` without a session.
/// Call from async code only: reading cookies deadlocks Windows otherwise.
pub fn user_cookies(app: &AppHandle) -> Option<CookieJar> {
    let cookies = app.get_webview_window(MAIN_WINDOW)?.cookies().ok()?;
    let mut jar = CookieJar::default();
    for cookie in &cookies {
        jar.set(cookie.name(), cookie.value(), cookie.domain().unwrap_or_default());
    }
    jar.session_value().is_some().then_some(jar)
}

fn emit(app: &AppHandle, signed_in: bool) {
    // Only the app window gets the event, never the TeraBox page.
    let _ = app.emit_to(MAIN_WINDOW, EVENT, Account { signed_in });
}

fn delete_cookies(app: &AppHandle) -> Result<(), String> {
    let failed = || "Could not remove the TeraBox session".to_string();
    let window = app.get_webview_window(MAIN_WINDOW).ok_or_else(failed)?;
    for cookie in window.cookies().map_err(|_| failed())? {
        let Some(domain) = cookie.domain().map(str::to_string) else {
            continue;
        };
        if !is_terabox_host(Some(&domain)) {
            continue;
        }
        // `domain()` hides the leading dot WebView2 needs to match, so try both.
        // The getter strips one of the two dots given here.
        let mut dotted = cookie.clone();
        dotted.set_domain(format!("..{}", domain));
        window.delete_cookie(cookie).map_err(|_| failed())?;
        window.delete_cookie(dotted).map_err(|_| failed())?;
    }
    match user_cookies(app) {
        Some(_) => Err(failed()),
        None => Ok(()),
    }
}

/// Opens TeraBox's own sign-in page and returns at once. A fresh sign-in is
/// always asked for, so an expired session cannot close the window right away.
pub fn open_login(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(LOGIN_WINDOW) {
        return window.set_focus().map_err(|e| e.to_string());
    }
    delete_cookies(app)?;

    let url = Url::parse(LOGIN_URL).map_err(|e| e.to_string())?;
    WebviewWindowBuilder::new(app, LOGIN_WINDOW, WebviewUrl::External(url))
        .title("Login TeraBox")
        .inner_size(1000.0, 720.0)
        .center()
        // Other sign-in providers are allowed, app and local pages are not.
        .on_navigation(|url| {
            url.scheme() == "about"
                || (url.scheme() == "https" && url.host_str() != Some("tauri.localhost"))
        })
        .build()
        .map_err(|e| format!("Could not open the TeraBox sign-in window: {}", e))?;

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if user_cookies(&app).is_some() {
                close_login(&app);
                emit(&app, true);
                break;
            }
            if app.get_webview_window(LOGIN_WINDOW).is_none() {
                emit(&app, false);
                break;
            }
        }
    });
    Ok(())
}

pub fn close_login(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LOGIN_WINDOW) {
        let _ = window.destroy();
    }
}

pub fn logout(app: &AppHandle) -> Result<Account, String> {
    close_login(app);
    delete_cookies(app)?;
    emit(app, false);
    Ok(Account { signed_in: false })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(value: &str) -> Url {
        Url::parse(value).unwrap()
    }

    #[test]
    fn only_terabox_hosts() {
        assert!(is_terabox_host(Some("dm.terabox.com")));
        assert!(is_terabox_host(Some("dm-d.terabox.com")));
        assert!(!is_terabox_host(Some("evilterabox.com")));
        assert!(!is_terabox_host(Some("terabox.com.evil.net")));
        assert!(!is_terabox_host(None));
    }

    #[test]
    fn cookies_go_to_matching_https_hosts_only() {
        let mut jar = CookieJar::default();
        jar.set("ndus", "secret", ".terabox.com");
        jar.set("other", "x", "www.1024tera.com");
        jar.set("google", "y", ".google.com");

        assert_eq!(jar.session_value(), Some("secret"));
        assert_eq!(
            jar.header_for(&url("https://dm-d.terabox.com/file")),
            Some("ndus=secret".to_string())
        );
        assert_eq!(jar.header_for(&url("http://dm.terabox.com/")), None);
        assert_eq!(jar.header_for(&url("https://cdn.example.com/")), None);
        assert_eq!(jar.header_for(&url("https://dm.1024tera.com/")), None);
    }

    #[test]
    fn empty_or_unsafe_values_are_not_kept() {
        let mut jar = CookieJar::default();
        jar.set("ndus", "a\r\nHost: evil", "terabox.com");
        assert_eq!(jar.session_value(), None);
        jar.set("ndus", "ok", "terabox.com");
        jar.set("ndus", "", "terabox.com");
        assert_eq!(jar.session_value(), None);
    }
}
