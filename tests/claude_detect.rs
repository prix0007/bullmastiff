//! desktop-ai-provider section 4: Claude Code is found without the app's own PATH (design D3):
//! the login shell's PATH (read once, 3 s limit) and the known install folders, with the same
//! vetting; a too-old CLI is `cli_outdated`.
//!
//! Safety: every shell and `claude` here is a script in a temp folder; nothing real is run.
#![cfg(unix)]

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use http_body_util::BodyExt;
use resume::ai::claude_code::{version_status, CliVersion};
use resume::core::tools::{current_uid, login_shell_path, resolve_with, Lookup, Source, Tool, LOGIN_SHELL_TIMEOUT};
use resume::engine::Paths;
use resume::server::{router, AiConfig, AppConfig, AppState, ClaudeBin};
use serde_json::{json, Value};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tower::ServiceExt;

fn script(path: &Path, body: &str) -> PathBuf {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path.to_path_buf()
}

/// A `claude` that reports `version` and is signed in.
fn fake_claude(dir: &Path, version: &str) -> PathBuf {
    script(
        &dir.join("claude"),
        &format!(
            r#"if [ "$1" = "--version" ]; then echo "{version} (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ]; then echo '{{"loggedIn":true,"subscriptionType":"pro"}}'; exit 0; fi
cat > /dev/null; echo '{{"is_error":false,"structured_output":{{"reply":"hi","proposals":[]}}}}'"#
        ),
    )
}

fn lookup(path: &str, shell: Option<PathBuf>) -> Lookup {
    Lookup { override_path: None, exe_dir: None, known: vec![], path: Some(path.into()), uid: current_uid(), shell }
}

#[test]
fn the_login_shell_path_finds_claude_when_the_app_path_lacks_it() {
    let d = tempfile::tempdir().unwrap();
    let bin_dir = d.path().join("user-bin");
    let claude = fake_claude(&bin_dir, "2.1.30");
    // A shell whose profile prints noise, then sets PATH, then runs the command.
    let shell = script(&d.path().join("fake-zsh"), &format!("echo 'Welcome back, Jordan'\nPATH='{}:/usr/bin:/bin'; export PATH\neval \"$2\"", bin_dir.display()));
    let p = login_shell_path(&shell, LOGIN_SHELL_TIMEOUT).expect("the PATH line");
    assert!(p.to_string_lossy().starts_with(&bin_dir.display().to_string()), "{p:?}");
    assert!(!p.to_string_lossy().contains("Welcome"), "only the PATH line is read");

    // The app's own PATH lacks it: found through the shell.
    assert!(resolve_with(Tool::Claude, &lookup("/usr/bin:/bin", None)).is_err());
    let r = resolve_with(Tool::Claude, &lookup("/usr/bin:/bin", Some(shell))).unwrap();
    assert_eq!(r.path, claude);
    assert_eq!(r.source, Source::Shell);
}

#[test]
fn a_shell_that_hangs_is_skipped_after_3_seconds() {
    assert_eq!(LOGIN_SHELL_TIMEOUT, Duration::from_secs(3));
    let d = tempfile::tempdir().unwrap();
    let shell = script(&d.path().join("slow-zsh"), "sleep 20");
    let start = Instant::now();
    assert_eq!(login_shell_path(&shell, LOGIN_SHELL_TIMEOUT), None);
    let took = start.elapsed();
    assert!(took >= Duration::from_millis(2900) && took < Duration::from_millis(4500), "{took:?}");
    // And a lookup through it is a plain "missing", not a hang.
    let start = Instant::now();
    assert!(resolve_with(Tool::Claude, &lookup("/usr/bin:/bin", Some(shell))).is_err());
    assert!(start.elapsed() < Duration::from_millis(4500));
}

#[test]
fn a_known_location_is_found() {
    let d = tempfile::tempdir().unwrap();
    let home_local = d.path().join(".claude/local");
    let claude = fake_claude(&home_local, "2.1.30");
    let l = Lookup { known: vec![home_local.clone()], ..lookup("/usr/bin:/bin", None) };
    let r = resolve_with(Tool::Claude, &l).unwrap();
    assert_eq!((r.path, r.source), (claude, Source::Known));
    // The real lookup has the four known folders, home ones under $HOME.
    let real = Lookup::from_env(Tool::Claude);
    let home = PathBuf::from(std::env::var("HOME").unwrap());
    for k in [home.join(".claude/local"), home.join(".local/bin"), PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/local/bin")] {
        assert!(real.known.contains(&k), "{k:?} in {:?}", real.known);
    }
    assert!(real.shell.is_some() || std::env::var_os("SHELL").is_none(), "the login shell is asked for claude");
    assert!(Lookup::from_env(Tool::Tectonic).shell.is_none(), "only claude asks the login shell");
}

#[test]
fn a_too_old_cli_is_outdated() {
    assert_eq!(version_status(Some("2.1.30 (Claude Code)")), CliVersion::Ok);
    assert_eq!(version_status(Some("1.0.44 (Claude Code)")), CliVersion::Outdated);
    assert_eq!(version_status(None), CliVersion::Unknown, "an unreadable version is not blocked");
}

async fn call(app: &axum::Router, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:9364");
    let body = match body {
        Some(v) => {
            b = b.header(header::CONTENT_TYPE, "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    let res = app.clone().oneshot(b.body(body).unwrap()).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

fn app(bin: &Path) -> (tempfile::TempDir, axum::Router) {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    let fixtures = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    std::fs::copy(fixtures.join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures.join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    state.enable_ai(AiConfig { claude_bin: Some(ClaudeBin::At(bin.to_path_buf())), ..AiConfig::default() }).unwrap();
    state.enable_editor(resume::server::EditorConfig { paths: paths.clone(), backups: root.join("profile.backups"), assistant: None, claude_bin: None }).unwrap();
    (d, router(state))
}

#[tokio::test]
async fn status_reports_the_cli_and_an_old_one_is_refused() {
    let d = tempfile::tempdir().unwrap();
    let old = fake_claude(&d.path().join("old"), "1.0.44");
    let (_w, a) = app(&old);
    let (code, v) = call(&a, Method::PUT, "/api/ai/provider", Some(json!({ "provider": "claude-code" }))).await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
    assert_eq!(v["code"], "cli_outdated");
    assert_eq!(v["error"], "Update Claude Code, then check again.");
    // The older Connect button says to update, not to install.
    let (code, v) = call(&a, Method::POST, "/api/chat/connect", None).await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
    assert_eq!(v["code"], "cli_outdated", "{v}");
    assert_eq!(v["error"], "Update Claude Code, then check again.");
    let (_, s) = call(&a, Method::GET, "/api/ai/status", None).await;
    assert_eq!(s["cli"]["found"], true, "{s}");
    assert_eq!(s["cli"]["outdated"], true);
    assert_eq!(s["cli"]["version"], "1.0.44 (Claude Code)");

    let new = fake_claude(&d.path().join("new"), "2.1.30");
    let (_w2, a) = app(&new);
    let (_, s) = call(&a, Method::GET, "/api/ai/status", None).await;
    assert_eq!(s["cli"]["found"], true);
    assert_eq!(s["cli"]["signed_in"], true);
    assert_eq!(s["cli"]["plan"], "pro");
    assert_eq!(s["cli"]["outdated"], false);
    assert_eq!(s["cli"]["label"], "Claude Code (your own install)");
    let (code, v) = call(&a, Method::PUT, "/api/ai/provider", Some(json!({ "provider": "claude-code" }))).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    // The switch answers the same full status as GET /api/ai/status: without `cli`, the card
    // drew Claude Code as not found and disabled the radio the user had just chosen.
    assert_eq!(v["provider"], "claude-code", "{v}");
    assert_eq!(v["cli"]["found"], true, "{v}");
    assert_eq!(v["cli"]["label"], "Claude Code (your own install)", "{v}");
    let (code, v) = call(&a, Method::DELETE, "/api/ai/key", None).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["cli"]["found"], true, "the key delete answers the full status too: {v}");

    let (_w3, a) = app(&d.path().join("missing/claude"));
    let (code, v) = call(&a, Method::POST, "/api/chat/connect", None).await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
    assert_eq!(v["code"], "cli_missing", "{v}");
    // desktop-ai-provider D7: plain copy, no install command or URL.
    assert_eq!(v["error"], resume::ai::copy::AI_CLI_MISSING, "{v}");
    let (_, s) = call(&a, Method::GET, "/api/ai/status", None).await;
    assert_eq!(s["cli"]["found"], false);
    assert_eq!(s["cli"]["signed_in"], Value::Null);
}
