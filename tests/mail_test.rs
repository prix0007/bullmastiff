//! Gmail test connection (desktop-first-run task 4.1, design D5): `classify_mail_error` over the
//! replies Gmail really sends, `POST /api/mail/test` with step progress, and `PUT /api/mail/account`
//! with the same codes. The fake transport replays each reply; nothing reaches Gmail.
//!
//! Fictional data only (Jordan Sample).

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::mail::{classify_mail_error, FakeMailer, MailErrorCode, MailStep, MemorySecrets, SecretStore};
use resume::server::{router, AppConfig, AppState, OutreachConfig};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tower::ServiceExt;

const EMAIL: &str = "jordan.sample@example.com";
const PASSWORD: &str = "abcd efgh ijkl mnop";

struct Ws {
    _dir: tempfile::TempDir,
    state: AppState,
    app: Router,
    mailer: Arc<FakeMailer>,
    secrets: Arc<MemorySecrets>,
}

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

struct Reply {
    code: String,
    step: String,
    raw: String,
}

fn replies() -> Vec<Reply> {
    let text = std::fs::read_to_string(fixtures().join("mail/gmail-errors.json")).unwrap();
    let v: Value = serde_json::from_str(&text).unwrap();
    v["replies"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| Reply {
            code: r["code"].as_str().unwrap().into(),
            step: r["step"].as_str().unwrap().into(),
            raw: r["raw"].as_str().unwrap().replace("{email}", EMAIL),
        })
        .collect()
}

fn workspace() -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let cfg = AppConfig {
        store: resume::store::import::open_data_dir(&root.join("data")).unwrap().store,
        jobs_dir: root.join("jobs"),
        out_dir: root.join("output"),
        builder: Arc::new(|_: &str, _: &resume::engine::TailorOpts, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let state = AppState::new(cfg).unwrap();
    let mailer = Arc::new(FakeMailer::default());
    let secrets = Arc::new(MemorySecrets::default());
    let mut paths = Paths::new(&fixtures().join("profile.toml"), &fixtures().join("lexicon.txt"));
    paths.out = root.join("output");
    state
        .enable_outreach(OutreachConfig { paths, mailer: mailer.clone(), secrets: secrets.clone(), polisher: None, poll_every: None })
        .unwrap();
    Ws { _dir: dir, app: router(state.clone()), state, mailer, secrets }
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

async fn call(app: &Router, r: Request<Body>) -> (StatusCode, String) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, String::from_utf8_lossy(&bytes).to_string())
}

/// The streamed lines of `POST /api/mail/test`: the steps, then the result.
async fn test_mail(ws: &Ws, body: Option<Value>) -> (StatusCode, Vec<Value>, String) {
    let (s, text) = call(&ws.app, req(Method::POST, "/api/mail/test", body)).await;
    let lines = text.lines().filter(|l| !l.trim().is_empty()).filter_map(|l| serde_json::from_str(l).ok()).collect();
    (s, lines, text)
}

fn steps(lines: &[Value]) -> Vec<String> {
    lines.iter().filter_map(|l| l["step"].as_str().filter(|_| l.get("done").is_none()).map(str::to_string)).collect()
}

fn creds() -> Value {
    json!({ "email": EMAIL, "app_password": PASSWORD })
}

async fn connect(ws: &Ws) {
    let (s, text) = call(&ws.app, req(Method::PUT, "/api/mail/account", Some(json!({"email": EMAIL, "from_name": "Jordan Sample", "app_password": PASSWORD})))).await;
    assert_eq!(s, StatusCode::OK, "{text}");
}

fn step_of(s: &str) -> MailStep {
    match s {
        "signing_in" => MailStep::SigningIn,
        "checking_send" => MailStep::CheckingSend,
        other => panic!("unknown step {other}"),
    }
}

#[test]
fn every_real_reply_maps_to_its_code() {
    let all = replies();
    for code in ["auth_failed", "two_step_off", "app_passwords_blocked", "imap_disabled", "offline", "timeout", "unknown"] {
        assert!(all.iter().any(|r| r.code == code), "a fixture for {code}");
    }
    for r in &all {
        assert_eq!(classify_mail_error(&r.raw).as_str(), r.code, "{:?}", r.raw);
    }
}

#[test]
fn every_code_has_short_plain_copy() {
    use MailErrorCode::*;
    assert_eq!(AuthFailed.message(), "Google rejected the password. Make a new app password and paste it.");
    assert_eq!(Unknown.message(), "Couldn't sign in to Gmail. Try again, or make a new app password.");
    let all = [AuthFailed, TwoStepOff, AppPasswordsBlocked, ImapDisabled, Offline, Timeout, Unknown];
    let mut seen = std::collections::HashSet::new();
    for c in all {
        let m = c.message();
        assert!(!m.is_empty() && m.len() <= 110, "{c:?}: short copy, long help in a tip: {m}");
        assert!(seen.insert(m), "{c:?}: its own copy");
        // "IMAP" stays only where it names the Gmail setting to turn on.
        for raw in ["IMAP", "SMTP", "5.7", "AUTHENTICATIONFAILED", "os error"].into_iter().filter(|r| !(c == ImapDisabled && *r == "IMAP")) {
            assert!(!m.contains(raw), "{c:?}: no transport jargon ({raw})");
        }
    }
}

#[tokio::test]
async fn a_good_password_passes_both_steps_and_saves_nothing() {
    let ws = workspace();
    let (s, lines, text) = test_mail(&ws, Some(creds())).await;
    assert_eq!(s, StatusCode::OK, "{text}");
    assert_eq!(steps(&lines), ["signing_in", "checking_send"]);
    let done = lines.last().unwrap();
    assert_eq!(done["done"], true);
    assert_eq!(done["ok"], true, "{done}");
    assert!(!text.contains("abcd"), "the password is never echoed");
    assert!(ws.secrets.get(EMAIL).unwrap().is_none(), "a test saves nothing");
    let (_, o) = call(&ws.app, req(Method::GET, "/api/outreach", None)).await;
    let o: Value = serde_json::from_str(&o).unwrap();
    assert_eq!(o["settings"]["configured"], false);
    assert!(o["settings"]["email"].is_null(), "{o}");
    assert_eq!(ws.mailer.checked(), [EMAIL], "the given account was checked once");
    assert!(ws.mailer.sent().is_empty(), "nothing is sent");
}

#[tokio::test]
async fn each_real_reply_gives_its_code_and_copy_never_the_raw_text() {
    for r in replies() {
        let ws = workspace();
        ws.mailer.fail_check(step_of(&r.step), Some(&r.raw));
        let (s, lines, text) = test_mail(&ws, Some(creds())).await;
        assert_eq!(s, StatusCode::OK, "{text}");
        let done = lines.last().unwrap();
        assert_eq!(done["ok"], false, "{done}");
        assert_eq!(done["code"], r.code.as_str(), "{:?}", r.raw);
        assert_eq!(done["step"], r.step.as_str());
        assert_eq!(done["message"].as_str().unwrap(), classify_mail_error(&r.raw).message());
        let expected: &[&str] = if r.step == "signing_in" { &["signing_in"] } else { &["signing_in", "checking_send"] };
        assert_eq!(steps(&lines), expected, "{}", r.code);
        for piece in r.raw.lines().map(str::trim).filter(|l| l.len() > 12) {
            assert!(!text.contains(piece), "raw server text reached the response: {piece}");
        }
        assert!(!text.contains("abcd"), "the password is never echoed");
        assert!(!text.contains(EMAIL), "the address is not echoed");
        assert!(ws.secrets.get(EMAIL).unwrap().is_none(), "a failed test saves nothing");
    }
}

#[tokio::test]
async fn the_raw_reply_goes_to_the_log_with_the_address_and_password_redacted() {
    let ws = workspace();
    let raw = format!("permanent error (535): 5.7.8 Username and Password not accepted for {EMAIL} ({PASSWORD}) - gsmtp");
    ws.mailer.fail_check(MailStep::CheckingSend, Some(&raw));
    let (_, lines, _) = test_mail(&ws, Some(creds())).await;
    assert_eq!(lines.last().unwrap()["code"], "auth_failed");
    let log = ws.state.mail_log();
    let line = log.iter().find(|l| l.contains("Username and Password not accepted")).unwrap_or_else(|| panic!("raw text logged: {log:?}"));
    assert!(line.contains("auth_failed") && line.contains("checking_send"), "{line}");
    assert!(!line.contains(EMAIL) && !line.contains("jordan.sample"), "address redacted: {line}");
    assert!(!line.contains(PASSWORD) && !line.contains("abcdefghijklmnop"), "password redacted: {line}");
}

#[tokio::test]
async fn an_empty_body_tests_the_saved_account_and_keeps_the_last_result() {
    let ws = workspace();
    let (s, text) = call(&ws.app, req(Method::POST, "/api/mail/test", Some(json!({})))).await;
    assert_eq!(s, StatusCode::CONFLICT, "no saved account: {text}");
    connect(&ws).await;
    let before = ws.mailer.checked().len();
    let (s, lines, text) = test_mail(&ws, None).await;
    assert_eq!(s, StatusCode::OK, "{text}");
    assert_eq!(lines.last().unwrap()["ok"], true);
    assert_eq!(&ws.mailer.checked()[before..], [EMAIL], "the saved account was tested");
    let (_, o) = call(&ws.app, req(Method::GET, "/api/outreach", None)).await;
    let o: Value = serde_json::from_str(&o).unwrap();
    assert_eq!(o["settings"]["last_test"]["ok"], true, "{o}");
    assert!(o["settings"]["last_test"]["at_ms"].as_u64().unwrap() > 0);

    ws.mailer.fail_check(MailStep::SigningIn, Some("No Response: [AUTHENTICATIONFAILED] Invalid credentials (Failure)"));
    let (_, lines, _) = test_mail(&ws, Some(json!({}))).await;
    assert_eq!(lines.last().unwrap()["code"], "auth_failed");
    let (_, o) = call(&ws.app, req(Method::GET, "/api/outreach", None)).await;
    let o: Value = serde_json::from_str(&o).unwrap();
    assert_eq!(o["settings"]["last_test"]["ok"], false);
    assert_eq!(o["settings"]["last_test"]["code"], "auth_failed");
    assert_eq!(o["settings"]["configured"], true, "a failed test of the saved account disconnects nothing");
    assert_eq!(ws.secrets.get(EMAIL).unwrap().as_deref(), Some("abcdefghijklmnop"), "the saved password is kept");
    assert!(!o.to_string().contains("Invalid credentials"), "{o}");
}

#[tokio::test]
async fn bad_input_is_refused_before_anything_is_tried() {
    let ws = workspace();
    let (s, _) = call(&ws.app, req(Method::POST, "/api/mail/test", Some(json!({"email": "not-an-address", "app_password": PASSWORD})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = call(&ws.app, req(Method::POST, "/api/mail/test", Some(json!({"email": EMAIL, "app_password": "   "})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(ws.mailer.checked().is_empty());
}

#[tokio::test]
async fn no_answer_within_the_budget_is_a_timeout() {
    let ws = workspace();
    ws.state.set_mail_test_budget(Duration::from_millis(150));
    ws.mailer.set_check_delay_ms(1_000);
    let t = std::time::Instant::now();
    let (_, lines, _) = test_mail(&ws, Some(creds())).await;
    assert!(t.elapsed() < Duration::from_millis(800), "the budget ends the test: {:?}", t.elapsed());
    let done = lines.last().unwrap();
    assert_eq!(done["code"], "timeout", "{done}");
    assert_eq!(done["message"], MailErrorCode::Timeout.message());
}

#[tokio::test]
async fn connecting_returns_the_same_codes_and_stores_nothing_on_failure() {
    for r in replies() {
        let ws = workspace();
        ws.mailer.fail_check(step_of(&r.step), Some(&r.raw));
        let (s, text) = call(&ws.app, req(Method::PUT, "/api/mail/account", Some(json!({"email": EMAIL, "from_name": "Jordan Sample", "app_password": PASSWORD})))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{text}");
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["code"], r.code.as_str(), "{:?}", r.raw);
        assert_eq!(v["error"].as_str().unwrap(), classify_mail_error(&r.raw).message());
        for piece in r.raw.lines().map(str::trim).filter(|l| l.len() > 12) {
            assert!(!text.contains(piece), "raw server text reached the response: {piece}");
        }
        assert!(!text.contains("abcd"));
        assert!(ws.secrets.get(EMAIL).unwrap().is_none(), "nothing stored after {}", r.code);
    }
}

/// Owner compatibility (design "Owner compatibility"): a data folder saved before this change, with
/// an account, a finished tour and Gmail connected, opens as before: the account loads (no setup
/// gate), the Gmail settings and the keychain item are kept, Test connection works on the saved
/// account without changing any setting, and nothing starts the PDF engine warm-up on its own.
#[tokio::test]
async fn a_data_folder_from_before_this_change_keeps_gmail_and_opens_as_before() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let store = resume::store::import::open_data_dir(&root.join("data")).unwrap().store;
    // What the build before this change saved: no `last_test` in the mail settings.
    let old_mail = json!({
        "email": EMAIL, "from_name": "Jordan Sample", "daily_cap": 7, "follow_up_days": 3,
        "has_secret": true, "last_check_ms": 1_796_409_000_000u64, "last_error": null
    });
    store
        .with(|s| {
            s.settings().set("mail", &old_mail)?;
            s.account().put(&resume::account_api::Account { name: "Jordan Sample".into(), email: EMAIL.into(), tour_done: true, setup_done: true })
        })
        .unwrap();
    let secrets = Arc::new(MemorySecrets::default());
    secrets.set(EMAIL, "abcdefghijklmnop").unwrap();
    let cfg = AppConfig {
        store: store.clone(),
        jobs_dir: root.join("jobs"),
        out_dir: root.join("output"),
        builder: Arc::new(|_: &str, _: &resume::engine::TailorOpts, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let state = AppState::new(cfg).unwrap();
    state.enable_account(resume::server::AccountConfig { profile: fixtures().join("profile.toml") }).unwrap();
    let mailer = Arc::new(FakeMailer::default());
    let mut paths = Paths::new(&fixtures().join("profile.toml"), &fixtures().join("lexicon.txt"));
    paths.out = root.join("output");
    state.enable_outreach(OutreachConfig { paths, mailer: mailer.clone(), secrets: secrets.clone(), polisher: None, poll_every: None }).unwrap();
    let app = router(state);

    let (s, text) = call(&app, req(Method::GET, "/api/account", None)).await;
    assert_eq!(s, StatusCode::OK, "the account loads, so the HUD opens without setup: {text}");
    let (_, o) = call(&app, req(Method::GET, "/api/outreach", None)).await;
    let o: Value = serde_json::from_str(&o).unwrap();
    let st = &o["settings"];
    assert_eq!((st["configured"].clone(), st["email"].clone(), st["daily_cap"].clone(), st["follow_up_days"].clone()), (json!(true), json!(EMAIL), json!(7), json!(3)), "{st}");
    assert!(st["last_test"].is_null(), "never tested yet: {st}");

    let (s, text) = call(&app, req(Method::POST, "/api/mail/test", None)).await;
    assert_eq!(s, StatusCode::OK, "{text}");
    assert!(text.contains(r#""ok":true"#), "{text}");
    assert_eq!(mailer.checked(), [EMAIL], "the saved account was tested");
    assert!(mailer.sent().is_empty());
    let saved: Value = store.with(|s| s.settings().get("mail")).unwrap().unwrap();
    for (k, v) in old_mail.as_object().unwrap() {
        assert_eq!(&saved[k], v, "{k} kept");
    }
    assert_eq!(saved["last_test"]["ok"], true);
    assert_eq!(secrets.get(EMAIL).unwrap().as_deref(), Some("abcdefghijklmnop"), "the keychain item is untouched");

    // Rollback: settings saved now still load in a build that has no `last_test`.
    #[derive(serde::Deserialize)]
    #[allow(dead_code)]
    struct OldMailSettings {
        email: Option<String>,
        from_name: String,
        daily_cap: usize,
        follow_up_days: u64,
        has_secret: bool,
        last_check_ms: Option<u64>,
        last_error: Option<String>,
    }
    let old: OldMailSettings = serde_json::from_value(saved).unwrap();
    assert_eq!(old.daily_cap, 7);

    // Nothing starts the PDF engine warm-up on its own.
    let (_, tools) = call(&app, req(Method::GET, "/api/tools/status", None)).await;
    let tools: Value = serde_json::from_str(&tools).unwrap();
    assert_ne!(tools["latex"]["state"], "downloading", "{tools}");
}
