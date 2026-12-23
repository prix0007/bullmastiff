//! Read hard pages (desktop-security-hardening D5): the job-link fetch fallback, in the dedicated
//! auto-apply browser profile (`<data dir>/apply-browser`), never the user's everyday browser.
//!
//! Off unless the user turns on Settings → Job sources → "Read hard pages" (stored as
//! `fetch.browser_fallback = "apply_profile"`). When on, a fetch that every non-browser strategy
//! failed asks the browser factory for the DevTools endpoint of that profile, opens a new target on
//! the listing (`Target.createTarget`), reads the rendered document with `DOM.getDocument` and
//! `DOM.getOuterHTML` over the target's own connection (no page scripts of its own), and closes the
//! target (`Target.closeTarget`) on every outcome. The final URL passes [`validate_url`] and each
//! snapshot the fetch size cap. One snapshot at a time; the snapshot and an auto-apply session
//! share the profile through [`lease`]: while a session holds it, the fallback waits for it to end
//! and never shares its target.

use super::cdp::{Cdp, Keepalive};
use super::driver::{DriverError, DriverFactory};
use super::lease::{self, Holder, Lease};
use crate::fetch::{validate_url, BrowserTab, MAX_BYTES};
use crate::store::Store;
use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, RwLock};
use std::time::{Duration, Instant};

/// The setting's key and its one "on" value.
pub const SETTING_KEY: &str = "fetch.browser_fallback";
pub const SETTING_ON: &str = "apply_profile";
/// One CDP call of the snapshot (launch, create, read, close).
pub const CALL_TIMEOUT: Duration = Duration::from_secs(20);
/// How long a fetch waits for an auto-apply session to give the profile back.
const BUSY_WAIT: Duration = Duration::from_secs(60);

/// A running browser's DevTools endpoint (always 127.0.0.1), and what keeps the browser alive.
pub struct Endpoint {
    pub port: u16,
    /// `/devtools/browser/<id>`.
    pub browser_path: String,
    pub keep: Option<Keepalive>,
}

/// Whether Read hard pages is on in this store.
pub fn read_setting(s: &Store) -> Result<bool> {
    Ok(s.settings().get(SETTING_KEY)?.as_ref().and_then(Value::as_str) == Some(SETTING_ON))
}

/// Turn Read hard pages on (stored) or off (removed).
pub fn write_setting(s: &Store, on: bool) -> Result<()> {
    if on {
        s.settings().set(SETTING_KEY, &json!(SETTING_ON))
    } else {
        s.settings().remove(SETTING_KEY).map(|_| ())
    }
}

// ------------------------------------------------------------------ the server's fallback

struct Installed {
    factory: Arc<dyn DriverFactory>,
    profile_dir: PathBuf,
}

fn installed() -> &'static RwLock<Option<Installed>> {
    static I: OnceLock<RwLock<Option<Installed>>> = OnceLock::new();
    I.get_or_init(|| RwLock::new(None))
}

static ON: AtomicBool = AtomicBool::new(false);

/// The server's browser factory and profile folder (once, at start), with the stored setting.
pub fn install(factory: Arc<dyn DriverFactory>, profile_dir: PathBuf, on: bool) {
    *installed().write().unwrap_or_else(|e| e.into_inner()) = Some(Installed { factory, profile_dir });
    ON.store(on, Ordering::SeqCst);
}

/// Follow the Settings switch.
pub fn set_enabled(on: bool) {
    ON.store(on, Ordering::SeqCst);
}

/// Whether the fetch fallback may open the auto-apply browser now.
pub fn enabled() -> bool {
    ON.load(Ordering::SeqCst) && installed().read().map(|i| i.is_some()).unwrap_or(false)
}

/// The fallback's tab through the installed factory.
pub fn open_installed(url: &str, allow_private: bool) -> Result<SnapshotTab> {
    let (factory, dir) = {
        let g = installed().read().map_err(|_| anyhow!("the auto-apply browser is unavailable"))?;
        let i = g.as_ref().ok_or_else(|| anyhow!("Read hard pages is not set up here"))?;
        (i.factory.clone(), i.profile_dir.clone())
    };
    open_tab(factory.as_ref(), &dir, url, allow_private, CALL_TIMEOUT)
}

// ------------------------------------------------------------------ the snapshot tab

/// One snapshot at a time (one profile, one browser).
fn one_at_a_time() -> MutexGuard<'static, ()> {
    static M: Mutex<()> = Mutex::new(());
    M.lock().unwrap_or_else(|e| e.into_inner())
}

fn cdp_err(e: DriverError) -> anyhow::Error {
    anyhow!("the auto-apply browser: {e}")
}

/// A page opened in the auto-apply browser for the fetch fallback. Closed (its target, then the
/// browser it launched) on [`BrowserTab::close`] or drop.
pub struct SnapshotTab {
    browser: Cdp,
    page: Option<Cdp>,
    target: String,
    allow_private: bool,
    timeout: Duration,
    closed: bool,
    // Dropped in this order after the target is closed: the browser, the profile lease, the lock.
    keep: Option<Keepalive>,
    _lease: Lease,
    _turn: MutexGuard<'static, ()>,
}

/// Open `url` in a new target of the browser `factory` runs on `profile_dir`.
pub fn open_tab(factory: &dyn DriverFactory, profile_dir: &Path, url: &str, allow_private: bool, timeout: Duration) -> Result<SnapshotTab> {
    let u = validate_url(url, allow_private)?;
    let turn = one_at_a_time();
    let cancel = Arc::new(AtomicBool::new(false));
    // An auto-apply session holds the profile: wait for it to end (never share its window). The
    // lease is held from before the launch until this snapshot's browser has stopped.
    let until = Instant::now() + BUSY_WAIT;
    let lease = match lease::acquire_within(profile_dir, Holder::Fetch, BUSY_WAIT, &cancel) {
        Ok(l) => l,
        Err(_) => bail!("the auto-apply browser is busy with an application"),
    };
    // Another process's Brave on the profile (its SingletonLock) is waited out the same way.
    let ep = loop {
        match factory.launch_endpoint(profile_dir, cancel.clone()) {
            Err(DriverError::Unavailable(why)) if why == super::browser::PROFILE_IN_USE && Instant::now() < until => std::thread::sleep(Duration::from_millis(500)),
            Err(DriverError::Unavailable(why)) if why == super::browser::PROFILE_IN_USE => bail!("the auto-apply browser is busy with an application"),
            other => break other.map_err(cdp_err)?,
        }
    };
    let deadline = Instant::now() + timeout;
    let mut browser = Cdp::connect(&format!("ws://127.0.0.1:{}{}", ep.port, ep.browser_path), cancel.clone(), deadline).map_err(cdp_err)?;
    let created = browser.call("Target.createTarget", json!({ "url": u.as_str() }), None, deadline).map_err(cdp_err)?;
    let target = created["targetId"].as_str().filter(|t| !t.is_empty() && t.len() <= 64 && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')).map(str::to_string);
    let Some(target) = target else {
        browser.close();
        bail!("the auto-apply browser did not open the page");
    };
    let mut tab = SnapshotTab { browser, page: None, target, allow_private, timeout, closed: false, keep: ep.keep, _lease: lease, _turn: turn };
    // The target's own connection: DOM calls need no session and reach only this page.
    let page = Cdp::connect(&format!("ws://127.0.0.1:{}/devtools/page/{}", ep.port, tab.target), cancel, Instant::now() + timeout).map_err(cdp_err)?;
    tab.page = Some(page);
    Ok(tab)
}

impl BrowserTab for SnapshotTab {
    fn snapshot(&mut self) -> Result<String> {
        let deadline = Instant::now() + self.timeout;
        let allow_private = self.allow_private;
        let page = self.page.as_mut().ok_or_else(|| anyhow!("the page was closed"))?;
        let doc = page.call("DOM.getDocument", json!({ "depth": 0 }), None, deadline).map_err(cdp_err)?;
        let final_url = doc["root"]["documentURL"].as_str().unwrap_or("");
        if final_url.is_empty() || final_url == "about:blank" {
            // Still on its way to the listing: nothing to read yet (the wait looks again).
            return Ok(String::new());
        }
        // The browser follows redirects and in-page navigation itself: check where the page is now.
        validate_url(final_url, allow_private).with_context(|| "the page was redirected to an address it may not read".to_string())?;
        let root = doc["root"]["nodeId"].as_i64().ok_or_else(|| anyhow!("the page has no document"))?;
        let html = page.call("DOM.getOuterHTML", json!({ "nodeId": root }), None, deadline).map_err(cdp_err)?;
        let html = html["outerHTML"].as_str().unwrap_or("");
        if html.len() as u64 > MAX_BYTES {
            bail!("page larger than {} MB", MAX_BYTES / 1024 / 1024);
        }
        Ok(html.to_string())
    }

    fn close(&mut self) {
        if std::mem::replace(&mut self.closed, true) {
            return;
        }
        if let Some(mut p) = self.page.take() {
            p.close();
        }
        let _ = self.browser.call("Target.closeTarget", json!({ "targetId": self.target }), None, Instant::now() + Duration::from_secs(2));
        self.browser.close();
        // The browser launched for this snapshot stops with its guard.
        self.keep = None;
    }
}

impl Drop for SnapshotTab {
    fn drop(&mut self) {
        self.close();
    }
}
