//! The browser driver seam (add-auto-apply D4): one visible page in the dedicated Brave.
//! `BraveFactory` (browser.rs, over cdp.rs) drives the real browser; `FakeFactory` (fake.rs)
//! scripts pages for the Rust tests.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;
use url::Url;

/// The page as the driver sees it.
#[derive(Clone, Debug, PartialEq)]
pub struct PageInfo {
    pub url: Url,
    pub title: String,
    pub ready: bool,
}

/// Why a driver call failed. Messages never hold field values, labels or URLs with queries.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DriverError {
    /// The browser can't be used (not installed, profile in use, CDP refused): the reason, for the user.
    Unavailable(String),
    /// The browser or the tab went away.
    Closed,
    /// A step ran past its deadline (the step's name).
    Timeout(&'static str),
    /// The session's cancel flag was set.
    Cancelled,
    /// The browser answered with an error.
    Protocol(String),
}

impl std::fmt::Display for DriverError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DriverError::Unavailable(why) => write!(f, "the browser is unavailable: {why}"),
            DriverError::Closed => f.write_str("the browser window was closed"),
            DriverError::Timeout(step) => write!(f, "{step} timed out"),
            DriverError::Cancelled => f.write_str("cancelled"),
            DriverError::Protocol(m) => write!(f, "browser error: {m}"),
        }
    }
}

impl std::error::Error for DriverError {}

/// What Chrome answers when a page script runs while one document replaces another
/// (apply-agent-context, Task C): the old context is destroyed, or the new one isn't there yet.
const NAVIGATING: [&str; 4] = ["Execution context was destroyed", "Cannot find context", "Cannot find default execution context", "Inspected target navigated or closed"];

/// A page script threw (`exceptionDetails`); the text is never kept, it may quote the page.
pub const SCRIPT_FAILED: &str = "a page script failed";

impl DriverError {
    /// The page was navigating when a script ran: worth trying again in a moment.
    pub fn navigating(&self) -> bool {
        matches!(self, DriverError::Protocol(m) if NAVIGATING.iter().any(|k| m.contains(k)))
    }

    /// A read-only page script may succeed on a second try: a navigation, or a script that threw
    /// while the document was half built.
    pub fn transient(&self) -> bool {
        self.navigating() || matches!(self, DriverError::Protocol(m) if m == SCRIPT_FAILED)
    }
}

/// One visible page in the dedicated Brave. Every call has its own deadline (D5) and returns
/// [`DriverError::Cancelled`] as soon as the session's cancel flag is set.
pub trait Driver: Send {
    /// Navigate and wait for the load event.
    fn open(&mut self, url: &Url, deadline: Instant) -> Result<PageInfo, DriverError>;
    fn info(&mut self) -> Result<PageInfo, DriverError>;
    /// Run `(${script})(arg)` in the page and return its value (promises are awaited).
    fn eval(&mut self, script: &str, arg: &serde_json::Value, deadline: Instant) -> Result<serde_json::Value, DriverError>;
    /// Put files into the file input at `selector` (absolute paths, checked by the runner).
    fn set_files(&mut self, selector: &str, paths: &[PathBuf]) -> Result<(), DriverError>;
    /// A PNG of the page, at most [`MAX_SCREENSHOT`] bytes.
    fn screenshot(&mut self) -> Result<Vec<u8>, DriverError>;
    fn bring_to_front(&mut self) -> Result<(), DriverError>;
    /// From now on, uploads go only into a document on `host` (`host[:port]`, D22).
    fn lock_host(&mut self, _host: &str) {}
    /// Close the browser (and kill its process for the real one). Never fails.
    fn close(&mut self);
}

/// Largest screenshot kept (5 MiB).
pub const MAX_SCREENSHOT: usize = 5 * 1024 * 1024;

pub trait DriverFactory: Send + Sync {
    /// Start the browser on `profile_dir` and attach to its page.
    fn launch(&self, profile_dir: &Path, cancel: Arc<AtomicBool>) -> Result<Box<dyn Driver>, DriverError>;
    /// Whether a browser can be launched; the reason shown when not.
    fn available(&self) -> Result<(), String>;
    /// desktop-security-hardening D5: start the browser on `profile_dir` and hand back its DevTools
    /// endpoint, attached to nothing (the fetch fallback's snapshot opens its own target). Only the
    /// real browser has one.
    fn launch_endpoint(&self, profile_dir: &Path, cancel: Arc<AtomicBool>) -> Result<super::snapshot::Endpoint, DriverError> {
        let _ = (profile_dir, cancel);
        Err(DriverError::Unavailable("this browser can't read pages".into()))
    }
}
