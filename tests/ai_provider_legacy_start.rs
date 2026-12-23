//! desktop-ai-provider D1: which provider a start picks. A data folder from before the change that
//! remembers the Claude Code subscription (`chat_provider = "claude-code"`) keeps it, even when an
//! API key is also set in the environment: the env key never moves a subscription user onto
//! pay-per-token billing without them choosing it.
//!
//! From the ai-ui stream (seeded through the editor config, the path tests used before `enable_ai`);
//! the ProviderSlot side of the same order is in `tests/ai_provider.rs`.
#![cfg(unix)]

use axum::body::Body;
use axum::http::{header, Method, Request};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::Provider;
use resume::engine::Paths;
use resume::server::{router, AppConfig, AppState, ClaudeBin, EditorConfig};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// Stands in for the provider an `ANTHROPIC_API_KEY` in the environment builds (`src/app.rs`).
struct EnvKeyProvider;
impl Provider for EnvKeyProvider {
    fn complete(&self, _req: &resume::ai::Request) -> anyhow::Result<Value> {
        anyhow::bail!("never called")
    }
}

/// A `claude` stand-in that is never run by these checks (no request is made).
fn fake_cli(dir: &Path) -> PathBuf {
    let bin = dir.join("claude");
    std::fs::write(&bin, "#!/bin/sh\necho '{\"loggedIn\":true}'\n").unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    bin
}

/// A data folder as an older build left it: the fixture profile, and the remembered choice.
fn old_data_folder(root: &Path, remembered: Option<&str>) {
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let store = resume::store::import::open_data_dir(root).unwrap().store;
    if let Some(p) = remembered {
        store.with(|s| s.settings().set("chat_provider", &json!(p))).unwrap();
    }
}

fn start(root: &Path, env_key: bool, bin: &Path) -> Router {
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    let assistant: Option<Arc<dyn Provider>> = if env_key { Some(Arc::new(EnvKeyProvider)) } else { None };
    state.enable_editor(EditorConfig { paths, backups: root.join("profile.backups"), assistant, claude_bin: Some(ClaudeBin::At(bin.to_path_buf())) }).unwrap();
    router(state)
}

async fn provider(app: &Router) -> Value {
    let r = Request::builder().method(Method::GET).uri("/api/chat/status").header(header::HOST, "127.0.0.1:7878").body(Body::empty()).unwrap();
    let res = app.clone().oneshot(r).await.unwrap();
    let v: Value = serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    v["provider"].clone()
}

#[tokio::test]
async fn a_remembered_subscription_wins_over_an_env_key() {
    let d = tempfile::tempdir().unwrap();
    old_data_folder(d.path(), Some("claude-code"));
    let bin = fake_cli(d.path());
    assert_eq!(provider(&start(d.path(), true, &bin)).await, json!("claude-code"), "the saved choice comes first");
}

#[tokio::test]
async fn startup_order_saved_choice_then_env_key_then_off() {
    // No saved choice: the env key turns the API key on.
    let d = tempfile::tempdir().unwrap();
    old_data_folder(d.path(), None);
    let bin = fake_cli(d.path());
    assert_eq!(provider(&start(d.path(), true, &bin)).await, json!("api"));
    // Neither: off. A signed-in CLI is never chosen silently.
    let d = tempfile::tempdir().unwrap();
    old_data_folder(d.path(), None);
    let bin = fake_cli(d.path());
    assert_eq!(provider(&start(d.path(), false, &bin)).await, Value::Null);
}
