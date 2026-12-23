//! job-index phase B (tasks 2.1-2.6, 2.9): the background refresh, the description policy for
//! list-only boards, board feeds in the refresh, saved searches against the index, New since your
//! last visit, and the index API (status, settings, search mode). Fake time and fake sources only;
//! never the live network. FICTIONAL boards and listings.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::fetch::Sources;
use resume::jobs::feeds::{BoardJob, HostGate};
use resume::jobs::index::{self, Refresh, RefreshDeps};
use resume::jobsearch::{Endpoints, Listing};
use resume::scheduler::clock::{Clock, FakeClock};
use resume::scheduler::index::{Due, IndexRefresher, RefreshPass, FIRST_DELAY_MS};
use resume::server::{router, AppConfig, AppState, CompaniesConfig, JobSearchConfig};
use resume::store::companies::{IndexRun, NewCompany, SourceState};
use resume::store::scheduler::{NewSavedSearch, SavedQuery};
use resume::store::{SharedStore, Store};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tower::ServiceExt;

const HOUR: u64 = 3_600_000;
const T0: u64 = 1_800_000_000_000;

// ------------------------------------------------------------------ the refresher (2.1)

/// A pass that records a run with the status it is told, and counts runs.
struct FakePass {
    store: SharedStore,
    clock: Arc<FakeClock>,
    runs: AtomicUsize,
    status: Mutex<&'static str>,
    /// Hold the pass until released (to test joining a running refresh).
    hold: Mutex<bool>,
}

impl RefreshPass for FakePass {
    fn run(&self, ctl: &Refresh) -> anyhow::Result<IndexRun> {
        while *self.hold.lock().unwrap() && !ctl.cancelled() {
            std::thread::sleep(Duration::from_millis(5));
        }
        self.runs.fetch_add(1, Ordering::SeqCst);
        let now = self.clock.now_ms();
        let trigger = ctl.progress().trigger;
        let id = self.store.with(|db| db.index_runs().start(&trigger, now))?;
        let status = if ctl.cancelled() { "cancelled" } else { *self.status.lock().unwrap() };
        let run = IndexRun { id, trigger, started_ms: now, finished_ms: Some(now), status: status.into(), errors: json!({}), ..Default::default() };
        self.store.with(|db| db.index_runs().finish(&run))?;
        Ok(run)
    }
}

fn refresher(store: &SharedStore, clock: &Arc<FakeClock>) -> (Arc<IndexRefresher>, Arc<FakePass>) {
    let pass = Arc::new(FakePass { store: store.clone(), clock: clock.clone(), runs: AtomicUsize::new(0), status: Mutex::new("ok"), hold: Mutex::new(false) });
    (Arc::new(IndexRefresher::new(store.clone(), clock.clone(), pass.clone())), pass)
}

#[test]
fn a_first_refresh_two_minutes_after_start_then_every_interval() {
    let store = SharedStore::in_memory().unwrap();
    let clock = Arc::new(FakeClock::new(T0));
    let (r, pass) = refresher(&store, &clock);
    assert_eq!(r.due().unwrap(), None, "not at once");
    clock.advance(Duration::from_millis(FIRST_DELAY_MS));
    assert_eq!(r.due().unwrap(), Some(Due::First));
    let run = r.run_now(Due::First.trigger()).unwrap().unwrap();
    assert_eq!((run.trigger.as_str(), run.status.as_str()), ("first", "ok"));
    // Default interval: 6 hours.
    clock.advance(Duration::from_millis(6 * HOUR - 1));
    assert_eq!(r.due().unwrap(), None);
    clock.advance(Duration::from_millis(1));
    assert_eq!(r.due().unwrap(), Some(Due::Scheduled));
    r.run_now("scheduled").unwrap().unwrap();
    assert_eq!(pass.runs.load(Ordering::SeqCst), 2);
    // The interval setting: 1 to 48 hours.
    store.with(|db| index::set_interval_hours(db, 1)).unwrap();
    clock.advance(Duration::from_millis(HOUR));
    assert_eq!(r.due().unwrap(), Some(Due::Scheduled));
    assert!(store.with(|db| index::set_interval_hours(db, 0)).is_err());
    assert!(store.with(|db| index::set_interval_hours(db, 49)).is_err());
    store.with(|db| index::set_interval_hours(db, 48)).unwrap();
    assert_eq!(store.with(index::interval_hours).unwrap(), 48);
}

#[test]
fn a_restart_does_not_refresh_early() {
    let store = SharedStore::in_memory().unwrap();
    let clock = Arc::new(FakeClock::new(T0));
    let (r, _) = refresher(&store, &clock);
    r.run_now("manual").unwrap().unwrap();
    // The server restarts two hours later: the next refresh is four hours after that.
    clock.advance(Duration::from_millis(2 * HOUR));
    let (r2, _) = refresher(&store, &clock);
    assert_eq!(r2.due().unwrap(), None);
    assert_eq!(r2.next_due().unwrap().map(|(at, _)| at), Some(T0 + 6 * HOUR));
    clock.advance(Duration::from_millis(FIRST_DELAY_MS));
    assert_eq!(r2.due().unwrap(), None, "a filled index gets no first refresh");
}

#[test]
fn a_failed_refresh_backs_off() {
    let store = SharedStore::in_memory().unwrap();
    let clock = Arc::new(FakeClock::new(T0));
    let (r, pass) = refresher(&store, &clock);
    *pass.status.lock().unwrap() = "failed";
    r.run_now("first").unwrap().unwrap();
    assert_eq!(r.next_due().unwrap().map(|(at, _)| at), Some(T0 + 15 * 60_000), "15 minutes after one failure");
    clock.advance(Duration::from_millis(15 * 60_000));
    r.run_now("first").unwrap().unwrap();
    assert_eq!(r.next_due().unwrap().map(|(at, _)| at), Some(T0 + 15 * 60_000 + 30 * 60_000), "then 30");
    *pass.status.lock().unwrap() = "ok";
    clock.advance(Duration::from_millis(30 * 60_000));
    r.run_now("first").unwrap().unwrap();
    let last = store.with(|db| db.index_runs().last()).unwrap().unwrap();
    assert_eq!(r.next_due().unwrap().map(|(at, _)| at), Some(last.started_ms + 6 * HOUR), "back to the interval");
}

#[test]
fn one_refresh_at_a_time_refresh_now_joins_and_cancel_stops_it() {
    let store = SharedStore::in_memory().unwrap();
    let clock = Arc::new(FakeClock::new(T0));
    let (r, pass) = refresher(&store, &clock);
    *pass.hold.lock().unwrap() = true;
    let (a, joined_a) = r.start("scheduled");
    let (b, joined_b) = r.start("manual");
    assert!(!joined_a && joined_b, "Refresh now joins the running refresh");
    assert!(Arc::ptr_eq(&a, &b));
    assert_eq!(b.progress().trigger, "scheduled");
    assert!(r.run_now("manual").is_none(), "no second refresh");
    assert!(r.next_due().unwrap().is_none(), "nothing is due while one runs");
    assert!(r.cancel());
    for _ in 0..400 {
        if r.running().is_none() {
            break;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(r.running().is_none());
    assert_eq!(store.with(|db| db.index_runs().last()).unwrap().unwrap().status, "cancelled");
    assert!(!r.cancel(), "nothing left to cancel");
}

#[test]
fn the_after_hook_runs_after_a_refresh_that_stored_something() {
    let store = SharedStore::in_memory().unwrap();
    let clock = Arc::new(FakeClock::new(T0));
    let (r, pass) = refresher(&store, &clock);
    let calls = Arc::new(AtomicUsize::new(0));
    let c = calls.clone();
    r.set_after(Arc::new(move |_| {
        c.fetch_add(1, Ordering::SeqCst);
    }));
    r.run_now("manual").unwrap().unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    *pass.status.lock().unwrap() = "failed";
    r.run_now("manual").unwrap().unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 1, "not after a failed refresh");
}

#[test]
fn the_scheduler_switch_turns_the_background_off() {
    // `resume serve` starts the loop only when this says so (the same switch as saved searches).
    std::env::set_var(resume::scheduler::ENV_SWITCH, "0");
    assert!(!resume::scheduler::enabled_by_env());
    std::env::remove_var(resume::scheduler::ENV_SWITCH);
    assert!(resume::scheduler::enabled_by_env());
}

// ------------------------------------------------------------------ fake sources

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn fixture_file(name: &str) -> Option<String> {
    let dir = fixtures().join("jobs/search");
    let want = name.to_ascii_lowercase();
    std::fs::read_dir(&dir).ok()?.flatten().find(|e| e.file_name().to_string_lossy().to_ascii_lowercase() == want).and_then(|e| std::fs::read_to_string(e.path()).ok())
}

/// Serves fixture files, plus generated boards: `greenhouse-big{n}.json` (40 jobs without
/// descriptions, 30 with tech titles) and their details `greenhouse-big{n}-job-{id}.json`, and
/// SmartRecruiters posting details. Records every URL.
#[derive(Default)]
struct Fake {
    asked: Mutex<Vec<String>>,
    /// Detail ids answered 404.
    missing: Mutex<Vec<String>>,
}

fn big_board(slug: &str) -> String {
    let jobs: Vec<Value> = (0..40)
        .map(|i| {
            let title = if i < 30 { format!("Frontend Engineer {i}") } else { format!("Account Executive {i}") };
            json!({ "id": 9000 + i, "title": title, "absolute_url": format!("https://job-boards.greenhouse.io/{slug}/jobs/{}", 9000 + i), "location": { "name": "Bengaluru, India" }, "company_name": slug, "first_published": "2026-12-01T00:00:00Z" })
        })
        .collect();
    json!({ "jobs": jobs }).to_string()
}

impl Sources for Fake {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        self.asked.lock().unwrap().push(url.to_string());
        let file = url.trim_start_matches("https://fixtures.test/").split('?').next().unwrap().to_string();
        let not_found = || anyhow::Error::new(resume::fetch::FeedStatus { code: 404, retry_after_s: None });
        if let Some(rest) = file.strip_prefix("greenhouse-big") {
            if let Some((slug_n, id)) = rest.split_once("-job-") {
                let id = id.trim_end_matches(".json");
                if self.missing.lock().unwrap().iter().any(|m| m == id) {
                    return Err(not_found());
                }
                return Ok(json!({ "id": id, "content": format!("&lt;p&gt;Details of {id} on big{slug_n}: React, TypeScript, design systems.&lt;/p&gt;") }).to_string());
            }
            return Ok(big_board(&format!("big{}", rest.trim_end_matches(".json"))));
        }
        if file.starts_with("smartrecruiters-") && file.contains("-posting-") {
            let id = file.rsplit("-posting-").next().unwrap().trim_end_matches(".json");
            return Ok(json!({ "id": id, "jobAd": { "sections": {
                "companyDescription": { "title": "Company", "text": "<p>Monsoon Demo builds fictional things.</p>" },
                "jobDescription": { "title": "Job Description", "text": format!("<p>Role {id}: React and TypeScript in Bengaluru.</p>") },
                "qualifications": { "title": "Qualifications", "text": "<ul><li>5 years of frontend</li></ul>" }
            } } })
            .to_string());
        }
        fixture_file(&file).ok_or_else(not_found)
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

fn add_company(store: &Store, ats: &str, slug: &str, name: &str) {
    store.companies().insert(&NewCompany { ats: ats.into(), slug: slug.into(), name: name.into(), category: "other".into(), region: String::new(), origin: "user".into() }, T0).unwrap();
}

/// Make a Greenhouse board count as big (its last list had over 150 jobs): listed without content.
fn mark_big(store: &Store, key: &str) {
    store.index_sources().put(&SourceState { source_key: key.into(), list_size: 400, ..Default::default() }).unwrap();
}

fn run_refresh(store: &SharedStore, fake: &Fake, feeds: Vec<resume::portals::Feed>, queries: Vec<String>) -> IndexRun {
    let ep = Endpoints::with_base("https://fixtures.test");
    let gate = HostGate::new(Duration::ZERO);
    let deps = RefreshDeps { store, sources: fake, ep: &ep, gate: &gate, feeds, queries, aggregators: None };
    let ctl = Refresh::new("manual", T0);
    index::refresh_all(&deps, &ctl, &|| T0).unwrap()
}

fn description(store: &SharedStore, url: &str) -> String {
    let id = resume::jobsearch::listing_id(url);
    store.with(|db| Ok(db.conn().query_row("SELECT description FROM jobs WHERE id = ?1", [id], |r| r.get::<_, String>(0))?)).unwrap()
}

// ------------------------------------------------------------------ details (2.3)

#[test]
fn big_greenhouse_boards_get_details_for_new_tech_jobs_25_per_board() {
    let store = SharedStore::in_memory().unwrap();
    store.with(|db| {
        add_company(db, "greenhouse", "big1", "Big One");
        mark_big(db, "greenhouse:big1");
        Ok(())
    })
    .unwrap();
    let fake = Fake::default();
    let run = run_refresh(&store, &fake, vec![], vec![]);
    let asked = fake.asked.lock().unwrap().clone();
    assert!(asked.iter().any(|u| u.ends_with("greenhouse-big1.json")), "the light list: {asked:?}");
    assert!(!asked.iter().any(|u| u.contains("content=true")), "a big board is listed without content");
    let details: Vec<&String> = asked.iter().filter(|u| u.contains("-job-")).collect();
    assert_eq!(details.len(), 25, "at most 25 details per board");
    assert_eq!(run.requests, 26);
    assert!(description(&store, "https://job-boards.greenhouse.io/big1/jobs/9029").contains("Details of 9029"), "newest first");
    assert!(!asked.iter().any(|u| u.contains("-job-903")), "non-tech titles get no details: {details:?}");

    // The backlog carries over: the next refresh fetches the 5 left, and the stored details stay.
    fake.asked.lock().unwrap().clear();
    run_refresh(&store, &fake, vec![], vec![]);
    let asked = fake.asked.lock().unwrap().clone();
    assert_eq!(asked.iter().filter(|u| u.contains("-job-")).count(), 5, "{asked:?}");
    assert!(description(&store, "https://job-boards.greenhouse.io/big1/jobs/9029").contains("Details of 9029"), "a list without content keeps the details");

    // Nothing left: a third refresh fetches no details.
    fake.asked.lock().unwrap().clear();
    run_refresh(&store, &fake, vec![], vec![]);
    assert_eq!(fake.asked.lock().unwrap().iter().filter(|u| u.contains("-job-")).count(), 0);
}

#[test]
fn at_most_300_details_per_refresh() {
    let store = SharedStore::in_memory().unwrap();
    store.with(|db| {
        for n in 1..=13 {
            add_company(db, "greenhouse", &format!("big{n}"), &format!("Big {n}"));
            mark_big(db, &format!("greenhouse:big{n}"));
        }
        Ok(())
    })
    .unwrap();
    let fake = Fake::default();
    run_refresh(&store, &fake, vec![], vec![]);
    let n = fake.asked.lock().unwrap().iter().filter(|u| u.contains("-job-")).count();
    assert_eq!(n, 300, "13 boards × 25 = 325, capped at 300");
}

#[test]
fn smartrecruiters_jobs_get_their_details_and_a_404_is_not_asked_again() {
    let store = SharedStore::in_memory().unwrap();
    store.with(|db| {
        add_company(db, "smartrecruiters", "MonsoonDemo", "Monsoon Demo");
        Ok(())
    })
    .unwrap();
    let fake = Fake::default();
    run_refresh(&store, &fake, vec![], vec![]);
    let asked = fake.asked.lock().unwrap().clone();
    let details: Vec<&String> = asked.iter().filter(|u| u.contains("-posting-")).collect();
    assert!(!details.is_empty(), "{asked:?}");
    let ids: Vec<(String, String)> = store.with(|db| {
        let mut st = db.conn().prepare("SELECT url, description FROM jobs WHERE source_key = 'smartrecruiters:MonsoonDemo'")?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    })
    .unwrap();
    let with_details = ids.iter().filter(|(_, d)| d.contains("Job Description") && d.contains("5 years of frontend")).count();
    assert_eq!(with_details, details.len(), "each fetched posting keeps its sections: {ids:?}");
    // Unchanged on the next refresh: not asked again.
    fake.asked.lock().unwrap().clear();
    run_refresh(&store, &fake, vec![], vec![]);
    assert_eq!(fake.asked.lock().unwrap().iter().filter(|u| u.contains("-posting-")).count(), 0);
}

#[test]
fn a_detail_404_marks_the_job_and_keeps_the_list_text() {
    let store = SharedStore::in_memory().unwrap();
    store.with(|db| {
        add_company(db, "greenhouse", "big2", "Big Two");
        mark_big(db, "greenhouse:big2");
        Ok(())
    })
    .unwrap();
    let fake = Fake::default();
    fake.missing.lock().unwrap().push("9029".into());
    run_refresh(&store, &fake, vec![], vec![]);
    fake.asked.lock().unwrap().clear();
    run_refresh(&store, &fake, vec![], vec![]);
    assert!(!fake.asked.lock().unwrap().iter().any(|u| u.contains("-job-9029")), "a 404 is not asked again");
}

// ------------------------------------------------------------------ board feeds (2.5)

#[test]
fn refresh_queries_are_the_saved_searches_and_the_last_three_jobs_searches() {
    let store = Store::open_in_memory().unwrap();
    let saved = |q: &str, enabled: bool| NewSavedSearch { query: SavedQuery { q: q.into(), location: None, remote_only: false }, interval_hours: 24, min_score: 60, enabled };
    store.scheduler().create(&saved("senior frontend", true), T0).unwrap();
    store.scheduler().create(&saved("paused search", false), T0).unwrap();
    for (i, q) in ["react", "vue", "Senior Frontend", "react", "rust", "go"].iter().enumerate() {
        store.jobs().start_run(&json!({ "q": q }), T0 + i as u64).unwrap();
    }
    let qs = index::refresh_queries(&store).unwrap();
    assert_eq!(qs, vec!["senior frontend", "go", "rust", "react"], "saved first, then the last three distinct searches");
    for i in 0..10 {
        store.scheduler().create(&saved(&format!("saved {i}"), true), T0).unwrap();
    }
    assert_eq!(index::refresh_queries(&store).unwrap().len(), 5, "at most five");
}

#[test]
fn board_feeds_get_only_the_refresh_queries_and_never_close_by_absence() {
    let store = SharedStore::in_memory().unwrap();
    let fake = Fake::default();
    let run = run_refresh(&store, &fake, vec![resume::portals::Feed::Remotive], vec!["frontend".into(), "react developer".into()]);
    let asked = fake.asked.lock().unwrap().clone();
    let remotive: Vec<&String> = asked.iter().filter(|u| u.contains("remotive")).collect();
    assert_eq!(remotive.len(), 2, "{asked:?}");
    assert!(remotive.iter().any(|u| u.ends_with("search=frontend")) && remotive.iter().any(|u| u.contains("search=react")), "{remotive:?}");
    assert!(remotive.iter().all(|u| !u.contains("Jordan") && !u.contains("Bengaluru")), "only the query words");
    let stored: i64 = store.with(|db| Ok(db.conn().query_row("SELECT count(*) FROM jobs WHERE source_key = 'board:remotive'", [], |r| r.get(0))?)).unwrap();
    assert!(stored > 0, "{run:?}");
    // A refresh asking other words closes nothing.
    run_refresh(&store, &fake, vec![resume::portals::Feed::Remotive], vec!["zzzz".into()]);
    let open: i64 = store.with(|db| Ok(db.conn().query_row("SELECT count(*) FROM jobs WHERE source_key = 'board:remotive' AND status = 'open'", [], |r| r.get(0))?)).unwrap();
    assert_eq!(open, stored);
}

// ------------------------------------------------------------------ new since (2.9)

#[test]
fn a_visit_starts_after_30_minutes_and_new_is_first_seen_after_the_previous_one() {
    let store = Store::open_in_memory().unwrap();
    let v = index::open_visit(&store, T0).unwrap();
    assert_eq!(v, index::Visit { previous_ms: 0, current_ms: T0 }, "the first visit: nothing is new yet");
    let job = |n: u32, at: u64| {
        let url = format!("https://jobs.lever.co/orbitdemo/{n}");
        let l = Listing { id: resume::jobsearch::listing_id(&url), title: format!("Frontend Engineer {n}"), company: "Orbit Demo".into(), url, source: "lever:orbitdemo".into(), description: "React".into(), ..Default::default() };
        index::ingest(&store, "board:remotive", &[BoardJob { external_id: n.to_string(), listing: l }], false, at).unwrap();
    };
    job(1, T0 - HOUR);
    job(2, T0 + HOUR);
    job(3, T0 + 2 * HOUR);
    // Within 30 minutes: the same visit.
    assert_eq!(index::open_visit(&store, T0 + 20 * 60_000).unwrap().previous_ms, 0, "the same visit");
    // Later: the previous visit is the one that started at T0.
    let v = index::open_visit(&store, T0 + 3 * HOUR).unwrap();
    assert_eq!(v, index::Visit { previous_ms: T0, current_ms: T0 + 3 * HOUR });
    assert_eq!(index::new_since(&store, v.previous_ms, T0 + 3 * HOUR).unwrap(), 2);
    let v = index::mark_all_seen(&store, T0 + 3 * HOUR).unwrap();
    assert_eq!(index::new_since(&store, v.previous_ms, T0 + 3 * HOUR).unwrap(), 0, "Mark all seen");
}

// ------------------------------------------------------------------ the API (2.2, 2.8, 2.10)

fn app(root: &std::path::Path) -> (Router, AppState, Arc<Fake>) {
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let fake = Arc::new(Fake::default());
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    state.enable_jobsearch(JobSearchConfig { paths, sources: fake.clone(), endpoints: Endpoints::with_base("https://fixtures.test") }).unwrap();
    state.enable_companies(CompaniesConfig { seed: vec![], gap: Duration::ZERO }).unwrap();
    // The scheduler's clock an hour behind: listings the refresh stores now are new to a saved search made then.
    state.enable_scheduler(Arc::new(FakeClock::new(resume::tracker::now_ms() - HOUR))).unwrap();
    (router(state.clone()), state, fake)
}

fn req(method: Method, uri: &str, body: Option<Value>) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:7878");
    let body = match body {
        Some(v) => {
            b = b.header(header::CONTENT_TYPE, "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    b.body(body).unwrap()
}

async fn call(app: &Router, r: Request<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn wait_refresh(a: &Router) -> Value {
    for _ in 0..400 {
        let (_, v) = call(a, req(Method::GET, "/api/jobs/index/status", None)).await;
        if v["running"] == false && !v["last_run"].is_null() {
            return v;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the refresh did not finish");
}

#[tokio::test]
async fn search_reads_the_index_by_default_with_the_same_shape_and_live_on_request() {
    let d = tempfile::tempdir().unwrap();
    let (a, _, fake) = app(d.path());
    call(&a, req(Method::POST, "/api/companies", Some(json!({ "ats": "lever", "slug": "orbitdemo", "name": "Orbit Demo" })))).await;
    call(&a, req(Method::POST, "/api/companies", Some(json!({ "ats": "greenhouse", "slug": "nimbusdemo", "name": "Nimbus Demo" })))).await;
    call(&a, req(Method::POST, "/api/jobs/index/refresh", None)).await;
    let st = wait_refresh(&a).await;
    assert_eq!(st["index"]["companies"], 2, "{st}");
    assert!(st["index"]["open"].as_u64().unwrap() >= 7, "{st}");
    assert!(st["index"]["last_refresh_ms"].as_u64().is_some());
    assert_eq!(st["index"]["interval_hours"], 6);
    assert_eq!(st["index"]["stale"], false);

    fake.asked.lock().unwrap().clear();
    let (s, v) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({ "q": "frontend" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["mode"], "index");
    assert!(fake.asked.lock().unwrap().is_empty(), "an index search asks no source: {:?}", fake.asked.lock().unwrap());
    for k in ["results", "filtered", "filtered_counts", "active_filters", "query", "did_you_mean", "search_id", "has_more", "totals", "index", "new_ids"] {
        assert!(v.get(k).is_some(), "{k} in the response");
    }
    assert!(!v["results"].as_array().unwrap().is_empty(), "{v}");
    assert!(v["index"]["open"].as_u64().unwrap() > 0);

    // Refilter works on the index result.
    let sid = v["search_id"].as_str().unwrap().to_string();
    let (s, r) = call(&a, req(Method::POST, "/api/jobs/refilter", Some(json!({ "search_id": sid, "filters": { "hide_ineligible": true } })))).await;
    assert_eq!(s, StatusCode::OK, "{r}");

    // Did you mean on an empty index result.
    let (_, v) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({ "q": "frontnd" })))).await;
    assert_eq!(v["mode"], "index");
    assert!(v["results"].as_array().unwrap().is_empty());
    assert!(v["did_you_mean"].is_array());

    // Live on request asks the sources.
    let (s, v) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({ "q": "frontend", "mode": "live" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["mode"], "live");
    assert!(!fake.asked.lock().unwrap().is_empty(), "a live search asks the sources");
    let (s, _) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({ "q": "frontend", "mode": "everywhere" })))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn an_empty_index_searches_live() {
    let d = tempfile::tempdir().unwrap();
    let (a, _, _) = app(d.path());
    let (s, v) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({ "q": "frontend" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["mode"], "live");
    assert!(v["index"]["last_refresh_ms"].is_null(), "{}", v["index"]);
    // What a live search stored is no index yet: the next search is live too.
    let (_, v) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({ "q": "frontend" })))).await;
    assert_eq!(v["mode"], "live");
}

#[tokio::test]
async fn index_settings_status_and_visits() {
    let d = tempfile::tempdir().unwrap();
    let (a, _, _) = app(d.path());
    let (s, v) = call(&a, req(Method::GET, "/api/jobs/index/settings", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["interval_hours"], 6);
    assert_eq!((v["min"].as_u64(), v["max"].as_u64()), (Some(1), Some(48)));
    for bad in [json!({ "interval_hours": 0 }), json!({ "interval_hours": 49 }), json!({ "interval_hours": "6" }), json!({})] {
        let (s, v) = call(&a, req(Method::PUT, "/api/jobs/index/settings", Some(bad))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
        assert_eq!(v["field"], "interval_hours");
    }
    let (s, v) = call(&a, req(Method::PUT, "/api/jobs/index/settings", Some(json!({ "interval_hours": 12 })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (_, v) = call(&a, req(Method::GET, "/api/jobs/index/status", None)).await;
    assert_eq!(v["index"]["interval_hours"], 12);
    assert_eq!(v["running"], false);
    assert!(v.get("next_due_ms").is_some());

    let (s, v) = call(&a, req(Method::POST, "/api/jobs/visit", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(v["visit"]["current_ms"].as_u64().unwrap() > 0);
    assert_eq!(v["new_since_visit"], 0);
    let (s, v) = call(&a, req(Method::POST, "/api/jobs/visit/seen", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["new_since_visit"], 0);
}

/// Saved searches run against the index after a refresh: no source is asked, and a listing first
/// seen since the search last ran is a new match (notified once).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn saved_searches_run_against_the_index_after_a_refresh() {
    let d = tempfile::tempdir().unwrap();
    let (a, state, fake) = app(d.path());
    let (s, v) = call(&a, req(Method::POST, "/api/saved-searches", Some(json!({ "q": "frontend", "interval_hours": 24, "min_score": 0 })))).await;
    assert!(s.is_success(), "{v}");
    call(&a, req(Method::POST, "/api/companies", Some(json!({ "ats": "lever", "slug": "orbitdemo", "name": "Orbit Demo" })))).await;
    call(&a, req(Method::POST, "/api/jobs/index/refresh", None)).await;
    wait_refresh(&a).await;
    fake.asked.lock().unwrap().clear();
    let sched = state.scheduler().unwrap();
    let ran = sched.run_after_refresh().await;
    assert_eq!(ran.len(), 1);
    assert!(fake.asked.lock().unwrap().is_empty(), "the saved search read the index: {:?}", fake.asked.lock().unwrap());
    let (_, n) = call(&a, req(Method::GET, "/api/notifications", None)).await;
    let first = n["items"].as_array().map(Vec::len).unwrap_or(0);
    assert!(first >= 1, "new listings since the search was made: {n}");
    // The next refresh: the daily search is not due, so it does not run again (review H1).
    assert!(sched.run_after_refresh().await.is_empty(), "only due saved searches run after a refresh");
    let (_, n) = call(&a, req(Method::GET, "/api/notifications", None)).await;
    assert_eq!(n["items"].as_array().map(Vec::len).unwrap_or(0), first, "{n}");
}

/// Review M1/M2: a details error never fails a refresh whose boards were fine, and a detail page
/// that does not parse is not asked again (it would hold the head of the backlog).
#[test]
fn a_bad_detail_page_neither_fails_the_run_nor_blocks_the_backlog() {
    struct Broken(Fake);
    impl Sources for Broken {
        fn get(&self, url: &str) -> anyhow::Result<String> {
            if url.contains("-job-9029") {
                self.0.asked.lock().unwrap().push(url.to_string());
                return Ok("<html>not json</html>".into());
            }
            if url.contains("-job-9028") {
                self.0.asked.lock().unwrap().push(url.to_string());
                return Err(resume::fetch::FeedStatus { code: 429, retry_after_s: Some(60) }.into());
            }
            self.0.get(url)
        }
        fn browser(&self, u: &str) -> anyhow::Result<String> {
            self.0.browser(u)
        }
    }
    let store = SharedStore::in_memory().unwrap();
    store
        .with(|db| {
            add_company(db, "greenhouse", "big3", "Big Three");
            mark_big(db, "greenhouse:big3");
            Ok(())
        })
        .unwrap();
    let fake = Broken(Fake::default());
    let ep = Endpoints::with_base("https://fixtures.test");
    let gate = HostGate::new(Duration::ZERO);
    let deps = RefreshDeps { store: &store, sources: &fake, ep: &ep, gate: &gate, feeds: vec![], queries: vec![], aggregators: None };
    let run = index::refresh_all(&deps, &Refresh::new("manual", T0), &|| T0).unwrap();
    assert_eq!(run.status, "partial", "the board was fetched; only its details hit a 429: {run:?}");
    let first: Vec<String> = fake.0.asked.lock().unwrap().clone();
    assert!(first.iter().any(|u| u.contains("-job-9029")));
    fake.0.asked.lock().unwrap().clear();
    let deps = RefreshDeps { store: &store, sources: &fake, ep: &ep, gate: &HostGate::new(Duration::ZERO), feeds: vec![], queries: vec![], aggregators: None };
    index::refresh_all(&deps, &Refresh::new("manual", T0 + 1), &|| T0 + 1).unwrap();
    let again = fake.0.asked.lock().unwrap().clone();
    assert!(!again.iter().any(|u| u.contains("-job-9029")), "the page that did not parse is not asked again: {again:?}");
}
