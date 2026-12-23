//! The global assistant over HTTP (add-assistant D3, D4, D10, D13).
//!
//! - `GET /api/assistant/status`: the Claude connection (as `/api/chat/status`) and today's usage.
//! - `GET /api/assistant/threads`, `GET|DELETE /api/assistant/threads/{id}`: saved threads (the
//!   `assistant_threads` and `assistant_messages` tables, harden-assistant H1: at most 20 threads
//!   of 200 messages).
//! - `POST /api/assistant`: one turn through [`crate::ai::assistant::run`]; every proposed action
//!   is prepared against current data and guarded here, and kept in an in-memory session (30
//!   minutes, at most 32, cleared by delete-all) with the sources the guard needs again.
//! - `POST /api/assistant/accept`, `/reject`, `/undo`: act on the session's actions, never on
//!   action text sent by the client. Profile accepts write through `editor_api::profile_write` (one
//!   backup per accept); undo restores exactly that backup while it is still the latest.
//!
//! Errors are `{error, code}`. The daily cap (60 provider calls per UTC day,
//! `RESUME_ASSISTANT_DAILY_CAP` for tests) counts every round of the tool loop.

use crate::ai::assistant::profile::{self as pa, ApplyError, Kind, ProfileChange};
use crate::ai::assistant::{self as asst, Card, GuardItem, RawAction, Source, SourceKind, Sources, ToolHost, Turn};
use crate::ai::web::{self, WebEvent, WebPolicy};
use crate::assist::ChatMsg;
use crate::profile::Profile;
use crate::server::{lock, AppState};
use crate::store::audit::AuditKind;
use crate::tracker::{now_ms, valid_id, Status as AppStatus};
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

#[path = "assistant_pipeline.rs"]
mod pipeline;
/// Letter and document actions (tasks 6.2).
#[path = "assistant_letters.rs"]
mod letters;
#[path = "assistant_mission.rs"]
mod mission;
/// Server and stage actions (assistant-full-coverage C2).
#[path = "assistant_more.rs"]
mod more;
/// User-gated cards: sends, submits, approvals, deletes (assistant-full-coverage C3).
#[path = "assistant_gated.rs"]
mod gated;

/// No daily cap: the assistant runs on the user's own Claude account. 0 means unlimited; tests and
/// `RESUME_ASSISTANT_DAILY_CAP` can still set one.
pub const DAILY_CAP: u32 = 0;
pub const USAGE_KEY: &str = "assistant_usage";
/// The Auto-accept switch (add-assistant-auto-accept AA1): a JSON bool, off when missing.
pub const AUTO_KEY: &str = "assistant_auto_accept";
/// Auto-accepted cards today: `{day, used}` (AA5).
pub const AUTO_USAGE_KEY: &str = "assistant_auto_usage";
/// Most `unsaved` keys a turn may send, and their longest length.
/// Every open tab's marks count (harden-assistant H9): room for several tabs' editors.
const UNSAVED_KEYS: usize = 60;
const UNSAVED_KEY_CHARS: usize = 160;
pub use crate::store::assistant::{MAX_THREADS, MAX_THREAD_MESSAGES};
pub const SESSION_TTL_MS: u64 = 30 * 60 * 1000;
pub const MAX_SESSIONS: usize = 32;
/// Most ids one accept may name.
pub const ACCEPT_IDS: usize = 20;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/assistant/status", get(status))
        .route("/api/assistant/threads", get(threads))
        .route("/api/assistant/threads/{id}", get(thread_get).delete(thread_delete))
        .route("/api/assistant", post(turn_handler))
        .route("/api/assistant/accept", post(accept))
        .route("/api/assistant/reject", post(reject))
        .route("/api/assistant/undo", post(undo))
        .route("/api/assistant/undo-all", post(undo_all))
        .route("/api/assistant/gate", post(gate_check))
        .route("/api/assistant/gate-done", post(gate_done))
        .route("/api/assistant/auto-confirm", post(auto_confirm))
        .route("/api/assistant/settings", axum::routing::put(put_settings))
}

// ------------------------------------------------------------------ errors

pub(crate) struct AsError {
    status: StatusCode,
    code: &'static str,
    message: String,
    extra: Option<(&'static str, Value)>,
    /// More fields of the body: an accept that failed part-way names what it applied and the
    /// cards as they are now (`applied`, `actions`, `profile_can_undo`, `runs`).
    more: Vec<(&'static str, Value)>,
}

impl IntoResponse for AsError {
    fn into_response(self) -> Response {
        let mut body = json!({ "error": self.message, "code": self.code });
        if let Some((k, v)) = self.extra {
            body[k] = v;
        }
        for (k, v) in self.more {
            body[k] = v;
        }
        (self.status, Json(body)).into_response()
    }
}

type AsResult<T> = Result<T, AsError>;

fn err(status: StatusCode, code: &'static str, m: impl Into<String>) -> AsError {
    AsError { status, code, message: m.into(), extra: None, more: vec![] }
}
fn bad(m: impl Into<String>) -> AsError {
    err(StatusCode::BAD_REQUEST, "bad_request", m)
}
fn internal(e: impl std::fmt::Display) -> AsError {
    err(StatusCode::INTERNAL_SERVER_ERROR, "internal", e.to_string())
}
fn expired() -> AsError {
    err(StatusCode::NOT_FOUND, "session_expired", "These suggestions expired. Ask again.")
}
fn stale(m: impl Into<String>) -> AsError {
    err(StatusCode::CONFLICT, "stale", m)
}

// ------------------------------------------------------------------ state

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CardStatus {
    Open,
    Applied,
    Rejected,
    Stale,
}

#[derive(Clone, Debug)]
enum Payload {
    Profile(ProfileChange),
    AppStatus { id: String, status: AppStatus, job: String },
    /// Jobs and preferences (tasks 6.3, `assistant_jobs`).
    Jobs(Box<crate::api::assistant_jobs::Change>),
    /// Pipeline, Outreach and Inbox actions (`assistant_pipeline.rs`).
    Pipe(pipeline::PipePayload),
    Letters(letters::Change),
    Mission(crate::ai::assistant::mission::MissionChange),
    /// Server and stage actions (`assistant_more.rs`).
    More(Box<more::More>),
    /// A user-gated card (`assistant_gated.rs`): never applied by the server.
    Gated(Box<gated::Gate>),
}

#[derive(Clone, Debug)]
enum Applied {
    /// `written`: a hash of the file the accept wrote; undo refuses when it changed since.
    Profile { backup: PathBuf, accept: u64, written: u64 },
    AppStatus { previous: AppStatus },
    Jobs(crate::api::assistant_jobs::Done),
    Pipe(pipeline::PipeApplied),
    Letters(letters::Undo),
    /// None: a rebuild (nothing to undo).
    Mission(Option<mission::MissionApplied>),
    More(more::MoreApplied),
    /// The user's own click ran the endpoint (gate-done saw its effect): nothing to undo.
    Gated,
}

impl Applied {
    fn can_undo(&self) -> bool {
        match self {
            Applied::Mission(None) | Applied::Gated => false,
            Applied::More(m) => m.can_undo(),
            _ => true,
        }
    }
}

#[derive(Clone, Debug)]
struct Action {
    id: String,
    name: String,
    card: Card,
    items: Vec<GuardItem>,
    source: Source,
    reason: String,
    blocked: Option<String>,
    payload: Payload,
    status: CardStatus,
    applied: Option<Applied>,
    /// An accept is writing it now (a second accept is refused).
    pending: bool,
    /// The profile item a `profile.update` rewrites (`summary/0`, `exp/1/b/2`): the card's target.
    item: Option<String>,
    /// Auto-accept applied it (AA2); `auto_seq` orders those applies (Undo all goes newest first).
    auto: bool,
    auto_seq: u32,
    /// Auto-accept was on and this card still asks: why (AA3), and the reason's code.
    needs_ok: Option<String>,
    needs_ok_kind: Option<&'static str>,
    /// What accepting it turned from approved back into a draft (AA3), decided when it applied
    /// (harden-assistant H4c) and said on the card.
    demotes: Option<String>,
    /// Auto-accept will apply it once the panel confirms nothing it writes to is unsaved
    /// (harden-assistant H4a, `POST /api/assistant/auto-confirm`).
    auto_deferred: bool,
}

impl Action {
    /// A user-gated card (C3): only the user's click on its own button runs it.
    fn gated(&self) -> bool {
        matches!(self.payload, Payload::Gated(_)) || asst::is_user_gated(&self.name)
    }

    /// A stage action (C2): it runs a page's button, on its own (review round 1).
    fn stage(&self) -> bool {
        asst::action_def(&self.name).is_some_and(|a| a.kind == asst::ActionKind::Stage)
    }

    fn json(&self) -> Value {
        let source_label = match self.source.kind {
            SourceKind::Message => "From your message".to_string(),
            SourceKind::Profile => "From your profile".to_string(),
            SourceKind::Web => format!("From {}", self.source.url.as_deref().and_then(web::host_of).unwrap_or_else(|| "a web page".into())),
        };
        let mut v = json!({
            "id": self.id,
            "name": self.name,
            "area": pipeline::area(&self.name).or_else(|| more::area(&self.name)).or_else(|| gated::area(&self.name)).or_else(|| asst::action_def(&self.name).map(|a| a.area)).unwrap_or("profile"),
            "kind": match asst::action_def(&self.name).map(|a| a.kind) {
                Some(asst::ActionKind::UserGated) => "user_gated",
                Some(asst::ActionKind::Stage) => "stage",
                _ => "edit",
            },
            "title": self.card.title,
            "summary": self.card.summary,
            "before": self.card.before,
            "after": self.card.after,
            "destructive": self.card.destructive,
            "alone": !self.gated() && (self.card.destructive || crate::api::assistant_jobs::alone(&self.name) || self.stage()),
            "source": { "kind": self.source.kind, "url": self.source.url, "label": source_label },
            "reason": self.reason,
            "guard": match &self.blocked { Some(r) => json!({ "status": "blocked", "reason": r }), None => json!({ "status": "ok" }) },
            "status": self.status,
            "can_undo": self.applied.as_ref().is_some_and(Applied::can_undo),
            "target": self.target(),
                   "goto": self.goto(),
            "auto": self.auto,
            "needs_ok": self.needs_ok,
            "needs_ok_kind": self.needs_ok_kind,
            "demotes": self.demotes,
            "auto_deferred": self.auto_deferred,
        });
        if let (Payload::Pipe(p), Some(Applied::Pipe(a))) = (&self.payload, &self.applied) {
            pipeline::applied_json(p, a, &mut v);
        }
        if let Payload::Gated(g) = &self.payload {
            v["gate"] = g.json();
            if self.status == CardStatus::Applied {
                v["done"] = json!(gated::done_text(g));
                v["applied_label"] = json!(gated::status_word(g));
            }
        }
        if let (Payload::More(m), Some(Applied::More(a))) = (&self.payload, &self.applied) {
            if let Some(c) = more::client(m) {
                v["client"] = c.clone();
            }
            if let Some(d) = more::done(a) {
                v["done"] = json!(d);
            }
            if self.stage() {
                v["applied_label"] = json!("Ran");
            }
        }
        v
    }
}

impl Action {
    /// What the card's Accept writes to, as the panel's unsaved-edit marks name it (`kind:id`): a
    /// letter, document or recommender, a profile line, an application's notes.
    fn target(&self) -> Value {
        use crate::ai::assistant::mission::MissionChange as M;
        match &self.payload {
            Payload::Letters(c) => letters::target(c),
            Payload::Pipe(pipeline::PipePayload::AddNote { id, .. }) => json!({ "kind": "application", "id": id }),
            Payload::Mission(M::SetNotes { app, .. }) => json!({ "kind": "application", "id": app }),
            Payload::More(m) => more::target(m).unwrap_or(Value::Null),
            Payload::Gated(_) => Value::Null,
            _ => self.item.as_ref().map_or(Value::Null, |id| json!({ "kind": "profile_item", "id": id })),
        }
    }

    /// Whether an open editor's unsaved edits could be overwritten by this card's apply
    /// (harden-assistant H4a): Auto-accept applies these only once the panel confirms.
    fn holdable(&self) -> bool {
        use crate::ai::assistant::mission::MissionChange as M;
        matches!(self.payload, Payload::Letters(_) | Payload::Profile(_) | Payload::Pipe(pipeline::PipePayload::AddNote { .. }) | Payload::Mission(M::SetNotes { .. }))
            || matches!(&self.payload, Payload::More(m) if more::target(m).is_some())
    }

    /// The kind of the unsaved editor that holds this card, if one does: its own target, and for a
    /// profile card any profile line with unsaved edits (a profile write reloads that editor).
    fn held_by(&self, unsaved: &[String]) -> Option<String> {
        let t = self.target();
        if let (Some(k), Some(id)) = (t["kind"].as_str(), t["id"].as_str()) {
            if unsaved.iter().any(|u| u == &format!("{k}:{id}")) {
                return Some(k.to_string());
            }
        }
        (matches!(self.payload, Payload::Profile(_)) && unsaved.iter().any(|u| u.starts_with("profile_item:"))).then(|| "profile_item".to_string())
    }

    /// Where "Go to item" leads (remove-ask-claude-entry-points, the assistant as a navigator): the
    /// HUD's goto helper opens the item's stage and waits for it to load. None: nothing to go to.
    fn goto(&self) -> Value {
        use crate::ai::assistant::mission::MissionChange as M;
        use crate::api::assistant_jobs::Change as J;
        let v = match &self.payload {
            Payload::Profile(c) => asst::profile::goto(c, self.card.before.as_deref()).map(|mut v| {
                // The line's id when the card was made (a hint; the HUD checks it against `text`).
                if let Some(id) = &self.item {
                    v["id"] = json!(id);
                }
                v
            }),
            Payload::AppStatus { id, .. } => Some(json!({ "kind": "application", "id": id })),
            Payload::Mission(m) => Some(match m {
                M::EditLine { app, line, .. } | M::Hide { app, line, .. } => json!({ "kind": "mission", "id": app, "line": line }),
                other => json!({ "kind": "mission", "id": other.app() }),
            }),
            Payload::Letters(c) => Some(letters::target(c)),
            Payload::Pipe(p) => Some(match p {
                pipeline::PipePayload::AddNote { id, .. } => json!({ "kind": "application", "id": id }),
                pipeline::PipePayload::DraftEmail { contact_id, .. } => json!({ "kind": "contact", "id": contact_id }),
                pipeline::PipePayload::ContactUpdate { id, .. } => json!({ "kind": "contact", "id": id }),
            }),
            Payload::More(m) => more::goto(m, match &self.applied {
                Some(Applied::More(a)) => Some(a),
                _ => None,
            }),
            Payload::Gated(g) => Some(gated::goto(g, self.status == CardStatus::Applied)).filter(|v| !v.is_null()),
            Payload::Jobs(j) => Some(match j.as_ref() {
                J::Prefs { .. } => json!({ "kind": "preferences", "id": "preferences" }),
                J::ResumeDefaults { .. } => json!({ "kind": "resume_defaults", "id": "resume" }),
                J::Feedback { job_id, .. } => json!({ "kind": "job", "id": job_id }),
                // The row itself once it exists (harden-assistant H5): the saved search's id, the
                // watchlist line's board.
                J::SavedSearch(_) => match &self.applied {
                    Some(Applied::Jobs(crate::api::assistant_jobs::Done::SavedSearch { id, .. })) => json!({ "kind": "saved_search", "id": id.to_string() }),
                    _ => json!({ "kind": "saved_search", "id": "saved" }),
                },
                J::Watch { .. } => {
                    let board = self.card.after.as_deref().or(self.card.before.as_deref()).and_then(|t| t.lines().next()).map(str::trim).unwrap_or("watchlist");
                    json!({ "kind": "watchlist", "id": board })
                }
            }),
        };
        v.unwrap_or(Value::Null)
    }
}

#[derive(Clone, Debug)]
struct Session {
    id: String,
    thread: String,
    created: u64,
    used: u64,
    sources: Sources,
    actions: Vec<Action>,
    /// The turn searched the web or read a page: Auto-accept leaves every card (AA3).
    web: bool,
    /// The turn read third-party text from the app's data (a reply, a job listing): Auto-accept
    /// leaves every card too (review round 1).
    untrusted: bool,
    /// The turn's context carried the open resume's JD terms (ats-align D7): Auto-accept leaves
    /// its profile cards.
    jd_terms: bool,
}

#[derive(Default)]
pub struct AssistantState {
    sessions: Mutex<Vec<Session>>,
    usage: Mutex<()>,
    threads: Mutex<()>,
    skew_ms: AtomicU64,
    cap_override: AtomicU64,
    accepts: AtomicU64,
    /// Auto-accept caps for tests (0: the default).
    auto_day_override: AtomicU64,
    auto_turn_override: AtomicU64,
}

impl AssistantState {
    fn now(&self) -> u64 {
        now_ms() + self.skew_ms.load(Ordering::SeqCst)
    }

    /// Move this server's clock forward (tests: session expiry).
    pub fn advance_clock(&self, by: std::time::Duration) {
        self.skew_ms.fetch_add(by.as_millis() as u64, Ordering::SeqCst);
    }

    /// Use this daily cap (tests).
    pub fn set_daily_cap(&self, cap: u32) {
        self.cap_override.store(cap as u64, Ordering::SeqCst);
    }

    /// Use this Auto-accept daily cap (tests; 0: the default).
    pub fn set_auto_daily_cap(&self, cap: u32) {
        self.auto_day_override.store(cap as u64, Ordering::SeqCst);
    }

    /// Use this Auto-accept per-turn cap (tests; 0: the default).
    pub fn set_auto_turn_cap(&self, cap: usize) {
        self.auto_turn_override.store(cap as u64, Ordering::SeqCst);
    }

    fn auto_turn_cap(&self) -> usize {
        match self.auto_turn_override.load(Ordering::SeqCst) {
            0 => asst::auto::MAX_AUTO_PER_TURN,
            n => n as usize,
        }
    }

    fn auto_day_cap(&self) -> u32 {
        match self.auto_day_override.load(Ordering::SeqCst) {
            0 => std::env::var("RESUME_ASSISTANT_AUTO_DAILY_CAP").ok().and_then(|v| v.trim().parse().ok()).unwrap_or(asst::auto::AUTO_DAILY_CAP),
            n => n as u32,
        }
    }

    fn cap(&self) -> u32 {
        match self.cap_override.load(Ordering::SeqCst) {
            0 => std::env::var("RESUME_ASSISTANT_DAILY_CAP").ok().and_then(|v| v.trim().parse().ok()).unwrap_or(DAILY_CAP),
            n => n as u32,
        }
    }

    pub fn forget(&self) {
        lock(&self.sessions).clear();
    }

    /// Claim a card as an accept or undo does (tests: another writer holds it). False when it is
    /// already claimed or not there.
    pub fn claim_for_test(&self, session: &str, id: &str) -> bool {
        self.with_session(session, |s| claim(s, &[id.to_string()]).is_ok()).unwrap_or(false)
    }

    /// Release a claim taken with [`claim_for_test`](Self::claim_for_test).
    pub fn release_for_test(&self, session: &str, id: &str) {
        let _ = self.with_session(session, |s| release(s, &[id.to_string()]));
    }

    fn insert(&self, s: Session) {
        let now = self.now();
        let mut all = lock(&self.sessions);
        all.retain(|x| now.saturating_sub(x.created) < SESSION_TTL_MS);
        while all.len() >= MAX_SESSIONS {
            let oldest = all.iter().enumerate().min_by_key(|(_, x)| x.used).map(|(i, _)| i).unwrap_or(0);
            all.remove(oldest);
        }
        all.push(s);
    }

    fn with_session<T>(&self, id: &str, f: impl FnOnce(&mut Session) -> T) -> AsResult<T> {
        let now = self.now();
        let mut all = lock(&self.sessions);
        all.retain(|x| now.saturating_sub(x.created) < SESSION_TTL_MS);
        let s = all.iter_mut().find(|x| x.id == id).ok_or_else(expired)?;
        s.used = now;
        Ok(f(s))
    }
}

/// Delete everything: sessions hold profile text and pages.
pub(crate) fn forget_sessions(st: &AppState) {
    st.assistant().forget();
}

/// Claim cards for writing (an accept, Auto-accept, an undo; harden-assistant H4b): refused when
/// any of them is being written already. Call under the session lock.
fn claim(s: &mut Session, ids: &[String]) -> AsResult<()> {
    if s.actions.iter().any(|x| ids.contains(&x.id) && x.pending) {
        return Err(busy());
    }
    for x in s.actions.iter_mut().filter(|x| ids.contains(&x.id)) {
        x.pending = true;
    }
    Ok(())
}

fn release(s: &mut Session, ids: &[String]) {
    for x in s.actions.iter_mut().filter(|x| ids.contains(&x.id)) {
        x.pending = false;
    }
}

fn busy() -> AsError {
    err(StatusCode::CONFLICT, "busy", "That suggestion is being changed right now. Try again in a moment.")
}

fn file_hash(text: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut h);
    h.finish()
}

fn rand_hex() -> String {
    use std::io::Read;
    let mut b = [0u8; 8];
    if std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut b)).is_err() {
        use std::hash::{BuildHasher, Hasher};
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(now_ms());
        b = h.finish().to_le_bytes();
    }
    b.iter().map(|x| format!("{x:02x}")).collect()
}

// ------------------------------------------------------------------ usage

fn day(st: &AppState) -> String {
    crate::matching::rerank::civil_date((st.assistant().now() / 86_400_000) as i64)
}

fn usage_now(st: &AppState) -> AsResult<Value> {
    let a = st.assistant();
    let d = day(st);
    let stored = st.store().with(|s| s.settings().get(USAGE_KEY)).map_err(internal)?;
    let used = stored.filter(|v| v["day"].as_str() == Some(d.as_str())).and_then(|v| v["used"].as_u64()).unwrap_or(0);
    Ok(json!({ "used": used, "cap": a.cap(), "day": d }))
}

/// Count one provider call, or refuse at the cap.
fn take_call(st: &AppState) -> anyhow::Result<()> {
    let a = st.assistant();
    let _one = lock(&a.usage);
    let u = usage_now(st).map_err(|e| anyhow::anyhow!(e.message))?;
    let (used, cap) = (u["used"].as_u64().unwrap_or(0), u["cap"].as_u64().unwrap_or(0));
    if cap > 0 && used >= cap {
        anyhow::bail!(CapReached);
    }
    st.store().with(|s| s.settings().set(USAGE_KEY, &json!({ "day": u["day"], "used": used + 1 })))?;
    Ok(())
}

#[derive(Debug)]
struct CapReached;
impl std::fmt::Display for CapReached {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Daily limit reached. It resets at 00:00 UTC.")
    }
}
impl std::error::Error for CapReached {}

fn cap_error(st: &AppState) -> AsError {
    AsError { extra: usage_now(st).ok().map(|u| ("usage", u)), ..err(StatusCode::TOO_MANY_REQUESTS, "assistant_cap", "Daily limit reached. It resets at 00:00 UTC.") }
}

// ------------------------------------------------------------------ threads

/// The saved thread `id`, or None (harden-assistant H1: the `assistant_threads` and
/// `assistant_messages` tables).
fn read_thread(st: &AppState, id: &str) -> AsResult<Option<crate::store::SavedThread>> {
    st.store().with(|s| s.assistant_threads().get(id)).map_err(internal)
}

async fn threads(State(st): State<AppState>) -> AsResult<Json<Value>> {
    let list = st.store().with(|s| s.assistant_threads().list()).map_err(internal)?;
    let list: Vec<Value> = list.iter().map(|t| json!({ "id": t.id, "title": t.title, "updated_ms": t.updated_ms, "count": t.count })).collect();
    Ok(Json(json!({ "threads": list })))
}

fn check_thread_id(id: &str) -> AsResult<()> {
    if valid_id(id) && id.starts_with("t-") {
        Ok(())
    } else {
        Err(bad("invalid thread id"))
    }
}

async fn thread_get(State(st): State<AppState>, Path(id): Path<String>) -> AsResult<Json<Value>> {
    check_thread_id(&id)?;
    let t = read_thread(&st, &id)?.ok_or_else(|| err(StatusCode::NOT_FOUND, "not_found", "There's no such thread."))?;
    let mut messages = json!(t.messages);
    // Cards of a live session are read as they are now (a line edited since shows stale).
    for m in messages.as_array_mut().into_iter().flatten() {
        let Some(sid) = m["session"].as_str().map(str::to_string) else { continue };
        if let Ok(s) = st.assistant().with_session(&sid, |s| s.clone()) {
            m["actions"] = json!(cards_now(&st, &s));
        }
    }
    Ok(Json(json!({ "id": id, "title": t.title, "messages": messages })))
}

async fn thread_delete(State(st): State<AppState>, Path(id): Path<String>) -> AsResult<Json<Value>> {
    check_thread_id(&id)?;
    {
        let _one = lock(&st.assistant().threads);
        st.store().with(|s| s.assistant_threads().delete(&id)).map_err(internal)?;
    }
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ status

async fn status(State(st): State<AppState>) -> AsResult<Json<Value>> {
    let mut v = match st.editor() {
        Some(_) => crate::editor_api::chat_status_json(&st),
        None => json!({ "available": false, "provider": null, "plan": null, "can_connect": false }),
    };
    v["usage"] = usage_now(&st)?;
    v["web"] = json!({ "search": v["available"], "fetch": v["available"] });
    v["auto_accept"] = json!(auto_on(&st)?);
    v["auto_usage"] = auto_usage_now(&st)?;
    Ok(Json(v))
}

// ------------------------------------------------------------------ Auto-accept (add-assistant-auto-accept)

fn auto_on(st: &AppState) -> AsResult<bool> {
    Ok(st.store().with(|s| s.settings().get(AUTO_KEY)).map_err(internal)?.and_then(|v| v.as_bool()).unwrap_or(false))
}

fn auto_usage_now(st: &AppState) -> AsResult<Value> {
    let d = day(st);
    let stored = st.store().with(|s| s.settings().get(AUTO_USAGE_KEY)).map_err(internal)?;
    let used = stored.filter(|v| v["day"].as_str() == Some(d.as_str())).and_then(|v| v["used"].as_u64()).unwrap_or(0);
    Ok(json!({ "used": used, "cap": st.assistant().auto_day_cap(), "day": d }))
}

#[derive(Deserialize)]
struct SettingsReq {
    auto_accept: bool,
}

/// `PUT /api/assistant/settings {auto_accept}` (AA1). A tutorial request never gets here (D8).
async fn put_settings(State(st): State<AppState>, body: Bytes) -> AsResult<Json<Value>> {
    let req: SettingsReq = serde_json::from_slice(&body).map_err(|_| bad("send {auto_accept: true|false} as JSON"))?;
    st.store().with(|s| s.settings().set(AUTO_KEY, &json!(req.auto_accept))).map_err(internal)?;
    crate::privacy_api::audit_after(&st, AuditKind::ProfileEdit, if req.auto_accept { "Assistant: Auto-accept turned on" } else { "Assistant: Auto-accept turned off" }, None);
    Ok(Json(json!({ "auto_accept": req.auto_accept })))
}

/// The `unsaved` keys of a turn: `kind:id`, a word and an id. They can only hold cards back.
fn check_unsaved(keys: &[String]) -> AsResult<()> {
    let ok = |k: &String| {
        k.chars().count() <= UNSAVED_KEY_CHARS
            && k.split_once(':').is_some_and(|(kind, id)| !kind.is_empty() && kind.len() <= 40 && kind.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') && !id.is_empty() && !id.chars().any(char::is_control))
    };
    if keys.len() > UNSAVED_KEYS || !keys.iter().all(ok) {
        return Err(bad(format!("unsaved is at most {UNSAVED_KEYS} kind:id keys")));
    }
    Ok(())
}

/// What Auto-accept did: the ids applied, the builds started, and (at turn time) the cards left
/// for the panel's confirmation.
#[derive(Default)]
struct AutoOut {
    applied: Vec<String>,
    runs: Vec<String>,
    deferred: Vec<String>,
}

/// Accept the session's eligible cards on the server, through the manual accept's path (AA2):
/// every non-profile card on its own in card order, then the profile cards together (one backup,
/// as Accept all; if that fails, each alone). Cards that still ask get `needs_ok`.
///
/// At turn time (`confirm` false) a card an open editor could hold (a letter, document,
/// recommender, profile line or application's notes) is not applied but deferred: the panel
/// confirms with what is unsaved by then (harden-assistant H4a), and [`auto_confirm`] applies
/// those (`confirm` true: only the deferred cards, once). Each apply claims its cards as a manual
/// accept does (H4b).
fn auto_accept(st: &AppState, session_id: &str, unsaved: &[String], confirm: bool) -> AutoOut {
    use asst::auto::{ask_reason, Ask, Facts};
    let a = st.assistant();
    // At confirmation: the deferred cards, once (a second confirmation finds none).
    let Ok(session) = a.with_session(session_id, |s| {
        let snapshot = s.clone();
        if confirm {
            for x in s.actions.iter_mut() {
                x.auto_deferred = false;
            }
        }
        snapshot
    }) else {
        return AutoOut::default();
    };
    let candidate = |x: &Action| x.status == CardStatus::Open && (!confirm || x.auto_deferred);
    // The daily count is read, decided on and reserved under one lock, so two turns at once can't
    // both take the last slots; a count that can't be read is the cap (fail closed).
    let usage_lock = lock(&a.usage);
    let today = auto_usage_now(st).ok();
    let day_used = today.as_ref().and_then(|u| u["used"].as_u64()).map_or(u32::MAX, |n| n as u32);
    let (day_cap, turn_cap) = (a.auto_day_cap(), a.auto_turn_cap());
    let already = session.actions.iter().filter(|x| x.auto).count();
    let mut eligible: Vec<String> = vec![];
    let mut deferred: Vec<String> = vec![];
    let mut asks: Vec<(String, Ask)> = vec![];
    let mut prefs_seen = session.actions.iter().any(|x| x.auto && x.name == "preferences.set");
    for x in session.actions.iter().filter(|x| candidate(x)) {
        let stale = mission::stale_reason(st, x);
        let held = x.held_by(unsaved);
        let second_prefs = x.name == "preferences.set" && prefs_seen;
        prefs_seen |= x.name == "preferences.set";
        let facts = Facts {
            name: &x.name,
            user_gated: x.gated(),
            destructive: x.card.destructive,
            alone: crate::api::assistant_jobs::alone(&x.name),
            blocked: x.blocked.is_some(),
            web: session.web || x.source.kind == SourceKind::Web,
            untrusted: session.untrusted,
            jd_terms: session.jd_terms,
            contact: matches!(&x.payload, Payload::Profile(c) if pa::contact_change(c).is_some()),
            no_undo: x.name == "mission.rebuild" || more::no_undo(&x.name),
            stale: stale.as_deref(),
            held: held.as_deref(),
            second_prefs,
            turn_used: already + eligible.len() + deferred.len(),
            turn_cap,
            day_left: if day_cap == 0 { u32::MAX } else { day_cap.saturating_sub(day_used.saturating_add(eligible.len() as u32)) },
        };
        match ask_reason(&facts) {
            None if !confirm && x.holdable() => deferred.push(x.id.clone()),
            None => eligible.push(x.id.clone()),
            Some(r) => asks.push((x.id.clone(), r)),
        }
    }
    let reserved = eligible.len() as u64;
    if let Some(u) = today.as_ref().filter(|_| reserved > 0) {
        let used = u["used"].as_u64().unwrap_or(0) + reserved;
        if st.store().with(|s| s.settings().set(AUTO_USAGE_KEY, &json!({ "day": u["day"], "used": used }))).is_err() {
            // Not counted: nothing is applied.
            asks.extend(eligible.drain(..).map(|id| (id, Ask::DailyCap)));
        }
    }
    drop(usage_lock);
    let is_profile = |id: &String| session.actions.iter().any(|x| &x.id == id && matches!(x.payload, Payload::Profile(_)));
    let mut steps: Vec<Vec<String>> = eligible.iter().filter(|id| !is_profile(id)).map(|id| vec![id.clone()]).collect();
    let profile: Vec<String> = eligible.iter().filter(|id| is_profile(id)).cloned().collect();
    if !profile.is_empty() {
        steps.push(profile);
    }
    let (mut applied, mut runs) = (vec![], vec![]);
    let mut seq = session.actions.iter().map(|x| x.auto_seq).max().unwrap_or(0);
    let _auto = crate::privacy_api::AutoAudit::on();
    while let Some(ids) = (!steps.is_empty()).then(|| steps.remove(0)) {
        // Claim the cards as a manual accept does: one another accept or undo is writing is left.
        let claimed = a.with_session(session_id, |s| {
            let open: Vec<String> = ids.iter().filter(|id| s.actions.iter().any(|x| &x.id == *id && x.status == CardStatus::Open)).cloned().collect();
            if open.is_empty() {
                return Ok(None);
            }
            claim(s, &open).map(|()| Some((s.clone(), open)))
        });
        let (now, ids) = match claimed {
            Ok(Ok(Some(x))) => x,
            Ok(Ok(None)) => continue,
            Ok(Err(_)) => {
                asks.extend(ids.into_iter().map(|id| (id, Ask::Busy)));
                continue;
            }
            Err(_) => break,
        };
        let picked: Vec<Action> = now.actions.iter().filter(|x| ids.contains(&x.id)).cloned().collect();
        seq += 1;
        let (done, failed): (Vec<String>, Option<String>) = match accept_picked(st, &now, &picked) {
            Ok(out) => {
                runs.extend(strings(&out.0["runs"]));
                (strings(&out.0["applied"]), None)
            }
            Err(e) => {
                let done: Vec<String> = e.more.iter().find(|(k, _)| *k == "applied").map(|(_, v)| strings(v)).unwrap_or_default();
                runs.extend(e.more.iter().find(|(k, _)| *k == "runs").map(|(_, v)| strings(v)).unwrap_or_default());
                (done, Some(e.message))
            }
        };
        let _ = a.with_session(session_id, |s| {
            release(s, &ids);
            for x in s.actions.iter_mut().filter(|x| done.contains(&x.id)) {
                x.auto = true;
                x.auto_seq = seq;
            }
        });
        if let Some(m) = failed {
            // A profile group that failed is tried card by card, so the good ones still apply.
            let rest: Vec<String> = ids.iter().filter(|id| !done.contains(id)).cloned().collect();
            if ids.len() > 1 && rest.len() > 1 && picked.iter().all(|x| matches!(x.payload, Payload::Profile(_))) {
                for (i, id) in rest.into_iter().enumerate() {
                    steps.insert(i, vec![id]);
                }
            } else {
                asks.extend(rest.into_iter().map(|id| (id, Ask::Failed(m.clone()))));
            }
        }
        applied.extend(done);
    }
    let _ = a.with_session(session_id, |s| {
        for (id, why) in &asks {
            if let Some(x) = s.actions.iter_mut().find(|x| &x.id == id && x.status == CardStatus::Open) {
                x.needs_ok = Some(why.text());
                x.needs_ok_kind = Some(why.kind());
            }
        }
        for x in s.actions.iter_mut().filter(|x| deferred.contains(&x.id)) {
            x.auto_deferred = true;
        }
    });
    // Give back the reserved slots that didn't apply.
    let unused = reserved.saturating_sub(applied.len() as u64);
    if unused > 0 {
        let _one = lock(&a.usage);
        if let Ok(u) = auto_usage_now(st) {
            let used = u["used"].as_u64().unwrap_or(0).saturating_sub(unused);
            let _ = st.store().with(|s| s.settings().set(AUTO_USAGE_KEY, &json!({ "day": u["day"], "used": used })));
        }
    }
    AutoOut { applied, runs, deferred }
}

#[derive(Deserialize)]
struct ConfirmReq {
    session: String,
    #[serde(default)]
    unsaved: Vec<String>,
}

/// `POST /api/assistant/auto-confirm {session, unsaved}` (harden-assistant H4a): the panel says
/// which items have unsaved edits now, and Auto-accept applies the turn's deferred cards that none
/// of them holds (the rest ask). Once per turn; nothing applies when Auto-accept is off by then.
/// The answer is an accept's: `applied`, `actions`, `runs`, `profile_can_undo`.
async fn auto_confirm(State(st): State<AppState>, body: Bytes) -> AsResult<Json<Value>> {
    let req: ConfirmReq = serde_json::from_slice(&body).map_err(|_| bad("send {session, unsaved} as JSON"))?;
    check_unsaved(&req.unsaved)?;
    st.assistant().with_session(&req.session, |_| ())?;
    let out = if auto_on(&st)? {
        auto_accept(&st, &req.session, &req.unsaved, true)
    } else {
        let _ = st.assistant().with_session(&req.session, |s| s.actions.iter_mut().for_each(|x| x.auto_deferred = false));
        AutoOut::default()
    };
    let s = st.assistant().with_session(&req.session, |s| s.clone())?;
    let mut v = respond(&st, &s, &out.applied).0;
    v["runs"] = json!(out.runs);
    Ok(Json(v))
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array().into_iter().flatten().filter_map(|x| x.as_str().map(str::to_string)).collect()
}

// ------------------------------------------------------------------ context and read tools (D2, D5)

#[derive(Clone, Debug, Default, Deserialize)]
struct CtxItem {
    kind: String,
    id: String,
    #[serde(default)]
    label: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
struct Ctx {
    #[serde(default)]
    stage: Option<String>,
    #[serde(default)]
    item: Option<CtxItem>,
    #[serde(default)]
    drawer: Option<String>,
}

fn one_line(s: &str, n: usize) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(n).collect()
}

/// Longest saved thread title, in characters (the ellipsis included).
const THREAD_TITLE_CHARS: usize = 60;

/// A thread title from the first message: one line of at most `max` characters. A longer message
/// is cut on a word boundary (mid-word only when one word fills the whole budget) and ends with
/// an ellipsis, so the title never reads as a cut-off word. Counts characters, so it never splits
/// a UTF-8 character.
fn thread_title(s: &str, max: usize) -> String {
    let line = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= max {
        return line;
    }
    let budget = max.saturating_sub(1);
    let end = line.char_indices().nth(budget).map_or(line.len(), |(i, _)| i);
    let head = &line[..end];
    // The cut is already on a word boundary when the next character is the joining space.
    let cut = if line[end..].starts_with(' ') { head } else { head.rfind(' ').map_or(head, |i| &head[..i]) };
    format!("{}\u{2026}", cut.trim_end())
}

fn check_ctx(c: &Ctx) -> AsResult<()> {
    let word = |s: &str| s.len() <= 40 && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_ ".contains(c));
    if c.stage.as_deref().is_some_and(|s| !word(s)) || c.drawer.as_deref().is_some_and(|s| !word(s)) {
        return Err(bad("invalid context"));
    }
    if let Some(i) = &c.item {
        if !word(&i.kind) || i.id.len() > 120 || i.id.chars().any(char::is_control) || i.label.chars().count() > 200 {
            return Err(bad("invalid context item"));
        }
    }
    Ok(())
}

/// Every profile item with its ref, one per line (the snapshot and `profile.get`).
pub fn profile_outline(p: &Profile) -> String {
    // The email and phone are named, never shown.
    let set = |v: &str| if v.trim().is_empty() { "not set" } else { "set (hidden)" };
    let mut s = format!(
        "basics/name: {}\nbasics/location: {}\nbasics/email: {}\nbasics/phone: {}\n",
        p.basics.name,
        p.basics.location.clone().unwrap_or_default(),
        set(&p.basics.email),
        set(&p.basics.phone)
    );
    for (i, l) in p.basics.links.iter().enumerate() {
        s += &format!("link/{i}: {} ({})\n", l.label, l.url);
    }
    for (i, h) in p.headlines.iter().enumerate() {
        s += &format!("headline/{i}: {h}\n");
    }
    for (i, x) in p.summaries.iter().enumerate() {
        s += &format!("summary/{i}: {}\n", one_line(&x.text, 2000));
    }
    for (i, g) in p.skills.iter().enumerate() {
        s += &format!("skillgroup/{i}: {}: {}\n", g.category, g.items.join(", "));
    }
    for (r, x) in p.experience.iter().enumerate() {
        s += &format!("role/{r}: {} at {} ({}, {})\n", x.title, x.company, x.dates, x.location);
        for (b, t) in x.bullets.iter().enumerate() {
            s += &format!("exp/{r}/b/{b}: {}\n", one_line(&t.text, 2000));
        }
    }
    for (i, e) in p.education.iter().enumerate() {
        s += &format!("edu/{i}: {}, {} ({}, {})\n", e.degree, e.school, e.dates, e.location);
    }
    for (i, x) in p.projects.iter().enumerate() {
        s += &format!("proj/{i}: {} ({}; {})\n", x.name, x.stack, x.dates);
        for (b, t) in x.bullets.iter().enumerate() {
            s += &format!("proj/{i}/b/{b}: {}\n", one_line(t, 2000));
        }
    }
    if let Some(c) = &p.certifications {
        s += &format!("certifications: {}\n", one_line(c, 2000));
    }
    s
}

struct Host {
    st: AppState,
    profile: String,
}

fn get_id(args: &Value) -> Result<String, String> {
    let id = args["id"].as_str().ok_or("give an id")?;
    if !valid_id(id) {
        return Err("invalid id".into());
    }
    Ok(id.to_string())
}

impl ToolHost for Host {
    fn call(&self, name: &str, args: &Value) -> Result<String, String> {
        let st = &self.st;
        let store = |f: &dyn Fn(&crate::store::Store) -> anyhow::Result<String>| st.store().with(|s| f(s)).map_err(|e| format!("{e:#}"));
        match name {
            "profile.get" => Ok(self.profile.clone()),
            "applications.list" => {
                let t = st.tracker();
                Ok(t.list().iter().map(|a| format!("{}: {} — {} (ATS {:.0}%)", a.id, a.job, a.status.as_str(), a.report.match_pct)).collect::<Vec<_>>().join("\n"))
            }
            "applications.get" => {
                let id = get_id(args)?;
                let a = st.application(&id).ok_or("there's no such application")?;
                let mut s = format!("id: {}\njob: {}\nstatus: {}\nATS match: {:.0}%\nheadline: {}\nnotes: {}\ngaps: {}\nlines:\n", a.id, a.job, a.status.as_str(), a.report.match_pct, a.report.headline, one_line(&a.notes, 500), a.report.gaps.iter().take(20).map(|k| k.term.clone()).collect::<Vec<_>>().join(", "));
                for l in a.report.document.iter().take(60) {
                    s += &format!("[{}] {}: {}\n", l.id, l.section, one_line(&l.text, 400));
                }
                // Bullets hidden on this resume (mission.show_line prints one again).
                if let Ok(o) = st.store().with(|x| x.overrides().get(a.key())) {
                    if !o.hide.is_empty() {
                        s += &format!("hidden on this resume: {}\n", o.hide.join(", "));
                    }
                }
                Ok(s)
            }
            "letters.list" | "letters.get" => {
                let o = crate::outreach_api::os(st).map_err(|_| "letters are not enabled".to_string())?;
                let l = lock(&o.lor);
                if name == "letters.get" {
                    let id = get_id(args)?;
                    let x = l.letter(&id).ok_or("there's no such letter")?;
                    return Ok(letters::letter_view(x));
                }
                let mut s = String::from("Recommenders:\n");
                for r in l.recommenders() {
                    s += &format!("{}: {}, {} at {} ({})\n", r.id, r.name, r.title, r.org, r.relationship);
                }
                s += "Letters:\n";
                for x in l.letters() {
                    let who = l.recommender(&x.recommender_id).map(|r| r.name.clone()).unwrap_or_default();
                    s += &format!("{}: from {who}, {:?}\n", x.id, x.status);
                }
                Ok(s)
            }
            "documents.get" => letters::read_document(st, args),
            "documents.list" => store(&|s| Ok(s.documents().list(None, None)?.iter().map(|d| format!("{}: {:?} for {} — {:?}", d.id, d.kind, d.job, d.status)).collect::<Vec<_>>().join("\n"))),
            "jobs.list" => {
                let limit = args["limit"].as_u64().unwrap_or(20).clamp(1, 50) as usize;
                store(&|s| {
                    let mut all = s.jobs().list()?;
                    all.sort_by_key(|j| std::cmp::Reverse(j.last_seen_ms));
                    Ok(all.iter().take(limit).map(|j| format!("{}: {} at {} ({}{})", j.id, j.title, j.company, j.location, if j.remote { ", remote" } else { "" })).collect::<Vec<_>>().join("\n"))
                })
            }
            "jobs.get" => {
                let id = args["id"].as_str().ok_or("give an id")?.to_string();
                if id.len() > 200 || id.chars().any(char::is_control) {
                    return Err("invalid id".into());
                }
                store(&|s| {
                    let j = s.jobs().get(&id)?.ok_or_else(|| anyhow::anyhow!("there's no such listing"))?;
                    Ok(format!("{}\n{} at {} ({})\n{}\n\n{}", j.id, j.title, j.company, j.location, j.url, j.description.chars().take(3000).collect::<String>()))
                })
            }
            "jobs.explain" => crate::api::assistant_jobs::explain(st, args["id"].as_str()),
            "preferences.get" => crate::preferences_api::current(st).map_err(|e| format!("{e:#}")).and_then(|(p, _)| serde_json::to_string_pretty(&p).map_err(|e| e.to_string())),
            "settings.get" => {
                let chat = st.editor().map(|_| crate::editor_api::chat_status_json(st)).unwrap_or(Value::Null);
                Ok(format!("Claude: {} {}\n", chat["provider"].as_str().unwrap_or("not connected"), chat["plan"].as_str().unwrap_or("")))
            }
            other => pipeline::read_tool(st, other, args).unwrap_or_else(|| Err("there is no such read tool".into())),
        }
    }
}

/// The open resume's ATS facts (ats-align D4) when the context is Resumes with a mission selected:
/// the safe subset that may sit next to web access (no notes, letters, contacts, emails or lines),
/// its gap terms (for [`align::gap_problem`]) and its gap and cut terms (a reply may name them).
fn ats_context(st: &AppState, ctx: &Ctx) -> Option<(String, JdTerms)> {
    let i = ctx.item.as_ref().filter(|i| ctx.stage.as_deref() == Some("resumes") && matches!(i.kind.as_str(), "application" | "mission"))?;
    let a = st.application(&i.id)?;
    let facts = crate::ai::assistant::align::ats_facts(&a.id, &a.job, &a.report)?;
    Some((facts, JdTerms { gaps: crate::ai::assistant::align::gap_terms(&a.report), named: crate::ai::assistant::align::named_terms(&a.report) }))
}

/// The open mission's JD terms in a turn that carried its ATS facts.
struct JdTerms {
    /// Gap terms: a card may not add one its source doesn't show.
    gaps: Vec<String>,
    /// Gap and cut terms: the reply may name them without the unverified note.
    named: Vec<String>,
}

/// The context snapshot, and the open resume's JD terms when it carried them (ats-align D7).
fn snapshot(st: &AppState, ctx: &Ctx, outline: &str, host: &Host, details: bool) -> (String, Option<JdTerms>) {
    let mut s = format!("Stage: {}\n", ctx.stage.as_deref().unwrap_or("(none)"));
    if let Some(d) = &ctx.drawer {
        s += &format!("Open drawer: {d}\n");
    }
    if let Some(i) = &ctx.item {
        // A listing's title is third-party text (a job board's): only its id goes in (D9, tasks 6.3).
        let label = if i.kind == "job" { String::new() } else { format!("{} ", one_line(&i.label, 120)) };
        s += &format!("Selected: {} {label}({})\n", i.kind, one_line(&i.id, 120));
        let tool = match i.kind.as_str() {
            "application" | "mission" => Some("applications.get"),
            "letter" => Some("letters.get"),
            "document" => Some("documents.get"),
            "job" => Some("jobs.explain"),
            other => pipeline::detail_tool(other),
        };
        if let Some(t) = tool.filter(|_| details) {
            if let Ok(detail) = host.call(t, &json!({ "id": i.id })) {
                s += &format!("\nSelected item details:\n{}\n", detail.chars().take(6000).collect::<String>());
            }
        }
    }
    // Every turn on an open resume, web turns included, knows its ATS match and gaps (ats-align D4).
    // A turn without web access has them in the item details already.
    let mut jd_gaps = None;
    if let Some((facts, terms)) = ats_context(st, ctx) {
        if !details {
            s += &facts;
        }
        jd_gaps = Some(terms);
    }
    if ctx.stage.as_deref() == Some("jobs") || ctx.item.as_ref().is_some_and(|i| i.kind == "job") {
        // Listing text is third-party data: like other item details it never sits next to web
        // access (D9), so the snapshot only points at the read tool.
        if details {
            s += &format!("\nJobs:\n{}", crate::api::assistant_jobs::jobs_context(st));
        } else {
            s += "\nJobs: call jobs.explain {} for what the last search shows and hides (and where the user can work), or jobs.explain {\"id\"} for one listing.\n";
        }
    }
    s += &pipeline::snapshot_hints(ctx.stage.as_deref(), ctx.item.as_ref().map(|i| (i.kind.as_str(), i.id.as_str())));
    s += &format!("\nProfile outline (refs for actions):\n{outline}");
    (s, jd_gaps)
}

// ------------------------------------------------------------------ prepare (D6-D8)

/// Read tools whose results carry third-party text (replies, job listings): a turn that ran one is
/// untrusted like a web read (review round 1).
const UNTRUSTED_TOOLS: &[&str] = &["inbox.list", "inbox.get", "contacts.get", "pipeline.overview", "jobs.list", "jobs.get", "jobs.explain", "tracking.list"];

fn prepare_one(st: &AppState, p: &Profile, raw: &RawAction, contacts: &[(&'static str, String)], hosts: &[String], untrusted: bool) -> Result<(Card, Vec<GuardItem>, Payload), String> {
    // A user-gated card takes only an id; everything it shows comes from the data (C3).
    if asst::is_user_gated(&raw.name) {
        let (card, gate) = gated::prepare(st, raw, hosts, untrusted)?;
        return Ok((card, vec![], Payload::Gated(Box::new(gate))));
    }
    // An answer to an Inbox reply is a follow-up draft to its contact (C2).
    if raw.name == "inbox.draft_reply" {
        let draft = reply_draft(st, raw)?;
        return match pipeline::prepare(st, &draft) {
            Some(r) => r.map(|(card, items, p)| (card, items, Payload::Pipe(p))),
            None => Err("not something the assistant can do".into()),
        };
    }
    if more::handles(&raw.name) {
        let (card, items, change) = more::prepare(st, raw, contacts)?;
        return Ok((card, items, Payload::More(Box::new(change))));
    }
    if crate::ai::assistant::mission::is_mission(&raw.name) {
        let (card, items, change) = mission::prepare(st, p, raw)?;
        return Ok((card, items, Payload::Mission(change)));
    }
    if let Some(kind) = Kind::from_action(&raw.name) {
        let (card, items, change) = pa::prepare(p, kind, &contact_args(&raw.args, contacts)?)?;
        return Ok((card, items, Payload::Profile(change)));
    }
    if crate::api::assistant_jobs::handles(&raw.name) {
        let (card, items, change) = crate::api::assistant_jobs::prepare(st, &raw.name, &raw.args)?;
        return Ok((card, items, Payload::Jobs(Box::new(change))));
    }
    if let Some(r) = pipeline::prepare(st, raw) {
        return r.map(|(card, items, p)| (card, items, Payload::Pipe(p)));
    }
    if letters::handles(&raw.name) {
        let (card, items, change) = letters::prepare(st, p, raw, contacts)?;
        return Ok((card, items, Payload::Letters(change)));
    }
    match raw.name.as_str() {
        "application.set_status" => {
            let id = raw.args["id"].as_str().filter(|i| valid_id(i)).ok_or("give the application's id")?.to_string();
            let s = raw.args["status"].as_str().ok_or("give a status")?;
            let status = AppStatus::from_str(if s == "built" { "generated" } else { s }).map_err(|_| format!("unknown status {:?}", s.chars().take(20).collect::<String>()))?;
            let a = st.application(&id).ok_or("there's no such application")?;
            if a.status == status {
                return Err("it already has that status".into());
            }
            let card = Card {
                title: format!("Move {} to {}", a.job, status.as_str()),
                summary: format!("From {} to {}.", a.status.as_str(), status.as_str()),
                before: None,
                after: None,
                destructive: false,
            };
            Ok((card, vec![], Payload::AppStatus { id, status, job: a.job }))
        }
        _ => Err("not something the assistant can do".into()),
    }
}

/// A profile email or phone change with its `[email-N]` / `[phone-N]` token filled back in: Claude
/// only ever sees the token. Any other argument is left as it is.
fn contact_args(args: &Value, contacts: &[(&'static str, String)]) -> Result<Value, String> {
    let mask = match args["target"].as_str() {
        Some("basics/email") => crate::ai::improve::EMAIL_MASK,
        Some("basics/phone") => crate::ai::improve::PHONE_MASK,
        _ => return Ok(args.clone()),
    };
    let text = args["fields"]["text"].as_str().unwrap_or_default().trim();
    let mut out = args.clone();
    if let [((0, end), kind, Some(n))] = crate::ai::improve::mask_tokens(text)[..] {
        if end == text.len() && kind == mask {
            let value = contacts.iter().filter(|(k, _)| *k == mask).nth(n.wrapping_sub(1)).ok_or("unknown contact token")?;
            out["fields"]["text"] = json!(value.1);
        }
    }
    Ok(out)
}

/// `inbox.draft_reply {reply_id, subject?, body?}` as `outreach.draft_email` to the reply's contact.
fn reply_draft(st: &AppState, raw: &RawAction) -> Result<RawAction, String> {
    let a = &raw.args;
    if let Some(k) = a.as_object().and_then(|o| o.keys().find(|k| !["reply_id", "subject", "body"].contains(&k.as_str()))) {
        return Err(format!("{:?} is not something the assistant can set", k.chars().take(20).collect::<String>()));
    }
    let rid = a["reply_id"].as_str().filter(|i| valid_id(i)).ok_or("give the reply's id")?;
    let o = crate::outreach_api::os(st).map_err(|_| "Outreach is not enabled".to_string())?;
    let contact = lock(&o.store).replies().into_iter().find(|r| r.id == rid).map(|r| r.contact_id.clone()).ok_or("there's no such reply")?;
    let mut args = json!({ "contact_id": contact, "kind": "follow_up" });
    for k in ["subject", "body"] {
        if let Some(v) = a.get(k).filter(|v| !v.is_null()) {
            args[k] = v.clone();
        }
    }
    Ok(RawAction { name: "outreach.draft_email".into(), args, source: raw.source.clone(), reason: raw.reason.clone() })
}

/// The item a `profile.update` rewrites, when it is one line of the profile editor.
fn profile_item_ref(raw: &RawAction) -> Option<String> {
    static ITEM: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = ITEM.get_or_init(|| regex::Regex::new(r"^(headline|summary|skillgroup)/\d{1,3}$|^(exp|proj)/\d{1,3}/b/\d{1,3}$").unwrap());
    (raw.name == "profile.update").then(|| raw.args["target"].as_str()).flatten().filter(|t| re.is_match(t)).map(str::to_string)
}

/// The guard of actions with their own (letters and documents), after the generic one.
fn own_guard(st: &AppState, p: &Profile, lex: &crate::keywords::Lexicon, payload: &Payload, source: &Source, sources: &Sources) -> Option<String> {
    match payload {
        Payload::Letters(c) => letters::guard(st, p, lex, c, source, sources),
        Payload::Jobs(c) => crate::api::assistant_jobs::guard(c, source, sources),
        Payload::More(m) => more::guard(m, source, sources),
        Payload::Profile(c) => pa::contact_problem(c, source, &sources.messages),
        _ => None,
    }
}

/// Most pages the server checks per turn.
const MAX_VERIFIED: usize = 5;

/// What a model says it read is never a source by itself (Claude Code's WebFetch answers with a
/// summary written by another model): the server fetches each page on an allowed site again,
/// with the safe fetcher (public addresses only, redirects re-checked, 4 MB, 20 s), and only that
/// text backs an action. A page the server can't fetch is reported, and is no source.
pub fn verify_reads(events: Vec<WebEvent>, policy: &WebPolicy, sources: &dyn crate::fetch::Sources) -> Vec<WebEvent> {
    let mut checked = 0;
    events
        .into_iter()
        .map(|e| match e {
            WebEvent::Read { url, text: Some(_), .. } if policy.allows(&url) => {
                checked += 1;
                if checked > MAX_VERIFIED {
                    return WebEvent::Read { url, text: None, error: Some("too many pages in one turn; ask about fewer links".into()) };
                }
                match sources.get(&url) {
                    Ok(html) => {
                        let text = crate::fetch::readable_page(&html).text;
                        WebEvent::Read { url, text: Some(text.chars().take(web::MAX_PAGE_CHARS).collect()), error: None }
                    }
                    Err(err) => WebEvent::Read { url, text: None, error: Some(format!("the app couldn't check this page ({})", format!("{err:#}").chars().take(120).collect::<String>())) },
                }
            }
            other => other,
        })
        .collect()
}

fn chips(events: &[WebEvent], policy: &WebPolicy) -> Vec<Value> {
    events
        .iter()
        .map(|e| match e {
            WebEvent::Searched { query, results } => json!({ "kind": "searched", "query": query, "results": results }),
            WebEvent::Read { url, text, error } => {
                let url = if web::host_of(url).is_some() { url.clone() } else { "(an invalid address)".to_string() };
                let allowed = policy.allows(&url);
                let error = if !allowed { Some("not one of your links or the links you pasted; it was ignored".to_string()) } else { error.clone() };
                json!({ "kind": "read", "url": url, "ok": allowed && text.is_some(), "error": error })
            }
        })
        .collect()
}

fn audit_web(st: &AppState, events: &[WebEvent], session: &str) {
    for e in events {
        let summary = match e {
            WebEvent::Searched { .. } => "Assistant searched the web".to_string(),
            WebEvent::Read { url, text, .. } => format!("Assistant {} a page on {}", if text.is_some() { "read" } else { "tried to read" }, web::host_of(url).unwrap_or_else(|| "an unknown host".into())),
        };
        crate::privacy_api::audit_after(st, AuditKind::Web, &summary, Some(session));
    }
}

// ------------------------------------------------------------------ the turn

#[derive(Deserialize)]
struct TurnReq {
    #[serde(default)]
    thread: Option<String>,
    message: String,
    #[serde(default)]
    context: Option<Ctx>,
    /// Items with unsaved edits in an open editor (`letter:<id>`): Auto-accept leaves their cards.
    #[serde(default)]
    unsaved: Vec<String>,
}

fn load(st: &AppState) -> AsResult<(Profile, crate::keywords::Lexicon, String)> {
    let o = crate::outreach_api::os(st).map_err(|_| err(StatusCode::NOT_FOUND, "not_found", "the profile is not enabled"))?;
    let (p, lex) = o.cfg.paths.load().map_err(internal)?;
    let raw = std::fs::read_to_string(&o.cfg.paths.profile).map_err(internal)?;
    Ok((p, lex, raw))
}

/// The ids the assistant may see (harden-assistant H10): every stored record's, the last search's
/// listings and the selected item's. The masker lets them through even with long digit runs.
fn known_ids(st: &AppState, ctx: &Ctx) -> Vec<String> {
    let mut ids = st.store().with(|s| crate::store::assistant::known_ids(s.conn())).unwrap_or_else(|e| {
        eprintln!("warning: the assistant couldn't list the app's ids ({e:#}); ids with long digit runs may be masked");
        vec![]
    });
    if let Some((_, pool)) = st.jobsearch().and_then(|j| j.last_pool()) {
        ids.extend(pool.into_iter().map(|l| l.id));
    }
    if let Some(i) = &ctx.item {
        if !i.id.chars().any(char::is_whitespace) {
            ids.push(i.id.clone());
        }
    }
    ids
}

fn user_texts(thread: &crate::store::SavedThread) -> Vec<String> {
    thread.messages.iter().filter(|m| m["role"] == "user").filter_map(|m| m["content"].as_str().map(str::to_string)).collect()
}

async fn turn_handler(State(st): State<AppState>, body: Bytes) -> AsResult<Json<Value>> {
    let req: TurnReq = serde_json::from_slice(&body).map_err(|_| bad("send {message, thread?, context?} as JSON"))?;
    let message = req.message.trim().to_string();
    if message.is_empty() || message.chars().count() > asst::MESSAGE_CHARS || message.contains('\0') {
        return Err(bad(format!("a message is 1 to {} characters", asst::MESSAGE_CHARS)));
    }
    let ctx = req.context.unwrap_or_default();
    check_ctx(&ctx)?;
    if let Some(t) = &req.thread {
        check_thread_id(t)?;
    }
    check_unsaved(&req.unsaved)?;
    let provider = st.ai_provider().ok_or_else(|| {
        let can = st.ai().claude_bin().is_some();
        AsError { extra: Some(("can_connect", json!(can))), ..err(StatusCode::CONFLICT, "not_connected", "Claude isn't connected. Connect it in Settings → Connections.") }
    })?;
    let u = usage_now(&st)?;
    if u["cap"].as_u64().unwrap_or(0) > 0 && u["used"].as_u64() >= u["cap"].as_u64() {
        return Err(cap_error(&st));
    }
    let (p, lex, _) = load(&st)?;
    let existing = match &req.thread {
        Some(t) => read_thread(&st, t)?,
        None => None,
    };
    if req.thread.is_some() && existing.is_none() {
        return Err(err(StatusCode::NOT_FOUND, "not_found", "There's no such thread."));
    }
    let thread_id = req.thread.clone().unwrap_or_else(|| format!("t-{}", rand_hex()));
    let mut history: Vec<ChatMsg> = vec![];
    for m in existing.iter().flat_map(|t| t.messages.iter()) {
        if let Some(c) = m["content"].as_str().filter(|c| !c.is_empty()) {
            history.push(ChatMsg { role: if m["role"] == "assistant" { "assistant".into() } else { "user".into() }, content: c.to_string() });
        }
    }
    let mut users = existing.as_ref().map(user_texts).unwrap_or_default();
    users.push(message.clone());
    let links: Vec<String> = p.basics.links.iter().map(|l| l.url.clone()).collect();
    // Pages may be read only on the sites of links in THIS message and the profile's own links.
    let policy = WebPolicy::new(&[message.as_str()], &links, true);
    let outline = profile_outline(&p);
    let host = Host { st: st.clone(), profile: outline.clone() };
    // A turn that may read pages carries no selected-item details (letters, notes): only the
    // stage and the profile outline can sit next to untrusted pages.
    let details = !policy.search && policy.fetch_hosts.is_empty();
    let (snap, jd_gaps) = snapshot(&st, &ctx, &outline, &host, details);
    let jd_terms = jd_gaps.is_some();
    let profile_text = asst::profile_facts(&p);
    // Third-party text in the context: a selected reply, contact or listing's details, or Jobs.
    let ctx_untrusted = details && (ctx.item.as_ref().is_some_and(|i| matches!(i.kind.as_str(), "reply" | "contact" | "job")) || ctx.stage.as_deref() == Some("jobs"));
    let account_email = st.store().with(|s| s.account().get()).ok().flatten().map(|a| a.email).unwrap_or_default();
    let turn = Turn {
        history,
        message: message.clone(),
        snapshot: snap,
        policy: policy.clone(),
        // Numbered tokens (harden-assistant H8): a rewrite that moves contacts gets each one back.
        masker: crate::ai::improve::Masker::new([p.basics.email.as_str(), p.basics.phone.as_str(), account_email.as_str()]).numbered().keep_ids(known_ids(&st, &ctx)),
    };
    let st2 = st.clone();
    let policy2 = policy.clone();
    let out = tokio::task::spawn_blocking(move || {
        asst::run(&*provider, &turn, &host, &mut || take_call(&st2)).map(|mut o| {
            o.web = verify_reads(std::mem::take(&mut o.web), &policy2, &crate::fetch::HttpSources::from_env());
            o
        })
    })
    .await
    .map_err(internal)?;
    let out = match out {
        Ok(o) => o,
        Err(e) if e.downcast_ref::<CapReached>().is_some() => return Err(cap_error(&st)),
        Err(e) => return Err(err(StatusCode::BAD_GATEWAY, "provider_failed", format!("Claude couldn't answer: {e:#}").chars().take(300).collect::<String>())),
    };
    let session_id = format!("as-{}", rand_hex());
    audit_web(&st, &out.web, &session_id);
    let sources = Sources::from_turn(&users.join("\n\n"), &out.web, &policy);
    // The sites read (or a search) in this answer: a user-gated card names them (C3).
    let mut hosts: Vec<String> = out
        .web
        .iter()
        .map(|e| match e {
            WebEvent::Read { url, .. } => web::host_of(url).unwrap_or_else(|| "a web page".into()),
            WebEvent::Searched { .. } => "a web search".into(),
        })
        .collect();
    hosts.sort();
    hosts.dedup();
    let untrusted = ctx_untrusted || out.tools.iter().any(|t| UNTRUSTED_TOOLS.contains(&t.name.as_str()));
    let mut actions: Vec<Action> = vec![];
    let mut notes = out.notes.clone();
    let mut left_out: Vec<String> = vec![];
    for raw in &out.actions {
        match prepare_one(&st, &p, raw, &out.contacts, &hosts, untrusted) {
            Ok((card, items, payload)) => {
                let blocked = asst::guard(&items, &raw.source, &sources, &p, &lex)
                    .or_else(|| own_guard(&st, &p, &lex, &payload, &raw.source, &sources))
                    .or_else(|| jd_gaps.as_ref().and_then(|g| asst::align::gap_problem(&items, &g.gaps, &raw.source, &sources, &profile_text)));
                actions.push(Action {
                    id: format!("a{}", actions.len() + 1),
                    name: raw.name.clone(),
                    card,
                    items,
                    source: raw.source.clone(),
                    reason: raw.reason.clone(),
                    blocked,
                    payload,
                    status: CardStatus::Open,
                    applied: None,
                    pending: false,
                    item: profile_item_ref(raw),
                    auto: false,
                    auto_seq: 0,
                    needs_ok: None,
                    needs_ok_kind: None,
                    // Decided when it applies (harden-assistant H4c).
                    demotes: None,
                    auto_deferred: false,
                });
            }
            Err(r) => left_out.push(r),
        }
    }
    if !left_out.is_empty() {
        notes.push(format!("{} suggestion{} left out: {}.", left_out.len(), if left_out.len() == 1 { " was" } else { "s were" }, left_out.join("; ")));
    }
    let now = now_ms();
    // 7.1: a reply about an open resume is fact-checked like the Resumes chat's (kept, and marked).
    // ats-align (coordinator round 2): in a turn that carried the align facts, naming the open
    // mission's gap or cut terms is not an unverified claim; every other fact is still checked.
    let checked = match &jd_gaps {
        Some(t) => asst::align::without_terms(&out.reply, &t.named),
        None => out.reply.clone(),
    };
    let unverified = mission::reply_note(&st, ctx.item.as_ref().map(|i| (i.kind.as_str(), i.id.as_str())), &checked, &p, &lex);
    // The session first: Auto-accept (read now, on the server) applies its eligible cards through it.
    st.assistant().insert(Session { id: session_id.clone(), thread: thread_id.clone(), created: st.assistant().now(), used: st.assistant().now(), sources, actions, web: !out.web.is_empty(), untrusted, jd_terms });
    let auto = if auto_on(&st)? {
        let a = auto_accept(&st, &session_id, &req.unsaved, false);
        Some(json!({ "applied": a.applied, "runs": a.runs, "deferred": a.deferred }))
    } else {
        None
    };
    let cards: Vec<Value> = match st.assistant().with_session(&session_id, |s| s.clone()) {
        Ok(s) => cards_now(&st, &s),
        Err(_) => vec![],
    };
    let web_chips = chips(&out.web, &policy);
    let reply = json!({
        "role": "assistant",
        "content": out.reply,
        "at": now,
        "session": session_id,
        "actions": cards,
        "web": web_chips,
        "tools": out.tools,
        "notes": notes,
    });
    let mut reply = reply;
    if let Some(u) = unverified {
        reply["unverified"] = json!(u);
    }
    let auto_wrote = auto.as_ref().is_some_and(|a| a["applied"].as_array().is_some_and(|x| !x.is_empty()));
    if let Some(a) = auto {
        reply["auto"] = a;
    }
    let user = json!({ "role": "user", "content": message, "at": now, "context": ctx_label(&ctx) });
    let title: String = existing.as_ref().map(|t| t.title.clone()).unwrap_or_else(|| thread_title(&message, THREAD_TITLE_CHARS));
    let saved = {
        let _one = lock(&st.assistant().threads);
        st.store().with(|s| s.assistant_threads().append(&thread_id, &title, now, &[user.clone(), reply.clone()])).map_err(internal)
    };
    // Once Auto-accept has written, the answer always reaches the panel (its cards carry Undo).
    match saved {
        Err(e) if auto_wrote => eprintln!("warning: the assistant thread could not be saved ({})", e.message),
        other => other?,
    }
    let usage = match usage_now(&st) {
        Ok(u) => u,
        Err(_) if auto_wrote => Value::Null,
        Err(e) => return Err(e),
    };
    Ok(Json(json!({ "thread": thread_id, "title": title, "message": reply, "usage": usage })))
}

fn ctx_label(c: &Ctx) -> Value {
    json!({ "stage": c.stage, "item": c.item.as_ref().map(|i| json!({ "kind": i.kind, "id": i.id, "label": one_line(&i.label, 120) })) })
}

// ------------------------------------------------------------------ accept, reject, undo (D10)

#[derive(Deserialize)]
struct IdsReq {
    session: String,
    ids: Vec<String>,
}

#[derive(Deserialize)]
struct UndoReq {
    session: String,
    id: String,
}

/// Save the session's card statuses into its thread message.
fn sync_thread(st: &AppState, s: &Session) {
    let cards: Vec<Value> = s.actions.iter().map(Action::json).collect();
    let _one = lock(&st.assistant().threads);
    let _ = st.store().with(|x| x.assistant_threads().set_actions(&s.thread, &s.id, &json!(cards)));
}

fn respond(st: &AppState, s: &Session, applied: &[String]) -> Json<Value> {
    sync_thread(st, s);
    let can_undo = st.editor().is_some_and(|e| e.profile_doc().can_undo());
    Json(json!({ "applied": applied, "actions": cards_now(st, s), "profile_can_undo": can_undo }))
}

/// The session's cards as they are now: an open card whose target changed since it was made says
/// so (`stale`, with the reason) and can't be accepted; the panel disables its Accept.
fn cards_now(st: &AppState, s: &Session) -> Vec<Value> {
    // Profile lines are named by position: their ids are resolved on the profile as it is now
    // (harden-assistant H5), so Go to item never has to guess by text.
    let profile = s.actions.iter().any(|a| matches!(a.payload, Payload::Profile(_))).then(|| load(st).ok().map(|x| x.0)).flatten();
    s.actions
        .iter()
        .map(|a| {
            let mut v = a.json();
            if a.status == CardStatus::Open {
                if let Some(r) = mission::stale_reason(st, a) {
                    v["stale"] = json!(r);
                }
                if let Payload::Gated(g) = &a.payload {
                    if let Err(r) = gated::current(st, &a.name, g) {
                        v["stale"] = json!(r);
                    }
                }
            }
            if let (Payload::Profile(c), Some(p), true) = (&a.payload, &profile, v["goto"].is_object()) {
                v["goto"]["id"] = json!(pa::current_ref(p, c, a.status == CardStatus::Applied));
                v["goto"]["resolved"] = json!(true);
            }
            v
        })
        .collect()
}

/// A status change on accept: the previous status, for undo.
fn set_status(st: &AppState, id: &str, status: AppStatus, job: &str) -> AsResult<Applied> {
    let previous = {
        let mut t = st.tracker();
        let prev = t.get(id).map(|x| x.status).ok_or_else(|| stale("That application is gone."))?;
        t.set_status(id, status).map_err(internal)?;
        prev
    };
    crate::privacy_api::audit_after(st, AuditKind::ProfileEdit, &format!("Assistant: moved {} to {}", one_line(job, 80), status.as_str()), Some(id));
    Ok(Applied::AppStatus { previous })
}

async fn reject(State(st): State<AppState>, body: Bytes) -> AsResult<Json<Value>> {
    let req: IdsReq = serde_json::from_slice(&body).map_err(|_| bad("send {session, ids} as JSON"))?;
    let s = st.assistant().with_session(&req.session, |s| {
        for a in s.actions.iter_mut().filter(|a| req.ids.contains(&a.id) && a.status == CardStatus::Open) {
            a.status = CardStatus::Rejected;
        }
        s.clone()
    })?;
    Ok(respond(&st, &s, &[]))
}

async fn accept(State(st): State<AppState>, body: Bytes) -> AsResult<Json<Value>> {
    let req: IdsReq = serde_json::from_slice(&body).map_err(|_| bad("send {session, ids} as JSON"))?;
    if req.ids.is_empty() || req.ids.len() > ACCEPT_IDS {
        return Err(bad(format!("accept 1 to {ACCEPT_IDS} suggestions")));
    }
    // Check and claim the actions under the session lock: a second accept of the same card while
    // this one writes is refused, so nothing is applied twice.
    let (session, picked) = st.assistant().with_session(&req.session, |s| -> AsResult<(Session, Vec<Action>)> {
        let mut picked: Vec<Action> = vec![];
        for id in &req.ids {
            let a = s.actions.iter().find(|a| &a.id == id).ok_or_else(|| bad(format!("no suggestion {:?} here", id.chars().take(20).collect::<String>())))?;
            if !picked.iter().any(|x| x.id == a.id) {
                picked.push(a.clone());
            }
        }
        // A user-gated card runs only through its own confirm button (C3).
        if let Some(a) = picked.iter().find(|a| a.gated()) {
            return Err(AsError { extra: Some(("ids", json!([a.id]))), ..err(StatusCode::CONFLICT, "user_gated", "Confirm this one with its own button on the card: it sends, submits, approves or deletes.") });
        }
        if let Some(a) = picked.iter().find(|a| a.blocked.is_some()) {
            let reason = a.blocked.clone().unwrap_or_default();
            return Err(AsError { extra: Some(("ids", json!([a.id]))), ..err(StatusCode::UNPROCESSABLE_ENTITY, "blocked", format!("Blocked: {reason}")) });
        }
        if picked.iter().any(|a| a.status == CardStatus::Applied) {
            return Err(err(StatusCode::CONFLICT, "already_applied", "Some of these were already applied."));
        }
        if picked.iter().any(|a| a.pending) {
            return Err(busy());
        }
        if picked.iter().any(|a| a.status != CardStatus::Open) {
            return Err(stale("Some of these can't be accepted any more. Ask again."));
        }
        if picked.len() > 1 && picked.iter().any(|a| a.card.destructive) {
            return Err(err(StatusCode::BAD_REQUEST, "remove_alone", "Accept a remove on its own."));
        }
        if picked.len() > 1 && picked.iter().any(Action::stage) {
            return Err(err(StatusCode::BAD_REQUEST, "one_at_a_time", "Run a page action on its own."));
        }
        if let Some(m) = crate::api::assistant_jobs::accept_problem(&picked.iter().map(|a| a.name.as_str()).collect::<Vec<_>>()) {
            return Err(err(StatusCode::BAD_REQUEST, "one_at_a_time", m));
        }
        for x in s.actions.iter_mut().filter(|x| picked.iter().any(|p| p.id == x.id)) {
            x.pending = true;
        }
        Ok((s.clone(), picked))
    })??;
    let out = accept_picked(&st, &session, &picked);
    let _ = st.assistant().with_session(&session.id, |s| {
        for x in s.actions.iter_mut().filter(|x| picked.iter().any(|p| p.id == x.id)) {
            x.pending = false;
        }
    });
    out
}

fn accept_picked(st: &AppState, session: &Session, picked: &[Action]) -> AsResult<Json<Value>> {
    let st = st.clone();
    // Second line (C3): nothing that sends, submits, approves or deletes is applied here.
    if let Some(a) = picked.iter().find(|a| a.gated()) {
        return Err(AsError { extra: Some(("ids", json!([a.id]))), ..err(StatusCode::CONFLICT, "user_gated", "Confirm this one with its own button on the card.") });
    }
    // Every application a status change names must still be there before anything is written.
    for a in picked {
        let gone = match &a.payload {
            Payload::AppStatus { id, .. } => st.application(id).is_none(),
            _ => mission::gone(&st, a),
        };
        if gone {
            return Err(AsError { extra: Some(("ids", json!([a.id]))), ..stale("That application is gone. Nothing was changed.") });
        }
        if let Payload::Pipe(p) = &a.payload {
            pipeline::precheck(&st, p).map_err(|m| AsError { extra: Some(("ids", json!([a.id]))), ..stale(m) })?;
        }
        if let Payload::Letters(c) = &a.payload {
            letters::precheck(&st, c).map_err(|e| AsError { extra: Some(("ids", json!([a.id]))), ..e })?;
        }
        if let Payload::More(m) = &a.payload {
            more::precheck(&st, m).map_err(|m| AsError { extra: Some(("ids", json!([a.id]))), ..stale(m) })?;
        }
    }
    let (p, lex, _) = load(&st)?;
    // The guard again, on the profile as it is now.
    for a in picked {
        if let Some(reason) = asst::guard(&a.items, &a.source, &session.sources, &p, &lex).or_else(|| own_guard(&st, &p, &lex, &a.payload, &a.source, &session.sources)) {
            let _ = st.assistant().with_session(&session.id, |s| {
                if let Some(x) = s.actions.iter_mut().find(|x| x.id == a.id) {
                    x.blocked = Some(reason.clone());
                }
            });
            return Err(AsError { extra: Some(("ids", json!([a.id]))), ..err(StatusCode::UNPROCESSABLE_ENTITY, "blocked", format!("Blocked: {reason}")) });
        }
    }
    let changes: Vec<&ProfileChange> = picked.iter().filter_map(|a| if let Payload::Profile(c) = &a.payload { Some(c) } else { None }).collect();
    let mut records: Vec<(String, Applied)> = vec![];
    // What each letter or document change turned from approved into a draft, decided now, as it
    // applies (harden-assistant H4c), not when the card was made.
    let mut demoted: Vec<(String, Option<String>)> = vec![];
    // Status changes, then Jobs, Pipeline, Outreach, Inbox, letter and document actions, one store
    // write each (each with its own version check). A failure stops the rest (the profile write
    // included); what was applied before it is recorded below, never lost to an early return.
    let mut step_failed: Option<AsError> = None;
    let mut runs: Vec<String> = vec![];
    let ordered = picked.iter().filter(|a| matches!(a.payload, Payload::AppStatus { .. })).chain(picked.iter().filter(|a| !matches!(a.payload, Payload::AppStatus { .. })));
    for a in ordered {
        let step = match &a.payload {
            Payload::AppStatus { id, status, job } => Some(set_status(&st, id, *status, job)),
            Payload::Jobs(change) => Some(crate::api::assistant_jobs::apply(&st, change).map(Applied::Jobs).map_err(|e| jobs_fail(e, &a.id))),
            Payload::Pipe(p) => Some(pipeline::apply(&st, p).map(Applied::Pipe)),
            Payload::More(m) => Some(more::apply(&st, m, &mut runs).map(Applied::More)),
            Payload::Letters(c) => {
                let note = letters::demotes(&st, c);
                let r = letters::apply(&st, &p, c).map(Applied::Letters);
                if r.is_ok() {
                    demoted.push((a.id.clone(), note));
                }
                Some(r)
            }
            _ => None,
        };
        match step {
            Some(Ok(r)) => records.push((a.id.clone(), r)),
            Some(Err(e)) => {
                step_failed = Some(AsError { extra: e.extra.clone().or_else(|| Some(("ids", json!([a.id])))), ..e });
                break;
            }
            None => {}
        }
    }
    let profile_result: AsResult<()> = match step_failed {
        Some(e) => Err(e),
        None => mission::accept(&st, picked, &mut records, &mut runs).and_then(|()| (|| {
    if !changes.is_empty() {
        let e = st.editor().ok_or_else(|| err(StatusCode::NOT_FOUND, "not_found", "the profile editor is not enabled"))?;
        let doc = e.profile_doc();
        let path = crate::outreach_api::os(&st).map_err(|_| internal("outreach is not enabled"))?.cfg.paths.profile.clone();
        let written = crate::editor_api::profile_write(&st, || {
            let before = std::fs::read_to_string(&path).map_err(crate::server::internal)?;
            let mut raw = before.clone();
            let mut reindex = vec![];
            for c in &changes {
                let (next, r) = pa::apply(&raw, c).map_err(|e| match e {
                    ApplyError::Stale(m) => crate::server::ApiError(StatusCode::CONFLICT, m),
                    ApplyError::Invalid(m) => crate::server::ApiError(StatusCode::BAD_REQUEST, m),
                })?;
                raw = next;
                reindex.extend(r);
            }
            doc.write_checked(&before, &raw).map_err(|e| crate::server::ApiError(StatusCode::CONFLICT, format!("{e:#}")))?;
            // Every override shift in one transaction; if it fails, the profile goes back too.
            if let Err(err) = e.reindex_overrides_all(&reindex) {
                if let Ok(Some(r)) = doc.restore_latest() {
                    let _ = r.finish();
                }
                return Err(crate::server::internal(format!("the per-resume overrides couldn't follow the change ({err:#}); nothing was changed")));
            }
            Ok(doc.latest_backup().map(|b| (b, file_hash(&raw))))
        })
        .map_err(|e| AsError {
            status: e.0,
            code: if e.0 == StatusCode::CONFLICT { "stale" } else if e.0 == StatusCode::BAD_REQUEST { "bad_request" } else { "internal" },
            message: e.1,
            // The profile cards that didn't apply are named (harden-assistant H11).
            extra: Some(("ids", json!(picked.iter().filter(|a| matches!(a.payload, Payload::Profile(_))).map(|a| a.id.clone()).collect::<Vec<_>>()))),
            more: vec![],
        })?;
        let (backup, hash) = written.ok_or_else(|| internal("the profile backup is missing"))?;
        let n = st.assistant().accepts.fetch_add(1, Ordering::SeqCst);
        for a in picked.iter().filter(|a| matches!(a.payload, Payload::Profile(_))) {
            records.push((a.id.clone(), Applied::Profile { backup: backup.clone(), accept: n, written: hash }));
        }
        let k = changes.len();
        crate::privacy_api::audit_after(&st, AuditKind::ProfileEdit, &format!("Assistant: {k} profile change{}", if k == 1 { "" } else { "s" }), Some(&session.id));
    }
        Ok(())
    })()),
    };
    // Whatever was applied is recorded, even when a later step failed (so it can't be applied twice).
    let mark = |s: &mut Session| {
        for (id, rec) in &records {
            if let Some(x) = s.actions.iter_mut().find(|x| &x.id == id) {
                x.status = CardStatus::Applied;
                x.applied = Some(rec.clone());
                x.needs_ok = None;
                x.needs_ok_kind = None;
                x.auto_deferred = false;
                if let Some((_, note)) = demoted.iter().find(|(d, _)| d == id) {
                    x.demotes = note.clone();
                }
            }
        }
        s.clone()
    };
    if let Err(mut e) = profile_result {
        // What applied before the failure is recorded, and the body says so with the cards as they
        // are now: the panel shows them applied (with Undo) and tells the stages to reload, so no
        // stale view stays on screen to be saved over the change (integration review).
        let s = st.assistant().with_session(&session.id, mark).unwrap_or_else(|_| {
            let mut s = session.clone();
            mark(&mut s)
        });
        let applied: Vec<String> = records.iter().map(|r| r.0.clone()).collect();
        let body = respond(&st, &s, &applied).0;
        e.more = vec![("applied", body["applied"].clone()), ("actions", body["actions"].clone()), ("profile_can_undo", body["profile_can_undo"].clone()), ("runs", json!(runs))];
        return Err(e);
    }
    let applied: Vec<String> = records.iter().map(|r| r.0.clone()).collect();
    let s = st.assistant().with_session(&session.id, mark).unwrap_or_else(|_| {
        let mut s = session.clone();
        mark(&mut s)
    });
    let mut out = respond(&st, &s, &applied).0;
    out["runs"] = json!(runs);
    Ok(Json(out))
}

fn jobs_fail(e: crate::api::assistant_jobs::Fail, id: &str) -> AsError {
    match e {
        crate::api::assistant_jobs::Fail::Stale(m) => AsError { extra: Some(("ids", json!([id]))), ..stale(m) },
        crate::api::assistant_jobs::Fail::Refused(m) => AsError { extra: Some(("ids", json!([id]))), ..bad(m) },
        crate::api::assistant_jobs::Fail::Internal(m) => internal(m),
    }
}

async fn undo(State(st): State<AppState>, body: Bytes) -> AsResult<Json<Value>> {
    let req: UndoReq = serde_json::from_slice(&body).map_err(|_| bad("send {session, id} as JSON"))?;
    // The same claim an accept takes (harden-assistant H4b): a card being written is refused.
    let ids = vec![req.id.clone()];
    let session = st.assistant().with_session(&req.session, |s| claim(s, &ids).map(|()| s.clone()))??;
    let out = undo_one(&st, &session, &req.id);
    let _ = st.assistant().with_session(&req.session, |s| release(s, &ids));
    let (undone, runs) = out?;
    let s = reopen(&st, &session, &undone);
    let mut out = respond(&st, &s, &[]).0;
    out["undone"] = json!(undone);
    out["runs"] = json!(runs);
    Ok(Json(out))
}

/// The undone cards are open again (and no longer auto-accepted).
fn reopen(st: &AppState, session: &Session, undone: &[String]) -> Session {
    let reopen = |s: &mut Session| {
        for x in s.actions.iter_mut().filter(|x| undone.contains(&x.id)) {
            x.status = CardStatus::Open;
            x.applied = None;
            x.auto = false;
            x.auto_seq = 0;
            x.needs_ok = None;
            x.needs_ok_kind = None;
            x.demotes = None;
        }
        s.clone()
    };
    st.assistant().with_session(&session.id, reopen).unwrap_or_else(|_| {
        let mut s = session.clone();
        reopen(&mut s)
    })
}

#[derive(Deserialize)]
struct SessionReq {
    session: String,
}

/// `POST /api/assistant/undo-all {session}` (AA5): undo the session's auto-accepted cards that are
/// still applied, newest first, each through Undo's path; what can't be undone is named in `failed`.
async fn undo_all(State(st): State<AppState>, body: Bytes) -> AsResult<Json<Value>> {
    let req: SessionReq = serde_json::from_slice(&body).map_err(|_| bad("send {session} as JSON"))?;
    let session = st.assistant().with_session(&req.session, |s| s.clone())?;
    // Gated cards are never auto-accepted and have no undo: Undo all never touches them (C3).
    let mut order: Vec<(u32, String)> = session.actions.iter().filter(|a| a.auto && !a.gated() && a.status == CardStatus::Applied && a.applied.as_ref().is_some_and(Applied::can_undo)).map(|a| (a.auto_seq, a.id.clone())).collect();
    order.sort_by(|a, b| b.cmp(a));
    let (mut undone, mut failed, mut runs): (Vec<String>, Vec<Value>, Vec<String>) = (vec![], vec![], vec![]);
    let mut now = session;
    for (_, id) in order {
        if undone.contains(&id) || now.actions.iter().any(|a| a.id == id && a.status != CardStatus::Applied) {
            continue;
        }
        let one = vec![id.clone()];
        match st.assistant().with_session(&now.id, |s| claim(s, &one).map(|()| s.clone())) {
            Ok(Ok(s)) => now = s,
            Ok(Err(e)) => {
                failed.push(json!({ "id": id, "error": e.message }));
                continue;
            }
            Err(e) => return Err(e),
        }
        let result = undo_one(&st, &now, &id);
        let _ = st.assistant().with_session(&now.id, |s| release(s, &one));
        match result {
            Ok((ids, r)) => {
                now = reopen(&st, &now, &ids);
                undone.extend(ids);
                runs.extend(r);
            }
            Err(e) => failed.push(json!({ "id": id, "error": e.message })),
        }
    }
    let mut out = respond(&st, &now, &[]).0;
    out["undone"] = json!(undone);
    out["failed"] = json!(failed);
    out["runs"] = json!(runs);
    Ok(Json(out))
}

/// `POST /api/assistant/gate {session, id}` (C3): before the user's click runs the UI's endpoint,
/// the gated card is prepared again on current data; what it showed must still be so (409 `stale`
/// otherwise, and the card says why). The answer is the gate to run, never a write.
async fn gate_check(State(st): State<AppState>, body: Bytes) -> AsResult<Json<Value>> {
    let req: UndoReq = serde_json::from_slice(&body).map_err(|_| bad("send {session, id} as JSON"))?;
    let s = st.assistant().with_session(&req.session, |s| s.clone())?;
    let a = s.actions.iter().find(|a| a.id == req.id).ok_or_else(|| bad("no such suggestion here"))?;
    let Payload::Gated(g) = &a.payload else { return Err(bad("only a send, submit, approval or delete card has a confirm button")) };
    if a.status != CardStatus::Open {
        return Err(err(StatusCode::CONFLICT, "already_applied", "This card was done already."));
    }
    if let Some(r) = &a.blocked {
        return Err(err(StatusCode::UNPROCESSABLE_ENTITY, "blocked", format!("Blocked: {r}")));
    }
    let now = gated::current(&st, &a.name, g).map_err(|m| AsError { extra: Some(("ids", json!([a.id]))), ..stale(m) })?;
    Ok(Json(json!({ "gate": now.json() })))
}

/// `POST /api/assistant/gate-done {session, id}` (C3): after the UI's endpoint answered, the server
/// checks its effect is on the data; only then the card is applied (no Undo) and audited. 409
/// `not_done` when it isn't there (the card stays open).
async fn gate_done(State(st): State<AppState>, body: Bytes) -> AsResult<Json<Value>> {
    let req: UndoReq = serde_json::from_slice(&body).map_err(|_| bad("send {session, id} as JSON"))?;
    let s = st.assistant().with_session(&req.session, |s| s.clone())?;
    let a = s.actions.iter().find(|a| a.id == req.id).ok_or_else(|| bad("no such suggestion here"))?;
    let Payload::Gated(g) = &a.payload else { return Err(bad("only a send, submit, approval or delete card is confirmed here")) };
    if a.status == CardStatus::Applied {
        return Ok(respond(&st, &s, &[]));
    }
    if !gated::happened(&st, g) {
        return Err(err(StatusCode::CONFLICT, "not_done", "That hasn't happened: nothing changed. The card is still open."));
    }
    gated::audit(&st, g, &s.id);
    let id = a.id.clone();
    let s = st.assistant().with_session(&req.session, |s| {
        if let Some(x) = s.actions.iter_mut().find(|x| x.id == id) {
            x.status = CardStatus::Applied;
            x.applied = Some(Applied::Gated);
            x.needs_ok = None;
            x.needs_ok_kind = None;
        }
        s.clone()
    })?;
    Ok(respond(&st, &s, &[id]))
}

/// Undo the accept that applied `id`: the ids it undid (a profile accept undoes all its cards) and
/// the builds it started. The session is not changed here (see [`reopen`]).
fn undo_one(st: &AppState, session: &Session, id: &str) -> AsResult<(Vec<String>, Vec<String>)> {
    let st = st.clone();
    let a = session.actions.iter().find(|a| a.id == id).ok_or_else(|| bad("no such suggestion here"))?;
    let mut runs: Vec<String> = vec![];
    let undone: Vec<String> = match (&a.applied, &a.payload) {
        (Some(Applied::Profile { backup, accept, written }), _) => {
            let path = crate::outreach_api::os(&st).map_err(|_| internal("outreach is not enabled"))?.cfg.paths.profile.clone();
            let now = std::fs::read_to_string(&path).map_err(internal)?;
            if file_hash(&now) != *written {
                return Err(stale("Your profile changed since. Use Undo last change in Settings → Profile, or edit it by hand."));
            }
            crate::editor_api::undo_backup(&st, backup)
                .map_err(|e| if e.0 == StatusCode::CONFLICT { stale("Your profile changed since. Use Undo last change in Settings → Profile.") } else { internal(e.1) })?;
            crate::privacy_api::audit_after(&st, AuditKind::ProfileEdit, "Assistant: undo of a profile change", Some(&session.id));
            session.actions.iter().filter(|x| matches!(&x.applied, Some(Applied::Profile { accept: n, .. }) if n == accept)).map(|x| x.id.clone()).collect()
        }
        (Some(Applied::AppStatus { previous }), Payload::AppStatus { id, status, job }) => {
            let mut t = st.tracker();
            if t.get(id).map(|x| x.status) != Some(*status) {
                return Err(stale("That application moved since. Change its status in Pipeline."));
            }
            t.set_status(id, *previous).map_err(internal)?;
            drop(t);
            crate::privacy_api::audit_after(&st, AuditKind::ProfileEdit, &format!("Assistant: moved {} back to {}", one_line(job, 80), previous.as_str()), Some(id));
            vec![a.id.clone()]
        }
        (Some(Applied::Jobs(done)), _) => {
            crate::api::assistant_jobs::undo(&st, done).map_err(|e| jobs_fail(e, &a.id))?;
            vec![a.id.clone()]
        }
        (Some(Applied::Pipe(applied)), Payload::Pipe(p)) => {
            pipeline::undo(&st, p, applied)?;
            vec![a.id.clone()]
        }
        (Some(Applied::Letters(u)), _) => {
            let (p, _, _) = load(&st)?;
            letters::undo(&st, &p, u)?;
            vec![a.id.clone()]
        }
        (Some(Applied::More(done)), Payload::More(m)) if done.can_undo() => {
            more::undo(&st, m, done)?;
            vec![a.id.clone()]
        }
        (Some(Applied::Mission(Some(m))), Payload::Mission(ch)) => {
            runs.extend(mission::undo(&st, ch, m)?);
            vec![a.id.clone()]
        }
        _ => return Err(err(StatusCode::CONFLICT, "nothing_to_undo", "That suggestion wasn't applied.")),
    };
    Ok((undone, runs))
}

#[cfg(test)]
mod thread_title_tests {
    use super::{thread_title, THREAD_TITLE_CHARS};

    #[test]
    fn a_short_title_is_kept_whole() {
        assert_eq!(thread_title("  Tighten   my\nsummary ", THREAD_TITLE_CHARS), "Tighten my summary");
        let exact = "a".repeat(THREAD_TITLE_CHARS);
        assert_eq!(thread_title(&exact, THREAD_TITLE_CHARS), exact, "exactly at the limit: no ellipsis");
    }

    #[test]
    fn a_long_title_is_cut_on_a_word_and_ends_with_an_ellipsis() {
        let msg = "Rewrite my summary for the Senior Frontend Developer Experience role at Demo Labs please";
        let t = thread_title(msg, THREAD_TITLE_CHARS);
        assert!(t.ends_with('\u{2026}'), "{t}");
        assert!(t.chars().count() <= THREAD_TITLE_CHARS, "{t}");
        let body = t.trim_end_matches('\u{2026}');
        assert!(!body.ends_with(' '), "no space before the ellipsis: {t}");
        assert!(msg.starts_with(body), "{t}");
        // The cut lands on a word boundary: the next character in the message is a space.
        assert_eq!(msg[body.len()..].chars().next(), Some(' '), "cut mid-word: {t}");
        assert_eq!(t, "Rewrite my summary for the Senior Frontend Developer\u{2026}");
    }

    #[test]
    fn a_single_long_word_is_cut_at_the_limit() {
        let word = "Supercalifragilistic".repeat(5);
        let t = thread_title(&word, THREAD_TITLE_CHARS);
        assert_eq!(t.chars().count(), THREAD_TITLE_CHARS, "{t}");
        assert!(t.ends_with('\u{2026}'));
        assert!(word.starts_with(t.trim_end_matches('\u{2026}')));
    }

    #[test]
    fn a_long_first_word_then_more_words_still_cuts_inside_the_word() {
        let msg = format!("{} and more", "x".repeat(80));
        let t = thread_title(&msg, THREAD_TITLE_CHARS);
        assert_eq!(t, format!("{}\u{2026}", "x".repeat(THREAD_TITLE_CHARS - 1)));
    }

    #[test]
    fn multibyte_text_is_never_split() {
        let msg = "\u{00e9}t\u{00e9} ".repeat(30) + &"\u{1f600}".repeat(70);
        let t = thread_title(&msg, THREAD_TITLE_CHARS);
        assert!(t.chars().count() <= THREAD_TITLE_CHARS, "{t}");
        assert!(t.ends_with('\u{2026}'));
        let emoji = "\u{1f600}".repeat(70);
        let te = thread_title(&emoji, THREAD_TITLE_CHARS);
        assert_eq!(te, format!("{}\u{2026}", "\u{1f600}".repeat(THREAD_TITLE_CHARS - 1)));
    }
}
