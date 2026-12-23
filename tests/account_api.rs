//! Account (name + email) and the first-run gate.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::server::{router, AccountConfig, AppConfig, AppState};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn app(root: &Path) -> Router {
    if !root.join("profile.toml").exists() {
        std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
        std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    }
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths, resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    state.enable_account(AccountConfig { profile: root.join("profile.toml") }).unwrap();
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
async fn name_and_email_are_required_before_anything_changes() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());

    let (s, v) = call(&a, req(Method::GET, "/api/account", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["account"], Value::Null);
    assert!(v["suggested"]["name"].as_str().unwrap().len() > 1, "{v}");
    assert!(v["suggested"]["email"].as_str().unwrap().contains('@'));

    // Reads work, changes are refused.
    let (s, _) = call(&a, req(Method::GET, "/api/applications", None)).await;
    assert_eq!(s, StatusCode::OK);
    let (s, v) = call(&a, req(Method::POST, "/api/runs", Some(json!({"jd": "React engineer", "job": "Gate Co"})))).await;
    assert_eq!(s, StatusCode::PRECONDITION_REQUIRED, "{v}");
    assert!(v["error"].as_str().unwrap().contains("name and email"));

    for bad in [json!({"name": "", "email": "a@b.co"}), json!({"name": "A", "email": "nope"}), json!({"name": "A", "email": "a@b"}), json!({"name": "x".repeat(101), "email": "a@b.co"})] {
        let (s, _) = call(&a, req(Method::PUT, "/api/account", Some(bad.clone()))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{bad}");
    }
    let (s, v) = call(&a, req(Method::PUT, "/api/account", Some(json!({"name": "  Ada Lovelace ", "email": " Ada@Example.com "})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["account"]["name"], "Ada Lovelace");
    assert_eq!(v["account"]["email"], "ada@example.com");

    let (s, v) = call(&a, req(Method::POST, "/api/runs", Some(json!({"jd": "React engineer", "job": "Gate Co"})))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");

    // Kept across restarts.
    let a2 = app(d.path());
    let (_, v) = call(&a2, req(Method::GET, "/api/account", None)).await;
    assert_eq!(v["account"]["name"], "Ada Lovelace");
}

#[tokio::test]
async fn tour_completion_is_remembered_and_survives_account_edits() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    let (s, _) = call(&a, req(Method::PUT, "/api/account", Some(json!({"name": "Ada", "email": "ada@example.com"})))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, v) = call(&a, req(Method::GET, "/api/account", None)).await;
    assert_eq!(v["account"]["tour_done"], false);
    let (s, v) = call(&a, req(Method::POST, "/api/account/tour", Some(json!({"done": true})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, _) = call(&a, req(Method::PUT, "/api/account", Some(json!({"name": "Ada L", "email": "ada@example.com"})))).await;
    assert_eq!(s, StatusCode::OK);
    let a2 = app(d.path());
    let (_, v) = call(&a2, req(Method::GET, "/api/account", None)).await;
    assert_eq!(v["account"]["tour_done"], true, "{v}");
    assert_eq!(v["account"]["name"], "Ada L");
}

/// desktop-core-portable 4.1 (D5): a fresh data folder never suggests someone else's identity.
const BLANK: &str = include_str!("../resources/blank-profile.toml");

#[tokio::test]
async fn the_blank_template_suggests_nobody() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join("profile.toml"), BLANK).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), d.path().join("lexicon.txt")).unwrap();
    let a = app(d.path());
    let (s, v) = call(&a, req(Method::GET, "/api/account", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["suggested"], Value::Null, "{v}");

    // The same template with other whitespace is still the template.
    std::fs::write(d.path().join("profile.toml"), BLANK.replace(" = ", "   =   ").replace('\n', "\n\n")).unwrap();
    let (_, v) = call(&a, req(Method::GET, "/api/account", None)).await;
    assert_eq!(v["suggested"], Value::Null, "{v}");
}

#[tokio::test]
async fn a_name_the_user_saved_in_the_profile_is_suggested() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join("profile.toml"), BLANK).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), d.path().join("lexicon.txt")).unwrap();
    let a = app(d.path());
    let filled = BLANK.replace("name = \"Your Name\"", "name = \"Jordan Sample\"").replace("you@example.com", "jordan.sample@example.com");
    assert_ne!(filled, BLANK);
    std::fs::write(d.path().join("profile.toml"), filled).unwrap();
    let (_, v) = call(&a, req(Method::GET, "/api/account", None)).await;
    assert_eq!(v["suggested"]["name"], "Jordan Sample", "{v}");
    assert_eq!(v["suggested"]["email"], "jordan.sample@example.com", "{v}");
}

#[tokio::test]
async fn a_placeholder_name_or_email_is_never_suggested() {
    // The user changed a headline but not the placeholders: still nothing to suggest.
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join("profile.toml"), BLANK.replace("Your headline", "Data analyst")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), d.path().join("lexicon.txt")).unwrap();
    let a = app(d.path());
    let (_, v) = call(&a, req(Method::GET, "/api/account", None)).await;
    assert_eq!(v["suggested"], Value::Null, "{v}");
}
