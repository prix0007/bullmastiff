//! Resume chat through the user's Claude subscription (local Claude Code CLI), with a fake CLI.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::claude_code::{args as claude_code_args, parse_output, parse_status, transcript};
use resume::assist::{reply_schema, ChatMsg};
use resume::engine::Paths;
use resume::server::{router, AppConfig, AppState, EditorConfig};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

#[test]
fn headless_args_disable_tools_mcp_settings_and_sessions() {
    let a = claude_code_args("SYSTEM PROMPT", &reply_schema());
    let has_pair = |k: &str, v: &str| a.windows(2).any(|w| w[0] == k && w[1] == v);
    assert!(a.contains(&"-p".to_string()));
    assert!(has_pair("--output-format", "json"));
    assert!(has_pair("--tools", ""));
    assert!(has_pair("--setting-sources", ""));
    assert!(a.contains(&"--strict-mcp-config".to_string()));
    assert!(a.contains(&"--no-session-persistence".to_string()));
    assert!(has_pair("--system-prompt", "SYSTEM PROMPT"));
    let schema_at = a.iter().position(|x| x == "--json-schema").unwrap();
    let schema: Value = serde_json::from_str(&a[schema_at + 1]).unwrap();
    assert_eq!(schema["required"], json!(["reply", "proposals"]));
    assert!(!a.iter().any(|x| x.contains("dangerously")));
}

#[test]
fn transcript_and_output_parsing() {
    let t = transcript(&[
        ChatMsg { role: "user".into(), content: "Hi".into() },
        ChatMsg { role: "assistant".into(), content: "Hello".into() },
        ChatMsg { role: "user".into(), content: "Make it punchier".into() },
    ]);
    assert!(t.find("User: Hi").unwrap() < t.find("Assistant: Hello").unwrap());
    assert!(t.trim_end().ends_with("User: Make it punchier") || t.contains("User: Make it punchier"));
    let ok = parse_output(r#"{"is_error":false,"structured_output":{"reply":"r","proposals":[{"id":"exp/0/b/0","new_text":"t","reason":"w"}]}}"#).unwrap();
    assert_eq!(ok["reply"], "r");
    assert_eq!(ok["proposals"].as_array().unwrap().len(), 1);
    assert!(parse_output(r#"{"is_error":true,"result":"Not logged in"}"#).unwrap_err().to_string().contains("Not logged in"));
    assert!(parse_output("garbage").is_err());
    let st = parse_status(r#"{"loggedIn":true,"subscriptionType":"max","email":"someone@example.com","orgName":"x"}"#).unwrap();
    assert!(st.logged_in);
    assert_eq!(st.plan.as_deref(), Some("max"));
    assert!(!format!("{st:?}").contains("example.com"), "the email is never kept");
}

/// A fake `claude` CLI: `auth status` reports signed in when `<dir>/signed-in` exists; `-p` replies with
/// a canned answer proposing Kubernetes for the first experience line in the system prompt.
fn fake_cli(dir: &Path) -> PathBuf {
    let bin = dir.join("claude");
    let script = format!(
        r#"#!/bin/sh
if [ "$1" = "auth" ]; then
  if [ -f "{d}/signed-in" ]; then echo '{{"loggedIn":true,"subscriptionType":"max","email":"secret@example.com"}}'; else echo '{{"loggedIn":false}}'; fi
  exit 0
fi
cat > "{d}/last-stdin"
printf '%s\n' "$@" > "{d}/last-args"
ID=$(printf '%s' "$*" | grep -o '\[exp/[0-9]*/b/[0-9]*\]' | head -1 | tr -d '[]')
echo "{{\"is_error\":false,\"structured_output\":{{\"reply\":\"From subscription\",\"proposals\":[{{\"id\":\"$ID\",\"new_text\":\"Shipped it on Kubernetes\",\"reason\":\"asked\"}}]}}}}"
"#,
        d = dir.display()
    );
    std::fs::write(&bin, script).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    bin
}

fn app(root: &Path, bin: &Path) -> Router {
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    state
        .enable_editor(EditorConfig {
            paths,
            backups: root.join("profile.backups"),
            assistant: None,
            claude_bin: Some(resume::server::ClaudeBin::At(bin.to_path_buf())),
        })
        .unwrap();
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

async fn call(app: &Router, r: Request<Body>) -> (StatusCode, Value, String) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let raw = String::from_utf8_lossy(&bytes).to_string();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null), raw)
}

#[tokio::test]
async fn connect_flow_uses_the_subscription_and_keeps_the_guard() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let bin = fake_cli(root);
    let a = app(root, &bin);

    let (_, s, _) = call(&a, req(Method::GET, "/api/chat/status", None)).await;
    assert_eq!(s["available"], false);
    assert_eq!(s["can_connect"], true);

    // Signed out: guidance, not a connection.
    let (code, v, _) = call(&a, req(Method::POST, "/api/chat/connect", None)).await;
    assert_eq!(code, StatusCode::CONFLICT, "{v}");
    assert_eq!(v["code"], "cli_signed_out");
    assert_eq!(v["error"], resume::ai::copy::AI_CLI_SIGNED_OUT);

    // Signed in: connected, remembered, and the email never leaves the server.
    std::fs::write(root.join("signed-in"), "").unwrap();
    let (code, v, raw) = call(&a, req(Method::POST, "/api/chat/connect", None)).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["provider"], "claude-code");
    assert_eq!(v["plan"], "max");
    assert!(!raw.contains("example.com"));
    let (_, s, raw) = call(&a, req(Method::GET, "/api/chat/status", None)).await;
    assert_eq!(s["available"], true);
    assert_eq!(s["provider"], "claude-code");
    assert!(!raw.contains("example.com"));
    let remembered = resume::store::SharedStore::open(&root.join("resume.db")).unwrap().with(|s| s.settings().get("chat_provider")).unwrap();
    assert_eq!(remembered, Some(json!("claude-code")));
    assert!(!root.join("settings.json").exists(), "remembered in the store, not a file");

    // Build a resume, then chat through the CLI.
    let jd = std::fs::read_to_string(fixtures().join("jd-frontend.txt")).unwrap();
    let (_, v, _) = call(&a, req(Method::POST, "/api/runs", Some(json!({"jd": jd, "job": "Sub Co Role"})))).await;
    let run = v["run_id"].as_str().unwrap().to_string();
    let mut app_id = String::new();
    for _ in 0..1200 {
        let (_, r, _) = call(&a, req(Method::GET, &format!("/api/runs/{run}"), None)).await;
        if r["status"] == "done" {
            app_id = r["app_id"].as_str().unwrap().to_string();
            break;
        }
        assert_ne!(r["status"], "failed", "{r}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let (code, v, _) = call(&a, req(Method::POST, "/api/chat", Some(json!({"app_id": app_id, "messages": [{"role": "user", "content": "Say I used Kubernetes"}]})))).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["reply"], "From subscription");
    assert_eq!(v["proposals"][0]["allowed"], false, "same guard: {v}");
    assert!(std::fs::read_to_string(root.join("last-stdin")).unwrap().contains("Say I used Kubernetes"));
    let args = std::fs::read_to_string(root.join("last-args")).unwrap();
    assert!(args.contains("--no-session-persistence") && args.contains("--strict-mcp-config"));

    // A restart keeps the choice.
    let a2 = app(root, &bin);
    let (_, s, _) = call(&a2, req(Method::GET, "/api/chat/status", None)).await;
    assert_eq!(s["provider"], "claude-code");

    // Disconnect.
    let (code, _, _) = call(&a2, req(Method::POST, "/api/chat/disconnect", None)).await;
    assert_eq!(code, StatusCode::OK);
    let (_, s, _) = call(&a2, req(Method::GET, "/api/chat/status", None)).await;
    assert_eq!(s["available"], false);
}

#[test]
fn provider_overrides_are_scrubbed_from_the_cli_environment() {
    let v = resume::ai::claude_code::SCRUBBED_ENV;
    for k in ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"] {
        assert!(v.contains(&k), "{k}");
    }
}
