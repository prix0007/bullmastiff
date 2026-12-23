//! Time for the scheduler: the real clock, or a fake one tests move by hand, so a day of
//! schedule runs in milliseconds.

use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::time::Duration;

pub const HOUR_MS: u64 = 3_600_000;
pub const DAY_MS: u64 = 24 * HOUR_MS;
/// The nightly retrain runs at this local hour.
pub const NIGHTLY_HOUR: u64 = 3;

pub trait Clock: Send + Sync {
    /// Milliseconds since 1970-01-01 UTC.
    fn now_ms(&self) -> u64;
    /// Local time minus UTC at `at_ms`, in milliseconds (positive east of Greenwich).
    fn local_offset_ms(&self, at_ms: u64) -> i64;
}

/// The system clock and time zone.
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> u64 {
        crate::tracker::now_ms()
    }
    /// The system time zone's offset, from SQLite's `localtime` modifier (no extra dependency).
    /// UTC when it cannot be read.
    fn local_offset_ms(&self, at_ms: u64) -> i64 {
        let secs = (at_ms / 1000) as i64;
        let offset = rusqlite::Connection::open_in_memory().and_then(|c| {
            c.query_row("SELECT CAST(strftime('%s', ?1, 'unixepoch', 'localtime') AS INTEGER) - ?1", [secs], |r| r.get::<_, i64>(0))
        });
        offset.map(|s| s * 1000).unwrap_or(0)
    }
}

/// A clock that only moves when told to.
pub struct FakeClock {
    now: AtomicU64,
    offset: AtomicI64,
}

impl FakeClock {
    pub fn new(start_ms: u64) -> Self {
        FakeClock { now: AtomicU64::new(start_ms), offset: AtomicI64::new(0) }
    }
    pub fn set(&self, ms: u64) {
        self.now.store(ms, Ordering::SeqCst);
    }
    pub fn advance(&self, by: Duration) {
        self.now.fetch_add(by.as_millis() as u64, Ordering::SeqCst);
    }
    pub fn set_offset_ms(&self, offset: i64) {
        self.offset.store(offset, Ordering::SeqCst);
    }
}

impl Clock for FakeClock {
    fn now_ms(&self) -> u64 {
        self.now.load(Ordering::SeqCst)
    }
    fn local_offset_ms(&self, _at_ms: u64) -> i64 {
        self.offset.load(Ordering::SeqCst)
    }
}

/// Whether the learned model should be retrained now: once a day after [`NIGHTLY_HOUR`] local
/// time (when the last retrain was before today's), and on start-up when the last retrain is
/// more than 24 hours old (or there was none).
pub fn retrain_due(now_ms: u64, offset_ms: i64, last_ms: Option<u64>, startup: bool) -> bool {
    if startup && last_ms.is_none_or(|l| now_ms.saturating_sub(l) > DAY_MS) {
        return true;
    }
    // Today's NIGHTLY_HOUR in local time, as a UTC instant.
    let local_now = now_ms as i64 + offset_ms;
    let day = DAY_MS as i64;
    let tonight = local_now.div_euclid(day) * day + (NIGHTLY_HOUR * HOUR_MS) as i64 - offset_ms;
    (now_ms as i64) >= tonight && last_ms.is_none_or(|l| (l as i64) < tonight)
}
