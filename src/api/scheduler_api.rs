//! Saved searches and notifications (Phase 3 T3).
//!
//! - `GET /api/saved-searches`: every saved search with its next run, last run, backoff and
//!   whether it is running; `POST` saves one (201), `PUT /{id}` changes it, `DELETE /{id}`.
//!   Bodies are validated field by field (400 naming the field, 413 over 4 KB); at most 20, one
//!   per query (409 with the existing id).
//! - `POST /api/saved-searches/{id}/run`: run now (every source is tried) and answer when it ends;
//!   `POST /api/saved-searches/{id}/cancel` cancels it (recorded as cancelled).
//! - `GET /api/search-runs/{id}`: a saved run's results, for a notification's "open in Jobs".
//! - `GET /api/notifications`, `POST /api/notifications/{id}/read`, `POST /api/notifications/read-all`.
//!
//! Notifications are in-app only: nothing here sends anything anywhere.

use crate::engine::Paths;
use crate::fetch::Sources;
use crate::jobsearch::{parse_watchlist, search_selected, Endpoints, Listing, Query, SearchResult};
use crate::matching::explain::Explanation;
use crate::scheduler::saved::{self, FieldError, MAX_SAVED};
use crate::scheduler::{RunError, RunOutcome, Runner, Scheduler, Trigger};
use crate::server::{bad, internal, ApiError, ApiResult, AppState};
use crate::store::jobs::{JobMatch, JobRecord};
use crate::store::scheduler::{Notification, SavedSearch, ScheduledRun};
use crate::store::{SharedStore, Store};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Query as QueryParams, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Arc;

/// Notifications listed at once.
const NOTIFICATIONS_SHOWN: usize = 50;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/saved-searches", get(list).post(create).layer(DefaultBodyLimit::max(saved::MAX_BODY)))
        .route("/api/saved-searches/{id}", put(update).delete(remove).layer(DefaultBodyLimit::max(saved::MAX_BODY)))
        .route("/api/saved-searches/{id}/run", post(run_now))
        .route("/api/saved-searches/{id}/cancel", post(cancel))
        .route("/api/search-runs/{id}", get(run_results))
        .route("/api/notifications", get(notifications))
        .route("/api/notifications/read-all", post(read_all))
        .route("/api/notifications/{id}/read", post(read_one))
}

/// The production runner: the Jobs stage's sources and endpoints, with the watchlist, the
/// preferences and the weights in use read from the store for each run (the lock is released
/// before any source is asked).
pub struct PipelineRunner {
    pub(crate) paths: Paths,
    pub(crate) sources: Arc<dyn Sources + Send + Sync>,
    pub(crate) endpoints: Endpoints,
    pub(crate) store: SharedStore,
}

impl Runner for PipelineRunner {
    fn search(&self, q: &Query, skip: &HashSet<String>) -> anyhow::Result<SearchResult> {
        let (watch_text, prefs, scorer) = self.store.with(|s| {
            let prefs = s.preferences().get()?.unwrap_or_default();
            let scorer = crate::learning::model::in_use(s, &prefs)?;
            Ok((s.watchlist().get()?, prefs, scorer))
        })?;
        let (profile, lex) = self.paths.load()?;
        // The same regions as a Jobs search: with nothing saved, the profile's places (fix-d).
        let mut prefs = prefs;
        prefs.profile_places = crate::matching::eligibility::ProfilePlaces::of(&profile);
        let watch = parse_watchlist(&watch_text);
        let profile_text = profile.full_plain_text();
        // The same portal switches as a Jobs search; only the query is sent.
        // job-index D9: with a filled index, a saved search reads it (the refresh asked the boards);
        // otherwise it fans out to the sources as before.
        let now = crate::tracker::now_ms();
        let pq = crate::matching::query::parse(&q.q).unwrap_or_default();
        // Only a search the refresh asks the boards and aggregators for (the first five) reads the
        // index; another one fans out live, so it keeps every source.
        let index = self.store.with(|db| {
            let asked = crate::jobs::index::refresh_queries(db)?.iter().any(|x| x.eq_ignore_ascii_case(q.q.split_whitespace().collect::<Vec<_>>().join(" ").as_str()));
            if asked && crate::jobs::index::ready(db, now)? {
                crate::jobs::index::candidates(db, &pq, now, crate::jobs::index::INDEX_CANDIDATES).map(Some)
            } else {
                Ok(None)
            }
        })?;
        if let Some(index) = index {
            let mut cursor = crate::jobsearch::SearchCursor::default();
            return Ok(crate::jobsearch::search_index(q, &watch.boards, &lex, &profile_text, &prefs, &scorer, &mut cursor, &index));
        }
        let (sel, _) = self.store.with(|db| crate::portals::selection_for(db, &prefs, &profile_text))?;
        let r = search_selected(q, self.sources.as_ref(), &self.endpoints, &watch.boards, &lex, &profile_text, &prefs, &scorer, skip, &sel);
        self.store.with(|db| crate::portals::record_status(db, &r, crate::tracker::now_ms()))?;
        Ok(r)
    }
}

fn sched(st: &AppState) -> ApiResult<Arc<Scheduler>> {
    st.scheduler().ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "saved searches are not enabled".into()))
}

fn rejected(e: FieldError) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": e.message, "field": e.field }))).into_response()
}

fn parse_id(id: &str) -> ApiResult<i64> {
    id.parse::<i64>().ok().filter(|n| *n > 0).ok_or_else(|| bad("bad id"))
}

fn run_view(r: &ScheduledRun) -> Value {
    json!({
        "id": r.id,
        "saved_search_id": r.saved_search_id,
        "query": r.query,
        "status": r.status,
        "started_ms": r.started_ms,
        "finished_ms": r.finished_ms,
        "result_count": r.result_count,
        "new_count": r.new_count,
        "errors": r.detail.errors,
        "skipped": r.detail.skipped,
        "note": r.detail.note,
    })
}

fn notification_view(n: &Notification) -> Value {
    json!({
        "id": n.id,
        "kind": n.kind,
        "created_ms": n.created_ms,
        "read": n.read_ms.is_some(),
        "count": n.count,
        "query": n.query_text,
        "top": { "job_id": n.top_job_id, "title": n.top_title, "company": n.top_company, "score": n.top_score },
        "run_id": n.search_run_id,
        "saved_search_id": n.saved_search_id,
    })
}

fn saved_view(db: &Store, s: &SavedSearch, sch: &Scheduler) -> anyhow::Result<Value> {
    let repo = db.scheduler();
    let last = match s.last_run_id {
        Some(id) => repo.run(id)?,
        None => None,
    };
    Ok(json!({
        "id": s.id,
        "query": s.query,
        "interval_hours": s.interval_hours,
        "min_score": s.min_score,
        "enabled": s.enabled,
        "created_ms": s.created_ms,
        "updated_ms": s.updated_ms,
        "next_run_ms": s.next_run_ms(),
        "running": sch.is_running(s.id),
        "last_run": last.as_ref().map(run_view),
        "backoff": repo.backoffs(s.id)?,
    }))
}

fn one_view(st: &AppState, sch: &Scheduler, id: i64) -> ApiResult<Value> {
    st.store()
        .with(|db| match db.scheduler().get(id)? {
            Some(s) => saved_view(db, &s, sch).map(Some),
            None => Ok(None),
        })
        .map_err(internal)?
        .ok_or_else(crate::server::not_found)
}

async fn list(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let sch = sched(&st)?;
    let items = st
        .store()
        .with(|db| db.scheduler().list()?.iter().map(|s| saved_view(db, s, &sch)).collect::<anyhow::Result<Vec<_>>>())
        .map_err(internal)?;
    Ok(Json(json!({
        "items": items,
        "limit": MAX_SAVED,
        "scheduler": { "background": sch.background(), "tick_secs": crate::scheduler::TICK.as_secs() },
    })))
}

enum Saved {
    Ok(i64),
    Full,
    Duplicate(i64),
}

async fn create(State(st): State<AppState>, body: Bytes) -> Response {
    let sch = match sched(&st) {
        Ok(s) => s,
        Err(e) => return e.into_response(),
    };
    let new = match saved::parse(&body, true) {
        Ok(p) => p.into_new(),
        Err(e) => return rejected(e),
    };
    let now = sch.clock().now_ms();
    // The limit, the duplicate check and the insert happen in one transaction.
    let res = st.store().with(|db| {
        db.transaction(|db| {
            let repo = db.scheduler();
            if let Some(s) = repo.find_by_key(&new.query.key())? {
                return Ok(Saved::Duplicate(s.id));
            }
            if repo.count()? >= MAX_SAVED {
                return Ok(Saved::Full);
            }
            Ok(Saved::Ok(repo.create(&new, now)?))
        })
    });
    match res {
        Ok(Saved::Ok(id)) => match one_view(&st, &sch, id) {
            Ok(v) => (StatusCode::CREATED, Json(v)).into_response(),
            Err(e) => e.into_response(),
        },
        Ok(Saved::Full) => rejected(FieldError { field: "limit".into(), message: format!("you can keep at most {MAX_SAVED} saved searches; delete one first (Settings → Saved searches)") }),
        Ok(Saved::Duplicate(id)) => (StatusCode::CONFLICT, Json(json!({ "error": "this search is already saved", "existing": id }))).into_response(),
        Err(e) => internal(e).into_response(),
    }
}

async fn update(State(st): State<AppState>, Path(id): Path<String>, body: Bytes) -> Response {
    let (sch, id) = match sched(&st).and_then(|s| parse_id(&id).map(|id| (s, id))) {
        Ok(x) => x,
        Err(e) => return e.into_response(),
    };
    let patch = match saved::parse(&body, false) {
        Ok(p) => p,
        Err(e) => return rejected(e),
    };
    let now = sch.clock().now_ms();
    let res = st.store().with(|db| {
        db.transaction(|db| {
            let repo = db.scheduler();
            let Some(s) = repo.get(id)? else { return Ok(None) };
            let next = patch.apply(&s);
            if let Some(other) = repo.find_by_key(&next.query.key())?.filter(|o| o.id != id) {
                return Ok(Some(Saved::Duplicate(other.id)));
            }
            repo.update(id, &next, now)?;
            Ok(Some(Saved::Ok(id)))
        })
    });
    match res {
        Ok(Some(Saved::Ok(id))) => match one_view(&st, &sch, id) {
            Ok(v) => Json(v).into_response(),
            Err(e) => e.into_response(),
        },
        Ok(Some(Saved::Duplicate(other))) => (StatusCode::CONFLICT, Json(json!({ "error": "another saved search has this query", "existing": other }))).into_response(),
        Ok(Some(Saved::Full)) | Ok(None) => crate::server::not_found().into_response(),
        Err(e) => internal(e).into_response(),
    }
}

async fn remove(State(st): State<AppState>, Path(id): Path<String>, QueryParams(q): QueryParams<crate::gate_versions::Expect>) -> ApiResult<StatusCode> {
    let sch = sched(&st)?;
    let id = parse_id(&id)?;
    // The stage's own Delete: a run in progress is cancelled first, as before (its answers are not stored).
    if q.expect.is_none() {
        sch.cancel(id);
    }
    // The version a user-gated card showed (final-lows 3): checked and deleted in one transaction.
    let gone = st
        .store()
        .with(|db| {
            db.transaction(|db| {
                if q.expect.is_some() {
                    let Some(s) = db.scheduler().get(id)? else { return Ok(Ok(false)) };
                    if let Err(e) = crate::gate_versions::check(q.expect.as_deref(), &crate::gate_versions::saved_search(&s)) {
                        return Ok(Err(e));
                    }
                }
                Ok(Ok(db.scheduler().delete(id)?))
            })
        })
        .map_err(internal)??;
    if gone {
        // A run in progress is cancelled; its answers are not stored (with expect: once the version held).
        sch.cancel(id);
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(crate::server::not_found())
    }
}

async fn run_now(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let sch = sched(&st)?;
    let id = parse_id(&id)?;
    let out: RunOutcome = match sch.run(id, Trigger::Manual).await {
        Ok(o) => o,
        Err(RunError::NotFound) => return Err(crate::server::not_found()),
        Err(e @ (RunError::AlreadyRunning | RunError::NotDue)) => return Err(ApiError(StatusCode::CONFLICT, e.to_string())),
        Err(e @ RunError::Store(_)) => return Err(internal(e)),
    };
    let (run, notification) = st
        .store()
        .with(|db| {
            let repo = db.scheduler();
            let run = match out.run_id {
                Some(r) => repo.run(r)?.as_ref().map(run_view),
                None => None,
            };
            let n = match out.notification_id {
                Some(n) => repo.notification(n)?.as_ref().map(notification_view),
                None => None,
            };
            Ok((run, n))
        })
        .map_err(internal)?;
    let run = run.unwrap_or_else(|| json!({ "id": null, "status": out.status, "result_count": 0, "new_count": 0, "errors": [], "skipped": [], "note": out.note }));
    // The search may have been deleted meanwhile.
    let item = one_view(&st, &sch, id).ok();
    Ok(Json(json!({ "run": run, "notification": notification, "item": item })))
}

async fn cancel(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let sch = sched(&st)?;
    let id = parse_id(&id)?;
    Ok(Json(json!({ "cancelled": sch.cancel(id) })))
}

/// A stored job and its match as a Jobs result (the explanation is the pipeline's, as stored).
fn listing_of(j: &JobRecord, m: &JobMatch) -> Listing {
    let explanation: Option<Explanation> = serde_json::from_value(m.explanation.clone()).ok();
    let matched = explanation.as_ref().map(|e| e.matched.clone()).unwrap_or_default();
    Listing {
        id: j.id.clone(),
        title: j.title.clone(),
        company: j.company.clone(),
        location: j.location.clone(),
        remote: j.remote,
        url: j.url.clone(),
        source: j.source.clone(),
        posted: j.posted.clone(),
        tags: j.tags.clone(),
        description: j.description.clone(),
        fit: m.score,
        signals: matched.len(),
        matched,
        explanation,
        ..Default::default()
    }
}

async fn run_results(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    sched(&st)?;
    let id = parse_id(&id)?;
    let (run, mut results, events) = st
        .store()
        .with(|db| {
            let repo = db.scheduler();
            let Some(run) = repo.run(id)? else { return Ok(None) };
            let results: Vec<Listing> = repo.run_matches(id)?.iter().map(|(j, m)| listing_of(j, m)).collect();
            Ok(Some((run, results, db.jobs().feedback()?)))
        })
        .map_err(internal)?
        .ok_or_else(crate::server::not_found)?;
    let (dismissed, feedback) = crate::jobsearch_api::split_dismissed(&mut results, &events);
    let ranking = results.iter().chain(&dismissed).find_map(|l| l.explanation.as_ref()).map(|e| json!(e.ranking)).unwrap_or(json!("hand"));
    Ok(Json(json!({
        "run": run_view(&run),
        "results": results,
        "dismissed": dismissed,
        "feedback": feedback,
        "new": run.detail.new,
        "ranking": ranking,
    })))
}

async fn notifications(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    sched(&st)?;
    let (items, unread) = st
        .store()
        .with(|db| Ok((db.scheduler().notifications(NOTIFICATIONS_SHOWN)?, db.scheduler().unread_count()?)))
        .map_err(internal)?;
    Ok(Json(json!({ "items": items.iter().map(notification_view).collect::<Vec<_>>(), "unread": unread })))
}

async fn read_one(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let sch = sched(&st)?;
    let id = parse_id(&id)?;
    let now = sch.clock().now_ms();
    let (found, unread) = st.store().with(|db| Ok((db.scheduler().mark_read(id, now)?, db.scheduler().unread_count()?))).map_err(internal)?;
    if !found {
        return Err(crate::server::not_found());
    }
    Ok(Json(json!({ "ok": true, "unread": unread })))
}

async fn read_all(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let sch = sched(&st)?;
    let now = sch.clock().now_ms();
    let unread = st.store().with(|db| {
        db.scheduler().mark_all_read(now)?;
        db.scheduler().unread_count()
    });
    Ok(Json(json!({ "ok": true, "unread": unread.map_err(internal)? })))
}
