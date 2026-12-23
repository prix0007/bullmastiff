//! Track applications from Gmail over HTTP (track-applications-from-gmail, gmail-agent-pipeline):
//! the settings, Check now and the background tick, the application emails list, the decision log,
//! Undo, Add to mission, Not a job email, Ignore and read state.
//!
//! - `GET /api/tracking`: the settings view, the listed emails, the unread count, and how many
//!   emails wait for the agent (and why) or need the user.
//! - `GET /api/tracking/log?decision=&before=&limit=`: the decision log, newest first.
//! - `PATCH /api/tracking/settings {enabled?, interval_min?, ai_match_threshold?}` (`use_claude`
//!   is accepted and ignored).
//! - `POST /api/tracking/check`: one check now (it waits for a running Check inbox).
//! - `POST /api/tracking/{id}/undo | confirm {expect?} | assign {app_id, kind?} | dismiss |
//!   not-job | read`, `POST /api/tracking/read-all`.
//! - `POST /api/test/app-mail {raw, pad_bytes?}`: RESUME_FAKE_MAIL=1 only.
//!
//! The check (gmail-agent-pipeline D1, D6, D8): under the inbox lock it reads the headers of every
//! new INBOX email (PEEK) and the bodies of at most [`ai_match::AGENT_PER_CHECK`] of them (emails
//! waiting for the agent first, then new ones, oldest first); then, with the lock released, each is
//! guarded, read by the agent once and settled (`mail::flow`). Everything else waits for the agent
//! and is retried first next time; rules never decide in its place. Every email read gets a
//! decision log entry (`store::mail_decisions`).
//!
//! Privacy: stored rows and log entries hold the sender's domain, the masked subject, the date, the
//! agent's label, sentiment, confidence and masked reason, phrase evidence and, for job-related
//! mail, a short masked snippet; never a body or an address.
//!
//! The company (gmail-match-company): each check first derives the company of missions that never
//! had one and asks the AI once for a guessed or unknown one (`mail::company`).

use crate::ai::{Provider, Purpose, Request};
use crate::assist::ChatMsg;
use crate::mail::ai_match::{self, Answer, MatchEmail};
use crate::mail::company::{self as mission_company, By};
use crate::mail::dates::{self, MailDate};
use crate::mail::flow::{self, Decided};
use crate::mail::role as mission_role;
use crate::mail::tracking::{self, decide, AppMail, Decision, MailHeader, MailKind, MissionFacts, TrackingSettings};
use crate::mail::BodyWanted;
use crate::outreach_api::{os, FAKE_INBOX};
use crate::server::{bad, check_id, internal, lock, not_found, ApiError, ApiResult, AppState};
use crate::store::app_mail::{AiNote, AppMailRow, MailAlias, NewAppMail};
use crate::store::audit::AuditKind;
use crate::store::mail_decisions::{DecisionRow, NewDecision, DECISIONS};
use crate::tracker::{now_ms, Application, Status};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::str::FromStr;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

/// How often the background task looks whether a check is due.
pub const TICK: Duration = Duration::from_secs(60);
/// The store setting that holds [`TrackingSettings`].
pub const SETTINGS_KEY: &str = "mail_tracking";
const FIRST_LOOKBACK_MS: u64 = 14 * 24 * 60 * 60 * 1000;
/// The one-time agent read's reach (gmail-agent-pipeline D8).
const BACKFILL_MS: u64 = 30 * 24 * 60 * 60 * 1000;
const OVERLAP_MS: u64 = 60 * 60 * 1000;
const LIST_LIMIT: usize = 100;
/// Emails stored before dates were read (pipeline-card-details D2): how far back, and how many a check.
const DATES_BACK_MS: u64 = 60 * 24 * 60 * 60 * 1000;
const DATES_PER_CHECK: usize = 20;
/// Skipped emails listed in Inbox (gmail-ack-flow), at most.
const SKIPPED_LIMIT: usize = 20;
/// Waiting emails a check looks at, at most (they are capped by the header scan anyway).
const WAITING_MAX: usize = 2_000;
const LOG_DEFAULT: usize = 50;
const LOG_MAX: usize = 100;
const MAX_TEST_PAD: usize = 4 * 1024 * 1024;

/// Read-modify-write of the settings, one at a time (PATCH and a finishing check).
static SETTINGS_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub fn routes() -> Router<AppState> {
    let r = Router::new()
        .route("/api/tracking", get(overview))
        .route("/api/tracking/log", get(decision_log))
        .route("/api/tracking/settings", patch(update_settings))
        .route("/api/tracking/check", post(check_now))
        .route("/api/tracking/read-all", post(read_all))
        .route("/api/tracking/{id}/undo", post(undo))
        .route("/api/tracking/{id}/confirm", post(confirm))
        .route("/api/tracking/{id}/assign", post(assign))
        .route("/api/tracking/{id}/dismiss", post(dismiss))
        .route("/api/tracking/{id}/not-job", post(not_job))
        .route("/api/tracking/{id}/read", post(read_one));
    if FAKE_INBOX.get().is_some() {
        r.route("/api/test/app-mail", post(test_push))
    } else {
        r
    }
}

// ------------------------------------------------------------------ settings

pub(crate) fn load(st: &AppState) -> TrackingSettings {
    st.store().with(|s| s.settings().get_as::<TrackingSettings>(SETTINGS_KEY)).ok().flatten().unwrap_or_default()
}

fn update(st: &AppState, f: impl FnOnce(&mut TrackingSettings)) -> ApiResult<TrackingSettings> {
    let _one = lock(&SETTINGS_LOCK);
    let mut t = load(st);
    f(&mut t);
    st.store().with(|s| s.settings().set_as(SETTINGS_KEY, &t)).map_err(internal)?;
    Ok(t)
}

fn gmail_connected(st: &AppState) -> bool {
    st.outreach().is_some_and(|o| {
        let s = lock(&o.settings);
        s.has_secret && s.email.is_some()
    })
}

fn agent(st: &AppState) -> Option<Arc<dyn Provider>> {
    st.ai_provider()
}

fn settings_view(st: &AppState, t: &TrackingSettings) -> Value {
    let gmail = gmail_connected(st);
    json!({
        "enabled": t.enabled_for(gmail),
        "chosen": t.enabled,
        "interval_min": t.interval_min,
        "claude_available": agent(st).is_some(),
        "gmail_connected": gmail,
        "last_check_ms": t.last_check_ms,
        "last_moved": t.last_moved,
        "last_error": t.last_error,
        "next_check_ms": t.next_check_ms(gmail),
        "running": st.outreach().is_some_and(|o| o.tracking_running.load(Ordering::SeqCst)),
        "ai_match_threshold": t.ai_threshold(),
        "agent_backfill_done": t.agent_backfill_done,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SettingsReq {
    enabled: Option<bool>,
    interval_min: Option<u32>,
    /// The retired Claude switch (gmail-agent-pipeline): accepted from older clients, ignored.
    #[serde(default, rename = "use_claude")]
    _use_claude: Option<serde::de::IgnoredAny>,
    ai_match_threshold: Option<f64>,
}

async fn update_settings(State(st): State<AppState>, Json(req): Json<SettingsReq>) -> ApiResult<Json<Value>> {
    os(&st)?;
    if let Some(i) = req.interval_min {
        if !(tracking::MIN_INTERVAL_MIN..=tracking::MAX_INTERVAL_MIN).contains(&i) {
            return Err(bad(format!("the interval is {} to {} minutes", tracking::MIN_INTERVAL_MIN, tracking::MAX_INTERVAL_MIN)));
        }
    }
    if let Some(v) = req.ai_match_threshold {
        if !v.is_finite() || !(tracking::MIN_AI_THRESHOLD..=tracking::MAX_AI_THRESHOLD).contains(&v) {
            return Err(bad(format!("Move at is {:.2} to {:.2}", tracking::MIN_AI_THRESHOLD, tracking::MAX_AI_THRESHOLD)));
        }
    }
    let t = update(&st, |t| {
        if let Some(v) = req.ai_match_threshold {
            t.ai_match_threshold = (v * 100.0).round() / 100.0;
        }
        if req.enabled.is_some() {
            t.enabled = req.enabled;
        }
        if let Some(i) = req.interval_min {
            t.interval_min = i;
        }
    })?;
    Ok(Json(json!({ "settings": settings_view(&st, &t) })))
}

// ------------------------------------------------------------------ list

/// The dates an email names; one stored before dates were read gives what its subject and snippet say.
pub(crate) fn dates_of(r: &AppMailRow) -> Vec<MailDate> {
    r.dates.clone().unwrap_or_else(|| MailKind::parse(&r.kind).map_or_else(Vec::new, |k| dates::extract(&r.subject, &r.snippet, r.received_ms, k)))
}

fn item_id(id: i64) -> String {
    format!("gm-{id}")
}

fn parse_item(id: &str) -> ApiResult<i64> {
    check_id(id)?;
    id.strip_prefix("gm-").unwrap_or(id).parse::<i64>().ok().filter(|n| *n > 0).ok_or_else(|| bad("bad id"))
}

/// The connected account's address, for the items' Gmail links (it is already shown in Settings).
pub(crate) fn mail_email(st: &AppState) -> Option<String> {
    st.outreach().and_then(|o| lock(&o.settings).email.clone())
}

fn gmail_url(message_id: &str, email: Option<&str>) -> Option<String> {
    tracking::gmail_url(message_id, email, crate::mail::transport::IMAP_HOST)
}

/// The agent on an item: a moved email's chip, or a needs-you email's suggested pick.
fn ai_view(r: &AppMailRow, apps: &HashMap<String, Application>) -> Value {
    let shown = match r.ai_state.as_deref() {
        Some("attached") => r.app_id.is_some() && r.app_id == r.ai_app_id,
        Some("suggested") => r.state == "unmatched" && r.ai_app_id.as_ref().and_then(|id| apps.get(id)).is_some_and(|a| a.status != Status::Archived),
        _ => false,
    };
    if !shown {
        return Value::Null;
    }
    json!({
        "state": r.ai_state,
        "app_id": r.ai_app_id,
        "job": r.ai_app_id.as_ref().and_then(|id| apps.get(id)).map(|a| a.job.clone()),
        "confidence": r.ai_confidence.map(|c| (c * 100.0).round() / 100.0),
        "reason": r.ai_reason,
    })
}

/// Whether an email's move can still be undone: it moved (or was confirmed) and the mission is
/// still where it put it; or the user's Add to mission placed it without a move.
fn can_undo(r: &AppMailRow, app: Option<&Application>) -> bool {
    (matches!(r.state.as_str(), "moved" | "confirmed") && app.is_some_and(|a| Some(a.status.as_str()) == r.to_status.as_deref()))
        || (r.assigned && matches!(r.state.as_str(), "suggested" | "info"))
}

pub(crate) fn item_view(r: &AppMailRow, apps: &HashMap<String, Application>, email: Option<&str>) -> Value {
    let app = r.app_id.as_ref().and_then(|id| apps.get(id));
    let new_mission = (r.state == "unmatched" && !r.ai_company.is_empty() && !r.ai_title.is_empty()).then(|| format!("{} · {}", r.ai_title, r.ai_company));
    json!({
        "id": item_id(r.id),
        "from_domain": r.from_domain,
        "subject": r.subject,
        "received_ms": r.received_ms,
        "kind": r.kind,
        "label": MailKind::parse(&r.kind).map_or("other", MailKind::label),
        "cues": r.cues,
        "snippet": r.snippet,
        "by_claude": r.by_claude,
        "app_id": r.app_id,
        "job": app.map(|a| a.job.clone()),
        "status": app.map(|a| a.status.as_str()),
        "candidates": r.candidates.iter().map(|c| json!({ "id": c, "job": apps.get(c).map(|a| a.job.clone()) })).collect::<Vec<_>>(),
        "state": r.state,
        "from_status": r.from_status,
        "to_status": r.to_status,
        "read": r.read_ms.is_some(),
        "updated_ms": r.updated_ms,
        "can_undo": can_undo(r, app),
        "gmail_url": gmail_url(&r.message_id, email),
        "ai": ai_view(r, apps),
        "sentiment": r.sentiment,
        "needs_you": r.state == "unmatched",
        "ai_reason": r.ai_reason,
        "ai_company": r.ai_company,
        "ai_title": r.ai_title,
        "new_mission": new_mission,
        "assigned": r.assigned,
        "dates": dates_of(r),
    })
}

/// An email the agent (or the user) called not job-related: only what the skipped list shows.
fn skipped_view(r: &AppMailRow) -> Value {
    json!({
        "id": item_id(r.id),
        "from_domain": r.from_domain,
        "subject": r.subject,
        "received_ms": r.received_ms,
        "ai_reason": r.ai_reason,
        "by_claude": r.ai_state.is_some(),
    })
}

pub(crate) fn apps_by_id(st: &AppState) -> HashMap<String, Application> {
    st.tracker().list().iter().map(|a| (a.id.clone(), a.clone())).collect()
}

/// The listed items and the unread count (also read by the assistant).
pub(crate) fn items(st: &AppState) -> ApiResult<(Vec<AppMailRow>, usize)> {
    st.store().with(|s| Ok((s.app_mail().list(LIST_LIMIT)?, s.app_mail().unread()?))).map_err(internal)
}

async fn overview(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    os(&st)?;
    let (rows, unread) = items(&st)?;
    let (skipped, waiting, cause, needs_you) = st
        .store()
        .with(|s| Ok((s.app_mail().skipped_listed(SKIPPED_LIMIT)?, s.app_mail().waiting_count()?, s.app_mail().wait_cause()?, s.app_mail().needs_you_count()?)))
        .map_err(internal)?;
    let apps = apps_by_id(&st);
    let t = load(&st);
    let email = mail_email(&st);
    let ready = agent(&st).is_some();
    // With AI off that is the cause, whatever an earlier check recorded.
    let wait_cause = (waiting > 0).then(|| if ready { cause } else { Some("ai_off".to_string()) }).flatten();
    Ok(Json(json!({
        "settings": settings_view(&st, &t),
        "items": rows.iter().map(|r| item_view(r, &apps, email.as_deref())).collect::<Vec<_>>(),
        "unread": unread,
        "skipped": skipped.iter().map(skipped_view).collect::<Vec<_>>(),
        "waiting": waiting,
        "wait_cause": wait_cause,
        "needs_you": needs_you,
        "agent_ready": ready,
    })))
}

fn one(st: &AppState, id: i64) -> ApiResult<AppMailRow> {
    st.store().with(|s| s.app_mail().get(id)).map_err(internal)?.ok_or_else(not_found)
}

fn answer(st: &AppState, id: i64) -> ApiResult<Json<Value>> {
    let r = one(st, id)?;
    let unread = st.store().with(|s| s.app_mail().unread()).map_err(internal)?;
    Ok(Json(json!({ "item": item_view(&r, &apps_by_id(st), mail_email(st).as_deref()), "unread": unread })))
}

// ------------------------------------------------------------------ the decision log

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LogQuery {
    decision: Option<String>,
    before: Option<i64>,
    limit: Option<usize>,
}

fn entry_view(e: &DecisionRow, rows: &HashMap<i64, AppMailRow>, current: &HashSet<i64>, apps: &HashMap<String, Application>, email: Option<&str>) -> Value {
    let row = e.app_mail_id.and_then(|id| rows.get(&id));
    // A needs-you entry that is still its email's decision carries the email's controls (review
    // 5.2), so the HUD never has to find it among the overview's first items.
    let item = (e.decision == "needs_you" && current.contains(&e.id))
        .then_some(row)
        .flatten()
        .filter(|r| matches!(r.state.as_str(), "unmatched" | "suggested"))
        .map(|r| item_view(r, apps, email));
    let app = e.app_id.as_ref().and_then(|id| apps.get(id));
    // Undo is offered on a move whose email still stands where this entry put the mission.
    let undo = e.decision == "moved"
        && row.is_some_and(|r| r.app_id == e.app_id && r.to_status == e.to_status && can_undo(r, r.app_id.as_ref().and_then(|id| apps.get(id))) && r.state != "info");
    json!({
        "id": e.id,
        "at_ms": e.at_ms,
        "decision": e.decision,
        "by": e.by,
        "label": e.label,
        "sentiment": e.sentiment,
        "confidence": e.confidence.map(|c| (c * 100.0).round() / 100.0),
        "app_id": e.app_id,
        "mission": app.map(|a| a.job.clone()),
        "from_status": e.from_status,
        "to_status": e.to_status,
        "domain": e.domain,
        "subject": e.subject,
        "reason": e.reason,
        "evidence": e.evidence,
        "gmail_url": gmail_url(&e.message_id, email),
        "app_mail_id": e.app_mail_id,
        "undo": undo,
        "version": row.map(|r| r.updated_ms),
        "item": item,
    })
}

/// `GET /api/tracking/log`: newest first, filtered by an email's current decision, in pages.
async fn decision_log(State(st): State<AppState>, Query(q): Query<LogQuery>) -> ApiResult<Json<Value>> {
    os(&st)?;
    let decision = q.decision.as_deref().map(str::trim).filter(|d| !d.is_empty());
    if let Some(d) = decision {
        if !DECISIONS.contains(&d) {
            return Err(bad(format!("decision is one of {}", DECISIONS.join(", "))));
        }
    }
    let limit = q.limit.unwrap_or(LOG_DEFAULT);
    if !(1..=LOG_MAX).contains(&limit) {
        return Err(bad(format!("limit is 1 to {LOG_MAX}")));
    }
    let (mut entries, counts) = st.store().with(|s| Ok((s.mail_decisions().list(decision, q.before, limit + 1)?, s.mail_decisions().counts()?))).map_err(internal)?;
    let next_before = (entries.len() > limit).then(|| {
        entries.truncate(limit);
        entries.last().map(|e| e.id)
    });
    let ids: HashSet<i64> = entries.iter().filter_map(|e| e.app_mail_id).collect();
    let (rows, current): (HashMap<i64, AppMailRow>, HashSet<i64>) = st
        .store()
        .with(|s| {
            let mut out = HashMap::new();
            for id in ids {
                if let Some(r) = s.app_mail().get(id)? {
                    out.insert(id, r);
                }
            }
            let mut current = HashSet::new();
            for e in entries.iter().filter(|e| e.decision == "needs_you") {
                if s.mail_decisions().latest_id(&e.message_id)? == Some(e.id) {
                    current.insert(e.id);
                }
            }
            Ok((out, current))
        })
        .map_err(internal)?;
    let apps = apps_by_id(&st);
    let email = mail_email(&st);
    Ok(Json(json!({
        "entries": entries.iter().map(|e| entry_view(e, &rows, &current, &apps, email.as_deref())).collect::<Vec<_>>(),
        "next_before": next_before.flatten(),
        "counts": counts,
    })))
}

/// One log entry about a stored email, decided by `by`.
fn entry(r: &AppMailRow, decision: &str, by: &str, reason: &str) -> NewDecision {
    NewDecision {
        at_ms: now_ms(),
        message_id: r.message_id.clone(),
        app_mail_id: Some(r.id),
        decision: decision.into(),
        by: by.into(),
        label: MailKind::parse(&r.kind).map(|k| ai_match::label_str(k).to_string()),
        sentiment: r.sentiment.clone(),
        confidence: None,
        app_id: r.app_id.clone(),
        from_status: r.from_status.clone(),
        to_status: r.to_status.clone(),
        domain: r.from_domain.clone(),
        subject: r.subject.clone(),
        reason: reason.into(),
        evidence: r.cues.clone(),
    }
}

fn log(st: &AppState, d: &NewDecision) -> ApiResult<()> {
    st.store().with(|s| s.mail_decisions().insert(d)).map_err(internal)?;
    Ok(())
}

// ------------------------------------------------------------------ the check

/// Privacy (review 5.2): the log's entries and the text of rows nobody waits on go after 180 days.
fn prune(st: &AppState, now: u64) -> anyhow::Result<()> {
    st.store().with(|s| {
        s.mail_decisions().prune(now)?;
        s.app_mail().prune_text(now)?;
        Ok(())
    })
}

/// When the tick last pruned (it prunes hourly, Gmail connected or not).
static PRUNED_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// The background tick: the hourly pruning, then one check when the switch is on, Gmail is
/// connected and it is due.
pub(crate) async fn tick(st: &AppState) {
    let now = now_ms();
    if now.saturating_sub(PRUNED_MS.load(Ordering::SeqCst)) >= 3_600_000 {
        PRUNED_MS.store(now, Ordering::SeqCst);
        let _ = prune(st, now);
    }
    if st.outreach().is_none() {
        return;
    }
    let t = load(st);
    if t.is_due(now_ms(), gmail_connected(st)) {
        let _ = run_check(st).await;
    }
}

async fn check_now(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    Ok(Json(run_check(&st).await?))
}

struct Running<'a>(&'a std::sync::atomic::AtomicBool);
impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// What the check knows about every mission (company, title, domains, req ids, manual changes).
fn mission_facts(st: &AppState) -> Vec<MissionFacts> {
    let mut domains: HashMap<String, Vec<String>> = HashMap::new();
    if let Some(o) = st.outreach() {
        for c in lock(&o.store).contacts() {
            if let Some((_, d)) = c.email.rsplit_once('@') {
                domains.entry(c.app_id.clone()).or_default().push(d.to_ascii_lowercase());
            }
        }
    }
    st.tracker().list().iter().map(|a| MissionFacts::from_app(a, domains.get(&a.id).map(Vec::as_slice).unwrap_or_default())).collect()
}

/// Why emails wait for the agent (design D6), from a failed call's error.
fn cause_of(err: &str) -> &'static str {
    let e = err.to_ascii_lowercase();
    if e.contains("took longer") || e.contains("timed out") || e.contains("timeout") {
        "timeout"
    } else if e.contains("limit") || e.contains("quota") || e.contains("429") || e.contains("credit") || e.contains("overloaded") {
        "limit"
    } else if e.contains("log in") || e.contains("login") || e.contains("logged") || e.contains("sign in") || e.contains("signed") || e.contains("401") || e.contains("403") || e.contains("authenticat") || e.contains("api key") {
        "signed_out"
    } else {
        "offline"
    }
}

/// The waiting reason in the log, in plain words.
fn waiting_reason(cause: Option<&str>) -> String {
    let why = match cause {
        Some("ai_off") => "AI is off",
        Some("signed_out") => "the AI provider is not signed in",
        Some("limit") => "the usage limit was reached",
        Some("offline") => "the AI provider was offline",
        Some("timeout") => "the agent timed out",
        Some("budget") => "this check's reads were used up",
        _ => "the agent's answer was not valid; it is read again next check",
    };
    format!("waiting: {why}")
}

/// What one check did, for its result.
#[derive(Default)]
struct Counts {
    read: usize,
    moved: usize,
    needs_you: usize,
    skipped: usize,
    no_change: usize,
}

/// One email the check handles: its header (and body when downloaded), or a waiting row whose
/// email is no longer in Gmail.
struct Email {
    header: MailHeader,
    body: Option<String>,
    /// The stored row it waits in (None: new).
    row: Option<AppMailRow>,
}

/// The agent calls one check may still make (design D6): at most [`ai_match::AGENT_PER_CHECK`],
/// one at a time, none after [`ai_match::MAX_FAILURES_IN_A_ROW`] transport failures in a row.
struct Budget {
    provider: Option<Arc<dyn Provider>>,
    threshold: f64,
    failures_in_a_row: usize,
    /// Set once the calls stop: the cause the rest waits with.
    stopped: Option<&'static str>,
}

/// The user's past choices for a sender domain, as hints for the agent (mission id and company only).
fn alias_hints(domain: &str, aliases: &[MailAlias], facts: &[MissionFacts]) -> Vec<String> {
    // A shared ATS host, a job board or an agency is many companies: never a hint (review 5).
    if !flow::alias_domain_ok(domain) {
        return vec![];
    }
    aliases
        .iter()
        .filter_map(|a| facts.iter().find(|m| m.id == a.app_id && m.active()))
        .map(|m| format!("Mail from {domain} was about mission {} ({}).", m.id, m.company.as_deref().unwrap_or(&m.job)))
        .collect()
}

fn pct(c: Option<f64>) -> u32 {
    (c.unwrap_or(0.0) * 100.0).round() as u32
}

/// One application-email check (gmail-agent-pipeline D1, D6, D8): under the inbox lock, every new
/// INBOX header and the bodies of this check's agent budget (waiting emails first, then new ones,
/// oldest first); then each email is guarded, read by the agent and settled, or waits. Every
/// email read gets a decision log entry.
pub(crate) async fn run_check(st: &AppState) -> ApiResult<Value> {
    let o = os(st)?;
    let _one_check = o.tracking_run.lock().await;
    let account = o.account()?;
    o.tracking_running.store(true, Ordering::SeqCst);
    let _running = Running(&o.tracking_running);
    let now = now_ms();
    let t = load(st);
    prune(st, now).map_err(internal)?;
    let provider = agent(st);
    // Every mission's company first (gmail-match-company): candidate ranking and grounding use it.
    companies(st, provider.clone()).await?;
    // Then the role of a mission whose role is unknown (jd-title-headline D4).
    roles(st, provider.clone()).await?;
    let mut since = if t.cursor_ms == 0 { now.saturating_sub(FIRST_LOOKBACK_MS) } else { t.cursor_ms.saturating_sub(OVERLAP_MS) };
    let mut known = st.store().with(|s| s.app_mail().known_ids()).map_err(internal)?;
    // Once (D8): the last 30 days again, mail only the old rules handled included.
    let backfill = !t.agent_backfill_done;
    let reopened = if backfill { st.store().with(|s| s.app_mail().backfill_ids()).map_err(internal)? } else { HashSet::new() };
    if backfill {
        since = since.min(now.saturating_sub(BACKFILL_MS));
        for id in &reopened {
            known.remove(id);
        }
    }
    let waiting = st.store().with(|s| s.app_mail().waiting_rows(WAITING_MAX)).map_err(internal)?;
    let mailer = o.cfg.mailer.clone();
    // Gmail is read under the inbox lock (never beside Check inbox); the agent and the moves run
    // after it is released.
    let fetched: anyhow::Result<(Vec<MailHeader>, Vec<AppMail>, HashSet<String>)> = {
        let _imap = o.checking.lock().await;
        let m = mailer.clone();
        let a = account.clone();
        match tokio::task::spawn_blocking(move || m.fetch_app_headers(&a, since)).await.map_err(internal)? {
            Err(e) => Err(e),
            Ok(headers) => {
                // The UID each email in INBOX has now: its body is fetched by it (review 5.2).
                let uid_of: HashMap<String, u32> = headers.iter().filter_map(|h| h.uid.map(|u| (h.message_id.clone(), u))).collect();
                let mut seen: HashSet<String> = HashSet::new();
                let mut fresh: Vec<MailHeader> = headers.into_iter().filter(|h| !known.contains(&h.message_id) && seen.insert(h.message_id.clone())).collect();
                for h in &mut fresh {
                    // Date headers are sender-controlled: never in the future.
                    h.date_ms = if h.date_ms == 0 { now } else { h.date_ms.min(now) };
                }
                fresh.sort_by_key(|h| h.date_ms);
                // The bodies the agent reads this check: waiting emails first, then new ones.
                let wanted: Vec<BodyWanted> = if provider.is_some() {
                    waiting
                        .iter()
                        .map(|r| BodyWanted { message_id: r.message_id.clone(), uid: uid_of.get(&r.message_id).copied(), received_ms: r.received_ms })
                        .chain(
                            fresh
                                .iter()
                                .filter(|h| h.size <= crate::mail::transport::MAX_MESSAGE_BYTES)
                                .map(|h| BodyWanted { message_id: h.message_id.clone(), uid: h.uid, received_ms: h.date_ms }),
                        )
                        .take(ai_match::AGENT_PER_CHECK)
                        .collect()
                } else {
                    vec![]
                };
                let chosen: HashSet<String> = wanted.iter().map(|w| w.message_id.clone()).collect();
                if wanted.is_empty() {
                    Ok((fresh, vec![], chosen))
                } else {
                    tokio::task::spawn_blocking(move || mailer.fetch_app_mail_by_ids(&account, &wanted)).await.map_err(internal)?.map(|bodies| (fresh, bodies, chosen))
                }
            }
        }
    };
    let (fresh, bodies, chosen) = match fetched {
        Ok(v) => v,
        Err(e) => {
            let msg = e.to_string();
            let _ = update(st, |t| {
                t.last_check_ms = Some(now);
                t.last_error = Some(tracking::clip(&msg, 300));
            });
            return Err(ApiError(StatusCode::BAD_GATEWAY, msg));
        }
    };
    let mut bodies: HashMap<String, AppMail> = bodies.into_iter().map(|m| (m.header.message_id.clone(), m)).collect();
    let facts = mission_facts(st);
    let mut budget = Budget { provider: provider.clone(), threshold: t.ai_threshold(), failures_in_a_row: 0, stopped: None };
    let mut counts = Counts::default();
    // Waiting emails first (they keep their place), then the new ones, oldest first.
    let mut queue: Vec<Email> = vec![];
    for r in waiting {
        // Read again from Gmail: its real header (sender name, List-Id, DMARC); else what is stored.
        let (header, body) = match bodies.remove(&r.message_id) {
            Some(m) => (MailHeader { date_ms: r.received_ms, ..m.header }, Some(m.body)),
            None => (
                MailHeader {
                    from: if r.from_domain.is_empty() { String::new() } else { format!("<noreply@{}>", r.from_domain) },
                    subject: r.subject.clone(),
                    date_ms: r.received_ms,
                    list_id: None,
                    message_id: r.message_id.clone(),
                    size: 0,
                    auth_ok: None,
                    uid: None,
                },
                None,
            ),
        };
        queue.push(Email { header, body, row: Some(r) });
    }
    for h in fresh {
        let body = bodies.remove(&h.message_id).map(|m| m.body);
        queue.push(Email { header: h, body, row: None });
    }
    for e in queue {
        let retried = e.row.is_some();
        // A waiting email is retried only while the agent can run; with AI off it just waits.
        if retried && provider.is_none() {
            wait(st, &e, Some("ai_off"), now)?;
            continue;
        }
        counts.read += 1;
        if e.row.is_none() && e.header.size > crate::mail::transport::MAX_MESSAGE_BYTES {
            skip(st, &e, "system", "over 2 MB", now)?;
            counts.skipped += 1;
            continue;
        }
        if provider.is_none() {
            wait(st, &e, Some("ai_off"), now)?;
            continue;
        }
        // Beyond this check's budget: no body was downloaded; it goes first next time.
        if !chosen.contains(&e.header.message_id) {
            wait(st, &e, Some("budget"), now)?;
            continue;
        }
        match read_one_email(st, &facts, &e, &mut budget, now).await? {
            Outcome::Moved => counts.moved += 1,
            Outcome::NeedsYou => counts.needs_you += 1,
            Outcome::Skipped => counts.skipped += 1,
            Outcome::NoChange => counts.no_change += 1,
            Outcome::Waiting => {}
        }
    }
    read_older_dates(st, now).await;
    let waiting_now = st.store().with(|s| s.app_mail().waiting_count()).map_err(internal)?;
    let budget_left = st.store().with(|s| s.app_mail().budget_waiting_since(now.saturating_sub(BACKFILL_MS))).map_err(internal)?;
    let moved = counts.moved;
    update(st, |t| {
        t.cursor_ms = now;
        t.last_check_ms = Some(now);
        t.last_moved = moved as u32;
        t.last_error = None;
        // The 30-day read is done once nothing from its window waits for the agent's budget (D8);
        // an email waiting for another reason is stored and goes first on a later check anyway.
        t.agent_backfill_done |= budget_left == 0;
    })?;
    Ok(json!({
        "read": counts.read,
        "moved": counts.moved,
        "needs_you": counts.needs_you,
        "skipped": counts.skipped,
        "no_change": counts.no_change,
        "waiting": waiting_now,
    }))
}

/// The company of every mission (gmail-match-company): derive the ones never derived, then ask
/// the AI once for an active mission whose company is a guess or unknown (at most
/// [`mission_company::MAX_CLAUDE_PER_CHECK`] a check). A failed call stops it for this check and
/// leaves the mission to the next one; an answer, accepted or refused, is final.
async fn companies(st: &AppState, provider: Option<Arc<dyn Provider>>) -> ApiResult<()> {
    let s2 = st.clone();
    tokio::task::spawn_blocking(move || s2.tracker().derive_companies()).await.map_err(internal)?.map_err(internal)?;
    let s2 = st.clone();
    tokio::task::spawn_blocking(move || s2.tracker().derive_roles()).await.map_err(internal)?.map_err(internal)?;
    let Some(p) = provider else { return Ok(()) };
    let todo: Vec<(String, String, std::path::PathBuf)> = st
        .tracker()
        .list()
        .iter()
        .filter(|a| a.status != Status::Archived && !a.company_ai && a.company_by.as_deref().and_then(By::parse).is_some_and(By::needs_claude))
        .take(mission_company::MAX_CLAUDE_PER_CHECK)
        .map(|a| (a.id.clone(), a.job.clone(), a.jd_file.clone()))
        .collect();
    for (id, job, jd_file) in todo {
        let jd = crate::tracker::read_jd(&jd_file);
        let req = Request::new(
            Purpose::MissionCompany,
            mission_company::SYSTEM,
            vec![ChatMsg { role: "user".into(), content: mission_company::prompt(&job, &jd) }],
            mission_company::schema(),
        );
        let p = p.clone();
        let Some(v) = tokio::task::spawn_blocking(move || p.complete(&req)).await.ok().and_then(Result::ok) else { break };
        let accepted = mission_company::answer(&v, &job, &jd);
        let s2 = st.clone();
        tokio::task::spawn_blocking(move || s2.tracker().set_company_from_claude(&id, accepted)).await.map_err(internal)?.map_err(internal)?;
    }
    Ok(())
}

/// The role of a mission whose role is unknown (jd-title-headline D4): ask the AI once, on the
/// mission-company purpose (the background model), for an active mission never asked whose role
/// is `none` or not derived yet; never one the user set. At most
/// [`mission_role::MAX_CLAUDE_PER_CHECK`] a check. A failed call stops it for this check and
/// leaves the mission to the next one; an answer, accepted or refused, is final.
async fn roles(st: &AppState, provider: Option<Arc<dyn Provider>>) -> ApiResult<()> {
    let Some(p) = provider else { return Ok(()) };
    type Todo = (String, String, std::path::PathBuf, Option<String>, Option<String>);
    let todo: Vec<Todo> = st
        .tracker()
        .list()
        .iter()
        .filter(|a| a.status != Status::Archived && !a.role_ai && a.role.is_none() && a.role_by.as_deref().is_none_or(|b| b == "none"))
        .take(mission_role::MAX_CLAUDE_PER_CHECK)
        .map(|a| (a.id.clone(), a.job.clone(), a.jd_file.clone(), a.report.source.as_ref().and_then(|s| s.title.clone()), a.company.clone()))
        .collect();
    for (id, job, jd_file, listing_title, company) in todo {
        let jd = crate::tracker::read_jd(&jd_file);
        let req = Request::new(
            Purpose::MissionCompany,
            mission_role::SYSTEM,
            vec![ChatMsg { role: "user".into(), content: mission_role::prompt(&job, &jd) }],
            mission_role::schema(),
        );
        let p = p.clone();
        let Some(v) = tokio::task::spawn_blocking(move || p.complete(&req)).await.ok().and_then(Result::ok) else { break };
        let accepted = mission_role::answer(&v, &jd, listing_title.as_deref(), company.as_deref());
        let s2 = st.clone();
        tokio::task::spawn_blocking(move || s2.tracker().set_role_from_claude(&id, accepted)).await.map_err(internal)?.map_err(internal)?;
    }
    Ok(())
}

/// Dates of emails stored before they were read (pipeline-card-details D2): their bodies are fetched
/// once more, with no AI call. Best effort: a failure leaves them for a later check, never fails this
/// one. An email no longer in Gmail keeps what its subject and snippet say.
async fn read_older_dates(st: &AppState, now: u64) {
    let Ok(o) = os(st) else { return };
    let Ok(rows) = st.store().with(|s| s.app_mail().undated(now.saturating_sub(DATES_BACK_MS), DATES_PER_CHECK)) else { return };
    if rows.is_empty() {
        return;
    }
    let Ok(account) = o.account() else { return };
    let wanted: Vec<BodyWanted> = rows.iter().map(|r| BodyWanted { message_id: r.message_id.clone(), uid: None, received_ms: r.received_ms }).collect();
    let mailer = o.cfg.mailer.clone();
    let got = {
        let _imap = o.checking.lock().await;
        tokio::task::spawn_blocking(move || mailer.fetch_app_mail_by_ids(&account, &wanted)).await
    };
    let Ok(Ok(mails)) = got else { return };
    let bodies: HashMap<String, AppMail> = mails.into_iter().map(|m| (m.header.message_id.clone(), m)).collect();
    let _ = st.store().with(|s| {
        for r in &rows {
            let found = match (bodies.get(&r.message_id), MailKind::parse(&r.kind)) {
                (Some(m), Some(k)) => dates::extract(&m.header.subject, &m.body, r.received_ms, k),
                _ => dates_of(r),
            };
            s.app_mail().set_dates(r.id, &found)?;
        }
        Ok(())
    });
}

/// What happened to one email this check.
enum Outcome {
    Moved,
    NeedsYou,
    Skipped,
    NoChange,
    Waiting,
}

/// A new row for an email (state and mission filled by the caller).
fn new_row(e: &Email, state: &str, now: u64) -> NewAppMail {
    NewAppMail {
        message_id: e.header.message_id.clone(),
        from_domain: e.header.from_domain(),
        subject: tracking::clip(&tracking::mask_contacts(&e.header.subject), tracking::MAX_SUBJECT),
        received_ms: e.header.date_ms,
        kind: "other".into(),
        cues: vec![],
        snippet: String::new(),
        by_claude: false,
        app_id: None,
        candidates: vec![],
        state: state.into(),
        from_status: None,
        to_status: None,
        at_ms: now,
    }
}

fn base_entry(e: &Email, row: &NewAppMail, id: i64, decision: &str, by: &str, reason: &str, now: u64) -> NewDecision {
    NewDecision {
        at_ms: now,
        message_id: row.message_id.clone(),
        app_mail_id: Some(id),
        decision: decision.into(),
        by: by.into(),
        label: None,
        sentiment: None,
        confidence: None,
        app_id: None,
        from_status: None,
        to_status: None,
        domain: row.from_domain.clone(),
        subject: row.subject.clone(),
        reason: reason.into(),
        evidence: if e.body.is_none() && e.row.is_some() { vec!["email no longer in Gmail".into()] } else { vec![] },
    }
}

/// Keep an email waiting for the agent (design D6): stored without a body, logged once per cause.
fn wait(st: &AppState, e: &Email, cause: Option<&str>, now: u64) -> ApiResult<()> {
    wait_tries(st, e, cause, e.row.as_ref().map_or(0, |r| r.agent_tries), now)
}

fn wait_tries(st: &AppState, e: &Email, cause: Option<&str>, tries: u32, now: u64) -> ApiResult<()> {
    let row = match &e.row {
        Some(r) => NewAppMail { from_domain: r.from_domain.clone(), subject: r.subject.clone(), received_ms: r.received_ms, ..new_row(e, "waiting", now) },
        None => new_row(e, "waiting", now),
    };
    st.store()
        .with(|s| {
            let id = s.app_mail().put(&row)?;
            s.app_mail().set_agent(id, None, tries, cause)?;
            let d = NewDecision { evidence: vec![], ..base_entry(e, &row, id, "waiting", "system", &waiting_reason(cause), now) };
            s.mail_decisions().log_waiting(&d)?;
            Ok(())
        })
        .map_err(internal)
}

/// Skip an email before the agent (the guard, or too large), keeping its domain and subject.
fn skip(st: &AppState, e: &Email, by: &str, reason: &str, now: u64) -> ApiResult<()> {
    let row = new_row(e, "skipped", now);
    st.store()
        .with(|s| {
            let id = s.app_mail().put(&row)?;
            s.app_mail().set_ai(id, &AiNote { state: "none", app_id: None, confidence: None, reason: tracking::clip(reason, 200) })?;
            s.app_mail().set_agent(id, None, 0, None)?;
            s.mail_decisions().insert(&base_entry(e, &row, id, "skipped", by, reason, now))?;
            Ok(())
        })
        .map_err(internal)
}

/// Guard, read and settle one email (design D3), and act on it.
async fn read_one_email(st: &AppState, facts: &[MissionFacts], e: &Email, budget: &mut Budget, now: u64) -> ApiResult<Outcome> {
    let body = e.body.clone().unwrap_or_default();
    let missing = e.body.is_none();
    let email = if missing {
        MatchEmail::from_stored(&e.header.from_domain(), &e.header.subject, "")
    } else {
        MatchEmail::from_mail(&AppMail { header: e.header.clone(), body: body.clone() })
    };
    if let Some(reason) = flow::guard(&email) {
        skip(st, e, "guard", &reason, now)?;
        return Ok(Outcome::Skipped);
    }
    if let Some(cause) = budget.stopped {
        wait(st, e, Some(cause), now)?;
        return Ok(Outcome::Waiting);
    }
    let Some(p) = budget.provider.clone() else {
        wait(st, e, Some("ai_off"), now)?;
        return Ok(Outcome::Waiting);
    };
    let date_ms = e.header.date_ms;
    let cands = ai_match::candidates(&email, date_ms, facts);
    let domain = e.header.from_domain();
    let aliases = if domain.is_empty() { vec![] } else { st.store().with(|s| s.app_mail().aliases_for(&domain)).map_err(internal)? };
    let hints = alias_hints(&domain, &aliases, facts);
    let req = Request::new(Purpose::MailAgent, ai_match::SYSTEM, vec![ChatMsg { role: "user".into(), content: ai_match::prompt_with_hints(&email, &cands, &hints) }], ai_match::schema());
    let got = tokio::task::spawn_blocking(move || p.complete(&req)).await.map_err(internal)?;
    let raw = match got {
        Ok(v) => {
            budget.failures_in_a_row = 0;
            v
        }
        Err(err) => {
            // A transport failure: the email waits, no try is counted.
            let cause = cause_of(&format!("{err:#}"));
            budget.failures_in_a_row += 1;
            if budget.failures_in_a_row >= ai_match::MAX_FAILURES_IN_A_ROW {
                budget.stopped = Some(cause);
            }
            wait(st, e, Some(cause), now)?;
            return Ok(Outcome::Waiting);
        }
    };
    let Some(a) = flow::read(&raw, &email, date_ms, &cands) else {
        let tries = e.row.as_ref().map_or(0, |r| r.agent_tries) + 1;
        if tries < ai_match::MAX_INVALID {
            wait_tries(st, e, None, tries, now)?;
            return Ok(Outcome::Waiting);
        }
        let mut row = new_row(e, "unmatched", now);
        row.cues = if missing { vec![] } else { tracking::evidence(&e.header.subject, &body) };
        row.snippet = if missing { String::new() } else { tracking::snippet(&body, &row.cues) };
        let reason = format!("needs you: the agent's answer was not valid {} times", ai_match::MAX_INVALID);
        st.store()
            .with(|s| {
                let id = s.app_mail().put(&row)?;
                s.app_mail().set_dates(id, &dates::extract(&e.header.subject, &body, date_ms, MailKind::Other))?;
                s.app_mail().set_ai(id, &AiNote { state: "failed", app_id: None, confidence: None, reason: tracking::clip(&reason, 200) })?;
                s.app_mail().set_agent(id, None, tries, None)?;
                s.mail_decisions().insert(&NewDecision { evidence: row.cues.clone(), ..base_entry(e, &row, id, "needs_you", "system", &reason, now) })?;
                Ok(())
            })
            .map_err(internal)?;
        return Ok(Outcome::NeedsYou);
    };
    let unverified = e.header.auth_ok == Some(false);
    let decided = flow::settle(&a, &email, date_ms, &cands, budget.threshold, unverified);
    // No longer in Gmail: its List-Id and DMARC verdict are gone, so it never moves on its own.
    let decided = if missing { flow::body_missing(decided) } else { decided };
    let o = os(st)?;
    let _items = o.tracking_items.lock().await;
    settle_and_act(st, e, &email, &body, &a, decided, unverified, now)
}

/// Store and log a settled answer; a move is checked again against the live mission and applied.
#[allow(clippy::too_many_arguments)]
fn settle_and_act(st: &AppState, e: &Email, email: &MatchEmail, body: &str, a: &Answer, decided: Decided, unverified: bool, now: u64) -> ApiResult<Outcome> {
    let missing = e.body.is_none();
    let mut row = new_row(e, "info", now);
    row.kind = a.label.as_str().into();
    row.by_claude = true;
    let job = !matches!(decided, Decided::Skipped { .. });
    if job {
        row.cues = if missing { vec![] } else { tracking::evidence(&e.header.subject, body) };
        if unverified {
            row.cues.push("sender not verified".into());
        }
        row.snippet = if missing { String::new() } else { tracking::snippet(body, &row.cues) };
    }
    let mut note = AiNote { state: "none", app_id: None, confidence: Some(a.confidence), reason: a.reason.clone() };
    let mut names: Option<(String, String)> = None;
    let (decision, reason, outcome) = match decided {
        Decided::Skipped { reason } => {
            row.state = "skipped".into();
            ("skipped", reason, Outcome::Skipped)
        }
        Decided::NoChange { app_id, reason } => {
            row.app_id = app_id;
            row.state = "info".into();
            ("no_change", reason, Outcome::NoChange)
        }
        Decided::NeedsYou { suggest, reason } => {
            row.state = "unmatched".into();
            if let Some(id) = &suggest {
                note.state = "suggested";
                note.app_id = Some(id.clone());
            }
            names = Some(ai_match::named_in_email(a, email));
            ("needs_you", reason, Outcome::NeedsYou)
        }
        Decided::Moved { app_id, .. } => match st.application(&app_id) {
            None => {
                row.state = "unmatched".into();
                ("needs_you", "needs you: that mission is gone".to_string(), Outcome::NeedsYou)
            }
            // Checked again against the live mission (review 5.2): the user may have moved it while
            // the agent read; their own change since wins.
            Some(app) => match flow::recheck(Decided::Moved { app_id: app.id.clone(), from: app.status, to: app.status }, a.label, &MissionFacts::from_app(&app, &[]), e.header.date_ms) {
                Decided::Moved { to, .. } => {
                    let label = MailKind::label(a.label);
                    let note_text = event_note(&format!("Agent {}%", pct(Some(a.confidence))), app.status, to, label, &row.subject, row.received_ms);
                    move_mission(st, &app, to, &note_text, &audit_line(&format!("Agent {}%, ", pct(Some(a.confidence))), &app.job, app.status, to, &row.subject, row.received_ms))?;
                    row.app_id = Some(app.id.clone());
                    row.state = "moved".into();
                    row.from_status = Some(app.status.as_str().into());
                    row.to_status = Some(to.as_str().into());
                    note.state = "attached";
                    note.app_id = Some(app.id.clone());
                    (
                        "moved",
                        if a.reason.is_empty() { format!("moved: {} to {}", app.status.as_str(), to.as_str()) } else { a.reason.clone() },
                        Outcome::Moved,
                    )
                }
                Decided::NoChange { reason, .. } => {
                    row.app_id = Some(app.id.clone());
                    row.state = "info".into();
                    ("no_change", reason, Outcome::NoChange)
                }
                _ => {
                    row.app_id = Some(app.id.clone());
                    row.state = "info".into();
                    ("no_change", format!("no change: already in {}", app.status.as_str()), Outcome::NoChange)
                }
            },
        },
    };
    // Read now, while the body is at hand: it is never stored.
    let named = if job { dates::extract(&e.header.subject, body, e.header.date_ms, a.label) } else { vec![] };
    let log_app = match decision {
        "needs_you" => note.app_id.clone(),
        _ => row.app_id.clone(),
    };
    st.store()
        .with(|s| {
            let id = s.app_mail().put(&row)?;
            s.app_mail().set_dates(id, &named)?;
            s.app_mail().set_ai(id, &note)?;
            if let Some((company, title)) = &names {
                s.app_mail().set_ai_names(id, company, title)?;
            }
            s.app_mail().set_agent(id, Some(a.sentiment.as_str()), e.row.as_ref().map_or(0, |r| r.agent_tries), None)?;
            let base = base_entry(e, &row, id, decision, "agent", &reason, now);
            let mut evidence = base.evidence.clone();
            evidence.extend(row.cues.iter().cloned());
            s.mail_decisions().insert(&NewDecision {
                label: Some(ai_match::label_str(a.label).into()),
                sentiment: Some(a.sentiment.as_str().into()),
                confidence: Some(a.confidence),
                app_id: log_app,
                from_status: row.from_status.clone(),
                to_status: row.to_status.clone(),
                evidence,
                ..base
            })?;
            Ok(())
        })
        .map_err(internal)?;
    Ok(outcome)
}

/// "applied -> rejected · Agent 93% · Rejection · <subject> · 2026-12-09".
fn event_note(who: &str, from: Status, to: Status, label: &str, subject: &str, date_ms: u64) -> String {
    format!("{} -> {} · {who} · {label} · {} · {}", from.as_str(), to.as_str(), tracking::clip(subject, 120), tracking::ymd(date_ms))
}

/// "From Gmail: <job> generated -> applied (<subject>, <date>)" without any address.
fn audit_line(what: &str, job: &str, from: Status, to: Status, subject: &str, date_ms: u64) -> String {
    let line = format!("From Gmail: {what}{} {} -> {} ({}, {})", tracking::clip(job, 60), from.as_str(), to.as_str(), tracking::clip(subject, 80), tracking::ymd(date_ms));
    line.split_whitespace().filter(|w| !w.contains('@')).collect::<Vec<_>>().join(" ")
}

/// Move a mission from an email and audit it.
fn move_mission(st: &AppState, app: &Application, to: Status, note: &str, audit: &str) -> ApiResult<()> {
    st.tracker().set_status_from_gmail(&app.id, to, note).map_err(internal)?;
    crate::privacy_api::audit_after(st, AuditKind::Status, audit, Some(&app.id));
    Ok(())
}

// ------------------------------------------------------------------ actions

fn status_of(s: Option<&str>) -> Option<Status> {
    s.and_then(|s| Status::from_str(s).ok())
}

fn save(st: &AppState, r: &AppMailRow) -> ApiResult<()> {
    st.store().with(|s| s.app_mail().save(r, now_ms())).map_err(internal)
}

/// Undo restores the previous status while the mission is still where the email put it; the email
/// is then ignored for good (or, after the user's Add to mission, needs the user again). A status
/// the user changed since stays. Each Undo is logged as `undone` by you.
async fn undo(State(st): State<AppState>, Path(id): Path<String>, body: Option<Json<UndoReq>>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    // One change at a time: two quick clicks (the bell and Inbox) never race.
    let _items = o.tracking_items.lock().await;
    let id = parse_item(&id)?;
    let req = body.map(|b| b.0).unwrap_or_default();
    let mut r = one(&st, id)?;
    // A stale page (review 5.2): the Undo the user clicked is for the move they saw, never a newer one.
    if req.expect.is_some_and(|e| e != r.updated_ms) {
        return Err(ApiError(StatusCode::CONFLICT, "This email changed since you saw it; nothing was undone. Look again.".into()));
    }
    if let Some(entry_id) = req.entry {
        let e = st.store().with(|s| s.mail_decisions().get(entry_id)).map_err(internal)?;
        let current = e.is_some_and(|e| e.app_mail_id == Some(r.id) && e.decision == "moved" && e.app_id == r.app_id && e.to_status == r.to_status);
        if !current {
            return Err(ApiError(StatusCode::CONFLICT, "That move is not this email's latest; nothing was undone. Look again.".into()));
        }
    }
    // The user's Add to mission that moved nothing goes straight back to Needs you.
    if r.assigned && matches!(r.state.as_str(), "suggested" | "info") {
        let before = r.clone();
        back_to_needs_you(&st, &mut r)?;
        log(&st, &entry(&before, "undone", "you", "undone by you: back to Needs you"))?;
        log(&st, &entry(&r, "needs_you", "you", NEEDS_YOU_AGAIN))?;
        return answer(&st, id);
    }
    if !matches!(r.state.as_str(), "moved" | "confirmed") {
        return Err(ApiError(StatusCode::CONFLICT, "Nothing to undo for this email.".into()));
    }
    let (Some(from), Some(to)) = (status_of(r.from_status.as_deref()), status_of(r.to_status.as_deref())) else {
        return Err(ApiError(StatusCode::CONFLICT, "Nothing to undo for this email.".into()));
    };
    let app = r.app_id.as_deref().and_then(|a| st.application(a)).ok_or_else(|| ApiError(StatusCode::CONFLICT, "That mission is gone.".into()))?;
    if app.status != to {
        r.read_ms = r.read_ms.or(Some(now_ms()));
        r.state = "superseded".into();
        save(&st, &r)?;
        return Err(ApiError(StatusCode::CONFLICT, format!("You changed this mission since (it is {} now): your choice stays.", app.status.as_str())));
    }
    let label = MailKind::parse(&r.kind).unwrap_or(MailKind::Other).label();
    // "undone · rejected -> applied · You · …": the leading "undone" clears the card's From Gmail tag.
    let note = format!("undone · {}", event_note("You", to, from, label, &r.subject, r.received_ms));
    move_mission(&st, &app, from, &note, &audit_line("undone, ", &app.job, to, from, &r.subject, r.received_ms))?;
    let undone = AppMailRow { from_status: Some(to.as_str().into()), to_status: Some(from.as_str().into()), ..r.clone() };
    if r.assigned {
        r.read_ms = r.read_ms.or(Some(now_ms()));
        back_to_needs_you(&st, &mut r)?;
        log(&st, &entry(&undone, "undone", "you", &format!("undone by you: back to {} and Needs you", from.as_str())))?;
        log(&st, &entry(&r, "needs_you", "you", NEEDS_YOU_AGAIN))?;
        return answer(&st, id);
    }
    // An unread move stays in the bell, saying Undone, until Mark read (the hud spec).
    r.state = "undone".into();
    save(&st, &r)?;
    log(&st, &entry(&undone, "undone", "you", &format!("undone by you: back to {}", from.as_str())))?;
    answer(&st, id)
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct UndoReq {
    /// The item's `updated_ms` the user saw (a log entry's `version`).
    #[serde(default)]
    expect: Option<u64>,
    /// The log entry whose Undo was clicked: it must still be the email's move.
    #[serde(default)]
    entry: Option<i64>,
}

/// The log line that lists an email under Needs you again once its Add to mission is undone.
const NEEDS_YOU_AGAIN: &str = "needs you again: your Add to mission was undone";

/// An Add to mission taken back (gmail-ack-flow): the email needs the user again, its alias is
/// forgotten.
fn back_to_needs_you(st: &AppState, r: &mut AppMailRow) -> ApiResult<()> {
    if let Some(app_id) = r.app_id.clone() {
        st.store().with(|s| s.app_mail().forget_alias(&r.from_domain, &app_id)).map_err(internal)?;
    }
    r.state = "unmatched".into();
    r.app_id = None;
    r.from_status = None;
    r.to_status = None;
    save(st, r)?;
    st.store().with(|s| s.app_mail().set_assigned(r.id, false)).map_err(internal)
}

/// The alias table's company key of a mission: its squashed company, else its id.
fn alias_key(st: &AppState, app_id: &str) -> String {
    let company = st.application(app_id).and_then(|a| MissionFacts::from_app(&a, &[]).company).map(|c| tracking::squash(&c)).filter(|c| !c.is_empty());
    company.unwrap_or_else(|| app_id.to_string()).chars().take(120).collect()
}

#[derive(Deserialize, Default)]
struct ConfirmReq {
    /// The item's `updated_ms` the user (or an assistant card) saw.
    #[serde(default)]
    expect: Option<u64>,
}

/// The one click on a legacy suggestion (a row from before gmail-agent-pipeline): move it forward.
async fn confirm(State(st): State<AppState>, Path(id): Path<String>, body: Option<Json<ConfirmReq>>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    // One change at a time: two quick clicks (the bell and Inbox) never race.
    let _items = o.tracking_items.lock().await;
    let id = parse_item(&id)?;
    let req = body.map(|b| b.0).unwrap_or_default();
    let mut r = one(&st, id)?;
    if req.expect.is_some_and(|e| e != r.updated_ms) {
        return Err(ApiError(StatusCode::CONFLICT, "This email changed since you saw it; nothing moved. Look again.".into()));
    }
    if r.state != "suggested" {
        return Err(ApiError(StatusCode::CONFLICT, "This email has no move waiting.".into()));
    }
    let to = status_of(r.to_status.as_deref()).ok_or_else(|| ApiError(StatusCode::CONFLICT, "This email has no move waiting.".into()))?;
    let app = r.app_id.as_deref().and_then(|a| st.application(a)).ok_or_else(|| ApiError(StatusCode::CONFLICT, "That mission is gone.".into()))?;
    r.read_ms = r.read_ms.or(Some(now_ms()));
    if !tracking::may_confirm(to, app.status) {
        r.state = "superseded".into();
        save(&st, &r)?;
        return Err(ApiError(StatusCode::CONFLICT, format!("The mission is {} now; nothing moved (moves only go forward).", app.status.as_str())));
    }
    let label = MailKind::parse(&r.kind).unwrap_or(MailKind::Other).label();
    let note = event_note("You", app.status, to, label, &r.subject, r.received_ms);
    move_mission(&st, &app, to, &note, &audit_line("confirmed, ", &app.job, app.status, to, &r.subject, r.received_ms))?;
    r.state = "confirmed".into();
    r.from_status = Some(app.status.as_str().into());
    save(&st, &r)?;
    log(&st, &entry(&r, "moved", "you", &format!("moved by you: {} to {}", app.status.as_str(), to.as_str())))?;
    answer(&st, id)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AssignReq {
    app_id: String,
    /// What the email is, the user's own label (gmail-ack-flow): ack, interview, assessment,
    /// rejection, offer or other ("just info").
    #[serde(default)]
    kind: Option<String>,
    /// The item's `updated_ms` the user (or an assistant card) saw.
    #[serde(default)]
    expect: Option<u64>,
}

/// Add to mission (gmail-agent-pipeline): the user's mission and label, applied at once as a
/// forward-only move with Undo (rejections and offers included); "just info" moves nothing.
async fn assign(State(st): State<AppState>, Path(id): Path<String>, Json(req): Json<AssignReq>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    // One change at a time: two quick clicks (the bell and Inbox) never race.
    let _items = o.tracking_items.lock().await;
    let id = parse_item(&id)?;
    check_id(&req.app_id)?;
    let label = match req.kind.as_deref() {
        None => None,
        Some(k) => Some(MailKind::parse(k).ok_or_else(|| bad("unknown label: use ack, interview, assessment, rejection, offer or other"))?),
    };
    let mut r = one(&st, id)?;
    if req.expect.is_some_and(|e| e != r.updated_ms) {
        return Err(ApiError(StatusCode::CONFLICT, "This email changed since you saw it; nothing was added. Look again.".into()));
    }
    if r.state != "unmatched" {
        return Err(ApiError(StatusCode::CONFLICT, "This email is matched already.".into()));
    }
    let app = st.application(&req.app_id).ok_or_else(not_found)?;
    if app.status == Status::Archived {
        return Err(ApiError(StatusCode::CONFLICT, "That mission is archived; archived missions are never changed.".into()));
    }
    let kind = label.unwrap_or_else(|| MailKind::parse(&r.kind).unwrap_or(MailKind::Other));
    r.kind = kind.as_str().into();
    r.app_id = Some(app.id.clone());
    r.candidates = vec![];
    r.read_ms = r.read_ms.or(Some(now_ms()));
    let reason = match decide(kind, app.status) {
        Decision::Move(to) => {
            let note = event_note("You", app.status, to, kind.label(), &r.subject, r.received_ms);
            move_mission(&st, &app, to, &note, &audit_line("added by you, ", &app.job, app.status, to, &r.subject, r.received_ms))?;
            r.state = "moved".into();
            r.from_status = Some(app.status.as_str().into());
            r.to_status = Some(to.as_str().into());
            format!("moved by you: {} to {}", app.status.as_str(), to.as_str())
        }
        Decision::Nothing => {
            r.state = "info".into();
            r.from_status = None;
            r.to_status = None;
            format!("no change: added by you; already in {}", app.status.as_str())
        }
    };
    save(&st, &r)?;
    st.store().with(|s| s.app_mail().set_assigned(r.id, true)).map_err(internal)?;
    let decision = if r.state == "moved" { "moved" } else { "no_change" };
    log(&st, &entry(&r, decision, "you", &reason))?;
    // Remember the choice (design D8) as a hint for the agent: the sender domain and the mission's
    // company, never an address.
    if flow::alias_domain_ok(&r.from_domain) {
        let a = MailAlias { from_domain: r.from_domain.clone(), company_key: alias_key(&st, &app.id), app_id: app.id.clone(), kind: kind.as_str().into(), created_ms: now_ms() };
        st.store().with(|s| s.app_mail().record_alias(&a)).map_err(internal)?;
    }
    answer(&st, id)
}

/// Not a job email (gmail-ack-flow): an email waiting for the user, or one it was tied to, is
/// skipped; its sender domain, subject and the agent's reason stay for the skipped list.
async fn not_job(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    let _items = o.tracking_items.lock().await;
    let id = parse_item(&id)?;
    let mut r = one(&st, id)?;
    if !matches!(r.state.as_str(), "suggested" | "unmatched" | "info") {
        return Err(ApiError(StatusCode::CONFLICT, "Only an email that waits for you, or one that moved nothing, can be marked not a job email.".into()));
    }
    r.state = "skipped".into();
    r.read_ms = r.read_ms.or(Some(now_ms()));
    save(&st, &r)?;
    // Decided: never read again by the 30-day agent read.
    let note = AiNote { state: "none", app_id: None, confidence: r.ai_confidence, reason: r.ai_reason.clone() };
    st.store()
        .with(|s| {
            s.app_mail().strip_evidence(id)?;
            s.app_mail().set_ai(id, &note)
        })
        .map_err(internal)?;
    log(&st, &NewDecision { evidence: vec![], app_id: None, ..entry(&r, "skipped", "you", "not a job email, said you") })?;
    let unread = st.store().with(|s| s.app_mail().unread()).map_err(internal)?;
    Ok(Json(json!({ "ok": true, "unread": unread })))
}

async fn dismiss(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    // One change at a time: two quick clicks (the bell and Inbox) never race.
    let _items = o.tracking_items.lock().await;
    let id = parse_item(&id)?;
    let mut r = one(&st, id)?;
    if !matches!(r.state.as_str(), "suggested" | "unmatched" | "info") {
        return Err(ApiError(StatusCode::CONFLICT, "Only a suggestion or an unmatched email can be dismissed.".into()));
    }
    r.state = "dismissed".into();
    r.read_ms = r.read_ms.or(Some(now_ms()));
    save(&st, &r)?;
    log(&st, &entry(&r, "skipped", "you", "ignored by you"))?;
    answer(&st, id)
}

async fn read_one(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    os(&st)?;
    let id = parse_item(&id)?;
    let (found, unread) = st.store().with(|s| Ok((s.app_mail().mark_read(id, now_ms())?, s.app_mail().unread()?))).map_err(internal)?;
    if !found {
        return Err(not_found());
    }
    Ok(Json(json!({ "ok": true, "unread": unread })))
}

async fn read_all(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    os(&st)?;
    let unread = st.store().with(|s| {
        s.app_mail().mark_all_read(now_ms())?;
        s.app_mail().unread()
    });
    Ok(Json(json!({ "ok": true, "unread": unread.map_err(internal)? })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TestPushReq {
    raw: String,
    #[serde(default)]
    pad_bytes: usize,
}

/// RESUME_FAKE_MAIL=1 only: drop a raw message into the fake inbox (E2E), padded to test the cap.
async fn test_push(Json(req): Json<TestPushReq>) -> ApiResult<StatusCode> {
    let fake = FAKE_INBOX.get().ok_or_else(not_found)?;
    let mut raw = req.raw.replace("\r\n", "\n").into_bytes();
    if req.pad_bytes > 0 {
        raw.push(b'\n');
        raw.extend(std::iter::repeat_n(b'x', req.pad_bytes.min(MAX_TEST_PAD)));
        raw.push(b'\n');
    }
    fake.push_raw(raw);
    Ok(StatusCode::NO_CONTENT)
}
