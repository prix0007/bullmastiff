//! Documents library API (design D2, D3, D7, D8, D13): a read-only view over the generated
//! documents, recommendation letters and outreach emails, as thin views over
//! [`crate::store::library`].
//!
//! - `GET /api/library?kind=&status=&mission_id=&job=&q=&sort=&limit=&offset=` →
//!   `{items, total, limit, offset, next_offset}` (`contract/list-response.json`)
//! - `GET /api/library/{kind}/{id}` → the item plus `text`, `subject`, `items` and `version`
//!   (`contract/item-*.json`), with `Cache-Control: no-store`
//!
//! Only GET routes: nothing here writes, generates, approves or sends, and nothing is logged
//! (neither the query text nor any body). Errors are JSON `{error, retryable, field?}`.
//! The HUD's labels and links (`kind_label`, `status_label`, `updated_at`, `pdf_url`,
//! `source_link`, `approve_link`) are built here, so the store stays free of HUD concerns.

use crate::server::AppState;
use crate::store::library::{LibraryDoc, LibraryItem, LibraryKind, LibraryQuery, LibrarySort, LibraryStatus, MAX_LIMIT};
use crate::tracker::valid_id;
use axum::extract::rejection::QueryRejection;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

/// The longest `q` (characters, after trimming).
const MAX_Q_CHARS: usize = 200;
/// The longest `job` (characters, after trimming).
const MAX_JOB_CHARS: usize = 120;

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/library", get(list)).route("/api/library/{kind}/{id}", get(detail))
}

// ------------------------------------------------------------------ errors

/// A JSON error: `{error, retryable, field?}`.
struct LibError {
    status: StatusCode,
    message: String,
    retryable: bool,
    field: Option<&'static str>,
}

impl IntoResponse for LibError {
    fn into_response(self) -> Response {
        let mut v = json!({ "error": self.message, "retryable": self.retryable });
        if let Some(f) = self.field {
            v["field"] = json!(f);
        }
        (self.status, no_store(), Json(v)).into_response()
    }
}

fn bad(field: &'static str, message: impl Into<String>) -> LibError {
    LibError { status: StatusCode::BAD_REQUEST, message: message.into(), retryable: false, field: Some(field) }
}

fn not_found() -> LibError {
    LibError { status: StatusCode::NOT_FOUND, message: "document not found".into(), retryable: false, field: None }
}

/// A store failure. The cause is not echoed: it could carry a query or a body.
fn internal(_e: anyhow::Error) -> LibError {
    LibError { status: StatusCode::INTERNAL_SERVER_ERROR, message: "the documents could not be read; try again".into(), retryable: true, field: None }
}

fn no_store() -> [(header::HeaderName, HeaderValue); 1] {
    [(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))]
}

// ------------------------------------------------------------------ parameters

/// The list's query string (`contract/list-query.md`). Values arrive as text so each one gets
/// its own message; an unknown parameter is refused.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct ListParams {
    kind: Option<String>,
    status: Option<String>,
    mission_id: Option<String>,
    job: Option<String>,
    q: Option<String>,
    sort: Option<String>,
    limit: Option<String>,
    offset: Option<String>,
}

fn query_rejection(r: QueryRejection) -> LibError {
    let text = r.body_text();
    // serde: "unknown field `colour`, expected one of ..." → name the parameter only.
    let message = match text.split_once("unknown field `").and_then(|(_, rest)| rest.split_once('`')) {
        Some((name, _)) => format!("the request is not valid: unknown parameter {}", name.chars().take(60).collect::<String>()),
        None => "the request is not valid: check the parameters".to_string(),
    };
    LibError { status: StatusCode::BAD_REQUEST, message, retryable: false, field: None }
}

/// A comma list of names; empty parts are skipped and any unknown name refuses the whole list.
fn names<T>(raw: Option<&str>, parse: fn(&str) -> Option<T>) -> Option<Vec<T>> {
    let mut out = vec![];
    for part in raw.unwrap_or("").split(',').map(str::trim).filter(|p| !p.is_empty()) {
        out.push(parse(part)?);
    }
    Some(out)
}

fn joined(all: impl Iterator<Item = &'static str>) -> String {
    all.collect::<Vec<_>>().join(", ")
}

fn parse_params(p: ListParams) -> Result<LibraryQuery, LibError> {
    let kinds = names(p.kind.as_deref(), LibraryKind::from_str)
        .ok_or_else(|| bad("kind", format!("kind must be one or more of {}", joined(LibraryKind::ALL.iter().map(|k| k.as_str())))))?;
    let statuses = names(p.status.as_deref(), LibraryStatus::from_str)
        .ok_or_else(|| bad("status", format!("status must be one or more of {}", joined(LibraryStatus::ALL.iter().map(|s| s.as_str())))))?;
    let mission_id = match p.mission_id.as_deref().map(str::trim).filter(|m| !m.is_empty()) {
        Some(m) if !valid_id(m) => return Err(bad("mission_id", "mission_id is not a valid id")),
        m => m.map(str::to_string),
    };
    let job = p.job.as_deref().map(str::trim).filter(|j| !j.is_empty());
    if job.is_some_and(|j| j.chars().count() > MAX_JOB_CHARS) {
        return Err(bad("job", format!("job is too long: at most {MAX_JOB_CHARS} characters")));
    }
    let q = p.q.as_deref().map(str::trim).filter(|q| !q.is_empty());
    if q.is_some_and(|q| q.chars().count() > MAX_Q_CHARS) {
        return Err(bad("q", format!("q is too long: at most {MAX_Q_CHARS} characters")));
    }
    let sort = match p.sort.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => LibrarySort::UpdatedDesc,
        Some(s) => LibrarySort::from_str(s).ok_or_else(|| bad("sort", "sort must be updated_desc, updated_asc, title or job"))?,
    };
    let limit = match p.limit.as_deref().map(str::trim) {
        None | Some("") => 50,
        Some(l) => l.parse::<u32>().ok().filter(|l| (1..=MAX_LIMIT).contains(l)).ok_or_else(|| bad("limit", format!("limit must be between 1 and {MAX_LIMIT}")))?,
    };
    let offset = match p.offset.as_deref().map(str::trim) {
        None | Some("") => 0,
        Some(o) => o.parse::<u32>().map_err(|_| bad("offset", "offset must be 0 or more"))?,
    };
    Ok(LibraryQuery { kinds, statuses, mission_id, job: job.map(str::to_string), q: q.map(str::to_string), sort, limit, offset })
}

// ------------------------------------------------------------------ views

/// "Follow-up email" for a follow-up, the kind's label otherwise.
fn kind_label(i: &LibraryItem) -> &'static str {
    if i.kind == LibraryKind::OutreachEmail && i.variant.as_deref() == Some("follow_up") {
        "Follow-up email"
    } else {
        i.kind.label()
    }
}

/// Epoch milliseconds as RFC 3339 UTC with milliseconds: `2026-12-07T06:46:40.000Z`.
fn rfc3339_ms(ms: u64) -> String {
    let secs = ms / 1000;
    let day = secs / 86_400;
    let rem = secs % 86_400;
    format!("{}T{:02}:{:02}:{:02}.{:03}Z", crate::matching::rerank::civil_date(day as i64), rem / 3600, rem % 3600 / 60, rem % 60, ms % 1000)
}

/// Where the item opens in its own stage (design D8), or `None` for a generated document made
/// outside a mission (the generator drawer opens only for a mission).
fn source_link(i: &LibraryItem) -> Option<String> {
    match i.kind {
        LibraryKind::CoverLetter | LibraryKind::Answers | LibraryKind::InterviewPrep => i.mission_id.as_ref().map(|_| format!("#/resumes/generate/{}", i.id)),
        LibraryKind::RecommendationLetter => Some(format!("#/letters/letter/{}", i.id)),
        LibraryKind::OutreachEmail => Some(format!("#/outreach/email/{}", i.id)),
    }
}

fn pdf_url(i: &LibraryItem) -> Option<String> {
    match i.kind {
        LibraryKind::CoverLetter => Some(format!("/pdf/doc/{}", i.id)),
        LibraryKind::RecommendationLetter if i.has_pdf => Some(format!("/letters/{}/pdf", i.id)),
        _ => None,
    }
}

/// The list item as JSON (`contract/list-response.json`), with the HUD's labels and links.
pub fn item_view(i: &LibraryItem) -> Value {
    let source = source_link(i);
    // Emails have no approval flow: never an approve link.
    let approve = source.as_ref().filter(|_| i.needs_approval && i.kind != LibraryKind::OutreachEmail).map(|s| format!("{s}/approve"));
    let pdf = pdf_url(i);
    json!({
        "id": i.id,
        "kind": i.kind.as_str(),
        "kind_label": kind_label(i),
        "variant": i.variant,
        "title": i.title,
        "mission_id": i.mission_id,
        "job": i.job,
        "company": i.company,
        "counterpart": i.counterpart,
        "status": i.status.as_str(),
        "status_label": i.status.label(),
        "needs_approval": i.needs_approval,
        "updated_at": rfc3339_ms(i.updated_ms),
        "updated_ms": i.updated_ms,
        "excerpt": i.excerpt,
        "has_pdf": pdf.is_some(),
        "pdf_url": pdf,
        "source_link": source,
        "approve_link": approve,
    })
}

/// The item plus its full text (`contract/item-*.json`).
pub fn doc_view(d: &LibraryDoc) -> Value {
    let mut v = item_view(&d.item);
    v["text"] = json!(d.text);
    v["subject"] = json!(d.subject);
    v["items"] = json!(d.items);
    v["version"] = json!(d.version);
    v
}

// ------------------------------------------------------------------ handlers

async fn list(State(st): State<AppState>, params: Result<Query<ListParams>, QueryRejection>) -> Result<Response, LibError> {
    let Query(p) = params.map_err(query_rejection)?;
    let q = parse_params(p)?;
    let page = st.store().with(|s| s.library().query(&q)).map_err(internal)?;
    let end = u64::from(q.offset) + page.items.len() as u64;
    let next_offset = (end < page.total).then_some(end);
    let body = json!({
        "items": page.items.iter().map(item_view).collect::<Vec<_>>(),
        "total": page.total,
        "limit": q.limit,
        "offset": q.offset,
        "next_offset": next_offset,
    });
    Ok((no_store(), Json(body)).into_response())
}

async fn detail(State(st): State<AppState>, Path((kind, id)): Path<(String, String)>) -> Result<Response, LibError> {
    let kind = LibraryKind::from_str(&kind).ok_or_else(not_found)?;
    if !valid_id(&id) {
        return Err(not_found());
    }
    let doc = st.store().with(|s| s.library().get(kind, &id)).map_err(internal)?.ok_or_else(not_found)?;
    Ok((no_store(), Json(doc_view(&doc))).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc3339_has_milliseconds_and_z() {
        assert_eq!(rfc3339_ms(1796626000000), "2026-12-07T06:46:40.000Z");
        assert_eq!(rfc3339_ms(1), "1970-01-01T00:00:00.001Z");
    }

    #[test]
    fn comma_lists_skip_empty_parts_and_refuse_unknown_names() {
        assert_eq!(names(Some("answers, ,cover_letter"), LibraryKind::from_str), Some(vec![LibraryKind::Answers, LibraryKind::CoverLetter]));
        assert_eq!(names(None, LibraryKind::from_str), Some(vec![]));
        assert_eq!(names(Some("answers,resume"), LibraryKind::from_str), None);
    }
}
