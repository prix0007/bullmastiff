//! Settings → Local tools → Rescan also reaches the resume chat: the Claude Code CLI is looked up
//! when it is used, not once at start. Installing `claude` and pressing Rescan lets the chat
//! connect without a restart; a `claude` refused after a rescan is no longer offered.
//!
//! One test in its own binary: it sets `RESUME_CLAUDE_BIN` for the process. A fake CLI in a temp
//! folder; nothing runs the real one.
#![cfg(unix)]

use axum::body::Body;
use axum::http::{header, Method, Request};
use http_body_util::BodyExt;
use resume::app::{self, Fakes, Layout, StartOpts};
use serde_json::Value;
use std::os::unix::fs::PermissionsExt;
use tower::ServiceExt;

async fn call(app: &axum::Router, method: Method, uri: &str) -> Value {
    send(app, method, uri, None).await
}

async fn send(app: &axum::Router, method: Method, uri: &str, body: Option<Value>) -> Value {
    let b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:9186");
    let req = match body {
        Some(v) => b.header(header::CONTENT_TYPE, "application/json").body(Body::from(v.to_string())).unwrap(),
        None => b.body(Body::empty()).unwrap(),
    };
    let res = app.clone().oneshot(req).await.unwrap();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap_or(Value::Null)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_rescan_after_installing_claude_lets_the_chat_connect() {
    let dir = tempfile::tempdir().unwrap();
    let bin_dir = dir.path().join("bin");
    std::fs::create_dir_all(&bin_dir).unwrap();
    std::fs::set_permissions(&bin_dir, std::fs::Permissions::from_mode(0o755)).unwrap();
    let bin = bin_dir.join("claude");
    // The only test in this binary, set before anything reads the environment.
    std::env::set_var("RESUME_CLAUDE_BIN", &bin);

    let opts = StartOpts { port: 0, session: false, background: false, poll_every: None, fakes: Fakes::all(), apply_factory: None };
    let srv = app::start(Layout::standalone(&dir.path().join("data")).unwrap(), opts).await.unwrap();
    let router = resume::server::router(srv.state().clone());
    // Past the first-run gate (fictional account).
    let acct = send(&router, Method::PUT, "/api/account", Some(serde_json::json!({ "name": "Jordan Sample", "email": "jordan@example.com" }))).await;
    assert_eq!(acct["ok"], true, "{acct}");
    assert_eq!(call(&router, Method::GET, "/api/chat/status").await["can_connect"], false, "not installed yet");

    // Installed, then Rescan.
    std::fs::write(&bin, "#!/bin/sh\necho '{\"loggedIn\":true,\"subscriptionType\":\"pro\"}'\n").unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    call(&router, Method::POST, "/api/tools/rescan").await;
    assert_eq!(call(&router, Method::GET, "/api/chat/status").await["can_connect"], true, "found after the rescan");
    assert_eq!(call(&router, Method::POST, "/api/chat/connect").await["provider"], "claude-code");


    // Made writable by others (refused), then Rescan: no longer offered or run.
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o777)).unwrap();
    call(&router, Method::POST, "/api/tools/rescan").await;
    let st = call(&router, Method::GET, "/api/chat/status").await;
    assert_eq!(st["can_connect"], false, "refused after the rescan: {st}");
    assert_ne!(st["provider"], "claude-code", "the chat no longer runs the refused program: {st}");
    srv.shutdown().await;
}
