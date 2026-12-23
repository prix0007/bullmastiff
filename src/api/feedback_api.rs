//! Feedback API (Phase 3 T1): record what the user did with a listing, undo it, and report how
//! much labelled feedback the learning loop has.
//!
//! - `POST /api/feedback` `{job_id, kind, app_id?}`: once per (job, kind); 201 when stored, 200
//!   with the existing event otherwise. A Save also puts the listing on the saved list. Save and
//!   Dismiss replace each other on one job (a Dismiss also takes it off the saved list); the
//!   replaced events come back as `removed: [{id, kind}]`, and `unsaved: true` says the listing
//!   left the saved list (also for an entry saved without a Save event, so the client can show it
//!   and put it back on Undo).
//! - `DELETE /api/feedback/{id}`: undo (a Save leaves the saved list again).
//! - `GET /api/feedback`: every event as ids, kind, time and whether it has a feature snapshot.
//! - `GET /api/learning/status`: labelled events towards the 30 the learned model needs, the
//!   last retrain's gate decision (both AUCs, event counts, reason, time), the weights in use
//!   (`in_use`: "hand" or "learned") and the "Use learned ranking" switch.
//! - `POST /api/learning/retrain`: retrain now (one at a time; 409 while one runs) and return the
//!   status. The gate decides whether the new model is used.
//! - `PUT /api/learning/settings` `{use_learned}`: the switch (on by default; off forces the
//!   hand weights).
//!
//! Events hold ids, a kind, 8 numbers and a time: never listing text or personal data.

use crate::jobsearch::Listing;
use crate::learning::feedback::{self, FeedbackKind};
use crate::learning::{gate, model};
use crate::server::{bad, internal, ApiError, ApiResult, AppState};
use crate::store::jobs::{JobMatch, JobRecord};
use crate::store::Store;
use crate::tracker::{now_ms, valid_id};
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde_json::{json, Value};

/// A feedback body is three short fields; anything bigger is not one.
pub const MAX_FEEDBACK_BODY: usize = 4 * 1024;
/// The saved list's size limit (the same as the shortlist's).
pub(crate) const MAX_SAVED: usize = 500;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/feedback", get(list).post(create))
        .route("/api/feedback/{id}", delete(undo))
        .route("/api/learning/status", get(status))
        .route("/api/learning/retrain", post(retrain))
        .route("/api/learning/settings", put(settings))
}

/// A 400 that names the field it is about, like the preferences API.
fn rejected(field: &str, message: impl Into<String>) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": message.into(), "field": field }))).into_response()
}

fn job_id_ok(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

struct Valid {
    job_id: String,
    kind: FeedbackKind,
    app_id: Option<String>,
}

/// Check the shape of a feedback body; existence is checked against the store and tracker after.
fn parse(body: &[u8]) -> Result<Valid, Response> {
    if body.iter().all(u8::is_ascii_whitespace) {
        return Err(rejected("body", "empty body: send {\"job_id\": ..., \"kind\": ...}"));
    }
    let v: Value = serde_json::from_slice(body).map_err(|_| rejected("body", "the body must be JSON"))?;
    let Some(obj) = v.as_object() else {
        return Err(rejected("body", "the body must be a JSON object with job_id and kind"));
    };
    if let Some(k) = obj.keys().find(|k| !matches!(k.as_str(), "job_id" | "kind" | "app_id")) {
        let k: String = k.chars().take(80).collect();
        return Err(rejected(&k, format!("{k}: not a feedback field (send job_id, kind and optionally app_id)")));
    }
    let job_id = match obj.get("job_id") {
        None | Some(Value::Null) => return Err(rejected("job_id", "job_id is required")),
        Some(Value::String(s)) if job_id_ok(s) => s.clone(),
        Some(_) => return Err(rejected("job_id", "job_id must be a listing id from a search")),
    };
    let kind = match obj.get("kind") {
        None | Some(Value::Null) => return Err(rejected("kind", format!("kind is required: one of {}", feedback::KINDS.join(", ")))),
        Some(Value::String(s)) => feedback::parse_kind(s).ok_or_else(|| rejected("kind", format!("kind must be one of {}", feedback::KINDS.join(", "))))?,
        Some(_) => return Err(rejected("kind", format!("kind must be one of {}", feedback::KINDS.join(", ")))),
    };
    let app_id = match obj.get("app_id") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if valid_id(s) => Some(s.clone()),
        Some(_) => return Err(rejected("app_id", "app_id is not a valid application id")),
    };
    Ok(Valid { job_id, kind, app_id })
}

/// A saved-list entry rebuilt from the stored job and its latest match (no explanation: the saved
/// list never keeps one).
pub(crate) fn saved_listing(j: &JobRecord, m: Option<&JobMatch>) -> Listing {
    let matched = m
        .and_then(|m| m.explanation.get("matched"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).take(12).map(str::to_string).collect())
        .unwrap_or_default();
    Listing {
        id: j.id.clone(),
        title: j.title.clone(),
        company: j.company.clone(),
        location: j.location.clone(),
        remote: j.remote,
        url: j.url.clone(),
        source: j.source.clone(),
        posted: j.posted.clone(),
        tags: j.tags.iter().take(20).cloned().collect(),
        description: j.description.clone(),
        fit: m.map(|m| m.score).unwrap_or_default(),
        matched,
        ..Default::default()
    }
}

/// Outcome of a create, decided inside one transaction.
enum Created {
    /// The event, and whether a Dismiss took the listing off the saved list.
    Done(feedback::Recorded, bool),
    NoJob,
}

async fn create(State(st): State<AppState>, body: Bytes) -> Response {
    if body.len() > MAX_FEEDBACK_BODY {
        return ApiError(StatusCode::PAYLOAD_TOO_LARGE, format!("feedback bodies are at most {MAX_FEEDBACK_BODY} bytes")).into_response();
    }
    let v = match parse(&body) {
        Ok(v) => v,
        Err(r) => return r,
    };
    if let Some(a) = &v.app_id {
        if st.application(a).is_none() {
            return rejected("app_id", format!("app_id: no application {a:?}"));
        }
    }
    let store = st.store().clone();
    let (job_id, kind) = (v.job_id.clone(), v.kind);
    let res = tokio::task::spawn_blocking(move || {
        store.with(|s: &Store| {
            s.transaction(|s| {
                let jobs = s.jobs();
                let Some(job) = jobs.get(&v.job_id)? else { return Ok(Created::NoJob) };
                let r = feedback::record(s, Some(&v.job_id), v.app_id.as_deref(), v.kind, now_ms())?;
                // A dismissed listing is not saved: the latest choice stands. Reported, so the
                // client updates Saved and can save it again on Undo.
                let unsaved = v.kind == FeedbackKind::Dismiss && s.shortlist().remove(&job.id)?;
                if r.created && v.kind == FeedbackKind::Save {
                    let saved = s.shortlist();
                    if !saved.contains(&job.id)? {
                        if saved.count()? >= MAX_SAVED {
                            // Nothing is kept: the transaction rolls the event back.
                            anyhow::bail!(Full);
                        }
                        saved.add(&saved_listing(&job, jobs.latest_match(&job.id)?.as_ref()))?;
                    }
                }
                Ok(Created::Done(r, unsaved))
            })
        })
    })
    .await;
    match res {
        Ok(Ok(Created::Done(r, unsaved))) => {
            let code = if r.created { StatusCode::CREATED } else { StatusCode::OK };
            (code, Json(json!({ "id": r.id, "created": r.created, "has_features": r.has_features, "kind": kind, "job_id": job_id, "removed": r.removed, "unsaved": unsaved }))).into_response()
        }
        Ok(Ok(Created::NoJob)) => rejected("job_id", "job_id: no such job; search again and use a listing from the results"),
        Ok(Err(e)) if e.is::<Full>() => bad(format!("the saved list is full ({MAX_SAVED}); remove some first")).into_response(),
        Ok(Err(e)) => internal(e).into_response(),
        Err(e) => internal(e).into_response(),
    }
}

/// The saved list is full (rolls the Save back).
#[derive(Debug)]
struct Full;
impl std::fmt::Display for Full {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the saved list is full")
    }
}
impl std::error::Error for Full {}

async fn undo(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<StatusCode> {
    let id: i64 = id.parse().ok().filter(|n| *n > 0).ok_or_else(|| bad("bad feedback id"))?;
    let store = st.store().clone();
    let gone = tokio::task::spawn_blocking(move || {
        store.with(|s| {
            s.transaction(|s| {
                let Some(e) = feedback::undo(s, id)? else { return Ok(false) };
                if let (FeedbackKind::Save, Some(job)) = (e.kind, e.job_id.as_deref()) {
                    s.shortlist().remove(job)?;
                }
                Ok(true)
            })
        })
    })
    .await
    .map_err(internal)?
    .map_err(internal)?;
    if gone {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError(StatusCode::NOT_FOUND, "no such feedback (already undone?)".into()))
    }
}

async fn list(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let events = st.store().with(|s| s.jobs().feedback()).map_err(internal)?;
    let events: Vec<Value> = events
        .iter()
        .map(|e| json!({ "id": e.id, "job_id": e.job_id, "app_id": e.app_id, "kind": e.kind, "at_ms": e.at_ms, "has_features": feedback::feature_vector(&e.features).is_some() }))
        .collect();
    Ok(Json(json!({ "events": events })))
}

/// A learning settings body is one boolean.
pub const MAX_SETTINGS_BODY: usize = 1024;

/// Counts, the last decision, the weights in use and the switch.
fn learning_status(st: &AppState) -> anyhow::Result<Value> {
    let (prefs, _) = crate::preferences_api::current(st)?;
    let retraining = st.retraining().available_permits() == 0;
    st.store().with(|s| {
        let mut v = serde_json::to_value(feedback::status(s)?)?;
        v["use_learned"] = json!(model::use_learned(s)?);
        v["in_use"] = serde_json::to_value(model::in_use(s, &prefs)?.ranking())?;
        v["decision"] = serde_json::to_value(model::latest(s)?)?;
        v["min_gain"] = json!(gate::MIN_GAIN);
        v["retraining"] = json!(retraining);
        Ok(v)
    })
}

async fn status(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    learning_status(&st).map(Json).map_err(internal)
}

async fn retrain(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let permit = st.retraining().try_acquire_owned().map_err(|_| ApiError(StatusCode::CONFLICT, "a retrain is already running".into()))?;
    let (prefs, _) = crate::preferences_api::current(&st).map_err(internal)?;
    let store = st.store().clone();
    let done = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let at = now_ms();
        store.with(|s| model::retrain(s, &prefs.weights, at)).map_err(|e| {
            // Best effort: record why, so the status says the hand weights stayed.
            let _ = store.with(|s| model::record_failure(s, &format!("{e:#}"), at));
            e
        })
    })
    .await
    .map_err(internal)?;
    done.map_err(|e| internal(format!("retraining failed: {e:#}")))?;
    learning_status(&st).map(Json).map_err(internal)
}

async fn settings(State(st): State<AppState>, body: Bytes) -> Response {
    if body.len() > MAX_SETTINGS_BODY {
        return ApiError(StatusCode::PAYLOAD_TOO_LARGE, format!("learning settings are at most {MAX_SETTINGS_BODY} bytes")).into_response();
    }
    if body.iter().all(u8::is_ascii_whitespace) {
        return rejected("body", "empty body: send {\"use_learned\": true or false}");
    }
    let Ok(v) = serde_json::from_slice::<Value>(&body) else { return rejected("body", "the body must be JSON") };
    let Some(obj) = v.as_object() else { return rejected("body", "the body must be a JSON object with use_learned") };
    if let Some(k) = obj.keys().find(|k| k.as_str() != "use_learned") {
        let k: String = k.chars().take(80).collect();
        return rejected(&k, format!("{k}: not a learning setting (the gate's thresholds are fixed)"));
    }
    let Some(on) = obj.get("use_learned").and_then(Value::as_bool) else {
        return rejected("use_learned", "use_learned must be true or false");
    };
    if let Err(e) = st.store().with(|s| model::set_use_learned(s, on)) {
        return internal(e).into_response();
    }
    match learning_status(&st) {
        Ok(v) => Json(v).into_response(),
        Err(e) => internal(e).into_response(),
    }
}
