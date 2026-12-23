//! desktop-first-run section 2 (design D2, D8): `GET /api/setup/status`, the account's
//! `setup_done` flag, and the rule that a data folder from before this change never sees the
//! first-run setup again.
//!
//! Safety: fictional data (Jordan Sample) in temp folders; the mailer is the fake, secrets are in
//! memory, the AI provider is the in-process stand-in or a shell-script CLI. Browser detection and
//! the PDF engine probe are injected, so nothing looks at this computer's /Applications or tools.
#![cfg(unix)]

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::mail::{FakeMailer, MemorySecrets};
use resume::server::{router, AccountConfig, AiConfig, AppConfig, AppState, ClaudeBin, OutreachConfig};
use resume::apply::browser::Fs;
use resume::setup_api::{LatexStatus, SetupConfig};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

const BLANK: &str = include_str!("../resources/blank-profile.toml");

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// A data folder: the blank template or the Jordan Sample fixture profile.
fn folder(filled: bool) -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    if filled {
        std::fs::copy(fixtures().join("profile.toml"), d.path().join("profile.toml")).unwrap();
    } else {
        std::fs::write(d.path().join("profile.toml"), BLANK).unwrap();
    }
    std::fs::copy(fixtures().join("lexicon.txt"), d.path().join("lexicon.txt")).unwrap();
    d
}

/// A browser installed on the fake computer: its program inside the `.app`.
#[derive(Clone)]
struct BrowserFound {
    path: PathBuf,
}

/// The fake computer's files: only the installed browsers' programs (no Info.plist, no Spotlight).
struct FakeFs(Arc<Mutex<Vec<BrowserFound>>>);

impl Fs for FakeFs {
    fn home(&self) -> Option<PathBuf> {
        Some(PathBuf::from("/Users/jordan"))
    }
    fn is_file(&self, p: &Path) -> bool {
        self.0.lock().unwrap().iter().any(|b| b.path == p)
    }
    fn read(&self, _: &Path) -> Option<Vec<u8>> {
        None
    }
    fn spotlight(&self, _: &str) -> Vec<PathBuf> {
        vec![]
    }
    fn vet(&self, _: &Path) -> Result<(), &'static str> {
        Ok(())
    }
}

/// What the injected probes answer (changed by a test between calls).
#[derive(Clone)]
struct Probes {
    browsers: Arc<Mutex<Vec<BrowserFound>>>,
    latex: Arc<Mutex<LatexStatus>>,
}

fn latex(state: &str, files: u64, total: u64, bytes: u64) -> LatexStatus {
    LatexStatus { state: state.into(), files, total, bytes, code: None }
}

impl Probes {
    fn new() -> Self {
        Probes { browsers: Arc::new(Mutex::new(vec![])), latex: Arc::new(Mutex::new(latex("missing", 0, 0, 0))) }
    }

    fn config(&self) -> SetupConfig {
        let l = self.latex.clone();
        SetupConfig { fs: Arc::new(FakeFs(self.browsers.clone())), latex: Arc::new(move || l.lock().unwrap().clone()), browser_override: None }
    }
}

fn chrome() -> BrowserFound {
    BrowserFound { path: PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome") }
}

fn brave() -> BrowserFound {
    BrowserFound { path: PathBuf::from("/Applications/Brave Browser.app/Contents/MacOS/Brave Browser") }
}

fn start(root: &Path, probes: &Probes, ai: AiConfig) -> Router {
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    state.enable_account(AccountConfig { profile: root.join("profile.toml") }).unwrap();
    state.enable_ai(ai).unwrap();
    state
        .enable_outreach(OutreachConfig { paths, mailer: Arc::new(FakeMailer::default()), secrets: Arc::new(MemorySecrets::default()), polisher: None, poll_every: None })
        .unwrap();
    state.enable_setup(probes.config()).unwrap();
    router(state)
}

fn req(method: Method, uri: &str, body: Option<Value>) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:9461");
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

async fn status(app: &Router) -> Value {
    let (s, v) = call(app, req(Method::GET, "/api/setup/status", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

async fn make_account(app: &Router) {
    let (s, v) = call(app, req(Method::PUT, "/api/account", Some(json!({"name": "Jordan Sample", "email": "jordan.sample@example.com"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

fn set_setting(root: &Path, key: &str, value: Value) {
    resume::store::SharedStore::open(&root.join("resume.db")).unwrap().with(|s| s.settings().set(key, &value)).unwrap();
}

/// A fake `claude` CLI that is found but signed out.
fn signed_out_cli(dir: &Path) -> PathBuf {
    let bin = dir.join("claude");
    std::fs::write(&bin, "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo \"2.1.30 (Claude Code)\"; exit 0; fi\nif [ \"$1\" = \"auth\" ]; then echo '{\"loggedIn\":false}'; exit 0; fi\nexit 1\n").unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    bin
}

#[tokio::test]
async fn a_blank_install_reports_nothing_set_up() {
    let d = folder(false);
    let p = Probes::new();
    let app = start(d.path(), &p, AiConfig::default());
    let v = status(&app).await;
    assert_eq!(v["account"]["done"], false, "{v}");
    assert_eq!(v["setup_done"], false, "{v}");
    assert_eq!(v["profile"]["empty"], true, "{v}");
    assert_eq!(v["profile"]["roles"], 0);
    assert_eq!(v["ai"]["provider"], "off");
    assert_eq!(v["ai"]["state"], "off");
    assert_eq!(v["gmail"]["state"], "not_set");
    assert_eq!(v["browser"]["state"], "none_found");
    assert_eq!(v["browser"]["name"], Value::Null);
    assert_eq!(v["tools"]["latex"]["state"], "missing");
    assert!(["pdfium", "pdftotext", "missing"].contains(&v["tools"]["pdf_reader"].as_str().unwrap()), "{v}");
    assert!(v["network"].is_object(), "{v}");
}

#[tokio::test]
async fn a_filled_profile_is_counted_and_not_empty() {
    let d = folder(true);
    let p = Probes::new();
    let app = start(d.path(), &p, AiConfig::default());
    let v = status(&app).await;
    assert_eq!(v["profile"]["empty"], false, "{v}");
    assert!(v["profile"]["roles"].as_u64().unwrap() >= 1, "{v}");
    assert!(v["profile"]["schools"].as_u64().unwrap() >= 1, "{v}");
    assert!(v["profile"]["skills"].as_u64().unwrap() >= 1, "{v}");
}

#[tokio::test]
async fn ai_states_on_off_unchecked_and_invalid() {
    // On: the keyless stand-in counts as a working API provider.
    let d = folder(false);
    let p = Probes::new();
    let app = start(d.path(), &p, AiConfig { api: Some(Arc::new(resume::ai::Fake)), keyless_api: true, ..AiConfig::default() });
    let v = status(&app).await;
    assert_eq!(v["ai"]["provider"], "api", "{v}");
    assert_eq!(v["ai"]["state"], "ok", "{v}");
    make_account(&app).await;
    let (s, _) = call(&app, req(Method::PUT, "/api/ai/provider", Some(json!({"provider": "off"})))).await;
    assert_eq!(s, StatusCode::OK);
    let v = status(&app).await;
    assert_eq!(v["ai"]["provider"], "off");
    assert_eq!(v["ai"]["state"], "off");

    // Unchecked: a stored key whose check could not run.
    let d = folder(false);
    drop(resume::store::import::open_data_dir(d.path()).unwrap());
    set_setting(d.path(), resume::ai_api::KEY_UNCHECKED, json!(true));
    let secrets = Arc::new(resume::core::secrets::MemorySecrets::default());
    resume::core::secrets::SecretStore::set(&*secrets, resume::ai_api::KEY_ACCOUNT, "sk-ant-test-0000000000wxyz").unwrap();
    let app = start(d.path(), &p, AiConfig { secrets, api: Some(Arc::new(resume::ai::Fake)), ..AiConfig::default() });
    let v = status(&app).await;
    assert_eq!(v["ai"]["provider"], "api", "{v}");
    assert_eq!(v["ai"]["state"], "unchecked", "{v}");

    // Invalid: Claude Code chosen, found, but signed out.
    let d = folder(false);
    drop(resume::store::import::open_data_dir(d.path()).unwrap());
    set_setting(d.path(), resume::ai_api::CHAT_PROVIDER, json!("claude-code"));
    let bin = signed_out_cli(d.path());
    let app = start(d.path(), &p, AiConfig { claude_bin: Some(ClaudeBin::At(bin)), ..AiConfig::default() });
    let v = status(&app).await;
    assert_eq!(v["ai"]["provider"], "claude-code", "{v}");
    assert_eq!(v["ai"]["state"], "invalid", "{v}");
}

#[tokio::test]
async fn gmail_connected_and_failing() {
    let d = folder(false);
    let p = Probes::new();
    let app = start(d.path(), &p, AiConfig::default());
    make_account(&app).await;
    let (s, v) = call(&app, req(Method::PUT, "/api/mail/account", Some(json!({"email": "jordan.sample@gmail.com", "from_name": "Jordan Sample", "app_password": "abcd efgh ijkl mnop"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let v = status(&app).await;
    assert_eq!(v["gmail"]["state"], "connected", "{v}");

    // A saved account whose last inbox check failed.
    let d = folder(false);
    drop(resume::store::import::open_data_dir(d.path()).unwrap());
    let mail = resume::outreach_api::MailSettings {
        email: Some("jordan.sample@gmail.com".into()),
        has_secret: true,
        last_check_ms: Some(1_700_000_000_000),
        last_error: Some("signing in failed".into()),
        ..Default::default()
    };
    set_setting(d.path(), resume::outreach_api::MAIL_SETTINGS_KEY, serde_json::to_value(mail).unwrap());
    let app = start(d.path(), &p, AiConfig::default());
    let v = status(&app).await;
    assert_eq!(v["gmail"]["state"], "failing", "{v}");
    assert_eq!(v["gmail"]["last_check"], 1_700_000_000_000u64, "{v}");
    // The raw error text is not part of the status.
    assert!(!v.to_string().contains("signing in failed"), "{v}");
}

#[tokio::test]
async fn browser_is_the_one_auto_apply_launches() {
    // The same choice as `GET /api/apply/browser` and the launch (`BrowserPicker::selected`): a
    // saved choice still installed, else the first detected in the order Brave, Chrome, Chromium,
    // Edge, in /Applications or ~/Applications.
    let d = folder(false);
    let p = Probes::new();
    let app = start(d.path(), &p, AiConfig::default());
    let v = status(&app).await;
    assert_eq!(v["browser"]["state"], "none_found", "{v}");
    assert_eq!(v["browser"]["name"], Value::Null, "{v}");

    // Only Chrome: auto-apply launches Chrome.
    *p.browsers.lock().unwrap() = vec![chrome()];
    let v = status(&app).await;
    assert_eq!(v["browser"]["state"], "selected", "{v}");
    assert_eq!(v["browser"]["name"], "Chrome", "{v}");
    assert_eq!(v["browser"]["source"], "detected", "{v}");

    // Brave comes first whenever it is installed.
    *p.browsers.lock().unwrap() = vec![chrome(), brave()];
    let v = status(&app).await;
    assert_eq!(v["browser"]["name"], "Brave", "{v}");
    assert_eq!(v["browser"]["path"], brave().path.to_str().unwrap(), "{v}");

    // Brave in ~/Applications is found too.
    let home_brave = BrowserFound { path: PathBuf::from("/Users/jordan/Applications/Brave Browser.app/Contents/MacOS/Brave Browser") };
    *p.browsers.lock().unwrap() = vec![home_brave.clone()];
    let v = status(&app).await;
    assert_eq!(v["browser"]["name"], "Brave", "{v}");
    assert_eq!(v["browser"]["path"], home_brave.path.to_str().unwrap(), "{v}");

    // A saved choice wins over Brave while it is installed, and the read saves nothing.
    let d2 = folder(false);
    drop(resume::store::import::open_data_dir(d2.path()).unwrap());
    set_setting(d2.path(), "apply.browser", json!({"id": "chrome", "path": chrome().path}));
    *p.browsers.lock().unwrap() = vec![brave(), chrome()];
    let app2 = start(d2.path(), &p, AiConfig::default());
    let v = status(&app2).await;
    assert_eq!(v["browser"]["name"], "Chrome", "{v}");
    assert_eq!(v["browser"]["source"], "chosen", "{v}");
    // The chosen browser removed: back to the first detected.
    *p.browsers.lock().unwrap() = vec![brave()];
    assert_eq!(status(&app2).await["browser"]["name"], "Brave");
}

/// With auto-apply enabled, the status reads the server's own picker: a choice made through
/// `PUT /api/apply/browser` shows at once.
#[tokio::test]
async fn the_status_follows_the_auto_apply_picker() {
    let d = folder(false);
    let p = Probes::new();
    *p.browsers.lock().unwrap() = vec![brave(), chrome()];
    let mut paths = Paths::new(&d.path().join("profile.toml"), &d.path().join("lexicon.txt"));
    paths.out = d.path().join("output");
    let data = resume::store::import::open_data_dir(d.path()).unwrap();
    let store = data.store.clone();
    let state = AppState::new(AppConfig::with_engine(paths, data.store)).unwrap();
    state.enable_account(AccountConfig { profile: d.path().join("profile.toml") }).unwrap();
    // The setup's own fallback sees nothing: only the picker knows the browsers.
    state.enable_setup(Probes::new().config()).unwrap();
    let picker = Arc::new(resume::apply::browser::BrowserPicker::new(Arc::new(FakeFs(p.browsers.clone())), store, None));
    state.enable_browsers(picker.clone()).unwrap();
    let app = router(state);
    assert_eq!(status(&app).await["browser"]["name"], "Brave");
    picker.choose(&chrome().path).unwrap();
    let v = status(&app).await;
    assert_eq!(v["browser"]["name"], "Chrome", "{v}");
    assert_eq!(v["browser"]["source"], "chosen", "{v}");
}

#[tokio::test]
async fn the_override_wins_over_detection() {
    let d = folder(false);
    let p = Probes::new();
    *p.browsers.lock().unwrap() = vec![chrome()];
    let mut paths = Paths::new(&d.path().join("profile.toml"), &d.path().join("lexicon.txt"));
    paths.out = d.path().join("output");
    let state = AppState::new(AppConfig::with_engine(paths, resume::store::import::open_data_dir(d.path()).unwrap().store)).unwrap();
    state.enable_account(AccountConfig { profile: d.path().join("profile.toml") }).unwrap();
    let mut cfg = p.config();
    cfg.browser_override = Some(brave().path);
    state.enable_setup(cfg).unwrap();
    let app = router(state);
    let v = status(&app).await;
    assert_eq!(v["browser"]["state"], "selected");
    assert_eq!(v["browser"]["name"], "Brave", "{v}");
}

#[tokio::test]
async fn latex_states_pass_through() {
    let d = folder(false);
    let p = Probes::new();
    let app = start(d.path(), &p, AiConfig::default());
    for (state, files, total, bytes) in [("downloading", 40u64, 120u64, 4800u64), ("idle", 0, 0, 0), ("ready", 0, 0, 0), ("error", 0, 0, 0), ("missing", 0, 0, 0)] {
        *p.latex.lock().unwrap() = latex(state, files, total, bytes);
        let v = status(&app).await;
        assert_eq!(v["tools"]["latex"]["state"], state, "{v}");
        assert_eq!(v["tools"]["latex"]["files"], files);
        assert_eq!(v["tools"]["latex"]["bytes"], bytes);
        assert_eq!(v["tools"]["latex"]["total"], total);
    }
}

#[tokio::test]
async fn a_new_account_starts_with_setup_not_done_and_put_keeps_the_rest() {
    let d = folder(false);
    let p = Probes::new();
    let app = start(d.path(), &p, AiConfig::default());
    make_account(&app).await;
    let (_, v) = call(&app, req(Method::GET, "/api/account", None)).await;
    assert_eq!(v["account"]["setup_done"], false, "{v}");
    assert_eq!(status(&app).await["setup_done"], false);
    assert_eq!(status(&app).await["account"]["done"], true);

    let (s, _) = call(&app, req(Method::POST, "/api/account/tour", Some(json!({"done": true})))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, v) = call(&app, req(Method::PUT, "/api/account", Some(json!({"setup_done": true})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["account"]["setup_done"], true, "{v}");
    assert_eq!(v["account"]["tour_done"], true, "{v}");
    assert_eq!(v["account"]["name"], "Jordan Sample", "{v}");

    // Changing the name keeps both flags, across a restart too.
    let (s, _) = call(&app, req(Method::PUT, "/api/account", Some(json!({"name": "Jordan S", "email": "jordan.sample@example.com"})))).await;
    assert_eq!(s, StatusCode::OK);
    let app2 = start(d.path(), &p, AiConfig::default());
    let (_, v) = call(&app2, req(Method::GET, "/api/account", None)).await;
    assert_eq!(v["account"]["setup_done"], true, "{v}");
    assert_eq!(v["account"]["tour_done"], true, "{v}");
    assert_eq!(v["account"]["name"], "Jordan S");
    assert_eq!(status(&app2).await["setup_done"], true);
}

#[tokio::test]
async fn put_setup_done_needs_an_account_and_a_whole_name_and_email() {
    let d = folder(false);
    let p = Probes::new();
    let app = start(d.path(), &p, AiConfig::default());
    let (s, _) = call(&app, req(Method::PUT, "/api/account", Some(json!({"setup_done": true})))).await;
    assert_eq!(s, StatusCode::PRECONDITION_REQUIRED);
    let (s, _) = call(&app, req(Method::PUT, "/api/account", Some(json!({"name": "Jordan Sample"})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = call(&app, req(Method::PUT, "/api/account", Some(json!({})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    // Saving a new account with setup_done (the test helpers) is allowed.
    let (s, v) = call(&app, req(Method::PUT, "/api/account", Some(json!({"name": "Jordan Sample", "email": "jordan.sample@example.com", "setup_done": true})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["account"]["setup_done"], true);
}

/// The owner's case: a data folder written by an earlier build (an account, applications, Gmail
/// and settings, and no setup flag at all) opens as set up, and nothing in it changes.
#[tokio::test]
async fn a_data_folder_from_before_this_change_counts_as_set_up_and_is_left_alone() {
    let d = folder(true);
    {
        // What an earlier build wrote: the account row only (the flag did not exist).
        let data = resume::store::import::open_data_dir(d.path()).unwrap();
        data.store
            .with(|s| {
                s.conn().execute("INSERT INTO account (id, name, email, tour_done) VALUES (1, 'Jordan Sample', 'jordan.sample@example.com', 1)", [])?;
                s.settings().set("apply.fill_all", &json!(true))?;
                Ok(())
            })
            .unwrap();
    }
    let before = resume::store::SharedStore::open(&d.path().join("resume.db")).unwrap().with(|s| s.settings().all()).unwrap();
    let p = Probes::new();
    *p.browsers.lock().unwrap() = vec![brave(), chrome()];
    let app = start(d.path(), &p, AiConfig::default());
    let (_, v) = call(&app, req(Method::GET, "/api/account", None)).await;
    assert_eq!(v["account"]["setup_done"], true, "{v}");
    assert_eq!(v["account"]["tour_done"], true, "{v}");
    let s = status(&app).await;
    assert_eq!(s["setup_done"], true, "{s}");
    assert_eq!(s["browser"]["name"], "Brave", "{s}");
    // Reading the account and the status wrote nothing.
    let after = resume::store::SharedStore::open(&d.path().join("resume.db")).unwrap().with(|s| s.settings().all()).unwrap();
    assert_eq!(before, after);

    // Even a tour that was never taken: an old account is set up.
    let d = folder(true);
    {
        let data = resume::store::import::open_data_dir(d.path()).unwrap();
        data.store.with(|s| Ok(s.conn().execute("INSERT INTO account (id, name, email, tour_done) VALUES (1, 'Jordan Sample', 'jordan.sample@example.com', 0)", [])?)).unwrap();
    }
    let app = start(d.path(), &p, AiConfig::default());
    let (_, v) = call(&app, req(Method::GET, "/api/account", None)).await;
    assert_eq!(v["account"]["setup_done"], true, "{v}");
}

#[tokio::test]
async fn the_status_is_readable_before_an_account_exists() {
    let d = folder(false);
    let p = Probes::new();
    let app = start(d.path(), &p, AiConfig::default());
    let (s, _) = call(&app, req(Method::GET, "/api/setup/status", None)).await;
    assert_eq!(s, StatusCode::OK);
}
