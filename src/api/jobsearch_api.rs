//! Jobs stage API: search free public sources and the company watchlist, keep a shortlist
//! (the shortlist and the watchlist are kept in the store).
//!
//! Claude ranking before results (D14-D21):
//! - `POST /api/jobs/search` returns the stage-3 results with the ranking plan `rank_step`
//!   ([`rerank::plan`]; cached judgments applied inline when every top-N listing has one) and
//!   `rerank_offer` (D15);
//! - `POST /api/jobs/rerank {search_id, mode}` grades the last search's top N (20 s before
//!   results, 60 s on demand), joining a call for the same search already in flight;
//! - `POST /api/jobs/rerank/offer {answer}` stores the one-time offer's answer;
//! - `POST /api/jobs/refilter {search_id, filters}` re-runs stages 1-3 on the last search's pool
//!   with new quick filters: no portal request and no model call (cached judgments re-applied).
//!
//! "Load more" (`jobsmore_api`, D25) plans the ranking of a page's new listings only with
//! [`rerank::rank_new`], adds them to the search's pool and makes them the rerank's scope
//! ([`JobSearchState::set_rank_scope`]), so `POST /api/jobs/rerank` for that search sends only
//! those.

use crate::engine::Paths;
use crate::fetch::Sources;
use crate::jobsearch::{parse_watchlist, refilter, search_index, search_with_index, Endpoints, Listing, Query, RefilterRequest, SearchMode, SearchRerank, SearchResult};
use crate::matching::preferences::{Preferences, SearchFilters};
use crate::matching::rerank::{self, Flight, Flights, OfferAnswer, RerankConfig, RerankContext, RerankOfferRequest, RerankRequest};
use crate::store::jobs::{FeedbackEvent, FeedbackKind, JobRecord, NewMatch};
use crate::store::Store;
use std::collections::HashSet;
use crate::server::{bad, internal, ApiError, ApiResult, AppState};
use crate::store::SharedStore;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::sync::Arc;

const MAX_SHORTLIST: usize = 500;
pub(crate) const MAX_WATCHLIST_BYTES: usize = 20_000;
/// Characters of description sent for a listing hidden by the preferences.
const HIDDEN_EXCERPT: usize = 300;
/// Far above the largest valid search, refilter or offer body (every quick filter at its limit).
pub const MAX_JOBS_BODY: usize = 32 * 1024;
/// The most listings a search's pool keeps across its "Load more" pages (a refilter re-runs them).
const MAX_POOL: usize = 1_000;
/// The settings key of the one-time Claude ranking offer's answer (D15).
pub const OFFER_KEY: &str = "rerank_offer";

pub struct JobSearchConfig {
    pub paths: Paths,
    pub sources: Arc<dyn Sources + Send + Sync>,
    pub endpoints: Endpoints,
}

/// The last search, kept so the rerank reorders exactly what was shown and a refilter re-runs
/// stages 1-3 on what was fetched (never listings a client sends).
struct LastSearch {
    id: String,
    /// The rerank's scope: the best results in the stage-3 order (after a refilter, its results;
    /// after "more results", only the new listings).
    top: Vec<Listing>,
    /// The de-duplicated, query-matched listings before stage 1 (at most 300).
    pool: Vec<Listing>,
    query: Query,
    /// Watched board names (a ranking feature).
    watch: Vec<String>,
}

pub struct JobSearchState {
    cfg: JobSearchConfig,
    store: SharedStore,
    /// One search at a time (each fans out to several sources).
    searching: Arc<tokio::sync::Semaphore>,
    last: Arc<std::sync::Mutex<Option<LastSearch>>>,
    /// Rankings in flight by search: a Retry or "Rank with Claude" joins the running call, and a
    /// new search's ranking never waits for an old one (D18).
    flights: Flights,
    searches: std::sync::atomic::AtomicU64,
}

impl JobSearchState {
    /// The profile file (its places are where the user can work when nothing is saved).
    pub(crate) fn profile_path(&self) -> &std::path::Path {
        &self.cfg.paths.profile
    }

    pub fn new(mut cfg: JobSearchConfig, store: SharedStore) -> Self {
        // Feeds are cached and rate-limited per portal (no limits against the test fixture server,
        // which stands in for every portal at once).
        let limits = cfg.endpoints.base().is_none();
        cfg.sources = Arc::new(crate::portals::Polite::with_clock(cfg.sources, Arc::new(crate::tracker::now_ms), limits));
        JobSearchState {
            cfg,
            store,
            searching: Arc::new(tokio::sync::Semaphore::new(1)),
            last: Arc::new(std::sync::Mutex::new(None)),
            flights: Flights::default(),
            searches: std::sync::atomic::AtomicU64::new(0),
        }
    }

    /// Forget the last search's results (after everything was deleted).
    pub(crate) fn forget_last(&self) {
        *self.last.lock().unwrap_or_else(|e| e.into_inner()) = None;
        crate::jobsmore_api::forget(self);
    }

    /// The one-search-at-a-time permit, when free ("Load more" takes it too).
    pub(crate) fn search_permit(&self) -> Option<tokio::sync::OwnedSemaphorePermit> {
        self.searching.clone().try_acquire_owned().ok()
    }

    /// What "Load more" fetches with: the paths, the polite sources, the endpoints and the store.
    pub(crate) fn parts(&self) -> (Paths, Arc<dyn Sources + Send + Sync>, Endpoints, SharedStore) {
        (self.cfg.paths.clone(), self.cfg.sources.clone(), self.cfg.endpoints.clone(), self.store.clone())
    }

    /// The scheduler's runner over this stage's sources.
    pub(crate) fn pipeline_runner(&self, store: SharedStore) -> crate::scheduler_api::PipelineRunner {
        crate::scheduler_api::PipelineRunner { paths: self.cfg.paths.clone(), sources: self.cfg.sources.clone(), endpoints: self.cfg.endpoints.clone(), store }
    }

    /// The profile text the portal defaults read ("" when the profile cannot be read).
    pub(crate) fn profile_text(&self) -> String {
        self.cfg.paths.load().map(|(p, _)| p.full_plain_text()).unwrap_or_default()
    }

    /// Make `listings` (stage-3 order) the rerank's scope for `search_id`, so the next
    /// `POST /api/jobs/rerank` for it ranks only them: for "more results", pass only the new
    /// listings. False (nothing changed) when `search_id` is not the latest search.
    pub fn set_rank_scope(&self, search_id: &str, listings: &[Listing]) -> bool {
        let mut last = crate::server::lock(&self.last);
        match last.as_mut() {
            Some(l) if l.id == search_id => {
                l.top = listings.iter().take(*crate::matching::preferences::RERANK_TOP_N.end()).cloned().collect();
                true
            }
            _ => false,
        }
    }

    /// Add a "Load more" page's listings to `search_id`'s pool (a refilter re-runs every page),
    /// up to [`MAX_POOL`]. Nothing changes when `search_id` is not the latest search.
    pub(crate) fn extend_pool(&self, search_id: &str, listings: &[Listing]) {
        let mut last = crate::server::lock(&self.last);
        if let Some(l) = last.as_mut().filter(|l| l.id == search_id) {
            let room = MAX_POOL.saturating_sub(l.pool.len());
            let have: HashSet<String> = l.pool.iter().map(|x| x.id.clone()).collect();
            l.pool.extend(listings.iter().filter(|x| !have.contains(&x.id)).take(room).cloned());
        }
    }

    /// The last search's query (the assistant's "save this search", tasks 6.3).
    pub(crate) fn last_query(&self) -> Option<Query> {
        crate::server::lock(&self.last).as_ref().map(|l| l.query.clone())
    }

    /// The last search's query and its pool (before the preference filters), for the
    /// assistant's "why is this hidden" (tasks 6.3).
    pub(crate) fn last_pool(&self) -> Option<(Query, Vec<Listing>)> {
        crate::server::lock(&self.last).as_ref().map(|l| (l.query.clone(), l.pool.clone()))
    }

    /// Rankings in flight now (for tests and the review's bound check).
    pub fn rankings_in_flight(&self) -> usize {
        self.flights.len()
    }

    fn watchlist(&self) -> ApiResult<String> {
        self.store.with(|s| s.watchlist().get()).map_err(internal)
    }
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/jobs/search", post(run_search).layer(DefaultBodyLimit::max(MAX_JOBS_BODY)))
        .route("/api/jobs/refilter", post(run_refilter).layer(DefaultBodyLimit::max(MAX_JOBS_BODY)))
        .route("/api/jobs/rerank", post(run_rerank).layer(DefaultBodyLimit::max(MAX_JOBS_BODY)))
        .route("/api/jobs/rerank/offer", post(rerank_offer).layer(DefaultBodyLimit::max(MAX_JOBS_BODY)))
        .route("/api/jobs/shortlist", get(shortlist_get).post(shortlist_add))
        .route("/api/jobs/shortlist/{id}", delete(shortlist_remove))
        .route("/api/jobs/watchlist", get(watchlist_get).put(watchlist_put))
        .route("/api/jobs/listing/{id}", get(listing_get))
}

fn js(st: &AppState) -> ApiResult<&JobSearchState> {
    st.jobsearch().ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "job search is not enabled".into()))
}

fn rejected(field: &str, message: String) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": message, "field": field }))).into_response()
}

/// The first quick filter in `v["filters"]` that is not a valid [`SearchFilters`] field, as
/// (`filters.<name>`, message). Each field is tried alone, so the error names it.
fn filters_error(v: &Value) -> Option<(String, String)> {
    let f = v.get("filters")?;
    if f.is_null() {
        return None;
    }
    let Some(obj) = f.as_object() else { return Some(("filters".into(), "filters must be an object of quick filters".into())) };
    for (k, val) in obj {
        if let Err(e) = serde_json::from_value::<SearchFilters>(json!({ k: val })) {
            let name: String = k.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(40).collect();
            let text = e.to_string();
            let message = if text.starts_with("unknown field") {
                format!("filters.{name}: not a filter this version knows")
            } else {
                format!("filters.{name}: {}", text.split(" at line ").next().unwrap_or(&text).chars().take(160).collect::<String>())
            };
            return Some((format!("filters.{name}"), message));
        }
    }
    None
}

/// A JSON body with quick filters: 400 names the filter (`field: "filters.<name>"`) when one is
/// invalid.
fn parse_body<T: serde::de::DeserializeOwned>(body: &[u8], what: &str) -> Result<T, Response> {
    let v: Value = serde_json::from_slice(body).map_err(|_| bad(format!("send the {what} as a JSON object")).into_response())?;
    if let Some((field, message)) = filters_error(&v) {
        return Err(rejected(&field, message));
    }
    serde_json::from_value(v).map_err(|e| bad(format!("not a valid {what}: {}", e.to_string().chars().take(160).collect::<String>())).into_response())
}

/// Saved preferences with the per-search quick filters applied (400 names the filter).
fn with_quick(prefs: &Preferences, quick: &SearchFilters) -> Result<Preferences, Response> {
    prefs.with_quick(quick).map(|(p, _)| p).map_err(IntoResponse::into_response)
}

/// Today in days since 1970-01-01 (recency), as the search computes it.
fn today_days() -> Option<i64> {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok().map(|d| (d.as_secs() / 86_400) as i64)
}

/// Whether the one-time Claude ranking offer shows (D15): saved preferences with the ranking
/// off, Claude connected, not suppressed by `RESUME_RERANK_DEFAULT=off`, and not answered yet.
fn offer_shows(db: &Store, prefs: &Preferences, saved: bool, connected: bool) -> anyhow::Result<bool> {
    if !saved || prefs.rerank.enabled || !connected || crate::preferences_api::rerank_default_off() {
        return Ok(false);
    }
    Ok(db.settings().get(OFFER_KEY)?.is_none())
}

/// Hidden rows show no description: send an excerpt only.
pub(crate) fn excerpt_hidden(filtered: &mut [crate::matching::filter::Filtered]) {
    for f in filtered {
        if f.listing.description.chars().count() > HIDDEN_EXCERPT {
            f.listing.description = f.listing.description.chars().take(HIDDEN_EXCERPT - 1).chain(std::iter::once('…')).collect();
        }
    }
}

async fn run_search(State(st): State<AppState>, body: Bytes) -> Response {
    match search_inner(st, &body).await {
        Ok(v) => Json(v).into_response(),
        Err(r) => r,
    }
}

async fn search_inner(st: AppState, body: &[u8]) -> Result<Value, Response> {
    let s = js(&st).map_err(IntoResponse::into_response)?;
    let q: Query = parse_body(body, "search")?;
    if q.q.trim().is_empty() {
        return Err(bad("type what you're looking for, e.g. \"senior frontend react\"").into_response());
    }
    if q.q.chars().count() > 200 || q.location.as_ref().is_some_and(|l| l.chars().count() > 100) {
        return Err(bad("query too long").into_response());
    }
    let connected = crate::preferences_api::connected(&st);
    let (saved_prefs, prefs_saved) = crate::preferences_api::current(&st).map_err(|e| internal(e).into_response())?;
    let prefs = with_quick(&saved_prefs, &q.filters)?;
    // The permit moves into the blocking task, so it is held until the search really ends (even if the
    // browser goes away mid-search).
    let permit = s.searching.clone().try_acquire_owned().map_err(|_| ApiError(StatusCode::CONFLICT, "a search is already running".into()).into_response())?;
    let paths = s.cfg.paths.clone();
    let sources = s.cfg.sources.clone();
    let ep = s.cfg.endpoints.clone();
    let watch_text = s.watchlist().map_err(IntoResponse::into_response)?;
    let n = s.searches.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let search_id = format!("s{n}-{:x}", crate::tracker::now_ms());
    let rerank_info = json!({ "enabled": prefs.rerank.enabled, "top_n": prefs.rerank.top_n, "connected": connected });
    // The weights in use: the learned model only when the last retrain passed the gate and the
    // switch is on; otherwise the preference weights. A store problem keeps the hand weights.
    let scorer = s.store.with(|db| crate::learning::model::in_use(db, &prefs)).unwrap_or_else(|_| crate::matching::score::Scorer::in_use(&prefs, None));
    let ranking = scorer.ranking();
    let last = s.last.clone();
    let store = s.store.clone();
    let sid = search_id.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<(Value, crate::jobsmore_api::Session)> {
        let _permit = permit;
        let (profile, lex) = paths.load()?;
        let watch = parse_watchlist(&watch_text);
        let profile_text = profile.full_plain_text();
        // The enabled portals: their feeds are searched, the others are offered as links.
        let (sel, enabled) = store.with(|db| crate::portals::selection_for(db, &prefs, &profile_text))?;
        // job-index D8: the stored listings that may match (an FTS superset of the query), read
        // in one indexed query; an index search asks no source, a live one adds them to its first round.
        let now = crate::tracker::now_ms();
        let pq = crate::matching::query::parse(&q.q).unwrap_or_default();
        let (index, use_index) = store.with(|db| {
            let use_index = match q.mode {
                SearchMode::Index => true,
                SearchMode::Live => false,
                SearchMode::Auto => crate::jobs::index::ready(db, now)?,
            };
            let index = if use_index { crate::jobs::index::candidates(db, &pq, now, crate::jobs::index::INDEX_CANDIDATES)? } else { crate::jobs::index::company_candidates(db, &pq, now, crate::jobs::index::INDEX_CANDIDATES)? };
            Ok((index, use_index))
        })?;
        let mut r = if use_index {
            let mut cursor = crate::jobsearch::SearchCursor::default();
            let mut r = search_index(&q, &watch.boards, &lex, &profile_text, &prefs, &scorer, &mut cursor, &index);
            r.has_more = cursor.has_more();
            r.cursor = cursor;
            r
        } else {
            search_with_index(&q, sources.as_ref(), &ep, &watch.boards, &lex, &profile_text, &prefs, &scorer, &HashSet::new(), &sel, &index)
        };
        drop(index);
        // D25: keep the paging cursors for "Load more".
        let session = crate::jobsmore_api::Session { search_id: sid.clone(), seq: n, query: q.clone(), sel: sel.clone(), watch: watch.boards.clone(), cursor: std::mem::take(&mut r.cursor), used_ms: crate::tracker::now_ms(), index: use_index };
        let also = crate::portals::also_links(&enabled, &q.q, q.location.as_deref());
        // Keep what was scored (the feedback snapshot and later the scheduler read it), then
        // move dismissed listings out of the results.
        let (_, events) = store.with(|db| {
            crate::portals::record_status(db, &r, crate::tracker::now_ms())?;
            db.transaction(|db| persist(db, &q, &r))
        })?;
        let pool = std::mem::take(&mut r.pool);
        let (dismissed, feedback) = split_dismissed(&mut r.results, &events);
        let top = r.results.iter().take(*crate::matching::preferences::RERANK_TOP_N.end()).cloned().collect();
        // The ranking plan (D16): cached judgments are applied here when every top listing has one.
        let summary = rerank::profile_summary(&profile);
        let today = rerank::today_utc();
        let cfg = RerankConfig { top_n: prefs.rerank.top_n, timeout: rerank::before_show_timeout(), ..RerankConfig::default() };
        let ctx = RerankContext { profile_summary: &summary, prefs: &prefs, lex: &lex, today: &today };
        let rank_step = rerank::plan(&mut r.results, q.rerank == SearchRerank::Auto, connected, &store, &cfg, &ctx);
        let offer = store.with(|db| offer_shows(db, &saved_prefs, prefs_saved, connected)).unwrap_or(false);
        let watch_names = watch.boards.iter().map(|b| b.name().to_string()).collect();
        let mode = if use_index { "index" } else { "live" };
        *crate::server::lock(&last) = Some(LastSearch { id: sid.clone(), top, pool, query: q, watch: watch_names });
        excerpt_hidden(&mut r.filtered);
        let (index_status, new_ids) = store.with(|db| index_view(db, &r.results, now))?;
        Ok((json!({
            "mode": mode,
            "index": index_status,
            "new_ids": new_ids,
            "results": r.results,
            "errors": r.errors,
            "waiting": r.waiting,
            "searched": r.searched,
            "watchlist_invalid": watch.invalid,
            "filtered": r.filtered,
            "filtered_counts": r.filtered_counts,
            "active_filters": r.active_filters,
            "query": r.query,
            "grouped": r.grouped,
            "did_you_mean": r.did_you_mean,
            "rank_step": rank_step,
            "rerank_offer": { "show": offer },
            "preferences_saved": prefs_saved,
            "search_id": sid,
            "rerank": rerank_info,
            "ranking": ranking,
            "dismissed": dismissed,
            "feedback": feedback,
            "also": also,
            "has_more": r.has_more,
            "exhausted": r.exhausted,
            "totals": r.totals,
            "regions_in_use": crate::preferences_api::regions_in_use(&prefs),
        }), session))
    })
    .await
    .map_err(|e| internal(e).into_response())?
    .map_err(|e| internal(e).into_response())?;
    let (res, session) = res;
    crate::jobsmore_api::remember(s, session);
    Ok(res)
}

async fn run_refilter(State(st): State<AppState>, body: Bytes) -> Response {
    match refilter_inner(st, &body).await {
        Ok(v) => Json(v).into_response(),
        Err(r) => r,
    }
}

fn stale() -> ApiError {
    ApiError(StatusCode::CONFLICT, "these results are no longer the latest search; search again".into())
}

/// Stages 1-3 again on the last search's pool with new quick filters (D8): no portal request
/// and no model call. Cached judgments of the new top N are re-applied, and `unjudged_top` says
/// how many have none ("Rank N more with Claude").
async fn refilter_inner(st: AppState, body: &[u8]) -> Result<Value, Response> {
    let s = js(&st).map_err(IntoResponse::into_response)?;
    let req: RefilterRequest = parse_body(body, "refilter")?;
    let (sid, quick) = (req.search_id.clone(), req.filters.clone());
    let (pool, query, watch) = {
        let last = crate::server::lock(&s.last);
        match last.as_ref() {
            Some(l) if l.id == req.search_id => (l.pool.clone(), l.query.clone(), l.watch.clone()),
            _ => return Err(stale().into_response()),
        }
    };
    let (saved_prefs, _) = crate::preferences_api::current(&st).map_err(|e| internal(e).into_response())?;
    let prefs = with_quick(&saved_prefs, &req.filters)?;
    let scorer = s.store.with(|db| crate::learning::model::in_use(db, &prefs)).unwrap_or_else(|_| crate::matching::score::Scorer::in_use(&prefs, None));
    let paths = s.cfg.paths.clone();
    let store = s.store.clone();
    let last = s.last.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let (profile, lex) = paths.load()?;
        let profile_text = profile.full_plain_text();
        let q = Query { filters: req.filters.clone(), ..query };
        let mut r = refilter(&pool, &q, &prefs, &lex, &profile_text, &watch, today_days(), &scorer);
        let events = store.with(|db| db.jobs().feedback())?;
        let (dismissed, feedback) = split_dismissed(&mut r.results, &events);
        let top: Vec<Listing> = r.results.iter().take(*crate::matching::preferences::RERANK_TOP_N.end()).cloned().collect();
        let unjudged_top = if prefs.rerank.enabled {
            let summary = rerank::profile_summary(&profile);
            let today = rerank::today_utc();
            let cfg = RerankConfig { top_n: prefs.rerank.top_n, ..RerankConfig::default() };
            let ctx = RerankContext { profile_summary: &summary, prefs: &prefs, lex: &lex, today: &today };
            rerank::apply_cached(&mut r.results, &store, &cfg, &ctx)
        } else {
            0
        };
        // The rerank now ranks what this refilter shows (same search id).
        if let Some(l) = crate::server::lock(&last).as_mut().filter(|l| l.id == req.search_id) {
            l.top = top;
        }
        excerpt_hidden(&mut r.filtered);
        Ok(json!({
            "search_id": req.search_id,
            "results": r.results,
            "filtered": r.filtered,
            "filtered_counts": r.filtered_counts,
            "active_filters": r.active_filters,
            "did_you_mean": r.did_you_mean,
            "unjudged_top": unjudged_top,
            "dismissed": dismissed,
            "feedback": feedback,
            "regions_in_use": crate::preferences_api::regions_in_use(&prefs),
        }))
    })
    .await
    .map_err(|e| internal(e).into_response())?
    .map_err(|e| internal(e).into_response())?;
    // "Load more" continues with the filters the HUD now shows.
    crate::jobsmore_api::set_filters(s, &sid, &quick);
    Ok(res)
}

/// The one-time Claude ranking offer's answer (D15): stored once in settings; "on" also saves
/// the ranking on. A second answer changes nothing and returns the preferences as they are.
async fn rerank_offer(State(st): State<AppState>, Json(req): Json<RerankOfferRequest>) -> ApiResult<Json<Value>> {
    let connected = crate::preferences_api::connected(&st);
    let store = st.store().clone();
    let prefs = tokio::task::spawn_blocking(move || {
        store.with(|db| {
            db.transaction(|db| {
                let defaults = Preferences::default_for(connected);
                let mut p = db.preferences().get_over(&defaults)?.unwrap_or(defaults);
                if db.settings().get(OFFER_KEY)?.is_some() {
                    return Ok(p);
                }
                let answer = match req.answer {
                    OfferAnswer::On => "on",
                    OfferAnswer::NotNow => "not_now",
                };
                db.settings().set(OFFER_KEY, &json!({ "answer": answer, "ms": crate::tracker::now_ms() }))?;
                if req.answer == OfferAnswer::On {
                    p.rerank.enabled = true;
                    db.preferences().set(&p)?;
                }
                Ok(p)
            })
        })
    })
    .await
    .map_err(internal)?
    .map_err(internal)?;
    Ok(Json(json!({ "ok": true, "preferences": prefs })))
}

/// The index status a search response carries (D8) and which of `results` are New since the
/// previous visit to Jobs (D13).
pub(crate) fn index_view(db: &Store, results: &[Listing], now: u64) -> anyhow::Result<(Value, Vec<String>)> {
    let summary = crate::jobs::index::summary(db, now)?;
    let visit = crate::jobs::index::visit(db)?;
    let new_ids = if visit.previous_ms == 0 {
        vec![]
    } else {
        let ids: Vec<String> = results.iter().map(|l| l.id.clone()).collect();
        let seen = crate::jobs::index::first_seen(db, &ids)?;
        ids.into_iter().filter(|id| seen.get(id).is_some_and(|t| *t > visit.previous_ms)).collect()
    };
    Ok((json!(summary), new_ids))
}

/// Store a search: one `search_runs` row, each ranked result as a job (refreshed when seen
/// before; an index search's results are already stored and keep their seen times) and its score
/// as a match with the 8 feature values. Returns the run id and all feedback events. Shared by
/// the HUD and the MCP `search_jobs` tool.
pub fn persist(db: &Store, q: &Query, r: &SearchResult) -> anyhow::Result<(i64, Vec<FeedbackEvent>)> {
    let jobs = db.jobs();
    let now = crate::tracker::now_ms();
    let query = json!({ "q": q.q.trim(), "location": q.location, "remote_only": q.remote_only });
    let run = jobs.start_run(&query, now)?;
    for l in &r.results {
        if !r.from_index {
            jobs.upsert(&JobRecord::from_listing(l, now))?;
        }
        let (features, explanation) = match &l.explanation {
            Some(e) => (crate::learning::feedback::snapshot_of(&e.features), serde_json::to_value(e)?),
            None => (json!({}), json!({})),
        };
        jobs.record_match(&NewMatch { job_id: l.id.clone(), search_run_id: Some(run), score: l.fit, features, explanation, scored_ms: now })?;
    }
    let errors: Vec<String> = r.errors.iter().map(|e| format!("{}: {}", e.source, e.error)).collect();
    jobs.finish_run(run, crate::tracker::now_ms(), r.results.len(), &errors)?;
    backfill_saves(db, &r.results, now)?;
    Ok((run, jobs.feedback()?))
}

/// A listing on the saved list from before feedback events (saved through the shortlist route or
/// imported) gets its Save event the first time a search shows it, so its Save shows pressed and
/// Dismiss and Undo treat it like any other save. A dismissed listing keeps its Dismiss.
fn backfill_saves(db: &Store, results: &[Listing], now: u64) -> anyhow::Result<()> {
    use crate::learning::feedback;
    let events = db.jobs().feedback()?;
    let has_choice: HashSet<&str> = events.iter().filter(|e| matches!(e.kind, FeedbackKind::Save | FeedbackKind::Dismiss)).filter_map(|e| e.job_id.as_deref()).collect();
    let saved = db.shortlist();
    for l in results.iter().filter(|l| !has_choice.contains(l.id.as_str())) {
        if saved.contains(&l.id)? {
            feedback::record(db, Some(&l.id), None, FeedbackKind::Save, now)?;
        }
    }
    Ok(())
}

/// Move the dismissed listings out of `results` (order kept) and map each listing of this search
/// that has a Save or Dismiss to those events' ids, for the buttons' pressed state and undo.
pub fn split_dismissed(results: &mut Vec<Listing>, events: &[FeedbackEvent]) -> (Vec<Listing>, Map<String, Value>) {
    let mut by_job: Map<String, Value> = Map::new();
    let shown: HashSet<&str> = results.iter().map(|l| l.id.as_str()).collect();
    for e in events.iter().filter(|e| matches!(e.kind, FeedbackKind::Save | FeedbackKind::Dismiss)) {
        if let Some(j) = e.job_id.as_deref().filter(|j| shown.contains(j)) {
            let entry = by_job.entry(j.to_string()).or_insert_with(|| json!({}));
            entry[if e.kind == FeedbackKind::Save { "save" } else { "dismiss" }] = json!(e.id);
        }
    }
    let (dismissed, kept): (Vec<Listing>, Vec<Listing>) = std::mem::take(results).into_iter().partition(|l| by_job.get(&l.id).is_some_and(|f| f.get("dismiss").is_some()));
    *results = kept;
    (dismissed, by_job)
}

/// Stage 4 on the last search: Claude's grades reorder the top N (only listings without a
/// cached judgment are sent), or the stage-3 order with a D19 notice. `mode: "before_show"`
/// waits at most 20 s, `"on_demand"` 60 s; a call for the same search already in flight is
/// joined. Nothing is sent while the switch is off, and only that search's own listings can be
/// reordered.
async fn run_rerank(State(st): State<AppState>, Json(req): Json<RerankRequest>) -> ApiResult<Json<Value>> {
    let s = js(&st)?;
    let mut top = {
        let last = crate::server::lock(&s.last);
        match last.as_ref() {
            Some(l) if l.id == req.search_id => l.top.clone(),
            _ => return Err(stale()),
        }
    };
    let (prefs, _) = crate::preferences_api::current(&st).map_err(internal)?;
    let provider = if prefs.rerank.enabled { st.ai_provider() } else { None };
    let paths = s.cfg.paths.clone();
    let store = s.store.clone();
    let flights = s.flights.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let (profile, lex) = paths.load()?;
        let summary = rerank::profile_summary(&profile);
        let today = rerank::today_utc();
        let cfg = RerankConfig { top_n: prefs.rerank.top_n, timeout: rerank::timeout_for(req.mode), ..RerankConfig::default() };
        let ctx = RerankContext { profile_summary: &summary, prefs: &prefs, lex: &lex, today: &today };
        let out = rerank::run_with(&mut top, provider, &store, &cfg, &ctx, Some(Flight { flights: &flights, search_id: &req.search_id }));
        let judged: Vec<&Listing> = top.iter().filter(|l| l.rerank.is_some()).collect();
        Ok(json!({
            "status": out.status,
            "message": out.message,
            "retry": out.status.retry(),
            "top_n": cfg.top_n,
            "order": judged.iter().map(|l| l.id.as_str()).collect::<Vec<_>>(),
            "reranked": judged.iter().filter_map(|l| l.rerank.as_ref().map(|r| json!({ "id": l.id, "reason": r.reason, "from": r.from, "to": r.to, "fit": r.fit }))).collect::<Vec<_>>(),
            "usage": { "used": out.used, "cap": out.cap },
            "fallback": out.fallback,
            "notice": out.notice,
            "elapsed_ms": out.elapsed_ms,
            "sent": out.sent,
            "cached": out.cached,
        }))
    })
    .await
    .map_err(internal)?
    .map_err(internal)?;
    Ok(Json(res))
}

async fn shortlist_get(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let s = js(&st)?;
    let items = s.store.with(|db| db.shortlist().list()).map_err(internal)?;
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
struct AddReq {
    listing: Listing,
}

async fn shortlist_add(State(st): State<AppState>, Json(req): Json<AddReq>) -> ApiResult<Json<Value>> {
    let s = js(&st)?;
    let mut l = req.listing;
    let u = url::Url::parse(&l.url).map_err(|_| bad("not a valid listing link"))?;
    if !matches!(u.scheme(), "http" | "https") || l.url.len() > 2000 || l.title.trim().is_empty() {
        return Err(bad("only http(s) listings with a title can be shortlisted"));
    }
    l.title = l.title.chars().take(200).collect();
    l.company = l.company.chars().take(120).collect();
    l.location = l.location.chars().take(120).collect();
    l.source = l.source.chars().take(80).collect();
    l.description = l.description.chars().take(20_000).collect();
    l.matched.truncate(12);
    l.tags.truncate(20);
    l.notes.truncate(5);
    l.notes.iter_mut().for_each(|n| *n = n.chars().take(200).collect());
    // The explanation is the pipeline's, never a client's: it is not stored with the shortlist.
    l.explanation = None;
    l.rerank = None;
    l.salary = l.salary.filter(|s| s.currency.len() == 3 && s.currency.chars().all(|c| c.is_ascii_uppercase()) && s.min <= s.max);
    l.id = {
        // Re-derive the id server-side from the URL.
        let mut h: u64 = 0xcbf29ce484222325;
        for b in l.url.trim().split('#').next().unwrap_or_default().trim_end_matches('/').to_ascii_lowercase().bytes() {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        format!("{h:016x}")
    };
    // The size check and the insert happen in one transaction.
    let count = s
        .store
        .with(|db| {
            db.transaction(|db| {
                let shortlist = db.shortlist();
                let n = shortlist.count()?;
                if shortlist.contains(&l.id)? {
                    return Ok(Ok(n));
                }
                if n >= MAX_SHORTLIST {
                    return Ok(Err(bad("the shortlist is full (500); remove some first")));
                }
                shortlist.add(&l)?;
                Ok(Ok(n + 1))
            })
        })
        .map_err(internal)??;
    Ok(Json(json!({ "ok": true, "count": count })))
}

async fn shortlist_remove(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let s = js(&st)?;
    if id.len() != 16 || !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(bad("bad id"));
    }
    let count = s
        .store
        .with(|db| {
            db.transaction(|db| {
                db.shortlist().remove(&id)?;
                // Taking a listing off the saved list takes back its Save.
                db.jobs().delete_feedback_for(&id, FeedbackKind::Save)?;
                db.shortlist().count()
            })
        })
        .map_err(internal)?;
    Ok(Json(json!({ "ok": true, "count": count })))
}

async fn watchlist_get(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let s = js(&st)?;
    let text = s.watchlist()?;
    let w = parse_watchlist(&text);
    Ok(Json(json!({ "text": text, "boards": w.boards, "invalid": w.invalid })))
}

#[derive(Deserialize)]
struct WatchReq {
    text: String,
}

async fn watchlist_put(State(st): State<AppState>, Json(req): Json<WatchReq>) -> ApiResult<Json<Value>> {
    let s = js(&st)?;
    if req.text.len() > MAX_WATCHLIST_BYTES || req.text.contains('\0') {
        return Err(bad("watchlist too long"));
    }
    s.store.with(|db| db.watchlist().set(&req.text)).map_err(internal)?;
    let w = parse_watchlist(&req.text);
    Ok(Json(json!({ "ok": true, "boards": w.boards, "invalid": w.invalid })))
}

/// `GET /api/jobs/listing/{id}` (harden-assistant H5): one stored listing, so Go to item can show
/// a listing the current results don't hold. 404 when there is none.
async fn listing_get(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    if id.is_empty() || id.len() > 200 || id.chars().any(char::is_control) {
        return Err(ApiError(StatusCode::BAD_REQUEST, "invalid listing id".into()));
    }
    let st2 = st.clone();
    let found = tokio::task::spawn_blocking(move || crate::api::assistant_jobs::listing_for(&st2, &id)).await.map_err(internal)?;
    match found {
        Ok(l) => Ok(Json(json!({ "listing": l }))),
        Err(_) => Err(ApiError(StatusCode::NOT_FOUND, "There's no such listing any more.".into())),
    }
}
