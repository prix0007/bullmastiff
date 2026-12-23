//! desktop-ai-provider section 3: the API key in the keyring (service `resume-hud-anthropic`,
//! account `api-key`) and its check through `GET /v1/models` (design D2).
//!
//! Safety: every "Anthropic" here is a loopback mock; the keys are made up; the keyring is the
//! `keyring::mock` store (or memory); the spawned server uses a temp data folder, a temp HOME,
//! port 9362 and the fake mail, assistant and keychain.
#![cfg(unix)]

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::models::{check_key, KeyCheck};
use resume::core::secrets::SecretStore;
use resume::engine::Paths;
use resume::server::{router, AiConfig, AppConfig, AppState, EditorConfig, PrivacyConfig};
use serde_json::{json, Value};
use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tower::ServiceExt;

const GOOD: &str = "sk-ant-test-good-0000000000a1F2";
const BAD: &str = "sk-ant-test-bad-00000000000zzzz";
const BROKE: &str = "sk-ant-test-broke-000000000b0b0";
const BUSY: &str = "sk-ant-test-busy-0000000000c0c0";
const ENV: &str = "sk-ant-test-env-00000000000e9e9";

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

#[derive(Clone, Copy)]
enum Mode {
    /// Answers by the key: GOOD 200, BAD 401, BROKE 403 billing, BUSY 429.
    ByKey,
    /// Accepts and never answers.
    Hang,
}

/// A loopback Models API. Records each request's head (method, path and headers).
fn mock(mode: Mode) -> (String, Arc<Mutex<Vec<String>>>) {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = l.local_addr().unwrap();
    let seen = Arc::new(Mutex::new(vec![]));
    let s2 = seen.clone();
    std::thread::spawn(move || {
        for s in l.incoming() {
            let Ok(mut s) = s else { continue };
            let s3 = s2.clone();
            std::thread::spawn(move || {
                let mut head = String::new();
                let mut r = std::io::BufReader::new(s.try_clone().unwrap());
                loop {
                    let mut line = String::new();
                    if r.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                        break;
                    }
                    head.push_str(&line);
                }
                s3.lock().unwrap().push(head.clone());
                if let Mode::Hang = mode {
                    std::thread::sleep(Duration::from_secs(30));
                    return;
                }
                let key = head.lines().find_map(|l| l.strip_prefix("x-api-key: ")).unwrap_or("").trim().to_string();
                let (status, body) = match key.as_str() {
                    GOOD | ENV => ("200 OK", json!({ "data": [{ "id": "claude-opus-5-5", "type": "model" }, { "id": "claude-haiku-5-5", "type": "model" }, { "id": "claude-legacy-1", "type": "model" }], "has_more": false })),
                    BROKE => ("403 Forbidden", json!({ "type": "error", "error": { "type": "billing_error", "message": "Your credit balance is too low to access the Anthropic API." } })),
                    BUSY => ("429 Too Many Requests", json!({ "type": "error", "error": { "type": "rate_limit_error", "message": "Rate limited" } })),
                    _ => ("401 Unauthorized", json!({ "type": "error", "error": { "type": "authentication_error", "message": "invalid x-api-key" } })),
                };
                let body = body.to_string();
                let _ = write!(s, "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            });
        }
    });
    (format!("http://{addr}"), seen)
}

/// A base URL nothing listens on.
fn refused() -> String {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = l.local_addr().unwrap();
    drop(l);
    format!("http://{addr}")
}

#[test]
fn each_models_answer_maps_to_its_code() {
    let (base, seen) = mock(Mode::ByKey);
    let t = Duration::from_secs(5);
    let ok: KeyCheck = check_key(&base, GOOD, t);
    assert_eq!(ok.code, "ok");
    assert_eq!(ok.models, vec!["claude-opus-5-5".to_string(), "claude-haiku-5-5".to_string()], "only the offered models");
    assert_eq!(check_key(&base, BAD, t).code, "invalid_key");
    assert_eq!(check_key(&base, BROKE, t).code, "no_credit");
    assert_eq!(check_key(&base, BUSY, t).code, "rate_limited");
    assert!(check_key(&base, BAD, t).models.is_empty());
    let head = seen.lock().unwrap()[0].clone();
    assert!(head.starts_with("GET /v1/models"), "{head}");
    assert!(head.contains(&format!("x-api-key: {GOOD}")));
    assert!(head.to_lowercase().contains("anthropic-version: "));

    assert_eq!(check_key(&refused(), GOOD, t).code, "offline");
    let (hang, _) = mock(Mode::Hang);
    let start = Instant::now();
    assert_eq!(check_key(&hang, GOOD, Duration::from_secs(1)).code, "timeout");
    assert!(start.elapsed() < Duration::from_secs(5));
}

struct Ws {
    _dir: tempfile::TempDir,
    root: PathBuf,
    app: Router,
    secrets: Arc<resume::core::secrets::KeyringSecrets>,
}

fn workspace(base: &str, env_key: Option<&str>) -> Ws {
    let d = tempfile::tempdir().unwrap();
    let root = d.path().to_path_buf();
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(&root).unwrap().store)).unwrap();
    let secrets = Arc::new(resume::core::secrets::anthropic_store(true));
    assert_eq!(secrets.service(), "resume-hud-anthropic");
    state
        .enable_ai(AiConfig {
            secrets: secrets.clone(),
            env_key: env_key.map(str::to_string),
            api_base: base.to_string(),
            check_timeout: Duration::from_secs(1),
            ..AiConfig::default()
        })
        .unwrap();
    state.enable_editor(EditorConfig { paths: paths.clone(), backups: root.join("profile.backups"), assistant: None, claude_bin: None }).unwrap();
    state.enable_privacy(PrivacyConfig { data_dir: root.clone(), profile: paths.profile.clone() }).unwrap();
    Ws { _dir: d, root, app: router(state), secrets }
}

fn req(method: Method, uri: &str, body: Option<Value>) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:9361");
    let body = match body {
        Some(v) => {
            b = b.header(header::CONTENT_TYPE, "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    b.body(body).unwrap()
}

/// Status, JSON body and the raw body text (to check no key leaks into any response).
async fn call(app: &Router, r: Request<Body>) -> (StatusCode, Value, String) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null), String::from_utf8_lossy(&bytes).to_string())
}

/// Every byte of the data folder (the database, its WAL, any file), as lossy text.
fn folder_text(root: &Path) -> String {
    let mut out = String::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if let Ok(b) = std::fs::read(&p) {
                out.push_str(&String::from_utf8_lossy(&b));
            }
        }
    }
    out
}

#[tokio::test]
async fn validate_reports_the_code_and_saves_nothing() {
    let (base, _) = mock(Mode::ByKey);
    let ws = workspace(&base, None);
    for (key, code) in [(GOOD, "ok"), (BAD, "invalid_key"), (BROKE, "no_credit"), (BUSY, "rate_limited")] {
        let (s, v, raw) = call(&ws.app, req(Method::POST, "/api/ai/key/validate", Some(json!({ "key": format!("  {key}\n") })))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        assert_eq!(v["code"], code, "{key}: {v}");
        assert!(!raw.contains(key), "the key is never echoed");
    }
    assert_eq!(ws.secrets.get("api-key").unwrap(), None, "a check saves nothing");
    // With no key given and none stored: no_key.
    let (s, v, _) = call(&ws.app, req(Method::POST, "/api/ai/key/validate", Some(json!({})))).await;
    assert_eq!((s, v["code"].clone()), (StatusCode::OK, json!("no_key")), "{v}");
}

#[tokio::test]
async fn a_good_key_is_kept_only_in_the_keyring() {
    let (base, _) = mock(Mode::ByKey);
    let ws = workspace(&base, None);
    let (s, v, raw) = call(&ws.app, req(Method::PUT, "/api/ai/key", Some(json!({ "key": format!(" {GOOD} ") })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["code"], "ok");
    assert_eq!(v["saved"], true);
    assert_eq!(v["status"]["provider"], "api", "saving a key selects the API key");
    assert!(!raw.contains(GOOD));
    assert_eq!(ws.secrets.get("api-key").unwrap().as_deref(), Some(GOOD), "trimmed, in the keyring");

    let (_, st, raw) = call(&ws.app, req(Method::GET, "/api/ai/status", None)).await;
    assert_eq!(st["key"]["last4"], "a1F2");
    assert_eq!(st["key"]["source"], "keychain");
    assert_eq!(st["key"]["stored"], true);
    assert_eq!(st["key"]["unchecked"], false);
    assert!(!raw.contains(GOOD) && !raw.contains("good-0000"), "only the last 4 characters: {raw}");

    // A validation of the stored key (empty body).
    let (_, v, _) = call(&ws.app, req(Method::POST, "/api/ai/key/validate", Some(json!({})))).await;
    assert_eq!(v["code"], "ok");

    // Not in the export, not in the data folder.
    let (s, _, raw) = call(&ws.app, req(Method::POST, "/api/export?format=json", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert!(!raw.contains(GOOD), "not in the export");
    assert!(!folder_text(&ws.root).contains(GOOD), "not in the database or any file");
}

#[tokio::test]
async fn an_invalid_key_saves_nothing() {
    let (base, _) = mock(Mode::ByKey);
    let ws = workspace(&base, None);
    let (s, v, raw) = call(&ws.app, req(Method::PUT, "/api/ai/key", Some(json!({ "key": BAD })))).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(v["code"], "invalid_key");
    assert_eq!(v["saved"], false);
    assert_eq!(v["error"], "Anthropic rejected this key. Check you copied all of it.");
    assert!(!raw.contains(BAD));
    assert_eq!(ws.secrets.get("api-key").unwrap(), None);
    let (_, st, _) = call(&ws.app, req(Method::GET, "/api/ai/status", None)).await;
    assert_eq!(st["provider"], "off");

    // A blank key is refused before any check.
    let (s, _, _) = call(&ws.app, req(Method::PUT, "/api/ai/key", Some(json!({ "key": "   " })))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn an_offline_save_is_flagged_unchecked() {
    let ws = workspace(&refused(), None);
    let (s, v, _) = call(&ws.app, req(Method::PUT, "/api/ai/key", Some(json!({ "key": GOOD })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["code"], "offline");
    assert_eq!((v["saved"].clone(), v["unchecked"].clone()), (json!(true), json!(true)));
    assert_eq!(ws.secrets.get("api-key").unwrap().as_deref(), Some(GOOD));
    let (_, st, _) = call(&ws.app, req(Method::GET, "/api/ai/status", None)).await;
    assert_eq!(st["key"]["unchecked"], true);
    assert_eq!(st["provider"], "api");

    // A hang is a timeout, also saved unchecked.
    let (hang, _) = mock(Mode::Hang);
    let ws = workspace(&hang, None);
    let (_, v, _) = call(&ws.app, req(Method::PUT, "/api/ai/key", Some(json!({ "key": GOOD })))).await;
    assert_eq!((v["code"].clone(), v["unchecked"].clone()), (json!("timeout"), json!(true)), "{v}");
}

#[tokio::test]
async fn delete_forgets_the_key_and_selects_off() {
    let (base, _) = mock(Mode::ByKey);
    let ws = workspace(&base, None);
    let (s, _, _) = call(&ws.app, req(Method::PUT, "/api/ai/key", Some(json!({ "key": GOOD })))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, v, _) = call(&ws.app, req(Method::DELETE, "/api/ai/key", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["provider"], "off");
    assert_eq!(v["key"]["stored"], false);
    assert_eq!(ws.secrets.get("api-key").unwrap(), None);
    let (s, v, _) = call(&ws.app, req(Method::PUT, "/api/ai/provider", Some(json!({ "provider": "api" })))).await;
    assert_eq!((s, v["code"].clone()), (StatusCode::CONFLICT, json!("no_key")));
}

/// Off plus a stored key, then Delete everything: AI stays off (the key goes with the data) and
/// nothing reaches Anthropic.
#[tokio::test]
async fn delete_everything_forgets_the_key_and_keeps_ai_off() {
    let (base, seen) = mock(Mode::ByKey);
    let ws = workspace(&base, None);
    let (s, _, _) = call(&ws.app, req(Method::PUT, "/api/ai/key", Some(json!({ "key": GOOD })))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, v, _) = call(&ws.app, req(Method::PUT, "/api/ai/provider", Some(json!({ "provider": "off" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let before = seen.lock().unwrap().len();
    let (s, v, _) = call(&ws.app, req(Method::POST, "/api/delete-all", Some(json!({ "confirm": resume::store::privacy::DELETE_PHRASE })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(v.get("warning").is_none(), "{v}");
    let (_, st, _) = call(&ws.app, req(Method::GET, "/api/ai/status", None)).await;
    assert_eq!(st["provider"], "off", "a wipe never turns AI back on: {st}");
    assert_eq!(st["key"]["stored"], false, "the key went with everything else");
    assert_eq!(ws.secrets.get("api-key").unwrap(), None);
    // An AI action has nothing to send to.
    let (s, _, _) = call(&ws.app, req(Method::POST, "/api/chat", Some(json!({ "messages": [{ "role": "user", "content": "hi" }] })))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(seen.lock().unwrap().len(), before, "no request reached the mock");
}

#[tokio::test]
async fn the_env_key_wins_and_is_reported_as_env() {
    let (base, _) = mock(Mode::ByKey);
    let ws = workspace(&base, Some(ENV));
    ws.secrets.set("api-key", GOOD).unwrap();
    let (_, st, raw) = call(&ws.app, req(Method::GET, "/api/ai/status", None)).await;
    assert_eq!(st["provider"], "api");
    assert_eq!(st["key"]["source"], "env");
    assert_eq!(st["key"]["last4"], "e9e9");
    assert_eq!(st["key"]["stored"], true, "a keychain key is also there");
    assert_eq!(st["env_override"], true);
    assert!(!raw.contains(ENV) && !raw.contains(GOOD));
}

/// The card asks for a key only when the API can't be used without one: an env key is enough.
#[tokio::test]
async fn api_ready_counts_an_env_key_without_a_stored_one() {
    let (base, _) = mock(Mode::ByKey);
    let ws = workspace(&base, Some(ENV));
    let (_, st, _) = call(&ws.app, req(Method::GET, "/api/ai/status", None)).await;
    assert_eq!(st["key"]["stored"], false, "{st}");
    assert_eq!(st["api_ready"], true, "{st}");
    let (base, _) = mock(Mode::ByKey);
    let ws = workspace(&base, None);
    let (_, st, _) = call(&ws.app, req(Method::GET, "/api/ai/status", None)).await;
    assert_eq!(st["api_ready"], false, "no key anywhere: {st}");
}

// ------------------------------------------------------------------ the real binary

const PORT: u16 = 9362;
const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

fn http(method: &str, path: &str, body: Option<&str>) -> (u16, String) {
    let mut s = std::net::TcpStream::connect(("127.0.0.1", PORT)).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(60))).unwrap();
    let body = body.unwrap_or("");
    write!(
        s,
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{PORT}\r\nOrigin: http://127.0.0.1:{PORT}\r\nCookie: bm_session={TOKEN}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut raw = String::new();
    s.read_to_string(&mut raw).unwrap();
    let status = raw.split_whitespace().nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
    (status, raw)
}

struct Kill(std::process::Child);
impl Drop for Kill {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// `resume serve` with a stderr pipe: the key never reaches a log line, the database or a file.
#[test]
fn the_server_never_logs_the_key() {
    let (base, _) = mock(Mode::ByKey);
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    std::fs::copy(fixtures().join("profile.toml"), data.path().join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), data.path().join("lexicon.txt")).unwrap();
    let mut cmd = std::process::Command::new(env!("CARGO_BIN_EXE_resume"));
    cmd.args(["serve", "--port", &PORT.to_string(), "--data-dir"])
        .arg(data.path())
        .env_remove("ANTHROPIC_API_KEY")
        .env("HOME", home.path())
        .env("RESUME_SESSION_TOKEN", TOKEN)
        .env("RESUME_FAKE_MAIL", "1")
        .env("RESUME_FAKE_ASSISTANT", "1")
        .env("RESUME_FAKE_KEYCHAIN", "1")
        .env("RESUME_NO_APPLY_BROWSER", "1")
        .env("RESUME_SCHEDULER", "off")
        .env("RESUME_ANTHROPIC_BASE", &base)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let mut child = Kill(cmd.spawn().unwrap());
    let err = child.0.stderr.take().unwrap();
    let log = Arc::new(Mutex::new(String::new()));
    let l2 = log.clone();
    std::thread::spawn(move || {
        for line in std::io::BufReader::new(err).lines().map_while(Result::ok) {
            l2.lock().unwrap().push_str(&(line + "\n"));
        }
    });
    let deadline = Instant::now() + Duration::from_secs(60);
    while std::net::TcpStream::connect(("127.0.0.1", PORT)).is_err() {
        assert!(Instant::now() < deadline, "the server didn't start: {}", log.lock().unwrap());
        std::thread::sleep(Duration::from_millis(100));
    }
    let (s, raw) = http("PUT", "/api/account", Some(&json!({ "name": "Jordan Sample", "email": "jordan@example.com" }).to_string()));
    assert_eq!(s, 200, "{raw}");
    let key_body = json!({ "key": GOOD }).to_string();
    let (s, raw) = http("POST", "/api/ai/key/validate", Some(&key_body));
    assert_eq!(s, 200, "{raw}");
    assert!(raw.contains("\"ok\""), "the test hook reaches the mock: {raw}");
    let (s, raw) = http("PUT", "/api/ai/key", Some(&key_body));
    assert_eq!(s, 200, "{raw}");
    assert!(!raw.contains(GOOD));
    let (s, raw) = http("PUT", "/api/ai/key", Some(&json!({ "key": BAD }).to_string()));
    assert_eq!(s, 422, "{raw}");
    let (_, raw) = http("GET", "/api/ai/status", None);
    assert!(raw.contains("a1F2") && !raw.contains(GOOD), "{raw}");
    let (s, raw) = http("POST", "/api/export?format=json", None);
    assert_eq!(s, 200);
    assert!(!raw.contains(GOOD));
    drop(child);
    std::thread::sleep(Duration::from_millis(200));
    let log = log.lock().unwrap().clone();
    assert!(!log.contains(GOOD) && !log.contains(BAD), "no key in the log:\n{log}");
    assert!(!folder_text(data.path()).contains(GOOD), "no key in the data folder");
}

#[test]
fn the_base_url_hook_is_loopback_only_and_never_in_a_shipped_build() {
    use resume::app::test_api_base_from as base;
    assert_eq!(base(Some("http://127.0.0.1:9363/"), false), "http://127.0.0.1:9363");
    assert_eq!(base(Some("http://127.0.0.1:9363"), true), "https://api.anthropic.com", "a shipped build ignores it");
    assert_eq!(base(Some("https://proxy.example.com"), false), "https://api.anthropic.com", "the key never goes to another host");
    assert_eq!(base(Some("http://127.0.0.1:1@evil.example"), false), "https://api.anthropic.com");
    assert_eq!(base(None, false), "https://api.anthropic.com");
}
