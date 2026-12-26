//! The auto-apply session runner (add-auto-apply D5, D6, D19-D22): one session at a time, on its
//! own thread, owning the browser driver. API handlers talk to it through a command channel and
//! read a shared snapshot; the runner publishes events (D27) on a broadcast channel and a ring
//! buffer for replay.
//!
//! The one rule above all: the submit click happens only in [`Runner::handle_submit`], for a
//! `Submit` command carrying the current `review_rev` and `confirm: true`, after the form was
//! re-checked and the pending audit entry was written. Nothing else in auto-apply submits.
//!
//! A confirmation the app didn't click for (the user submitted in Brave) is recorded as
//! `submitted_by: you_in_brave`, but the mission is NOT marked Applied until the user presses
//! "Mark as Applied" (`POST /api/apply/sessions/{sid}/mark-applied`; the user's decision on
//! 2026-12-07, amending D20).
//!
//! Logs name states, codes and counts only: never values, labels, URLs or file paths.

use super::adapters::{adapter, markers_json, Ats, AtsAdapter, Listing};
use super::agent::{self, ClaudeMark};
use super::defaults::{check_text, ApplyDefaults, EeoChoice, FillAll};
use super::detect::{company_for, detect, DetectEnv};
use super::driver::{Driver, DriverError, DriverFactory};
use super::{lease, navigate};
use super::fields::{
    self, classify, decline_option, eeo_default_key, guard, guard_note, yes_no_option, Control, CoverState, Docs, FieldGroup, FieldKey, FieldSource, FieldStatus, ResolveCtx,
    Resolved, ScannedField, SelectOption,
};
use super::state::{allowed, Ev, St};
use super::{js, Timeouts};
use crate::engine::Paths;
use crate::generate::document::GenInput;
use crate::keywords::Lexicon;
use crate::profile::Profile;
use crate::store::apply::{FieldSummary, Finish, NewAttempt};
use crate::store::audit::{AuditKind, AuditOutcome};
use crate::store::SharedStore;
use crate::tracker::{now_ms, Application, Tracker};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};
use std::time::{Duration, Instant};
use url::Url;

/// Events kept for replay (D27).
pub const RING: usize = 200;
/// Broadcast capacity (D5).
pub const CHANNEL: usize = 256;
/// Most overrides in one request.
pub const MAX_OVERRIDES: usize = 50;
/// The profile folder and the screenshots folder under the data directory (D22).
pub const BROWSER_DIR: &str = super::browser::PROFILE_DIR;
pub const SHOTS_DIR: &str = "apply";

/// Most pages of a multi-step form (apply-agent A6).
pub const MAX_PAGES: u32 = 8;

const NO_CONFIRMATION: &str = "We couldn't see a confirmation. Check the auto-apply window: if it was sent, set the status to Applied yourself.";

/// Renders (or finds) an approved cover letter's PDF by document id.
pub type CoverPdf = Arc<dyn Fn(&str) -> anyhow::Result<PathBuf> + Send + Sync>;

pub struct ApplyConfig {
    pub data_dir: PathBuf,
    /// `output/`: the only folder uploads may come from (D4).
    pub out_dir: PathBuf,
    /// profile.toml and the lexicon.
    pub paths: Paths,
    pub timeouts: Timeouts,
    pub detect: DetectEnv,
    pub cover_pdf: CoverPdf,
}

// ------------------------------------------------------------------ the snapshot (D26)

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ApplyField {
    pub id: String,
    pub key: FieldKey,
    pub group: FieldGroup,
    pub control: Control,
    pub label: String,
    pub required: bool,
    pub value: String,
    pub options: Option<Vec<SelectOption>>,
    pub max_length: Option<u32>,
    pub source: FieldSource,
    pub status: FieldStatus,
    pub blocking: bool,
    pub note: Option<String>,
    pub site_error: Option<String>,
    pub can_save_default: bool,
    pub can_decline: bool,
    pub draft_doc_id: Option<String>,
    pub draft_version: Option<u64>,
    /// How Claude was involved (apply-agent A8): matched the kind, or drafted the value.
    pub claude: Option<ClaudeMark>,
    /// Filled only because "Let Claude fill every field" is on (A7).
    pub by_setting: bool,
    /// The page of a multi-step form it is on (0 = the first, A6).
    pub page: u32,
    /// On an earlier page: shown, not editable.
    pub locked: bool,
}

/// Claude's part in this session (A3, A8): counts only.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ClaudeInfo {
    /// A Claude provider was connected when the session started.
    pub connected: bool,
    /// Fields sent to Claude so far.
    pub asked: usize,
    /// Fields whose value came through a Claude decision.
    pub used: usize,
    /// The last call failed or timed out: those fields keep the deterministic result.
    pub failed: bool,
    /// Calls made (apply-agent-context: at most one plan and one repair per page).
    #[serde(default)]
    pub calls: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Blocking {
    pub field_id: String,
    pub reason: FieldStatus,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Counts {
    pub filled: usize,
    pub needs_you: usize,
    pub skipped: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ResumeDoc {
    pub file: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CoverDoc {
    pub status: String,
    pub doc_id: Option<String>,
    pub version: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Documents {
    pub resume: ResumeDoc,
    pub cover_letter: CoverDoc,
    pub answers_approved_id: Option<String>,
    pub answers_draft_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Handoff {
    pub reason: String,
    pub message: String,
    pub submit_clicked: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SiteError {
    pub field_id: Option<String>,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ResultView {
    pub submitted_ms: u64,
    /// `app` (the user's Submit in the card) or `you_in_brave`.
    pub submitted_by: String,
    pub attempt_id: String,
    pub screenshot_url: Option<String>,
    pub warnings: Vec<String>,
    /// The mission is marked Applied.
    pub applied: bool,
    /// `you_in_brave`: waiting for the user's "Mark as Applied" click.
    pub needs_mark_applied: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SessionError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Progress {
    pub done: usize,
    pub total: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    pub session_id: String,
    pub attempt_id: String,
    pub app_id: String,
    pub job: String,
    pub company: String,
    pub ats: Ats,
    pub ats_label: String,
    pub listing_url: String,
    pub apply_url: String,
    pub target_host: String,
    pub employer: String,
    pub state: St,
    pub state_since_ms: u64,
    pub started_ms: u64,
    pub step: String,
    pub progress: Option<Progress>,
    pub review_rev: u64,
    pub fields: Vec<ApplyField>,
    pub blocking: Vec<Blocking>,
    pub counts: Counts,
    pub documents: Documents,
    pub handoff: Option<Handoff>,
    pub site_errors: Vec<SiteError>,
    pub result: Option<ResultView>,
    pub error: Option<SessionError>,
    pub can_cancel: bool,
    pub can_submit: bool,
    pub submit_label: String,
    pub cooldown_until_ms: Option<u64>,
    pub event_seq: u64,
    pub claude: ClaudeInfo,
    /// "Let Claude fill every field" was on when filling started (A7).
    pub fill_all: bool,
    /// Pages of a multi-step form already done (A6).
    pub pages_done: u32,
    /// "Page 2 of ~3: filled 7, 2 need you" on a multi-step form (apply-agent-context B).
    #[serde(default)]
    pub page_line: Option<String>,
    /// How the app got from the listing to the form ([`navigate`]).
    #[serde(default)]
    pub trail: Vec<navigate::TrailStep>,
    /// The form is filled in and its CAPTCHA box waits for the user: no Submit until it's done.
    #[serde(default)]
    pub captcha_waiting: bool,
}

/// One event (D27): never values, labels or URLs.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ApplyEvent {
    pub seq: u64,
    pub session_id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub state: St,
    pub step: String,
    pub progress: Option<Progress>,
    pub review_rev: u64,
    pub at_ms: u64,
}

// ------------------------------------------------------------------ errors and requests

/// An API-shaped error: status, machine code, sentence and extra body keys (D26).
#[derive(Clone, Debug)]
pub struct ApplyError {
    pub status: u16,
    pub code: &'static str,
    pub message: String,
    pub extra: Map<String, Value>,
}

impl ApplyError {
    pub fn new(status: u16, code: &'static str, message: impl Into<String>) -> Self {
        ApplyError { status, code, message: message.into(), extra: Map::new() }
    }

    pub fn with(mut self, k: &str, v: Value) -> Self {
        self.extra.insert(k.to_string(), v);
        self
    }

    pub fn bad_state(st: St) -> Self {
        let what = match st {
            St::Detecting | St::Opening => "while auto-apply is starting",
            St::Filling => "while auto-apply is filling the form",
            St::Review | St::NeedsInput => "while the form is waiting for review",
            St::Handoff => "while the browser is waiting for you",
            St::Submitting => "while the application is being sent",
            St::Submitted => "after the application was sent",
            St::Failed => "after auto-apply stopped",
            St::Cancelled => "after auto-apply was cancelled",
        };
        ApplyError::new(409, "bad_state", format!("That can't be done {what}.")).with("state", json!(st.as_str()))
    }

    fn no_session() -> Self {
        ApplyError::new(404, "no_session", "That auto-apply session has ended.")
    }
}

impl std::fmt::Display for ApplyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.message, self.code)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Override {
    pub field_id: String,
    pub action: String,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub save_to_defaults: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OverridesRequest {
    pub review_rev: u64,
    pub overrides: Vec<Override>,
}

type Reply = Sender<Result<Snapshot, ApplyError>>;

enum Cmd {
    Overrides(OverridesRequest, Reply),
    Rescan(Reply),
    Submit(u64, Reply),
    Cancel,
    Focus(Reply),
}

// ------------------------------------------------------------------ the session

struct Session {
    id: String,
    snap: RwLock<Snapshot>,
    tx: Mutex<Sender<Cmd>>,
    cancel: Arc<AtomicBool>,
    events: tokio::sync::broadcast::Sender<ApplyEvent>,
    ring: Mutex<VecDeque<ApplyEvent>>,
    seq: AtomicU64,
    finished: Mutex<Option<Instant>>,
    /// The runner thread still holds the browser.
    alive: AtomicBool,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Session {
    fn snapshot(&self) -> Snapshot {
        self.snap.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn update(&self, f: impl FnOnce(&mut Snapshot)) -> Snapshot {
        let mut s = self.snap.write().unwrap_or_else(|e| e.into_inner());
        f(&mut s);
        s.clone()
    }

    /// Publish one event made from the current snapshot.
    fn emit(&self, kind: &str) {
        let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let s = self.update(|s| s.event_seq = seq);
        let e = ApplyEvent { seq, session_id: self.id.clone(), kind: kind.to_string(), state: s.state, step: s.step.clone(), progress: s.progress.clone(), review_rev: s.review_rev, at_ms: now_ms() };
        {
            let mut ring = lock(&self.ring);
            if ring.len() >= RING {
                ring.pop_front();
            }
            ring.push_back(e.clone());
        }
        let _ = self.events.send(e);
    }

    fn send(&self, c: Cmd) -> bool {
        lock(&self.tx).send(c).is_ok()
    }
}

/// The app-wide auto-apply state: the factory, the config and the sessions.
pub struct ApplyState {
    cfg: Arc<ApplyConfig>,
    factory: Arc<dyn DriverFactory>,
    store: SharedStore,
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    active: Mutex<Option<Arc<Session>>>,
}

fn step_for(st: St) -> &'static str {
    match st {
        St::Detecting => "Starting the browser",
        St::Opening => "Opening the listing",
        St::Filling => "Reading the form",
        St::Review => "Ready to submit",
        St::NeedsInput => "Some fields need you",
        St::Handoff => "Waiting for you in the browser",
        St::Submitting => "Submitting",
        St::Submitted => "Application sent",
        St::Failed => "Auto-apply stopped",
        St::Cancelled => "Cancelled",
    }
}

/// The mission's listing, or why it can't be auto-applied.
pub fn listing_for(app: &Application, env: &DetectEnv) -> Result<Listing, &'static str> {
    let url = app.report.source.as_ref().map(|s| s.url.trim()).filter(|u| !u.is_empty()).ok_or("no_listing_url")?;
    if !Url::parse(url).is_ok_and(|u| matches!(u.scheme(), "http" | "https")) {
        return Err("no_listing_url");
    }
    detect(url, env).ok_or_else(|| {
        // D4: a job board whose terms forbid automation says so (the generic adapter refused it).
        let host = Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
        if crate::apply::adapters::generic::no_automation_portal(&host).is_some() {
            "portal_forbids_automation"
        } else {
            "unsupported_site"
        }
    })
}

/// desktop-security-hardening D4: the refusal for a portal whose terms forbid automation.
pub const NO_AUTOMATION_MESSAGE: &str = "This site's terms don't allow automated forms. Use Copy details instead.";

/// The company shown on the Submit button.
pub fn company_of(app: &Application, employer: &str) -> String {
    company_for(crate::store::missions::draft_role_company(Some(app), None, None).1.as_deref(), employer)
}

/// The mission's PDF, only when it is a PDF inside `out_dir`.
pub fn resume_in(app: &Application, out_dir: &Path) -> Option<PathBuf> {
    let root = out_dir.canonicalize().ok()?;
    let p = app.pdf.canonicalize().ok()?;
    (p.starts_with(&root) && p.is_file() && p.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf"))).then_some(p)
}

fn unavailable_msg(e: &DriverError) -> String {
    match e {
        DriverError::Unavailable(m) => m.clone(),
        _ => "The browser didn't start in time. Try again.".into(),
    }
}

impl ApplyState {
    /// Also closes attempts a previous process left running (D5: `server_restarted`).
    pub fn new(cfg: ApplyConfig, factory: Arc<dyn DriverFactory>, store: SharedStore) -> Self {
        match store.with(|s| s.apply_attempts().close_stale()) {
            Ok(n) if n > 0 => eprintln!("auto-apply: {n} unfinished attempt(s) marked failed (server_restarted)"),
            Ok(_) => {}
            Err(e) => eprintln!("auto-apply: could not close stale attempts: {e:#}"),
        }
        ApplyState { cfg: Arc::new(cfg), factory, store, sessions: Mutex::new(HashMap::new()), active: Mutex::new(None) }
    }

    pub fn config(&self) -> &ApplyConfig {
        &self.cfg
    }

    /// Whether the auto-apply browser can be used; the reason when not.
    pub fn browser(&self) -> Result<(), String> {
        self.factory.available()
    }

    /// The dedicated profile, held for a test launch or a reset: refused while a session (or a
    /// page read) has the browser.
    fn hold_profile(&self) -> Result<lease::Lease, ApplyError> {
        if let Some(id) = self.active_id() {
            return Err(ApplyError::new(409, "apply_busy", "Auto-apply is using the browser. Finish or cancel it first.").with("session_id", json!(id)));
        }
        let dir = self.cfg.data_dir.join(BROWSER_DIR);
        lease::try_acquire(&dir, lease::Holder::Apply).map_err(|h| match h {
            lease::Holder::Fetch => ApplyError::new(409, "browser_busy", lease::FETCH_HOLDS),
            lease::Holder::Apply => ApplyError::new(409, "apply_busy", "Auto-apply is using the browser. Finish or cancel it first."),
        })
    }

    /// Test: open a window (desktop-first-run D6). Launches the browser on the dedicated profile,
    /// then closes it. Nothing is opened but a blank page.
    pub fn test_browser(&self) -> Result<(), ApplyError> {
        let lease = self.hold_profile()?;
        self.factory.available().map_err(|why| ApplyError::new(503, "browser_unavailable", why))?;
        let dir = self.cfg.data_dir.join(BROWSER_DIR);
        match self.factory.launch(&dir, Arc::new(AtomicBool::new(false))) {
            Ok(mut d) => {
                d.close();
                drop(d);
                drop(lease);
                Ok(())
            }
            Err(DriverError::Timeout(_)) => Err(ApplyError::new(504, "browser_timeout", "The browser didn't open in time. Try again.")),
            Err(e) => Err(ApplyError::new(503, "browser_unavailable", unavailable_msg(&e))),
        }
    }

    /// Remove the dedicated profile (its sign-ins and cookies). Refused while it is in use.
    pub fn reset_browser_profile(&self) -> Result<(), ApplyError> {
        let _lease = self.hold_profile()?;
        let dir = self.cfg.data_dir.join(BROWSER_DIR);
        if super::browser::profile_in_use(&dir) {
            return Err(ApplyError::new(409, "browser_busy", super::browser::PROFILE_IN_USE));
        }
        match std::fs::remove_dir_all(&dir) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(ApplyError::new(500, "internal", "The auto-apply profile couldn't be removed. Try again.")),
            _ => Ok(()),
        }
    }

    /// The running session's id, if any.
    pub fn active_id(&self) -> Option<String> {
        lock(&self.active).as_ref().filter(|s| !s.snapshot().state.terminal()).map(|s| s.id.clone())
    }

    fn session(&self, sid: &str) -> Result<Arc<Session>, ApplyError> {
        let mut map = lock(&self.sessions);
        let keep = self.cfg.timeouts.keep_finished;
        // A hand-sent session still waiting for "Mark as Applied" stays readable until clicked
        // (or replaced by a new session).
        map.retain(|_, s| lock(&s.finished).is_none_or(|t| t.elapsed() < keep) || s.snapshot().result.is_some_and(|r| r.needs_mark_applied));
        map.get(sid).cloned().ok_or_else(ApplyError::no_session)
    }

    /// D26 #4: the session that is still running, or one that was sent in Brave by the user and
    /// still waits for "Mark as Applied" (while it is readable).
    pub fn current(&self) -> Option<Snapshot> {
        let s = lock(&self.active).clone()?;
        let snap = s.snapshot();
        let pending = snap.result.as_ref().is_some_and(|r| r.needs_mark_applied);
        if !snap.state.terminal() || (pending && self.session(&snap.session_id).is_ok()) {
            Some(snap)
        } else {
            None
        }
    }

    pub fn get(&self, sid: &str) -> Result<Snapshot, ApplyError> {
        Ok(self.session(sid)?.snapshot())
    }

    /// D32: when this mission may already have been applied to: the newest submit click by the app
    /// (an `apply` audit entry about it is written before every click) or confirmation the user sent
    /// in Brave. `(at_ms, by)`, `by` being `app` or `you_in_brave`.
    pub fn maybe_applied(&self, app_id: &str) -> Option<(u64, &'static str)> {
        self.maybe_applied_checked(app_id).ok().flatten()
    }

    /// `maybe_applied`, with the store's errors: start fails closed when it can't tell.
    fn maybe_applied_checked(&self, app_id: &str) -> anyhow::Result<Option<(u64, &'static str)>> {
        // Mark as Applied records the user's own send ("Sent in the browser by you: …", or "Sent in
        // Brave by you: …" before desktop-first-run), not a click.
        let audit = self.store.with(|s| s.audit().latest_at_for(AuditKind::Apply, app_id))?;
        let (clicked, marked) = match audit {
            Some((at, summary)) if summary.starts_with(MARKED_PREFIX) || summary.starts_with(MARKED_PREFIX_BEFORE) => (None, Some(at)),
            Some((at, _)) => (Some(at), None),
            None => (None, None),
        };
        let by_hand = self.store.with(|s| s.apply_attempts().latest_hand_sent_ms(app_id))?.max(marked);
        Ok(match (clicked, by_hand) {
            (Some(c), Some(h)) if h >= c => Some((h, "you_in_brave")),
            (Some(c), _) => Some((c, "app")),
            (None, Some(h)) => Some((h, "you_in_brave")),
            (None, None) => None,
        })
    }

    /// D26 #3: check the preconditions, record the attempt and start the runner. A mission that may
    /// already have been applied to (D32) is refused with `maybe_applied`.
    pub fn start(&self, app: &Application) -> Result<Snapshot, ApplyError> {
        self.start_confirmed(app, false)
    }

    /// D26 #3 and D32: `confirm` is the user's "Apply again anyway" after the warning.
    pub fn start_confirmed(&self, app: &Application, confirm: bool) -> Result<Snapshot, ApplyError> {
        self.start_with(app, confirm, None)
    }

    /// D26 #3 with the connected Claude provider (apply-agent A3): the form agent asks it about
    /// the fields the deterministic pass couldn't fill. None: today's rules only.
    pub fn start_with(&self, app: &Application, confirm: bool, provider: Option<Arc<dyn crate::ai::Provider>>) -> Result<Snapshot, ApplyError> {
        // The refusals that need no browser come first: a refused start changes nothing, not even the
        // window of a failed session the user was told to check (D32, review round 1).
        let listing = listing_for(app, &self.cfg.detect).map_err(|code| match code {
            "no_listing_url" => ApplyError::new(422, "no_listing_url", "This mission has no job link, so it can't be auto-applied."),
            "portal_forbids_automation" => ApplyError::new(422, "portal_forbids_automation", NO_AUTOMATION_MESSAGE),
            _ => ApplyError::new(422, "unsupported_site", "Auto-apply needs a secure (https) job link it can open. Use Copy application details for this one."),
        })?;
        // Sent by the app, or sent in Brave and then marked Applied: no second application. A
        // hand-sent one the user never marked asks first (D32).
        let done = self.store.with(|s| s.apply_attempts().latest_submitted(&app.id)).map_err(|_| ApplyError::new(500, "internal", "Something went wrong. Try again."))?;
        if let Some(done) = done.filter(|d| d.submitted_by.as_deref() == Some("app") || app.status != crate::tracker::Status::Generated) {
            return Err(ApplyError::new(409, "already_submitted", "This application was already sent with auto-apply.").with("attempt_id", json!(done.id)));
        }
        if !confirm {
            let maybe = self.maybe_applied_checked(&app.id).map_err(|_| ApplyError::new(500, "internal", "Couldn't check whether this application was sent before. Try again."))?;
            if let Some((at_ms, by)) = maybe {
                let company = company_of(app, &listing.employer);
                let msg = format!("You may have already applied to {company} on {}. Start again only if you want to send a second application.", ymd(at_ms));
                return Err(ApplyError::new(409, "maybe_applied", msg).with("at_ms", json!(at_ms)).with("by", json!(by)).with("company", json!(company)));
            }
        }
        // A failed session's window closes when a new one starts (its profile lock with it). The
        // wait happens without holding `active`, so status reads never stall behind it.
        let previous = lock(&self.active).clone();
        if let Some(a) = previous.filter(|a| a.snapshot().state.terminal() && a.alive.load(Ordering::SeqCst)) {
            a.send(Cmd::Cancel);
            let until = Instant::now() + Duration::from_secs(5);
            while a.alive.load(Ordering::SeqCst) && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        let mut active = lock(&self.active);
        if let Some(a) = active.as_ref() {
            if !a.snapshot().state.terminal() {
                return Err(ApplyError::new(409, "apply_busy", "Another application is in progress. Finish or cancel it first.").with("session_id", json!(a.id)));
            }
        }
        let resume = resume_in(app, &self.cfg.out_dir).ok_or_else(|| ApplyError::new(422, "resume_missing", "The tailored resume PDF for this mission is missing. Rebuild it first."))?;
        self.factory.available().map_err(|why| ApplyError::new(503, "browser_unavailable", why))?;
        let id = super::new_attempt_id();
        let now = now_ms();
        self.store
            .with(|s| {
                s.apply_attempts().insert(&NewAttempt {
                    id: &id,
                    app_id: &app.id,
                    ats: listing.ats.as_str(),
                    listing_url: listing.listing_url.as_str(),
                    target_host: &listing.target_host,
                    state: St::Detecting.as_str(),
                    started_ms: now,
                })
            })
            .map_err(|_| ApplyError::new(500, "internal", "The attempt couldn't be recorded. Try again."))?;
        let company = company_of(app, &listing.employer);
        let snap = Snapshot {
            session_id: id.clone(),
            attempt_id: id.clone(),
            app_id: app.id.clone(),
            job: app.job.clone(),
            company: company.clone(),
            ats: listing.ats,
            ats_label: listing.ats.label().to_string(),
            listing_url: listing.listing_url.to_string(),
            apply_url: listing.apply_url.to_string(),
            target_host: listing.target_host.clone(),
            employer: listing.employer.clone(),
            state: St::Detecting,
            state_since_ms: now,
            started_ms: now,
            step: step_for(St::Detecting).into(),
            progress: None,
            review_rev: 0,
            fields: vec![],
            blocking: vec![],
            counts: Counts::default(),
            documents: Documents {
                resume: ResumeDoc { file: resume.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default() },
                cover_letter: CoverDoc { status: "none".into(), doc_id: None, version: None },
                answers_approved_id: None,
                answers_draft_id: None,
            },
            handoff: None,
            site_errors: vec![],
            result: None,
            error: None,
            can_cancel: true,
            can_submit: false,
            submit_label: format!("Submit application to {company}"),
            cooldown_until_ms: None,
            event_seq: 0,
            claude: ClaudeInfo { connected: provider.is_some(), ..Default::default() },
            fill_all: false,
            pages_done: 0,
            page_line: None,
            trail: vec![],
            captcha_waiting: false,
        };
        let (tx, rx) = mpsc::channel();
        let (events, _) = tokio::sync::broadcast::channel(CHANNEL);
        let session = Arc::new(Session {
            id: id.clone(),
            snap: RwLock::new(snap),
            tx: Mutex::new(tx),
            cancel: Arc::new(AtomicBool::new(false)),
            events,
            ring: Mutex::new(VecDeque::new()),
            seq: AtomicU64::new(0),
            finished: Mutex::new(None),
            alive: AtomicBool::new(true),
        });
        session.emit("snapshot");
        lock(&self.sessions).insert(id.clone(), session.clone());
        *active = Some(session.clone());
        drop(active);
        eprintln!("auto-apply: session started ({})", listing.ats.as_str());
        let mut runner = Runner::new(session.clone(), self.cfg.clone(), self.factory.clone(), self.store.clone(), app.clone(), listing, resume, rx);
        runner.provider = provider;
        let spawned = std::thread::Builder::new().name("auto-apply".into()).spawn(move || runner.run());
        if spawned.is_err() {
            return Err(ApplyError::new(500, "internal", "Couldn't start auto-apply. Try again."));
        }
        Ok(session.snapshot())
    }

    /// Send a command and wait for the runner's answer (D5: at most the command timeout).
    fn ask(&self, sid: &str, make: impl FnOnce(Reply) -> Cmd) -> Result<Snapshot, ApplyError> {
        let s = self.session(sid)?;
        let (tx, rx) = mpsc::channel();
        if !s.alive.load(Ordering::SeqCst) || !s.send(make(tx)) {
            return Err(ApplyError::bad_state(s.snapshot().state));
        }
        match rx.recv_timeout(self.cfg.timeouts.command) {
            Ok(r) => r,
            Err(RecvTimeoutError::Timeout) => Err(ApplyError::new(504, "runner_timeout", "The browser didn't respond in time. Try again.")),
            Err(RecvTimeoutError::Disconnected) => Err(ApplyError::bad_state(s.snapshot().state)),
        }
    }

    pub fn overrides(&self, sid: &str, req: &OverridesRequest) -> Result<Snapshot, ApplyError> {
        let req = req.clone();
        self.ask(sid, |r| Cmd::Overrides(req, r))
    }

    pub fn rescan(&self, sid: &str) -> Result<Snapshot, ApplyError> {
        self.ask(sid, Cmd::Rescan)
    }

    /// D19. `confirm` must be true; the runner checks the rest.
    pub fn submit(&self, sid: &str, review_rev: u64, confirm: bool) -> Result<Snapshot, ApplyError> {
        let s = self.session(sid)?;
        let snap = s.snapshot();
        if snap.state == St::NeedsInput && !snap.blocking.is_empty() {
            return Err(blocked_fields(&snap.blocking));
        }
        if snap.state != St::Review {
            return Err(ApplyError::bad_state(snap.state));
        }
        if review_rev != snap.review_rev {
            return Err(rev_conflict(snap.review_rev));
        }
        if !confirm {
            return Err(ApplyError::new(400, "bad_request", "Confirm that you want to send this application."));
        }
        self.ask(sid, |r| Cmd::Submit(review_rev, r))
    }

    pub fn focus(&self, sid: &str) -> Result<Snapshot, ApplyError> {
        self.ask(sid, Cmd::Focus)
    }

    /// D5: allowed before the submit click; on a failed session it closes the window.
    pub fn cancel(&self, sid: &str) -> Result<Snapshot, ApplyError> {
        let s = self.session(sid)?;
        let snap = s.snapshot();
        let clicked = snap.handoff.as_ref().is_some_and(|h| h.submit_clicked);
        if snap.state == St::Submitting || (clicked && !snap.state.terminal()) {
            return Err(ApplyError::new(409, "too_late", "The application is being sent: it can't be cancelled now."));
        }
        if matches!(snap.state, St::Submitted | St::Cancelled) || (snap.state == St::Failed && !s.alive.load(Ordering::SeqCst)) {
            return Err(ApplyError::bad_state(snap.state));
        }
        // While the runner is busy (starting, filling) the flag interrupts it; once it waits for
        // the user, Cancel is a command handled in order with Submit, so a cancel never claims
        // "nothing was sent" about a click that already happened.
        if matches!(snap.state, St::Detecting | St::Opening | St::Filling) {
            s.cancel.store(true, Ordering::SeqCst);
        }
        s.send(Cmd::Cancel);
        let until = Instant::now() + self.cfg.timeouts.command;
        loop {
            let now = s.snapshot();
            if snap.state != St::Failed && (matches!(now.state, St::Submitting | St::Submitted) || now.handoff.as_ref().is_some_and(|h| h.submit_clicked)) {
                return Err(ApplyError::new(409, "too_late", "The application is being sent: it can't be cancelled now."));
            }
            let done = if snap.state == St::Failed { !s.alive.load(Ordering::SeqCst) } else { now.state.terminal() };
            if done {
                return Ok(now);
            }
            if Instant::now() >= until {
                return Err(ApplyError::new(504, "runner_timeout", "The browser didn't respond in time. Try again."));
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// The user's one click for a confirmation they sent in Brave themselves.
    pub fn mark_applied(&self, sid: &str) -> Result<Snapshot, ApplyError> {
        let s = self.session(sid)?;
        let snap = s.snapshot();
        // Claim the click under the snapshot's write lock: a double click records once.
        let mut claimed = false;
        s.update(|x| {
            if let Some(r) = x.result.as_mut().filter(|r| x.state == St::Submitted && r.needs_mark_applied && !r.applied) {
                r.needs_mark_applied = false;
                claimed = true;
            }
        });
        if !claimed {
            return Err(ApplyError::bad_state(snap.state));
        }
        let result = snap.result.clone().expect("claimed implies a result");
        let recorded = Tracker::load(self.store.clone()).and_then(|mut t| t.record_applied(&snap.app_id, snap.ats.as_str(), &snap.listing_url, &snap.attempt_id, result.submitted_ms));
        if let Err(e) = recorded {
            eprintln!("auto-apply: Mark as Applied not recorded: {e:#}");
            s.update(|x| {
                if let Some(r) = x.result.as_mut() {
                    r.needs_mark_applied = true;
                }
            });
            return Err(ApplyError::new(500, "internal", "Couldn't mark it Applied. Try again."));
        }
        let summary = format!("{MARKED_PREFIX}{}", audit_summary(&snap));
        if let Err(e) = self.store.with(|st| st.audit().record(AuditKind::Apply, &summary, Some(&snap.app_id))) {
            eprintln!("warning: the auto-apply audit entry could not be written: {e:#}");
        }
        let out = s.update(|x| {
            if let Some(r) = x.result.as_mut() {
                r.applied = true;
                r.needs_mark_applied = false;
            }
        });
        s.emit("done");
        Ok(out)
    }

    /// For the event stream: the current snapshot event, the events after `after` and a receiver.
    pub fn subscribe(&self, sid: &str, after: Option<u64>) -> Result<(ApplyEvent, Vec<ApplyEvent>, tokio::sync::broadcast::Receiver<ApplyEvent>), ApplyError> {
        let s = self.session(sid)?;
        let rx = s.events.subscribe();
        let snap = s.snapshot();
        let first = ApplyEvent { seq: snap.event_seq, session_id: s.id.clone(), kind: "snapshot".into(), state: snap.state, step: snap.step.clone(), progress: snap.progress.clone(), review_rev: snap.review_rev, at_ms: now_ms() };
        let replay = lock(&s.ring).iter().filter(|e| after.is_some_and(|a| e.seq > a)).cloned().collect();
        Ok((first, replay, rx))
    }

    /// Delete everything (D22): cancel any session and close its browser, then wait for it.
    pub fn shut_down(&self) {
        let sessions: Vec<Arc<Session>> = lock(&self.sessions).values().cloned().collect();
        for s in &sessions {
            s.cancel.store(true, Ordering::SeqCst);
            s.send(Cmd::Cancel);
        }
        let until = Instant::now() + Duration::from_secs(5);
        while sessions.iter().any(|s| s.alive.load(Ordering::SeqCst)) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(5));
        }
        lock(&self.sessions).clear();
        *lock(&self.active) = None;
    }
}

/// D26 `blocked_fields`: "<n> field(s) need you before you can submit." with the list.
fn blocked_fields(blocking: &[Blocking]) -> ApplyError {
    let n = blocking.len();
    ApplyError::new(409, "blocked_fields", format!("{n} field{} need{} you before you can submit.", if n == 1 { "" } else { "s" }, if n == 1 { "s" } else { "" }))
        .with("blocking", serde_json::to_value(blocking).unwrap_or(Value::Null))
}

fn rev_conflict(rev: u64) -> ApplyError {
    ApplyError::new(409, "rev_conflict", "The form changed since you last looked. Check it again.").with("review_rev", json!(rev))
}

/// "Applied to <Company> via <ATS> (<host>): <n> fields: <k> profile, ..." with zero counts left out.
fn audit_summary(s: &Snapshot) -> String {
    let count = |srcs: &[FieldSource]| s.fields.iter().filter(|f| srcs.contains(&f.source) && f.status == FieldStatus::Filled).count();
    let parts: Vec<String> = [
        (count(&[FieldSource::Profile]), "profile"),
        (count(&[FieldSource::Resume]), "resume"),
        (count(&[FieldSource::CoverLetter]), "cover letter"),
        (count(&[FieldSource::ApprovedAnswer, FieldSource::DraftAnswer, FieldSource::ClaudeDraft]), "answers"),
        (count(&[FieldSource::Preference, FieldSource::Declined]), "preferences"),
        (count(&[FieldSource::You, FieldSource::Browser]), "you"),
    ]
    .into_iter()
    .filter(|(n, _)| *n > 0)
    .map(|(n, l)| format!("{n} {l}"))
    .collect();
    let company: String = s.company.chars().filter(|c| *c != '@').collect();
    format!("Applied to {company} via {} ({}): {} fields: {}", s.ats_label, s.target_host, s.fields.len(), parts.join(", "))
}

/// Whether the page still shows what was written. A rich-text box keeps its own line breaks and
/// spaces, so long answers compare by their words.
fn same_value(c: Control, a: &str, b: &str) -> bool {
    a == b || (c == Control::Textarea && a.split_whitespace().eq(b.split_whitespace()))
}

// ------------------------------------------------------------------ the runner

/// A field as the runner tracks it.
#[derive(Clone, Debug)]
struct RtField {
    view: ApplyField,
    selector: String,
    name: Option<String>,
    dom_id: Option<String>,
    upload: Option<PathBuf>,
    /// What the app last wrote (or saw) in the page.
    page_value: String,
    /// The field as scanned (its help, section and accept types, for a re-resolve).
    scanned: ScannedField,
}

/// What probe.js reports.
#[derive(Clone, Debug, Default, Deserialize)]
struct Probe {
    #[serde(default)]
    host: String,
    #[serde(default)]
    ready: bool,
    #[serde(default)]
    page: bool,
    /// A Next/Continue button and no final submit (apply-agent A6).
    #[serde(default)]
    next: bool,
    /// The final submit button is showing (A1, A6).
    #[serde(default)]
    final_submit: bool,
    #[serde(default)]
    confirmation: bool,
    #[serde(default)]
    captcha: bool,
    /// The CAPTCHA is only a box on the application form.
    #[serde(default)]
    captcha_box: bool,
    #[serde(default)]
    login: bool,
    #[serde(default)]
    mfa: bool,
    #[serde(default)]
    bot_check: bool,
    #[serde(default)]
    site_errors: Vec<ProbeError>,
    /// Buttons that may move to the next page (apply-agent-context B).
    #[serde(default)]
    buttons: Vec<String>,
    /// "Step N of M" on the page.
    #[serde(default)]
    steps_total: Option<u32>,
    /// Too small for an application form (a newsletter box, say).
    #[serde(default)]
    weak: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
struct ProbeError {
    #[serde(rename = "for")]
    for_: Option<String>,
    text: String,
}

impl Probe {
    fn blocker(&self) -> Option<&'static str> {
        if self.captcha {
            Some("captcha")
        } else if self.mfa {
            Some("mfa")
        } else if self.login {
            Some("login")
        } else if self.bot_check {
            Some("bot_check")
        } else {
            None
        }
    }
}

/// Why the runner stopped what it was doing.
enum Stop {
    Cancelled,
    Closed,
    Failed(&'static str, String),
}

impl From<DriverError> for Stop {
    /// apply-agent-context (Task C): every driver failure that ends a session names its reason.
    fn from(e: DriverError) -> Self {
        match e {
            DriverError::Cancelled => Stop::Cancelled,
            DriverError::Closed => Stop::Closed,
            DriverError::Timeout(_) => Stop::Failed("browser_not_responding", "The browser stopped responding while auto-apply read the page. Try again; if it keeps happening, close the auto-apply window first.".into()),
            DriverError::Unavailable(m) => Stop::Failed("browser_unavailable", m),
            e if e.navigating() => Stop::Failed("page_changed", "The page kept changing while auto-apply read it (it was still loading or moving to another page). Try again once it settles, or finish in the browser.".into()),
            DriverError::Protocol(m) if m == super::driver::SCRIPT_FAILED => Stop::Failed("page_unreadable", "This page's own scripts stopped auto-apply from reading it. Fill it in the browser, or try again.".into()),
            DriverError::Protocol(_) => Stop::Failed("browser_error", "The browser refused a step auto-apply needed on this page. Try again, or finish in the browser.".into()),
        }
    }
}

/// How long a read-only page script is retried while the page navigates (Task C).
const PROBE_RETRY: Duration = Duration::from_secs(3);
/// How often a session carries on by itself after a CAPTCHA or bot check; then Continue does it.
const MAX_AUTO_CONTINUES: u32 = 5;
/// Looks in a row that must show the check gone before carrying on.
const CLEAR_LOOKS: u32 = 2;
/// Looks before the user is notified: some checks pass on their own within seconds.
const NOTIFY_LOOKS: u32 = 5;
/// The failure codes of a page that can't be read right now: waited out while the user may be
/// acting in Brave (opening, a hand-off, review), never `internal`.
const UNREADABLE: [&str; 4] = ["page_changed", "page_unreadable", "browser_not_responding", "browser_error"];

struct Runner {
    s: Arc<Session>,
    cfg: Arc<ApplyConfig>,
    factory: Arc<dyn DriverFactory>,
    store: SharedStore,
    app: Application,
    listing: Listing,
    adapter: &'static dyn AtsAdapter,
    resume: PathBuf,
    rx: Receiver<Cmd>,
    driver: Option<Box<dyn Driver>>,
    loaded: Option<(Profile, Lexicon, String)>,
    /// The fact-guard source, computed once per session.
    source: String,
    input: GenInput,
    defaults: ApplyDefaults,
    docs: Docs,
    fields: Vec<RtField>,
    ids: HashMap<String, String>,
    submit_clicked: bool,
    audit_id: Option<i64>,
    last_submit: Option<Instant>,
    last_rescan: Option<Instant>,
    last_activity: Instant,
    started: Instant,
    click_at: Option<Instant>,
    failed_at: Option<Instant>,
    /// The connected Claude provider (apply-agent A3), if any.
    provider: Option<Arc<dyn crate::ai::Provider>>,
    /// "Let Claude fill every field", read when filling starts (A7).
    fill_all: bool,
    /// Claude's decisions by (page, selector, label): asked once per page (A3).
    claude_cache: HashMap<(u32, String, String), Value>,
    /// Fields of the pages already done, read-only (A6).
    done_fields: Vec<RtField>,
    /// Pages done (A6).
    pages_done: u32,
    /// After settling in review: see whether a multi-step form has a next page (A6).
    try_next: bool,
    /// Said in the result when the form was sent some other way than Submit (review round 1).
    extra_warning: Option<String>,
    /// The job the agent fills for (apply-agent-context A).
    job: agent::JobContext,
    /// The page's own text and Next candidates, as last read.
    page_text: String,
    buttons: Vec<String>,
    /// "Step N of M" (the M) and whether a Next button was showing.
    steps_total: Option<u32>,
    next_seen: bool,
    /// The agent's Next pick for this page.
    plan_next: Option<String>,
    /// This page's repair call is spent; fields already retried once.
    repair_used: bool,
    repaired: HashSet<String>,
    /// Errors after Next were repaired once on this page.
    next_retry: bool,
    /// This page's plan call is spent (a Re-check or Continue never asks again).
    plan_used: bool,
    /// Since when the page has been unreadable while waiting (Task C).
    unreadable_since: Option<Instant>,
    /// The navigator: what was pressed ([`navigate::mark`]), the questions asked, and the last
    /// list Claude was asked about (never twice about the same one).
    nav_pressed: Vec<String>,
    nav_asks: usize,
    nav_seen: Vec<String>,
    /// The options read by opening a dropdown, by (page, selector, label); None: none to read.
    options: HashMap<(u32, String, String), Option<Vec<SelectOption>>>,
    /// The form as last read has a closed section; the sections opened so far.
    closed: bool,
    sections: Vec<String>,
    /// The form's CAPTCHA box is still open in review (the snapshot's `captcha_waiting`).
    captcha_waiting: bool,
    /// Looks in a row that showed a check waiting, and whether the user was notified of it.
    captcha_looks: u32,
    captcha_told: bool,
    /// Looks in a row that showed the hand-off's check gone, and the times it carried on.
    clear_looks: u32,
    auto_continues: u32,
}

/// What one look for the way to the form came to.
enum Way {
    /// Something was pressed or opened: the page may be another one now.
    Moved,
    /// Nothing the app may press leads there, with Claude's reason when it gave one.
    Nowhere(Option<String>),
}

impl Runner {
    #[allow(clippy::too_many_arguments)]
    fn new(s: Arc<Session>, cfg: Arc<ApplyConfig>, factory: Arc<dyn DriverFactory>, store: SharedStore, app: Application, listing: Listing, resume: PathBuf, rx: Receiver<Cmd>) -> Self {
        let jd = std::fs::read_to_string(&app.jd_file).ok().map(|t| t.chars().take(crate::generate::document::MAX_JD_CHARS).collect::<String>()).filter(|t| !t.trim().is_empty()).unwrap_or_else(|| app.job.clone());
        let company = company_of(&app, &listing.employer);
        let role = crate::store::missions::draft_role_company(Some(&app), None, None).0;
        let input = GenInput { jd, company: Some(company), role, questions: vec![] };
        let adapter = adapter(listing.ats);
        let job = agent::JobContext { company: input.company.clone(), role: input.role.clone(), jd: input.jd.clone(), resume: agent::JobContext::resume_text(&app.report), cover: None };
        Runner {
            s,
            cfg,
            factory,
            store,
            app,
            listing,
            adapter,
            resume,
            rx,
            driver: None,
            loaded: None,
            source: String::new(),
            input,
            defaults: ApplyDefaults::default(),
            docs: Docs::default(),
            fields: vec![],
            ids: HashMap::new(),
            submit_clicked: false,
            audit_id: None,
            last_submit: None,
            last_rescan: None,
            last_activity: Instant::now(),
            started: Instant::now(),
            click_at: None,
            failed_at: None,
            provider: None,
            fill_all: false,
            claude_cache: HashMap::new(),
            done_fields: vec![],
            pages_done: 0,
            try_next: false,
            extra_warning: None,
            job,
            page_text: String::new(),
            buttons: vec![],
            steps_total: None,
            next_seen: false,
            plan_next: None,
            repair_used: false,
            repaired: HashSet::new(),
            next_retry: false,
            plan_used: false,
            unreadable_since: None,
            nav_pressed: vec![],
            nav_asks: 0,
            nav_seen: vec![],
            options: HashMap::new(),
            closed: false,
            sections: vec![],
            captcha_waiting: false,
            captcha_looks: 0,
            captcha_told: false,
            clear_looks: 0,
            auto_continues: 0,
        }
    }

    fn t(&self) -> &Timeouts {
        &self.cfg.timeouts
    }

    fn state(&self) -> St {
        self.s.snapshot().state
    }

    fn run(mut self) {
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.main()));
        if outcome.is_err() {
            eprintln!("auto-apply: the runner crashed (internal)");
            if !self.state().terminal() {
                let step = self.s.snapshot().step.to_lowercase();
                self.fail("internal", &format!("Auto-apply hit an unexpected problem (a bug) while: {step}. Try again, or finish in the browser."));
            }
        }
        if let Some(mut d) = self.driver.take() {
            d.close();
        }
        // Answer anything still queued.
        while let Ok(c) = self.rx.try_recv() {
            self.refuse(c);
        }
        *lock(&self.s.finished) = Some(Instant::now());
        self.s.alive.store(false, Ordering::SeqCst);
    }

    fn main(&mut self) {
        if let Err(stop) = self.prepare() {
            return self.stop(stop);
        }
        loop {
            if self.s.cancel.load(Ordering::SeqCst) && !self.state().terminal() && self.state() != St::Submitting {
                return self.cancelled("cancelled");
            }
            let r = match self.state() {
                St::Filling => self.fill_form(),
                St::Review if self.try_next => self.advance(),
                St::Review | St::NeedsInput | St::Handoff => self.wait_and_watch(),
                St::Submitting => self.watch_submit(),
                St::Failed => return self.keep_failed_window(),
                St::Submitted | St::Cancelled => return,
                St::Detecting | St::Opening => Err(Stop::Failed("internal", "Auto-apply lost track of the page while opening the listing (a bug). Try again.".into())),
            };
            if let Err(stop) = r {
                self.stop(stop);
                if self.state() == St::Failed {
                    return self.keep_failed_window();
                }
                return;
            }
        }
    }

    fn stop(&mut self, stop: Stop) {
        match stop {
            Stop::Cancelled => self.cancelled("cancelled"),
            Stop::Closed => {
                self.driver = None;
                self.fail("browser_closed", "The auto-apply window was closed. Start auto-apply again.")
            }
            Stop::Failed(code, msg) => self.fail(code, &msg),
        }
    }

    // -------------------------------------------------------------- transitions

    fn go(&mut self, ev: Ev) -> St {
        let from = self.state();
        let to = allowed(from, ev).unwrap_or(St::Failed);
        if to != from {
            eprintln!("auto-apply: {} -> {}", from.as_str(), to.as_str());
        }
        self.captcha_waiting &= matches!(to, St::Review | St::NeedsInput);
        let captcha = self.captcha_waiting;
        let blocking_n = self.fields.iter().filter(|f| f.view.blocking).count();
        self.s.update(|s| {
            if s.state != to {
                s.state_since_ms = now_ms();
            }
            s.state = to;
            s.step = match to {
                St::NeedsInput => format!("{blocking_n} field{} need{} you", if blocking_n == 1 { "" } else { "s" }, if blocking_n == 1 { "s" } else { "" }),
                other => step_for(other).into(),
            };
            s.can_cancel = !to.terminal() && to != St::Submitting;
            s.captcha_waiting = captcha;
            s.can_submit = to == St::Review && !captcha;
            if to != St::Handoff {
                s.handoff = None;
            }
        });
        if let Err(e) = self.store.with(|st| st.apply_attempts().set_state(&self.s.id, to.as_str())) {
            eprintln!("auto-apply: attempt state not stored: {e:#}");
        }
        to
    }

    fn fail(&mut self, code: &str, message: &str) {
        let retryable = code != "no_confirmation";
        // The error is visible no later than the state.
        self.s.update(|s| {
            s.error = Some(SessionError { code: code.into(), message: message.into(), retryable });
            s.progress = None;
        });
        self.finish_attempt("failed", Some(code), None, None, None);
        self.go(Ev::Internal);
        self.failed_at = Some(Instant::now());
        self.s.emit("done");
    }

    fn cancelled(&mut self, reason: &str) {
        let from = self.state();
        let ev = if reason == "expired" { Ev::Expired } else { Ev::Cancel };
        let to = allowed(from, ev).unwrap_or(St::Cancelled);
        if to == St::Failed {
            return self.fail("internal", "Auto-apply ran out of time while sending. Check the auto-apply window.");
        }
        let message = if reason == "expired" { "Auto-apply was waiting too long and stopped. Nothing was sent." } else { "Auto-apply cancelled. Nothing was sent." };
        self.s.update(|s| {
            s.error = Some(SessionError { code: reason.into(), message: message.into(), retryable: true });
            s.progress = None;
        });
        if let Some(mut d) = self.driver.take() {
            d.close();
        }
        self.finish_attempt("cancelled", Some(reason), None, None, None);
        self.go(ev);
        self.s.emit("done");
    }

    fn finish_attempt(&self, state: &str, code: Option<&str>, submitted_ms: Option<u64>, by: Option<&str>, shot: Option<&str>) {
        let summary = self.summary();
        let r = self.store.with(|st| {
            st.apply_attempts().set_field_summary(&self.s.id, &summary)?;
            st.apply_attempts().finish(&self.s.id, &Finish { state, error_code: code, submitted_ms, submitted_by: by, screenshot: shot })
        });
        if let Err(e) = r {
            eprintln!("auto-apply: attempt not finished in the store: {e:#}");
        }
    }

    fn summary(&self) -> FieldSummary {
        let mut s = FieldSummary { total: (self.done_fields.len() + self.fields.len()) as u32, ..Default::default() };
        for f in self.done_fields.iter().chain(&self.fields) {
            *s.by_source.entry(f.view.source.as_str().to_string()).or_default() += 1;
            *s.by_status.entry(f.view.status.as_str().to_string()).or_default() += 1;
            let k = f.view.key.as_str().to_string();
            if !s.keys.contains(&k) {
                s.keys.push(k);
            }
        }
        s
    }

    // -------------------------------------------------------------- start: launch, open, markers

    fn prepare(&mut self) -> Result<(), Stop> {
        match self.cfg.paths.load() {
            Ok((p, lex)) => {
                let raw = std::fs::read_to_string(&self.cfg.paths.profile).unwrap_or_default();
                self.source = fields::fact_source_for(&p, &lex, &self.input);
                self.loaded = Some((p, lex, raw));
            }
            Err(_) => return Err(Stop::Failed("profile_unreadable", "Your profile couldn't be read. Fix it in the Editor, then try again.".into())),
        }
        let profile_dir = self.cfg.data_dir.join(BROWSER_DIR);
        // D5: one owner for the profile. A Read hard pages snapshot closes on its own within
        // seconds, so wait for it (up to the launch timeout) rather than racing it to start Brave.
        let launched = match lease::acquire_within(&profile_dir, lease::Holder::Apply, self.t().launch, &self.s.cancel) {
            Ok(l) => self.factory.launch(&profile_dir, self.s.cancel.clone()).map(|d| Box::new(lease::LeasedDriver::new(d, l)) as Box<dyn Driver>),
            Err(None) => Err(DriverError::Cancelled),
            Err(Some(lease::Holder::Fetch)) => Err(DriverError::Unavailable(lease::FETCH_HOLDS.into())),
            Err(Some(lease::Holder::Apply)) => Err(DriverError::Unavailable(super::browser::PROFILE_IN_USE.into())),
        };
        match launched {
            Ok(mut d) => {
                d.lock_host(&self.listing.target_host);
                self.driver = Some(d);
            }
            Err(DriverError::Cancelled) => return Err(Stop::Cancelled),
            Err(e) => {
                self.s.update(|s| s.error = Some(SessionError { code: "browser_unavailable".into(), message: unavailable_msg(&e), retryable: true }));
                self.finish_attempt("failed", Some("browser_unavailable"), None, None, None);
                self.go(Ev::LaunchFailed);
                self.failed_at = Some(Instant::now());
                self.s.emit("done");
                return Ok(());
            }
        }
        self.go(Ev::Launched);
        self.s.emit("state");
        let deadline = Instant::now() + self.t().navigation;
        let url = self.listing.apply_url.clone();
        match self.drv().open(&url, deadline) {
            Ok(_) => {}
            Err(DriverError::Timeout(_)) => {
                self.s.update(|s| s.error = Some(SessionError { code: "page_timeout".into(), message: "The listing didn't finish loading. Try again.".into(), retryable: true }));
                self.finish_attempt("failed", Some("page_timeout"), None, None, None);
                self.go(Ev::LoadTimeout);
                self.failed_at = Some(Instant::now());
                self.s.emit("done");
                return Ok(());
            }
            Err(e) => return Err(e.into()),
        }
        if self.find_form()? {
            self.go(Ev::PageReady);
            self.s.emit("state");
        }
        Ok(())
    }

    // -------------------------------------------------------------- the way to the form (navigate)

    /// Nothing was filled in yet: the only time the navigator presses anything on the way.
    fn untouched(&self) -> bool {
        self.fields.is_empty() && self.done_fields.is_empty() && !self.submit_clicked
    }

    /// Wait for the application form, going there when the page isn't it: an "Apply" button, the
    /// job board a company page embeds or links to, a way past a sign-in page. False when a
    /// hand-off took over.
    fn find_form(&mut self) -> Result<bool, Stop> {
        let markers = self.t().markers;
        // A client-rendered form gets this long to appear before anything is pressed.
        let settle = (markers / 4).min(Duration::from_millis(2500));
        let mut until = Instant::now() + markers;
        let mut look = Instant::now() + settle;
        let mut why: Option<String> = None;
        loop {
            // Task C: a page that is busy or navigating while it opens is waited out until the
            // markers deadline, then handed to the user (never `internal`).
            let p = match self.probe() {
                Ok(p) => p,
                Err(Stop::Failed(code, _)) if UNREADABLE.contains(&code) => {
                    if Instant::now() >= until {
                        return self.handoff("page_unreadable", None).map(|_| false);
                    }
                    self.idle_step(self.t().watch_every);
                    continue;
                }
                Err(e) => return Err(e),
            };
            // While the page is still loading, a blank host is a moment, not a move (the check
            // stays strict before every fill and the click).
            let loading = !p.ready && p.host.is_empty();
            let mut moved = !loading && !p.confirmation && p.host != self.listing.target_host && self.follow_page(true)?;
            if let Some(reason) = self.blocker_of(&p).filter(|_| !loading && !moved) {
                moved = reason == "login" && self.past_sign_in()?;
                if !moved {
                    return self.handoff(reason, None).map(|_| false);
                }
            }
            if !moved && !loading {
                if p.page && (!p.weak || p.next) {
                    return Ok(true);
                }
                if p.ready && Instant::now() >= look {
                    match self.navigate(p.page)? {
                        Way::Moved => moved = true,
                        // A small form with no way onward is the form.
                        Way::Nowhere(_) if p.page => return Ok(true),
                        Way::Nowhere(w) => {
                            why = w.or(why);
                            look = Instant::now() + settle;
                        }
                    }
                }
            }
            if moved {
                // Twice as long: what opens is often a heavy app.
                until = Instant::now() + markers * 2;
                look = Instant::now() + settle;
                continue;
            }
            if Instant::now() >= until {
                if p.page {
                    return Ok(true);
                }
                return self.handoff("unknown_page", why.as_deref()).map(|_| false);
            }
            self.idle_step(self.t().watch_every);
        }
    }

    /// What can be pressed on the page; None while it can't be read.
    fn observe(&mut self) -> Result<Option<navigate::Observation>, Stop> {
        let arg = json!({ "form_selector": self.adapter.form_selector() });
        let deadline = Instant::now() + self.t().field_fill;
        match self.drv().eval(js::OBSERVE, &arg, deadline) {
            Ok(v) => Ok(serde_json::from_value(v).ok()),
            Err(DriverError::Cancelled) => Err(Stop::Cancelled),
            Err(DriverError::Closed) => Err(Stop::Closed),
            Err(_) => Ok(None),
        }
    }

    /// One look and at most one press. `small_form`: the page shows a form too small for an
    /// application, whose own buttons are left alone.
    fn navigate(&mut self, small_form: bool) -> Result<Way, Stop> {
        if self.listing.ats != Ats::Generic || !self.untouched() || self.nav_pressed.len() >= navigate::MAX_PRESSES {
            return Ok(Way::Nowhere(None));
        }
        let Some(o) = self.observe()? else { return Ok(Way::Nowhere(None)) };
        // The company page embeds the job board's form: open the form itself.
        if let Some(l) = o.frames.iter().find_map(|f| navigate::follow(&self.listing, f, &self.cfg.detect).filter(|l| l.ats != Ats::Generic)) {
            self.nav_pressed.push(format!("link {}", l.apply_url));
            self.retarget(l, true)?;
            return Ok(Way::Moved);
        }
        let mut may = navigate::allowed(&o, &self.listing, &self.cfg.detect, &self.nav_pressed);
        may.retain(|i| !(small_form && o.elements[*i].in_form));
        match navigate::obvious(&o, &may) {
            Some(i) => self.press(&o, i, None),
            None => match self.ask_way(&o, &may)? {
                Ok((i, why)) => self.press(&o, i, Some(why)),
                Err(why) => Ok(Way::Nowhere(why)),
            },
        }
    }

    /// Claude picks among the allowed elements when the way isn't obvious.
    fn ask_way(&mut self, o: &navigate::Observation, may: &[usize]) -> Result<Result<(usize, String), Option<String>>, Stop> {
        let marks: Vec<String> = may.iter().map(|i| navigate::mark(o, &o.elements[*i])).collect();
        if self.provider.is_none() || may.is_empty() || self.nav_asks >= navigate::MAX_ASKS || self.nav_seen == marks {
            return Ok(Err(None));
        }
        self.nav_asks += 1;
        self.nav_seen = marks;
        let trail = self.s.snapshot().trail;
        let req = navigate::build(o, may, self.job.role.as_deref().unwrap_or("not known"), self.job.company.as_deref().unwrap_or("not known"), &trail);
        self.s.update(|s| s.step = "Asking Claude for the way to the form".into());
        self.s.emit("progress");
        let answer = self.ask_provider(req)?;
        match answer.is_some() {
            true => eprintln!("auto-apply: claude asked for the way to the form"),
            false => eprintln!("auto-apply: claude asked for the way to the form (no answer)"),
        }
        self.s.update(|s| {
            s.claude.calls += 1;
            s.step = step_for(St::Opening).into();
        });
        Ok(answer.map_or(Err(None), |v| navigate::decide(&v, may)))
    }

    /// Press an allowed element: a link is opened by its checked address, anything else is clicked.
    fn press(&mut self, o: &navigate::Observation, i: usize, why: Option<String>) -> Result<Way, Stop> {
        let e = &o.elements[i];
        self.nav_pressed.push(navigate::mark(o, e));
        let target = match e.href.as_deref().filter(|_| !e.here) {
            Some(h) => navigate::follow(&self.listing, h, &self.cfg.detect),
            None => {
                let arg = json!({ "expected_host": self.listing.target_host, "selector": e.selector, "text": e.text });
                let deadline = Instant::now() + self.t().field_fill;
                match self.drv().eval(js::ACT, &arg, deadline) {
                    Ok(v) if v["ok"] != json!(true) => return Ok(Way::Nowhere(None)),
                    // It would open a new window: that address, when the app may go there.
                    Ok(v) => v["opened"].as_str().and_then(|u| navigate::follow(&self.listing, u, &self.cfg.detect)),
                    Err(DriverError::Cancelled) => return Err(Stop::Cancelled),
                    Err(DriverError::Closed) => return Err(Stop::Closed),
                    // The press moved the page before the script could answer.
                    Err(_) => None,
                }
            }
        };
        let n = self.nav_pressed.len();
        eprintln!("auto-apply: pressed a way to the form ({n})");
        self.trail(format!("Pressed \"{}\"", agent::clean(&e.text, 80)), why.filter(|w| !w.is_empty()));
        if let Some(l) = target {
            self.retarget(l, true)?;
        }
        Ok(Way::Moved)
    }

    fn trail(&mut self, text: String, why: Option<String>) {
        self.s.update(|s| s.trail.push(navigate::TrailStep { text, why }));
        self.s.emit("progress");
    }

    /// A sign-in page that also offers a way without an account ("Continue as guest").
    fn past_sign_in(&mut self) -> Result<bool, Stop> {
        if self.listing.ats != Ats::Generic || !self.untouched() || self.nav_pressed.len() >= navigate::MAX_PRESSES {
            return Ok(false);
        }
        let Some(o) = self.observe()? else { return Ok(false) };
        let may = navigate::allowed(&o, &self.listing, &self.cfg.detect, &self.nav_pressed);
        match navigate::guest_way(&o, &may).or_else(|| navigate::obvious(&o, &may)) {
            Some(i) => Ok(matches!(self.press(&o, i, None)?, Way::Moved)),
            None => Ok(false),
        }
    }

    /// The page itself went to another host: go on there when it is the employer's own site or a
    /// known job board, and nothing was filled in yet.
    fn follow_page(&mut self, open: bool) -> Result<bool, Stop> {
        if !self.untouched() {
            return Ok(false);
        }
        let url = match self.drv().info() {
            Ok(i) => i.url,
            Err(DriverError::Cancelled) => return Err(Stop::Cancelled),
            Err(DriverError::Closed) => return Err(Stop::Closed),
            Err(_) => return Ok(false),
        };
        let Some(l) = navigate::follow(&self.listing, url.as_str(), &self.cfg.detect) else { return Ok(false) };
        let open = open && l.apply_url.path() != url.path();
        self.retarget(l, open)?;
        Ok(true)
    }

    /// The application goes on at `l`: its host is the only one filled from now on.
    fn retarget(&mut self, l: Listing, open: bool) -> Result<(), Stop> {
        let board = (l.ats != self.listing.ats).then(|| l.ats.label());
        self.adapter = adapter(l.ats);
        self.drv().lock_host(&l.target_host);
        self.s.update(|s| {
            s.ats = l.ats;
            s.ats_label = l.ats.label().to_string();
            s.apply_url = l.apply_url.to_string();
            s.target_host = l.target_host.clone();
        });
        if let Err(e) = self.store.with(|st| st.apply_attempts().set_target(&self.s.id, l.ats.as_str(), &l.target_host)) {
            eprintln!("auto-apply: the new address wasn't recorded: {e:#}");
        }
        let url = l.apply_url.clone();
        self.listing = l;
        if let Some(b) = board {
            self.trail(format!("The form is on {b}"), None);
        }
        if open {
            let deadline = Instant::now() + self.t().navigation;
            match self.drv().open(&url, deadline) {
                // A page that never finishes loading may still show its form: the caller looks.
                Ok(_) | Err(DriverError::Timeout(_)) => {}
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }

    /// Open the form's closed sections that hold fields, then read the form again.
    fn scan_open(&mut self) -> Result<Option<Vec<ScannedField>>, Stop> {
        for _ in 0..navigate::MAX_SECTIONS {
            let found = self.scan()?;
            if !self.closed {
                return Ok(found);
            }
            let Some(o) = self.observe()? else { return Ok(found) };
            let Some(i) = navigate::closed_sections(&o, &self.sections).first().copied() else { return Ok(found) };
            let e = &o.elements[i];
            self.sections.push(navigate::mark(&o, e));
            let arg = json!({ "expected_host": self.listing.target_host, "selector": e.selector, "text": e.text });
            let deadline = Instant::now() + self.t().field_fill;
            match self.drv().eval(js::ACT, &arg, deadline) {
                Err(DriverError::Cancelled) => return Err(Stop::Cancelled),
                Err(DriverError::Closed) => return Err(Stop::Closed),
                _ => {}
            }
        }
        self.scan()
    }

    /// A custom dropdown shows its options only when open: read them once, so an answer is one of
    /// the site's own. One that needs typing first stays without.
    fn read_options(&mut self, scanned: &mut [ScannedField]) -> Result<(), Stop> {
        for f in scanned.iter_mut().filter(|f| f.control == Control::Combobox && f.options.as_deref().is_none_or(|o| o.is_empty())) {
            let key = (self.pages_done, f.selector.clone(), f.label.clone());
            if !self.options.contains_key(&key) && f.value.is_empty() {
                let arg = json!({ "expected_host": self.listing.target_host, "selector": f.selector });
                let deadline = Instant::now() + self.t().field_fill;
                let read = match self.drv().eval(js::OPTIONS, &arg, deadline) {
                    Ok(v) => serde_json::from_value::<Option<Vec<String>>>(v["options"].clone()).ok().flatten(),
                    Err(DriverError::Cancelled) => return Err(Stop::Cancelled),
                    Err(DriverError::Closed) => return Err(Stop::Closed),
                    Err(_) => None,
                };
                self.options.insert(key.clone(), read.map(|o| o.into_iter().map(|l| SelectOption { value: l.clone(), label: l }).collect()));
            }
            if let Some(Some(o)) = self.options.get(&key) {
                f.options = Some(o.clone());
            }
        }
        Ok(())
    }

    fn drv(&mut self) -> &mut Box<dyn Driver> {
        self.driver.as_mut().expect("the browser is open while the runner works")
    }

    fn probe(&mut self) -> Result<Probe, Stop> {
        let a = self.adapter;
        let arg = json!({
            "page_markers": markers_json(a.page_markers()),
            "confirmation": markers_json(a.confirmation_markers()),
            "errors": markers_json(a.error_markers()),
            "field_errors": a.field_error_selector(),
            "form_selector": a.form_selector(),
            "step": a.steps().map(|(next, fin)| json!({ "next": next, "final": fin, "avoid": super::adapters::generic::AVOID_RE, "pick": super::adapters::generic::PICK_RE })),
        });
        // Task C: a page that is navigating answers "Execution context was destroyed." for a
        // moment; a read-only probe tries again instead of ending the session.
        let until = Instant::now() + PROBE_RETRY.min(self.t().navigation.max(Duration::from_millis(200)));
        let mut tries = 0;
        let v = loop {
            let deadline = Instant::now() + self.t().field_fill;
            tries += 1;
            match self.drv().eval(js::PROBE, &arg, deadline) {
                Ok(v) => break v,
                // A navigation is retried for a while; a script that threw, once (review round 1).
                Err(e) if (e.navigating() || tries == 1) && e.transient() && Instant::now() < until => {
                    if self.s.cancel.load(Ordering::SeqCst) {
                        return Err(Stop::Cancelled);
                    }
                    std::thread::sleep(self.t().watch_every.clamp(Duration::from_millis(5), Duration::from_millis(100)));
                }
                Err(e) => return Err(e.into()),
            }
        };
        let p: Probe = serde_json::from_value(v).unwrap_or_default();
        if p.page {
            self.next_seen = p.next;
            self.steps_total = p.steps_total.filter(|n| (2..=20).contains(n));
            self.buttons = p.buttons.iter().take(agent::MAX_BUTTONS).cloned().collect();
        }
        Ok(p)
    }

    /// A blocker the page shows, including leaving the target host (D21, D22).
    fn blocker_of(&self, p: &Probe) -> Option<&'static str> {
        if p.confirmation {
            return None;
        }
        // Fail closed: a blank page or an unreadable probe is not the target host.
        if p.host != self.listing.target_host {
            return Some("off_domain");
        }
        // Everything else can be filled in first; Submit waits for it (`captcha_waiting`).
        if self.captcha_on_form(p) {
            return None;
        }
        p.blocker()
    }

    /// The CAPTCHA is a box on the form, or the puzzle the user opened from it.
    fn captcha_on_form(&self, p: &Probe) -> bool {
        p.captcha_box || (p.captcha && p.page && self.captcha_waiting)
    }

    fn handoff_message(&self, reason: &str, detail: Option<&str>, host: &str) -> String {
        match reason {
            "captcha" if self.submit_clicked => "This site wants you to prove you're human. Complete the check in the auto-apply window yourself. Bullmastiff never solves these. If the page doesn't move on after that, press Continue.".into(),
            "captcha" => "This site wants you to prove you're human. Complete the check in the auto-apply window yourself. Bullmastiff never solves these.".into(),
            "login" => "This listing asks you to sign in. Sign in in the auto-apply window (it's a separate browser profile just for auto-apply), then press Continue. Bullmastiff never creates accounts or types passwords.".into(),
            "step_stuck" => "The form didn't move to the next page. Check the auto-apply window, then press Continue.".into(),
            "page_unreadable" => "Auto-apply can't read this page right now (it may still be loading, or a dialog is open). Check the auto-apply window, then press Continue.".into(),
            "too_many_steps" => format!("This form has more than {MAX_PAGES} pages. Finish it in the auto-apply window, or Cancel."),
            "mfa" => "The site sent you a verification code. Enter it in the auto-apply window, then press Continue.".into(),
            "bot_check" => "The site is checking the browser. Wait for it in the auto-apply window, or finish there. Bullmastiff doesn't get around these checks.".into(),
            "unknown_element" => format!("The form has a part Bullmastiff doesn't recognise: \"{}\". Fill it in the auto-apply window, then press Continue.", detail.unwrap_or("")),
            "unknown_page" if self.listing.ats == Ats::Generic => {
                let note = detail.map(|d| format!(" Claude's note: {d}")).unwrap_or_default();
                format!("This doesn't look like an application form.{note} Open the form in the auto-apply window, then press Continue, or Cancel.")
            }
            "unknown_page" => format!("This doesn't look like a {} application form. Check the auto-apply window, then press Continue, or Cancel.", self.listing.ats.label()),
            _ => format!("The page moved to {host}, outside {}. Bullmastiff stopped filling. Go back in the browser, then press Continue, or Cancel.", self.listing.target_host),
        }
    }

    /// Stop, bring Brave to the front and wait for the user (D21).
    fn handoff(&mut self, reason: &'static str, detail: Option<&str>) -> Result<(), Stop> {
        let host = self.probe().map(|p| p.host).unwrap_or_default();
        let message = self.handoff_message(reason, detail, &host);
        let clicked = self.submit_clicked;
        let _ = self.drv().bring_to_front();
        (self.captcha_looks, self.captcha_told, self.clear_looks) = (0, false, 0);
        self.s.update(|s| {
            s.handoff = Some(Handoff { reason: reason.into(), message, submit_clicked: clicked });
            s.progress = None;
        });
        self.go(Ev::Blocker);
        self.s.emit("handoff");
        Ok(())
    }

    // -------------------------------------------------------------- filling (D9-D17)

    fn scan(&mut self) -> Result<Option<Vec<ScannedField>>, Stop> {
        let arg = json!({ "form_selector": self.adapter.form_selector(), "pick_largest": self.adapter.pick_largest_form() });
        let until = Instant::now() + PROBE_RETRY.min(self.t().navigation.max(Duration::from_millis(200)));
        let mut tries = 0;
        let v = loop {
            let deadline = Instant::now() + self.t().field_fill;
            tries += 1;
            match self.drv().eval(js::SCAN, &arg, deadline) {
                Ok(v) => break v,
                Err(e) if (e.navigating() || tries == 1) && e.transient() && Instant::now() < until => std::thread::sleep(self.t().watch_every.clamp(Duration::from_millis(5), Duration::from_millis(100))),
                Err(e) => return Err(e.into()),
            }
        };
        if v["found"] != json!(true) {
            return Ok(None);
        }
        self.closed = v["collapsed"].as_u64().is_some_and(|n| n > 0);
        self.page_text = v["page_text"].as_str().unwrap_or("").chars().take(agent::MAX_PAGE_TEXT).collect();
        Ok(Some(serde_json::from_value(v["fields"].clone()).unwrap_or_default()))
    }

    /// A new page of a multi-step form: its repair budget and Next pick start over.
    fn new_page(&mut self) {
        self.repair_used = false;
        self.repaired.clear();
        self.next_retry = false;
        self.plan_next = None;
        self.plan_used = false;
    }

    /// A field's stable id, per page of a multi-step form (A6): `f01`, `f02`, ...
    fn id_for(&mut self, selector: &str) -> String {
        let k = format!("{}:{selector}", self.pages_done);
        if let Some(id) = self.ids.get(&k) {
            return id.clone();
        }
        let id = format!("f{:02}", self.ids.len() + 1);
        self.ids.insert(k, id.clone());
        id
    }

    fn load_sources(&mut self) {
        let app_id = self.app.id.clone();
        // The store lock is held only for the reads: the cover renderer takes it again (and may
        // compile LaTeX), so it runs afterwards.
        let docs = self.store.with(|s| fields::load_docs(s, &app_id, &|_: &str| anyhow::bail!("rendered after the lock is released")));
        let drafts = self.docs.drafts.take();
        let failed = self.docs.drafts_failed;
        self.docs = docs.unwrap_or_else(|e| {
            eprintln!("auto-apply: documents not loaded: {e:#}");
            Docs::default()
        });
        self.docs.drafts = drafts;
        self.docs.drafts_failed = failed;
        if let CoverState::Approved { id, pdf, .. } = &mut self.docs.cover {
            *pdf = (self.cfg.cover_pdf)(id).ok();
        }
        // apply-agent-context A: only an APPROVED cover letter's text goes to the agent.
        self.job.cover = match &self.docs.cover {
            CoverState::Approved { text, .. } => Some(text.clone()),
            _ => None,
        };
        self.defaults = self.store.with(ApplyDefaults::load).unwrap_or_default();
        // A7: read when filling starts or re-resolves; anything unreadable is off.
        self.fill_all = self.store.with(FillAll::load).map(|f| f.enabled).unwrap_or(false);
        let on = self.fill_all;
        self.s.update(|s| s.fill_all = on);
    }

    /// Draft answers for the custom questions no approved answer covers (D13 step 3).
    fn make_drafts(&mut self, scanned: &[ScannedField]) {
        let questions: Vec<String> = scanned
            .iter()
            .filter(|f| classify(self.adapter, f) == FieldKey::CustomQuestion && fields::draftable(f) && !self.adapter.skip(f))
            .filter(|f| self.docs.answers.as_ref().is_none_or(|a| a.blocks.iter().all(|(q, _)| fields::normalise_question(q) != fields::normalise_question(&f.label))))
            .map(|f| f.label.clone())
            .filter(|l| !l.trim().is_empty())
            .collect();
        if questions.is_empty() || self.docs.drafts.as_ref().is_some_and(|d| questions.iter().all(|q| d.items.iter().any(|(x, _)| fields::normalise_question(x) == fields::normalise_question(q)))) {
            return;
        }
        let t0 = Instant::now();
        let (p, lex, raw) = self.loaded.as_ref().expect("loaded in prepare");
        match fields::create_drafts(&self.store, p, lex, raw, &self.app.id, &self.app.job, &self.input, &questions) {
            Ok(d) if t0.elapsed() <= self.cfg.timeouts.drafts => {
                self.docs.drafts = Some(d);
                self.docs.drafts_failed = false;
            }
            Ok(_) | Err(_) => {
                eprintln!("auto-apply: draft answers not made");
                self.docs.drafts_failed = true;
            }
        }
    }

    fn resolve_fields(&self, scanned: &[ScannedField]) -> Vec<(FieldKey, Resolved)> {
        let (p, lex, _) = self.loaded.as_ref().expect("loaded in prepare");
        let ctx = ResolveCtx::with_source(p, lex, &self.input, &self.defaults, &self.resume, &self.docs, self.source.clone());
        fields::resolve_all_opts(scanned, self.listing.ats, &ctx, self.fill_all)
    }

    fn with_ctx<T>(&self, f: impl FnOnce(&ResolveCtx) -> T) -> T {
        let (p, lex, _) = self.loaded.as_ref().expect("loaded in prepare");
        let ctx = ResolveCtx::with_source(p, lex, &self.input, &self.defaults, &self.resume, &self.docs, self.source.clone());
        f(&ctx)
    }

    fn view(&mut self, f: &ScannedField, key: FieldKey, r: &Resolved) -> RtField {
        let id = self.id_for(&f.selector);
        let can_decline = key.is_eeo() && f.options.as_deref().is_some_and(|o| decline_option(o).is_some());
        let view = ApplyField {
            id,
            key,
            group: key.group(),
            control: f.control,
            label: f.label.clone(),
            required: f.required,
            // A checkbox always shows its state ("true" or "false").
            value: if f.control == Control::Checkbox && r.value.is_empty() { f.value.clone() } else { r.value.clone() },
            options: f.options.clone(),
            max_length: f.max_length,
            source: r.source,
            status: r.status,
            blocking: r.blocking(f.required),
            note: r.note.clone(),
            site_error: None,
            can_save_default: key.is_default() || eeo_default_key(key).is_some(),
            can_decline,
            draft_doc_id: r.draft_doc_id.clone(),
            draft_version: r.draft_version,
            claude: None,
            by_setting: r.by_setting,
            page: self.pages_done,
            locked: false,
        };
        RtField { view, selector: f.selector.clone(), name: f.name.clone(), dom_id: f.id.clone(), upload: r.upload.clone(), page_value: f.value.clone(), scanned: f.clone() }
    }

    /// Read the form, resolve every field and fill what has a true source (D6 `filling`).
    /// After a hand-off, values the user put in Brave are kept (source Browser) and only empty
    /// fields are filled.
    fn fill_form(&mut self) -> Result<(), Stop> {
        self.s.update(|s| s.step = step_for(St::Filling).into());
        // The page's buttons and step marker for the agent (apply-agent-context), and no blocker.
        // A page still busy after Continue goes back to the user, never `internal`.
        let p = match self.probe() {
            Err(Stop::Failed(code, _)) if UNREADABLE.contains(&code) => return self.handoff("page_unreadable", None),
            other => other?,
        };
        if let Some(reason) = self.blocker_of(&p) {
            return self.handoff(reason, None);
        }
        // The user got past a sign-in or a check, and the page is the listing again.
        if !p.page && self.listing.ats == Ats::Generic && self.untouched() && !self.find_form()? {
            return Ok(());
        }
        let Some(mut scanned) = self.scan_open()? else {
            return self.handoff("unknown_page", None);
        };
        self.read_options(&mut scanned)?;
        if let Some(u) = scanned.iter().find(|f| f.control == Control::Unknown && f.required) {
            let label = u.label.clone();
            return self.handoff("unknown_element", Some(&label));
        }
        self.load_sources();
        self.make_drafts(&scanned);
        let mut resolved = self.resolve_fields(&scanned);
        // A multi-step page the user moved past in Brave (after a hand-off): the old page is done.
        if self.adapter.steps().is_some() && !self.fields.is_empty() && !scanned.iter().any(|f| self.fields.iter().any(|x| x.selector == f.selector)) && self.pages_done + 1 < MAX_PAGES {
            for mut f in self.fields.drain(..) {
                f.view.locked = true;
                f.view.blocking = false;
                self.done_fields.push(f);
            }
            self.pages_done += 1;
            self.new_page();
            resolved = self.resolve_fields(&scanned);
        }
        let marks = self.ask_claude(&scanned, &mut resolved)?;
        let previous: HashMap<String, RtField> = self.fields.drain(..).map(|f| (f.selector.clone(), f)).collect();
        let mut out = vec![];
        for (i, (f, (key, r))) in scanned.iter().zip(resolved).enumerate() {
            let mut rt = self.view(f, key, &r);
            rt.view.claude = marks[i];
            let prev = previous.get(&f.selector);
            // The user's own values, and drafts they accepted, stay as they were.
            let user_set = prev.is_some_and(|p| matches!(p.view.source, FieldSource::You | FieldSource::Browser) || (matches!(p.view.source, FieldSource::DraftAnswer | FieldSource::ClaudeDraft) && p.view.status == FieldStatus::Filled));
            let page_has = !f.value.is_empty() && !(f.control == Control::Checkbox && f.value == "false");
            let changed_in_brave = page_has && prev.is_none_or(|p| !same_value(f.control, &p.page_value, &f.value)) && !same_value(f.control, &f.value, &r.value);
            if user_set && !changed_in_brave {
                let p = prev.expect("user_set implies prev");
                rt.view = ApplyField { id: rt.view.id.clone(), ..p.view.clone() };
                rt.page_value = f.value.clone();
            } else if changed_in_brave {
                self.mark_browser(&mut rt, &f.value);
            }
            out.push(rt);
        }
        self.fields = out;
        let total = self.fields.iter().filter(|f| self.needs_fill(f)).count();
        let deadline = Instant::now() + self.t().whole_fill;
        self.s.update(|s| s.progress = Some(Progress { done: 0, total }));
        self.publish_fields();
        self.s.emit("state");
        let mut done = 0;
        for i in 0..self.fields.len() {
            if !self.needs_fill(&self.fields[i]) {
                continue;
            }
            self.serve_pending();
            if self.s.cancel.load(Ordering::SeqCst) {
                return Err(Stop::Cancelled);
            }
            if Instant::now() >= deadline {
                return Err(Stop::Failed("fill_timeout", "Filling the form took too long. Try again.".into()));
            }
            // D22: only on the target host, checked right before each fill.
            let p = self.probe()?;
            if let Some(reason) = self.blocker_of(&p) {
                self.publish_fields();
                return self.handoff(reason, None);
            }
            self.fill_one(i)?;
            done += 1;
            let step = match self.page_label() {
                Some(page) => format!("{page}: filling {done} of {total} fields"),
                None => format!("Filling {done} of {total} fields"),
            };
            self.s.update(|s| {
                s.progress = Some(Progress { done, total });
                s.step = step;
            });
            self.publish_fields();
            self.s.emit("progress");
        }
        if !self.after_fill()? {
            return Ok(());
        }
        // Submit is never open for a moment while the form's CAPTCHA isn't done.
        self.captcha_waiting = self.probe().is_ok_and(|p| p.captcha_box);
        self.settle("review");
        Ok(())
    }

    /// apply-agent-context B: read the page again after filling. Fields the site revealed are
    /// resolved and filled; a field with the site's validation message gets one repair (one
    /// Claude call per page, one retry per field); one still in error needs the user, with the
    /// site's message. False when a hand-off took over.
    fn after_fill(&mut self) -> Result<bool, Stop> {
        for _round in 0..3 {
            let Some(now) = self.scan()? else { return Ok(true) };
            let mut errors = vec![];
            for f in &now {
                if let Some(i) = self.fields.iter().position(|x| x.selector == f.selector) {
                    self.fields[i].scanned.error = f.error.clone();
                    if f.error.is_some() {
                        errors.push(i);
                    }
                }
            }
            let mut revealed: Vec<ScannedField> = now.iter().filter(|f| !self.fields.iter().any(|x| x.selector == f.selector)).cloned().collect();
            self.read_options(&mut revealed)?;
            let retry: Vec<usize> = errors.iter().copied().filter(|i| !self.repaired.contains(&self.fields[*i].selector)).collect();
            for i in errors.iter().copied().filter(|i| !retry.contains(i)) {
                self.site_error(i);
            }
            if revealed.is_empty() && retry.is_empty() {
                return Ok(true);
            }
            // The fields to decide again: the ones in error (with their message and value), then
            // the revealed ones, resolved from true sources first.
            let mut sc: Vec<ScannedField> = retry.iter().map(|i| ScannedField { value: self.fields[*i].page_value.clone(), ..self.fields[*i].scanned.clone() }).collect();
            let mut rs: Vec<(FieldKey, Resolved)> = retry.iter().map(|i| (self.fields[*i].view.key, self.resolved_of(*i))).collect();
            sc.extend(revealed.iter().cloned());
            rs.extend(self.resolve_fields(&revealed));
            let marks = if self.repair_used || self.provider.is_none() {
                vec![None; sc.len()]
            } else {
                let only: Vec<usize> = (0..sc.len()).collect();
                self.plan(&sc, &mut rs, Some(&only))?
            };
            for (k, i) in retry.iter().copied().enumerate() {
                self.repaired.insert(self.fields[i].selector.clone());
                let (key, r) = rs[k].clone();
                let changed = marks[k].is_some() && !r.value.is_empty() && r.value != self.fields[i].view.value && r.source != FieldSource::NeedsYou;
                if changed {
                    let page_value = self.fields[i].page_value.clone();
                    let mut rt = self.view(&sc[k], key, &r);
                    rt.view.claude = marks[k];
                    rt.page_value = page_value;
                    self.fields[i] = rt;
                } else {
                    self.site_error(i);
                }
            }
            for (k, f) in revealed.iter().enumerate() {
                let (key, r) = rs[retry.len() + k].clone();
                let mut rt = self.view(f, key, &r);
                rt.view.claude = marks[retry.len() + k];
                // In page order: after the field the page shows before it.
                let at = now.iter().position(|x| x.selector == f.selector).and_then(|j| now[..j].iter().rev().find_map(|x| self.fields.iter().position(|y| y.selector == x.selector))).map_or(0, |p| p + 1);
                self.fields.insert(at, rt);
            }
            for i in 0..self.fields.len() {
                if !self.needs_fill(&self.fields[i]) {
                    continue;
                }
                let p = self.probe()?;
                if let Some(reason) = self.blocker_of(&p) {
                    self.publish_fields();
                    self.handoff(reason, None)?;
                    return Ok(false);
                }
                self.fill_one(i)?;
            }
            self.publish_fields();
            self.s.emit("progress");
        }
        Ok(true)
    }

    /// Field `i` as a resolution (for a repair call).
    fn resolved_of(&self, i: usize) -> Resolved {
        let v = &self.fields[i].view;
        Resolved { value: v.value.clone(), fill: true, upload: self.fields[i].upload.clone(), source: v.source, status: v.status, note: v.note.clone(), draft_doc_id: v.draft_doc_id.clone(), draft_version: v.draft_version, by_setting: v.by_setting }
    }

    /// The site still refuses field `i`: it needs the user, with the site's message.
    fn site_error(&mut self, i: usize) {
        let rt = &mut self.fields[i];
        rt.view.status = FieldStatus::SiteError;
        rt.view.site_error = rt.scanned.error.clone();
        rt.view.blocking = rt.view.status.blocks(rt.view.required);
    }

    /// A3 with the job context (apply-agent-context A): plan this page with Claude, once per
    /// page (the answers are cached), and put every decision through `agent::Judge`. Returns
    /// Claude's mark per field. A missing provider, a timeout or an error leaves `resolved` as it was.
    fn ask_claude(&mut self, scanned: &[ScannedField], resolved: &mut [(FieldKey, Resolved)]) -> Result<Vec<Option<ClaudeMark>>, Stop> {
        self.plan(scanned, resolved, None)
    }

    /// One plan call (`only` = None) or this page's one repair call (`only` = the fields to decide
    /// again: in error, or revealed). Hard facts stay the app's: only candidates are decided, and
    /// a rejected answer never replaces a generator draft.
    fn plan(&mut self, scanned: &[ScannedField], resolved: &mut [(FieldKey, Resolved)], only: Option<&[usize]>) -> Result<Vec<Option<ClaudeMark>>, Stop> {
        let mut marks = vec![None; scanned.len()];
        if self.provider.is_none() {
            return Ok(marks);
        }
        let repair = only.is_some();
        let base = agent::candidates(scanned, resolved, self.fill_all);
        let cands: Vec<agent::Candidate> = match only {
            None => base,
            Some(ix) => ix
                .iter()
                .filter_map(|i| {
                    let f = &scanned[*i];
                    let (key, r) = &resolved[*i];
                    let drafted = matches!(r.source, FieldSource::ClaudeDraft | FieldSource::DraftAnswer) && fields::protection(f, *key).is_none() && f.control != Control::Unknown;
                    base.iter().find(|c| c.index == *i).cloned().or_else(|| drafted.then(|| agent::Candidate { id: String::new(), index: *i, qualify: false }))
                })
                .enumerate()
                .map(|(n, c)| agent::Candidate { id: format!("q{}", n + 1), ..c })
                .collect(),
        };
        if cands.is_empty() {
            return Ok(marks);
        }
        let page = self.pages_done;
        let cache_key = |f: &ScannedField| (page, f.selector.clone(), f.label.clone());
        let spent = !repair && self.plan_used;
        let ask: Vec<agent::Candidate> = cands
            .iter()
            .filter(|c| !spent && (repair || !self.claude_cache.contains_key(&cache_key(&scanned[c.index]))))
            .enumerate()
            .map(|(n, c)| agent::Candidate { id: format!("q{}", n + 1), ..c.clone() })
            .collect();
        let buttons = self.buttons.clone();
        let page_text = self.page_text.clone();
        // A value the app wrote from the profile is never sent, even on a field re-asked later.
        let shown: Vec<ScannedField> = scanned
            .iter()
            .map(|f| {
                let app = self.fields.iter().chain(&self.done_fields).any(|x| x.selector == f.selector && x.page_value == f.value && matches!(x.view.source, FieldSource::Profile | FieldSource::Resume | FieldSource::CoverLetter | FieldSource::Preference));
                if app { ScannedField { value: String::new(), ..f.clone() } } else { f.clone() }
            })
            .collect();
        let (p, _, _) = self.loaded.as_ref().expect("loaded in prepare");
        let input = agent::PageInput { scanned: &shown, resolved, cands: &ask, page_text: &page_text, buttons: &buttons, page: page + 1, repair };
        let prompt = agent::build_page(&input, &self.job, p, &self.defaults);
        if !ask.is_empty() {
            let req = prompt.request.clone();
            let n = ask.len();
            if repair {
                self.repair_used = true;
            } else {
                self.plan_used = true;
            }
            self.s.update(|s| s.step = if repair { format!("Asking Claude to fix {n} field{}", if n == 1 { "" } else { "s" }) } else { format!("Asking Claude about {n} field{}", if n == 1 { "" } else { "s" }) });
            self.s.emit("progress");
            let answer = self.ask_provider(req)?;
            let failed = answer.is_none();
            if let Some(pick) = answer.as_ref().filter(|_| !repair).and_then(|v| agent::next_pick(v, &buttons)) {
                self.plan_next = Some(pick);
            }
            // A failure is cached too: this page is not asked again (no second wait).
            let items = answer.map(|v| agent::items_by_id(&v, &ask)).unwrap_or_default();
            for c in &ask {
                self.claude_cache.insert(cache_key(&scanned[c.index]), items.get(&c.id).cloned().unwrap_or(Value::Null));
            }
            match (repair, failed) {
                (true, true) => eprintln!("auto-apply: claude repaired {n} field(s) (no answer)"),
                (true, false) => eprintln!("auto-apply: claude repaired {n} field(s)"),
                (false, true) => eprintln!("auto-apply: claude asked about {n} field(s) (no answer)"),
                (false, false) => eprintln!("auto-apply: claude asked about {n} field(s)"),
            }
            self.s.update(|s| {
                s.claude.asked += n;
                s.claude.calls += 1;
                s.claude.failed = failed;
            });
        }
        let fill_all = self.fill_all;
        let decided: Vec<(usize, agent::Outcome)> = self.with_ctx(|ctx| {
            let judge = agent::Judge { ctx, evidence: &prompt.evidence, masker: &prompt.masker, fill_all, job: &prompt.job };
            cands
                .iter()
                .filter_map(|c| {
                    let f = &scanned[c.index];
                    let item = self.claude_cache.get(&cache_key(f)).filter(|v| v.is_object())?;
                    let mut item = item.clone();
                    item["id"] = json!(c.id);
                    Some((c.index, judge.decide(f, resolved[c.index].0, c, &item)))
                })
                .collect()
        });
        for (i, o) in decided {
            // A generator draft stays when Claude's tailored one isn't usable.
            if o.rejected.is_some() && resolved[i].1.source == FieldSource::DraftAnswer {
                continue;
            }
            marks[i] = o.claude;
            resolved[i] = (o.key, o.resolved);
        }
        Ok(marks)
    }

    /// One call to Claude, serving commands meanwhile. None: no provider, no answer in time, or an error.
    fn ask_provider(&mut self, req: crate::ai::Request) -> Result<Option<Value>, Stop> {
        let Some(provider) = self.provider.clone() else { return Ok(None) };
        let (tx, rx) = mpsc::channel();
        std::thread::Builder::new()
            .name("auto-apply-claude".into())
            .spawn(move || {
                let _ = tx.send(provider.complete(&req));
            })
            .map_err(|_| Stop::Failed("internal", "Auto-apply couldn't start the Claude call (the system refused a new thread). Try again.".into()))?;
        let deadline = Instant::now() + self.t().drafts;
        loop {
            match rx.recv_timeout(Duration::from_millis(20)) {
                Ok(r) => return Ok(r.ok()),
                Err(RecvTimeoutError::Disconnected) => return Ok(None),
                Err(RecvTimeoutError::Timeout) => {}
            }
            self.serve_pending();
            if self.s.cancel.load(Ordering::SeqCst) {
                return Err(Stop::Cancelled);
            }
            if Instant::now() >= deadline {
                return Ok(None);
            }
        }
    }

    /// The page as a string that changes when Next moved to another page (A6).
    /// Field selectors only: an error message added to a label is not a new page (review round 1).
    fn signature(&mut self) -> Result<String, Stop> {
        let p = self.probe()?;
        let fields = self.scan()?.unwrap_or_default();
        Ok(format!("{}|{}", p.host, fields.iter().map(|f| f.selector.as_str()).collect::<Vec<_>>().join(";")))
    }

    /// A6: in review on a multi-step form with a Next button and no final submit, click Next
    /// (never the final submit), wait for the next page and read it. At most [`MAX_PAGES`].
    fn advance(&mut self) -> Result<(), Stop> {
        self.try_next = false;
        let Some((next, fin)) = self.adapter.steps() else { return Ok(()) };
        if self.state() != St::Review || self.fields.iter().any(|f| f.view.blocking) {
            return Ok(());
        }
        let p = self.probe()?;
        if let Some(reason) = self.blocker_of(&p) {
            return self.handoff(reason, None);
        }
        // Next waits for the form's CAPTCHA too: `note_captcha` tries again once it's done.
        if self.captcha_on_form(&p) {
            self.note_captcha(true);
            return Ok(());
        }
        // apply-agent-context B: the agent's Next pick, when the page still shows that button.
        let pick = self.plan_next.clone().filter(|b| p.buttons.contains(b));
        if p.confirmation || p.final_submit || (!p.next && pick.is_none()) {
            return Ok(());
        }
        if self.pages_done + 1 >= MAX_PAGES {
            return self.handoff("too_many_steps", None);
        }
        let before = self.signature()?;
        let arg = json!({ "expected_host": self.listing.target_host, "form_selector": self.adapter.form_selector(), "next": next, "final": fin, "avoid": super::adapters::generic::AVOID_RE, "pick_re": super::adapters::generic::PICK_RE, "pick": pick });
        let deadline = Instant::now() + self.t().field_fill;
        let v = self.drv().eval(js::STEP, &arg, deadline)?;
        if v["ok"] != json!(true) {
            // The probe saw a Next the step script won't press (disabled, or it could send the form).
            return self.handoff("step_stuck", None);
        }
        let n = self.pages_done + 2;
        eprintln!("auto-apply: next page ({n})");
        // Wait for the page to change, without taking commands (no Submit while moving).
        let until = Instant::now() + self.t().navigation;
        loop {
            if self.s.cancel.load(Ordering::SeqCst) {
                return Err(Stop::Cancelled);
            }
            std::thread::sleep(self.t().watch_every.min(Duration::from_millis(200)));
            // Still navigating: not yet (until the deadline below), never `internal`.
            let p = match self.probe() {
                Err(Stop::Failed(code, _)) if UNREADABLE.contains(&code) && Instant::now() < until => continue,
                Err(Stop::Failed(code, _)) if UNREADABLE.contains(&code) => return self.handoff("page_unreadable", None),
                other => other?,
            };
            if p.confirmation {
                // The site's "Next" sent the application. Recorded as it happened: the app clicked a
                // button, not Submit; audited and said in the result (review round 1).
                let summary = format!("Sent by the form's Next button: {}", audit_summary(&self.s.snapshot()));
                self.audit_id = self.store.with(|st| st.audit().begin(AuditKind::Apply, &summary.chars().take(200).collect::<String>(), Some(&self.app.id))).ok();
                self.submit_clicked = true;
                self.extra_warning = Some("The form's Next button sent the application before your Submit. Check the confirmation.".into());
                self.go(Ev::Submit);
                return self.confirmed("app");
            }
            if let Some(reason) = self.blocker_of(&p) {
                return self.handoff(reason, None);
            }
            let now = match self.scan() {
                Err(Stop::Failed(code, _)) if UNREADABLE.contains(&code) && Instant::now() < until => continue,
                other => other?.unwrap_or_default(),
            };
            if format!("{}|{}", p.host, now.iter().map(|f| f.selector.as_str()).collect::<Vec<_>>().join(";")) != before {
                break;
            }
            // The site's validation on Next (apply-agent-context B): repaired once, then the user's.
            if now.iter().any(|f| f.error.is_some()) {
                return self.errors_after_next();
            }
            if !p.site_errors.is_empty() {
                return self.handoff("step_stuck", None);
            }
            if Instant::now() >= until {
                return self.handoff("step_stuck", None);
            }
        }
        for mut f in self.fields.drain(..) {
            f.view.locked = true;
            f.view.blocking = false;
            self.done_fields.push(f);
        }
        self.pages_done += 1;
        self.new_page();
        self.go(Ev::NextPage);
        self.publish_fields();
        self.s.emit("state");
        Ok(())
    }

    /// Next was refused by the site's validation: read the errors, repair once (the page's repair
    /// call, if not spent), and settle; a second refusal waits for the user.
    fn errors_after_next(&mut self) -> Result<(), Stop> {
        let again = self.next_retry;
        self.next_retry = true;
        if !self.after_fill()? {
            return Ok(());
        }
        // Submit is never open for a moment while the form's CAPTCHA isn't done.
        self.captcha_waiting = self.probe().is_ok_and(|p| p.captcha_box);
        self.settle("review");
        if again {
            self.try_next = false;
        }
        Ok(())
    }

    fn needs_fill(&self, f: &RtField) -> bool {
        let wanted = !f.view.value.is_empty()
            && matches!(f.view.source, FieldSource::Profile | FieldSource::Resume | FieldSource::CoverLetter | FieldSource::ApprovedAnswer | FieldSource::DraftAnswer | FieldSource::ClaudeDraft | FieldSource::Preference | FieldSource::Declined | FieldSource::You);
        let fillable = f.upload.is_some() || matches!(f.view.status, FieldStatus::Filled | FieldStatus::NeedsReview);
        let not_too_long = !(f.view.status == FieldStatus::NeedsReview && f.view.note.as_deref().is_some_and(|n| n.starts_with("Too long")));
        wanted && fillable && not_too_long && f.page_value != f.view.value
    }

    /// Write one field into the page (D9): an upload from `output/` only, or fill.js.
    fn fill_one(&mut self, i: usize) -> Result<(), Stop> {
        let f = self.fields[i].clone();
        let ok = if let Some(path) = &f.upload {
            let root = self.cfg.out_dir.canonicalize().ok();
            let canon = path.canonicalize().ok();
            match (root, canon) {
                (Some(r), Some(c)) if c.starts_with(&r) && c.is_file() => match self.drv().set_files(&f.selector, &[c]) {
                    Ok(()) => true,
                    Err(DriverError::Cancelled) => return Err(Stop::Cancelled),
                    Err(DriverError::Closed) => return Err(Stop::Closed),
                    Err(_) => false,
                },
                _ => false,
            }
        } else {
            let arg = json!({ "selector": f.selector, "control": f.view.control, "value": f.view.value, "expected_host": self.listing.target_host });
            let deadline = Instant::now() + self.t().field_fill;
            match self.drv().eval(js::FILL, &arg, deadline) {
                Ok(v) => v["ok"] == json!(true),
                Err(DriverError::Cancelled) => return Err(Stop::Cancelled),
                Err(DriverError::Closed) => return Err(Stop::Closed),
                Err(_) => false,
            }
        };
        let rt = &mut self.fields[i];
        if ok {
            rt.page_value = rt.view.value.clone();
        } else {
            rt.view.status = FieldStatus::FillFailed;
            rt.view.note = Some("Couldn't fill this in the browser. Fill it there, then press Re-check the form.".into());
            rt.view.blocking = rt.view.status.blocks(rt.view.required);
        }
        Ok(())
    }

    /// A value the user changed in Brave: source Browser, fact-guarded when free text (D17).
    fn mark_browser(&self, rt: &mut RtField, value: &str) {
        rt.page_value = value.to_string();
        rt.view.value = value.to_string();
        rt.view.source = FieldSource::Browser;
        rt.view.site_error = None;
        rt.view.draft_doc_id = None;
        rt.view.draft_version = None;
        let problem = if rt.view.key.is_guarded() && !value.trim().is_empty() { self.with_ctx(|c| guard(value, c)) } else { None };
        let empty = value.trim().is_empty() || (rt.view.control == Control::Checkbox && value == "false");
        (rt.view.status, rt.view.note) = match problem {
            Some(p) => (FieldStatus::NeedsInput, Some(guard_note(&p))),
            None if empty && rt.view.required => (FieldStatus::NeedsInput, None),
            None if empty => (FieldStatus::Skipped, None),
            None => (FieldStatus::Filled, None),
        };
        rt.view.blocking = rt.view.status.blocks(rt.view.required);
    }

    /// Re-read the page and take in what changed in Brave. Returns whether anything changed.
    fn sync_from_page(&mut self) -> Result<bool, Stop> {
        // A form that disappeared is a change (never "nothing changed").
        let Some(scanned) = self.scan()? else { return Ok(true) };
        let mut changed = false;
        for f in &scanned {
            let Some(i) = self.fields.iter().position(|x| x.selector == f.selector) else { continue };
            let mut rt = self.fields[i].clone();
            let differs = if rt.view.control == Control::File { f.value != rt.page_value && !(f.value.is_empty() && rt.page_value.is_empty()) } else { !same_value(rt.view.control, &f.value, &rt.page_value) };
            if differs {
                self.mark_browser(&mut rt, &f.value);
                self.fields[i] = rt;
                changed = true;
            }
        }
        Ok(changed)
    }

    /// Blocking set, counts, documents and the field list into the snapshot.
    fn publish_fields(&mut self) {
        for f in &mut self.fields {
            f.view.blocking = f.view.status.blocks(f.view.required);
        }
        let pages_done = self.pages_done;
        let views: Vec<ApplyField> = self.done_fields.iter().chain(&self.fields).map(|f| f.view.clone()).collect();
        let blocking = views.iter().filter(|f| f.blocking).map(|f| Blocking { field_id: f.id.clone(), reason: f.status }).collect();
        let counts = Counts {
            filled: views.iter().filter(|f| f.status == FieldStatus::Filled).count(),
            needs_you: views.iter().filter(|f| f.status.needs_you()).count(),
            skipped: views.iter().filter(|f| f.status == FieldStatus::Skipped).count(),
        };
        let cover = match &self.docs.cover {
            CoverState::None => CoverDoc { status: "none".into(), doc_id: None, version: None },
            CoverState::Draft { id, version } => CoverDoc { status: "draft".into(), doc_id: Some(id.clone()), version: Some(*version) },
            CoverState::Approved { id, version, .. } => CoverDoc { status: "approved".into(), doc_id: Some(id.clone()), version: *version },
        };
        let page_line = self.page_line();
        let approved = self.docs.answers.as_ref().map(|a| a.id.clone());
        let draft = self.docs.drafts.as_ref().map(|d| d.id.clone());
        let cooldown = self.last_submit.map(|t| now_ms() + self.t().submit_gap.saturating_sub(t.elapsed()).as_millis() as u64).filter(|_| self.last_submit.is_some_and(|t| t.elapsed() < self.t().submit_gap));
        self.s.update(|s| {
            s.fields = views;
            s.blocking = blocking;
            s.counts = counts;
            s.documents.cover_letter = cover;
            s.documents.answers_approved_id = approved;
            s.documents.answers_draft_id = draft;
            s.cooldown_until_ms = cooldown;
            s.pages_done = pages_done;
            s.page_line = page_line;
            s.claude.used = s.fields.iter().filter(|f| f.claude.is_some()).count();
        });
    }

    /// "Page 2 of ~3: filled 7, 2 need you" on a multi-step form (apply-agent-context B): exact
    /// when the page says "Step N of M", else one more than this page while Next shows.
    fn page_line(&self) -> Option<String> {
        let page = self.page_label()?;
        let filled = self.fields.iter().filter(|f| f.view.status == FieldStatus::Filled).count();
        let need = self.fields.iter().filter(|f| f.view.status.needs_you()).count();
        Some(format!("{page}: filled {filled}, {need} need you"))
    }

    /// "Page 2 of ~3" on a multi-step form, else None.
    fn page_label(&self) -> Option<String> {
        if self.adapter.steps().is_none() || (self.pages_done == 0 && !self.next_seen && self.steps_total.is_none()) {
            return None;
        }
        let n = self.pages_done + 1;
        let total = match self.steps_total {
            Some(t) if t >= n => t.to_string(),
            _ if self.next_seen => format!("~{}", n + 1),
            _ => n.to_string(),
        };
        Some(format!("Page {n} of {total}"))
    }

    /// After filling or a change: review or needs input, with a new `review_rev`.
    fn settle(&mut self, event: &str) {
        self.publish_fields();
        let blocking = self.fields.iter().any(|f| f.view.blocking);
        // The new rev is visible no later than the new state, so a reader never pairs them wrongly.
        self.s.update(|s| s.review_rev += 1);
        let to = self.go(if blocking { Ev::Blocking } else { Ev::Clean });
        self.try_next = to == St::Review && self.adapter.steps().is_some();
        self.publish_fields();
        self.s.emit(event);
    }

    // -------------------------------------------------------------- waiting and the watcher (D5)

    fn idle_step(&mut self, d: Duration) {
        if let Ok(c) = self.rx.recv_timeout(d) {
            self.dispatch(c);
        }
    }

    fn serve_pending(&mut self) {
        while let Ok(c) = self.rx.try_recv() {
            self.dispatch(c);
        }
    }

    fn refuse(&self, c: Cmd) {
        let st = self.state();
        match c {
            Cmd::Overrides(_, r) | Cmd::Rescan(r) | Cmd::Submit(_, r) | Cmd::Focus(r) => {
                let _ = r.send(Err(ApplyError::bad_state(st)));
            }
            Cmd::Cancel => {}
        }
    }

    fn dispatch(&mut self, c: Cmd) {
        let st = self.state();
        if !matches!(c, Cmd::Cancel) {
            self.last_activity = Instant::now();
        }
        match c {
            // Starting and filling are interrupted by the cancel flag instead.
            Cmd::Cancel if matches!(st, St::Review | St::NeedsInput | St::Handoff) && !self.submit_clicked => self.cancelled("cancelled"),
            Cmd::Cancel => {}
            Cmd::Focus(r) => {
                let out = match self.driver.as_mut().map(|d| d.bring_to_front()) {
                    Some(Ok(())) => Ok(self.s.snapshot()),
                    _ => Err(ApplyError::bad_state(st)),
                };
                let _ = r.send(out);
            }
            Cmd::Overrides(req, r) if matches!(st, St::Review | St::NeedsInput) => {
                let out = self.handle_overrides(req);
                let _ = r.send(out);
            }
            Cmd::Rescan(r) if matches!(st, St::Review | St::NeedsInput | St::Handoff) => {
                let out = self.handle_rescan();
                let _ = r.send(out);
            }
            Cmd::Submit(rev, r) if st == St::Review => {
                let out = self.handle_submit(rev);
                let _ = r.send(out);
            }
            other => self.refuse(other),
        }
    }

    fn wait_and_watch(&mut self) -> Result<(), Stop> {
        let every = self.t().watch_every;
        self.idle_step(every);
        let st = self.state();
        if !matches!(st, St::Review | St::NeedsInput | St::Handoff) || self.s.cancel.load(Ordering::SeqCst) {
            return Ok(());
        }
        if self.last_activity.elapsed() >= self.t().idle || self.started.elapsed() >= self.t().session {
            self.cancelled("expired");
            return Ok(());
        }
        // Task C: while the user works in Brave the page may be navigating or busy; that is a
        // moment to wait out, never a failure. In review it hands off after a while.
        let p = match self.probe() {
            Ok(p) => {
                self.unreadable_since = None;
                p
            }
            Err(Stop::Failed(code, _)) if UNREADABLE.contains(&code) => {
                let since = *self.unreadable_since.get_or_insert_with(Instant::now);
                if st != St::Handoff && since.elapsed() >= self.t().navigation {
                    self.unreadable_since = None;
                    return self.handoff("page_unreadable", None);
                }
                return Ok(());
            }
            Err(e) => return Err(e),
        };
        if p.confirmation {
            return self.confirmed(self.confirmed_by());
        }
        if matches!(st, St::Review | St::NeedsInput) {
            if let Some(reason) = self.blocker_of(&p) {
                return self.handoff(reason, None);
            }
            self.note_captcha(self.captcha_on_form(&p));
        }
        self.tell_captcha();
        if st == St::Handoff {
            self.carry_on(&p);
        }
        Ok(())
    }

    /// In review: the form's CAPTCHA box appeared, was completed, or expired again.
    fn note_captcha(&mut self, on: bool) {
        if self.captcha_waiting == on {
            return;
        }
        self.captcha_waiting = on;
        let review = self.state() == St::Review;
        self.s.update(|s| {
            s.captcha_waiting = on;
            s.can_submit = review && !on;
        });
        self.try_next |= !on && review && self.adapter.steps().is_some();
        self.s.emit("review");
    }

    /// One notification per hand-off, and one per session for the box on the form, once the check
    /// has waited a few looks.
    fn tell_captcha(&mut self) {
        let handoff = self.s.snapshot().handoff.filter(|h| matches!(h.reason.as_str(), "captcha" | "bot_check"));
        if !self.captcha_waiting && handoff.is_none() {
            self.captcha_looks = 0;
            return;
        }
        self.captcha_looks += 1;
        if self.captcha_told || self.captcha_looks < NOTIFY_LOOKS {
            return;
        }
        self.captcha_told = true;
        let company = self.s.snapshot().company;
        crate::scheduler::notify::native(crate::scheduler::notify::captcha_notice(&company, &self.app.id, self.captcha_waiting, handoff.is_some_and(|h| h.submit_clicked)));
    }

    /// The user completed the check (or the site let the browser through): carry on without
    /// Continue. Never after the Submit click, when the site may be sending the application.
    fn carry_on(&mut self, p: &Probe) {
        let check = self.s.snapshot().handoff.is_some_and(|h| !h.submit_clicked && matches!(h.reason.as_str(), "captcha" | "bot_check"));
        let look_again = self.look_again(p);
        if !check || self.auto_continues >= MAX_AUTO_CONTINUES || !p.ready || self.blocker_of(p).is_some() || !(p.page || look_again) {
            self.clear_looks = 0;
            return;
        }
        self.clear_looks += 1;
        if self.clear_looks >= CLEAR_LOOKS {
            self.auto_continues += 1;
            self.last_activity = Instant::now();
            self.resume_filling(look_again);
        }
    }

    /// Past a check, and the listing is back: the app looks for the form again.
    fn look_again(&self, p: &Probe) -> bool {
        !p.page && self.listing.ats == Ats::Generic && self.untouched()
    }

    fn resume_filling(&mut self, look_again: bool) {
        if look_again {
            self.nav_pressed.clear();
            self.nav_seen.clear();
        }
        self.go(Ev::BlockerGone);
        self.s.emit("state");
    }

    /// D6: the app's own submission only while its click is still the one in flight (a hand-off
    /// that followed it); otherwise the user sent it in Brave.
    fn confirmed_by(&self) -> &'static str {
        let after_click = self.state() == St::Handoff && self.s.snapshot().handoff.is_some_and(|h| h.submit_clicked);
        if after_click {
            "app"
        } else {
            "you_in_brave"
        }
    }

    // -------------------------------------------------------------- commands

    fn handle_rescan(&mut self) -> Result<Snapshot, ApplyError> {
        if let Some(t) = self.last_rescan.filter(|t| t.elapsed() < self.t().rescan_gap) {
            let left = self.t().rescan_gap.saturating_sub(t.elapsed()).as_millis() as u64;
            return Err(ApplyError::new(429, "cooldown", "Wait a few seconds before trying again.").with("retry_after_ms", json!(left.max(1))));
        }
        self.last_rescan = Some(Instant::now());
        let to_err = |_: Stop| ApplyError::new(409, "bad_state", "The auto-apply window isn't available. Cancel, then start again.");
        if self.state() == St::Handoff {
            let busy = |e: Stop| match e {
                Stop::Failed(c, _) if c != "browser_unavailable" => ApplyError::new(409, "page_busy", "The page is still changing in the browser. Wait a moment, then press Continue."),
                other => to_err(other),
            };
            let mut p = self.probe().map_err(busy)?;
            // The user opened the form on the employer's other host or its job board.
            if !p.confirmation && p.host != self.listing.target_host && self.follow_page(false).map_err(busy)? {
                p = self.probe().map_err(busy)?;
            }
            // Past a sign-in or a check, and the listing is back: the app looks for the form again.
            let wall = self.s.snapshot().handoff.is_some_and(|h| matches!(h.reason.as_str(), "login" | "mfa" | "captcha" | "bot_check"));
            let look_again = wall && self.look_again(&p);
            if p.confirmation {
                self.confirmed(self.confirmed_by()).map_err(to_err)?;
                return Ok(self.s.snapshot());
            }
            if let Some(reason) = self.blocker_of(&p).or(if p.page || look_again { None } else { Some("unknown_page") }) {
                let message = self.handoff_message(reason, None, &p.host);
                let clicked = self.submit_clicked;
                let keep = self.s.snapshot().handoff.filter(|h| h.reason == "unknown_element" && reason == "unknown_page");
                self.s.update(|s| s.handoff = Some(keep.unwrap_or(Handoff { reason: reason.into(), message, submit_clicked: clicked })));
                self.go(Ev::Blocker);
                self.s.emit("handoff");
                return Ok(self.s.snapshot());
            }
            self.resume_filling(look_again);
            return Ok(self.s.snapshot());
        }
        let changed = self.sync_from_page().map_err(to_err)?;
        // Re-resolve fields still waiting on a source (an approval in Generate, a new default).
        self.load_sources();
        let reloaded = self.reload_waiting().map_err(to_err)?;
        if changed || reloaded {
            self.settle("review");
        }
        Ok(self.s.snapshot())
    }

    /// Fields with no value of the user's: resolve again, fill what now has a source.
    fn reload_waiting(&mut self) -> Result<bool, Stop> {
        let mut changed = false;
        for i in 0..self.fields.len() {
            let f = &self.fields[i];
            let waiting = matches!(f.view.source, FieldSource::NeedsYou | FieldSource::Skipped) || (f.view.source == FieldSource::DraftAnswer && f.view.status == FieldStatus::NeedsReview);
            if !waiting || f.view.key == FieldKey::Unknown || f.view.claude.is_some() {
                continue;
            }
            if self.reresolve(i)? {
                changed = true;
            }
        }
        Ok(changed)
    }

    /// Resolve field `i` again (override `reload`); fill it when it now has a value.
    fn reresolve(&mut self, i: usize) -> Result<bool, Stop> {
        let f = self.fields[i].clone();
        let scanned = ScannedField { value: f.page_value.clone(), ..f.scanned.clone() };
        let on = self.fill_all;
        let r = self.with_ctx(|c| fields::resolve_opts(&scanned, f.view.key, c, on));
        if r.source == f.view.source && r.value == f.view.value && r.status == f.view.status {
            return Ok(false);
        }
        let mut rt = self.view(&scanned, f.view.key, &r);
        rt.page_value = f.page_value.clone();
        self.fields[i] = rt;
        if self.needs_fill(&self.fields[i]) {
            self.fill_checked(i)?;
        }
        Ok(true)
    }

    /// Fill field `i` after checking the page is still on the target host (D22).
    fn fill_checked(&mut self, i: usize) -> Result<(), Stop> {
        let p = self.probe()?;
        if self.blocker_of(&p) == Some("off_domain") {
            return Err(Stop::Failed("off_domain", String::new()));
        }
        self.fill_one(i)
    }

    fn handle_overrides(&mut self, req: OverridesRequest) -> Result<Snapshot, ApplyError> {
        let snap = self.s.snapshot();
        if req.review_rev != snap.review_rev {
            return Err(rev_conflict(snap.review_rev));
        }
        if req.overrides.is_empty() || req.overrides.len() > MAX_OVERRIDES {
            return Err(ApplyError::new(400, "bad_request", "Send 1 to 50 changes."));
        }
        let mut seen = vec![];
        let mut errors = vec![];
        let err = |field: &str, code: &str, message: &str| json!({ "field": field, "code": code, "message": message });
        // 1. Validate everything first: all or none.
        for o in &req.overrides {
            if seen.contains(&o.field_id) {
                return Err(ApplyError::new(400, "bad_request", "One change per field."));
            }
            seen.push(o.field_id.clone());
            let Some(f) = self.fields.iter().find(|f| f.view.id == o.field_id) else {
                if self.done_fields.iter().any(|f| f.view.id == o.field_id) {
                    errors.push(err(&o.field_id, "locked", "That page is done. Go back in the browser to change it."));
                } else {
                    errors.push(err(&o.field_id, "unknown_field", "That field isn't on this form."));
                }
                continue;
            };
            let v = &f.view;
            match o.action.as_str() {
                "set" => {
                    let Some(value) = o.value.as_deref() else {
                        errors.push(err(&v.id, "missing_value", "Type or choose a value."));
                        continue;
                    };
                    if v.control == Control::File || v.control == Control::Unknown {
                        errors.push(err(&v.id, "not_settable", "Fill this one in the auto-apply window."));
                    } else if v.control.is_choice() && v.options.as_deref().is_some_and(|os| !os.iter().any(|x| x.value == value)) {
                        errors.push(err(&v.id, "not_an_option", "Choose one of the site's options."));
                    } else if v.control == Control::Date && !value.is_empty() && !(value.len() == 10 && value.bytes().enumerate().all(|(i, c)| if i == 4 || i == 7 { c == b'-' } else { c.is_ascii_digit() })) {
                        errors.push(err(&v.id, "not_a_date", "Pick a date."));
                    } else if v.control == Control::Checkbox && value != "true" && value != "false" {
                        errors.push(err(&v.id, "not_an_option", "Tick or untick it."));
                    } else if v.max_length.is_some_and(|m| value.chars().count() > m as usize) {
                        errors.push(err(&v.id, "too_long", &format!("Keep it to {} characters or fewer.", v.max_length.unwrap_or(0))));
                    } else if v.control.is_text() && value.trim().is_empty() && v.required {
                        errors.push(err(&v.id, "missing_value", "Type a value."));
                    } else if o.save_to_defaults {
                        if !v.can_save_default {
                            errors.push(err(&v.id, "not_settable", "This answer can't be saved for next time."));
                        } else if matches!(v.key, FieldKey::WorkAuthorized | FieldKey::NeedsSponsorship) && v.control.is_choice() {
                            let label = v.options.as_deref().and_then(|os| os.iter().find(|x| x.value == value)).map(|x| x.label.clone()).unwrap_or_default();
                            let yes = yes_no_option(&[SelectOption { value: String::new(), label: label.clone() }], true).is_some();
                            let no = yes_no_option(&[SelectOption { value: String::new(), label }], false).is_some();
                            if !yes && !no {
                                errors.push(err(&v.id, "not_yes_no", "Only a Yes or No answer can be saved for next time."));
                            }
                        } else if matches!(v.key, FieldKey::NoticePeriod | FieldKey::SalaryExpectation) && v.control.is_text() {
                            if let Some(e) = check_text(v.key.as_str(), value) {
                                errors.push(err(&v.id, e.code, &e.message));
                            }
                        }
                    }
                }
                "accept_draft" if !matches!(v.source, FieldSource::DraftAnswer | FieldSource::ClaudeDraft) || v.status != FieldStatus::NeedsReview || v.value.is_empty() => {
                    errors.push(err(&v.id, "not_settable", "Only a draft answer can be accepted."));
                }
                "decline" if !v.can_decline => errors.push(err(&v.id, "cannot_decline", "This question has no decline option.")),
                "skip" if v.required => {
                    return Err(ApplyError::new(400, "required_field", "This field is required on the form, so it can't be skipped.").with("field_id", json!(v.id)));
                }
                "accept_draft" | "decline" | "skip" | "reload" => {}
                _ => errors.push(err(&v.id, "unknown_action", "Use set, accept_draft, skip, decline or reload.")),
            }
        }
        if !errors.is_empty() {
            return Err(ApplyError::new(400, "invalid_override", "Some changes need attention.").with("errors", Value::Array(errors)));
        }
        // 2. The fact guard on free text (D17).
        for o in req.overrides.iter().filter(|o| o.action == "set") {
            let f = self.fields.iter().find(|f| f.view.id == o.field_id).expect("validated");
            let value = o.value.as_deref().unwrap_or("");
            if f.view.key.is_guarded() && f.view.control.is_text() && !value.trim().is_empty() {
                if let Some(problem) = self.with_ctx(|c| guard(value, c)) {
                    return Err(ApplyError::new(422, "fact_guard", "The answer says something your profile doesn't support.").with("field_id", json!(f.view.id)).with("problem", json!(problem)));
                }
            }
        }
        // 3. Apply and fill.
        let mut saves: Vec<(FieldKey, String, String)> = vec![];
        for o in &req.overrides {
            let i = self.fields.iter().position(|f| f.view.id == o.field_id).expect("validated");
            let v = self.fields[i].view.clone();
            let mut fill = false;
            match o.action.as_str() {
                "set" => {
                    let value = o.value.clone().unwrap_or_default();
                    let rt = &mut self.fields[i];
                    rt.view.value = value.clone();
                    rt.view.source = FieldSource::You;
                    let empty = value.trim().is_empty() || (v.control == Control::Checkbox && value == "false");
                    rt.view.status = if empty { if v.required { FieldStatus::NeedsInput } else { FieldStatus::Skipped } } else { FieldStatus::Filled };
                    rt.view.note = None;
                    rt.view.site_error = None;
                    rt.upload = None;
                    fill = true;
                    if o.save_to_defaults {
                        let label = v.options.as_deref().and_then(|os| os.iter().find(|x| x.value == value)).map(|x| x.label.clone()).unwrap_or_else(|| value.clone());
                        saves.push((v.key, value, label));
                    }
                }
                "accept_draft" => {
                    let rt = &mut self.fields[i];
                    rt.view.status = FieldStatus::Filled;
                    rt.view.note = None;
                    fill = rt.page_value != rt.view.value;
                }
                "skip" => {
                    let rt = &mut self.fields[i];
                    rt.view.source = FieldSource::Skipped;
                    rt.view.status = FieldStatus::Skipped;
                    rt.view.note = None;
                }
                "decline" => {
                    let d = v.options.as_deref().and_then(decline_option).cloned().expect("validated");
                    let rt = &mut self.fields[i];
                    rt.view.value = d.value;
                    rt.view.source = FieldSource::Declined;
                    rt.view.status = FieldStatus::Filled;
                    rt.view.note = None;
                    fill = true;
                    if o.save_to_defaults {
                        saves.push((v.key, "decline".into(), "decline".into()));
                    }
                }
                _ => {
                    // reload: an approval in Generate or in the card, or a new default.
                    self.load_sources();
                    match self.reresolve(i) {
                        Ok(_) => {}
                        Err(Stop::Failed("off_domain", _)) => {}
                        Err(_) => return Err(ApplyError::bad_state(self.state())),
                    }
                }
            }
            if fill {
                self.fields[i].view.blocking = self.fields[i].view.status.blocks(v.required);
                if !self.fields[i].view.value.is_empty() || v.control.is_text() {
                    match self.fill_checked(i) {
                        Ok(()) => {}
                        Err(Stop::Failed("off_domain", _)) => {
                            let _ = self.handoff("off_domain", None);
                            return Err(ApplyError::bad_state(St::Handoff));
                        }
                        Err(Stop::Cancelled) | Err(Stop::Closed) | Err(Stop::Failed(..)) => {
                            let rt = &mut self.fields[i];
                            rt.view.status = FieldStatus::FillFailed;
                            rt.view.note = Some("Couldn't fill this in the browser. Fill it there, then press Re-check the form.".into());
                        }
                    }
                }
            }
        }
        // "Save for next time" (D14): one key, after the same validation.
        if !saves.is_empty() {
            let mut d = self.store.with(ApplyDefaults::load).unwrap_or_default();
            for (key, value, label) in saves {
                match key {
                    FieldKey::WorkAuthorized | FieldKey::NeedsSponsorship => {
                        let b = if self.fields.iter().any(|f| f.view.key == key && f.view.control.is_text()) { value.trim().eq_ignore_ascii_case("yes") } else { yes_no_option(&[SelectOption { value: String::new(), label: label.clone() }], true).is_some() };
                        if key == FieldKey::WorkAuthorized {
                            d.work_authorized = Some(b);
                        } else {
                            d.needs_sponsorship = Some(b);
                        }
                    }
                    FieldKey::NoticePeriod => d.notice_period = Some(value.trim().to_string()),
                    FieldKey::SalaryExpectation => d.salary_expectation = Some(value.trim().to_string()),
                    k => {
                        if let Some(name) = eeo_default_key(k) {
                            let c = if value == "decline" { EeoChoice::Decline } else { EeoChoice::Label(label.chars().take(80).collect()) };
                            d.eeo.set(name, Some(c));
                        }
                    }
                }
            }
            if let Err(e) = self.store.with(|s| d.save(s)) {
                eprintln!("auto-apply: defaults not saved: {e:#}");
            }
            self.defaults = d;
        }
        self.settle("review");
        Ok(self.s.snapshot())
    }

    /// The submit click (D19 step 5). The ONLY place the submit script runs; called only from
    /// [`Runner::handle_submit`].
    fn click_submit(&mut self) -> Result<(), DriverError> {
        let arg = json!({
            "submit_selector": self.adapter.submit_selector(),
            "form_selector": self.adapter.form_selector(),
            "expected_host": self.listing.target_host,
            "submit_text": self.adapter.steps().map(|(_, fin)| fin),
        });
        let deadline = Instant::now() + self.t().field_fill;
        let v = self.drv().eval(js::SUBMIT, &arg, deadline)?;
        if v["ok"] == json!(true) {
            Ok(())
        } else {
            Err(DriverError::Protocol("no submit button".into()))
        }
    }

    /// D19: re-check, audit, one click. `review_rev` was checked by the API against the
    /// snapshot; it is checked again here against the runner's own state.
    fn handle_submit(&mut self, review_rev: u64) -> Result<Snapshot, ApplyError> {
        let snap = self.s.snapshot();
        if snap.state != St::Review {
            return Err(ApplyError::bad_state(snap.state));
        }
        if review_rev != snap.review_rev {
            return Err(rev_conflict(snap.review_rev));
        }
        if let Some(t) = self.last_submit.filter(|t| t.elapsed() < self.t().submit_gap) {
            let left = self.t().submit_gap.saturating_sub(t.elapsed()).as_millis() as u64;
            return Err(ApplyError::new(429, "cooldown", "Wait a few seconds before trying again.").with("retry_after_ms", json!(left.max(1))));
        }
        let unavailable = |_: Stop| ApplyError::new(409, "bad_state", "The auto-apply window isn't available. Cancel, then start again.");
        // The form must be showing, on the target host, with nothing in the way.
        let p = self.probe().map_err(unavailable)?;
        if p.confirmation {
            self.confirmed(self.confirmed_by()).map_err(unavailable)?;
            return Err(ApplyError::bad_state(self.state()));
        }
        if let Some(reason) = self.blocker_of(&p).or(if p.page { None } else { Some("unknown_page") }) {
            self.handoff(reason, None).map_err(unavailable)?;
            return Err(ApplyError::bad_state(St::Handoff));
        }
        if self.captcha_on_form(&p) {
            self.note_captcha(true);
            let _ = self.drv().bring_to_front();
            return Err(ApplyError::new(409, "captcha_waiting", "Complete the CAPTCHA in the auto-apply window first, then press Submit again."));
        }
        // A6: a multi-step form is sent only from its last page, by its final submit button.
        if self.adapter.steps().is_some() && !p.final_submit {
            return Err(ApplyError::new(409, "not_last_page", "This isn't the form's last page yet. Check the auto-apply window."));
        }
        // 2. Re-check the form: anything changed in Brave must be confirmed first.
        if self.sync_from_page().map_err(unavailable)? {
            self.settle("review");
            let s = self.s.snapshot();
            return Err(ApplyError::new(409, "form_changed", "Some fields were changed in the browser. Check them, then press Submit again.").with("session", serde_json::to_value(&s).unwrap_or(Value::Null)));
        }
        // 3. Nothing may block.
        self.publish_fields();
        let blocking = self.s.snapshot().blocking;
        if !blocking.is_empty() {
            return Err(blocked_fields(&blocking));
        }
        // 4. The pending audit entry, before the click.
        let summary = audit_summary(&self.s.snapshot());
        let audit = self.store.with(|s| s.audit().begin(AuditKind::Apply, &summary, Some(&self.app.id)));
        let Ok(audit_id) = audit else {
            return Err(ApplyError::new(500, "audit_failed", "Couldn't write the audit log entry, so nothing was sent."));
        };
        self.audit_id = Some(audit_id);
        // 5. Click.
        self.submit_clicked = true;
        self.last_submit = Some(Instant::now());
        self.click_at = Some(Instant::now());
        self.go(Ev::Submit);
        self.s.update(|s| s.site_errors.clear());
        self.publish_fields();
        self.s.emit("state");
        if self.click_submit().is_err() {
            self.finish_audit(AuditOutcome::Failed);
            eprintln!("auto-apply: the submit click failed");
        }
        Ok(self.s.snapshot())
    }

    fn finish_audit(&mut self, outcome: AuditOutcome) {
        if let Some(id) = self.audit_id.take() {
            if let Err(e) = self.store.with(|s| s.audit().finish(id, outcome)) {
                eprintln!("warning: the auto-apply audit entry could not be finished: {e:#}");
            }
        }
    }

    /// D19 step 6: confirmation, site errors, a blocker, or a timeout.
    fn watch_submit(&mut self) -> Result<(), Stop> {
        let every = self.t().watch_every;
        self.idle_step(every);
        let p = self.probe()?;
        if p.confirmation {
            return self.confirmed("app");
        }
        if !p.site_errors.is_empty() {
            return self.site_errors(p.site_errors);
        }
        if let Some(reason) = p.blocker() {
            return self.handoff(reason, None);
        }
        let waited = self.click_at.map_or(Duration::ZERO, |t| t.elapsed());
        if waited >= self.t().confirmation {
            self.finish_audit(AuditOutcome::Failed);
            self.s.update(|s| s.error = Some(SessionError { code: "no_confirmation".into(), message: NO_CONFIRMATION.into(), retryable: false }));
            self.finish_attempt("failed", Some("no_confirmation"), None, None, None);
            self.go(Ev::NoConfirmation);
            self.failed_at = Some(Instant::now());
            self.s.emit("done");
        }
        Ok(())
    }

    /// The site refused the submission: errors onto their fields, back to review (D19).
    fn site_errors(&mut self, errs: Vec<ProbeError>) -> Result<(), Stop> {
        self.finish_audit(AuditOutcome::Failed);
        // That click is over: a later confirmation is the user's own (never auto-Applied).
        self.submit_clicked = false;
        self.click_at = None;
        // A 422 page may have reloaded the form: put back what the app had filled.
        if let Some(scanned) = self.scan()? {
            for f in scanned {
                if let Some(i) = self.fields.iter().position(|x| x.selector == f.selector) {
                    self.fields[i].page_value = f.value.clone();
                    if f.value.is_empty() && !self.fields[i].view.value.is_empty() && self.needs_fill(&self.fields[i]) {
                        // D22: still only on the target host.
                        match self.fill_checked(i) {
                            Err(Stop::Failed("off_domain", _)) => return self.handoff("off_domain", None),
                            other => other?,
                        }
                    }
                }
            }
        }
        let mut list = vec![];
        let mut mapped = false;
        for e in errs {
            let target = e.for_.as_deref().and_then(|n| self.fields.iter().position(|f| f.name.as_deref() == Some(n) || f.dom_id.as_deref() == Some(n)));
            let field_id = target.map(|i| {
                let rt = &mut self.fields[i];
                rt.view.status = FieldStatus::SiteError;
                rt.view.site_error = Some(e.text.clone());
                mapped = true;
                rt.view.id.clone()
            });
            list.push(SiteError { field_id, message: e.text });
        }
        self.publish_fields();
        self.s.update(|s| {
            s.site_errors = list;
            s.review_rev += 1;
        });
        self.go(if mapped { Ev::SiteErrorsMapped } else { Ev::SiteErrorsUnmapped });
        self.publish_fields();
        self.s.emit("site_errors");
        Ok(())
    }

    /// D20: the confirmation page. By the app: screenshot, Applied, audit ok. Sent by the user
    /// in Brave: recorded, but Applied only after their "Mark as Applied" click.
    fn confirmed(&mut self, by: &'static str) -> Result<(), Stop> {
        let mut warnings: Vec<String> = self.extra_warning.take().into_iter().collect();
        let shot = match self.save_screenshot() {
            Ok(rel) => Some(rel),
            Err(()) => {
                warnings.push("The confirmation screenshot couldn't be saved.".to_string());
                None
            }
        };
        let at = now_ms();
        let app_click = by == "app";
        if app_click {
            let recorded = Tracker::load(self.store.clone()).and_then(|mut t| t.record_applied(&self.app.id, self.listing.ats.as_str(), self.listing.listing_url.as_str(), &self.s.id, at));
            if let Err(e) = recorded {
                eprintln!("auto-apply: the mission could not be marked Applied: {e:#}");
                warnings.push("The mission couldn't be marked Applied: set its status yourself.".into());
            }
            self.finish_audit(AuditOutcome::Ok);
        }
        let id = self.s.id.clone();
        self.s.update(|s| {
            s.result = Some(ResultView {
                submitted_ms: at,
                submitted_by: by.into(),
                attempt_id: id.clone(),
                screenshot_url: shot.as_ref().map(|_| format!("/api/apply/attempts/{id}/screenshot")),
                warnings,
                applied: app_click,
                needs_mark_applied: !app_click,
            });
            s.handoff = None;
            s.progress = None;
            s.step = if app_click { "Application sent".into() } else { "You sent it in the browser".into() };
        });
        // The stored attempt is final before the snapshot says so.
        self.finish_attempt("submitted", None, Some(at), Some(by), shot.as_deref());
        self.go(if app_click { Ev::Confirmed } else { Ev::ConfirmedByUser });
        self.s.update(|s| s.step = if app_click { "Application sent".into() } else { "You sent it in the browser".into() });
        self.s.emit("done");
        std::thread::sleep(self.t().close_after_confirm);
        if let Some(mut d) = self.driver.take() {
            d.close();
        }
        Ok(())
    }

    /// `<data dir>/apply/<id>/confirmation.png`, the folder 0700 and the file 0600 (D20).
    fn save_screenshot(&mut self) -> Result<String, ()> {
        let png = self.drv().screenshot().map_err(|_| ())?;
        let dir = self.cfg.data_dir.join(SHOTS_DIR).join(&self.s.id);
        std::fs::create_dir_all(&dir).map_err(|_| ())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            let _ = std::fs::set_permissions(self.cfg.data_dir.join(SHOTS_DIR), std::fs::Permissions::from_mode(0o700));
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).map_err(|_| ())?;
            use std::io::Write;
            let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(dir.join("confirmation.png")).map_err(|_| ())?;
            f.write_all(&png).map_err(|_| ())?;
        }
        #[cfg(not(unix))]
        std::fs::write(dir.join("confirmation.png"), &png).map_err(|_| ())?;
        Ok(format!("{}/confirmation.png", self.s.id))
    }

    /// A failed session keeps its window (D3) until Cancel, a new session or the time limit.
    fn keep_failed_window(&mut self) {
        let until = self.failed_at.unwrap_or_else(Instant::now) + self.t().failed_window;
        while Instant::now() < until && self.driver.is_some() {
            match self.rx.recv_timeout(Duration::from_millis(50)) {
                Ok(Cmd::Cancel) => break,
                Ok(Cmd::Focus(r)) => {
                    let out = match self.driver.as_mut().map(|d| d.bring_to_front()) {
                        Some(Ok(())) => Ok(self.s.snapshot()),
                        _ => Err(ApplyError::bad_state(St::Failed)),
                    };
                    let _ = r.send(out);
                }
                Ok(other) => self.refuse(other),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
    }
}

/// Field counts by source for a terminal summary (tests and the attempts list).
pub fn counts_by_source(s: &Snapshot) -> BTreeMap<String, usize> {
    let mut m = BTreeMap::new();
    for f in &s.fields {
        *m.entry(f.source.as_str().to_string()).or_default() += 1;
    }
    m
}

/// The audit summary of a Mark as Applied (D20); D32 reads it as the user's own send.
const MARKED_PREFIX: &str = "Sent in the browser by you: ";
/// The same summary as written before desktop-first-run (D6): still read, never written.
const MARKED_PREFIX_BEFORE: &str = "Sent in Brave by you: ";

/// `YYYY-MM-DD` (UTC) for a time in ms since the epoch (the D32 message; the HUD shows its own date).
pub fn ymd(ms: u64) -> String {
    // Howard Hinnant's civil_from_days.
    let z = (ms / 86_400_000) as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}
