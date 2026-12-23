//! The "Load more" session's lifetime (D25): 30 minutes since it was last used, shortened here
//! with `RESUME_SEARCH_SESSION_TTL_MS` (this binary only).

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

const TTL_MS: u64 = 1_500;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// Arbeitnow pages forever (one listing per page); every other source is down.
struct Endless;
impl Sources for Endless {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        let file = url.trim_start_matches("https://fixtures.test/").split('?').next().unwrap().to_string();
        let page: u32 = match file.as_str() {
            "arbeitnow.json" => 1,
            f if f.starts_with("arbeitnow-p") => f.trim_start_matches("arbeitnow-p").trim_end_matches(".json").parse().unwrap(),
            _ => anyhow::bail!("down"),
        };
        let data = json!([{"slug": format!("e{page}"), "company_name": format!("Session Demo {page}"), "title": "Frontend Engineer (React)",
            "description": "<p>React interfaces. A fictional listing.</p>", "remote": true, "url": format!("https://www.arbeitnow.com/jobs/companies/demo/e{page}"),
            "tags": [], "job_types": ["full time"], "location": "Remote", "created_at": 1796300000}]);
        Ok(json!({ "data": data, "links": { "next": format!("https://www.arbeitnow.com/api/job-board-api?page={}", page + 1) }, "meta": {} }).to_string())
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

fn app(root: &std::path::Path) -> Router {
    std::env::set_var("RESUME_SEARCH_SESSION_TTL_MS", TTL_MS.to_string());
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    state.enable_jobsearch(JobSearchConfig { paths, sources: Arc::new(Endless), endpoints: Endpoints::with_base("https://fixtures.test") }).unwrap();
    router(state)
}

fn req(uri: &str, body: Value) -> Request<Body> {
    Request::builder().method(Method::POST).uri(uri).header(header::HOST, "127.0.0.1:7878").header(header::CONTENT_TYPE, "application/json").body(Body::from(body.to_string())).unwrap()
}

async fn call(app: &Router, r: Request<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

#[tokio::test]
async fn each_load_more_refreshes_the_session() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    let (s, v) = call(&a, req("/api/jobs/search", json!({ "q": "frontend" }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let sid = v["search_id"].clone();
    // Used every 0.9 s: alive well past the TTL counted from the search.
    for _ in 0..3 {
        tokio::time::sleep(Duration::from_millis(900)).await;
        let (s, m) = call(&a, req("/api/jobs/search/more", json!({ "search_id": sid }))).await;
        assert_eq!(s, StatusCode::OK, "used within the TTL: {m}");
    }
    // Idle longer than the TTL: expired.
    tokio::time::sleep(Duration::from_millis(TTL_MS + 400)).await;
    let (s, _) = call(&a, req("/api/jobs/search/more", json!({ "search_id": sid }))).await;
    assert_eq!(s, StatusCode::CONFLICT);
}
