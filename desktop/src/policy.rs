//! The window's navigation policy (design D2): the window only ever shows the bundled boot page
//! or the local server's origin. Web links open in the system browser; anything else is blocked.

use url::Url;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Nav {
    /// Load it in the window.
    Allow,
    /// Cancel, and open it with the system's default handler (browser, mail app).
    OpenExternally,
    /// Cancel and do nothing.
    Block,
}

/// The bundled boot page: `tauri://localhost/...` on macOS and Linux, `http://tauri.localhost/...`
/// on Windows.
fn is_boot_page(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => url.host_str() == Some("tauri.localhost") && url.port().is_none(),
        _ => false,
    }
}

/// `scheme://host:port` of a URL, the way [`crate::Server::origin`] spells it.
fn origin_of(url: &Url) -> Option<String> {
    let host = url.host_str()?;
    let port = url.port_or_known_default()?;
    Some(format!("{}://{host}:{port}", url.scheme()))
}

/// What to do with a new window (`target=_blank`, `window.open`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NewWindow {
    /// One of our pages (a PDF, a screenshot): a separate app window on the same origin, which
    /// shares the session cookie.
    Viewer,
    /// Another site: the system browser.
    OpenExternally,
    /// Nothing.
    Block,
}

/// The new-window policy: our origin opens in a viewer window, web links in the browser.
pub fn new_window(url: &Url, server_origin: Option<&str>) -> NewWindow {
    match navigation(url, server_origin) {
        Nav::Allow if matches!(url.scheme(), "http" | "https") && !is_boot_page(url) => NewWindow::Viewer,
        Nav::OpenExternally => NewWindow::OpenExternally,
        _ => NewWindow::Block,
    }
}

/// Where a navigation to `url` may go, given the server's origin (`http://127.0.0.1:<port>`, None
/// until it is up).
pub fn navigation(url: &Url, server_origin: Option<&str>) -> Nav {
    if is_boot_page(url) {
        return Nav::Allow;
    }
    match url.scheme() {
        "about" if matches!(url.path(), "blank" | "srcdoc") => Nav::Allow,
        "http" | "https" => {
            if server_origin.is_some_and(|o| origin_of(url).as_deref() == Some(o)) {
                Nav::Allow
            } else {
                Nav::OpenExternally
            }
        }
        "mailto" => Nav::OpenExternally,
        // A download the HUD made itself (`blob:http://127.0.0.1:<port>/<uuid>`): only our origin's.
        "blob" => match Url::parse(url.path()) {
            Ok(inner) if matches!(inner.scheme(), "http" | "https") && server_origin.is_some_and(|o| origin_of(&inner).as_deref() == Some(o)) => Nav::Allow,
            _ => Nav::Block,
        },
        _ => Nav::Block,
    }
}
