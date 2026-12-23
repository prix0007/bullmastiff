//! `RESUME_RERANK_DEFAULT=off` (the shared Playwright server, D15): a new user with Claude
//! connected keeps the ranking off, and the one-time offer never shows. Its own test binary,
//! because the variable is process-wide.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::fetch::Sources;
use resume::jobsearch::Endpoints;
use resume::server::{router, AppConfig, AppState, EditorConfig, JobSearchConfig};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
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

fn app(root: &Path) -> Router {
    std::env::set_var("RESUME_RERANK_DEFAULT", "off");
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    state
        .enable_editor(EditorConfig { paths: paths.clone(), backups: root.join("profile.backups"), assistant: Some(Arc::new(resume::ai::Fake)), claude_bin: None })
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

#[tokio::test]
async fn off_env_keeps_the_ranking_off_for_new_users_and_hides_the_offer() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    let (_, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(p["rerank_usage"]["connected"], true);
    assert_eq!(p["preferences"]["rerank"]["enabled"], false, "{p}");
    assert_eq!(p["defaults"]["rerank"]["enabled"], false);
    let (s, v) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({ "q": "react" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["rank_step"]["skipped"], "off");
    assert_eq!(v["rerank_offer"]["show"], false);
    // An existing user with the ranking saved off: still no offer.
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(json!({ "rerank": { "enabled": false } })))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, v) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({ "q": "react" })))).await;
    assert_eq!(v["rerank_offer"]["show"], false);
}
