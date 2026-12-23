//! add-feature-tutorials T1: the tutorial progress API (`GET/PUT /api/tutorials/progress`), stored
//! under the `tutorials` key of the `settings` table. Every test runs on its own temporary data
//! directory (never data/).

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::server::{router, AccountConfig, AppConfig, AppState, PrivacyConfig};
use resume::store::privacy::DELETE_PHRASE;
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
    state.enable_privacy(PrivacyConfig { data_dir: root.to_path_buf(), profile: root.join("profile.toml") }).unwrap();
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

async fn sign_in(a: &Router) {
    let (s, v) = call(a, req(Method::PUT, "/api/account", Some(json!({"name": "Ada Lovelace", "email": "ada@example.com"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

async fn get_progress(a: &Router) -> Value {
    let (s, v) = call(a, req(Method::GET, "/api/tutorials/progress", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

async fn put_progress(a: &Router, doc: Value) -> (StatusCode, Value) {
    call(a, req(Method::PUT, "/api/tutorials/progress", Some(doc))).await
}

fn doc(progress: Value) -> Value {
    json!({ "v": 1, "progress": progress, "nudges": [] })
}

#[tokio::test]
async fn empty_progress_reads_as_defaults_and_writes_need_an_account() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    let v = get_progress(&a).await;
    assert_eq!(v, json!({ "v": 1, "progress": {}, "nudges": [] }));

    // Like every write, saving progress waits for the welcome screen (428).
    let (s, _) = put_progress(&a, doc(json!({ "jobs-search": { "status": "in_progress", "step": 2 } }))).await;
    assert_eq!(s, StatusCode::PRECONDITION_REQUIRED);
}

#[tokio::test]
async fn progress_round_trips_and_survives_a_restart() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    sign_in(&a).await;
    let body = json!({
        "v": 1,
        "progress": {
            "jobs-search": { "status": "in_progress", "step": 3, "updated_ms": 1_700_000_000_000u64 },
            "palette": { "status": "done", "step": 5 }
        },
        "nudges": ["jobs", "settings-account"]
    });
    let (s, v) = put_progress(&a, body.clone()).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let got = get_progress(&a).await;
    assert_eq!(got["progress"]["jobs-search"]["status"], "in_progress");
    assert_eq!(got["progress"]["jobs-search"]["step"], 3);
    assert_eq!(got["progress"]["palette"]["status"], "done");
    assert_eq!(got["nudges"], json!(["jobs", "settings-account"]));

    // Stored in the settings table: a new app on the same data directory reads it back.
    let a2 = app(d.path());
    let again = get_progress(&a2).await;
    assert_eq!(again["progress"]["jobs-search"]["step"], 3);
    let raw = resume::store::SharedStore::open(&d.path().join("resume.db")).unwrap().with(|s| s.settings().get("tutorials")).unwrap();
    assert!(raw.is_some(), "kept under the `tutorials` settings key");
}

#[tokio::test]
async fn invalid_progress_is_refused_naming_the_field_and_nothing_is_stored() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    sign_in(&a).await;
    let ok = doc(json!({ "palette": { "status": "done", "step": 1 } }));
    assert_eq!(put_progress(&a, ok).await.0, StatusCode::OK);

    let too_many: serde_json::Map<String, Value> = (0..65).map(|i| (format!("t-{i}"), json!({ "status": "done", "step": 1 }))).collect();
    let cases = [
        (doc(json!({ "Bad_Id": { "status": "done", "step": 1 } })), "id"),
        (doc(json!({ "x".repeat(41): { "status": "done", "step": 1 } })), "id"),
        (doc(json!({ "palette": { "status": "done", "step": 51 } })), "step"),
        (doc(json!({ "palette": { "status": "done", "step": -1 } })), "step"),
        (doc(json!({ "palette": { "status": "finished", "step": 1 } })), "status"),
        (doc(Value::Object(too_many)), "progress"),
        (json!({ "v": 2, "progress": {}, "nudges": [] }), "v"),
        (json!({ "v": 1, "progress": {}, "nudges": ["Not An Area"] }), "nudges"),
        (json!({ "v": 1, "progress": {}, "nudges": (0..65).map(|i| format!("a-{i}")).collect::<Vec<_>>() }), "nudges"),
    ];
    for (body, field) in cases {
        let (s, v) = put_progress(&a, body.clone()).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body} -> {v}");
        assert_eq!(v["field"], field, "{body} -> {v}");
        assert!(v["error"].as_str().is_some_and(|e| !e.is_empty()), "{v}");
    }
    // The last good document is still the stored one.
    let got = get_progress(&a).await;
    assert_eq!(got["progress"], json!({ "palette": { "status": "done", "step": 1 } }));
}

#[tokio::test]
async fn an_oversized_progress_body_is_refused() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    sign_in(&a).await;
    let big = json!({ "v": 1, "progress": {}, "nudges": [], "pad": "x".repeat(20 * 1024) });
    let (s, _) = put_progress(&a, big).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn the_welcome_tutorial_follows_tour_done() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    sign_in(&a).await;
    assert_eq!(get_progress(&a).await["progress"].get("welcome"), None);
    let (s, _) = call(&a, req(Method::POST, "/api/account/tour", Some(json!({"done": true})))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(get_progress(&a).await["progress"]["welcome"]["status"], "done");

    // Restarting the welcome tour from the hub (in progress) does not hide that it was finished once.
    let (s, _) = put_progress(&a, doc(json!({ "welcome": { "status": "in_progress", "step": 2 } }))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(get_progress(&a).await["progress"]["welcome"]["status"], "in_progress");
}

#[tokio::test]
async fn export_includes_the_progress_and_delete_everything_clears_it() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    sign_in(&a).await;
    assert_eq!(put_progress(&a, doc(json!({ "palette": { "status": "done", "step": 4 } }))).await.0, StatusCode::OK);

    let res = a.clone().oneshot(req(Method::POST, "/api/export?format=json", None)).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let bundle: Value = serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let rows = bundle["tables"]["settings"].as_array().unwrap();
    assert!(rows.iter().any(|r| r["key"] == "tutorials"), "the export holds the tutorials key: {rows:?}");

    let (s, v) = call(&a, req(Method::POST, "/api/delete-all", Some(json!({"confirm": DELETE_PHRASE})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(get_progress(&a).await, json!({ "v": 1, "progress": {}, "nudges": [] }));
}
