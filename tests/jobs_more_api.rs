//! `POST /api/jobs/search/more` (improve-job-search D25): "Load more results" continues the
//! latest search page by page, only new listings, until every source is exhausted.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::fetch::Sources;
use resume::jobsearch::Endpoints;
use resume::ai::Provider;
use resume::server::{router, AppConfig, AppState, EditorConfig, JobSearchConfig};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// Arbeitnow has 4 pages of 25 fictional listings (generated); every other source is down.
struct Fake(Arc<Mutex<Vec<String>>>);
impl Sources for Fake {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        self.0.lock().unwrap().push(url.to_string());
        let file = url.trim_start_matches("https://fixtures.test/").split('?').next().unwrap().to_string();
        let page = match file.as_str() {
            "arbeitnow.json" => 1,
            f if f.starts_with("arbeitnow-p") => f.trim_start_matches("arbeitnow-p").trim_end_matches(".json").parse().unwrap(),
            _ => anyhow::bail!("down"),
        };
        let data: Vec<Value> = (0..25)
            .map(|i| {
                json!({"slug": format!("p{page}-{i}"), "company_name": format!("Load More Demo Q{}{}", (b'A' + page as u8) as char, (b'a' + i as u8) as char), "title": "Frontend Engineer (React)",
                       "description": "<p>React and TypeScript interfaces. A fictional listing.</p>", "remote": true,
                       "url": format!("https://www.arbeitnow.com/jobs/companies/demo/p{page}-{i}"), "tags": [], "job_types": ["full time"], "location": "Remote", "created_at": 1796300000})
            })
            .collect();
        let next = if page < 4 { json!(format!("https://www.arbeitnow.com/api/job-board-api?page={}", page + 1)) } else { Value::Null };
        Ok(json!({ "data": data, "links": { "next": next }, "meta": {} }).to_string())
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

fn app(root: &std::path::Path, calls: Arc<Mutex<Vec<String>>>) -> Router {
    app_with(root, calls, None)
}

/// The deterministic Fake provider, counting rerank calls.
struct Counted(Arc<AtomicUsize>);
impl Provider for Counted {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        if req.purpose == resume::ai::Purpose::Rerank {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
        resume::ai::Fake.complete(req)
    }
}

fn app_with(root: &std::path::Path, calls: Arc<Mutex<Vec<String>>>, claude: Option<Arc<AtomicUsize>>) -> Router {
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    if let Some(c) = claude {
        state.enable_editor(EditorConfig { paths: paths.clone(), backups: root.join("profile.backups"), assistant: Some(Arc::new(Counted(c))), claude_bin: None }).unwrap();
    }
    state.enable_jobsearch(JobSearchConfig { paths, sources: Arc::new(Fake(calls)), endpoints: Endpoints::with_base("https://fixtures.test") }).unwrap();
    router(state)
}

fn req(uri: &str, body: Value) -> Request<Body> {
    req_m(Method::POST, uri, body)
}

fn req_m(method: Method, uri: &str, body: Value) -> Request<Body> {
    Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:7878").header(header::CONTENT_TYPE, "application/json").body(Body::from(body.to_string())).unwrap()
}

async fn call(app: &Router, r: Request<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

#[tokio::test]
async fn load_more_continues_the_latest_search_until_exhausted() {
    let d = tempfile::tempdir().unwrap();
    let calls = Arc::new(Mutex::new(vec![]));
    let a = app(d.path(), calls.clone());
    // No search yet: nothing to continue.
    let (s, _) = call(&a, req("/api/jobs/search/more", json!({ "search_id": "s1-0" }))).await;
    assert_eq!(s, StatusCode::CONFLICT);

    let (s, v) = call(&a, req("/api/jobs/search", json!({ "q": "frontend" }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    // Page 1 and 2 reach the target of 60 after the filters; page 3 is left for Load more.
    assert_eq!(v["results"].as_array().unwrap().len(), 75, "three pages: 25 is below the target, 50 too");
    assert_eq!(v["has_more"], true);
    assert_eq!(v["totals"]["shown"], 75);
    let sid = v["search_id"].as_str().unwrap().to_string();
    let pages = |calls: &Arc<Mutex<Vec<String>>>| calls.lock().unwrap().iter().filter(|u| u.contains("arbeitnow")).count();
    assert_eq!(pages(&calls), 3);

    let (s, m) = call(&a, req("/api/jobs/search/more", json!({ "search_id": sid }))).await;
    assert_eq!(s, StatusCode::OK, "{m}");
    assert_eq!(m["results"].as_array().unwrap().len(), 25, "only page 4's new listings");
    assert!(m["results"].as_array().unwrap().iter().all(|l| l["url"].as_str().unwrap().contains("/p4-")));
    assert_eq!(m["has_more"], false);
    assert_eq!(m["exhausted"]["arbeitnow"], true);
    assert_eq!(m["totals"]["shown"], 100, "counts accumulate across pages");
    assert_eq!(pages(&calls), 4);

    // Exhausted: no request, nothing new.
    let (s, m) = call(&a, req("/api/jobs/search/more", json!({ "search_id": sid }))).await;
    assert_eq!(s, StatusCode::OK);
    assert!(m["results"].as_array().unwrap().is_empty());
    assert_eq!(pages(&calls), 4);
    // A stale search id.
    let (s, m) = call(&a, req("/api/jobs/search/more", json!({ "search_id": "s0-old" }))).await;
    assert_eq!((s, m["error"].as_str()), (StatusCode::CONFLICT, Some("these results are no longer the latest search; search again")));
}

fn ids(v: &Value) -> Vec<String> {
    v.as_array().unwrap().iter().map(|l| l["id"].as_str().unwrap().to_string()).collect()
}

async fn put_prefs(a: &Router, prefs: Value) {
    let (s, v) = call(a, req_m(Method::PUT, "/api/preferences", prefs)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

/// D25 + D14-D19: "Load more" plans the Claude ranking for the new listings only, the next
/// `POST /api/jobs/rerank` for the search sends only them, and grades already cached are applied
/// inline with no new call.
#[tokio::test]
async fn load_more_ranks_only_the_new_listings_and_reuses_cached_grades() {
    let d = tempfile::tempdir().unwrap();
    let claude = Arc::new(AtomicUsize::new(0));
    let a = app_with(d.path(), Arc::new(Mutex::new(vec![])), Some(claude.clone()));
    put_prefs(&a, json!({ "rerank": { "enabled": true, "top_n": 5 } })).await;
    let (s, v) = call(&a, req("/api/jobs/search", json!({ "q": "frontend" }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["rank_step"]["will_run"], true, "{}", v["rank_step"]);
    let first = ids(&v["results"]);
    let sid = v["search_id"].clone();

    let (s, m) = call(&a, req("/api/jobs/search/more", json!({ "search_id": sid }))).await;
    assert_eq!(s, StatusCode::OK, "{m}");
    let step = &m["rank_step"];
    assert_eq!((step["will_run"].as_bool(), step["to_send"].as_u64(), step["cached"].as_u64(), step["top_n"].as_u64()), (Some(true), Some(5), Some(0), Some(5)), "{step}");
    let new = ids(&m["results"]);
    assert_eq!(new.len(), 25);

    // The rerank for this search now ranks only the new page.
    let (s, r) = call(&a, req("/api/jobs/rerank", json!({ "search_id": sid, "mode": "before_show" }))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["status"], "applied", "{r}");
    assert_eq!(r["sent"], 5);
    let order: Vec<String> = r["order"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
    assert_eq!(order.len(), 5);
    assert!(order.iter().all(|id| new[..5].contains(id) && !first.contains(id)), "only new listings: {order:?}");
    assert_eq!(claude.load(Ordering::SeqCst), 1);

    // The same page again in a new search: its grades are cached, so they are applied inline.
    let (_, v2) = call(&a, req("/api/jobs/search", json!({ "q": "frontend" }))).await;
    let (s, m2) = call(&a, req("/api/jobs/search/more", json!({ "search_id": v2["search_id"] }))).await;
    assert_eq!(s, StatusCode::OK, "{m2}");
    let step = &m2["rank_step"];
    assert_eq!((step["will_run"].as_bool(), step["applied"].as_str(), step["cached"].as_u64(), step["to_send"].as_u64()), (Some(false), Some("cached"), Some(5), Some(0)), "{step}");
    let shown: Vec<String> = ids(&m2["results"]);
    assert_eq!(shown[..5], order[..], "Claude's cached order");
    assert!(m2["results"][0]["rerank"]["fit"].is_string(), "{}", m2["results"][0]);
    assert_eq!(claude.load(Ordering::SeqCst), 1, "no extra Claude call");
}

/// A refilter after "Load more" re-runs the filters over every page fetched (the search's pool),
/// not only the first search's listings.
#[tokio::test]
async fn refilter_after_load_more_covers_every_page() {
    let d = tempfile::tempdir().unwrap();
    let calls = Arc::new(Mutex::new(vec![]));
    let a = app(d.path(), calls.clone());
    let (_, v) = call(&a, req("/api/jobs/search", json!({ "q": "frontend" }))).await;
    let sid = v["search_id"].clone();
    let (s, _) = call(&a, req("/api/jobs/search/more", json!({ "search_id": sid }))).await;
    assert_eq!(s, StatusCode::OK);
    let fetched = calls.lock().unwrap().len();
    let (s, f) = call(&a, req("/api/jobs/refilter", json!({ "search_id": sid, "filters": {} }))).await;
    assert_eq!(s, StatusCode::OK, "{f}");
    let all = f["results"].as_array().unwrap();
    assert_eq!(all.len(), 100, "pages 1-4");
    assert!(all.iter().any(|l| l["url"].as_str().unwrap().contains("/p4-")));
    assert_eq!(calls.lock().unwrap().len(), fetched, "no source request");
}

/// The search's quick filters are re-checked against the preferences saved now: when they no
/// longer merge, "Load more" says which filter instead of silently dropping them, and keeps the
/// search so it can continue once fixed.
#[tokio::test]
async fn load_more_refuses_quick_filters_that_no_longer_merge() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path(), Arc::new(Mutex::new(vec![])));
    let (s, v) = call(&a, req("/api/jobs/search", json!({ "q": "frontend", "filters": { "seniority_min": "mid" } }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let sid = v["search_id"].clone();
    put_prefs(&a, json!({ "seniority_max": "junior" })).await;
    let (s, e) = call(&a, req("/api/jobs/search/more", json!({ "search_id": sid }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{e}");
    assert_eq!(e["field"], "filters.seniority_min", "{e}");
    // The contract's example has the same keys (contract/search-more-error.json, Track D).
    let example: Value = serde_json::from_str(&std::fs::read_to_string(fixtures().join("job-search-contract/search-more-error.json")).unwrap()).unwrap();
    let keys = |v: &Value| v.as_object().unwrap().keys().cloned().collect::<Vec<_>>();
    assert_eq!(keys(&e), keys(&example["body"]), "{e}");
    put_prefs(&a, json!({})).await;
    let (s, m) = call(&a, req("/api/jobs/search/more", json!({ "search_id": sid }))).await;
    assert_eq!(s, StatusCode::OK, "the search continues: {m}");
    assert!(m["active_filters"].as_array().unwrap().iter().any(|f| f["kind"] == "seniority" && f["origin"] == "quick"), "{}", m["active_filters"]);
}

/// Track D (merge finding): a refilter changes the quick filters the HUD shows, so "Load more"
/// after it runs the new page through those filters, not the ones the search started with.
#[tokio::test]
async fn load_more_after_a_refilter_uses_the_refiltered_quick_filters() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path(), Arc::new(Mutex::new(vec![])));
    let (s, v) = call(&a, req("/api/jobs/search", json!({ "q": "frontend" }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let sid = v["search_id"].clone();
    // Every fictional listing mentions React: this hides them all.
    let (s, f) = call(&a, req("/api/jobs/refilter", json!({ "search_id": sid, "filters": { "exclude_keywords": ["react"] } }))).await;
    assert_eq!(s, StatusCode::OK, "{f}");
    assert_eq!(f["results"].as_array().unwrap().len(), 0, "{f}");
    let (s, m) = call(&a, req("/api/jobs/search/more", json!({ "search_id": sid }))).await;
    assert_eq!(s, StatusCode::OK, "{m}");
    assert_eq!(m["results"].as_array().unwrap().len(), 0, "page 4 goes through the refiltered filters: {}", m["results"]);
    assert!(m["active_filters"].as_array().unwrap().iter().any(|x| x["kind"] == "excluded_keyword" && x["origin"] == "quick"), "{}", m["active_filters"]);
}
