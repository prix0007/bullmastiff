//! desktop-core-portable 8.1 (design D7): `resume doctor` and `GET /api/system` share one report.
//! Each check is `ok`, `warn` or `fail` with a short message and a fix hint; the report never
//! shows an email address, a key or a token, and shows home paths as `~`. Any `fail` makes
//! `resume doctor` exit 1. Temp folders and fictional data (Jordan Sample) only; secrets live in the
//! in-memory keychain (RESUME_FAKE_KEYCHAIN=1).
#![cfg(unix)]

use resume::store::import::open_data_dir;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

const EMAIL: &str = "jordan.sample@example.com";
const KEY: &str = "sk-ant-TEST-not-a-key-0000000000000000";

const CHECKS: &[&str] = &[
    "data_dir",
    "output_dir",
    "jobs_dir",
    "database",
    "tool:tectonic",
    "tool:pdftotext",
    "tool:claude",
    "pdf_text",
    "keyring",
    "browser",
    "ai_provider",
    "gmail",
];

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// A workspace under a fake home, with the fictional profile, a database and a connected
/// (fictional) Gmail account in the mail settings.
fn workspace(home: &Path) -> PathBuf {
    let ws = home.join("Bullmastiff-test");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::copy(fixtures().join("profile.toml"), ws.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), ws.join("lexicon.txt")).unwrap();
    let data = open_data_dir(&ws).unwrap();
    data.store
        .with(|s| s.settings().set_as(resume::outreach_api::MAIL_SETTINGS_KEY, &json!({ "email": EMAIL, "from_name": "Jordan Sample", "has_secret": true })))
        .unwrap();
    drop(data);
    ws
}

fn doctor(home: &Path, ws: &Path, extra_env: &[(&str, &str)]) -> Output {
    let mut c = Command::new(env!("CARGO_BIN_EXE_resume"));
    c.args(["doctor", "--json", "--workspace"])
        .arg(ws)
        .env_remove("RESUME_NO_APPLY_BROWSER") // CI sets it, which turns auto-apply off
        .env("HOME", home)
        .env("RESUME_FAKE_MAIL", "1")
        .env("RESUME_FAKE_ASSISTANT", "1")
        .env("RESUME_FAKE_KEYCHAIN", "1")
        .env("ANTHROPIC_API_KEY", KEY);
    for (k, v) in extra_env {
        c.env(k, v);
    }
    c.output().unwrap()
}

fn report(o: &Output) -> Value {
    serde_json::from_slice(&o.stdout).unwrap_or_else(|e| panic!("doctor --json printed JSON ({e}): {}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr)))
}

fn check<'a>(r: &'a Value, id: &str) -> &'a Value {
    r["checks"].as_array().unwrap().iter().find(|c| c["id"] == id).unwrap_or_else(|| panic!("no {id} check: {r}"))
}

#[test]
fn doctor_json_lists_every_check_with_a_status() {
    let d = tempfile::tempdir().unwrap();
    let home = d.path().canonicalize().unwrap();
    let ws = workspace(&home);
    let o = doctor(&home, &ws, &[]);
    let r = report(&o);
    for id in CHECKS {
        let c = check(&r, id);
        let status = c["status"].as_str().unwrap_or_default();
        assert!(["ok", "warn", "fail"].contains(&status), "{id}: {c}");
        assert!(c["label"].as_str().is_some_and(|l| !l.is_empty()), "{id} has a label: {c}");
        assert!(c["message"].as_str().is_some_and(|m| !m.is_empty()), "{id} has a message: {c}");
        if status != "ok" {
            assert!(c["hint"].as_str().is_some_and(|h| !h.is_empty()), "{id} ({status}) has a fix hint: {c}");
        }
    }
    assert_eq!(check(&r, "data_dir")["status"], "ok", "{r}");
    assert_eq!(check(&r, "database")["status"], "ok", "{r}");
    assert_eq!(check(&r, "keyring")["status"], "ok", "the test keychain is reachable: {r}");
    assert_eq!(check(&r, "gmail")["status"], "ok", "{r}");
    let fails = r["checks"].as_array().unwrap().iter().filter(|c| c["status"] == "fail").count();
    assert_eq!(r["summary"]["fail"].as_u64(), Some(fails as u64), "{r}");
    assert_eq!(o.status.code(), Some(if fails > 0 { 1 } else { 0 }), "exit code follows the fails: {r}");
}

#[test]
fn a_missing_tool_is_a_fail_with_a_hint_and_exit_1() {
    let d = tempfile::tempdir().unwrap();
    let home = d.path().canonicalize().unwrap();
    let ws = workspace(&home);
    let o = doctor(&home, &ws, &[("RESUME_TECTONIC", "/nonexistent/bin/tectonic")]);
    let r = report(&o);
    let c = check(&r, "tool:tectonic");
    assert_eq!(c["status"], "fail", "{c}");
    assert!(c["hint"].as_str().is_some_and(|h| h.contains("RESUME_TECTONIC")), "{c}");
    assert_eq!(o.status.code(), Some(1), "any fail exits 1");
}

#[test]
fn the_report_has_no_email_key_or_token_and_home_paths_are_tilde() {
    let d = tempfile::tempdir().unwrap();
    let home = d.path().canonicalize().unwrap();
    let ws = workspace(&home);
    let o = doctor(&home, &ws, &[]);
    let all = format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));
    assert!(!all.contains(EMAIL), "no email address: {all}");
    assert!(!all.contains("example.com"), "no email domain: {all}");
    assert!(!all.contains(KEY) && !all.contains("sk-ant"), "no key: {all}");
    assert!(!all.contains(home.to_str().unwrap()), "no home path: {all}");
    let r = report(&o);
    let data = check(&r, "data_dir");
    assert_eq!(data["path"].as_str(), Some("~/Bullmastiff-test"), "{data}");
    assert!(check(&r, "ai_provider")["message"].as_str().unwrap().contains("API key"), "the provider kind, not the key: {r}");
}

#[test]
fn doctor_never_creates_or_seeds_anything() {
    let d = tempfile::tempdir().unwrap();
    let home = d.path().canonicalize().unwrap();
    let ws = home.join("not-created-yet");
    let o = doctor(&home, &ws, &[]);
    let r = report(&o);
    assert!(!ws.exists(), "doctor is read-only: {r}");
    assert_eq!(check(&r, "data_dir")["status"], "warn", "a missing data folder is a warning: {r}");
    assert_eq!(check(&r, "database")["status"], "warn", "{r}");
}

/// Every entry under `dir` with its kind, bytes and mode (doctor must leave the folder exactly so).
fn listing(dir: &Path) -> Vec<(PathBuf, u32, Vec<u8>)> {
    use std::os::unix::fs::PermissionsExt;
    let mut out = vec![];
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        let m = p.symlink_metadata().unwrap();
        let bytes = if m.is_file() { std::fs::read(&p).unwrap() } else { vec![] };
        out.push((p.strip_prefix(dir).unwrap().to_path_buf(), m.permissions().mode() & 0o777, bytes));
    }
    out.sort();
    out
}

#[test]
fn doctor_on_a_stopped_database_writes_nothing_into_the_data_folder() {
    let d = tempfile::tempdir().unwrap();
    let home = d.path().canonicalize().unwrap();
    // A stopped server's folder: a WAL database closed cleanly (no -wal or -shm left).
    let ws = workspace(&home);
    for f in ["resume.db-wal", "resume.db-shm"] {
        assert!(!ws.join(f).exists(), "the fixture is a cleanly closed database ({f})");
    }
    let before = listing(&ws);
    let o = doctor(&home, &ws, &[]);
    let r = report(&o);
    assert_eq!(check(&r, "database")["status"], "ok", "doctor read the database: {r}");
    assert_eq!(listing(&ws), before, "doctor created or changed nothing in the data folder");
}

#[test]
fn the_system_report_on_a_stopped_database_writes_nothing() {
    // GET /api/system's path: the same report, built in-process.
    let d = tempfile::tempdir().unwrap();
    let home = d.path().canonicalize().unwrap();
    let ws = workspace(&home);
    let before = listing(&ws);
    let cfg = resume::core::system::SystemConfig { data_dir: ws.clone(), out_dir: ws.join("output"), jobs_dir: ws.join("jobs"), fake_keychain: true, fake_assistant: true };
    let r = serde_json::to_value(resume::core::system::report(&cfg, false)).unwrap();
    assert_eq!(check(&r, "database")["status"], "ok", "{r}");
    assert_eq!(check(&r, "gmail")["message"], "Connected", "the mail setting was read: {r}");
    assert_eq!(listing(&ws), before, "the report created or changed nothing in the data folder");
}

/// The doctor names the browser auto-apply launches: a choice saved in Settings wins over the
/// first detected browser, and a saved browser outside /Applications is not "No supported browser".
#[test]
fn the_browser_check_reports_the_saved_choice() {
    let d = tempfile::tempdir().unwrap();
    let home = d.path().canonicalize().unwrap();
    let ws = workspace(&home);
    let program = home.join("Apps/Example.app/Contents/MacOS/Example");
    std::fs::create_dir_all(program.parent().unwrap()).unwrap();
    std::fs::write(&program, "#!/bin/sh\n").unwrap();
    let data = open_data_dir(&ws).unwrap();
    data.store.with(|s| s.settings().set_as("apply.browser", &json!({ "id": "custom", "path": program }))).unwrap();
    drop(data);
    let r = report(&doctor(&home, &ws, &[("RESUME_APPLY_BROWSER", "")]));
    let b = check(&r, "browser");
    assert_eq!(b["status"], "ok", "{b}");
    assert_eq!(b["message"], "Example", "{b}");
    assert_eq!(b["path"], "~/Apps/Example.app/Contents/MacOS/Example", "{b}");
}

#[test]
fn doctor_text_output_has_one_line_per_check() {
    let d = tempfile::tempdir().unwrap();
    let home = d.path().canonicalize().unwrap();
    let ws = workspace(&home);
    let o = Command::new(env!("CARGO_BIN_EXE_resume"))
        .args(["doctor", "--workspace"])
        .arg(&ws)
        .env("HOME", &home)
        .env("RESUME_FAKE_KEYCHAIN", "1")
        .output()
        .unwrap();
    let out = String::from_utf8_lossy(&o.stdout);
    for label in ["Data folder", "Database", "Keychain"] {
        assert!(out.contains(label), "{label}: {out}");
    }
    assert!(out.lines().any(|l| l.starts_with("ok ") || l.starts_with("OK")), "{out}");
}

// ------------------------------------------------------------------ GET /api/system

mod api {
    use super::*;
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use resume::core::system::SystemConfig;
    use resume::engine::Paths;
    use resume::server::{router, AppConfig, AppState};
    use tower::ServiceExt;

    async fn get(app: &axum::Router, uri: &str) -> (StatusCode, Value) {
        let r = Request::builder().method(Method::GET).uri(uri).header(header::HOST, "127.0.0.1:9332").body(Body::empty()).unwrap();
        let res = app.clone().oneshot(r).await.unwrap();
        let s = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn get_api_system_returns_the_same_report() {
        let d = tempfile::tempdir().unwrap();
        let home = d.path().canonicalize().unwrap();
        let ws = workspace(&home);
        let cli = report(&doctor(&home, &ws, &[]));

        let mut paths = Paths::new(&ws.join("profile.toml"), &ws.join("lexicon.txt"));
        paths.out = ws.join("output");
        paths.jobs = ws.join("jobs");
        std::fs::create_dir_all(&paths.jobs).unwrap();
        let state = AppState::new(AppConfig::with_engine(paths.clone(), open_data_dir(&ws).unwrap().store)).unwrap();
        state
            .enable_system(SystemConfig { data_dir: ws.clone(), out_dir: paths.out.clone(), jobs_dir: paths.jobs.clone(), fake_keychain: true, fake_assistant: true })
            .unwrap();
        let a = router(state);
        let (s, api) = get(&a, "/api/system").await;
        assert_eq!(s, StatusCode::OK, "{api}");
        let ids = |r: &Value| r["checks"].as_array().unwrap().iter().map(|c| c["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(ids(&api), ids(&cli), "the same checks, in the same order");
        for id in ["database", "keyring", "gmail"] {
            assert_eq!(check(&api, id)["status"], check(&cli, id)["status"], "{id}");
        }
        let text = api.to_string();
        assert!(!text.contains(EMAIL), "{text}");
        assert_eq!(api["deep"], false);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_route_is_404_until_enabled() {
        let d = tempfile::tempdir().unwrap();
        let home = d.path().canonicalize().unwrap();
        let ws = workspace(&home);
        let paths = Paths::new(&ws.join("profile.toml"), &ws.join("lexicon.txt"));
        let mut p = paths.clone();
        p.out = ws.join("output");
        let a = router(AppState::new(AppConfig::with_engine(p, open_data_dir(&ws).unwrap().store)).unwrap());
        assert_eq!(get(&a, "/api/system").await.0, StatusCode::NOT_FOUND);
    }
}
