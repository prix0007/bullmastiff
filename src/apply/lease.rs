//! desktop-security-hardening D5: one owner at a time for the auto-apply browser profile.
//!
//! Read hard pages (the fetch fallback's snapshot) and an auto-apply session both launch Brave on
//! `<data dir>/apply-browser`. Each takes this lease before it launches and keeps it until its
//! browser has stopped, so the two never race to start Brave on the same profile and never end up
//! on the same DevTools endpoint. The lease is process-wide; another process on the profile is
//! still caught by Brave's own `SingletonLock` check.

use super::driver::{Driver, DriverError, PageInfo};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use url::Url;

/// Who holds the profile.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Holder {
    /// A Read hard pages snapshot.
    Fetch,
    /// An auto-apply session.
    Apply,
}

/// Shown when auto-apply can't start because a page read has the browser.
pub const FETCH_HOLDS: &str = "A job page is being read in the auto-apply browser. Try again in a moment.";

/// How often a waiter looks at its cancel flag.
const POLL: Duration = Duration::from_millis(50);

struct Table {
    held: Mutex<HashMap<PathBuf, Holder>>,
    freed: Condvar,
}

fn table() -> &'static Table {
    static T: OnceLock<Table> = OnceLock::new();
    T.get_or_init(|| Table { held: Mutex::new(HashMap::new()), freed: Condvar::new() })
}

fn held() -> MutexGuard<'static, HashMap<PathBuf, Holder>> {
    table().held.lock().unwrap_or_else(|e| e.into_inner())
}

/// The profile, held until dropped.
#[must_use = "the profile is given back when the lease drops"]
pub struct Lease {
    dir: PathBuf,
}

impl Drop for Lease {
    fn drop(&mut self) {
        held().remove(&self.dir);
        table().freed.notify_all();
    }
}

/// Take the profile now, or name who holds it.
pub fn try_acquire(dir: &Path, who: Holder) -> Result<Lease, Holder> {
    let mut h = held();
    if let Some(other) = h.get(dir) {
        return Err(*other);
    }
    h.insert(dir.to_path_buf(), who);
    Ok(Lease { dir: dir.to_path_buf() })
}

/// Take the profile, waiting up to `wait` for its holder to give it back. `Err(Some(holder))` when
/// it is still held, `Err(None)` when `cancel` was set.
pub fn acquire_within(dir: &Path, who: Holder, wait: Duration, cancel: &AtomicBool) -> Result<Lease, Option<Holder>> {
    let until = Instant::now() + wait;
    let mut h = held();
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(None);
        }
        let Some(other) = h.get(dir).copied() else {
            h.insert(dir.to_path_buf(), who);
            return Ok(Lease { dir: dir.to_path_buf() });
        };
        let now = Instant::now();
        if now >= until {
            return Err(Some(other));
        }
        h = table().freed.wait_timeout(h, POLL.min(until - now)).unwrap_or_else(|e| e.into_inner()).0;
    }
}

/// Who holds the profile now.
pub fn held_by(dir: &Path) -> Option<Holder> {
    held().get(dir).copied()
}

/// A session's driver with the lease it launched under: the browser is closed (and dropped) first,
/// then the profile is given back.
pub struct LeasedDriver {
    inner: Box<dyn Driver>,
    _lease: Lease,
}

impl LeasedDriver {
    pub fn new(inner: Box<dyn Driver>, lease: Lease) -> Self {
        LeasedDriver { inner, _lease: lease }
    }
}

impl Driver for LeasedDriver {
    fn open(&mut self, url: &Url, deadline: Instant) -> Result<PageInfo, DriverError> {
        self.inner.open(url, deadline)
    }
    fn info(&mut self) -> Result<PageInfo, DriverError> {
        self.inner.info()
    }
    fn eval(&mut self, script: &str, arg: &serde_json::Value, deadline: Instant) -> Result<serde_json::Value, DriverError> {
        self.inner.eval(script, arg, deadline)
    }
    fn set_files(&mut self, selector: &str, paths: &[PathBuf]) -> Result<(), DriverError> {
        self.inner.set_files(selector, paths)
    }
    fn screenshot(&mut self) -> Result<Vec<u8>, DriverError> {
        self.inner.screenshot()
    }
    fn bring_to_front(&mut self) -> Result<(), DriverError> {
        self.inner.bring_to_front()
    }
    fn lock_host(&mut self, host: &str) {
        self.inner.lock_host(host)
    }
    fn close(&mut self) {
        self.inner.close()
    }
}
