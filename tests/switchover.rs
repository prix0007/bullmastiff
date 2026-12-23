//! After the first-start import, every stage reads and writes the store: the data the JSON files
//! held is served unchanged, changes survive a restart, and the JSON files are never written again.
//!
//! Each test copies the synthetic fixtures in tests/fixtures/import/ into its own temporary
//! data directory (never data/), starts the HUD in-process, changes something through the HTTP
//! API, checks the JSON is byte-identical, then restarts on the same directory.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::server::{router, AppConfig, AppState};
use resume::store::import::open_data_dir;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tower::ServiceExt;

// ------------------------------------------------------------------ harness

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/import")
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &to.join(e.file_name()));
        } else {
            std::fs::copy(e.path(), to.join(e.file_name())).unwrap();
        }
    }
}

struct Ws {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    data: PathBuf,
}

/// A workspace whose data/ holds a copy of the fixtures, plus the test profile.
fn workspace() -> Ws {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().to_path_buf();
    let data = root.join("data");
    copy_dir(&fixtures(), &data);
    let f = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    std::fs::copy(f.join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(f.join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    Ws { _tmp: tmp, root, data }
}

/// Every JSON source in the data dir (relative path -> bytes).
fn json_files(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut out = BTreeMap::new();
    for sub in ["", "chats", "overrides"] {
        let d = dir.join(sub);
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            let name = p.file_name().unwrap().to_string_lossy().into_owned();
            if p.is_file() && (name.ends_with(".json") || name.ends_with(".txt")) && name != "import-report.json" {
                out.insert(format!("{sub}/{name}"), std::fs::read(&p).unwrap());
            }
        }
    }
    out
}

/// Start the HUD on the workspace (importing on the first start). Builds are never run here.
fn start(ws: &Ws) -> (AppState, Router) {
    let store = open_data_dir(&ws.data).unwrap().store;
    let cfg = AppConfig {
        store,
        jobs_dir: ws.root.join("jobs"),
        out_dir: ws.root.join("output"),
        builder: Arc::new(|_: &str, _: &resume::engine::TailorOpts, _: &mut dyn FnMut(String)| anyhow::bail!("no builds here")),
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let state = AppState::new(cfg).unwrap();
    (state.clone(), router(state))
}

async fn call(app: &Router, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:7878");
    let body = match body {
        Some(v) => {
            b = b.header(header::CONTENT_TYPE, "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    let res = app.clone().oneshot(b.body(body).unwrap()).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

fn fixture(name: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(fixtures().join(name)).unwrap()).unwrap()
}

fn by_id(v: &Value) -> BTreeMap<String, Value> {
    v.as_array().unwrap().iter().map(|x| (x["id"].as_str().unwrap().to_string(), x.clone())).collect()
}

// ------------------------------------------------------------------ tracker

#[tokio::test]
async fn applications_are_served_from_the_store_and_changes_survive_a_restart() {
    let ws = workspace();
    let before = json_files(&ws.data);
    let (_st, app) = start(&ws);

    let (s, apps) = call(&app, Method::GET, "/api/applications", None).await;
    assert_eq!(s, StatusCode::OK);
    // Every imported record, exactly, plus the company each one gets at startup (gmail-match-company).
    let mut served = by_id(&apps);
    for a in served.values_mut() {
        let o = a.as_object_mut().unwrap();
        assert!(o.remove("company_by").is_some(), "every mission's company is derived at startup");
        o.remove("company");
        o.remove("company_ai");
        // And the role (jd-title-headline D1).
        assert!(o.remove("role_by").is_some(), "every mission's role is derived at startup");
        o.remove("role");
        o.remove("role_ai");
    }
    assert_eq!(served, by_id(&fixture("tracker.json")["applications"]), "every imported record, exactly");

    let (s, a) =
        call(&app, Method::PATCH, "/api/applications/orbit-systems-platform-engineer", Some(json!({"status": "offer", "notes": "Call on Monday"}))).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["status"], "offer");
    let (s, _) = call(&app, Method::DELETE, "/api/applications/lumen-data-ui-developer", None).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert_eq!(json_files(&ws.data), before, "the JSON files are not written");
    drop(app);

    let (_st, app) = start(&ws);
    let (_, a) = call(&app, Method::GET, "/api/applications/orbit-systems-platform-engineer", None).await;
    assert_eq!(a["status"], "offer");
    assert_eq!(a["notes"], "Call on Monday");
    assert_eq!(a["events"].as_array().unwrap().last().unwrap()["detail"], "interview -> offer");
    let (s, _) = call(&app, Method::GET, "/api/applications/lumen-data-ui-developer", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "the delete survived the restart");
    let (_, stats) = call(&app, Method::GET, "/api/stats", None).await;
    assert_eq!(stats["total"], 2);
}

// ------------------------------------------------------------------ account

fn with_account(st: &AppState, ws: &Ws) {
    st.enable_account(resume::server::AccountConfig { profile: ws.root.join("profile.toml") }).unwrap();
}

#[tokio::test]
async fn the_account_is_served_from_the_store_and_changes_survive_a_restart() {
    let ws = workspace();
    let before = json_files(&ws.data);
    let (st, app) = start(&ws);
    with_account(&st, &ws);
    let (_, a) = call(&app, Method::GET, "/api/account", None).await;
    // An account from before first-run setup counts as set up (desktop-first-run D8).
    let mut want = fixture("account.json");
    want["setup_done"] = json!(true);
    assert_eq!(a["account"], want);

    let (s, _) = call(&app, Method::PUT, "/api/account", Some(json!({"name": "Jordan Q. Example", "email": "Jordan.Q@Example.com"}))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = call(&app, Method::POST, "/api/account/tour", Some(json!({"done": false}))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(json_files(&ws.data), before, "account.json is not written");
    drop(app);

    let (st, app) = start(&ws);
    with_account(&st, &ws);
    let (_, a) = call(&app, Method::GET, "/api/account", None).await;
    assert_eq!(a["account"], json!({"name": "Jordan Q. Example", "email": "jordan.q@example.com", "tour_done": false, "setup_done": true}));
}

#[tokio::test]
async fn a_stored_account_that_no_longer_validates_counts_as_not_set() {
    let ws = workspace();
    let mut a = fixture("account.json");
    a["email"] = json!("not an address");
    std::fs::write(ws.data.join("account.json"), a.to_string()).unwrap();
    let (st, app) = start(&ws);
    with_account(&st, &ws);
    let (_, got) = call(&app, Method::GET, "/api/account", None).await;
    assert_eq!(got["account"], Value::Null, "the first-run gate asks again, as it did with the file");
    let (s, _) = call(&app, Method::PATCH, "/api/applications/orbit-systems-platform-engineer", Some(json!({"notes": "x"}))).await;
    assert_eq!(s, StatusCode::PRECONDITION_REQUIRED);
}

// ------------------------------------------------------------------ settings (chat provider)

fn with_editor(st: &AppState, ws: &Ws, claude_bin: Option<PathBuf>) {
    let mut paths = resume::engine::Paths::new(&ws.root.join("profile.toml"), &ws.root.join("lexicon.txt"));
    paths.out = ws.root.join("output");
    paths.jobs = ws.root.join("jobs");
    st.enable_editor(resume::server::EditorConfig {
        paths,
        backups: ws.data.join("profile.backups"),
        assistant: None,
        claude_bin: claude_bin.map(resume::server::ClaudeBin::At),
    })
    .unwrap();
}

#[tokio::test]
async fn the_remembered_chat_provider_comes_from_the_store_and_changes_survive_a_restart() {
    let ws = workspace();
    let before = json_files(&ws.data);
    // Status never runs the CLI; it only needs to know where it is.
    let bin = Some(ws.root.join("claude"));
    let (st, app) = start(&ws);
    with_editor(&st, &ws, bin.clone());
    let (_, s) = call(&app, Method::GET, "/api/chat/status", None).await;
    assert_eq!(s["provider"], "claude-code", "settings.json's choice was imported: {s}");

    let (code, _) = call(&app, Method::POST, "/api/chat/disconnect", None).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(json_files(&ws.data), before, "settings.json is not written");
    drop(app);

    let (st, app) = start(&ws);
    with_editor(&st, &ws, bin);
    let (_, s) = call(&app, Method::GET, "/api/chat/status", None).await;
    assert_eq!(s["available"], false, "the disconnect survived the restart: {s}");
}

// ------------------------------------------------------------------ chats

#[tokio::test]
async fn conversations_are_served_from_the_store_and_changes_survive_a_restart() {
    let ws = workspace();
    let before = json_files(&ws.data);
    let (st, app) = start(&ws);
    with_editor(&st, &ws, None);
    let (_, counts) = call(&app, Method::GET, "/api/chat/threads", None).await;
    assert_eq!(counts, json!({"nova-labs-frontend-engineer": 2}));
    let (_, t) = call(&app, Method::GET, "/api/chat/thread/nova-labs-frontend-engineer", None).await;
    assert_eq!(t, fixture("chats/nova-labs-frontend-engineer.json"));

    let mut messages = t["messages"].as_array().unwrap().clone();
    messages[1]["proposals"][0]["applied"] = json!(true);
    let (s, _) = call(&app, Method::PUT, "/api/chat/thread/nova-labs-frontend-engineer", Some(json!({"messages": messages}))).await;
    assert_eq!(s, StatusCode::OK);
    let one = json!([{"role": "user", "content": "Tighten the summary."}]);
    let (s, _) = call(&app, Method::PUT, "/api/chat/thread/orbit-systems-platform-engineer", Some(json!({"messages": one}))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = call(&app, Method::PUT, "/api/chat/thread/no-such-resume", Some(json!({"messages": one}))).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "a conversation needs its resume");
    assert_eq!(json_files(&ws.data), before, "chats/ is not written");
    drop(app);

    let (st, app) = start(&ws);
    with_editor(&st, &ws, None);
    let (_, counts) = call(&app, Method::GET, "/api/chat/threads", None).await;
    assert_eq!(counts, json!({"nova-labs-frontend-engineer": 2, "orbit-systems-platform-engineer": 1}));
    let (_, t) = call(&app, Method::GET, "/api/chat/thread/nova-labs-frontend-engineer", None).await;
    assert_eq!(t["messages"][1]["proposals"][0]["applied"], true);
    let (s, _) = call(&app, Method::DELETE, "/api/chat/thread/orbit-systems-platform-engineer", None).await;
    assert_eq!(s, StatusCode::OK);
    let (_, counts) = call(&app, Method::GET, "/api/chat/threads", None).await;
    assert_eq!(counts, json!({"nova-labs-frontend-engineer": 2}));
}

// ------------------------------------------------------------------ overrides

fn stored_overrides(ws: &Ws, job: &str) -> Value {
    let o = resume::store::SharedStore::open(&ws.data.join("resume.db")).unwrap().with(|s| s.overrides().get(job)).unwrap();
    serde_json::to_value(o).unwrap()
}

#[tokio::test]
async fn per_resume_overrides_are_read_and_written_in_the_store() {
    let ws = workspace();
    let before = json_files(&ws.data);
    let (st, app) = start(&ws);
    with_editor(&st, &ws, None);
    assert_eq!(stored_overrides(&ws, "Nova Labs Frontend Engineer"), fixture("overrides/nova-labs-frontend-engineer.json"));

    // Edit this resume only: added next to the imported overrides; un-hide an imported hide.
    let body = json!({"app_id": "nova-labs-frontend-engineer", "id": "exp/0/b/0", "text": "Resume-only wording", "scope": "resume", "rebuild": false});
    let (s, v) = call(&app, Method::POST, "/api/edits", Some(body)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let body = json!({"app_id": "nova-labs-frontend-engineer", "id": "exp/0/b/3", "hide": false, "scope": "resume", "rebuild": false});
    let (s, v) = call(&app, Method::POST, "/api/edits", Some(body)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(json_files(&ws.data), before, "overrides/ is not written");
    drop(app);

    let (st, _app) = start(&ws);
    with_editor(&st, &ws, None);
    let o = stored_overrides(&ws, "Nova Labs Frontend Engineer");
    assert_eq!(o["replace"]["exp/0/b/0"], "Resume-only wording");
    assert_eq!(o["replace"]["exp/0/b/1"], fixture("overrides/nova-labs-frontend-engineer.json")["replace"]["exp/0/b/1"]);
    assert_eq!(o["hide"], json!([]));
    assert_eq!(stored_overrides(&ws, "Lumen Data UI Developer"), fixture("overrides/lumen-data-ui-developer.json"), "other jobs untouched");
}

// ------------------------------------------------------------------ outreach and letters

fn with_outreach(st: &AppState, ws: &Ws) {
    let mut paths = resume::engine::Paths::new(&ws.root.join("profile.toml"), &ws.root.join("lexicon.txt"));
    paths.out = ws.root.join("output");
    st.enable_outreach(resume::server::OutreachConfig {
        paths,
        mailer: Arc::new(resume::mail::FakeMailer::default()),
        secrets: Arc::new(resume::mail::MemorySecrets::default()),
        polisher: None,
        poll_every: None,
    })
    .unwrap();
}

#[tokio::test]
async fn outreach_and_mail_settings_are_served_from_the_store_and_changes_survive_a_restart() {
    let ws = workspace();
    let before = json_files(&ws.data);
    let src = fixture("outreach.json");
    let mail = fixture("mail.json");
    let (st, app) = start(&ws);
    with_outreach(&st, &ws);
    let (_, v) = call(&app, Method::GET, "/api/outreach", None).await;
    assert_eq!(v["contacts"], src["contacts"]);
    assert_eq!(by_id(&v["emails"]), by_id(&src["emails"]));
    assert_eq!(v["replies"], src["replies"]);
    assert_eq!(v["unseen_replies"], 1);
    for k in ["email", "from_name", "daily_cap", "follow_up_days", "last_check_ms"] {
        assert_eq!(v["settings"][k], mail[k], "{k}");
    }

    let reply = src["replies"][0]["id"].as_str().unwrap();
    let (s, _) = call(&app, Method::POST, &format!("/api/replies/{reply}/seen"), None).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, _) = call(&app, Method::PATCH, "/api/mail/settings", Some(json!({"daily_cap": 9, "follow_up_days": 7}))).await;
    assert_eq!(s, StatusCode::OK);
    let body = json!({"app_id": "lumen-data-ui-developer", "name": "Rae Lin", "email": "rae@lumen.example", "role": "Hiring Manager"});
    let (s, c) = call(&app, Method::POST, "/api/contacts", Some(body)).await;
    assert_eq!(s, StatusCode::OK, "{c}");
    let draft = src["emails"][1]["id"].as_str().unwrap();
    let (s, _) = call(&app, Method::DELETE, &format!("/api/emails/{draft}"), None).await;
    assert!(s.is_success(), "{s}");
    assert_eq!(json_files(&ws.data), before, "outreach.json and mail.json are not written");
    drop(app);

    let (st, app) = start(&ws);
    with_outreach(&st, &ws);
    let (_, v) = call(&app, Method::GET, "/api/outreach", None).await;
    assert_eq!(v["unseen_replies"], 0);
    assert_eq!(v["settings"]["daily_cap"], 9);
    assert_eq!(v["settings"]["follow_up_days"], 7);
    let contacts = v["contacts"].as_array().unwrap();
    assert_eq!(contacts.len(), 3);
    assert_eq!(contacts[2]["email"], "rae@lumen.example", "new contacts come last, as before");
    assert_eq!(v["emails"].as_array().unwrap().len(), 1, "the draft is gone, the sent email stays");
    assert_eq!(v["sent_today"], json!(0));
}

#[tokio::test]
async fn letters_are_served_from_the_store_and_changes_survive_a_restart() {
    let ws = workspace();
    let before = json_files(&ws.data);
    let src = fixture("lor.json");
    let (st, app) = start(&ws);
    with_outreach(&st, &ws);
    let (_, v) = call(&app, Method::GET, "/api/letters", None).await;
    assert_eq!(v["recommenders"], src["recommenders"]);
    assert_eq!(by_id(&v["letters"]), by_id(&src["letters"]));

    let rec = src["recommenders"][1]["id"].as_str().unwrap();
    let mut changed = src["recommenders"][1].clone();
    changed["notes"] = json!("Led the analytics launch.");
    let (s, r) = call(&app, Method::PUT, &format!("/api/recommenders/{rec}"), Some(changed)).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let approved = src["letters"][0]["id"].as_str().unwrap();
    let (s, l) = call(&app, Method::PATCH, &format!("/api/letters/{approved}"), Some(json!({"addressee": "Dear Nova Labs", "body": "Edited body."}))).await;
    assert_eq!(s, StatusCode::OK, "{l}");
    assert_eq!(l["status"], "draft", "editing an approved letter revokes approval");
    let draft = src["letters"][1]["id"].as_str().unwrap();
    let (s, _) = call(&app, Method::DELETE, &format!("/api/letters/{draft}"), None).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert_eq!(json_files(&ws.data), before, "lor.json is not written");
    drop(app);

    let (st, app) = start(&ws);
    with_outreach(&st, &ws);
    let (_, v) = call(&app, Method::GET, "/api/letters", None).await;
    assert_eq!(v["recommenders"][1]["notes"], "Led the analytics launch.");
    let letters = v["letters"].as_array().unwrap();
    assert_eq!(letters.len(), 1, "{letters:?}");
    assert_eq!(letters[0]["id"], approved);
    assert_eq!(letters[0]["body"], "Edited body.");
    assert_eq!(letters[0]["status"], "draft");
}

// ------------------------------------------------------------------ job search

fn with_jobsearch(st: &AppState, ws: &Ws) {
    st.enable_jobsearch(resume::server::JobSearchConfig {
        paths: resume::engine::Paths::new(&ws.root.join("profile.toml"), &ws.root.join("lexicon.txt")),
        sources: Arc::new(resume::fetch::HttpSources::from_env()),
        endpoints: resume::jobsearch::Endpoints::with_base("https://fixtures.invalid"),
    })
    .unwrap();
}

#[tokio::test]
async fn the_shortlist_and_watchlist_are_served_from_the_store_and_changes_survive_a_restart() {
    let ws = workspace();
    let before = json_files(&ws.data);
    let src = fixture("job_search.json");
    let (st, app) = start(&ws);
    with_jobsearch(&st, &ws);
    let (_, v) = call(&app, Method::GET, "/api/jobs/shortlist", None).await;
    assert_eq!(v["items"], src["items"], "newest first, exactly as imported");
    let (_, w) = call(&app, Method::GET, "/api/jobs/watchlist", None).await;
    assert_eq!(w["text"], std::fs::read_to_string(fixtures().join("watchlist.txt")).unwrap());

    let listing = json!({"id": "", "title": "Staff Frontend Engineer", "company": "Kite", "location": "Remote", "remote": true,
        "url": "https://boards.example.com/kite/jobs/3", "source": "Remotive", "posted": null, "description": "React."});
    let (s, v) = call(&app, Method::POST, "/api/jobs/shortlist", Some(json!({"listing": listing}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["count"], 3);
    let (_, v) = call(&app, Method::POST, "/api/jobs/shortlist", Some(json!({"listing": listing}))).await;
    assert_eq!(v["count"], 3, "adding the same listing twice keeps one");
    let old = src["items"][1]["id"].as_str().unwrap();
    let (s, v) = call(&app, Method::DELETE, &format!("/api/jobs/shortlist/{old}"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["count"], 2);
    let (s, _) = call(&app, Method::PUT, "/api/jobs/watchlist", Some(json!({"text": "greenhouse:kite\n"}))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(json_files(&ws.data), before, "job_search.json and watchlist.txt are not written");
    drop(app);

    let (st, app) = start(&ws);
    with_jobsearch(&st, &ws);
    let (_, v) = call(&app, Method::GET, "/api/jobs/shortlist", None).await;
    let titles: Vec<&str> = v["items"].as_array().unwrap().iter().map(|x| x["title"].as_str().unwrap()).collect();
    assert_eq!(titles, vec!["Staff Frontend Engineer", "Senior Frontend Engineer"], "the newest first");
    let (_, w) = call(&app, Method::GET, "/api/jobs/watchlist", None).await;
    assert_eq!(w["text"], "greenhouse:kite\n");
}

// ------------------------------------------------------------------ start-up

#[test]
fn the_server_refuses_to_start_when_the_import_fails() {
    let ws = workspace();
    std::fs::write(ws.data.join("outreach.json"), "{ not json").unwrap();
    let mut child = std::process::Command::new(env!("CARGO_BIN_EXE_resume"))
        .arg("--profile")
        .arg(ws.root.join("profile.toml"))
        .arg("--lexicon")
        .arg(ws.root.join("lexicon.txt"))
        .args(["serve", "--port", "0", "--workspace"])
        .arg(&ws.data)
        .env("RESUME_FAKE_MAIL", "1")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    // A server that did start would never exit: give it a bounded time, then stop it.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    while child.try_wait().unwrap().is_none() {
        if std::time::Instant::now() > deadline {
            child.kill().unwrap();
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let out = child.wait_with_output().unwrap();
    let err = String::from_utf8_lossy(&out.stderr);
    assert!(!out.status.success(), "it must not start: {err}");
    assert!(err.contains("outreach.json") && err.contains("nothing was imported"), "{err}");
    assert!(!ws.data.join("resume.db").exists());
    assert_eq!(std::fs::read_to_string(ws.data.join("outreach.json")).unwrap(), "{ not json");
}
