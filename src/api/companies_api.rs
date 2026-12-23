//! Settings → Job sources → Companies (job-index phase A, D15): the company list and its boards'
//! health, Add company (resolve, then confirm), pause, Remove with Undo, Retry, and the manual
//! "Refresh companies" pass.
//!
//! - `GET /api/companies?q=&category=&status=` the list (not removed), counts and categories
//! - `POST /api/companies/resolve {input}` a board for a link, `ats:slug` or a name; saves nothing
//! - `POST /api/companies {ats, slug, name}` add (the confirm step); 409 when already listed
//! - `PATCH /api/companies/{id} {enabled}` pause or resume
//! - `DELETE /api/companies/{id}` remove (kept as removed, so Undo and app updates work)
//! - `POST /api/companies/{id}/restore` Undo a remove
//! - `POST /api/companies/{id}/retry` fetch a failing or gone board again now
//! - `POST /api/companies/restore-seed` bring back every removed starter company
//! - `POST /api/jobs/index/refresh` start (or join) a refresh; `GET /api/jobs/index/status`;
//!   `POST /api/jobs/index/cancel`
//!
//! Every board request names only the board and goes through the per-host [`HostGate`]; a name
//! probe sends at most [`MAX_PROBES`] requests.

use crate::fetch::Sources;
use crate::jobs::companies::{self, Input, SeedCompany};
use crate::jobs::feeds::{self, Ats, CompanyBoard, FetchOutcome, HostGate, Validators};
use crate::engine::Paths;
use crate::jobs::index::{self, Refresh};
use crate::scheduler::index::{IndexRefresher, RefreshPass};
use crate::store::companies::IndexRun;
use crate::jobsearch::Endpoints;
use crate::server::{internal, ApiError, ApiResult, AppState};
use crate::store::companies::{Company, NewCompany, SourceState};
use crate::store::{SharedStore, Store};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

/// The most board requests one name lookup may send (D15).
pub const MAX_PROBES: usize = 8;
const MAX_NAME: usize = 120;

pub struct CompaniesConfig {
    /// The starter list merged at start.
    pub seed: Vec<SeedCompany>,
    /// The least time between two requests to one ATS host (1 s in the app).
    pub gap: Duration,
}

pub struct CompaniesState {
    seed: Vec<SeedCompany>,
    gate: Arc<HostGate>,
    store: SharedStore,
    sources: Arc<dyn Sources + Send + Sync>,
    endpoints: Endpoints,
    /// The index refresh (one at a time; the background loop and Refresh now share it).
    refresher: Arc<IndexRefresher>,
    paths: Option<Paths>,
    /// The aggregators (phase E), once their key store is set ([`AppState::enable_aggregators`]).
    aggregators: Arc<std::sync::OnceLock<Arc<crate::jobs::aggregators::Aggregators>>>,
}

/// The app's refresh pass (D6): company boards with their details, then the board feeds asked for
/// the saved and recent queries (D9).
pub struct AppRefreshPass {
    store: SharedStore,
    sources: Arc<dyn Sources + Send + Sync>,
    endpoints: Endpoints,
    gate: Arc<HostGate>,
    paths: Option<Paths>,
    aggregators: Arc<std::sync::OnceLock<Arc<crate::jobs::aggregators::Aggregators>>>,
}

impl RefreshPass for AppRefreshPass {
    fn run(&self, ctl: &Refresh) -> anyhow::Result<IndexRun> {
        // The board feeds the user has on, asked only for the refresh queries.
        let (feeds, queries, place) = match &self.paths {
            Some(paths) => {
                let profile = paths.load().ok().map(|(p, _)| p);
                let profile_text = profile.as_ref().map(|p| p.full_plain_text()).unwrap_or_default();
                let location = profile.as_ref().and_then(|p| p.basics.location.clone());
                self.store.with(|db| {
                    let prefs = db.preferences().get()?.unwrap_or_default();
                    let (sel, _) = crate::portals::selection_for(db, &prefs, &profile_text)?;
                    Ok((sel.feeds, index::refresh_queries(db)?, crate::jobs::aggregators::config(db, location.as_deref())?))
                })?
            }
            None => (vec![], vec![], self.store.with(|db| crate::jobs::aggregators::config(db, None))?),
        };
        let agg = self.aggregators.get().cloned();
        let deps = index::RefreshDeps {
            store: &self.store,
            sources: self.sources.as_ref(),
            ep: &self.endpoints,
            gate: &self.gate,
            feeds,
            queries,
            aggregators: agg.as_deref().map(|a| (a, place)),
        };
        index::refresh_all(&deps, ctl, &crate::tracker::now_ms)
    }
}

impl CompaniesState {
    pub fn new(cfg: CompaniesConfig, store: SharedStore, sources: Arc<dyn Sources + Send + Sync>, endpoints: Endpoints, paths: Option<Paths>) -> anyhow::Result<Self> {
        store.with(|db| companies::ensure_ready(db, &cfg.seed, crate::tracker::now_ms()))?;
        let gate = Arc::new(HostGate::new(cfg.gap));
        // Bring the FTS rows up to date off the request path (a fresh V15 queues every listing).
        let s2 = store.clone();
        std::thread::spawn(move || {
            if let Err(e) = s2.with(index::sync_fts) {
                eprintln!("job index: could not build the search index: {e:#}");
            }
        });
        let aggregators = Arc::new(std::sync::OnceLock::new());
        let pass = Arc::new(AppRefreshPass { store: store.clone(), sources: sources.clone(), endpoints: endpoints.clone(), gate: gate.clone(), paths: paths.clone(), aggregators: aggregators.clone() });
        let refresher = Arc::new(IndexRefresher::new(store.clone(), Arc::new(crate::scheduler::clock::SystemClock), pass));
        Ok(CompaniesState { seed: cfg.seed, gate, store, sources, endpoints, refresher, aggregators, paths })
    }

    /// Turn on the aggregators with their key store (the system keychain in the app).
    pub fn enable_aggregators(&self, secrets: Arc<dyn crate::mail::SecretStore>) -> anyhow::Result<()> {
        let a = Arc::new(crate::jobs::aggregators::Aggregators::new(secrets, crate::jobs::aggregators::GAP));
        self.aggregators.set(a).map_err(|_| anyhow::anyhow!("the aggregators are already enabled"))
    }

    pub(crate) fn aggregators(&self) -> Option<Arc<crate::jobs::aggregators::Aggregators>> {
        self.aggregators.get().cloned()
    }

    pub(crate) fn parts(&self) -> (SharedStore, Arc<dyn Sources + Send + Sync>, Endpoints, Option<Paths>) {
        (self.store.clone(), self.sources.clone(), self.endpoints.clone(), self.paths.clone())
    }

    /// The index refresher (the server starts its background loop).
    pub fn refresher(&self) -> &Arc<IndexRefresher> {
        &self.refresher
    }
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/companies", get(list).post(add))
        .route("/api/companies/resolve", post(resolve))
        .route("/api/companies/restore-seed", post(restore_seed))
        .route("/api/companies/{id}", patch(set_enabled).delete(remove))
        .route("/api/companies/{id}/restore", post(restore))
        .route("/api/companies/{id}/retry", post(retry))
        .route("/api/jobs/index/refresh", post(refresh))
        .route("/api/jobs/index/status", get(status))
        .route("/api/jobs/index/cancel", post(cancel))
        .route("/api/jobs/index/settings", get(settings_get).put(settings_put))
        .route("/api/jobs/visit", post(visit_open))
        .route("/api/jobs/visit/seen", post(visit_seen))
}

fn cs(st: &AppState) -> ApiResult<&CompaniesState> {
    st.companies().ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "the company list is not enabled".into()))
}

/// 400 (or another status) naming the field.
fn field_error(status: StatusCode, field: &str, message: impl Into<String>) -> Response {
    (status, Json(json!({ "error": message.into(), "field": field }))).into_response()
}

fn err(e: ApiError) -> Response {
    e.into_response()
}

// ------------------------------------------------------------------ the list

/// A company's status in the list: paused, gone, failing (in backoff), suspect or enabled.
fn status_of(c: &Company, s: Option<&SourceState>) -> &'static str {
    if !c.enabled {
        return "paused";
    }
    match s.and_then(|s| s.last_status.as_deref()) {
        Some("gone") => "gone",
        Some("error") => "failing",
        Some("suspect") => "suspect",
        _ => "enabled",
    }
}

fn view(c: &Company, s: Option<&SourceState>, open: Option<usize>) -> Value {
    let ats = Ats::parse(&c.ats);
    let last_fetch = s.and_then(|s| {
        s.last_attempt_ms.map(|at| {
            json!({
                "at_ms": at,
                "status": s.last_status,
                "error": s.last_error,
                "ok_ms": s.last_ok_ms,
            })
        })
    });
    json!({
        "id": c.id,
        "name": c.name,
        "ats": c.ats,
        "ats_label": ats.map(Ats::label).unwrap_or_default(),
        "slug": c.slug,
        "category": c.category,
        "region": c.region,
        "origin": c.origin,
        "enabled": c.enabled,
        "watched": c.watched,
        "status": status_of(c, s),
        "board_url": ats.map(|a| a.board_url(&c.slug)).unwrap_or_default(),
        "open_count": open.unwrap_or(0),
        "last_fetch": last_fetch,
        "failures": s.map(|s| s.failures).unwrap_or(0),
        "retry_at_ms": s.and_then(|s| s.retry_at_ms),
    })
}

fn one(db: &Store, c: &Company) -> anyhow::Result<Value> {
    let s = db.index_sources().get(&c.source_key())?;
    let open = index::open_counts(db)?.get(&c.source_key()).copied();
    Ok(view(c, s.as_ref(), open))
}

#[derive(Deserialize, Default)]
struct ListQuery {
    #[serde(default)]
    q: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    status: String,
}

async fn list(State(st): State<AppState>, Query(f): Query<ListQuery>) -> Response {
    let s = match cs(&st) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    let store = s.store.clone();
    let running = s.refresher.running().map(|r| r.progress());
    let res = tokio::task::spawn_blocking(move || {
        store.with(|db| {
            let all = db.companies().list()?;
            let states = db.index_sources().all()?;
            let opens = index::open_counts(db)?;
            let last_run = db.index_runs().last()?;
            Ok((all, states, opens, last_run))
        })
    })
    .await;
    let (all, states, opens, last_run) = match res {
        Ok(Ok(x)) => x,
        Ok(Err(e)) => return err(internal(e)),
        Err(e) => return err(internal(e)),
    };
    let needle = f.q.trim().to_lowercase();
    let mut counts = json!({ "total": all.len(), "enabled": 0, "paused": 0, "failing": 0, "gone": 0 });
    let mut categories: Vec<String> = companies::CATEGORIES.iter().map(|c| c.to_string()).filter(|c| all.iter().any(|x| &x.category == c)).collect();
    for c in &all {
        if !categories.contains(&c.category) {
            categories.push(c.category.clone());
        }
    }
    let mut out = vec![];
    for c in &all {
        let state = states.get(&c.source_key());
        let status = status_of(c, state);
        let bucket = match status {
            "paused" => "paused",
            "gone" => "gone",
            "failing" => "failing",
            _ => "enabled",
        };
        counts[bucket] = json!(counts[bucket].as_u64().unwrap_or(0) + 1);
        if bucket != "enabled" && bucket != "paused" {
            // Failing and gone boards are still switched on.
            counts["enabled"] = json!(counts["enabled"].as_u64().unwrap_or(0) + 1);
        }
        let hay = format!("{} {} {} {} {}", c.name, c.slug, c.ats, c.category, c.region).to_lowercase();
        if !needle.is_empty() && !needle.split_whitespace().all(|w| hay.contains(w)) {
            continue;
        }
        if !f.category.is_empty() && f.category != c.category {
            continue;
        }
        if !f.status.is_empty() && f.status != status && !(f.status == "enabled" && c.enabled) {
            continue;
        }
        out.push(view(c, state, opens.get(&c.source_key()).copied()));
    }
    Json(json!({ "companies": out, "counts": counts, "categories": categories, "last_run": last_run, "refresh": running })).into_response()
}

// ------------------------------------------------------------------ Add company

#[derive(Deserialize)]
struct ResolveReq {
    input: String,
}

/// What one look at a board says: its open roles, its own company name, and (SmartRecruiters)
/// its identifier with the board's own case.
struct Count {
    open: usize,
    name: Option<String>,
    ident: Option<String>,
}

/// Look at a board: one request (the first page only: a confirm needs the count, not the jobs).
fn count_board(s: &CompaniesState, b: &CompanyBoard) -> Result<Count, feeds::FetchFailure> {
    gate_one(s, b)
}

fn gate_one(s: &CompaniesState, b: &CompanyBoard) -> Result<Count, feeds::FetchFailure> {
    use crate::fetch::{ConditionalGet, FeedReply};
    s.gate.wait(b.ats.host());
    let url = feeds::list_url(&s.endpoints, b, false, 0);
    let reply = s.sources.feed_conditional(&ConditionalGet { url: &url, etag: None, last_modified: None, max_bytes: feeds::max_bytes(b.ats, true) });
    let body = match reply {
        Ok(FeedReply::Fresh { body, .. }) => body,
        Ok(FeedReply::NotModified) => return Ok(Count { open: 0, name: None, ident: None }),
        Err(e) => return Err(feeds::FetchFailure::of(&e)),
    };
    let list = feeds::parse_board(b, &body).map_err(|e| feeds::FetchFailure::of(&e))?;
    let ident = (b.ats == Ats::SmartRecruiters)
        .then(|| list.jobs.first().and_then(|j| j.listing.url.strip_prefix("https://jobs.smartrecruiters.com/")).and_then(|r| r.split('/').next()).map(str::to_string))
        .flatten()
        .filter(|i| companies::slug_ok(Ats::SmartRecruiters, i));
    Ok(Count { open: list.total.unwrap_or(list.jobs.len()).max(list.jobs.len()), name: list.board_name, ident })
}

/// The probe order for a name: every ATS with the first slug variant, then the second variant on
/// the most common ones, at most [`MAX_PROBES`] in all.
fn probes(name: &str) -> Vec<(Ats, String)> {
    let order = [Ats::Greenhouse, Ats::Lever, Ats::Ashby, Ats::Workable, Ats::SmartRecruiters];
    let variants = companies::slug_variants(name);
    let mut out = vec![];
    for (i, v) in variants.iter().enumerate() {
        for a in if i == 0 { &order[..] } else { &order[..3] } {
            out.push((*a, v.clone()));
        }
    }
    out.truncate(MAX_PROBES);
    out
}

fn candidate(b: &CompanyBoard, open: Option<usize>, found_by: &str) -> Value {
    json!({
        "ats": b.ats.id(),
        "ats_label": b.ats.label(),
        "slug": b.slug,
        "name": b.name,
        "open_roles": open,
        "board_url": b.ats.board_url(&b.slug),
        "found_by": found_by,
    })
}

fn resolve_blocking(s: &CompaniesState, input: Input) -> Result<Value, Response> {
    let not_found = |typed: &str| field_error(StatusCode::NOT_FOUND, "input", format!("No public job board found for “{typed}” on Greenhouse, Lever, Ashby, Workable or SmartRecruiters. Paste its careers link instead."));
    let (board, open, found_by) = match input {
        Input::Board(ats, slug) => {
            let fallback = s.seed.iter().find(|c| c.ats == ats.id() && c.slug.eq_ignore_ascii_case(&slug)).map(|c| c.name.clone()).unwrap_or_else(|| slug.clone());
            let mut b = CompanyBoard::new(ats, &slug, &fallback);
            match count_board(s, &b) {
                Ok(c) => {
                    if let Some(n) = c.name.filter(|n| !n.trim().is_empty()) {
                        b.name = n.chars().take(MAX_NAME).collect();
                    }
                    if let Some(i) = c.ident {
                        b.slug = i;
                    }
                    (b, Some(c.open), "link")
                }
                Err(f) if f.status == Some(404) => {
                    return Err(field_error(StatusCode::NOT_FOUND, "input", format!("{} has no public board named “{slug}”. Check the link.", ats.label())));
                }
                Err(f) => return Err(field_error(StatusCode::BAD_GATEWAY, "input", format!("{} didn't answer ({}). Try again in a minute.", ats.label(), f.message))),
            }
        }
        Input::Name(typed) => {
            if let Some(c) = companies::seed_match(&s.seed, &typed) {
                let ats = Ats::parse(&c.ats).ok_or_else(|| not_found(&typed))?;
                let b = CompanyBoard::new(ats, &c.slug, &c.name);
                let stored = s.store.with(index::open_counts).ok().and_then(|m| m.get(&b.source_key()).copied());
                let open = stored.or_else(|| count_board(s, &b).ok().map(|c| c.open));
                (b, open, "starter list")
            } else {
                let mut found = None;
                for (ats, slug) in probes(&typed) {
                    let mut b = CompanyBoard::new(ats, &slug, &typed);
                    let Ok(c) = count_board(s, &b) else { continue };
                    if c.open == 0 {
                        continue;
                    }
                    if ats.names_company() {
                        // The board's own name must be the typed one: a guessed board name owned by
                        // another company is not offered.
                        let Some(name) = c.name.filter(|bn| companies::same_company(&typed, bn)) else { continue };
                        b.name = name.chars().take(MAX_NAME).collect();
                    }
                    if let Some(i) = c.ident {
                        b.slug = i;
                    }
                    found = Some((b, c.open));
                    break;
                }
                let Some((b, n)) = found else { return Err(not_found(&typed)) };
                (b, Some(n), "search")
            }
        }
    };
    let already = s.store.with(|db| db.companies().find(board.ats.id(), &board.slug)).map_err(|e| err(internal(e)))?;
    Ok(json!({
        "candidate": candidate(&board, open, found_by),
        "already": already.map(|c| json!({ "id": c.id, "removed": c.removed, "name": c.name })),
    }))
}

async fn resolve(State(st): State<AppState>, Json(req): Json<ResolveReq>) -> Response {
    let s = match cs(&st) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    let input = match companies::parse_input(&req.input) {
        Ok(i) => i,
        Err(m) => return field_error(StatusCode::BAD_REQUEST, "input", m),
    };
    let st2 = st.clone();
    match tokio::task::spawn_blocking(move || {
        let s = st2.companies().expect("enabled");
        resolve_blocking(s, input)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(r)) => r,
        Err(e) => {
            let _ = s;
            err(internal(e))
        }
    }
}

#[derive(Deserialize)]
struct AddReq {
    ats: String,
    slug: String,
    name: String,
}

async fn add(State(st): State<AppState>, Json(req): Json<AddReq>) -> Response {
    let s = match cs(&st) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    let Some(ats) = Ats::parse(&req.ats) else { return field_error(StatusCode::BAD_REQUEST, "ats", "Use Greenhouse, Lever, Ashby, Workable or SmartRecruiters.") };
    let slug = req.slug.trim();
    if !companies::slug_ok(ats, slug) {
        return field_error(StatusCode::BAD_REQUEST, "slug", "That board name has characters a board name can't have.");
    }
    let name = req.name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME || name.chars().any(char::is_control) {
        return field_error(StatusCode::BAD_REQUEST, "name", "Give the company a name of at most 120 characters.");
    }
    let slug = if ats == Ats::SmartRecruiters { slug.to_string() } else { slug.to_ascii_lowercase() };
    let seed_cat = s.seed.iter().find(|c| c.ats == ats.id() && c.slug.eq_ignore_ascii_case(&slug)).map(|c| (c.category.clone(), c.region.clone()));
    let (category, region) = seed_cat.unwrap_or_else(|| ("other".into(), String::new()));
    let store = s.store.clone();
    let name = name.to_string();
    let res = tokio::task::spawn_blocking(move || {
        store.with(|db| {
            db.transaction(|db| {
                if let Some(c) = db.companies().find(ats.id(), &slug)? {
                    if !c.removed {
                        return Ok(Err(c));
                    }
                    db.companies().set_removed(c.id, false)?;
                    let c = db.companies().get(c.id)?.expect("exists");
                    return Ok(Ok(one(db, &c)?));
                }
                let c = db.companies().insert(&NewCompany { ats: ats.id().into(), slug: slug.clone(), name: name.clone(), category: category.clone(), region: region.clone(), origin: "user".into() }, crate::tracker::now_ms())?;
                Ok(Ok(one(db, &c)?))
            })
        })
    })
    .await;
    match res {
        Ok(Ok(Ok(v))) => Json(json!({ "ok": true, "company": v })).into_response(),
        Ok(Ok(Err(c))) => field_error(StatusCode::CONFLICT, "input", format!("{} is already in your list.", c.name)),
        Ok(Err(e)) => err(internal(e)),
        Err(e) => err(internal(e)),
    }
}

fn id_ok(id: i64) -> ApiResult<()> {
    if id > 0 {
        Ok(())
    } else {
        Err(ApiError(StatusCode::BAD_REQUEST, "invalid id".into()))
    }
}

/// Run `f` on the company `id` in one transaction; 404 when there is none.
async fn with_company(st: &AppState, id: i64, f: impl FnOnce(&Store, Company) -> anyhow::Result<Value> + Send + 'static) -> Response {
    let s = match cs(st) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    if let Err(e) = id_ok(id) {
        return err(e);
    }
    let store = s.store.clone();
    let res = tokio::task::spawn_blocking(move || {
        store.with(|db| {
            db.transaction(|db| match db.companies().get(id)? {
                Some(c) => f(db, c).map(Some),
                None => Ok(None),
            })
        })
    })
    .await;
    match res {
        Ok(Ok(Some(v))) => Json(v).into_response(),
        Ok(Ok(None)) => err(ApiError(StatusCode::NOT_FOUND, "There's no such company in your list.".into())),
        Ok(Err(e)) => err(internal(e)),
        Err(e) => err(internal(e)),
    }
}

async fn set_enabled(State(st): State<AppState>, Path(id): Path<i64>, Json(v): Json<Value>) -> Response {
    let Some(on) = v.get("enabled").and_then(Value::as_bool) else { return field_error(StatusCode::BAD_REQUEST, "enabled", "enabled must be true or false") };
    with_company(&st, id, move |db, c| {
        db.companies().set_enabled(c.id, on)?;
        let c = db.companies().get(c.id)?.expect("exists");
        Ok(json!({ "ok": true, "company": one(db, &c)? }))
    })
    .await
}

/// The watchlist without the lines naming this board (a removed company is not watched).
fn without_board(text: &str, c: &Company) -> String {
    let label = c.source_key().to_ascii_lowercase();
    let keep: Vec<&str> = text
        .lines()
        .filter(|line| !crate::jobsearch::parse_watchlist(line).boards.first().is_some_and(|b| b.label().eq_ignore_ascii_case(&label)))
        .collect();
    let mut out = keep.join("\n");
    if text.ends_with('\n') && !out.is_empty() {
        out.push('\n');
    }
    out
}

async fn remove(State(st): State<AppState>, Path(id): Path<i64>) -> Response {
    with_company(&st, id, |db, c| {
        if c.removed {
            return Ok(json!({ "ok": true, "undo": { "id": c.id, "watched": false, "enabled": true } }));
        }
        db.companies().set_removed(c.id, true)?;
        let watched = c.watched;
        if watched {
            let text = db.watchlist().get()?;
            db.watchlist().set(&without_board(&text, &c))?;
        }
        Ok(json!({ "ok": true, "undo": { "id": c.id, "watched": watched, "enabled": c.enabled } }))
    })
    .await
}

#[derive(Deserialize, Default)]
struct RestoreReq {
    #[serde(default)]
    watched: Option<bool>,
    #[serde(default)]
    enabled: Option<bool>,
}

async fn restore(State(st): State<AppState>, Path(id): Path<i64>, body: Option<Json<RestoreReq>>) -> Response {
    let (rewatch, enabled) = body.map(|b| (b.0.watched, b.0.enabled)).unwrap_or_default();
    with_company(&st, id, move |db, c| {
        let was_watched = c.watched;
        db.companies().restore(c.id, enabled.unwrap_or(true))?;
        // Undo of a watched company's remove puts its watchlist line back.
        let in_text = crate::jobsearch::parse_watchlist(&db.watchlist().get()?).boards.iter().any(|b| b.label().eq_ignore_ascii_case(&c.source_key()));
        if rewatch.unwrap_or(was_watched) && !in_text && crate::jobsearch::parse_watchlist(&c.source_key()).boards.len() == 1 {
            let mut text = db.watchlist().get()?;
            if !text.is_empty() && !text.ends_with('\n') {
                text.push('\n');
            }
            text.push_str(&format!("{}\n", c.source_key()));
            db.watchlist().set(&text)?;
        }
        let c = db.companies().get(c.id)?.expect("exists");
        Ok(json!({ "ok": true, "company": one(db, &c)? }))
    })
    .await
}

async fn restore_seed(State(st): State<AppState>) -> Response {
    let s = match cs(&st) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    let store = s.store.clone();
    let seed = s.seed.clone();
    match tokio::task::spawn_blocking(move || {
        store.with(|db| {
            let added = companies::merge_seed(db, &seed, crate::tracker::now_ms())?;
            let restored = db.companies().restore_seed()?;
            Ok(added + restored)
        })
    })
    .await
    {
        Ok(Ok(n)) => Json(json!({ "ok": true, "restored": n })).into_response(),
        Ok(Err(e)) => err(internal(e)),
        Err(e) => err(internal(e)),
    }
}

async fn retry(State(st): State<AppState>, Path(id): Path<i64>) -> Response {
    let s = match cs(&st) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    if let Err(e) = id_ok(id) {
        return err(e);
    }
    // The Retry holds the refresher: a refresh waits for it, and it never runs beside a refresh.
    let Some(hold) = s.refresher.hold_for_retry() else {
        return err(ApiError(StatusCode::CONFLICT, "A refresh is running: it fetches this board too. Try again when it ends.".into()));
    };
    let st2 = st.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<Result<Value, ApiError>> {
        let _hold = hold;
        let s = st2.companies().expect("enabled");
        let Some(c) = s.store.with(|db| db.companies().get(id))?.filter(|c| !c.removed) else { return Ok(Err(ApiError(StatusCode::NOT_FOUND, "There's no such company in your list.".into()))) };
        let Some(ats) = Ats::parse(&c.ats) else { return Ok(Err(ApiError(StatusCode::NOT_FOUND, "There's no such company in your list.".into()))) };
        let key = c.source_key();
        let state = s.store.with(|db| db.index_sources().get(&key))?;
        if !state.as_ref().is_some_and(|st| matches!(st.last_status.as_deref(), Some("error" | "gone" | "suspect"))) {
            return Ok(Err(ApiError(StatusCode::CONFLICT, format!("{} is fine: nothing to retry.", c.name))));
        }
        let now = crate::tracker::now_ms();
        if let Some(until) = s.gate.blocked_until(ats.host(), now) {
            return Ok(Err(ApiError(StatusCode::TOO_MANY_REQUESTS, format!("{} asked to wait: try again in {} min.", ats.label(), (until - now).div_ceil(60_000)))));
        }
        let prev = s.store.with(|db| {
            index::retry(db, &key)?;
            db.index_sources().get(&key)
        })?;
        let v = prev.map(|p| Validators { etag: p.etag, last_modified: p.last_modified, list_size: p.list_size }).unwrap_or_default();
        let (outcome, _) = feeds::fetch_board(s.sources.as_ref(), &s.endpoints, &CompanyBoard::new(ats, &c.slug, &c.name), &v, &s.gate);
        let now = crate::tracker::now_ms();
        if let FetchOutcome::Failed(f) = &outcome {
            if f.rate_limited() {
                s.gate.block(ats.host(), now + f.retry_after_s.map(|x| x * 1000).unwrap_or(index::HOST_BACKOFF_MS));
            }
        }
        s.store.with(|db| {
            match &outcome {
                FetchOutcome::Fresh { list, etag, last_modified } => {
                    index::store_fresh(db, &key, list, etag.as_deref(), last_modified.as_deref(), now)?;
                }
                FetchOutcome::NotModified => {
                    index::record_not_modified(db, &key, now)?;
                }
                FetchOutcome::Failed(f) => index::record_failure(db, &key, f, now)?,
            }
            let c = db.companies().get(id)?.expect("exists");
            Ok(Ok(json!({ "ok": true, "company": one(db, &c)? })))
        })
    })
    .await;
    let _ = s;
    match res {
        Ok(Ok(Ok(v))) => Json(v).into_response(),
        Ok(Ok(Err(e))) => err(e),
        Ok(Err(e)) => err(internal(e)),
        Err(e) => err(internal(e)),
    }
}

// ------------------------------------------------------------------ the refresh

fn progress_json(r: &Refresh) -> Value {
    json!(r.progress())
}

async fn refresh(State(st): State<AppState>) -> Response {
    let s = match cs(&st) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    // One refresh at a time: Refresh now joins the running one (scheduled or manual).
    let (ctl, joined) = s.refresher.start("manual");
    let status = if joined { StatusCode::OK } else { StatusCode::ACCEPTED };
    (status, Json(json!({ "running": true, "joined": joined, "progress": progress_json(&ctl) }))).into_response()
}

async fn status(State(st): State<AppState>) -> Response {
    let s = match cs(&st) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    let running = s.refresher.running().map(|r| (r.progress(), r.cancelled()));
    let refresher = s.refresher.clone();
    let store = s.store.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let now = crate::tracker::now_ms();
        let next = refresher.next_due()?;
        store.with(|db| {
            let last = db.index_runs().last()?;
            let summary = index::summary(db, now)?;
            let visit = index::visit(db)?;
            let new_since = if visit.previous_ms > 0 { index::new_since(db, visit.previous_ms, now)? } else { 0 };
            Ok(json!({
                "last_run": last.filter(|r| r.status != "running"),
                "index": summary,
                "next_due_ms": next.map(|(at, _)| at),
                "background": refresher.background(),
                "new_since_visit": new_since,
            }))
        })
    })
    .await;
    let mut v = match res {
        Ok(Ok(v)) => v,
        Ok(Err(e)) => return err(internal(e)),
        Err(e) => return err(internal(e)),
    };
    let (progress, cancelling) = match running {
        Some((p, c)) => (Some(p), c),
        None => (None, false),
    };
    v["running"] = json!(progress.is_some());
    v["cancelling"] = json!(cancelling);
    v["progress"] = json!(progress);
    Json(v).into_response()
}

async fn cancel(State(st): State<AppState>) -> Response {
    let s = match cs(&st) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    if s.refresher.cancel() {
        Json(json!({ "ok": true, "cancelling": true })).into_response()
    } else {
        err(ApiError(StatusCode::CONFLICT, "No refresh is running.".into()))
    }
}

#[derive(Deserialize)]
struct IndexSettings {
    interval_hours: Value,
}

/// `GET /api/jobs/index/settings`: the refresh interval (hours) and its range.
async fn settings_get(State(st): State<AppState>) -> Response {
    let s = match cs(&st) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    match s.store.with(index::interval_hours) {
        Ok(h) => Json(json!({ "interval_hours": h, "min": index::INTERVAL_HOURS.start(), "max": index::INTERVAL_HOURS.end(), "default": index::DEFAULT_INTERVAL_HOURS })).into_response(),
        Err(e) => err(internal(e)),
    }
}

/// `PUT /api/jobs/index/settings {interval_hours}`: 1 to 48 (400 names the field otherwise).
async fn settings_put(State(st): State<AppState>, body: axum::body::Bytes) -> Response {
    let s = match cs(&st) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    let Ok(req) = serde_json::from_slice::<IndexSettings>(&body) else { return field_error(StatusCode::BAD_REQUEST, "interval_hours", "Send {\"interval_hours\": 1 to 48}.") };
    let Some(h) = req.interval_hours.as_u64().filter(|h| index::INTERVAL_HOURS.contains(&(*h as u32)) && *h <= 48) else {
        return field_error(StatusCode::BAD_REQUEST, "interval_hours", "The refresh interval is 1 to 48 hours.");
    };
    match s.store.with(|db| index::set_interval_hours(db, h as u32)) {
        Ok(()) => Json(json!({ "ok": true, "interval_hours": h })).into_response(),
        Err(e) => err(internal(e)),
    }
}

/// `POST /api/jobs/visit`: Jobs was opened (D13). A visit more than 30 minutes after the current
/// one started makes it the previous visit. Returns the visit and how many listings are New.
async fn visit_open(State(st): State<AppState>) -> Response {
    let s = match cs(&st) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    let now = crate::tracker::now_ms();
    let res = s.store.with(|db| {
        let v = index::open_visit(db, now)?;
        let n = if v.previous_ms > 0 { index::new_since(db, v.previous_ms, now)? } else { 0 };
        Ok(json!({ "visit": v, "new_since_visit": n }))
    });
    match res {
        Ok(v) => Json(v).into_response(),
        Err(e) => err(internal(e)),
    }
}

/// `POST /api/jobs/visit/seen`: "Mark all seen" (nothing is New any more).
async fn visit_seen(State(st): State<AppState>) -> Response {
    let s = match cs(&st) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    match s.store.with(|db| index::mark_all_seen(db, crate::tracker::now_ms())) {
        Ok(v) => Json(json!({ "visit": v, "new_since_visit": 0 })).into_response(),
        Err(e) => err(internal(e)),
    }
}

/// Open listings per company (the Jobs stage's "Add company" button and the assistant use it in
/// later phases); kept here so the list and the counts agree.
pub fn open_counts(store: &SharedStore) -> anyhow::Result<HashMap<String, usize>> {
    store.with(index::open_counts)
}
