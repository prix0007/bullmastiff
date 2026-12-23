//! The scheduler of Phase 3 T3 (docs/plans/hud-v2.plan.md): one tokio task started by
//! `resume serve` that runs due saved searches, keeps per-source backoff, creates in-app
//! notifications for new matches and retrains the learned model nightly.
//!
//! - [`clock`]: the real clock or a fake one (tests run a day of schedule in milliseconds).
//! - [`saved`]: saved-search bodies, validated field by field.
//! - [`backoff`]: how long a failing source is skipped.
//! - [`notify`]: which listings of a run are new matches.
//! - [`inbox`]: background inbox polling, unchanged.
//!
//! A run sends only the saved query to the same public job sources a manual search uses, never
//! calls the AI provider, and holds no store lock while the sources answer.

pub mod backoff;
pub mod clock;
pub mod index;
pub mod inbox;
pub mod notify;
pub mod saved;

use crate::jobsearch::{Query, SearchResult};
use crate::learning::feedback::FeedbackKind;
use crate::store::jobs::{JobRecord, NewMatch};
use crate::store::scheduler::{NewNotification, RunDetail, RunStatus, SavedSearch, ScheduledRun, SourceBackoff, SourceFailure};
use crate::store::{SharedStore, Store};
use anyhow::Context;
use clock::Clock;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// How often the scheduler looks for due searches and the nightly retrain.
pub const TICK: Duration = Duration::from_secs(60);
/// The longest one run may take; then it is recorded as failed and the next search runs.
pub const RUN_TIMEOUT: Duration = Duration::from_secs(300);
/// Runs kept per saved search (older runs and their matches are pruned).
pub const RUNS_KEPT: usize = 20;
/// Notifications kept.
pub const NOTIFICATIONS_KEPT: usize = 200;
const CANCELLED_NOTE: &str = "Cancelled: the sources' answers will not be stored.";
/// The environment variable that switches the background scheduler off (`0`, `off`, `false`, `no`).
pub const ENV_SWITCH: &str = "RESUME_SCHEDULER";

/// Fetches and ranks one query (the network part of a run; no store lock is held meanwhile).
pub trait Runner: Send + Sync {
    /// Search `q` through every source except those in `skip` (source labels as in
    /// [`SearchResult::searched`]), ranked by the weights in use.
    fn search(&self, q: &Query, skip: &HashSet<String>) -> anyhow::Result<SearchResult>;
}

/// Why a run started.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trigger {
    /// Due on its interval: sources in backoff are skipped.
    Scheduled,
    /// Run now from the HUD: every source is tried.
    Manual,
    /// Right after an index refresh (job-index D9): the search reads the fresh index.
    AfterRefresh,
}

/// How a run ended.
#[derive(Clone, Debug, Serialize)]
pub struct RunOutcome {
    /// None when it was cancelled before it started.
    pub run_id: Option<i64>,
    pub status: RunStatus,
    pub result_count: usize,
    pub new_count: usize,
    pub notification_id: Option<i64>,
    pub errors: Vec<SourceFailure>,
    pub skipped: Vec<String>,
    pub note: Option<String>,
}

#[derive(Debug)]
pub enum RunError {
    NotFound,
    AlreadyRunning,
    /// A scheduled run found the search no longer due (another run took it).
    NotDue,
    Store(anyhow::Error),
}

impl std::fmt::Display for RunError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RunError::NotFound => f.write_str("no such saved search"),
            RunError::AlreadyRunning => f.write_str("this saved search is already running"),
            RunError::NotDue => f.write_str("this saved search is not due"),
            RunError::Store(e) => write!(f, "{e:#}"),
        }
    }
}

/// What one tick did.
#[derive(Clone, Debug, Default)]
pub struct TickReport {
    /// Saved searches that ran, in order.
    pub ran: Vec<i64>,
    pub retrained: bool,
}

/// Whether `resume serve` starts the background scheduler (on unless switched off).
pub fn enabled_by_env() -> bool {
    match std::env::var(ENV_SWITCH) {
        Ok(v) => !matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "off" | "false" | "no"),
        Err(_) => true,
    }
}

/// A run's cancel signal: the async side waits on it; the store's run status decides who wins.
#[derive(Default)]
struct Token {
    cancelled: AtomicBool,
    notify: tokio::sync::Notify,
    /// The run's row once it started (0 before), so a cancel is recorded even when nobody waits.
    run_id: AtomicI64,
}

impl Token {
    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        // A stored permit: a waiter that starts listening later still wakes.
        self.notify.notify_one();
    }
    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

type Running = Arc<Mutex<HashMap<i64, Arc<Token>>>>;

/// A saved search marked as running; dropping it (when the run's thread ends) frees it.
struct Claim {
    running: Running,
    id: i64,
}

impl Drop for Claim {
    fn drop(&mut self) {
        crate::server::lock(&self.running).remove(&self.id);
    }
}

pub struct Scheduler {
    store: SharedStore,
    clock: Arc<dyn Clock>,
    runner: Arc<dyn Runner>,
    retraining: Arc<tokio::sync::Semaphore>,
    run_timeout: Duration,
    /// One run at a time (each fans out to several sources).
    one: Arc<tokio::sync::Semaphore>,
    running: Running,
    background: AtomicBool,
}

impl Scheduler {
    /// `retraining` is the single-flight permit shared with `POST /api/learning/retrain`.
    pub fn new(store: SharedStore, clock: Arc<dyn Clock>, runner: Arc<dyn Runner>, retraining: Arc<tokio::sync::Semaphore>) -> Self {
        Scheduler {
            store,
            clock,
            runner,
            retraining,
            run_timeout: RUN_TIMEOUT,
            one: Arc::new(tokio::sync::Semaphore::new(1)),
            running: Arc::new(Mutex::new(HashMap::new())),
            background: AtomicBool::new(false),
        }
    }

    pub fn with_run_timeout(mut self, d: Duration) -> Self {
        self.run_timeout = d;
        self
    }

    pub fn clock(&self) -> &Arc<dyn Clock> {
        &self.clock
    }

    /// Whether the background task runs (`resume serve` without `RESUME_SCHEDULER=off`).
    pub fn background(&self) -> bool {
        self.background.load(Ordering::SeqCst)
    }

    /// On start-up: mark runs a stopped process left running as failed, and retrain when the last
    /// retrain is more than 24 hours old. Returns whether it retrained.
    pub async fn start(&self) -> bool {
        let now = self.clock.now_ms();
        if let Err(e) = self.store.with(|s| s.scheduler().interrupt_running(now)) {
            eprintln!("scheduler: could not close interrupted runs: {e:#}");
        }
        self.retrain_if_due(true).await
    }

    /// Retrain when due, then run every due saved search, one at a time.
    pub async fn tick(&self) -> TickReport {
        let retrained = self.retrain_if_due(false).await;
        let now = self.clock.now_ms();
        let mut due = match self.store.with(|s| s.scheduler().list()) {
            Ok(list) => list.into_iter().filter(|s| s.is_due(now)).collect::<Vec<_>>(),
            Err(e) => {
                eprintln!("scheduler: could not read the saved searches: {e:#}");
                vec![]
            }
        };
        due.sort_by_key(|s| (s.next_run_ms(), s.id));
        let mut ran = vec![];
        for s in due {
            match self.run(s.id, Trigger::Scheduled).await {
                Ok(_) => ran.push(s.id),
                Err(RunError::NotDue | RunError::AlreadyRunning | RunError::NotFound) => {}
                Err(e) => eprintln!("scheduler: saved search {}: {e}", s.id),
            }
        }
        TickReport { ran, retrained }
    }

    fn claim(&self, id: i64) -> Result<(Claim, Arc<Token>), RunError> {
        let mut running = crate::server::lock(&self.running);
        if running.contains_key(&id) {
            return Err(RunError::AlreadyRunning);
        }
        let token = Arc::new(Token::default());
        running.insert(id, token.clone());
        Ok((Claim { running: self.running.clone(), id }, token))
    }

    /// Run one saved search now. Never two runs of one search at once, and one run at a time.
    pub async fn run(&self, id: i64, trigger: Trigger) -> Result<RunOutcome, RunError> {
        let store_err = RunError::Store;
        self.store.with(|s| s.scheduler().get(id)).map_err(store_err)?.ok_or(RunError::NotFound)?;
        let (claim, token) = self.claim(id)?;
        // Wait for the one-run-at-a-time permit, or a cancel.
        let permit = tokio::select! {
            p = self.one.clone().acquire_owned() => p.map_err(|e| RunError::Store(e.into()))?,
            _ = token.notify.notified() => return Ok(RunOutcome::not_started()),
        };
        if token.is_cancelled() {
            return Ok(RunOutcome::not_started());
        }
        let now = self.clock.now_ms();
        // Re-read under the permit: another run may have taken a scheduled search meanwhile.
        let saved = self.store.with(|s| s.scheduler().get(id)).map_err(RunError::Store)?.ok_or(RunError::NotFound)?;
        if trigger == Trigger::Scheduled && !saved.is_due(now) {
            return Err(RunError::NotDue);
        }
        let skip: HashSet<String> = match trigger {
            Trigger::Manual | Trigger::AfterRefresh => HashSet::new(),
            Trigger::Scheduled => self
                .store
                .with(|s| s.scheduler().backoffs(id))
                .map_err(RunError::Store)?
                .into_iter()
                .filter(|b| b.retry_at_ms > now)
                .map(|b| b.source)
                .collect(),
        };
        let query = serde_json::to_value(&saved.query).map_err(|e| RunError::Store(e.into()))?;
        let run_id = self.store.with(|s| s.scheduler().start_run(id, &query, now)).map_err(RunError::Store)?;
        token.run_id.store(run_id, Ordering::SeqCst);
        let job = RunJob { store: self.store.clone(), clock: self.clock.clone(), runner: self.runner.clone(), saved, run_id, started_ms: now, skip };
        let mut handle = tokio::task::spawn_blocking(move || {
            let _claim = claim;
            let _permit = permit;
            job.execute()
        });
        let ended = |status: RunStatus, note: String| self.abandon(run_id, status, note);
        tokio::select! {
            r = &mut handle => Ok(match r {
                Ok(out) => out,
                Err(e) => ended(RunStatus::Failed, format!("the run stopped unexpectedly ({e})")),
            }),
            _ = token.notify.notified() => Ok(ended(RunStatus::Cancelled, CANCELLED_NOTE.into())),
            _ = tokio::time::sleep(self.run_timeout) => Ok(ended(RunStatus::Failed, format!("timed out after {} s; the next search runs", self.run_timeout.as_secs_f32().round()))),
        }
    }

    /// End a run from outside its thread (cancel, timeout, panic), unless it already finished; the
    /// outcome is what the store then holds.
    fn abandon(&self, run_id: i64, status: RunStatus, note: String) -> RunOutcome {
        let at = self.clock.now_ms();
        let detail = RunDetail { note: Some(note), ..Default::default() };
        let res = self.store.with(|s| {
            s.transaction(|s| {
                let repo = s.scheduler();
                if repo.run(run_id)?.is_some_and(|r| r.status == RunStatus::Running) {
                    repo.finish_run(run_id, status, at, 0, &detail)?;
                }
                repo.run(run_id)
            })
        });
        match res {
            Ok(Some(r)) => RunOutcome::from_run(&r, None),
            Ok(None) | Err(_) => RunOutcome { run_id: Some(run_id), status, note: detail.note, ..RunOutcome::not_started() },
        }
    }

    /// Cancel a running (or waiting) run of `id`. False when none is running. A started run is
    /// recorded as cancelled here, so the cancel stands even when the caller waiting for the run
    /// has gone (the HUD stops waiting right after it asks); a late answer is then not stored.
    pub fn cancel(&self, id: i64) -> bool {
        let token = crate::server::lock(&self.running).get(&id).cloned();
        let Some(t) = token else { return false };
        t.cancel();
        let run_id = t.run_id.load(Ordering::SeqCst);
        if run_id > 0 {
            self.abandon(run_id, RunStatus::Cancelled, CANCELLED_NOTE.into());
        }
        true
    }

    pub fn is_running(&self, id: i64) -> bool {
        crate::server::lock(&self.running).contains_key(&id)
    }

    /// Retrain the learned model when [`clock::retrain_due`] says so (skipped while another
    /// retrain runs). The gate decides whether the new model is used. Returns whether it ran.
    pub async fn retrain_if_due(&self, startup: bool) -> bool {
        let now = self.clock.now_ms();
        let last = match self.store.with(|s| s.learning().latest()) {
            Ok(d) => d.map(|d| d.trained_ms),
            Err(e) => {
                eprintln!("scheduler: could not read the last retrain: {e:#}");
                return false;
            }
        };
        if !clock::retrain_due(now, self.clock.local_offset_ms(now), last, startup) {
            return false;
        }
        let Ok(permit) = self.retraining.clone().try_acquire_owned() else { return false };
        let store = self.store.clone();
        let done = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let prefs = store.with(|s| s.preferences().get())?.unwrap_or_default();
            store.with(|s| crate::learning::model::retrain(s, &prefs.weights, now)).map_err(|e| {
                let _ = store.with(|s| crate::learning::model::record_failure(s, &format!("{e:#}"), now));
                e
            })
        })
        .await;
        match done {
            Ok(Ok(_)) => true,
            Ok(Err(e)) => {
                eprintln!("scheduler: nightly retrain failed: {e:#}");
                true
            }
            Err(e) => {
                eprintln!("scheduler: nightly retrain stopped: {e}");
                false
            }
        }
    }

    /// After an index refresh (job-index D9): every enabled saved search that is due runs against
    /// the fresh index, one at a time (a search already running is left alone). Returns the ids that ran.
    pub async fn run_after_refresh(&self) -> Vec<i64> {
        let list = match self.store.with(|s| s.scheduler().list()) {
            Ok(l) => l,
            Err(e) => {
                eprintln!("scheduler: could not read the saved searches: {e:#}");
                return vec![];
            }
        };
        let now = self.clock.now_ms();
        let mut ran = vec![];
        // Only searches that are due: a daily search stays daily (it then reads the fresh index).
        for s in list.into_iter().filter(|s| s.is_due(now)) {
            match self.run(s.id, Trigger::AfterRefresh).await {
                Ok(_) => ran.push(s.id),
                Err(RunError::AlreadyRunning | RunError::NotFound | RunError::NotDue) => {}
                Err(e) => eprintln!("scheduler: saved search {} after the index refresh: {e}", s.id),
            }
        }
        ran
    }

    /// The background task: [`Scheduler::start`] and a first [`Scheduler::tick`], then a tick
    /// every `every`. One task; runs never overlap.
    pub fn spawn(self: Arc<Self>, every: Duration) -> tokio::task::JoinHandle<()> {
        self.background.store(true, Ordering::SeqCst);
        tokio::spawn(async move {
            self.start().await;
            loop {
                // A panicking tick is logged; the next one runs as usual (desktop-shell-macos D11).
                let s = self.clone();
                if crate::core::crash::catch(async move { s.tick().await }).await.is_none() {
                    eprintln!("a saved-search tick panicked; the scheduler keeps running");
                }
                tokio::time::sleep(every).await;
            }
        })
    }
}

impl RunOutcome {
    fn not_started() -> RunOutcome {
        RunOutcome {
            run_id: None,
            status: RunStatus::Cancelled,
            result_count: 0,
            new_count: 0,
            notification_id: None,
            errors: vec![],
            skipped: vec![],
            note: Some("Cancelled before it started.".into()),
        }
    }

    fn from_run(r: &ScheduledRun, notification_id: Option<i64>) -> RunOutcome {
        RunOutcome {
            run_id: Some(r.id),
            status: r.status,
            result_count: r.result_count,
            new_count: r.new_count,
            notification_id,
            errors: r.detail.errors.clone(),
            skipped: r.detail.skipped.clone(),
            note: r.detail.note.clone(),
        }
    }
}

/// The blocking part of a run: ask the sources (no store lock held), then store everything in
/// one transaction, unless the run was cancelled or timed out meanwhile.
struct RunJob {
    store: SharedStore,
    clock: Arc<dyn Clock>,
    runner: Arc<dyn Runner>,
    saved: SavedSearch,
    run_id: i64,
    started_ms: u64,
    skip: HashSet<String>,
}

impl RunJob {
    fn execute(self) -> RunOutcome {
        let q = Query { q: self.saved.query.q.clone(), location: self.saved.query.location.clone(), remote_only: self.saved.query.remote_only, ..Default::default() };
        let found = self.runner.search(&q, &self.skip);
        let res = self.store.with(|s| s.transaction(|s| self.persist(s, found)));
        match res {
            Ok(Some(out)) => out,
            // Cancelled or timed out first: report what the store holds.
            Ok(None) => match self.store.with(|s| s.scheduler().run(self.run_id)) {
                Ok(Some(r)) => RunOutcome::from_run(&r, None),
                _ => RunOutcome::not_started(),
            },
            Err(e) => {
                let note = format!("could not store the results: {e:#}");
                let detail = RunDetail { note: Some(note.clone()), ..Default::default() };
                let _ = self.store.with(|s| s.scheduler().finish_run(self.run_id, RunStatus::Failed, self.clock.now_ms(), 0, &detail));
                RunOutcome { run_id: Some(self.run_id), status: RunStatus::Failed, note: Some(note), ..RunOutcome::not_started() }
            }
        }
    }

    fn persist(&self, s: &Store, found: anyhow::Result<SearchResult>) -> anyhow::Result<Option<RunOutcome>> {
        let repo = s.scheduler();
        if !repo.run(self.run_id)?.is_some_and(|r| r.status == RunStatus::Running) {
            return Ok(None);
        }
        let now = self.clock.now_ms();
        let r = match found {
            Ok(r) => r,
            Err(e) => {
                let detail = RunDetail { note: Some(format!("{e:#}").chars().take(300).collect()), ..Default::default() };
                repo.finish_run(self.run_id, RunStatus::Failed, now, 0, &detail)?;
                return Ok(Some(RunOutcome::from_run(&repo.run(self.run_id)?.context("run vanished")?, None)));
            }
        };
        let jobs = s.jobs();
        let mut seen = Vec::with_capacity(r.results.len());
        if r.from_index {
            // An index search (job-index D9): every result is stored already. New = first seen
            // since this saved search last ran (or since it was made), unless matched before.
            let since = self.saved.last_run_ms.unwrap_or(self.saved.created_ms);
            for l in &r.results {
                let first = jobs.get(&l.id)?.map(|j| j.first_seen_ms);
                let dismissed = jobs.find_feedback(Some(&l.id), None, FeedbackKind::Dismiss)?.is_some();
                let matched_before: bool = s.conn().query_row(
                    "SELECT EXISTS (SELECT 1 FROM job_matches m JOIN search_runs r ON r.id = m.search_run_id WHERE m.job_id = ?1 AND r.saved_search_id = ?2 AND r.id <> ?3)",
                    rusqlite::params![l.id, self.saved.id, self.run_id],
                    |r| r.get(0),
                )?;
                seen.push(notify::Seen { known: matched_before || first.is_none_or(|t| t < since), dismissed });
                let (features, explanation) = match &l.explanation {
                    Some(e) => (crate::learning::feedback::snapshot_of(&e.features), serde_json::to_value(e)?),
                    None => (serde_json::json!({}), serde_json::json!({})),
                };
                jobs.record_match(&NewMatch { job_id: l.id.clone(), search_run_id: Some(self.run_id), score: l.fit, features, explanation, scored_ms: now })?;
            }
        }
        for l in r.results.iter().filter(|_| !r.from_index) {
            let by_url = jobs.get(&l.id)?.is_some();
            let key = crate::jobsearch::dedup_key(&l.company, &l.title, &l.location);
            let by_role = jobs.find_by_dedup_key(&key)?;
            let dismissed = jobs.find_feedback(Some(&l.id), None, FeedbackKind::Dismiss)?.is_some();
            seen.push(notify::Seen { known: by_url || by_role.is_some(), dismissed });
            // The same role under another URL: that stored job was seen again too.
            if let Some(mut old) = by_role.filter(|o| o.id != l.id) {
                old.last_seen_ms = now;
                jobs.upsert(&old)?;
            }
            jobs.upsert(&JobRecord::from_listing(l, now))?;
            let (features, explanation) = match &l.explanation {
                Some(e) => (crate::learning::feedback::snapshot_of(&e.features), serde_json::to_value(e)?),
                None => (serde_json::json!({}), serde_json::json!({})),
            };
            jobs.record_match(&NewMatch { job_id: l.id.clone(), search_run_id: Some(self.run_id), score: l.fit, features, explanation, scored_ms: now })?;
        }
        let new = notify::new_matches(&r.results, &seen, f64::from(self.saved.min_score));

        // Backoff: each failing source waits longer; each source that answered is reset.
        let interval = self.saved.interval_ms();
        let previous: HashMap<String, u32> = repo.backoffs(self.saved.id)?.into_iter().map(|b| (b.source, b.failures)).collect();
        let errors: Vec<SourceFailure> = r.errors.iter().map(|e| SourceFailure { source: e.source.clone(), error: e.error.clone() }).collect();
        for e in &errors {
            let failures = previous.get(&e.source).copied().unwrap_or(0).saturating_add(1);
            let retry_at_ms = self.started_ms + backoff::delay_ms(interval, failures);
            repo.set_backoff(self.saved.id, &SourceBackoff { source: e.source.clone(), failures, retry_at_ms, error: e.error.clone() })?;
        }
        for source in r.searched.iter().filter(|s| !errors.iter().any(|e| &e.source == *s)) {
            repo.clear_backoff(self.saved.id, source)?;
        }

        let detail = RunDetail { new: new.iter().map(|l| l.id.clone()).collect(), skipped: r.skipped.iter().chain(r.waiting.iter().map(|w| &w.source)).cloned().collect(), errors, note: None };
        repo.finish_run(self.run_id, RunStatus::Ok, now, r.results.len(), &detail)?;
        let notification_id = match notify::top(&new) {
            Some(top) => {
                let id = repo.notify(&NewNotification {
                    saved_search_id: Some(self.saved.id),
                    search_run_id: Some(self.run_id),
                    query_text: self.saved.query.q.clone(),
                    count: new.len(),
                    top_job_id: Some(top.id.clone()),
                    top_title: top.title.clone(),
                    top_company: top.company.clone(),
                    top_score: top.fit,
                    created_ms: now,
                })?;
                repo.prune_notifications(NOTIFICATIONS_KEPT)?;
                Some(id)
            }
            None => None,
        };
        repo.prune_runs(self.saved.id, RUNS_KEPT)?;
        Ok(Some(RunOutcome::from_run(&repo.run(self.run_id)?.context("run vanished")?, notification_id)))
    }
}
