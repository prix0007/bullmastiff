//! Stage 4 over HTTP: `POST /api/jobs/rerank` reorders the last search's top N through the
//! connected provider (here the deterministic Fake, counted), only when the switch is on.
//! Temp data directories and the search fixtures only; nothing reaches the network.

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
use tower::ServiceExt;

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

/// The Fake provider, counting rerank calls.
struct Counted(Arc<AtomicUsize>);
impl Provider for Counted {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        if req.purpose == resume::ai::Purpose::Rerank {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
        resume::ai::Fake.complete(req)
    }
}

fn app(root: &Path, provider: Option<Arc<AtomicUsize>>) -> Router {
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
            assistant: provider.map(|c| Arc::new(Counted(c)) as Arc<dyn Provider>),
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

async fn search(a: &Router) -> Value {
    let (s, v) = call(a, req(Method::POST, "/api/jobs/search", Some(json!({ "q": "react" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

async fn rerank(a: &Router, search_id: &Value) -> (StatusCode, Value) {
    call(a, req(Method::POST, "/api/jobs/rerank", Some(json!({ "search_id": search_id })))).await
}

#[tokio::test]
async fn saved_off_no_rerank_request_reaches_the_provider() {
    let d = tempfile::tempdir().unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let a = app(d.path(), Some(calls.clone()));
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(json!({ "rerank": { "enabled": false } })))).await;
    assert_eq!(s, StatusCode::OK);
    let v = search(&a).await;
    assert_eq!(v["rerank"]["enabled"], false, "{}", v["rerank"]);
    assert!(v["search_id"].is_string());
    let (s, r) = rerank(&a, &v["search_id"]).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["status"], "off");
    assert_eq!(calls.load(Ordering::SeqCst), 0, "nothing is sent while the switch is off");
}

#[tokio::test]
async fn on_it_reorders_the_last_search_then_answers_from_the_cache() {
    let d = tempfile::tempdir().unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let a = app(d.path(), Some(calls.clone()));
    let (s, v) = call(&a, req(Method::PUT, "/api/preferences", Some(json!({ "rerank": { "enabled": true, "top_n": 5 } })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (_, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(p["rerank_usage"], json!({ "used": 0, "cap": 20, "connected": true }), "{p}");

    let v = search(&a).await;
    assert_eq!(v["rerank"]["enabled"], true);
    assert_eq!(v["rerank"]["top_n"], 5);
    assert_eq!(v["rerank"]["connected"], true);
    let stage3: Vec<String> = v["results"].as_array().unwrap().iter().map(|l| l["id"].as_str().unwrap().to_string()).collect();
    assert!(stage3.len() >= 4, "{v}");
    let (s, r) = rerank(&a, &v["search_id"]).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["status"], "applied", "{r}");
    let order: Vec<String> = r["order"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
    let n = stage3.len().min(5);
    assert_eq!(order.len(), n);
    let mut sorted = order.clone();
    sorted.sort();
    let mut top = stage3[..n].to_vec();
    top.sort();
    assert_eq!(sorted, top, "the same listings, only reordered");
    for (to, id) in order.iter().enumerate() {
        let from = stage3.iter().position(|x| x == id).unwrap();
        assert!(from.abs_diff(to) <= 5, "{id} moved {} places", from.abs_diff(to));
    }
    let notes = r["reranked"].as_array().unwrap();
    assert_eq!(notes.len(), n, "every judged listing has a note");
    assert!(notes.iter().all(|x| !x["reason"].as_str().unwrap().is_empty() && x["from"].is_u64() && x["to"].is_u64() && x["fit"].is_string()));
    // Every contract key of the rerank response.
    let example: Value = serde_json::from_str(&std::fs::read_to_string(fixtures().join("job-search-contract/rerank-response.json")).unwrap()).unwrap();
    let mut a_keys: Vec<&String> = r.as_object().unwrap().keys().collect();
    let mut b_keys: Vec<&String> = example.as_object().unwrap().keys().collect();
    a_keys.sort();
    b_keys.sort();
    assert_eq!(a_keys, b_keys);
    assert_eq!((r["fallback"].as_bool(), r["notice"].clone(), r["sent"].as_u64(), r["cached"].as_u64()), (Some(false), Value::Null, Some(n as u64), Some(0)));
    assert!(r["elapsed_ms"].is_u64());
    assert_eq!(r["usage"], json!({ "used": 1, "cap": 20 }));
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    // The same search again: answered from the cache, no second call, usage unchanged.
    let v2 = search(&a).await;
    let (_, r2) = rerank(&a, &v2["search_id"]).await;
    assert_eq!(r2["status"], "cached", "{r2}");
    assert_eq!(r2["order"], r["order"]);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    let (_, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(p["rerank_usage"]["used"], 1);

    // A stale search id is refused rather than reranking other results.
    let (s, r) = rerank(&a, &v["search_id"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    let (s, _) = rerank(&a, &json!("not-a-search")).await;
    assert_eq!(s, StatusCode::CONFLICT);
}

#[tokio::test]
async fn the_cap_is_reported_and_no_connection_says_so() {
    let d = tempfile::tempdir().unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let a = app(d.path(), Some(calls.clone()));
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(json!({ "rerank": { "enabled": true, "daily_cap": 1, "top_n": 2 } })))).await;
    assert_eq!(s, StatusCode::OK);
    let v = search(&a).await;
    let (_, r) = rerank(&a, &v["search_id"]).await;
    assert_eq!(r["status"], "applied", "{r}");
    // A bigger top N has an unjudged listing, and the cap of 1 is used up.
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(json!({ "rerank": { "enabled": true, "daily_cap": 1, "top_n": 3 } })))).await;
    assert_eq!(s, StatusCode::OK);
    let v = search(&a).await;
    let (_, r) = rerank(&a, &v["search_id"]).await;
    assert_eq!(r["status"], "cap_reached", "{r}");
    assert_eq!(r["retry"], false, "no Retry at the cap");
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    let d = tempfile::tempdir().unwrap();
    let a = app(d.path(), None);
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(json!({ "rerank": { "enabled": true } })))).await;
    assert_eq!(s, StatusCode::OK);
    let v = search(&a).await;
    assert_eq!(v["rerank"]["connected"], false);
    let (_, r) = rerank(&a, &v["search_id"]).await;
    assert_eq!(r["status"], "unavailable", "{r}");
}

#[tokio::test]
async fn rerank_settings_are_validated_by_field() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path(), None);
    for (body, field) in [
        (json!({ "rerank": { "top_n": 1 } }), "rerank.top_n"),
        (json!({ "rerank": { "top_n": 51 } }), "rerank.top_n"),
        (json!({ "rerank": { "daily_cap": 0 } }), "rerank.daily_cap"),
        (json!({ "rerank": { "daily_cap": 501 } }), "rerank.daily_cap"),
        (json!({ "rerank": { "model": "x" } }), "model"),
    ] {
        let (s, v) = call(&a, req(Method::PUT, "/api/preferences", Some(body.clone()))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body} -> {v}");
        assert_eq!(v["field"], field, "{v}");
    }
    let (_, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(p["preferences"]["rerank"], json!({ "enabled": false, "top_n": 20, "daily_cap": 20 }));
    assert_eq!(p["rerank_usage"]["connected"], false);
}

#[tokio::test]
async fn the_shortlist_never_keeps_a_client_rerank_note() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path(), None);
    let v = search(&a).await;
    let mut l = v["results"][0].clone();
    l["rerank"] = json!({ "reason": "Planted by a client", "from": 9, "to": 1 });
    let (s, _) = call(&a, req(Method::POST, "/api/jobs/shortlist", Some(json!({ "listing": l })))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, sl) = call(&a, req(Method::GET, "/api/jobs/shortlist", None)).await;
    assert!(sl["items"][0].get("rerank").is_none(), "{sl}");
}

// ---- improve-job-search Track B: the one-time offer (D15) and privacy (D21) ----

async fn offer(a: &Router, answer: &str) -> (StatusCode, Value) {
    call(a, req(Method::POST, "/api/jobs/rerank/offer", Some(json!({ "answer": answer })))).await
}

#[tokio::test]
async fn the_offer_on_saves_the_ranking_on_once() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path(), Some(Arc::new(AtomicUsize::new(0))));
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(json!({ "rerank": { "enabled": false, "top_n": 7 } })))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, v) = offer(&a, "on").await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
    assert_eq!(v["preferences"]["rerank"], json!({ "enabled": true, "top_n": 7, "daily_cap": 20 }));
    let (_, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(p["preferences"]["rerank"]["enabled"], true, "saved");
    assert_eq!(p["saved"], true);
    // The user turns it off again; a second answer changes nothing.
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(json!({ "rerank": { "enabled": false } })))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, v) = offer(&a, "on").await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["preferences"]["rerank"]["enabled"], false, "answered once: unchanged");
    let v = search(&a).await;
    assert_eq!(v["rerank_offer"]["show"], false);
}

#[tokio::test]
async fn the_offer_not_now_is_stored_and_changes_nothing() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path(), Some(Arc::new(AtomicUsize::new(0))));
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(json!({ "rerank": { "enabled": false } })))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(search(&a).await["rerank_offer"]["show"], true);
    let (s, v) = offer(&a, "not_now").await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["preferences"]["rerank"]["enabled"], false);
    let (s, v) = offer(&a, "on").await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["preferences"]["rerank"]["enabled"], false, "the stored answer stands");
    assert_eq!(search(&a).await["rerank_offer"]["show"], false);
    // A bad answer or body is refused.
    let (s, _) = offer(&a, "maybe").await;
    assert!(s.is_client_error());
    let (s, _) = call(&a, req(Method::POST, "/api/jobs/rerank/offer", Some(json!({ "answer": "on", "extra": 1 })))).await;
    assert!(s.is_client_error());
}

#[tokio::test]
async fn the_new_posts_are_behind_the_csrf_and_origin_guard() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path(), Some(Arc::new(AtomicUsize::new(0))));
    for uri in ["/api/jobs/rerank/offer", "/api/jobs/refilter", "/api/jobs/rerank", "/api/jobs/search"] {
        for (h, v) in [("origin", "http://evil.example"), ("sec-fetch-site", "cross-site")] {
            let r = Request::builder()
                .method(Method::POST)
                .uri(uri)
                .header(header::HOST, "127.0.0.1:7878")
                .header(header::CONTENT_TYPE, "application/json")
                .header(h, v)
                .body(Body::from(json!({ "answer": "on", "search_id": "x", "q": "react" }).to_string()))
                .unwrap();
            let (s, _) = call(&a, r).await;
            assert_eq!(s, StatusCode::FORBIDDEN, "{uri} with {h}: {v}");
        }
    }
    // Nothing was stored by the refused offer.
    let (_, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(p["saved"], false);
    // Oversized bodies are refused.
    let big = json!({ "search_id": "x", "filters": { "must_have_keywords": vec!["x".repeat(40); 2_000] } });
    let (s, _) = call(&a, req(Method::POST, "/api/jobs/refilter", Some(big))).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
}

/// Records every rerank request.
struct Recording(Arc<std::sync::Mutex<Vec<resume::ai::Request>>>);
impl Provider for Recording {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        self.0.lock().unwrap().push(req.clone());
        resume::ai::Fake.complete(req)
    }
}

#[tokio::test]
async fn a_before_show_rerank_sends_only_listing_text_and_the_scrubbed_summary() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    // No place in the profile: these tests are about the ranking, not where the user can work (with the
    // current role in Bengaluru, fix-d's profile fallback would hide the US, EU and on-site fixtures).
    std::fs::write(root.join("profile.toml"), std::fs::read_to_string(fixtures().join("profile.toml")).unwrap().replace("location = \"Springfield, USA\"", "location = \"\"")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    let seen = Arc::new(std::sync::Mutex::new(vec![]));
    state
        .enable_editor(EditorConfig { paths: paths.clone(), backups: root.join("profile.backups"), assistant: Some(Arc::new(Recording(seen.clone()))), claude_bin: None })
        .unwrap();
    state.enable_jobsearch(JobSearchConfig { paths, sources: Arc::new(Files), endpoints: Endpoints::with_base("https://fixtures.test") }).unwrap();
    let a = router(state);
    let prefs = json!({
        "rerank": { "enabled": true, "top_n": 4 },
        "work_regions": ["APAC"],
        // Kept in the preferences (and checked absent from the request) without hiding the
        // fixtures' US and EU listings (Track A's eligibility filter).
        "hide_ineligible": false,
        "locations": ["Zqxcity"],
        // No must-have keyword: since Track A they all must appear, so a made-up one would hide
        // every listing. The prompt equality below already proves nothing else is sent.
        "exclude_keywords": ["zqxexclude"],
        "exclude_companies": ["Zqxcorp"],
        "exclude_title_words": ["zqxtitle"],
    });
    let (s, v) = call(&a, req(Method::PUT, "/api/preferences", Some(prefs))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let v = search(&a).await;
    let (_, r) = call(&a, req(Method::POST, "/api/jobs/rerank", Some(json!({ "search_id": v["search_id"], "mode": "before_show" })))).await;
    assert_eq!(r["status"], "applied", "{r}");
    let reqs = seen.lock().unwrap().clone();
    assert_eq!(reqs.len(), 1);
    let rq = &reqs[0];
    assert_eq!(rq.purpose, resume::ai::Purpose::Rerank);
    let profile = resume::profile::Profile::load(&fixtures().join("profile.toml")).unwrap();
    let summary = resume::matching::rerank::profile_summary(&profile);
    let results: Vec<resume::jobsearch::Listing> = serde_json::from_value(v["results"].clone()).unwrap();
    let cands = resume::matching::rerank::candidates(&results, 4);
    assert_eq!(rq.messages.len(), 1);
    assert_eq!(rq.messages[0].content, resume::ai::rerank_prompt(&cands, &summary), "only candidate text and the scrubbed summary");
    let all = format!("{}\n{}", rq.system, rq.messages[0].content).to_lowercase();
    let mut secrets = vec!["apac", "zqxcity", "zqxmust", "zqxexclude", "zqxcorp", "zqxtitle", "northwind analytics", "contoso retail", "https://", "linkedin"];
    let email = profile.basics.email.to_lowercase();
    let phone = profile.basics.phone.to_lowercase();
    secrets.extend([email.as_str(), phone.as_str()]);
    for n in profile.basics.name.split_whitespace() {
        assert!(!all.contains(&n.to_lowercase()), "the name {n:?} was sent");
    }
    for secret in secrets.iter().filter(|s| !s.is_empty()) {
        assert!(!all.contains(secret), "{secret:?} must not leave the machine");
    }
}
