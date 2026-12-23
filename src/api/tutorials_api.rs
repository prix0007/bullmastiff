//! Interactive tutorials (add-feature-tutorials T1): the progress API and the tutorial sandbox's
//! server-side refusal layer.
//!
//! - `GET /api/tutorials/progress`: `{v: 1, progress: {<id>: {status, step, updated_ms?}}, nudges: [<area>]}`
//!   (empty defaults). The Welcome tour reads as done while the account's `tour_done` is set and
//!   the document holds no entry of its own for it.
//! - `PUT /api/tutorials/progress`: replaces the whole document after validation (a 400 names the
//!   field and stores nothing; a body over [`MAX_PROGRESS_BODY`] is a 413). Stored under the
//!   `tutorials` key of the `settings` table, so export includes it and delete-all clears it.
//! - [`refuse_in_tutorial`]: a request carrying `X-Resume-Tutorial` (the HUD sets it while a
//!   tutorial's sandbox is on) gets 409 `tutorial_sandbox` on every route that writes, sends,
//!   approves, deletes, builds, connects or calls a model, before any handler or the first-run
//!   gate runs. Only reads and the reviewed [`TUTORIAL_ALLOWED`] writes pass.

use crate::server::{internal, AppState};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::{Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Map, Value};

/// The settings key the progress lives under.
pub const SETTINGS_KEY: &str = "tutorials";
/// The request header that marks a tutorial (sandbox) request.
pub const TUTORIAL_HEADER: &str = "x-resume-tutorial";
/// Far above the largest valid document (64 entries and 64 nudges at their length limits).
pub const MAX_PROGRESS_BODY: usize = 16 * 1024;
/// At most this many tutorials with progress, and this many dismissed nudges.
pub const MAX_ENTRIES: usize = 64;
/// The highest step index a tutorial may record.
pub const MAX_STEP: u64 = 50;
const MAX_ID: usize = 40;
const WELCOME: &str = "welcome";

/// The reviewed writes a tutorial request may make: (method, path). Only saving its own progress.
pub const TUTORIAL_ALLOWED: &[(&str, &str)] = &[("PUT", "/api/tutorials/progress")];

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/tutorials/progress", get(get_progress).put(put_progress).layer(DefaultBodyLimit::max(MAX_PROGRESS_BODY)))
}

fn empty() -> Value {
    json!({ "v": 1, "progress": {}, "nudges": [] })
}

fn rejected(field: &str, message: &str) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": message, "field": field }))).into_response()
}

fn valid_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= MAX_ID && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// The validated, normalized document (only known fields), or the field that is wrong.
pub fn validate(doc: &Value) -> Result<Value, (&'static str, String)> {
    let obj = doc.as_object().ok_or(("v", "send the progress as a JSON object".to_string()))?;
    if obj.get("v").and_then(Value::as_u64) != Some(1) {
        return Err(("v", "unknown progress version (expected v: 1)".into()));
    }
    let progress = match obj.get("progress") {
        None | Some(Value::Null) => Map::new(),
        Some(Value::Object(m)) => m.clone(),
        Some(_) => return Err(("progress", "progress must be an object of tutorial ids".into())),
    };
    if progress.len() > MAX_ENTRIES {
        return Err(("progress", format!("at most {MAX_ENTRIES} tutorials can have progress")));
    }
    let mut out = Map::new();
    for (id, entry) in &progress {
        if !valid_id(id) {
            return Err(("id", format!("tutorial ids are 1 to {MAX_ID} lowercase letters, digits or hyphens")));
        }
        let e = entry.as_object().ok_or(("status", format!("{id}: progress must be an object with a status and a step")))?;
        let status = e.get("status").and_then(Value::as_str).unwrap_or_default();
        if !matches!(status, "in_progress" | "done") {
            return Err(("status", format!("{id}: status must be in_progress or done")));
        }
        let step = e.get("step").and_then(Value::as_u64).filter(|s| *s <= MAX_STEP).ok_or(("step", format!("{id}: step must be a whole number from 0 to {MAX_STEP}")))?;
        let mut clean = json!({ "status": status, "step": step });
        match e.get("updated_ms") {
            None | Some(Value::Null) => {}
            Some(v) => {
                let ms = v.as_u64().ok_or(("updated_ms", format!("{id}: updated_ms must be a time in milliseconds")))?;
                clean["updated_ms"] = json!(ms);
            }
        }
        out.insert(id.clone(), clean);
    }
    let nudges = match obj.get("nudges") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(a)) => a.clone(),
        Some(_) => return Err(("nudges", "nudges must be a list of areas".into())),
    };
    if nudges.len() > MAX_ENTRIES {
        return Err(("nudges", format!("at most {MAX_ENTRIES} dismissed nudges")));
    }
    let mut areas: Vec<String> = Vec::new();
    for n in &nudges {
        let area = n.as_str().filter(|a| valid_id(a)).ok_or(("nudges", "a nudge area is 1 to 40 lowercase letters, digits or hyphens".to_string()))?;
        if !areas.iter().any(|a| a == area) {
            areas.push(area.to_string());
        }
    }
    Ok(json!({ "v": 1, "progress": out, "nudges": areas }))
}

/// The stored document (validated again: a value another version wrote reads as the defaults).
fn stored(st: &AppState) -> anyhow::Result<Value> {
    let raw = st.store().with(|s| s.settings().get(SETTINGS_KEY))?;
    Ok(raw.and_then(|v| validate(&v).ok()).unwrap_or_else(empty))
}

async fn get_progress(State(st): State<AppState>) -> Response {
    let mut doc = match stored(&st) {
        Ok(d) => d,
        Err(e) => return internal(e).into_response(),
    };
    let tour_done = st.account().and_then(|a| a.get()).is_some_and(|a| a.tour_done);
    if tour_done && doc["progress"].get(WELCOME).is_none() {
        doc["progress"][WELCOME] = json!({ "status": "done", "step": 0 });
    }
    Json(doc).into_response()
}

async fn put_progress(State(st): State<AppState>, body: Bytes) -> Response {
    let parsed: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => return rejected("v", "send the progress as a JSON object"),
    };
    let doc = match validate(&parsed) {
        Ok(d) => d,
        Err((field, message)) => return rejected(field, &message),
    };
    if let Err(e) = st.store().with(|s| s.settings().set(SETTINGS_KEY, &doc)) {
        return internal(e).into_response();
    }
    Json(json!({ "ok": true, "progress": doc["progress"], "nudges": doc["nudges"], "v": 1 })).into_response()
}

/// Whether `method path` may run for a tutorial request: reads (except counted downloads) and the
/// reviewed [`TUTORIAL_ALLOWED`] writes.
pub fn allowed_in_tutorial(method: &Method, path: &str) -> bool {
    if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return !path.starts_with("/download/");
    }
    TUTORIAL_ALLOWED.iter().any(|(m, p)| *m == method.as_str() && *p == path)
}

/// The tutorial sandbox's server-side refusal (design D8): any value of the header counts, so a
/// mistyped marker fails closed.
pub async fn refuse_in_tutorial(req: Request, next: Next) -> Response {
    if req.headers().contains_key(TUTORIAL_HEADER) && !allowed_in_tutorial(req.method(), req.uri().path()) {
        return (
            StatusCode::CONFLICT,
            Json(json!({
                "error": "tutorial_sandbox",
                "message": "Not available in a tutorial: tutorials never send, approve, delete, build or call Claude for real.",
            })),
        )
            .into_response();
    }
    next.run(req).await
}
