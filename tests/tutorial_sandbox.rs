//! add-feature-tutorials T1 (design D8): a request marked `X-Resume-Tutorial: 1` (the HUD's tutorial
//! sandbox) is refused with 409 `tutorial_sandbox` on every route that writes, sends, approves,
//! deletes, builds or calls a model, before its handler runs. Only the tutorial progress route is
//! on the reviewed allowlist. Every test runs on its own temporary data directory with a fake
//! mailer and a fake builder: nothing here can reach the network.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::{Output, Paths, Report, TailorOpts};
use resume::mail::{FakeMailer, MemorySecrets};
use resume::server::{router, AccountConfig, AppConfig, AppState, EditorConfig, OutreachConfig, PrivacyConfig};
use resume::store::privacy::DELETE_PHRASE;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tower::ServiceExt;

const MARK: &str = "x-resume-tutorial";

/// Writes the reviewed allowlist permits under the marker (method, route as written in the source).
const ALLOWED: &[(&str, &str)] = &[("PUT", "/api/tutorials/progress")];

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

struct Ws {
    _dir: tempfile::TempDir,
    data: PathBuf,
    app: Router,
    mailer: Arc<FakeMailer>,
    builds: Arc<AtomicUsize>,
}

fn workspace() -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::copy(root().join("tests/fixtures/profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(root().join("tests/fixtures/lexicon.txt"), data.join("lexicon.txt")).unwrap();
    let out_dir = dir.path().join("output");
    let out_b = out_dir.clone();
    let builds = Arc::new(AtomicUsize::new(0));
    let counter = builds.clone();
    let builder: resume::server::Builder = Arc::new(move |_jd: &str, opts: &TailorOpts, _log: &mut dyn FnMut(String)| {
        counter.fetch_add(1, Ordering::SeqCst);
        let stem = format!("Jordan-{}-Resume", resume::engine::slugify(&opts.job));
        std::fs::create_dir_all(&out_b)?;
        let pdf = out_b.join(format!("{stem}.pdf"));
        std::fs::write(&pdf, b"%PDF-1.4 fake")?;
        let tex = out_b.join(format!("{stem}.tex"));
        std::fs::write(&tex, "x")?;
        let report_txt = out_b.join(format!("{stem}.ats.txt"));
        std::fs::write(&report_txt, "r")?;
        Ok(Output { stem, pdf, tex, report_txt, report: Report { match_pct: 80.0, ..Default::default() } })
    });
    let cfg = AppConfig {
        store: resume::store::import::open_data_dir(&data).unwrap().store,
        jobs_dir: dir.path().join("jobs"),
        out_dir: out_dir.clone(),
        builder,
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("no fetch in tests")),
    };
    let state = AppState::new(cfg).unwrap();
    let mut paths = Paths::new(&data.join("profile.toml"), &data.join("lexicon.txt"));
    paths.out = out_dir;
    paths.jobs = dir.path().join("jobs");
    state.enable_editor(EditorConfig { paths: paths.clone(), backups: data.join("profile.backups"), assistant: None, claude_bin: None }).unwrap();
    state.enable_account(AccountConfig { profile: data.join("profile.toml") }).unwrap();
    let mailer = Arc::new(FakeMailer::default());
    state
        .enable_outreach(OutreachConfig { paths, mailer: mailer.clone(), secrets: Arc::new(MemorySecrets::default()), polisher: None, poll_every: None })
        .unwrap();
    state.enable_privacy(PrivacyConfig { data_dir: data.clone(), profile: data.join("profile.toml") }).unwrap();
    Ws { _dir: dir, data, app: router(state), mailer, builds }
}

fn req(method: Method, uri: &str, body: Option<Value>, tutorial: bool) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:7878");
    if tutorial {
        b = b.header(MARK, "1");
    }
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

async fn sign_in(ws: &Ws) {
    let (s, v) = call(&ws.app, req(Method::PUT, "/api/account", Some(json!({"name": "Ada Lovelace", "email": "ada@example.com"})), false)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

fn refused(s: StatusCode, v: &Value) -> bool {
    s == StatusCode::CONFLICT && v["error"] == "tutorial_sandbox"
}

/// Every `.route("<path>", <methods>)` in the API source, as (METHOD, path) pairs.
fn source_routes() -> BTreeSet<(String, String)> {
    let mut out = BTreeSet::new();
    for entry in std::fs::read_dir(root().join("src/api")).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().and_then(|e| e.to_str()) != Some("rs") {
            continue;
        }
        let src = std::fs::read_to_string(&path).unwrap();
        for line in src.lines() {
            let Some(start) = line.find(".route(\"") else { continue };
            let rest = &line[start + 8..];
            let Some(end) = rest.find('"') else { continue };
            let route = rest[..end].to_string();
            let methods = &rest[end..];
            for m in ["get", "post", "put", "patch", "delete"] {
                let needle_a = format!("{m}(");
                let hit = methods.match_indices(&needle_a).any(|(i, _)| i == 0 || !methods.as_bytes()[i - 1].is_ascii_alphanumeric() && methods.as_bytes()[i - 1] != b'_');
                if hit {
                    out.insert((m.to_uppercase(), route.clone()));
                }
            }
        }
    }
    out
}

/// A concrete URL for a route pattern (`{id}` and friends filled in with harmless values).
fn concrete(route: &str) -> String {
    route.replace("{kind}", "cover-letter").replace("{*rest}", "x").replace("{*path}", "x").replace("{area}", "jobs").replace("{id}", "tutorial-probe")
}

#[test]
fn the_route_scan_sees_the_whole_api() {
    let routes = source_routes();
    for expected in [("POST", "/api/emails/{id}/send"), ("POST", "/api/delete-all"), ("POST", "/api/runs"), ("GET", "/api/runs"), ("PUT", "/api/tutorials/progress")] {
        assert!(routes.contains(&(expected.0.to_string(), expected.1.to_string())), "missing {expected:?} in {routes:?}");
    }
    assert!(routes.len() > 60, "{}", routes.len());
}

#[tokio::test]
async fn every_write_route_is_refused_under_the_marker_or_reviewed() {
    let ws = workspace();
    sign_in(&ws).await;
    let mut unrefused = Vec::new();
    for (method, route) in source_routes() {
        let writes = method != "GET" || route.starts_with("/download/");
        if !writes {
            continue;
        }
        let allowed = ALLOWED.iter().any(|(m, r)| *m == method && *r == route);
        let m = Method::from_bytes(method.as_bytes()).unwrap();
        let (s, v) = call(&ws.app, req(m, &concrete(&route), Some(json!({})), true)).await;
        if allowed {
            assert!(!refused(s, &v), "{method} {route} is on the allowlist but was refused");
        } else if !refused(s, &v) {
            unrefused.push(format!("{method} {route} -> {s} {v}"));
        }
    }
    assert!(unrefused.is_empty(), "write routes not refused under the tutorial marker:\n{}", unrefused.join("\n"));
}

#[tokio::test]
async fn reads_still_work_under_the_marker() {
    let ws = workspace();
    sign_in(&ws).await;
    for uri in ["/api/health", "/api/account", "/api/applications", "/api/stats", "/api/tutorials/progress"] {
        let (s, v) = call(&ws.app, req(Method::GET, uri, None, true)).await;
        assert_eq!(s, StatusCode::OK, "{uri}: {v}");
    }
    // The progress write is the one allowed write.
    let (s, v) = call(&ws.app, req(Method::PUT, "/api/tutorials/progress", Some(json!({"v": 1, "progress": {}, "nudges": []})), true)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

#[tokio::test]
async fn a_marked_send_sends_nothing_and_logs_nothing() {
    let ws = workspace();
    sign_in(&ws).await;
    // A real application, contact and draft, made outside the tutorial.
    let jd = std::fs::read_to_string(root().join("tests/fixtures/jd-frontend.txt")).unwrap();
    let (s, v) = call(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": jd, "job": "Demo Probe"})), false)).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let run = v["run_id"].as_str().unwrap().to_string();
    let mut app_id = String::new();
    for _ in 0..300 {
        let (_, r) = call(&ws.app, req(Method::GET, &format!("/api/runs/{run}"), None, false)).await;
        if r["status"] == "done" {
            app_id = r["app_id"].as_str().unwrap().to_string();
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(!app_id.is_empty(), "the build finished");
    let (s, v) = call(&ws.app, req(Method::PUT, "/api/mail/account", Some(json!({"email": "sender@example.com", "from_name": "Ada", "app_password": "abcd efgh ijkl mnop"})), false)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (_, c) = call(&ws.app, req(Method::POST, "/api/contacts", Some(json!({"app_id": app_id, "name": "Sam Example", "email": "sam@demo.example.com"})), false)).await;
    let (s, e) = call(&ws.app, req(Method::POST, "/api/emails/draft", Some(json!({"app_id": app_id, "contact_id": c["id"], "kind": "initial"})), false)).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    let email = e["id"].as_str().unwrap().to_string();
    let (_, audit_before) = call(&ws.app, req(Method::GET, "/api/audit-log", None, false)).await;

    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/emails/{email}/send"), Some(json!({"confirm": true})), true)).await;
    assert!(refused(s, &v), "{s} {v}");
    assert!(ws.mailer.sent().is_empty(), "nothing reached the mailer");
    let (_, audit_after) = call(&ws.app, req(Method::GET, "/api/audit-log", None, false)).await;
    assert_eq!(audit_before, audit_after, "no audit entry for a refused send");
    let (_, o) = call(&ws.app, req(Method::GET, "/api/outreach", None, false)).await;
    let draft = o["emails"].as_array().and_then(|es| es.iter().find(|x| x["id"] == email.as_str())).cloned().unwrap_or(Value::Null);
    assert_ne!(draft["status"], "sent", "{draft}");

    // A marked build does not build; a marked delete-all deletes nothing.
    let before = ws.builds.load(Ordering::SeqCst);
    let (s, v) = call(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": "React engineer", "job": "Tutorial Co"})), true)).await;
    assert!(refused(s, &v), "{s} {v}");
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(ws.builds.load(Ordering::SeqCst), before, "no build ran");
    let (s, v) = call(&ws.app, req(Method::POST, "/api/delete-all", Some(json!({"confirm": DELETE_PHRASE})), true)).await;
    assert!(refused(s, &v), "{s} {v}");
    let (_, apps) = call(&ws.app, req(Method::GET, "/api/applications", None, false)).await;
    assert_eq!(apps.as_array().unwrap().len(), 1, "the application is still there");
    assert!(!ws.data.join("backups").exists(), "no delete backup was even started");

    // A marked preference save changes nothing.
    let (_, prefs_before) = call(&ws.app, req(Method::GET, "/api/preferences", None, false)).await;
    let (s, v) = call(&ws.app, req(Method::PUT, "/api/preferences", Some(json!({"remote": "only"})), true)).await;
    assert!(refused(s, &v), "{s} {v}");
    let (_, prefs_after) = call(&ws.app, req(Method::GET, "/api/preferences", None, false)).await;
    assert_eq!(prefs_before, prefs_after);
}

#[tokio::test]
async fn any_marker_value_refuses_fail_closed() {
    let ws = workspace();
    sign_in(&ws).await;
    // Any value of the marker counts as tutorial mode (fail closed), so a typo never sends for real.
    for value in ["1", "true", "yes", "0"] {
        let r = Request::builder()
            .method(Method::POST)
            .uri("/api/delete-all")
            .header(header::HOST, "127.0.0.1:7878")
            .header(MARK, value)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"confirm": DELETE_PHRASE}).to_string()))
            .unwrap();
        let (s, v) = call(&ws.app, r).await;
        assert!(refused(s, &v), "marker {value:?}: {s} {v}");
    }
}
