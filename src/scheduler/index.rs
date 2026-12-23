//! The job index's background refresh (job-index D6): one refresh at a time, every
//! `jobs.index.interval_hours` (6 by default, 1 to 48), started by `resume serve` beside the
//! saved-search scheduler under the same `RESUME_SCHEDULER` switch and the same [`Clock`].
//!
//! - Due when the last refresh started at least one interval ago; a restart never refreshes
//!   early, because the runs are stored. A database whose index was never filled gets a first
//!   refresh two minutes after start.
//! - A refresh that failed is tried again after 15 minutes × 2^(failures − 1), never later than the
//!   interval (boards keep their own backoff inside a refresh).
//! - "Refresh now" starts one or joins the running one; Cancel stops it before its next request.
//! - After a refresh, the `after` hook runs the saved searches against the fresh index.
//!
//! The refresh never calls the AI provider: it only fetches boards and stores listings.

use super::clock::Clock;
use crate::jobs::index::Refresh;
use crate::store::companies::IndexRun;
use crate::store::SharedStore;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// A first refresh this long after start when the index was never filled.
pub const FIRST_DELAY_MS: u64 = 2 * 60_000;
/// The first retry after a failed refresh (doubling, at most the interval).
pub const RETRY_BASE_MS: u64 = 15 * 60_000;

/// One refresh pass (the app's is [`crate::jobs::index::refresh_all`]; tests use fakes).
pub trait RefreshPass: Send + Sync {
    fn run(&self, ctl: &Refresh) -> anyhow::Result<IndexRun>;
}

type AfterHook = Arc<dyn Fn(&IndexRun) + Send + Sync>;

pub struct IndexRefresher {
    store: SharedStore,
    clock: Arc<dyn Clock>,
    pass: Arc<dyn RefreshPass>,
    /// When this process started (the first refresh of an empty index waits two minutes).
    started_ms: u64,
    running: Mutex<Option<Arc<Refresh>>>,
    after: Mutex<Option<AfterHook>>,
    background: AtomicBool,
    /// A board's Retry is fetching (Settings): a refresh waits for it, never fetches beside it.
    retrying: Arc<AtomicBool>,
}

/// A Retry's hold on the refresher (released when dropped).
pub struct RetryHold(Arc<AtomicBool>);

impl Drop for RetryHold {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// Why a refresh is due.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Due {
    /// The index was never filled.
    First,
    Scheduled,
}

impl Due {
    pub fn trigger(self) -> &'static str {
        match self {
            Due::First => "first",
            Due::Scheduled => "scheduled",
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

impl IndexRefresher {
    pub fn new(store: SharedStore, clock: Arc<dyn Clock>, pass: Arc<dyn RefreshPass>) -> Self {
        let started_ms = clock.now_ms();
        IndexRefresher { store, clock, pass, started_ms, running: Mutex::new(None), after: Mutex::new(None), background: AtomicBool::new(false), retrying: Arc::new(AtomicBool::new(false)) }
    }

    pub fn clock(&self) -> &Arc<dyn Clock> {
        &self.clock
    }

    /// Run `hook` after each refresh (the saved searches against the index, D9).
    pub fn set_after(&self, hook: AfterHook) {
        *lock(&self.after) = Some(hook);
    }

    /// Whether the background loop runs (`resume serve` without `RESUME_SCHEDULER=off`).
    pub fn background(&self) -> bool {
        self.background.load(Ordering::SeqCst)
    }

    /// Hold the refresher for a board's Retry: None while a refresh runs (or another Retry does).
    pub fn hold_for_retry(&self) -> Option<RetryHold> {
        let running = lock(&self.running);
        if running.is_some() || self.retrying.swap(true, Ordering::SeqCst) {
            return None;
        }
        Some(RetryHold(self.retrying.clone()))
    }

    /// The refresh running now, if any.
    pub fn running(&self) -> Option<Arc<Refresh>> {
        lock(&self.running).clone()
    }

    /// When the next refresh is due and why (None while one runs).
    pub fn next_due(&self) -> anyhow::Result<Option<(u64, Due)>> {
        if self.running().is_some() {
            return Ok(None);
        }
        self.store.with(|db| {
            let interval = u64::from(crate::jobs::index::interval_hours(db)?) * 3_600_000;
            let runs = db.index_runs();
            let filled = runs.last_ok()?.is_some();
            let Some(last) = runs.last()? else {
                return Ok(Some((self.started_ms + FIRST_DELAY_MS, Due::First)));
            };
            let why = if filled { Due::Scheduled } else { Due::First };
            let at = match last.status.as_str() {
                // Another process's refresh, or one a crash left: not now.
                "running" => return Ok(None),
                "failed" => {
                    let n = runs.failures_in_a_row()?.max(1);
                    last.started_ms + crate::scheduler::backoff::delay_ms(RETRY_BASE_MS, n).min(interval)
                }
                _ => last.started_ms + interval,
            };
            Ok(Some((at, why)))
        })
    }

    /// Why a refresh is due now, if one is.
    pub fn due(&self) -> anyhow::Result<Option<Due>> {
        let now = self.clock.now_ms();
        Ok(self.next_due()?.filter(|(at, _)| now >= *at).map(|(_, why)| why))
    }

    /// Start a refresh on its own thread, or join the running one. Returns it and whether it was
    /// already running.
    pub fn start(self: &Arc<Self>, trigger: &str) -> (Arc<Refresh>, bool) {
        let ctl = {
            let mut running = lock(&self.running);
            if let Some(r) = running.as_ref() {
                return (r.clone(), true);
            }
            let r = Arc::new(Refresh::new(trigger, self.clock.now_ms()));
            *running = Some(r.clone());
            r
        };
        let me = self.clone();
        let ctl2 = ctl.clone();
        std::thread::spawn(move || {
            let _ = me.execute(&ctl2);
        });
        (ctl, false)
    }

    /// Run a refresh on this thread (or None when one is already running): the background loop
    /// and tests use it.
    pub fn run_now(&self, trigger: &str) -> Option<anyhow::Result<IndexRun>> {
        let ctl = {
            let mut running = lock(&self.running);
            if running.is_some() {
                return None;
            }
            let r = Arc::new(Refresh::new(trigger, self.clock.now_ms()));
            *running = Some(r.clone());
            r
        };
        Some(self.execute(&ctl))
    }

    /// The pass, then the `after` hook; the running state is cleared however it ends (an error or
    /// a panic too), and a run left 'running' is closed as failed.
    fn execute(&self, ctl: &Arc<Refresh>) -> anyhow::Result<IndexRun> {
        // A Retry in flight finishes first (one request; the refresh then reads its result).
        while self.retrying.load(Ordering::SeqCst) && !ctl.cancelled() {
            std::thread::sleep(Duration::from_millis(50));
        }
        struct Done<'a>(&'a IndexRefresher);
        impl Drop for Done<'_> {
            fn drop(&mut self) {
                let now = self.0.clock.now_ms();
                let _ = self.0.store.with(|db| db.index_runs().close_stale(now));
                *lock(&self.0.running) = None;
            }
        }
        let done = Done(self);
        let out = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.pass.run(ctl))).unwrap_or_else(|_| Err(anyhow::anyhow!("the refresh stopped unexpectedly")));
        drop(done);
        match &out {
            Ok(run) => {
                if run.status != "cancelled" && run.status != "failed" {
                    let hook = lock(&self.after).clone();
                    if let Some(h) = hook {
                        h(run);
                    }
                }
            }
            Err(e) => eprintln!("job index refresh failed: {e:#}"),
        }
        out
    }

    /// Cancel the running refresh. False when none runs.
    pub fn cancel(&self) -> bool {
        match self.running() {
            Some(r) => {
                r.cancel();
                true
            }
            None => false,
        }
    }

    /// One look: start a refresh when one is due (in the background, on its own thread).
    pub fn tick(self: &Arc<Self>) -> Option<Arc<Refresh>> {
        match self.due() {
            Ok(Some(why)) => {
                let (r, joined) = self.start(why.trigger());
                (!joined).then_some(r)
            }
            Ok(None) => None,
            Err(e) => {
                eprintln!("job index: could not read the refresh state: {e:#}");
                None
            }
        }
    }

    /// The background loop: close runs a stopped process left running, then look every `every`.
    pub fn spawn(self: Arc<Self>, every: Duration) -> tokio::task::JoinHandle<()> {
        self.background.store(true, Ordering::SeqCst);
        let now = self.clock.now_ms();
        let _ = self.store.with(|db| db.index_runs().close_stale(now));
        tokio::spawn(async move {
            loop {
                // A panicking refresh is logged; the next tick runs as usual (desktop-shell-macos D11).
                if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.tick())).is_err() {
                    eprintln!("a job-index refresh tick panicked; the refresher keeps running");
                }
                tokio::time::sleep(every).await;
            }
        })
    }
}
