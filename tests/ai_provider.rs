//! desktop-ai-provider section 2: one shared ProviderSlot, switched live by `PUT /api/ai/provider`
//! (D1), and the startup choice that keeps an existing data folder on the provider it used before.
//!
//! Safety: fictional data (Jordan Sample fixtures) in temp folders; the API provider is a stand-in
//! or points at a loopback mock; the Claude Code CLI is a shell script; secrets are in memory.
#![cfg(unix)]

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::choice::{startup, Inputs, ProviderKind};
use resume::ai::{Provider, Purpose};
use resume::core::secrets::SecretStore;
use resume::engine::Paths;
use resume::mail::{FakeMailer, MemorySecrets};
use resume::server::{router, AiConfig, AppConfig, AppState, ClaudeBin, EditorConfig, OutreachConfig};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tower::ServiceExt;

const KEY: &str = "sk-ant-test-0000000000wxyz";

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// A provider that answers the resume chat with its own name, and counts its calls.
struct Tagged {
    name: &'static str,
    calls: AtomicUsize,
}

impl Tagged {
    fn new(name: &'static str) -> Arc<Tagged> {
        Arc::new(Tagged { name, calls: AtomicUsize::new(0) })
    }
}

impl Provider for Tagged {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        match req.purpose {
            Purpose::Chat => Ok(json!({ "reply": self.name, "proposals": [] })),
            _ => resume::ai::Fake.complete(req),
        }
    }
}

/// A provider whose chat answer waits until the test opens the gate.
struct Gated {
    entered: Arc<AtomicUsize>,
    open: Arc<Mutex<bool>>,
}

impl Provider for Gated {
    fn complete(&self, _req: &resume::ai::Request) -> anyhow::Result<Value> {
        self.entered.fetch_add(1, Ordering::SeqCst);
        for _ in 0..400 {
            if *self.open.lock().unwrap() {
                return Ok(json!({ "reply": "gated", "proposals": [] }));
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        anyhow::bail!("the gate never opened")
    }
}

/// A fake `claude` CLI: signed in when `<dir>/signed-in` exists; `-p` answers "From subscription".
fn fake_cli(dir: &Path) -> PathBuf {
    let bin = dir.join("claude");
    let script = format!(
        r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.1.30 (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ]; then
  if [ -f "{d}/signed-in" ]; then echo '{{"loggedIn":true,"subscriptionType":"max"}}'; else echo '{{"loggedIn":false}}'; fi
  exit 0
fi
cat > /dev/null
echo '{{"is_error":false,"structured_output":{{"reply":"From subscription","proposals":[]}}}}'
"#,
        d = dir.display()
    );
    std::fs::write(&bin, script).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    bin
}

/// A loopback HTTP server that counts connections and answers 500: anything sent to "Anthropic"
/// in these tests lands here.
fn counting_server() -> (String, Arc<AtomicUsize>) {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = l.local_addr().unwrap();
    let hits = Arc::new(AtomicUsize::new(0));
    let h = hits.clone();
    std::thread::spawn(move || {
        for s in l.incoming() {
            let Ok(mut s) = s else { continue };
            h.fetch_add(1, Ordering::SeqCst);
            use std::io::{Read, Write};
            let mut buf = [0u8; 8192];
            let _ = s.set_read_timeout(Some(Duration::from_millis(300)));
            let _ = s.read(&mut buf);
            let _ = s.write_all(b"HTTP/1.1 500 Internal Server Error\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}");
        }
    });
    (format!("http://{addr}"), hits)
}

struct Ws {
    _dir: tempfile::TempDir,
    root: PathBuf,
    app: Router,
}

/// Prepare a data folder (fixtures copied, the store opened once) and return its root.
fn data_folder() -> (tempfile::TempDir, PathBuf) {
    let d = tempfile::tempdir().unwrap();
    let root = d.path().to_path_buf();
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    drop(resume::store::import::open_data_dir(&root).unwrap());
    (d, root)
}

/// Set a store setting the way an older build did (before any AI setting of this change existed).
fn set_setting(root: &Path, key: &str, value: Value) {
    resume::store::SharedStore::open(&root.join("resume.db")).unwrap().with(|s| s.settings().set(key, &value)).unwrap();
}

fn setting(root: &Path, key: &str) -> Option<Value> {
    resume::store::SharedStore::open(&root.join("resume.db")).unwrap().with(|s| s.settings().get(key)).unwrap()
}

fn start(dir: tempfile::TempDir, root: PathBuf, ai: AiConfig) -> Ws {
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(&root).unwrap().store)).unwrap();
    state.enable_ai(ai).unwrap();
    state.enable_editor(EditorConfig { paths: paths.clone(), backups: root.join("profile.backups"), assistant: None, claude_bin: None }).unwrap();
    state
        .enable_outreach(OutreachConfig { paths, mailer: Arc::new(FakeMailer::default()), secrets: Arc::new(MemorySecrets::default()), polisher: None, poll_every: None })
        .unwrap();
    Ws { _dir: dir, root, app: router(state) }
}

fn ai_config(api: Option<Arc<dyn Provider>>, secrets: Arc<dyn SecretStore>, bin: Option<PathBuf>) -> AiConfig {
    AiConfig { secrets, api, claude_bin: bin.map(ClaudeBin::At), ..AiConfig::default() }
}

fn req(method: Method, uri: &str, body: Option<Value>) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:9360");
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

async fn chat(app: &Router) -> (StatusCode, Value) {
    call(app, req(Method::POST, "/api/chat", Some(json!({ "messages": [{ "role": "user", "content": "Hello" }] })))).await
}

async fn polish_available(app: &Router) -> bool {
    let (code, v) = call(app, req(Method::GET, "/api/outreach", None)).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    v["settings"]["polish_available"].as_bool().unwrap()
}

async fn rerank_connected(app: &Router) -> bool {
    let (code, v) = call(app, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    v["rerank_usage"]["connected"].as_bool().unwrap()
}

async fn assistant_connected(app: &Router) -> bool {
    let (code, v) = call(app, req(Method::POST, "/api/assistant", Some(json!({ "message": "What can you do?" })))).await;
    !(code == StatusCode::CONFLICT && v["code"] == "not_connected")
}

async fn put_provider(app: &Router, p: &str) -> (StatusCode, Value) {
    call(app, req(Method::PUT, "/api/ai/provider", Some(json!({ "provider": p })))).await
}

#[tokio::test]
async fn switching_moves_every_consumer_without_a_restart() {
    let (d, root) = data_folder();
    let bin = fake_cli(&root);
    std::fs::write(root.join("signed-in"), "").unwrap();
    let secrets = Arc::new(MemorySecrets::default());
    secrets.set("api-key", KEY).unwrap();
    let api = Tagged::new("from api");
    let ws = start(d, root, ai_config(Some(api.clone()), secrets, Some(bin)));
    let a = &ws.app;

    // A stored key and no other choice: the API key provider.
    let (_, s) = call(a, req(Method::GET, "/api/ai/status", None)).await;
    assert_eq!(s["provider"], "api", "{s}");
    let (code, v) = chat(a).await;
    assert_eq!((code, v["reply"].clone()), (StatusCode::OK, json!("from api")), "{v}");
    assert!(polish_available(a).await);
    assert!(rerank_connected(a).await);
    assert!(assistant_connected(a).await);

    // Off: every consumer at once, no restart.
    let (code, v) = put_provider(a, "off").await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["provider"], "off");
    let (code, _) = chat(a).await;
    assert_eq!(code, StatusCode::CONFLICT);
    assert!(!polish_available(a).await);
    assert!(!rerank_connected(a).await);
    assert!(!assistant_connected(a).await);
    assert_eq!(setting(&ws.root, "chat_provider"), Some(json!("off")));

    // Claude Code (the user's own install).
    let (code, v) = put_provider(a, "claude-code").await;
    assert_eq!(code, StatusCode::OK, "{v}");
    let (code, v) = chat(a).await;
    assert_eq!((code, v["reply"].clone()), (StatusCode::OK, json!("From subscription")), "{v}");
    assert!(polish_available(a).await);
    assert!(rerank_connected(a).await);
    assert_eq!(setting(&ws.root, "chat_provider"), Some(json!("claude-code")));
    let (_, s) = call(a, req(Method::GET, "/api/chat/status", None)).await;
    assert_eq!(s["provider"], "claude-code");

    // Back to the API key.
    let (code, _) = put_provider(a, "api").await;
    assert_eq!(code, StatusCode::OK);
    let (_, v) = chat(a).await;
    assert_eq!(v["reply"], "from api");
    assert_eq!(setting(&ws.root, "chat_provider"), Some(json!("api")));

    // An unknown value is refused.
    let (code, _) = put_provider(a, "bedrock").await;
    assert_eq!(code, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn a_call_started_before_a_swap_finishes_on_the_old_provider() {
    let (d, root) = data_folder();
    let entered = Arc::new(AtomicUsize::new(0));
    let open = Arc::new(Mutex::new(false));
    let gated = Arc::new(Gated { entered: entered.clone(), open: open.clone() });
    let secrets = Arc::new(MemorySecrets::default());
    secrets.set("api-key", KEY).unwrap();
    let ws = start(d, root, ai_config(Some(gated), secrets, None));
    let a = ws.app.clone();
    let running = tokio::spawn(async move { chat(&a).await });
    for _ in 0..400 {
        if entered.load(Ordering::SeqCst) > 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(entered.load(Ordering::SeqCst), 1, "the call is running");
    let (code, _) = put_provider(&ws.app, "off").await;
    assert_eq!(code, StatusCode::OK);
    *open.lock().unwrap() = true;
    let (code, v) = running.await.unwrap();
    assert_eq!((code, v["reply"].clone()), (StatusCode::OK, json!("gated")), "the running call kept its provider: {v}");
    let (code, _) = chat(&ws.app).await;
    assert_eq!(code, StatusCode::CONFLICT, "the next call sees Off");
}

#[tokio::test]
async fn api_without_a_key_is_refused_with_no_key() {
    let (d, root) = data_folder();
    let ws = start(d, root, ai_config(Some(Tagged::new("api")), Arc::new(MemorySecrets::default()), None));
    let (code, v) = put_provider(&ws.app, "api").await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
    assert_eq!(v["code"], "no_key");
    assert!(v["error"].as_str().is_some_and(|e| !e.contains("ANTHROPIC_API_KEY")), "plain copy: {v}");
    let (_, s) = call(&ws.app, req(Method::GET, "/api/ai/status", None)).await;
    assert_eq!(s["provider"], "off");
}

#[tokio::test]
async fn claude_code_without_the_cli_is_refused() {
    let (d, root) = data_folder();
    let missing = root.join("not-installed/claude");
    let ws = start(d, root.clone(), ai_config(None, Arc::new(MemorySecrets::default()), Some(missing)));
    let (code, v) = put_provider(&ws.app, "claude-code").await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
    assert_eq!(v["code"], "cli_missing");

    // Found but signed out.
    let (d, root) = data_folder();
    let bin = fake_cli(&root);
    let ws = start(d, root, ai_config(None, Arc::new(MemorySecrets::default()), Some(bin)));
    let (code, v) = put_provider(&ws.app, "claude-code").await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
    assert_eq!(v["code"], "cli_signed_out");
    let (_, s) = call(&ws.app, req(Method::GET, "/api/ai/status", None)).await;
    assert_eq!(s["provider"], "off");
}

/// The startup order (design D1, as changed for existing installs): a usable persisted choice,
/// then ANTHROPIC_API_KEY, then a stored key, then the test stand-in, then off. A signed-in CLI
/// is never chosen without a persisted choice.
#[test]
fn startup_order() {
    let base = Inputs { persisted: None, env_key: false, stored_key: false, keyless_api: false, cli: false };
    assert_eq!(startup(&base), ProviderKind::Off);
    assert_eq!(startup(&Inputs { cli: true, ..base }), ProviderKind::Off, "a CLI alone is never chosen silently");
    assert_eq!(startup(&Inputs { env_key: true, ..base }), ProviderKind::Api);
    assert_eq!(startup(&Inputs { stored_key: true, ..base }), ProviderKind::Api);
    assert_eq!(startup(&Inputs { keyless_api: true, ..base }), ProviderKind::Api);
    // The owner's setup: the subscription remembered, a key in the environment too.
    assert_eq!(startup(&Inputs { persisted: Some("claude-code"), env_key: true, cli: true, ..base }), ProviderKind::ClaudeCode);
    // Remembered but the CLI is gone: as before, the key (if any) takes over.
    assert_eq!(startup(&Inputs { persisted: Some("claude-code"), env_key: true, ..base }), ProviderKind::Api);
    assert_eq!(startup(&Inputs { persisted: Some("claude-code"), ..base }), ProviderKind::Off);
    // An explicit Off wins over every key.
    assert_eq!(startup(&Inputs { persisted: Some("off"), env_key: true, stored_key: true, keyless_api: true, cli: true }), ProviderKind::Off);
    assert_eq!(startup(&Inputs { persisted: Some("api"), stored_key: true, cli: true, ..base }), ProviderKind::Api);
    assert_eq!(startup(&Inputs { persisted: Some("api"), cli: true, ..base }), ProviderKind::Off, "api with no key, and the CLI is never chosen silently");
    assert_eq!(startup(&Inputs { persisted: Some("something-else"), env_key: true, ..base }), ProviderKind::Api);
    assert_eq!(ProviderKind::ClaudeCode.as_str(), "claude-code");
    assert_eq!(ProviderKind::parse("off"), Some(ProviderKind::Off));
    assert_eq!(ProviderKind::parse("bedrock"), None);
}

/// A data folder from before this change has at most `chat_provider = "claude-code"` (written by
/// "Connect Claude subscription") and no other AI setting. It keeps its provider with no
/// reconfiguration, and nothing reaches Anthropic while AI is off.
#[tokio::test]
async fn a_data_folder_from_before_this_change_keeps_its_provider() {
    let (url, hits) = counting_server();

    // 1. The subscription, remembered, with ANTHROPIC_API_KEY also set: still the subscription.
    let (d, root) = data_folder();
    set_setting(&root, "chat_provider", json!("claude-code"));
    let bin = fake_cli(&root);
    std::fs::write(root.join("signed-in"), "").unwrap();
    let cfg = AiConfig { env_key: Some(KEY.into()), api_base: url.clone(), claude_bin: Some(ClaudeBin::At(bin)), ..AiConfig::default() };
    let ws = start(d, root, cfg);
    let (_, s) = call(&ws.app, req(Method::GET, "/api/ai/status", None)).await;
    assert_eq!(s["provider"], "claude-code", "{s}");
    let (code, v) = chat(&ws.app).await;
    assert_eq!((code, v["reply"].clone()), (StatusCode::OK, json!("From subscription")), "{v}");
    assert_eq!(hits.load(Ordering::SeqCst), 0, "nothing went to the API");
    assert_eq!(setting(&ws.root, "chat_provider"), Some(json!("claude-code")), "the folder is not rewritten");

    // 2. No remembered choice and ANTHROPIC_API_KEY: the API key (source env), as before.
    let (d, root) = data_folder();
    let cfg = AiConfig { env_key: Some(KEY.into()), api_base: url.clone(), ..AiConfig::default() };
    let ws = start(d, root, cfg);
    let (_, s) = call(&ws.app, req(Method::GET, "/api/ai/status", None)).await;
    assert_eq!(s["provider"], "api", "{s}");
    assert_eq!(s["key"]["source"], "env");
    assert_eq!(setting(&ws.root, "chat_provider"), None, "starting writes nothing");
    let before = hits.load(Ordering::SeqCst);
    let (code, _) = chat(&ws.app).await;
    assert_eq!(code, StatusCode::BAD_GATEWAY, "the mock answers 500");
    assert!(hits.load(Ordering::SeqCst) > before, "the API provider uses the configured base URL");

    // 3. Off: the same key in the environment, and nothing is sent anywhere.
    let (code, _) = put_provider(&ws.app, "off").await;
    assert_eq!(code, StatusCode::OK);
    let before = hits.load(Ordering::SeqCst);
    let (code, _) = chat(&ws.app).await;
    assert_eq!(code, StatusCode::CONFLICT);
    assert!(!polish_available(&ws.app).await);
    assert!(!assistant_connected(&ws.app).await);
    assert_eq!(hits.load(Ordering::SeqCst), before, "nothing is sent to Anthropic when AI is Off");

    // 4. Neither: off, as before.
    let (d, root) = data_folder();
    let ws = start(d, root, AiConfig { api_base: url, ..AiConfig::default() });
    let (_, s) = call(&ws.app, req(Method::GET, "/api/ai/status", None)).await;
    assert_eq!(s["provider"], "off");
}

/// Test setups that inject the API provider through the editor (the old way) still get it.
#[tokio::test]
async fn an_editor_assistant_seeds_the_slot_when_ai_is_not_configured() {
    let (_d, root) = data_folder();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(&root).unwrap().store)).unwrap();
    let api = Tagged::new("seeded");
    state.enable_editor(EditorConfig { paths, backups: root.join("profile.backups"), assistant: Some(api), claude_bin: None }).unwrap();
    let app = router(state);
    let (code, v) = chat(&app).await;
    assert_eq!((code, v["reply"].clone()), (StatusCode::OK, json!("seeded")), "{v}");
}

#[test]
fn a_slot_snapshot_is_not_changed_by_a_swap() {
    let slot: resume::ai::ProviderSlot = Default::default();
    assert!(resume::ai::current(&slot).is_none());
    let first: Arc<dyn Provider> = Tagged::new("first");
    *slot.write().unwrap() = Some(first);
    let snap = resume::ai::current(&slot).unwrap();
    *slot.write().unwrap() = None;
    let req = resume::ai::Request::new(Purpose::Chat, "s", vec![], json!({}));
    assert_eq!(snap.complete(&req).unwrap()["reply"], "first");
    assert!(resume::ai::current(&slot).is_none());
}

// ------------------------------------------------------------------ the slot is metered (D4-D6)

/// An API stand-in that reports usage and remembers the model each call asked for.
struct Spender {
    models: Mutex<Vec<Option<String>>>,
}

impl Provider for Spender {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        self.models.lock().unwrap().push(req.model.clone());
        Ok(json!({ "reply": "from api", "proposals": [] }))
    }
    fn complete_usage(
        &self,
        req: &resume::ai::Request,
        _count: &mut dyn FnMut() -> anyhow::Result<()>,
    ) -> anyhow::Result<(Value, Vec<resume::ai::web::WebEvent>, Option<resume::ai::usage::Usage>)> {
        // A million output tokens of Sonnet 5.5: $10 at the embedded prices.
        let usage = resume::ai::usage::Usage { output_tokens: 1_000_000, model: req.model.clone().unwrap_or_default(), ..Default::default() };
        Ok((self.complete(req)?, vec![], Some(usage)))
    }
}

/// A fake signed-in `claude` CLI whose answer reports usage and its own cost.
fn fake_cli_with_usage(dir: &Path) -> PathBuf {
    let bin = dir.join("claude");
    let script = r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.1.30 (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ]; then echo '{"loggedIn":true,"subscriptionType":"max"}'; exit 0; fi
cat > /dev/null
echo '{"type":"result","is_error":false,"structured_output":{"reply":"From subscription","proposals":[]},"total_cost_usd":0.25,"usage":{"input_tokens":700,"output_tokens":50},"modelUsage":{"claude-opus-5-5":{}}}'
"#;
    std::fs::write(&bin, script).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    bin
}

fn usage_rows(root: &Path) -> Vec<(String, String, String)> {
    resume::store::SharedStore::open(&root.join("resume.db"))
        .unwrap()
        .with(|s| {
            let mut q = s.conn().prepare("SELECT purpose, provider, model FROM ai_usage ORDER BY id")?;
            let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .unwrap()
}

#[tokio::test]
async fn whichever_provider_the_slot_holds_gets_the_model_the_usage_record_and_the_cap() {
    let (_d, root) = data_folder();
    let bin = fake_cli_with_usage(&root);
    let secrets = Arc::new(MemorySecrets::default());
    secrets.set("api-key", KEY).unwrap();
    let api = Arc::new(Spender { models: Mutex::new(vec![]) });
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(&root).unwrap().store)).unwrap();
    state.enable_ai(ai_config(Some(api.clone()), secrets, Some(bin))).unwrap();
    state.enable_editor(EditorConfig { paths, backups: root.join("profile.backups"), assistant: None, claude_bin: None }).unwrap();
    let a = &router(state.clone());

    // The model chosen in Settings reaches the API provider, and the call is recorded as `api`.
    let (code, v) = call(a, req(Method::PUT, "/api/ai/settings", Some(json!({ "model": "claude-sonnet-5-5", "monthly_cap_usd": 5 })))).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    let (code, v) = chat(a).await;
    assert_eq!((code, v["reply"].clone()), (StatusCode::OK, json!("from api")), "{v}");
    assert_eq!(api.models.lock().unwrap().as_slice(), [Some("claude-sonnet-5-5".to_string())]);
    assert_eq!(usage_rows(&root), [("chat".into(), "api".into(), "claude-sonnet-5-5".into())]);

    // $10 is over the $5 cap: unattended work on the slot's provider is paused, interactive runs.
    let triage = resume::ai::Request::new(Purpose::MailAgent, "s", vec![], json!({}));
    let err = state.ai_provider().unwrap().complete(&triage).unwrap_err();
    assert!(err.to_string().contains("Monthly AI limit reached"), "{err:#}");
    let (code, _) = chat(a).await;
    assert_eq!(code, StatusCode::OK);

    // Switched live to Claude Code: its calls are recorded as `claude-code` (not held by the cap,
    // which counts API spend only).
    let (code, v) = put_provider(a, "claude-code").await;
    assert_eq!(code, StatusCode::OK, "{v}");
    let (code, v) = chat(a).await;
    assert_eq!((code, v["reply"].clone()), (StatusCode::OK, json!("From subscription")), "{v}");
    assert_eq!(usage_rows(&root).last().unwrap(), &("chat".to_string(), "claude-code".to_string(), "claude-opus-5-5".to_string()));
    let (_, u) = call(a, req(Method::GET, "/api/ai/usage", None)).await;
    assert_eq!(u["today"]["cli_equivalent_usd"], 0.25, "{u}");
}
