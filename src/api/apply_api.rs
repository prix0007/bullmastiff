//! Auto-apply routes (add-auto-apply D26, D27): availability per mission, the copy-ready details,
//! the one session's lifecycle (start, read, events, overrides, re-check, submit, cancel, focus,
//! mark as applied), the attempts history with its confirmation screenshots, and the
//! application defaults.
//!
//! Error bodies are `{error, code, ...extra}`. Every write is behind the first-run gate and is
//! refused under the tutorial header by the existing middleware. Handlers that wait on the
//! session runner run on the blocking pool.

use crate::apply::defaults::{ApplyDefaults, FillAll, FILL_ALL_KEY};
use crate::apply::fields::{self, CoverState, FieldKey, FieldSource, ResolveCtx};
use crate::apply::session::{listing_for, resume_in, ApplyError, ApplyEvent, ApplyState, OverridesRequest, Snapshot};
use crate::apply::state::St;
use crate::store::audit::AuditKind;
use crate::server::AppState;
use crate::store::apply::{valid_attempt_id, AttemptRow};
use crate::tracker::{valid_id, Application};
use axum::body::{Body, Bytes};
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::Stream;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/apply/missions", get(missions))
        .route("/api/apply/browser", get(get_browser).put(put_browser))
        .route("/api/apply/browser/test", post(test_browser))
        .route("/api/apply/browser/permission", post(open_permission))
        .route("/api/apply/browser/profile", axum::routing::delete(delete_browser_profile))
        .route("/api/apply/current", get(current))
        .route("/api/apply/defaults", get(get_defaults).put(put_defaults))
        .route("/api/apply/fill-all", get(get_fill_all).put(put_fill_all))
        .route("/api/apply/attempts", get(attempts))
        .route("/api/apply/attempts/{attempt_id}/screenshot", get(screenshot))
        .route("/api/apply/sessions/{sid}", get(session))
        .route("/api/apply/sessions/{sid}/events", get(events))
        .route("/api/apply/sessions/{sid}/fill-overrides", post(fill_overrides))
        .route("/api/apply/sessions/{sid}/rescan", post(rescan))
        .route("/api/apply/sessions/{sid}/submit", post(submit))
        .route("/api/apply/sessions/{sid}/cancel", post(cancel))
        .route("/api/apply/sessions/{sid}/focus", post(focus))
        .route("/api/apply/sessions/{sid}/mark-applied", post(mark_applied))
        .route("/api/apply/{app_id}/details", get(details))
        .route("/api/apply/{app_id}/start", post(start))
}

// ------------------------------------------------------------------ errors

pub(crate) struct ApiErr(ApplyError);

impl From<ApplyError> for ApiErr {
    fn from(e: ApplyError) -> Self {
        ApiErr(e)
    }
}

impl IntoResponse for ApiErr {
    fn into_response(self) -> Response {
        let mut body = Map::new();
        body.insert("error".into(), json!(self.0.message));
        body.insert("code".into(), json!(self.0.code));
        for (k, v) in self.0.extra {
            body.insert(k, v);
        }
        let status = StatusCode::from_u16(self.0.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        (status, Json(Value::Object(body))).into_response()
    }
}

type R<T> = Result<T, ApiErr>;

fn e(status: u16, code: &'static str, msg: &str) -> ApiErr {
    ApiErr(ApplyError::new(status, code, msg))
}

fn bad_id() -> ApiErr {
    e(400, "bad_id", "That id isn't valid.")
}

fn bad_request() -> ApiErr {
    e(400, "bad_request", "The request body isn't valid JSON for this route.")
}

fn internal(x: impl std::fmt::Display) -> ApiErr {
    let _ = x;
    e(500, "internal", "Something went wrong. Try again.")
}

fn ap(st: &AppState) -> R<Arc<ApplyState>> {
    st.apply().ok_or_else(|| e(404, "not_found", "Auto-apply is not enabled."))
}

fn check_sid(sid: &str) -> R<()> {
    if valid_attempt_id(sid) {
        Ok(())
    } else {
        Err(bad_id())
    }
}

fn check_app(id: &str) -> R<()> {
    if valid_id(id) {
        Ok(())
    } else {
        Err(bad_id())
    }
}

/// A body that must be exactly `{}` (or empty).
fn empty_body(body: &Bytes) -> R<()> {
    if body.iter().all(u8::is_ascii_whitespace) {
        return Ok(());
    }
    match serde_json::from_slice::<Value>(body) {
        Ok(Value::Object(m)) if m.is_empty() => Ok(()),
        _ => Err(bad_request()),
    }
}

/// Run a blocking session call on the blocking pool.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, ApplyError> + Send + 'static) -> R<T> {
    tokio::task::spawn_blocking(f).await.map_err(internal)?.map_err(ApiErr)
}

fn app_of(st: &AppState, id: &str) -> R<Application> {
    st.application(id).ok_or_else(|| e(404, "not_found", "That mission doesn't exist any more."))
}

// ------------------------------------------------------------------ #1 missions

#[derive(Serialize)]
struct LastAttempt {
    attempt_id: String,
    state: String,
    started_ms: u64,
    submitted_ms: Option<u64>,
}

#[derive(Serialize)]
struct MissionApply {
    app_id: String,
    job: String,
    company: String,
    supported: bool,
    reason: Option<&'static str>,
    ats: Option<String>,
    ats_label: Option<String>,
    listing_url: Option<String>,
    target_host: Option<String>,
    employer: Option<String>,
    last_attempt: Option<LastAttempt>,
    /// D32: the app clicked submit before, or the user sent it in Brave: start asks first.
    maybe_applied: Option<MaybeApplied>,
}

#[derive(Serialize)]
struct MaybeApplied {
    at_ms: u64,
    by: &'static str,
}

async fn missions(State(st): State<AppState>) -> R<Json<Value>> {
    let a = ap(&st)?;
    let apps = st.tracker().list().to_vec();
    let store = st.store().clone();
    let detect = a.config().detect.clone();
    // Detection can ask Spotlight (seconds on a cold index): off the async runtime.
    let (picker, a3) = (st.browsers(), a.clone());
    let (browser, browser_name) = tokio::task::spawn_blocking(move || (a3.browser(), picker.and_then(|p| p.selected()).map(|s| s.name))).await.map_err(internal)?;
    let active = a.active_id();
    let a2 = a.clone();
    let list = tokio::task::spawn_blocking(move || {
        apps.iter()
            .map(|app| {
                let listing = listing_for(app, &detect);
                let source_url = app.report.source.as_ref().map(|s| s.url.clone()).filter(|u| url::Url::parse(u).is_ok_and(|p| matches!(p.scheme(), "http" | "https")));
                let last = store.with(|s| s.apply_attempts().list_for_app(&app.id)).ok().and_then(|v| v.into_iter().next());
                let (company, ok) = match &listing {
                    Ok(l) => (crate::apply::session::company_of(app, &l.employer), Some(l)),
                    Err(_) => (crate::store::missions::draft_role_company(Some(app), None, None).1.unwrap_or_else(|| "this company".into()), None),
                };
                MissionApply {
                    app_id: app.id.clone(),
                    job: app.job.clone(),
                    company,
                    supported: ok.is_some(),
                    reason: listing.as_ref().err().copied(),
                    ats: ok.map(|l| l.ats.as_str().to_string()),
                    ats_label: ok.map(|l| l.ats.label().to_string()),
                    listing_url: source_url,
                    target_host: ok.map(|l| l.target_host.clone()),
                    employer: ok.map(|l| l.employer.clone()),
                    last_attempt: last.map(|a| LastAttempt { attempt_id: a.id, state: a.state, started_ms: a.started_ms, submitted_ms: a.submitted_ms }),
                    maybe_applied: a2.maybe_applied(&app.id).map(|(at_ms, by)| MaybeApplied { at_ms, by }),
                }
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(internal)?;
    Ok(Json(json!({
        "browser": { "available": browser.is_ok(), "reason": browser.err(), "name": browser_name },
        "active_session_id": active,
        "missions": list,
    })))
}

// ------------------------------------------------------------------ #2 details

#[derive(Serialize)]
struct Row {
    key: String,
    label: String,
    value: String,
    source: FieldSource,
    copyable: bool,
    note: Option<String>,
}

async fn details(State(st): State<AppState>, Path(app_id): Path<String>) -> R<Json<Value>> {
    check_app(&app_id)?;
    let a = ap(&st)?;
    let app = app_of(&st, &app_id)?;
    let store = st.store().clone();
    let doc = tokio::task::spawn_blocking(move || -> Result<Value, ApplyError> {
        let cfg = a.config();
        let (profile, lex) = cfg.paths.load().map_err(|_| ApplyError::new(500, "internal", "Your profile couldn't be read."))?;
        let defaults = store.with(ApplyDefaults::load).unwrap_or_default();
        let docs = store.with(|s| fields::load_docs(s, &app.id, &|_: &str| anyhow::bail!("not needed"))).unwrap_or_default();
        let (role, company) = crate::store::missions::draft_role_company(Some(&app), None, None);
        let input = crate::generate::document::GenInput { jd: app.job.clone(), company: company.clone(), role, questions: vec![] };
        let resume = resume_in(&app, &cfg.out_dir).unwrap_or_else(|| app.pdf.clone());
        let ctx = ResolveCtx::new(&profile, &lex, &input, &defaults, &resume, &docs);
        let mut rows = vec![];
        let labels = [
            (FieldKey::FullName, "Name"),
            (FieldKey::FirstName, "First name"),
            (FieldKey::LastName, "Last name"),
            (FieldKey::Email, "Email"),
            (FieldKey::Phone, "Phone"),
            (FieldKey::Location, "Location"),
            (FieldKey::CurrentCompany, "Current company"),
            (FieldKey::CurrentTitle, "Current title"),
            (FieldKey::Linkedin, "LinkedIn"),
            (FieldKey::Github, "GitHub"),
            (FieldKey::X, "X"),
            (FieldKey::Portfolio, "Website"),
            (FieldKey::OtherLink, "Other link"),
        ];
        for (k, label) in labels {
            if let Some(v) = fields::profile_value(k, &ctx) {
                rows.push(Row { key: k.as_str().into(), label: label.into(), value: v, source: FieldSource::Profile, copyable: true, note: None });
            }
        }
        let yn = |b: bool| if b { "Yes" } else { "No" }.to_string();
        let pref = [
            (FieldKey::WorkAuthorized, "Authorised to work where the job is", defaults.work_authorized.map(yn)),
            (FieldKey::NeedsSponsorship, "Needs visa sponsorship", defaults.needs_sponsorship.map(yn)),
            (FieldKey::NoticePeriod, "Notice period", defaults.notice_period.clone()),
            (FieldKey::SalaryExpectation, "Salary expectation", defaults.salary_expectation.clone()),
        ];
        for (k, label, v) in pref {
            if let Some(v) = v {
                rows.push(Row { key: k.as_str().into(), label: label.into(), value: v, source: FieldSource::Preference, copyable: true, note: None });
            }
        }
        let (cover_status, cover_id, cover_text) = match &docs.cover {
            CoverState::Approved { id, text, .. } => {
                rows.push(Row { key: "cover_letter_text".into(), label: "Cover letter".into(), value: text.clone(), source: FieldSource::CoverLetter, copyable: true, note: None });
                ("approved", Some(id.clone()), Some(text.clone()))
            }
            CoverState::Draft { id, .. } => {
                rows.push(Row { key: "cover_letter_text".into(), label: "Cover letter".into(), value: String::new(), source: FieldSource::NeedsYou, copyable: false, note: Some("Draft: approve it in Generate first.".into()) });
                ("draft", Some(id.clone()), None)
            }
            CoverState::None => ("none", None, None),
        };
        if let Some(ans) = &docs.answers {
            for (q, a) in &ans.blocks {
                if !a.trim().is_empty() && a.trim() != crate::generate::answers::NOT_IN_PROFILE {
                    rows.push(Row { key: "answer".into(), label: q.clone(), value: a.clone(), source: FieldSource::ApprovedAnswer, copyable: true, note: None });
                }
            }
        }
        let file = app.pdf.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        Ok(json!({
            "app_id": app.id,
            "job": app.job,
            "company": company.unwrap_or_else(|| "this company".into()),
            "listing_url": app.report.source.as_ref().map(|s| s.url.clone()),
            "rows": rows,
            "resume": { "file": file, "download_url": format!("/download/{}", app.id) },
            "cover_letter": {
                "status": cover_status,
                "doc_id": cover_id,
                "text": cover_text,
                "pdf_url": if cover_status == "approved" { cover_id.as_ref().map(|i| format!("/pdf/doc/{i}")) } else { None },
            },
        }))
    })
    .await
    .map_err(internal)?
    .map_err(ApiErr)?;
    Ok(Json(doc))
}

// ------------------------------------------------------------------ #3-#11 and mark-applied

/// `{}`, or `{"confirm": true}` after the D32 warning ("Apply again anyway").
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct StartReq {
    #[serde(default)]
    confirm: bool,
}

async fn start(State(st): State<AppState>, Path(app_id): Path<String>, body: Bytes) -> R<(StatusCode, Json<Snapshot>)> {
    check_app(&app_id)?;
    let req: StartReq = if body.iter().all(u8::is_ascii_whitespace) {
        StartReq::default()
    } else {
        // An object only: serde would also read `[true]` as `{"confirm": true}`.
        match serde_json::from_slice::<Value>(&body) {
            Ok(v @ Value::Object(_)) => serde_json::from_value(v).map_err(|_| bad_request())?,
            _ => return Err(bad_request()),
        }
    };
    let a = ap(&st)?;
    let app = app_of(&st, &app_id)?;
    // apply-agent A3: the connected Claude provider (the assistant's), if any, reads the fields the
    // deterministic pass couldn't. A Claude-filled form still waits for the user's Submit.
    let provider = st.ai_provider();
    let snap = blocking(move || a.start_with(&app, req.confirm, provider)).await?;
    Ok((StatusCode::ACCEPTED, Json(snap)))
}

async fn current(State(st): State<AppState>) -> R<Json<Value>> {
    let a = ap(&st)?;
    Ok(Json(json!({ "session": a.current() })))
}

async fn session(State(st): State<AppState>, Path(sid): Path<String>) -> R<Json<Snapshot>> {
    check_sid(&sid)?;
    Ok(Json(ap(&st)?.get(&sid)?))
}

async fn fill_overrides(State(st): State<AppState>, Path(sid): Path<String>, body: Bytes) -> R<Json<Snapshot>> {
    check_sid(&sid)?;
    let req: OverridesRequest = serde_json::from_slice(&body).map_err(|_| bad_request())?;
    let a = ap(&st)?;
    Ok(Json(blocking(move || a.overrides(&sid, &req)).await?))
}

async fn rescan(State(st): State<AppState>, Path(sid): Path<String>, body: Bytes) -> R<Json<Snapshot>> {
    check_sid(&sid)?;
    empty_body(&body)?;
    let a = ap(&st)?;
    Ok(Json(blocking(move || a.rescan(&sid)).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SubmitReq {
    review_rev: u64,
    #[serde(default)]
    confirm: bool,
}

async fn submit(State(st): State<AppState>, Path(sid): Path<String>, body: Bytes) -> R<(StatusCode, Json<Snapshot>)> {
    check_sid(&sid)?;
    let req: SubmitReq = serde_json::from_slice(&body).map_err(|_| bad_request())?;
    let a = ap(&st)?;
    let snap = blocking(move || a.submit(&sid, req.review_rev, req.confirm)).await?;
    Ok((StatusCode::ACCEPTED, Json(snap)))
}

async fn cancel(State(st): State<AppState>, Path(sid): Path<String>, body: Bytes) -> R<Json<Snapshot>> {
    check_sid(&sid)?;
    empty_body(&body)?;
    let a = ap(&st)?;
    Ok(Json(blocking(move || a.cancel(&sid)).await?))
}

async fn focus(State(st): State<AppState>, Path(sid): Path<String>, body: Bytes) -> R<Json<Value>> {
    check_sid(&sid)?;
    empty_body(&body)?;
    let a = ap(&st)?;
    blocking(move || a.focus(&sid)).await?;
    Ok(Json(json!({ "ok": true })))
}

/// The user's one click after sending the application in Brave themselves (no silent Applied).
async fn mark_applied(State(st): State<AppState>, Path(sid): Path<String>, body: Bytes) -> R<Json<Snapshot>> {
    check_sid(&sid)?;
    empty_body(&body)?;
    let a = ap(&st)?;
    Ok(Json(blocking(move || a.mark_applied(&sid)).await?))
}

// ------------------------------------------------------------------ #6 the event stream (D27)

/// The snapshot event, the replay, then live events until the terminal one.
struct EventStream {
    queued: std::collections::VecDeque<ApplyEvent>,
    live: Option<BroadcastStream<ApplyEvent>>,
    done: bool,
}

fn terminal(e: &ApplyEvent) -> bool {
    e.kind == "done" && e.state.terminal()
}

fn to_sse(e: &ApplyEvent) -> Event {
    Event::default().id(e.seq.to_string()).event("apply").data(serde_json::to_string(e).unwrap_or_else(|_| "{}".into()))
}

impl Stream for EventStream {
    type Item = Result<Event, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        if self.done {
            return Poll::Ready(None);
        }
        if let Some(e) = self.queued.pop_front() {
            if terminal(&e) || (e.kind == "snapshot" && e.state.terminal() && self.queued.is_empty()) {
                self.done = true;
            }
            return Poll::Ready(Some(Ok(to_sse(&e))));
        }
        let Some(live) = self.live.as_mut() else { return Poll::Ready(None) };
        loop {
            match Pin::new(&mut *live).poll_next(cx) {
                Poll::Ready(Some(Ok(e))) => {
                    if terminal(&e) {
                        self.done = true;
                    }
                    return Poll::Ready(Some(Ok(to_sse(&e))));
                }
                // A slow client missed events: it refetches the snapshot on the next one.
                Poll::Ready(Some(Err(_))) => continue,
                Poll::Ready(None) => return Poll::Ready(None),
                Poll::Pending => return Poll::Pending,
            }
        }
    }
}

async fn events(State(st): State<AppState>, Path(sid): Path<String>, headers: HeaderMap) -> R<Response> {
    check_sid(&sid)?;
    let a = ap(&st)?;
    let after = headers.get("last-event-id").and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse::<u64>().ok());
    let (first, replay, rx) = a.subscribe(&sid, after)?;
    let mut queued: std::collections::VecDeque<ApplyEvent> = std::iter::once(first).chain(replay).collect();
    // Replayed events may already include the end.
    if let Some(i) = queued.iter().position(terminal) {
        queued.truncate(i + 1);
    }
    let stream = EventStream { queued, live: Some(BroadcastStream::new(rx)), done: false };
    let sse = Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("ping"));
    let mut res = sse.into_response();
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(res)
}

// ------------------------------------------------------------------ #12, #13 attempts

#[derive(Serialize)]
struct Attempt {
    attempt_id: String,
    app_id: String,
    ats: String,
    listing_url: String,
    target_host: String,
    state: String,
    started_ms: u64,
    finished_ms: Option<u64>,
    submitted_ms: Option<u64>,
    submitted_by: Option<String>,
    error_code: Option<String>,
    field_summary: crate::store::apply::FieldSummary,
    screenshot_url: Option<String>,
}

impl From<AttemptRow> for Attempt {
    fn from(a: AttemptRow) -> Self {
        let screenshot_url = a.screenshot.as_ref().map(|_| format!("/api/apply/attempts/{}/screenshot", a.id));
        Attempt {
            attempt_id: a.id,
            app_id: a.app_id,
            ats: a.ats,
            listing_url: a.listing_url,
            target_host: a.target_host,
            state: a.state,
            started_ms: a.started_ms,
            finished_ms: a.finished_ms,
            submitted_ms: a.submitted_ms,
            submitted_by: a.submitted_by,
            error_code: a.error_code,
            field_summary: a.field_summary,
            screenshot_url,
        }
    }
}

async fn attempts(State(st): State<AppState>, Query(q): Query<HashMap<String, String>>) -> R<Json<Value>> {
    let app_id = q.get("app_id").map(String::as_str).unwrap_or("");
    check_app(app_id)?;
    let rows = st.store().with(|s| s.apply_attempts().list_for_app(app_id)).map_err(internal)?;
    let list: Vec<Attempt> = rows.into_iter().map(Attempt::from).collect();
    Ok(Json(json!({ "attempts": list })))
}

async fn screenshot(State(st): State<AppState>, Path(attempt_id): Path<String>) -> R<Response> {
    if !valid_attempt_id(&attempt_id) {
        return Err(bad_id());
    }
    let a = ap(&st)?;
    let not_found = || e(404, "not_found", "No confirmation screenshot for that attempt.");
    let row = st.store().with(|s| s.apply_attempts().get(&attempt_id)).map_err(internal)?.ok_or_else(not_found)?;
    let rel = row.screenshot.ok_or_else(not_found)?;
    let root = a.config().data_dir.join(crate::apply::session::SHOTS_DIR);
    let root = root.canonicalize().map_err(|_| not_found())?;
    let path = root.join(&rel).canonicalize().map_err(|_| not_found())?;
    if !path.starts_with(&root) || path.file_name().is_none_or(|n| n != "confirmation.png") {
        return Err(not_found());
    }
    let bytes = tokio::fs::read(&path).await.map_err(|_| not_found())?;
    let mut h = HeaderMap::new();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok((h, Body::from(bytes)).into_response())
}

// ------------------------------------------------------------------ #14, #15 defaults

async fn get_defaults(State(st): State<AppState>) -> R<Json<ApplyDefaults>> {
    Ok(Json(st.store().with(ApplyDefaults::load).map_err(internal)?))
}

async fn put_defaults(State(st): State<AppState>, body: Bytes) -> R<Json<ApplyDefaults>> {
    let d = ApplyDefaults::parse(&body).map_err(|errors| {
        if errors.iter().any(|x| x.code == "too_large") {
            return e(413, "too_large", "The answers are too large (at most 4 KiB).");
        }
        if errors.iter().any(|x| x.field == "body") {
            return bad_request();
        }
        ApiErr(ApplyError::new(400, "invalid_defaults", "Some answers need attention.").with("errors", serde_json::to_value(&errors).unwrap_or(Value::Null)))
    })?;
    st.store().with(|s| d.save(s)).map_err(internal)?;
    Ok(Json(d))
}

// ------------------------------------------------------------------ apply-agent A7: "Let Claude fill every field"

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FillAllReq {
    enabled: bool,
    #[serde(default)]
    confirm: bool,
}

async fn get_fill_all(State(st): State<AppState>) -> R<Json<FillAll>> {
    Ok(Json(st.store().with(FillAll::load).map_err(internal)?))
}

/// Turning it on needs `confirm: true` (the user's explicit confirm in Settings); off never does.
/// Each change is audited. The assistant can't reach this: `settings.set` doesn't know the key.
async fn put_fill_all(State(st): State<AppState>, body: Bytes) -> R<Json<FillAll>> {
    let req: FillAllReq = match serde_json::from_slice::<Value>(&body) {
        Ok(v @ Value::Object(_)) => serde_json::from_value(v).map_err(|_| bad_request())?,
        _ => return Err(bad_request()),
    };
    if req.enabled && !req.confirm {
        return Err(e(400, "confirm_required", "Confirm that Claude may fill every field."));
    }
    let was = st.store().with(FillAll::load).map_err(internal)?;
    if was.enabled == req.enabled {
        // No change: nothing saved, nothing audited.
        return Ok(Json(was));
    }
    let v = st.store().with(|s| FillAll::save(s, req.enabled)).map_err(internal)?;
    let summary = format!("Let Claude fill every field: {}", if req.enabled { "on" } else { "off" });
    if let Err(e) = st.store().with(|s| s.audit().record(AuditKind::Apply, &summary, Some(FILL_ALL_KEY))) {
        eprintln!("warning: the auto-apply audit entry could not be written: {e:#}");
    }
    Ok(Json(v))
}

// ------------------------------------------------------------------ the browser (desktop-first-run D6)

fn picker(st: &AppState) -> R<Arc<crate::apply::browser::BrowserPicker>> {
    st.browsers().ok_or_else(|| e(404, "not_found", "Auto-apply is not enabled."))
}

fn browser_doc(p: &crate::apply::browser::BrowserPicker, found: Vec<crate::apply::browser::BrowserCandidate>) -> Value {
    let selected = p.selected();
    let state = if selected.is_some() { "selected" } else { "none_found" };
    json!({
        "state": state,
        "found": found,
        "selected": selected,
        "overridden": p.is_overridden(),
        "message": if selected.is_none() { Some(crate::apply::browser::NOT_INSTALLED) } else { None },
    })
}

#[derive(Deserialize)]
struct BrowserQuery {
    #[serde(default)]
    refresh: Option<String>,
}

/// `{state, found, selected, overridden, message}`; `?refresh=1` detects again (Check again).
async fn get_browser(State(st): State<AppState>, Query(q): Query<BrowserQuery>) -> R<Json<Value>> {
    let p = picker(&st)?;
    let refresh = q.refresh.as_deref() == Some("1");
    let doc = tokio::task::spawn_blocking(move || {
        let found = if refresh { p.rescan() } else { p.found() };
        browser_doc(&p, found)
    })
    .await
    .map_err(internal)?;
    Ok(Json(doc))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PutBrowser {
    path: std::path::PathBuf,
}

/// Choose the browser: one of `found`, or a program inside an `.app` that passes the vetting.
async fn put_browser(State(st): State<AppState>, body: Bytes) -> R<Json<Value>> {
    let p = picker(&st)?;
    let req: PutBrowser = serde_json::from_slice(&body).map_err(|_| e(400, "bad_request", "Send the browser's path."))?;
    let (doc, name) = blocking(move || {
        let chosen = p.choose(&req.path).map_err(|pe| ApplyError::new(if pe.code == "internal" { 500 } else { 400 }, pe.code, pe.message))?;
        Ok((browser_doc(&p, p.found()), chosen.name))
    })
    .await?;
    if let Err(e) = st.store().with(|s| s.audit().record(AuditKind::Apply, &format!("Auto-apply browser: {name}"), Some(crate::apply::browser::SETTING_KEY))) {
        eprintln!("warning: the auto-apply audit entry could not be written: {e:#}");
    }
    Ok(Json(doc))
}

/// Test: open a window. Launches the browser on the dedicated profile and closes it (15 s).
async fn test_browser(State(st): State<AppState>) -> R<Json<Value>> {
    let a = ap(&st)?;
    blocking(move || a.test_browser()).await?;
    Ok(Json(json!({ "ok": true })))
}

/// System Settings → Privacy & Security → App Management: where macOS lists an app it stopped from
/// changing another one, as when the browser we started updates itself. Fixed: nothing from the
/// request reaches `open`.
pub const APP_MANAGEMENT_URL: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_AppBundles";

async fn open_permission(State(st): State<AppState>) -> R<Json<Value>> {
    ap(&st)?;
    let opened = tokio::task::spawn_blocking(|| {
        use crate::core::tools::{command, Tool};
        cfg!(target_os = "macos") && matches!(command(Tool::Open).map(|mut c| c.arg(APP_MANAGEMENT_URL).status()), Ok(Ok(s)) if s.success())
    })
    .await
    .map_err(internal)?;
    if !opened {
        return Err(e(503, "settings_unavailable", "System Settings couldn't be opened."));
    }
    Ok(Json(json!({ "ok": true })))
}

/// Remove the dedicated auto-apply profile (its sign-ins and cookies). Refused while a session runs.
async fn delete_browser_profile(State(st): State<AppState>) -> R<Json<Value>> {
    let a = ap(&st)?;
    blocking(move || a.reset_browser_profile()).await?;
    if let Err(e) = st.store().with(|s| s.audit().record(AuditKind::Apply, "Auto-apply browser profile removed", None)) {
        eprintln!("warning: the auto-apply audit entry could not be written: {e:#}");
    }
    Ok(Json(json!({ "ok": true })))
}

/// For delete-all (D22): cancel any session and close its browser first.
pub(crate) async fn shut_down(st: &AppState) {
    if let Some(a) = st.apply() {
        let _ = tokio::task::spawn_blocking(move || a.shut_down()).await;
    }
}

/// The current state's terminal-ness, for tests of the stream.
pub fn is_terminal(s: St) -> bool {
    s.terminal()
}
