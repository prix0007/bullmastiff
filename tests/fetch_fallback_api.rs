//! desktop-security-hardening 6 (design D5) over HTTP: Settings → Job sources → "Read hard pages
//! in the auto-apply browser" (`GET`/`PUT /api/fetch-fallback`), off by default and kept in the
//! store as `fetch.browser_fallback = "apply_profile"`. Temp data directory only.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::server::{router, AppConfig, AppState};
use serde_json::{json, Value};
use std::path::PathBuf;
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    store: resume::store::SharedStore,
}

fn workspace() -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let store = resume::store::import::open_data_dir(&root.join("data")).unwrap().store;
    let state = AppState::new(AppConfig::with_engine(paths, store.clone())).unwrap();
    Ws { app: router(state), store, _dir: dir }
}

fn raw(method: Method, uri: &str, body: Option<String>) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:9200");
    let body = match body {
        Some(v) => {
            b = b.header(header::CONTENT_TYPE, "application/json");
            Body::from(v)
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

fn stored(ws: &Ws) -> Option<Value> {
    ws.store.with(|s| s.settings().get(resume::apply::snapshot::SETTING_KEY)).unwrap()
}

#[tokio::test]
async fn read_hard_pages_is_off_by_default_and_saved_when_switched() {
    let ws = workspace();
    let (s, v) = call(&ws.app, raw(Method::GET, "/api/fetch-fallback", None)).await;
    assert_eq!((s, v), (StatusCode::OK, json!({"on": false})));
    assert_eq!(stored(&ws), None);

    let (s, v) = call(&ws.app, raw(Method::PUT, "/api/fetch-fallback", Some(json!({"on": true}).to_string()))).await;
    assert_eq!((s, v), (StatusCode::OK, json!({"on": true})));
    assert_eq!(stored(&ws), Some(json!("apply_profile")));
    let (_, v) = call(&ws.app, raw(Method::GET, "/api/fetch-fallback", None)).await;
    assert_eq!(v, json!({"on": true}));

    let (s, v) = call(&ws.app, raw(Method::PUT, "/api/fetch-fallback", Some(json!({"on": false}).to_string()))).await;
    assert_eq!((s, v), (StatusCode::OK, json!({"on": false})));
    assert_eq!(stored(&ws), None, "off removes the setting");
}

#[tokio::test]
async fn a_bad_body_is_refused_and_changes_nothing() {
    let ws = workspace();
    for body in [json!({"on": "yes"}).to_string(), json!({"on": true, "mode": "everyday"}).to_string(), "{".to_string(), json!({}).to_string()] {
        let (s, v) = call(&ws.app, raw(Method::PUT, "/api/fetch-fallback", Some(body.clone()))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}: {v}");
    }
    assert_eq!(stored(&ws), None);
}
