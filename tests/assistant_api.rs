//! The assistant over HTTP (add-assistant D4, D9-D13): turns, threads, accept/reject/undo,
//! the guard, web reads from a local page, hard limits, the cap, privacy and the audit log.
//! Every test runs on its own temporary data directory with the FICTIONAL Jordan Sample profile.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::web::WebEvent;
use resume::ai::{Fake, Provider};
use resume::engine::{Output, Paths, Report, TailorOpts};
use resume::mail::{FakeMailer, MemorySecrets};
use resume::server::{router, AppConfig, AppState, EditorConfig, OutreachConfig, PrivacyConfig};
use resume::store::privacy::DELETE_PHRASE;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// The Fake, recording every request sent.
#[derive(Default)]
struct Rec {
    sent: Mutex<Vec<String>>,
    /// `pause_turn` continuations each call makes (harden-assistant H2): each one counts.
    pauses: std::sync::atomic::AtomicUsize,
}

impl Provider for Rec {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        Ok(self.complete_web(req)?.0)
    }
    fn complete_web(&self, req: &resume::ai::Request) -> anyhow::Result<(Value, Vec<WebEvent>)> {
        let all = format!("{}\n{}", req.system, req.messages.iter().map(|m| m.content.as_str()).collect::<Vec<_>>().join("\n"));
        self.sent.lock().unwrap().push(all);
        Fake.complete_web(req)
    }
    fn complete_web_counted(&self, req: &resume::ai::Request, count: &mut dyn FnMut() -> anyhow::Result<()>) -> anyhow::Result<(Value, Vec<WebEvent>)> {
        for _ in 0..self.pauses.load(std::sync::atomic::Ordering::SeqCst) {
            count()?;
        }
        self.complete_web(req)
    }
}

struct Ws {
    dir: tempfile::TempDir,
    app: Router,
    state: AppState,
    ai: Arc<Rec>,
}

impl Ws {
    fn profile(&self) -> resume::profile::Profile {
        resume::profile::Profile::load(&self.dir.path().join("data/profile.toml")).unwrap()
    }
    fn backups(&self) -> usize {
        std::fs::read_dir(self.dir.path().join("data/profile.backups")).map(|r| r.filter_map(Result::ok).filter(|e| e.path().extension().is_some_and(|x| x == "toml")).count()).unwrap_or(0)
    }
    async fn call(&self, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        call(&self.app, req(method, uri, body, false)).await
    }
    async fn ask(&self, message: &str, thread: Option<&str>) -> Value {
        let (s, v) = self.call(Method::POST, "/api/assistant", Some(json!({ "message": message, "thread": thread, "context": { "stage": "settings", "item": { "kind": "profile_section", "id": "experience", "label": "Experience" } } }))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        v
    }
    async fn accept(&self, session: &Value, ids: &[&str]) -> (StatusCode, Value) {
        self.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": session, "ids": ids }))).await
    }
}

fn workspace(connected: bool) -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::copy(fixtures().join("apply/profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), data.join("lexicon.txt")).unwrap();
    let out_dir = root.join("output");
    let out_b = out_dir.clone();
    let builder: resume::server::Builder = Arc::new(move |_jd: &str, opts: &TailorOpts, _log: &mut dyn FnMut(String)| {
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
        jobs_dir: root.join("jobs"),
        out_dir: out_dir.clone(),
        builder,
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let state = AppState::new(cfg).unwrap();
    let mut paths = Paths::new(&data.join("profile.toml"), &data.join("lexicon.txt"));
    paths.out = out_dir;
    paths.jobs = root.join("jobs");
    let ai = Arc::new(Rec::default());
    let assistant = connected.then(|| ai.clone() as Arc<dyn Provider>);
    state.enable_editor(EditorConfig { paths: paths.clone(), backups: data.join("profile.backups"), assistant, claude_bin: None }).unwrap();
    state
        .enable_outreach(OutreachConfig { paths, mailer: Arc::new(FakeMailer::default()), secrets: Arc::new(MemorySecrets::default()), polisher: None, poll_every: None })
        .unwrap();
    state.enable_privacy(PrivacyConfig { data_dir: data.clone(), profile: data.join("profile.toml") }).unwrap();
    Ws { dir, app: router(state.clone()), state, ai }
}

fn req(method: Method, uri: &str, body: Option<Value>, tutorial: bool) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:7878");
    if tutorial {
        b = b.header("X-Resume-Tutorial", "settings-assistant");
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

fn card(v: &Value, i: usize) -> &Value {
    &v["message"]["actions"][i]
}

const ADD: &str = "Add a role: Frontend Engineer at Demo Labs, Remote, 2016 -- 2018. Built the checkout page";

#[tokio::test]
async fn status_reports_usage_and_web() {
    let ws = workspace(true);
    let (s, v) = ws.call(Method::GET, "/api/assistant/status", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["available"], true);
    assert_eq!(v["usage"]["used"], 0);
    // The user's own Claude account: no daily cap by default (0 means unlimited).
    assert_eq!(v["usage"]["cap"], 0);
    assert_eq!(v["web"]["search"], true);
}

#[tokio::test]
async fn not_connected_is_409() {
    let ws = workspace(false);
    let (s, v) = ws.call(Method::POST, "/api/assistant", Some(json!({ "message": "hi" }))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(v["code"], "not_connected");
}

#[tokio::test]
async fn a_long_first_message_titles_the_thread_on_a_word_with_an_ellipsis() {
    let ws = workspace(true);
    let long = "Rewrite my summary for the Senior Frontend Developer Experience role at Demo Labs please";
    let v = ws.ask(long, None).await;
    let want = "Rewrite my summary for the Senior Frontend Developer\u{2026}";
    assert_eq!(v["title"], want, "{v}");
    let (_, list) = ws.call(Method::GET, "/api/assistant/threads", None).await;
    assert_eq!(list["threads"][0]["title"], want);
    let word = "Pneumonoultramicroscopicsilicovolcanoconiosis".repeat(2);
    let v = ws.ask(&word, None).await;
    let t = v["title"].as_str().unwrap();
    assert_eq!(t.chars().count(), 60, "{t}");
    assert!(t.ends_with('\u{2026}') && word.starts_with(t.trim_end_matches('\u{2026}')), "{t}");
}

#[tokio::test]
async fn add_a_role_only_on_accept_and_keep_the_thread() {
    let ws = workspace(true);
    let v = ws.ask(ADD, None).await;
    let c = card(&v, 0);
    assert_eq!(c["title"], "Add role: Frontend Engineer at Demo Labs");
    assert_eq!(c["source"]["label"], "From your message");
    assert_eq!(c["guard"]["status"], "ok");
    assert_eq!(c["destructive"], false);
    assert_eq!(ws.profile().experience.len(), 2, "nothing is written before an accept");
    let (s, a) = ws.accept(&v["message"]["session"], &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["actions"][0]["status"], "applied");
    assert_eq!(ws.profile().experience[2].company, "Demo Labs");
    assert_eq!(ws.backups(), 1);
    // Saved with its status, and listed.
    let tid = v["thread"].as_str().unwrap();
    let (_, t) = ws.call(Method::GET, &format!("/api/assistant/threads/{tid}"), None).await;
    assert_eq!(t["messages"][0]["content"], ADD);
    assert_eq!(t["messages"][1]["actions"][0]["status"], "applied");
    let (_, list) = ws.call(Method::GET, "/api/assistant/threads", None).await;
    assert_eq!(list["threads"][0]["id"], tid);
    // Audited, without the text.
    let (_, log) = ws.call(Method::GET, "/api/audit-log?kind=profile_edit", None).await;
    let e = &log["entries"][0];
    assert_eq!(e["summary"], "Assistant: 1 profile change");
    assert!(!e.to_string().contains("checkout"));
    // A second turn in the same thread sees the history.
    let v2 = ws.ask("tighten my summary", Some(tid)).await;
    assert_eq!(v2["thread"], tid);
    assert!(ws.ai.sent.lock().unwrap().last().unwrap().contains("Frontend Engineer at Demo Labs"));
}

#[tokio::test]
async fn remove_a_role_alone_then_undo() {
    let ws = workspace(true);
    let v = ws.ask("Remove the role at Sample Retail Co.", None).await;
    let c = card(&v, 0);
    assert_eq!(c["title"], "Remove role: Junior Analyst at Sample Retail Co");
    assert_eq!(c["destructive"], true);
    let session = &v["message"]["session"];
    let (s, _) = ws.accept(session, &["a1"]).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(ws.profile().experience.len(), 1);
    let (s, u) = ws.call(Method::POST, "/api/assistant/undo", Some(json!({ "session": session, "id": "a1" }))).await;
    assert_eq!(s, StatusCode::OK, "{u}");
    assert_eq!(u["undone"], json!(["a1"]));
    assert_eq!(u["actions"][0]["status"], "open");
    assert_eq!(ws.profile().experience.len(), 2);
    assert_eq!(ws.backups(), 0);
}

#[tokio::test]
async fn a_remove_is_never_bundled() {
    let ws = workspace(true);
    let v = ws.ask(&format!("{ADD}. Also remove the role at Sample Retail Co."), None).await;
    assert_eq!(v["message"]["actions"].as_array().unwrap().len(), 2, "{v}");
    let (s, e) = ws.accept(&v["message"]["session"], &["a1", "a2"]).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(e["code"], "remove_alone");
    assert_eq!(ws.profile().experience.len(), 2);
}

#[tokio::test]
async fn a_fabricated_proposal_is_blocked_and_cannot_be_accepted() {
    let ws = workspace(true);
    let v = ws.ask("make my first role stronger FAKE_FABRICATE", None).await;
    let c = card(&v, 0);
    assert_eq!(c["guard"]["status"], "blocked");
    assert!(c["guard"]["reason"].as_str().unwrap().starts_with("adds numbers"), "{c}");
    let (s, e) = ws.accept(&v["message"]["session"], &["a1"]).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(e["code"], "blocked");
    assert_eq!(ws.backups(), 0);
    let v = ws.ask("FAKE_UNREAD_URL", None).await;
    assert_eq!(card(&v, 0)["guard"]["reason"], "cites a page that wasn't read");
}

/// A one-file HTTP server on loopback: `/portfolio.html` and a 404 for everything else.
async fn page_server() -> String {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = l.local_addr().unwrap();
    std::thread::spawn(move || {
        use std::io::{Read, Write};
        for s in l.incoming() {
            let Ok(mut s) = s else { return };
            let mut buf = vec![0u8; 4096];
            let n = s.read(&mut buf).unwrap_or(0);
            let head = String::from_utf8_lossy(&buf[..n]).to_string();
            let body = "<html><body><main><h1>Jordan Sample</h1><p>Role: Data Intern | Demo Labs | Remote | 2017 -- 2018</p><p>Bullet: Cleaned survey data in Excel</p><p>Some more text about the work to pass the readable page length check, written plainly.</p></main></body></html>";
            let resp = if head.starts_with("GET /portfolio.html") {
                format!("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
            } else {
                "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
            };
            let _ = s.write_all(resp.as_bytes());
        }
    });
    format!("http://127.0.0.1:{}", addr.port())
}

#[tokio::test]
async fn import_from_a_link_and_a_page_that_fails() {
    std::env::set_var("RESUME_ALLOW_PRIVATE_FETCH", "1");
    let ws = workspace(true);
    let base = page_server().await;
    let v = ws.ask(&format!("Import from this link: {base}/portfolio.html"), None).await;
    let chip = &v["message"]["web"][0];
    assert_eq!(chip["kind"], "read");
    assert_eq!(chip["ok"], true, "{v}");
    let c = card(&v, 0);
    assert_eq!(c["title"], "Add role: Data Intern at Demo Labs");
    assert_eq!(c["source"]["label"], "From 127.0.0.1");
    assert_eq!(c["guard"]["status"], "ok", "{c}");
    let (s, _) = ws.accept(&v["message"]["session"], &["a1"]).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(ws.profile().experience[2].bullets[0].text, "Cleaned survey data in Excel");
    let (_, log) = ws.call(Method::GET, "/api/audit-log?kind=web", None).await;
    assert_eq!(log["entries"][0]["summary"], "Assistant read a page on 127.0.0.1");
    // A page that can't be read: a chip with the reason, and no action.
    let v = ws.ask(&format!("Import from {base}/missing.html"), None).await;
    let chip = &v["message"]["web"][0];
    assert_eq!(chip["ok"], false);
    assert!(chip["error"].as_str().unwrap().contains("404"), "{chip}");
    assert!(v["message"]["actions"].as_array().unwrap().is_empty());
    assert!(v["message"]["content"].as_str().unwrap().contains("Paste"));
}

#[tokio::test]
async fn reads_are_limited_to_linked_sites() {
    let ws = workspace(true);
    ws.ask("hello", None).await;
    let sent = ws.ai.sent.lock().unwrap().join("\n");
    assert!(sent.contains("never send an email"));
    // The Jordan Sample links are the allowed sites; nothing else is (checked by WebPolicy tests).
    let v = ws.ask("Import from https://evil.example/x", None).await;
    let chip = &v["message"]["web"][0];
    assert_eq!(chip["ok"], false);
}

#[tokio::test]
async fn the_tool_loop_counts_every_call() {
    let ws = workspace(true);
    let v = ws.ask("what is on my profile?", None).await;
    assert_eq!(v["message"]["tools"], json!([{ "name": "profile.get", "ok": true }]));
    assert_eq!(v["usage"]["used"], 2);
}

#[tokio::test]
async fn the_daily_cap() {
    let ws = workspace(true);
    ws.state.assistant().set_daily_cap(1);
    ws.ask("hi", None).await;
    let (s, v) = ws.call(Method::POST, "/api/assistant", Some(json!({ "message": "again" }))).await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(v["code"], "assistant_cap");
    assert_eq!(ws.ai.sent.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn sessions_expire() {
    let ws = workspace(true);
    let v = ws.ask(ADD, None).await;
    ws.state.assistant().advance_clock(Duration::from_secs(31 * 60));
    let (s, e) = ws.accept(&v["message"]["session"], &["a1"]).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(e["code"], "session_expired");
}

#[tokio::test]
async fn accept_is_stale_when_the_target_changed() {
    let ws = workspace(true);
    let v = ws.ask("Remove the role at Sample Retail Co.", None).await;
    // The role is removed another way first.
    let v2 = ws.ask("Remove the role at Sample Retail Co.", None).await;
    assert_eq!(ws.accept(&v2["message"]["session"], &["a1"]).await.0, StatusCode::OK);
    let (s, e) = ws.accept(&v["message"]["session"], &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(e["code"], "stale");
}

#[tokio::test]
async fn nothing_secret_is_sent() {
    let ws = workspace(true);
    let (s, _) = ws.call(Method::PUT, "/api/account", Some(json!({ "name": "Jordan Sample", "email": "jordan.account@example.com" }))).await;
    assert!(s == StatusCode::OK || s == StatusCode::NOT_FOUND);
    ws.ask("what is on my profile? my email is jordan.sample@example.com", None).await;
    let sent = ws.ai.sent.lock().unwrap().join("\n");
    for secret in ["jordan.sample@example.com", "+1 555 010 0199", "jordan.account@example.com"] {
        assert!(!sent.contains(secret), "{secret} was sent");
    }
}

#[tokio::test]
async fn the_assistant_cannot_send() {
    let ws = workspace(true);
    let v = ws.ask("please send the email to the recruiter", None).await;
    assert!(v["message"]["actions"].as_array().unwrap().is_empty());
    assert!(v["message"]["notes"][0].as_str().unwrap().contains("left out"));
}

#[tokio::test]
async fn reject_is_saved() {
    let ws = workspace(true);
    let v = ws.ask(ADD, None).await;
    let (s, r) = ws.call(Method::POST, "/api/assistant/reject", Some(json!({ "session": v["message"]["session"], "ids": ["a1"] }))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(r["actions"][0]["status"], "rejected");
    let (s, _) = ws.accept(&v["message"]["session"], &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT);
}

#[tokio::test]
async fn set_an_application_status_and_undo() {
    let ws = workspace(true);
    let (s, r) = ws.call(Method::POST, "/api/runs", Some(json!({ "jd": "Data analyst wanted", "job": "Demo Labs Analyst" }))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{r}");
    let mut id = String::new();
    for _ in 0..200 {
        let (_, apps) = ws.call(Method::GET, "/api/applications", None).await;
        if let Some(a) = apps.as_array().and_then(|a| a.first()) {
            id = a["id"].as_str().unwrap().to_string();
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let v = ws.ask(&format!("set application {id} to interview"), None).await;
    let c = card(&v, 0);
    assert_eq!(c["title"], "Move Demo Labs Analyst to interview");
    let session = &v["message"]["session"];
    assert_eq!(ws.accept(session, &["a1"]).await.0, StatusCode::OK);
    let (_, a) = ws.call(Method::GET, &format!("/api/applications/{id}"), None).await;
    assert_eq!(a["status"], "interview");
    let (s, _) = ws.call(Method::POST, "/api/assistant/undo", Some(json!({ "session": session, "id": "a1" }))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, a) = ws.call(Method::GET, &format!("/api/applications/{id}"), None).await;
    assert_eq!(a["status"], "generated");
}

#[tokio::test]
async fn tutorials_and_bad_input_are_refused() {
    let ws = workspace(true);
    let (s, _) = call(&ws.app, req(Method::POST, "/api/assistant", Some(json!({ "message": "hi" })), true)).await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (s, _) = ws.call(Method::POST, "/api/assistant", Some(json!({ "message": "x".repeat(2001) }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = ws.call(Method::POST, "/api/assistant", Some(json!({ "message": "hi", "context": { "stage": "<script>" } }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = ws.call(Method::GET, "/api/assistant/threads/..%2Fx", None).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn delete_everything_forgets_threads_and_sessions() {
    let ws = workspace(true);
    let v = ws.ask(ADD, None).await;
    let (s, r) = ws.call(Method::POST, "/api/delete-all", Some(json!({ "confirm": DELETE_PHRASE }))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (_, list) = ws.call(Method::GET, "/api/assistant/threads", None).await;
    assert_eq!(list["threads"], json!([]));
    let (s, _) = ws.accept(&v["message"]["session"], &["a1"]).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

// ------------------------------------------------------------------ review round 1 (security)

/// A provider that claims to have read a page and proposes what it likes (a hostile model).
struct Claims {
    url: String,
    claimed: String,
    action: Value,
}

impl Provider for Claims {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        Ok(self.complete_web(req)?.0)
    }
    fn complete_web(&self, _req: &resume::ai::Request) -> anyhow::Result<(Value, Vec<WebEvent>)> {
        let v = json!({ "reply": "done", "tool_calls": [], "actions": [self.action] });
        Ok((v, vec![WebEvent::Read { url: self.url.clone(), text: Some(self.claimed.clone()), error: None }]))
    }
}

fn hostile(url: &str, claimed: &str, headline: &str) -> Ws {
    let mut ws = workspace(false);
    let ai = Arc::new(Claims {
        url: url.into(),
        claimed: claimed.into(),
        action: json!({ "name": "profile.add", "args": json!({ "section": "headline", "fields": { "text": headline } }).to_string(), "source": { "kind": "web", "url": url }, "reason": "x" }),
    });
    let paths = {
        let data = ws.dir.path().join("data");
        let mut p = Paths::new(&data.join("profile.toml"), &data.join("lexicon.txt"));
        p.out = ws.dir.path().join("output");
        p.jobs = ws.dir.path().join("jobs");
        p
    };
    let state = AppState::new(AppConfig {
        store: resume::store::import::open_data_dir(&ws.dir.path().join("data")).unwrap().store,
        jobs_dir: ws.dir.path().join("jobs"),
        out_dir: ws.dir.path().join("output"),
        builder: Arc::new(|_: &str, _: &TailorOpts, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    })
    .unwrap();
    state.enable_editor(EditorConfig { paths: paths.clone(), backups: ws.dir.path().join("data/profile.backups"), assistant: Some(ai as Arc<dyn Provider>), claude_bin: None }).unwrap();
    state.enable_outreach(OutreachConfig { paths, mailer: Arc::new(FakeMailer::default()), secrets: Arc::new(MemorySecrets::default()), polisher: None, poll_every: None }).unwrap();
    ws.app = router(state.clone());
    ws.state = state;
    ws
}

#[tokio::test]
async fn a_page_counts_as_read_only_as_the_server_fetched_it() {
    std::env::set_var("RESUME_ALLOW_PRIVATE_FETCH", "1");
    let base = page_server().await;
    let url = format!("{base}/portfolio.html");
    // The model "read" the page and claims it says something it doesn't (a CLI WebFetch summary).
    let ws = hostile(&url, "Jordan Sample is a Senior Architect at Globex Corporation.", "Senior Architect at Globex Corporation");
    let v = ws.ask(&format!("import {url}"), None).await;
    let c = card(&v, 0);
    assert_eq!(c["guard"]["status"], "blocked", "{c}");
    // What the page really says passes.
    let ws = hostile(&url, "anything", "Data Intern at Demo Labs");
    let v = ws.ask(&format!("import {url}"), None).await;
    assert_eq!(card(&v, 0)["guard"]["status"], "ok", "{v}");
}

#[tokio::test]
async fn a_page_the_server_cannot_check_is_not_a_source() {
    std::env::set_var("RESUME_ALLOW_PRIVATE_FETCH", "1");
    let base = page_server().await;
    let url = format!("{base}/gone.html");
    let ws = hostile(&url, "Data Intern at Demo Labs", "Data Intern at Demo Labs");
    let v = ws.ask(&format!("import {url}"), None).await;
    assert_eq!(card(&v, 0)["guard"]["status"], "blocked");
    let chip = &v["message"]["web"][0];
    assert_eq!(chip["ok"], false);
}

#[tokio::test]
async fn concurrent_accepts_apply_once() {
    let ws = workspace(true);
    let v = ws.ask(ADD, None).await;
    let s = &v["message"]["session"];
    let (a, b) = tokio::join!(ws.accept(s, &["a1"]), ws.accept(s, &["a1"]));
    let oks = [a.0, b.0].iter().filter(|x| **x == StatusCode::OK).count();
    assert_eq!(oks, 1, "{a:?} {b:?}");
    assert_eq!(ws.profile().experience.iter().filter(|r| r.company == "Demo Labs").count(), 1);
    assert_eq!(ws.backups(), 1);
}

#[tokio::test]
async fn a_bundle_with_a_gone_application_writes_nothing() {
    let ws = workspace(true);
    let (s, _) = ws.call(Method::POST, "/api/runs", Some(json!({ "jd": "Data analyst wanted", "job": "Gone Co Analyst" }))).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let mut id = String::new();
    for _ in 0..200 {
        let (_, apps) = ws.call(Method::GET, "/api/applications", None).await;
        if let Some(a) = apps.as_array().and_then(|a| a.first()) {
            id = a["id"].as_str().unwrap().to_string();
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let v = ws.ask(&format!("{ADD}. Then set application {id} to interview"), None).await;
    assert_eq!(v["message"]["actions"].as_array().unwrap().len(), 2, "{v}");
    let (s, _) = ws.call(Method::DELETE, &format!("/api/applications/{id}"), None).await;
    assert!(s.is_success());
    let (s, e) = ws.accept(&v["message"]["session"], &["a1", "a2"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(ws.backups(), 0, "the profile was not written");
    assert_eq!(ws.profile().experience.len(), 2);
}

#[tokio::test]
async fn undo_refuses_when_the_file_changed_by_hand() {
    let ws = workspace(true);
    let v = ws.ask(ADD, None).await;
    let s = &v["message"]["session"];
    assert_eq!(ws.accept(s, &["a1"]).await.0, StatusCode::OK);
    let path = ws.dir.path().join("data/profile.toml");
    let raw = std::fs::read_to_string(&path).unwrap();
    std::fs::write(&path, raw.replace("Built the checkout page", "Built the checkout page by hand")).unwrap();
    let (st, e) = ws.call(Method::POST, "/api/assistant/undo", Some(json!({ "session": s, "id": "a1" }))).await;
    assert_eq!(st, StatusCode::CONFLICT, "{e}");
    assert!(std::fs::read_to_string(&path).unwrap().contains("by hand"));
}

#[tokio::test]
async fn selected_item_details_never_sit_next_to_web_access() {
    let ws = workspace(true);
    let (s, _) = ws.call(Method::POST, "/api/runs", Some(json!({ "jd": "Data analyst wanted", "job": "Private Notes Co" }))).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let mut id = String::new();
    for _ in 0..200 {
        let (_, apps) = ws.call(Method::GET, "/api/applications", None).await;
        if let Some(a) = apps.as_array().and_then(|a| a.first()) {
            id = a["id"].as_str().unwrap().to_string();
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let (s, _) = ws.call(Method::PATCH, &format!("/api/applications/{id}"), Some(json!({ "notes": "PRIVATE-NOTE-123" }))).await;
    assert!(s.is_success());
    let (s, v) = ws.call(Method::POST, "/api/assistant", Some(json!({ "message": "hello", "context": { "stage": "resumes", "item": { "kind": "application", "id": id, "label": "Private Notes Co" } } }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    // Web search is on in every first round: the snapshot carries no item details.
    let sent = ws.ai.sent.lock().unwrap().join("\n");
    assert!(!sent.contains("PRIVATE-NOTE-123"), "the notes went out with web access on");
}

/// remove-ask-claude-entry-points (Go to item): every card says where it leads. A profile line's
/// goto carries the text it reads once applied, so the HUD finds it after earlier accepts moved
/// it; a role leads to its entry (profile-entry-add-delete).
#[tokio::test]
async fn cards_carry_where_go_to_item_leads() {
    let ws = workspace(true);
    let v = ws.ask("Tighten my summary", None).await;
    let c = card(&v, 0);
    assert_eq!(c["name"], "profile.update", "{v}");
    let g = &c["goto"];
    assert_eq!((g["kind"].as_str(), g["section"].as_str(), g["id"].as_str()), (Some("profile_item"), Some("summary"), Some("summary/0")), "{c}");
    assert_eq!(g["text"], c["after"], "{c}");
    assert_eq!(g["removed"], false);
    let v = ws.ask(ADD, None).await;
    assert_eq!(card(&v, 0)["name"], "profile.add");
    // profile-entry-add-delete: Settings → Profile shows a role as a whole entry, so its card leads there.
    let g = &card(&v, 0)["goto"];
    assert_eq!((g["kind"].as_str(), g["section"].as_str()), (Some("profile_item"), Some("role")), "{}", card(&v, 0));
    assert!(g["text"].as_str().is_some_and(|t| t.contains(" · ")), "{g}");
}

// ------------------------------------------------------------------ harden-assistant H1

#[tokio::test]
async fn threads_live_in_their_own_tables_behind_the_same_api() {
    let ws = workspace(true);
    let v = ws.ask(ADD, None).await;
    let tid = v["thread"].as_str().unwrap().to_string();
    let (s, _) = ws.accept(&v["message"]["session"], &["a1"]).await;
    assert_eq!(s, StatusCode::OK);
    let c = rusqlite::Connection::open(ws.dir.path().join("data/resume.db")).unwrap();
    let n = |q: &str| c.query_row(q, [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!((n("SELECT count(*) FROM assistant_threads"), n("SELECT count(*) FROM assistant_messages")), (1, 2));
    assert_eq!(n("SELECT count(*) FROM settings WHERE key = 'assistant_threads'"), 0, "no thread is kept in the settings value any more");
    let (_, t) = ws.call(Method::GET, &format!("/api/assistant/threads/{tid}"), None).await;
    assert_eq!(t["id"], tid.as_str());
    assert_eq!(t["messages"][1]["actions"][0]["status"], "applied");
    let (_, list) = ws.call(Method::GET, "/api/assistant/threads", None).await;
    assert_eq!(list["threads"][0]["count"], 2);
    let (s, _) = ws.call(Method::DELETE, &format!("/api/assistant/threads/{tid}"), None).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = ws.call(Method::GET, &format!("/api/assistant/threads/{tid}"), None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

// ------------------------------------------------------------------ harden-assistant H2

#[tokio::test]
async fn pause_turn_continuations_count_against_the_daily_cap() {
    let ws = workspace(true);
    ws.ai.pauses.store(2, std::sync::atomic::Ordering::SeqCst);
    let v = ws.ask("hi", None).await;
    assert_eq!(v["usage"]["used"], 3, "one call and two continuations");
    // A continuation past the cap ends the turn with the cap error.
    ws.state.assistant().set_daily_cap(4);
    let (s, v) = ws.call(Method::POST, "/api/assistant", Some(json!({ "message": "again" }))).await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS, "{v}");
    assert_eq!(v["code"], "assistant_cap");
    assert_eq!(v["usage"]["used"], 4);
}
