//! Jobs stage API: search, shortlist, watchlist, and building from a result.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::fetch::Sources;
use resume::jobsearch::Endpoints;
use resume::server::{router, AppConfig, AppState, JobSearchConfig};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

struct Fake;
impl Sources for Fake {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        let file = url.trim_start_matches("https://fixtures.test/").split('?').next().unwrap().to_string();
        std::fs::read_to_string(fixtures().join("jobs/search").join(file)).map_err(|e| anyhow::anyhow!("{e}"))
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

fn app(root: &std::path::Path) -> Router {
    // No place in the profile: these tests are about search mechanics, not where the user can work (with the
    // current role in Bengaluru, fix-d's profile fallback would hide the US, EU and on-site fixtures).
    std::fs::write(root.join("profile.toml"), std::fs::read_to_string(fixtures().join("profile.toml")).unwrap().replace("location = \"Springfield, USA\"", "location = \"\"")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    state
        .enable_jobsearch(JobSearchConfig {
            paths,
            sources: Arc::new(Fake),
            endpoints: Endpoints::with_base("https://fixtures.test"),
        })
        .unwrap();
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

#[tokio::test]
async fn search_shortlist_watchlist_and_build() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());

    let (s, _) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({"q": "  "})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // Watchlist: saved, parsed, invalid lines reported.
    let (s, v) = call(&a, req(Method::PUT, "/api/jobs/watchlist", Some(json!({"text": "greenhouse:watchco\nnot a board"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["boards"].as_array().unwrap().len(), 1);
    assert_eq!(v["invalid"], json!(["not a board"]));
    let (_, v) = call(&a, req(Method::GET, "/api/jobs/watchlist", None)).await;
    assert!(v["text"].as_str().unwrap().contains("greenhouse:watchco"));

    let (s, v) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({"q": "react"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let results = v["results"].as_array().unwrap();
    assert!(results.len() >= 4, "{v}");
    assert!(results.iter().any(|r| r["source"] == "greenhouse:watchco"), "watchlist is searched");
    let fits: Vec<f64> = results.iter().map(|r| r["fit"].as_f64().unwrap()).collect();
    assert!(fits.windows(2).all(|w| w[0] >= w[1]));
    let top = results[0].clone();

    // Shortlist: add (idempotent), list, remove.
    for _ in 0..2 {
        let (s, v) = call(&a, req(Method::POST, "/api/jobs/shortlist", Some(json!({"listing": top})))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }
    let (_, v) = call(&a, req(Method::GET, "/api/jobs/shortlist", None)).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 1);
    let bad = json!({"listing": {"id": "x", "title": "T", "company": "C", "location": "", "remote": false, "url": "javascript:alert(1)", "source": "s", "posted": null, "description": "d"}});
    let (s, _) = call(&a, req(Method::POST, "/api/jobs/shortlist", Some(bad))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "only http(s) listings");
    let id = top["id"].as_str().unwrap();
    let (s, _) = call(&a, req(Method::DELETE, &format!("/api/jobs/shortlist/{id}"), None)).await;
    assert_eq!(s, StatusCode::OK);
    let (_, v) = call(&a, req(Method::GET, "/api/jobs/shortlist", None)).await;
    assert_eq!(v["items"], json!([]));

    // Build from a result: its description is the JD and the listing link is kept as the source.
    let job = format!("{} {}", top["company"].as_str().unwrap(), top["title"].as_str().unwrap());
    let (s, v) = call(&a, req(Method::POST, "/api/runs", Some(json!({"jd": top["description"], "job": job, "source_url": top["url"], "source_title": top["title"]})))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let run = v["run_id"].as_str().unwrap().to_string();
    for _ in 0..1200 {
        let (_, r) = call(&a, req(Method::GET, &format!("/api/runs/{run}"), None)).await;
        if r["status"] == "done" {
            let (_, app) = call(&a, req(Method::GET, &format!("/api/applications/{}", r["app_id"].as_str().unwrap()), None)).await;
            assert_eq!(app["report"]["source"]["url"], top["url"]);
            assert_eq!(app["report"]["source"]["strategy"], "job-search");
            return;
        }
        assert_ne!(r["status"], "failed", "{r}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("build never finished");
}

#[tokio::test]
async fn search_result_runs_get_unique_names_and_sources_are_complete() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    let jd = "Frontend engineer: React, TypeScript, Next.js, GraphQL and Playwright. ".repeat(6);
    let mut names = vec![];
    for (i, url) in ["https://example.test/jobs/1", "https://example.test/jobs/2"].iter().enumerate() {
        let (s, v) = call(&a, req(Method::POST, "/api/runs", Some(json!({"jd": jd, "job": "Same Co Frontend Engineer", "source_url": url, "source_title": "Frontend Engineer", "source_company": "Same Co"})))).await;
        assert_eq!(s, StatusCode::ACCEPTED, "{v}");
        let run = v["run_id"].as_str().unwrap().to_string();
        for _ in 0..1200 {
            let (_, r) = call(&a, req(Method::GET, &format!("/api/runs/{run}"), None)).await;
            if r["status"] == "done" {
                let id = r["app_id"].as_str().unwrap().to_string();
                let (_, app) = call(&a, req(Method::GET, &format!("/api/applications/{id}"), None)).await;
                assert_eq!(app["report"]["source"]["company"], "Same Co", "{i}");
                names.push(id);
                break;
            }
            assert_ne!(r["status"], "failed", "{r}");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
    assert_eq!(names.len(), 2);
    assert_ne!(names[0], names[1], "a different listing with the same name must not replace the first build");
    // A listing link makes no sense on a brief.
    let (s, _) = call(&a, req(Method::POST, "/api/runs", Some(json!({"brief": "Emphasize React and TypeScript", "job": "Brief X", "source_url": "https://example.test/jobs/3"})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn search_results_explain_their_score_and_the_shortlist_never_keeps_a_client_explanation() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    let (s, v) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({"q": "react"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let results = v["results"].as_array().unwrap();
    for r in results {
        let e = &r["explanation"];
        assert_eq!(e["features"].as_array().unwrap().len(), 8, "{e}");
        assert_eq!(e["score"], r["fit"]);
        assert!(e["matched"].is_array() && e["gaps"].is_array() && e["missing"].is_array() && e["penalties"].is_array());
    }
    let java = results.iter().find(|r| r["title"] == "Backend Engineer (Java)").expect("java listing");
    assert!(java["explanation"]["gaps"].as_array().unwrap().iter().any(|g| g == "Java"), "{java}");
    // A client can't plant an explanation in the shortlist.
    let mut forged = results[0].clone();
    forged["explanation"]["matched"] = json!(["Kubernetes"]);
    let (s, _) = call(&a, req(Method::POST, "/api/jobs/shortlist", Some(json!({"listing": forged})))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, v) = call(&a, req(Method::GET, "/api/jobs/shortlist", None)).await;
    assert!(v["items"][0].get("explanation").is_none(), "{v}");
}

// ---- improve-job-search Track B: the ranking plan (D14-D16) and refilter (D8) ----

use resume::ai::Provider;
use resume::server::EditorConfig;
use std::sync::atomic::{AtomicUsize, Ordering};

/// The fixture sources, counting every request.
struct CountingSources(Arc<AtomicUsize>);
impl Sources for CountingSources {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        self.0.fetch_add(1, Ordering::SeqCst);
        Fake.get(url)
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

/// The Fake provider, counting rerank calls.
struct CountedFake(Arc<AtomicUsize>);
impl Provider for CountedFake {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        if req.purpose == resume::ai::Purpose::Rerank {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
        resume::ai::Fake.complete(req)
    }
}

struct Ws {
    app: Router,
    fetches: Arc<AtomicUsize>,
    calls: Arc<AtomicUsize>,
}

/// An app with counted sources and, when `connected`, the counted Fake provider.
fn ranked_app(root: &std::path::Path, connected: bool) -> Ws {
    // No place in the profile: these tests are about search mechanics, not where the user can work (with the
    // current role in Bengaluru, fix-d's profile fallback would hide the US, EU and on-site fixtures).
    std::fs::write(root.join("profile.toml"), std::fs::read_to_string(fixtures().join("profile.toml")).unwrap().replace("location = \"Springfield, USA\"", "location = \"\"")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let fetches = Arc::new(AtomicUsize::new(0));
    state
        .enable_editor(EditorConfig {
            paths: paths.clone(),
            backups: root.join("profile.backups"),
            assistant: connected.then(|| Arc::new(CountedFake(calls.clone())) as Arc<dyn Provider>),
            claude_bin: None,
        })
        .unwrap();
    state.enable_jobsearch(JobSearchConfig { paths, sources: Arc::new(CountingSources(fetches.clone())), endpoints: Endpoints::with_base("https://fixtures.test") }).unwrap();
    Ws { app: router(state), fetches, calls }
}

async fn put_prefs(ws: &Ws, p: Value) {
    let (s, v) = call(&ws.app, req(Method::PUT, "/api/preferences", Some(p))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

async fn search_q(ws: &Ws, body: Value) -> Value {
    let (s, v) = call(&ws.app, req(Method::POST, "/api/jobs/search", Some(body))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

fn ids_of(v: &Value) -> Vec<String> {
    v.as_array().unwrap().iter().map(|l| l["id"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn the_search_response_has_every_contract_key_and_states_the_plan() {
    let d = tempfile::tempdir().unwrap();
    let ws = ranked_app(d.path(), true);
    put_prefs(&ws, json!({ "rerank": { "enabled": true, "top_n": 3 } })).await;
    let v = search_q(&ws, json!({ "q": "react" })).await;
    let example: Value = serde_json::from_str(&std::fs::read_to_string(fixtures().join("job-search-contract/search-response.json")).unwrap()).unwrap();
    for k in example.as_object().unwrap().keys() {
        assert!(v.get(k).is_some(), "the search response lacks {k:?}");
    }
    let step = &v["rank_step"];
    let step_example = &example["rank_step"];
    let mut a: Vec<&String> = step.as_object().unwrap().keys().collect();
    let mut b: Vec<&String> = step_example.as_object().unwrap().keys().collect();
    a.sort();
    b.sort();
    assert_eq!(a, b);
    assert_eq!(step["will_run"], true, "{step}");
    assert_eq!(step["skipped"], Value::Null);
    assert_eq!(step["top_n"], 3);
    assert_eq!((step["cached"].as_u64(), step["to_send"].as_u64()), (Some(0), Some(3)));
    assert_eq!(step["timeout_ms"], 20_000);
    assert_eq!(step["usage"], json!({ "used": 0, "cap": 20 }));
    assert_eq!(step["applied"], Value::Null);
    assert!(v["results"].as_array().unwrap().iter().all(|l| l.get("rerank").is_none()), "the stage-3 order, no notes yet");
    assert_eq!(v["rerank_offer"], json!({ "show": false }));
    assert_eq!(ws.calls.load(Ordering::SeqCst), 0, "a search never calls Claude");
}

#[tokio::test]
async fn every_skipped_value() {
    let d = tempfile::tempdir().unwrap();
    let ws = ranked_app(d.path(), true);
    put_prefs(&ws, json!({ "rerank": { "enabled": true, "top_n": 3 } })).await;
    let v = search_q(&ws, json!({ "q": "react", "rerank": "skip" })).await;
    assert_eq!((v["rank_step"]["will_run"].clone(), v["rank_step"]["skipped"].clone()), (json!(false), json!("not_asked")));
    let v = search_q(&ws, json!({ "q": "copywriter" })).await;
    assert!(v["results"].as_array().unwrap().len() < 2, "{}", v["results"]);
    assert_eq!(v["rank_step"]["skipped"], "too_few");
    put_prefs(&ws, json!({ "rerank": { "enabled": false } })).await;
    let v = search_q(&ws, json!({ "q": "react" })).await;
    assert_eq!(v["rank_step"]["skipped"], "off");
    let d2 = tempfile::tempdir().unwrap();
    let ws2 = ranked_app(d2.path(), false);
    put_prefs(&ws2, json!({ "rerank": { "enabled": true } })).await;
    let v = search_q(&ws2, json!({ "q": "react" })).await;
    assert_eq!(v["rank_step"]["skipped"], "not_connected");
    assert_eq!(v["rank_step"]["will_run"], false);
    // cap_reached: see tests/rerank_before_show.rs (a call must be made first).
    assert_eq!(ws.calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_fully_cached_top_n_comes_back_in_claudes_order_without_a_call() {
    let d = tempfile::tempdir().unwrap();
    let ws = ranked_app(d.path(), true);
    put_prefs(&ws, json!({ "rerank": { "enabled": true, "top_n": 3 } })).await;
    let v = search_q(&ws, json!({ "q": "react" })).await;
    let (s, r) = call(&ws.app, req(Method::POST, "/api/jobs/rerank", Some(json!({ "search_id": v["search_id"], "mode": "before_show" })))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["status"], "applied", "{r}");
    assert_eq!(ws.calls.load(Ordering::SeqCst), 1);
    let again = search_q(&ws, json!({ "q": "react" })).await;
    let step = &again["rank_step"];
    assert_eq!(step["applied"], "cached", "{step}");
    assert_eq!(step["will_run"], false);
    assert_eq!((step["cached"].as_u64(), step["to_send"].as_u64()), (Some(3), Some(0)));
    assert_eq!(step["usage"]["used"], 1, "no call made or counted");
    let order: Vec<String> = r["order"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
    assert_eq!(ids_of(&again["results"])[..3], order[..]);
    for l in &again["results"].as_array().unwrap()[..3] {
        assert!(l["rerank"]["reason"].is_string() && l["rerank"]["fit"].is_string(), "{l}");
    }
    assert_eq!(ws.calls.load(Ordering::SeqCst), 1);
    // A bigger top N: the cached ones count, only the new one is to send.
    put_prefs(&ws, json!({ "rerank": { "enabled": true, "top_n": 4 } })).await;
    let more = search_q(&ws, json!({ "q": "react" })).await;
    assert_eq!((more["rank_step"]["cached"].as_u64(), more["rank_step"]["to_send"].as_u64(), more["rank_step"]["will_run"].as_bool()), (Some(3), Some(1), Some(true)));
    let (_, r2) = call(&ws.app, req(Method::POST, "/api/jobs/rerank", Some(json!({ "search_id": more["search_id"], "mode": "before_show" })))).await;
    assert_eq!((r2["status"].as_str(), r2["sent"].as_u64(), r2["cached"].as_u64()), (Some("applied"), Some(1), Some(3)), "{r2}");
    assert_eq!(r2["usage"]["used"], 2, "one call counts once");
}

#[tokio::test]
async fn the_offer_shows_only_to_a_connected_user_who_saved_the_ranking_off() {
    let d = tempfile::tempdir().unwrap();
    let ws = ranked_app(d.path(), true);
    // A new user (nothing saved) with Claude connected has the ranking on: no offer.
    let v = search_q(&ws, json!({ "q": "react" })).await;
    assert_eq!(v["rerank"]["enabled"], true);
    assert_eq!(v["rerank_offer"]["show"], false);
    put_prefs(&ws, json!({ "rerank": { "enabled": false } })).await;
    let v = search_q(&ws, json!({ "q": "react" })).await;
    assert_eq!(v["rerank_offer"]["show"], true);
    let (s, _) = call(&ws.app, req(Method::POST, "/api/jobs/rerank/offer", Some(json!({ "answer": "not_now" })))).await;
    assert_eq!(s, StatusCode::OK);
    let v = search_q(&ws, json!({ "q": "react" })).await;
    assert_eq!(v["rerank_offer"]["show"], false, "never again after an answer");
    // Not connected: no offer.
    let d2 = tempfile::tempdir().unwrap();
    let ws2 = ranked_app(d2.path(), false);
    put_prefs(&ws2, json!({ "rerank": { "enabled": false } })).await;
    let v = search_q(&ws2, json!({ "q": "react" })).await;
    assert_eq!(v["rerank_offer"]["show"], false);
    // Already on: no offer.
    put_prefs(&ws2, json!({ "rerank": { "enabled": true } })).await;
    let d3 = tempfile::tempdir().unwrap();
    let ws3 = ranked_app(d3.path(), true);
    put_prefs(&ws3, json!({ "rerank": { "enabled": true } })).await;
    let v = search_q(&ws3, json!({ "q": "react" })).await;
    assert_eq!(v["rerank_offer"]["show"], false);
}

#[tokio::test]
async fn an_invalid_quick_filter_names_the_field() {
    let d = tempfile::tempdir().unwrap();
    let ws = ranked_app(d.path(), false);
    for (body, field) in [
        (json!({ "q": "react", "filters": { "posted_within": "2y" } }), "filters.posted_within"),
        (json!({ "q": "react", "filters": { "nope": 1 } }), "filters.nope"),
        (json!({ "q": "react", "filters": { "work_modes": ["remote", "space"] } }), "filters.work_modes"),
    ] {
        let (s, v) = call(&ws.app, req(Method::POST, "/api/jobs/search", Some(body.clone()))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}: {v}");
        assert_eq!(v["field"], field, "{v}");
        assert!(v["error"].as_str().unwrap().starts_with(field), "{v}");
    }
    assert_eq!(ws.fetches.load(Ordering::SeqCst), 0, "a rejected search fetches nothing");
    // Valid quick filters are accepted.
    let v = search_q(&ws, json!({ "q": "react", "filters": { "posted_within": "30d", "work_modes": ["remote"] } })).await;
    assert!(v["results"].is_array());
}

/// The quick filters reach `Preferences::with_quick`: their chips carry origin "quick".
#[tokio::test]
async fn quick_filters_reach_with_quick() {
    let d = tempfile::tempdir().unwrap();
    let ws = ranked_app(d.path(), false);
    let v = search_q(&ws, json!({ "q": "react", "filters": { "posted_within": "7d" } })).await;
    assert!(v["active_filters"].as_array().unwrap().iter().any(|f| f["kind"] == "posted" && f["origin"] == "quick"), "{}", v["active_filters"]);
}

#[tokio::test]
async fn refilter_reuses_the_pool_without_sources_or_claude() {
    let d = tempfile::tempdir().unwrap();
    let ws = ranked_app(d.path(), true);
    put_prefs(&ws, json!({ "rerank": { "enabled": true, "top_n": 3 } })).await;
    let v = search_q(&ws, json!({ "q": "react" })).await;
    let sid = v["search_id"].clone();
    let (_, r) = call(&ws.app, req(Method::POST, "/api/jobs/rerank", Some(json!({ "search_id": sid, "mode": "before_show" })))).await;
    assert_eq!(r["status"], "applied", "{r}");
    let fetched = ws.fetches.load(Ordering::SeqCst);
    let calls = ws.calls.load(Ordering::SeqCst);

    let (s, f) = call(&ws.app, req(Method::POST, "/api/jobs/refilter", Some(json!({ "search_id": sid, "filters": { "posted_within": "any" } })))).await;
    assert_eq!(s, StatusCode::OK, "{f}");
    let example: Value = serde_json::from_str(&std::fs::read_to_string(fixtures().join("job-search-contract/refilter-response.json")).unwrap()).unwrap();
    let mut a: Vec<&String> = f.as_object().unwrap().keys().collect();
    let mut b: Vec<&String> = example.as_object().unwrap().keys().collect();
    a.sort();
    b.sort();
    assert_eq!(a, b, "the refilter response keys");
    assert_eq!(f["search_id"], sid, "the search id is unchanged");
    assert_eq!(ws.fetches.load(Ordering::SeqCst), fetched, "no source request");
    assert_eq!(ws.calls.load(Ordering::SeqCst), calls, "no provider call");
    // The same listings: the cached judgments come back, in Claude's order.
    let order: Vec<String> = r["order"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
    assert_eq!(ids_of(&f["results"])[..3], order[..]);
    assert!(f["results"][0]["rerank"]["fit"].is_string());
    assert_eq!(f["unjudged_top"], 0);
    let mut all: Vec<String> = ids_of(&f["results"]);
    let mut before: Vec<String> = ids_of(&v["results"]);
    all.sort();
    before.sort();
    assert_eq!(all, before, "the same pool");

    // A bigger top N leaves one unjudged ("Rank 1 more with Claude").
    put_prefs(&ws, json!({ "rerank": { "enabled": true, "top_n": 4 } })).await;
    let (_, f) = call(&ws.app, req(Method::POST, "/api/jobs/refilter", Some(json!({ "search_id": sid, "filters": {} })))).await;
    assert_eq!(f["unjudged_top"], 1, "{f}");
    // ... and the rerank of that search now sends only it.
    let (_, r2) = call(&ws.app, req(Method::POST, "/api/jobs/rerank", Some(json!({ "search_id": sid, "mode": "on_demand" })))).await;
    assert_eq!((r2["sent"].as_u64(), r2["cached"].as_u64()), (Some(1), Some(3)), "{r2}");

    // Errors: a bad filter names it; a stale search is refused.
    let (s, e) = call(&ws.app, req(Method::POST, "/api/jobs/refilter", Some(json!({ "search_id": sid, "filters": { "posted_within": "2y" } })))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(e["field"], "filters.posted_within");
    let (s, e) = call(&ws.app, req(Method::POST, "/api/jobs/refilter", Some(json!({ "search_id": "s0-old", "filters": {} })))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(e["error"], "these results are no longer the latest search; search again");
    let newer = search_q(&ws, json!({ "q": "react" })).await;
    assert_ne!(newer["search_id"], sid);
    let (s, _) = call(&ws.app, req(Method::POST, "/api/jobs/refilter", Some(json!({ "search_id": sid, "filters": {} })))).await;
    assert_eq!(s, StatusCode::CONFLICT, "an older search is stale");
}

#[tokio::test]
async fn refilter_splits_dismissed_listings_as_search_does() {
    let d = tempfile::tempdir().unwrap();
    let ws = ranked_app(d.path(), false);
    let v = search_q(&ws, json!({ "q": "react" })).await;
    let gone = v["results"][0]["id"].as_str().unwrap().to_string();
    let (s, r) = call(&ws.app, req(Method::POST, "/api/feedback", Some(json!({ "job_id": gone, "kind": "dismiss" })))).await;
    assert!(s.is_success(), "{r}");
    let (s, f) = call(&ws.app, req(Method::POST, "/api/jobs/refilter", Some(json!({ "search_id": v["search_id"], "filters": {} })))).await;
    assert_eq!(s, StatusCode::OK, "{f}");
    assert!(!ids_of(&f["results"]).contains(&gone));
    assert_eq!(ids_of(&f["dismissed"]), vec![gone.clone()]);
    assert!(f["feedback"][&gone]["dismiss"].is_number(), "{}", f["feedback"]);
    assert_eq!(f["unjudged_top"], 0, "the ranking is off: nothing to judge");
}
