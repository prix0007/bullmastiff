//! `POST /api/jobs/search/more` (D25, "Load more results"): the next page of every source the
//! last search has not exhausted, de-duplicated against what it already returned, through the
//! same quick filters, eligibility, grouping and ranking. Only the new listings come back; the
//! hidden counts accumulate across pages.
//!
//! The search session (each source's page cursor, the URLs and roles already returned) is kept in
//! memory for the latest search only, for [`SESSION_TTL_MS`]. Requests go through the same polite
//! portal client (cache and per-portal rate limits) and the one-search-at-a-time permit.

use crate::jobsearch::{search_more, Board, Listing, MoreRequest, Query, SearchCursor, SearchRerank};
use crate::matching::preferences::Preferences;
use crate::matching::rerank::{self, RerankConfig, RerankContext};
use crate::portals::Selection;
use crate::server::{internal, ApiError, AppState};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

/// How long "Load more" can continue a search after it was last used.
pub const SESSION_TTL_MS: u64 = 30 * 60 * 1000;

/// [`SESSION_TTL_MS`], or `RESUME_SEARCH_SESSION_TTL_MS` (tests only).
fn session_ttl_ms() -> u64 {
    std::env::var("RESUME_SEARCH_SESSION_TTL_MS").ok().and_then(|v| v.trim().parse().ok()).unwrap_or(SESSION_TTL_MS)
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/jobs/search/more", post(more))
}

/// What "Load more" needs to continue a search.
pub struct Session {
    pub search_id: String,
    /// The search's number on this server (newer searches have higher numbers).
    pub seq: u64,
    pub query: Query,
    pub sel: Selection,
    pub watch: Vec<Board>,
    pub cursor: SearchCursor,
    /// When the search ran or "Load more" last used it (the TTL counts from here).
    pub used_ms: u64,
    /// An index search (job-index D8): "Load more" pages over the stored candidates.
    pub index: bool,
}

/// The latest search's session per Jobs stage (keyed by the stage's address, so two servers in
/// one process never share one).
fn sessions() -> &'static Mutex<HashMap<usize, Session>> {
    static S: OnceLock<Mutex<HashMap<usize, Session>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(HashMap::new()))
}

fn key(s: &crate::jobsearch_api::JobSearchState) -> usize {
    std::ptr::from_ref(s) as usize
}

/// Keep `session` unless a newer search's session is already there: a slow search that
/// finishes storing after a faster, later one never replaces it.
fn keep(all: &mut HashMap<usize, Session>, k: usize, session: Session) {
    if all.get(&k).is_none_or(|cur| cur.seq <= session.seq) {
        all.insert(k, session);
    }
}

/// Keep a search's session for "Load more" (replacing an older search's).
pub(crate) fn remember(s: &crate::jobsearch_api::JobSearchState, session: Session) {
    keep(&mut crate::server::lock(sessions()), key(s), session);
}

/// A refilter changed the search's quick filters: "Load more" runs later pages through them
/// (Track D). Nothing changes when `search_id` is not the session's search.
pub(crate) fn set_filters(s: &crate::jobsearch_api::JobSearchState, search_id: &str, filters: &crate::matching::preferences::SearchFilters) {
    if let Some(x) = crate::server::lock(sessions()).get_mut(&key(s)).filter(|x| x.search_id == search_id) {
        x.query.filters = filters.clone();
    }
}

/// Forget the session (after everything was deleted).
pub(crate) fn forget(s: &crate::jobsearch_api::JobSearchState) {
    crate::server::lock(sessions()).remove(&key(s));
}

fn stale() -> ApiError {
    ApiError(StatusCode::CONFLICT, "these results are no longer the latest search; search again".into())
}

/// A page's response body and its new (shown) listings, for the rerank scope and the pool.
struct Page {
    body: Value,
    shown: Vec<Listing>,
    pool: Vec<Listing>,
}

async fn more(State(st): State<AppState>, Json(req): Json<MoreRequest>) -> Response {
    match more_inner(st, req).await {
        Ok(v) => Json(v).into_response(),
        Err(r) => r,
    }
}

async fn more_inner(st: AppState, req: MoreRequest) -> Result<Value, Response> {
    let s = st.jobsearch().ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "job search is not enabled".into()).into_response())?;
    let permit = s.search_permit().ok_or_else(|| ApiError(StatusCode::CONFLICT, "a search is already running".into()).into_response())?;
    let now = crate::tracker::now_ms();
    let k = key(s);
    // Take the session out while its pages are fetched; it goes back with the moved cursors.
    let mut session = {
        let mut all = crate::server::lock(sessions());
        match all.remove(&k) {
            Some(x) if x.search_id == req.search_id && now.saturating_sub(x.used_ms) <= session_ttl_ms() => x,
            Some(x) => {
                if x.search_id != req.search_id {
                    all.insert(k, x);
                }
                return Err(stale().into_response());
            }
            None => return Err(stale().into_response()),
        }
    };
    // Used now: the TTL restarts.
    session.used_ms = now;
    let (prefs, _) = match crate::preferences_api::current(&st) {
        Ok(p) => p,
        Err(e) => {
            remember(s, session);
            return Err(internal(e).into_response());
        }
    };
    // The search's quick filters over the preferences saved now: when they no longer merge,
    // say which filter instead of continuing without them.
    let effective = match prefs.with_quick(&session.query.filters) {
        Ok((p, _)) => p,
        Err(e) => {
            remember(s, session);
            return Err(e.into_response());
        }
    };
    let connected = crate::preferences_api::connected(&st);
    let (paths, sources, ep, store) = s.parts();
    let res = tokio::task::spawn_blocking(move || -> (anyhow::Result<Page>, Session) {
        let _permit = permit;
        // The cursor moves only when the page was stored, so a Retry after a failure asks again.
        let before = session.cursor.clone();
        let body = page(&mut session, &paths, sources.as_ref(), &ep, &store, &prefs, &effective, connected);
        if body.is_err() {
            session.cursor = before;
        }
        (body, session)
    })
    .await
    .map_err(|e| internal(e).into_response())?;
    let (body, session) = res;
    let search_id = session.search_id.clone();
    // Back in place (also after a failure, so Retry works) unless a newer search replaced it.
    remember(s, session);
    let p = body.map_err(|e| internal(e).into_response())?;
    // The search's pool grows by this page (a refilter covers every page), and the next
    // `POST /api/jobs/rerank` for it ranks only this page's listings.
    s.extend_pool(&search_id, &p.pool);
    s.set_rank_scope(&search_id, &p.shown);
    Ok(p.body)
}

/// Fetch, filter and rank the next page of a session, and plan the Claude ranking of its new
/// listings only (cached grades applied inline).
#[allow(clippy::too_many_arguments)]
fn page(session: &mut Session, paths: &crate::engine::Paths, sources: &(dyn crate::fetch::Sources + Send + Sync), ep: &crate::jobsearch::Endpoints, store: &crate::store::SharedStore, prefs: &Preferences, effective: &Preferences, connected: bool) -> anyhow::Result<Page> {
    let (profile, lex) = paths.load()?;
    let profile_text = profile.full_plain_text();
    let scorer = store.with(|db| crate::learning::model::in_use(db, effective)).unwrap_or_else(|_| crate::matching::score::Scorer::in_use(effective, None));
    let mut r = if session.index {
        let now = crate::tracker::now_ms();
        let pq = crate::matching::query::parse(&session.query.q).unwrap_or_default();
        let index = store.with(|db| crate::jobs::index::candidates(db, &pq, now, crate::jobs::index::INDEX_CANDIDATES))?;
        let mut r = crate::jobsearch::search_index(&session.query, &session.watch, &lex, &profile_text, prefs, &scorer, &mut session.cursor, &index);
        r.has_more = session.cursor.has_more();
        r
    } else {
        search_more(&session.query, sources, ep, &session.watch, &lex, &profile_text, prefs, &scorer, &session.sel, &mut session.cursor)
    };
    let (_, events) = store.with(|db| db.transaction(|db| crate::jobsearch_api::persist(db, &session.query, &r)))?;
    let pool = std::mem::take(&mut r.pool);
    let (dismissed, feedback) = crate::jobsearch_api::split_dismissed(&mut r.results, &events);
    // The ranking plan (D16) over this page's new listings only.
    let summary = rerank::profile_summary(&profile);
    let today = rerank::today_utc();
    let cfg = RerankConfig { top_n: effective.rerank.top_n, timeout: rerank::before_show_timeout(), ..RerankConfig::default() };
    let ctx = RerankContext { profile_summary: &summary, prefs: effective, lex: &lex, today: &today };
    let rank_step = rerank::rank_new(&mut r.results, session.query.rerank == SearchRerank::Auto, connected, store, &cfg, &ctx);
    crate::jobsearch_api::excerpt_hidden(&mut r.filtered);
    let shown = r.results.clone();
    let new_ids = store.with(|db| crate::jobsearch_api::index_view(db, &r.results, crate::tracker::now_ms())).map(|(_, ids)| ids).unwrap_or_default();
    let body = json!({
        "new_ids": new_ids,
        "search_id": session.search_id,
        "results": r.results,
        "filtered": r.filtered,
        "filtered_counts": r.filtered_counts,
        "active_filters": r.active_filters,
        "grouped": r.grouped,
        "has_more": r.has_more,
        "exhausted": r.exhausted,
        "totals": r.totals,
        "errors": r.errors,
        "waiting": r.waiting,
        "searched": r.searched,
        "rank_step": rank_step,
        "dismissed": dismissed,
        "feedback": feedback,
    });
    Ok(Page { body, shown, pool })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(id: &str, seq: u64) -> Session {
        Session { search_id: id.into(), seq, query: Query::default(), sel: Selection::builtin(), watch: vec![], cursor: SearchCursor::default(), used_ms: 0, index: false }
    }

    #[test]
    fn a_slow_older_search_never_replaces_a_newer_session() {
        let mut all = HashMap::new();
        keep(&mut all, 1, session("s1", 1));
        keep(&mut all, 1, session("s2", 2));
        // Search 1 stores its session after search 2 did.
        keep(&mut all, 1, session("s1", 1));
        assert_eq!(all[&1].search_id, "s2");
        // "Load more" putting the same search back, and a newer search, still replace it.
        keep(&mut all, 1, session("s2", 2));
        keep(&mut all, 1, session("s3", 3));
        assert_eq!(all[&1].search_id, "s3");
    }
}
