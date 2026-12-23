//! Claude ranking before results (D18, D19): `POST /api/jobs/rerank` with `mode: "before_show"`
//! waits at most the before-results timeout (here shortened with `RESUME_RERANK_TIMEOUT_MS`),
//! falls back with a notice, caches a late answer, and joins a call already in flight.
//!
//! The deterministic Fake provider answers after `RESUME_FAKE_ASSISTANT_DELAY_MS`; both
//! variables are set to the same values for every test in this binary. Temp data directories and
//! the search fixtures only; nothing reaches the network.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::Provider;
use resume::engine::Paths;
use resume::fetch::Sources;
use resume::jobsearch::Endpoints;
use resume::server::{router, AppConfig, AppState, EditorConfig, JobSearchConfig};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tower::ServiceExt;

/// The Fake answers after this long...
const DELAY_MS: u64 = 900;
/// ...and a before-results ranking waits this long.
const TIMEOUT_MS: u64 = 250;

fn env() {
    std::env::set_var("RESUME_FAKE_ASSISTANT_DELAY_MS", DELAY_MS.to_string());
    std::env::set_var("RESUME_RERANK_TIMEOUT_MS", TIMEOUT_MS.to_string());
}

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

struct Files;
impl Sources for Files {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        let file = url.trim_start_matches("https://fixtures.test/").split('?').next().unwrap().to_string();
        std::fs::read_to_string(fixtures().join("jobs/search").join(file)).map_err(|e| anyhow::anyhow!("{e}"))
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Fake,
    Fails,
    Junk,
}

/// The (slow) Fake provider, counting rerank calls, or one that fails or answers junk.
struct Counted(Arc<AtomicUsize>, Mode);
impl Provider for Counted {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        if req.purpose == resume::ai::Purpose::Rerank {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
        match self.1 {
            Mode::Fake => resume::ai::Fake.complete(req),
            Mode::Fails => anyhow::bail!("Claude API error 529: overloaded"),
            Mode::Junk => Ok(json!({ "items": "nope" })),
        }
    }
}

fn app(root: &Path, provider: Option<(Arc<AtomicUsize>, Mode)>) -> Router {
    env();
    // No place in the profile: these tests are about the ranking, not where the user can work (with the
    // current role in Bengaluru, fix-d's profile fallback would hide the US, EU and on-site fixtures).
    std::fs::write(root.join("profile.toml"), std::fs::read_to_string(fixtures().join("profile.toml")).unwrap().replace("location = \"Springfield, USA\"", "location = \"\"")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    state
        .enable_editor(EditorConfig {
            paths: paths.clone(),
            backups: root.join("profile.backups"),
            assistant: provider.map(|(c, m)| Arc::new(Counted(c, m)) as Arc<dyn Provider>),
            claude_bin: None,
        })
        .unwrap();
    state.enable_jobsearch(JobSearchConfig { paths, sources: Arc::new(Files), endpoints: Endpoints::with_base("https://fixtures.test") }).unwrap();
    router(state)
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

async fn turn_on(a: &Router, extra: Value) {
    let mut rr = json!({ "enabled": true, "top_n": 4 });
    for (k, v) in extra.as_object().unwrap() {
        rr[k] = v.clone();
    }
    let (s, v) = call(a, req(Method::PUT, "/api/preferences", Some(json!({ "rerank": rr })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

async fn search(a: &Router) -> Value {
    let (s, v) = call(a, req(Method::POST, "/api/jobs/search", Some(json!({ "q": "react" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

async fn rerank(a: &Router, search_id: &Value, mode: &str) -> Value {
    let (s, r) = call(a, req(Method::POST, "/api/jobs/rerank", Some(json!({ "search_id": search_id, "mode": mode })))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    r
}

/// Wait until the late answer is in the cache: a new search applies it inline.
async fn until_cached(a: &Router) -> Value {
    let start = Instant::now();
    loop {
        tokio::time::sleep(Duration::from_millis(150)).await;
        let v = search(a).await;
        if v["rank_step"]["applied"] == "cached" {
            return v;
        }
        assert!(start.elapsed() < Duration::from_secs(10), "the late answer was never cached: {}", v["rank_step"]);
    }
}

#[tokio::test]
async fn before_show_times_out_falls_back_and_the_late_answer_is_cached_not_applied() {
    let d = tempfile::tempdir().unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let a = app(d.path(), Some((calls.clone(), Mode::Fake)));
    turn_on(&a, json!({})).await;
    let v = search(&a).await;
    let step = &v["rank_step"];
    assert_eq!(step["will_run"], true, "{step}");
    assert_eq!(step["timeout_ms"], TIMEOUT_MS, "the override reaches the plan");
    assert_eq!((step["cached"].as_u64(), step["to_send"].as_u64()), (Some(0), Some(4)));
    let r = rerank(&a, &v["search_id"], "before_show").await;
    assert_eq!(r["status"], "timed_out", "{r}");
    assert_eq!(r["fallback"], true);
    assert_eq!(r["retry"], true);
    assert_eq!(r["notice"], "Claude took longer than 1 s, so results are in match-score order.");
    assert_eq!((r["sent"].as_u64(), r["cached"].as_u64()), (Some(4), Some(0)));
    let elapsed = r["elapsed_ms"].as_u64().unwrap();
    assert!((TIMEOUT_MS..DELAY_MS).contains(&elapsed), "{elapsed} ms");
    assert_eq!(r["order"], json!([]), "nothing is applied after a timeout");
    assert_eq!(r["usage"]["used"], 1, "the call was counted when it was sent");
    // The late answer is checked and cached: the next search is ranked from the cache for free.
    let again = until_cached(&a).await;
    assert_eq!(again["rank_step"]["will_run"], false);
    assert!(again["results"][0]["rerank"]["fit"].is_string(), "{}", again["results"][0]);
    assert_eq!(again["rank_step"]["usage"]["used"], 1);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn on_demand_keeps_the_longer_timeout() {
    let d = tempfile::tempdir().unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let a = app(d.path(), Some((calls.clone(), Mode::Fake)));
    turn_on(&a, json!({})).await;
    let v = search(&a).await;
    let r = rerank(&a, &v["search_id"], "on_demand").await;
    assert_eq!(r["status"], "applied", "{r}");
    assert_eq!(r["fallback"], false);
    assert_eq!(r["notice"], Value::Null);
    assert!(r["elapsed_ms"].as_u64().unwrap() >= DELAY_MS, "{r}");
    assert_eq!(r["order"].as_array().unwrap().len(), 4);
    assert!(r["reranked"].as_array().unwrap().iter().all(|x| x["fit"].is_string()));
    // Without a mode, it is on demand.
    let v = search(&a).await;
    assert_eq!(v["rank_step"]["applied"], "cached");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_retry_for_the_same_search_joins_the_call_in_flight() {
    let d = tempfile::tempdir().unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let a = app(d.path(), Some((calls.clone(), Mode::Fake)));
    turn_on(&a, json!({})).await;
    let v = search(&a).await;
    let first = rerank(&a, &v["search_id"], "before_show").await;
    assert_eq!(first["status"], "timed_out");
    // Retry ranking: joins the running call (no second call, no second count).
    let retry = rerank(&a, &v["search_id"], "on_demand").await;
    assert_eq!(retry["status"], "applied", "{retry}");
    assert_eq!(retry["sent"], 0, "joined, so nothing new was sent");
    assert_eq!(retry["usage"]["used"], 1);
    assert_eq!(calls.load(Ordering::SeqCst), 1, "one provider call");
}

#[tokio::test]
async fn a_new_searchs_ranking_does_not_wait_for_an_old_one() {
    let d = tempfile::tempdir().unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let a = app(d.path(), Some((calls.clone(), Mode::Fake)));
    turn_on(&a, json!({})).await;
    let old = search(&a).await;
    let a2 = a.clone();
    let old_id = old["search_id"].clone();
    let old_call = tokio::spawn(async move { rerank(&a2, &old_id, "on_demand").await });
    tokio::time::sleep(Duration::from_millis(100)).await;
    let new = search(&a).await;
    assert_ne!(new["search_id"], old["search_id"]);
    let started = Instant::now();
    let r = rerank(&a, &new["search_id"], "on_demand").await;
    assert_eq!(r["status"], "applied", "{r}");
    assert!(started.elapsed() < Duration::from_millis(DELAY_MS * 2 - 100), "it waited for the old ranking: {:?}", started.elapsed());
    assert_eq!(old_call.await.unwrap()["status"], "applied");
}

#[tokio::test]
async fn a_client_that_goes_away_still_gets_the_answer_cached() {
    let d = tempfile::tempdir().unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let a = app(d.path(), Some((calls.clone(), Mode::Fake)));
    turn_on(&a, json!({})).await;
    let v = search(&a).await;
    // "Show without Claude": the browser aborts the request.
    let aborted = tokio::time::timeout(Duration::from_millis(60), rerank(&a, &v["search_id"], "before_show")).await;
    assert!(aborted.is_err(), "the request was abandoned");
    let again = until_cached(&a).await;
    assert_eq!(again["rank_step"]["applied"], "cached");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn cap_failed_invalid_and_unavailable_notices() {
    // The cap: one call a day, used up.
    let d = tempfile::tempdir().unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let a = app(d.path(), Some((calls.clone(), Mode::Fake)));
    turn_on(&a, json!({ "daily_cap": 1, "top_n": 2 })).await;
    let v = search(&a).await;
    let r = rerank(&a, &v["search_id"], "on_demand").await;
    assert_eq!(r["status"], "applied", "{r}");
    turn_on(&a, json!({ "daily_cap": 1, "top_n": 3 })).await;
    let v = search(&a).await;
    assert_eq!(v["rank_step"]["skipped"], "cap_reached", "{}", v["rank_step"]);
    assert_eq!(v["rank_step"]["will_run"], false);
    let r = rerank(&a, &v["search_id"], "before_show").await;
    assert_eq!(r["status"], "cap_reached");
    assert_eq!(r["fallback"], true);
    assert_eq!(r["retry"], false);
    assert_eq!(r["notice"], "Daily Claude ranking limit reached (1 of 1, resets 00:00 UTC); showing the match-score order.");
    assert_eq!(r["sent"], 0);
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    // A failed call and an invalid answer.
    for (mode, status, why) in [(Mode::Fails, "failed", "overloaded"), (Mode::Junk, "invalid", "expected list")] {
        let d = tempfile::tempdir().unwrap();
        let calls = Arc::new(AtomicUsize::new(0));
        let a = app(d.path(), Some((calls.clone(), mode)));
        turn_on(&a, json!({})).await;
        let v = search(&a).await;
        let r = rerank(&a, &v["search_id"], "before_show").await;
        assert_eq!(r["status"], status, "{r}");
        assert_eq!(r["fallback"], true);
        assert_eq!(r["retry"], true);
        let notice = r["notice"].as_str().unwrap();
        assert!(notice.starts_with("Claude's ranking couldn't be used (") && notice.contains(why) && notice.ends_with("); showing the match-score order."), "{notice}");
        assert_eq!((r["sent"].as_u64(), r["cached"].as_u64()), (Some(4), Some(0)));
    }

    // Not connected.
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path(), None);
    turn_on(&a, json!({})).await;
    let v = search(&a).await;
    assert_eq!(v["rank_step"]["skipped"], "not_connected");
    let r = rerank(&a, &v["search_id"], "before_show").await;
    assert_eq!(r["status"], "unavailable");
    assert_eq!(r["notice"], "Claude isn't connected; showing the match-score order.");
    assert_eq!(r["fallback"], true);
}

#[tokio::test]
async fn old_searches_timed_out_calls_do_not_block_a_new_searchs_ranking() {
    let d = tempfile::tempdir().unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let a = app(d.path(), Some((calls.clone(), Mode::Fake)));
    turn_on(&a, json!({})).await;
    // Five searches whose rankings time out while their calls keep running.
    for _ in 0..5 {
        let v = search(&a).await;
        if v["rank_step"]["applied"] == "cached" {
            break;
        }
        let r = rerank(&a, &v["search_id"], "before_show").await;
        // An earlier call may land while this search runs (Track A's paged search is slower):
        // then its judgments are used, which is not being blocked either.
        if r["status"] == "cached" {
            break;
        }
        assert_eq!(r["status"], "timed_out", "{r}");
    }
    let v = search(&a).await;
    if v["rank_step"]["applied"] != "cached" {
        let r = rerank(&a, &v["search_id"], "on_demand").await;
        assert_eq!(r["status"], "applied", "a new search's ranking is not refused: {r}");
    }
}
