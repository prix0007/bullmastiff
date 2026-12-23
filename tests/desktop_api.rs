//! The HUD's desktop routes (desktop-shell-macos D2, D4, D7, D11): restoring a pre-update backup,
//! the Diagnostics report, and the native bridge (pickers, Open at login), which answers 404 in a
//! browser build. Temp folders and fictional data only.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::api::desktop_api::{self, DesktopBridge, Pick};
use resume::engine::Paths;
use resume::server::{router, AppConfig, AppState, PrivacyConfig};
use resume::store::import::{open_data_dir, open_data_dir_migrating};
use resume::store::migrations::{Migration, MIGRATIONS};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn app(root: &Path) -> Router {
    app_with(root, MIGRATIONS)
}

/// The server on a database at `list`'s newest schema version.
fn app_with(root: &Path, list: &[Migration]) -> Router {
    if !root.join("profile.toml").exists() {
        std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
        std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    }
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths, open_data_dir_migrating(root, list).unwrap().store)).unwrap();
    state.enable_privacy(PrivacyConfig { data_dir: root.to_path_buf(), profile: root.join("profile.toml") }).unwrap();
    router(state)
}

fn req(method: Method, uri: &str, body: Option<Value>) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:9220");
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

fn next_list() -> &'static [Migration] {
    let mut list = MIGRATIONS.to_vec();
    let v = MIGRATIONS.len() as u32 + 1;
    list.push(Migration { version: v, name: "synthetic_next_api", sql: "CREATE TABLE synthetic_next_api (x INTEGER)" });
    Box::leak(list.into_boxed_slice())
}

#[tokio::test]
async fn pre_update_backups_are_listed_verified_and_restored() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    drop(open_data_dir(root).unwrap());
    let next = next_list();
    drop(open_data_dir_migrating(root, next).unwrap());
    let a = app_with(root, next);

    let (s, v) = call(&a, req(Method::GET, "/api/backups/pre-update", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let list = v["backups"].as_array().unwrap();
    assert_eq!(list.len(), 1, "{v}");
    let name = list[0]["name"].as_str().unwrap().to_string();
    assert_eq!(list[0]["verified"], true);

    let (s, v) = call(&a, req(Method::POST, "/api/backups/pre-update/verify", Some(json!({ "name": name })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
    assert_eq!(v["schema_version"], MIGRATIONS.len());

    let (s, _) = call(&a, req(Method::POST, "/api/backups/pre-update/verify", Some(json!({ "name": "../../etc" })))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // No restart hook (resume serve): staged, and the user restarts.
    let (s, v) = call(&a, req(Method::POST, "/api/backups/pre-update/restore", Some(json!({ "name": name })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["staged"], true);
    assert_eq!(v["restart"], "manual");
    assert_eq!(resume::store::pre_update::pending_restore(root).as_deref(), Some(name.as_str()));

    // The desktop app registers a hook: the server restarts onto the backup by itself.
    let restarts = Arc::new(AtomicUsize::new(0));
    let r = restarts.clone();
    desktop_api::set_restart_hook(Some(Arc::new(move || {
        r.fetch_add(1, Ordering::SeqCst);
    })));
    let (s, v) = call(&a, req(Method::POST, "/api/backups/pre-update/restore", Some(json!({ "name": name })))).await;
    desktop_api::set_restart_hook(None);
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["restart"], "automatic");
    for _ in 0..50 {
        if restarts.load(Ordering::SeqCst) > 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(restarts.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn the_diagnostics_report_is_redacted_text() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    let (s, v) = call(&a, req(Method::GET, "/api/diagnostics/report", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let text = v["text"].as_str().unwrap();
    assert!(text.contains("Version:"), "{text}");
    assert!(!text.contains("/Users/"), "home paths are redacted: {text}");
}

struct FakeBridge {
    login: AtomicBool,
    cancel: bool,
}

impl DesktopBridge for FakeBridge {
    fn pick_folder(&self, _title: Option<String>) -> Pick {
        let cancel = self.cancel;
        Box::pin(async move { (!cancel).then(|| PathBuf::from("/tmp/jordan-sample-folder")) })
    }
    fn pick_file(&self, _title: Option<String>, extensions: Vec<String>) -> Pick {
        Box::pin(async move { Some(PathBuf::from(format!("/tmp/jordan-sample.{}", extensions.first().map(String::as_str).unwrap_or("txt")))) })
    }
    fn autostart(&self) -> anyhow::Result<bool> {
        Ok(self.login.load(Ordering::SeqCst))
    }
    fn set_autostart(&self, on: bool) -> anyhow::Result<bool> {
        self.login.store(on, Ordering::SeqCst);
        Ok(on)
    }
    fn reveal_download(&self) -> anyhow::Result<()> {
        if self.cancel {
            anyhow::bail!("The file isn't in Downloads any more.")
        }
        Ok(())
    }
    fn update_status(&self) -> Value {
        json!({ "state": "ready", "current": "0.1.0", "version": "0.2.0", "percent": null, "auto": self.login.load(Ordering::SeqCst), "error": null })
    }
    fn set_auto_update(&self, on: bool) -> anyhow::Result<()> {
        self.login.store(on, Ordering::SeqCst);
        Ok(())
    }
    fn check_update(&self) {}
    fn install_update(&self) -> desktop_api::Install {
        let busy = self.cancel;
        Box::pin(async move { if busy { Err("An application is being filled.".into()) } else { Ok(()) } })
    }
}

#[tokio::test]
async fn the_native_bridge_is_404_in_a_browser_and_answers_in_the_app() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    desktop_api::set_bridge(None);
    for (m, uri) in [(Method::POST, "/api/desktop/pick-folder"), (Method::POST, "/api/desktop/pick-file"), (Method::GET, "/api/desktop/autostart"), (Method::GET, "/api/desktop/update"), (Method::POST, "/api/desktop/update/install")] {
        let (s, _) = call(&a, req(m, uri, Some(json!({})))).await;
        assert_eq!(s, StatusCode::NOT_FOUND, "{uri}");
    }
    desktop_api::set_bridge(Some(Arc::new(FakeBridge { login: AtomicBool::new(false), cancel: false })));
    let (s, v) = call(&a, req(Method::POST, "/api/desktop/pick-folder", Some(json!({ "title": "Choose a folder" })))).await;
    assert_eq!((s, v["path"].as_str()), (StatusCode::OK, Some("/tmp/jordan-sample-folder")));
    let (s, v) = call(&a, req(Method::POST, "/api/desktop/pick-file", Some(json!({ "extensions": ["pdf"] })))).await;
    assert_eq!((s, v["path"].as_str()), (StatusCode::OK, Some("/tmp/jordan-sample.pdf")));
    let (s, v) = call(&a, req(Method::GET, "/api/desktop/autostart", None)).await;
    assert_eq!((s, v["enabled"].clone()), (StatusCode::OK, json!(false)));
    let (s, v) = call(&a, req(Method::PUT, "/api/desktop/autostart", Some(json!({ "enabled": true })))).await;
    assert_eq!((s, v["enabled"].clone()), (StatusCode::OK, json!(true)));
    // Downloads and updates.
    let (s, _) = call(&a, req(Method::POST, "/api/desktop/reveal-download", Some(json!({})))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, v) = call(&a, req(Method::PUT, "/api/desktop/update", Some(json!({ "enabled": false })))).await;
    assert_eq!((s, v["auto"].clone()), (StatusCode::OK, json!(false)));
    let (s, v) = call(&a, req(Method::GET, "/api/desktop/update", None)).await;
    assert_eq!((s, v["state"].as_str(), v["version"].as_str()), (StatusCode::OK, Some("ready"), Some("0.2.0")));
    for uri in ["/api/desktop/update/check", "/api/desktop/update/install"] {
        assert_eq!(call(&a, req(Method::POST, uri, Some(json!({})))).await.0, StatusCode::OK, "{uri}");
    }
    // A cancelled picker answers a null path.
    desktop_api::set_bridge(Some(Arc::new(FakeBridge { login: AtomicBool::new(false), cancel: true })));
    let (s, v) = call(&a, req(Method::POST, "/api/desktop/pick-folder", Some(json!({})))).await;
    assert_eq!((s, v["path"].clone()), (StatusCode::OK, Value::Null));
    // Refusals say why.
    let (s, v) = call(&a, req(Method::POST, "/api/desktop/update/install", Some(json!({})))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert!(v.to_string().contains("being filled"), "{v}");
    assert_eq!(call(&a, req(Method::POST, "/api/desktop/reveal-download", Some(json!({})))).await.0, StatusCode::NOT_FOUND);
    // A CORS-simple request (no body, or a text/plain or form body) never opens a picker: like
    // every other mutating route, the pickers need an application/json body.
    for uri in ["/api/desktop/pick-folder", "/api/desktop/pick-file", "/api/desktop/reveal-download", "/api/desktop/update/check", "/api/desktop/update/install"] {
        let (s, _) = call(&a, req(Method::POST, uri, None)).await;
        assert_eq!(s, StatusCode::UNSUPPORTED_MEDIA_TYPE, "{uri} with no body");
        for ct in ["text/plain", "application/x-www-form-urlencoded"] {
            let r = Request::builder()
                .method(Method::POST)
                .uri(uri)
                .header(header::HOST, "127.0.0.1:9220")
                .header(header::CONTENT_TYPE, ct)
                .body(Body::from(r#"{"title":"x"}"#))
                .unwrap();
            let (s, _) = call(&a, r).await;
            assert_eq!(s, StatusCode::UNSUPPORTED_MEDIA_TYPE, "{uri} as {ct}");
        }
    }
    desktop_api::set_bridge(None);
}
