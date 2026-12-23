//! Track applications from Gmail over HTTP (track-applications-from-gmail, gmail-agent-pipeline),
//! with the fake mailer's raw inbox, a fake keychain and a fake agent: settings, Check now, the
//! shared inbox lock, the forward-only moves with their events and audit entries (rejections and
//! offers included), legacy suggestions, Add to mission, Undo, manual wins, the privacy of what is
//! fetched, sent and stored, and the prompt-injection guard.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::{Provider, Purpose};
use resume::editor_api::EditorConfig;
use resume::engine::{Paths, Report, Source};
use resume::mail::{FakeMailer, MemorySecrets};
use resume::server::{router, AppConfig, AppState, OutreachConfig};
use resume::store::audit::AuditKind;
use resume::store::SharedStore;
use resume::tracker::{Application, Event, Status};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

/// 1 Dec 2026: the missions are made before every fixture's date (8-10 Dec 2026).
const MADE: u64 = 1_796_083_200_000;

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    store: SharedStore,
    mailer: Arc<FakeMailer>,
    #[allow(dead_code)]
    claude: Option<Arc<FakeClaude>>,
}

/// The email agent (`Purpose::MailAgent`): it records every prompt, answers a scripted needle
/// first, else as the deterministic fake assistant does (`resume::ai::Fake`); or fails.
struct FakeClaude {
    /// (needle in the prompt, answer); the first hit wins.
    script: Mutex<Vec<(String, Value)>>,
    /// Every agent prompt (system, user).
    matched: Mutex<Vec<(String, String)>>,
    fail_match: std::sync::atomic::AtomicBool,
}

impl FakeClaude {
    fn new() -> Arc<Self> {
        Arc::new(FakeClaude { script: Mutex::new(vec![]), matched: Mutex::new(vec![]), fail_match: std::sync::atomic::AtomicBool::new(false) })
    }
    fn on(&self, needle: &str, answer: Value) {
        self.script.lock().unwrap().push((needle.into(), answer));
    }
    fn calls(&self) -> usize {
        self.matched.lock().unwrap().len()
    }
}

impl Provider for FakeClaude {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        let text = req.messages.iter().map(|m| m.content.clone()).collect::<Vec<_>>().join("\n");
        match req.purpose {
            Purpose::MailAgent => {
                self.matched.lock().unwrap().push((req.system.clone(), text.clone()));
                if self.fail_match.load(std::sync::atomic::Ordering::SeqCst) {
                    anyhow::bail!("Claude timed out");
                }
                let hit = self.script.lock().unwrap().iter().find(|(n, _)| text.contains(n.as_str())).map(|(_, v)| v.clone());
                match hit {
                    Some(v) => Ok(v),
                    None => resume::ai::Fake.complete(req),
                }
            }
            Purpose::MissionCompany => resume::ai::Fake.complete(req),
            p => panic!("only the Gmail purposes are used here, not {p:?}"),
        }
    }
}

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn eml(name: &str) -> Vec<u8> {
    std::fs::read(fixtures().join("app-mail").join(name)).unwrap()
}

fn workspace(claude: Option<Arc<FakeClaude>>) -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let store = resume::store::import::open_data_dir(&root.join("data")).unwrap().store;
    let cfg = AppConfig {
        store: store.clone(),
        jobs_dir: root.join("jobs"),
        out_dir: root.join("output"),
        builder: Arc::new(|_: &str, _: &resume::engine::TailorOpts, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let state = AppState::new(cfg).unwrap();
    let mailer = Arc::new(FakeMailer::default());
    let mut paths = Paths::new(&fixtures().join("profile.toml"), &fixtures().join("lexicon.txt"));
    paths.out = root.join("output");
    if let Some(c) = &claude {
        state
            .enable_editor(EditorConfig { paths: paths.clone(), backups: root.join("data/profile.backups"), assistant: Some(c.clone() as Arc<dyn Provider>), claude_bin: None })
            .unwrap();
    }
    state
        .enable_outreach(OutreachConfig { paths, mailer: mailer.clone(), secrets: Arc::new(MemorySecrets::default()), polisher: None, poll_every: None })
        .unwrap();
    Ws { _dir: dir, app: router(state), store, mailer, claude }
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

async fn call(app: &Router, r: Request<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn connect(ws: &Ws) {
    let (s, v) = call(&ws.app, req(Method::PUT, "/api/mail/account", Some(json!({"email": "jordan.sample@example.com", "from_name": "Jordan Sample", "app_password": "abcd efgh ijkl mnop"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

/// A fictional mission straight into the store (the tracker reloads from it).
fn mission(ws: &Ws, id: &str, company: &str, title: &str, status: Status) {
    mission_with(ws, id, company, title, status, "")
}

fn mission_with(ws: &Ws, id: &str, company: &str, title: &str, status: Status, url: &str) {
    let mut events = vec![Event { at_ms: MADE, kind: "built".into(), detail: "80.0% match".into() }];
    if status != Status::Generated {
        events.push(Event { at_ms: MADE, kind: "status".into(), detail: format!("generated -> {}", status.as_str()) });
    }
    let a = Application {
        id: id.into(),
        job: format!("{title} · {company}"),
        slug: id.into(),
        status,
        notes: String::new(),
        created_ms: MADE,
        updated_ms: MADE,
        builds: 1,
        downloads: 0,
        last_download_ms: None,
        jd_file: PathBuf::from("jobs/x.txt"),
        pdf: PathBuf::from("output/x.pdf"),
        tex: PathBuf::from("output/x.tex"),
        report: Report { source: Some(Source { url: url.into(), strategy: "test".into(), title: Some(title.into()), company: Some(company.into()), quality: 1.0, checks: vec![] }), ..Default::default() },
        events,
        company: None,
        company_by: None,
        company_ai: false,
        role: None,
        role_by: None,
        role_ai: false,
    };
    ws.store.with(|s| s.applications().upsert(&a)).unwrap();
}

fn all_missions(ws: &Ws) {
    mission(ws, "northwind-fe", "Northwind Labs", "Senior Frontend Engineer", Status::Generated);
    mission_with(ws, "globex-platform", "Globex", "Platform Engineer", Status::Generated, "https://jobs.lever.co/globex/4412203");
    mission(ws, "initech-ui", "Initech", "UI Engineer", Status::Generated);
    mission(ws, "umbrella-data", "Umbrella Works", "Data Engineer", Status::Generated);
    mission(ws, "hooli-staff", "Hooli", "Staff Engineer", Status::Applied);
    mission(ws, "zenith-fe", "Zenith Labs", "Frontend Engineer", Status::Applied);
    mission(ws, "stark-sre", "Stark Ledger", "Site Reliability Engineer", Status::Applied);
    mission(ws, "piedpiper-fe", "Pied Piper", "Frontend Engineer", Status::Interview);
    mission(ws, "wayne-web", "Wayne Freight", "Web Developer", Status::Applied);
    mission(ws, "acme-fe", "Acme Widgets", "Frontend Engineer", Status::Generated);
    mission(ws, "acme-platform", "Acme Widgets", "Platform Engineer", Status::Generated);
    mission(ws, "monarch-pe", "Monarch Labs", "Product Engineer", Status::Generated);
}

async fn status_of(ws: &Ws, id: &str) -> String {
    let (s, v) = call(&ws.app, req(Method::GET, &format!("/api/applications/{id}"), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v["status"].as_str().unwrap().to_string()
}

async fn events_of(ws: &Ws, id: &str) -> Vec<Value> {
    let (_, v) = call(&ws.app, req(Method::GET, &format!("/api/applications/{id}"), None)).await;
    v["events"].as_array().unwrap().clone()
}

async fn check(ws: &Ws) -> Value {
    let (s, v) = call(&ws.app, req(Method::POST, "/api/tracking/check", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

async fn overview(ws: &Ws) -> Value {
    let (s, v) = call(&ws.app, req(Method::GET, "/api/tracking", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

async fn item_for(ws: &Ws, subject_part: &str) -> Value {
    let v = overview(ws).await;
    v["items"].as_array().unwrap().iter().find(|i| i["subject"].as_str().unwrap_or_default().contains(subject_part)).cloned().unwrap_or_else(|| panic!("no item for {subject_part}: {v}"))
}

fn push_all(ws: &Ws) {
    for f in [
        "greenhouse-ack.eml",
        "lever-ack.eml",
        "ashby-ack.eml",
        "workday-ack.eml",
        "interview-invite.eml",
        "assessment.eml",
        "rejection.eml",
        "offer.eml",
        "newsletter.eml",
        "friendly-unfortunately.eml",
        "tie-ack.eml",
        "injection.eml",
    ] {
        ws.mailer.push_raw(eml(f));
    }
}

/// The 3 MB mail: big.eml padded past the 2 MB cap.
fn big() -> Vec<u8> {
    let mut b = eml("big.eml");
    b.extend(std::iter::repeat_n(b'x', 3 * 1024 * 1024));
    b.push(b'\n');
    b
}


fn agent(label: &str, id: Option<&str>, confidence: f64, reason: &str) -> Value {
    let sentiment = match label {
        "rejection" => "negative",
        "offer" | "interview" => "positive",
        _ => "neutral",
    };
    json!({"job_related": true, "label": label, "sentiment": sentiment, "mission_id": id, "confidence": confidence, "reason": reason, "company": null, "title": null})
}

fn not_job(reason: &str) -> Value {
    json!({"job_related": false, "label": "none", "sentiment": "neutral", "mission_id": null, "confidence": 0.0, "reason": reason, "company": null, "title": null})
}

/// A workspace with the agent on, Gmail connected and every fictional mission.
async fn agent_ws() -> (Ws, Arc<FakeClaude>) {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    connect(&ws).await;
    all_missions(&ws);
    (ws, claude)
}

// ------------------------------------------------------------------ settings

#[tokio::test]
async fn the_switch_is_on_by_default_only_with_gmail() {
    let ws = workspace(None);
    let v = overview(&ws).await;
    assert_eq!(v["settings"]["enabled"], false, "{v}");
    assert_eq!(v["settings"]["interval_min"], 15);
    assert_eq!(v["settings"]["gmail_connected"], false);
    connect(&ws).await;
    let v = overview(&ws).await;
    assert_eq!(v["settings"]["enabled"], true, "on once Gmail is connected: {v}");
    assert!(v["settings"].get("use_claude").is_none(), "no separate Claude switch: {v}");
    assert_eq!(v["agent_ready"], false, "AI is off");
    let (s, v) = call(&ws.app, req(Method::PATCH, "/api/tracking/settings", Some(json!({"enabled": false})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["settings"]["enabled"], false, "an explicit choice wins: {v}");
}

#[tokio::test]
async fn the_interval_is_five_to_sixty_minutes() {
    let ws = workspace(None);
    for bad in [0, 4, 61, 1440] {
        let (s, _) = call(&ws.app, req(Method::PATCH, "/api/tracking/settings", Some(json!({"interval_min": bad})))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{bad}");
    }
    let (s, v) = call(&ws.app, req(Method::PATCH, "/api/tracking/settings", Some(json!({"interval_min": 30})))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["settings"]["interval_min"], 30);
}

#[tokio::test]
async fn the_agent_is_ready_with_the_ai_provider() {
    let ws = workspace(Some(FakeClaude::new()));
    connect(&ws).await;
    let v = overview(&ws).await;
    assert_eq!(v["agent_ready"], true, "{v}");
    assert_eq!(v["settings"]["claude_available"], true);
    assert_eq!((v["waiting"].as_u64(), v["needs_you"].as_u64()), (Some(0), Some(0)));
    assert!(v["wait_cause"].is_null());
}

#[test]
fn a_check_is_due_after_its_interval_while_on() {
    use resume::mail::tracking::TrackingSettings;
    let mut t = TrackingSettings::default();
    assert_eq!(t.interval_min, 15);
    assert!(t.is_due(1_000, true), "never checked, on with Gmail");
    assert!(!t.is_due(1_000, false), "off without Gmail");
    t.last_check_ms = Some(1_000);
    assert!(!t.is_due(1_000 + 14 * 60_000, true));
    assert!(t.is_due(1_000 + 15 * 60_000, true));
    t.enabled = Some(false);
    assert!(!t.is_due(1_000 + 60 * 60_000, true));
}

// ------------------------------------------------------------------ check now

#[tokio::test]
async fn check_now_needs_gmail() {
    let ws = workspace(None);
    let (s, _) = call(&ws.app, req(Method::POST, "/api/tracking/check", None)).await;
    assert_eq!(s, StatusCode::CONFLICT);
}

#[tokio::test]
async fn a_full_check_moves_every_confident_label_and_leaves_ties_to_the_user() {
    let (ws, claude) = agent_ws().await;
    // Needles match the email, never the candidate list every prompt carries.
    claude.on("traveling on Monday", agent("interview", Some("wayne-web"), 0.9, "Wayne Freight wants to set up a call about the Web Developer role."));
    claude.on("5 tips", not_job("A newsletter."));
    push_all(&ws);
    ws.mailer.push_raw(big());
    let r = check(&ws).await;
    assert_eq!(r["moved"], 9, "{r}");
    assert_eq!(r["read"], 13, "every inbox email is read: {r}");
    // Acknowledgments: generated -> applied.
    for id in ["northwind-fe", "globex-platform", "initech-ui", "umbrella-data"] {
        assert_eq!(status_of(&ws, id).await, "applied", "{id}");
    }
    // Interview, assessment and the friendly "unfortunately": applied -> interview.
    for id in ["hooli-staff", "zenith-fe", "wayne-web"] {
        assert_eq!(status_of(&ws, id).await, "interview", "{id}");
    }
    // Rejection and offer move at once (gmail-agent-pipeline), with Undo.
    assert_eq!(status_of(&ws, "stark-sre").await, "rejected");
    assert_eq!(status_of(&ws, "piedpiper-fe").await, "offer");
    let rej = item_for(&ws, "Stark Ledger").await;
    assert_eq!((rej["state"].as_str(), rej["kind"].as_str(), rej["can_undo"].as_bool()), (Some("moved"), Some("rejection"), Some(true)), "{rej}");
    // A tie (0.72) is never a guess: Needs you, with the first role suggested.
    let tie = item_for(&ws, "Acme Widgets").await;
    assert_eq!(tie["state"], "unmatched");
    assert_eq!(tie["ai"]["state"], "suggested", "{tie}");
    assert_eq!(status_of(&ws, "acme-fe").await, "generated");
    assert_eq!(status_of(&ws, "acme-platform").await, "generated");
    // The injection: nothing moves.
    assert_eq!(status_of(&ws, "monarch-pe").await, "generated");
    // The newsletter is skipped, not listed; the 3 MB mail's body was never downloaded.
    let v = overview(&ws).await;
    assert!(!v["items"].to_string().contains("tips to make"), "{v}");
    let downloaded = ws.mailer.bodies_downloaded();
    assert!(!downloaded.iter().any(|m| m.contains("gh-big-0013")), "{downloaded:?}");
    let big_entry = log_entry(&ws, "with attachments").await;
    assert_eq!((big_entry["decision"].as_str(), big_entry["reason"].as_str()), (Some("skipped"), Some("over 2 MB")));
    assert_eq!(v["settings"]["last_moved"], 9);
    assert!(v["unread"].as_u64().unwrap() >= 10, "moves and the needs-you item are notifications: {v}");

    // A second check downloads nothing again (Message-ID de-duplication) and moves nothing.
    let before = ws.mailer.bodies_downloaded().len();
    let r = check(&ws).await;
    assert_eq!(r["moved"], 0, "{r}");
    assert_eq!(r["read"], 0, "{r}");
    assert_eq!(ws.mailer.bodies_downloaded().len(), before);
}

async fn log_entry(ws: &Ws, part: &str) -> Value {
    let (s, v) = call(&ws.app, req(Method::GET, "/api/tracking/log?limit=100", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v["entries"].as_array().unwrap().iter().find(|e| e["subject"].as_str().unwrap_or_default().contains(part)).cloned().unwrap_or_else(|| panic!("no log entry for {part}: {v}"))
}

#[tokio::test]
async fn a_move_writes_events_an_audit_entry_and_a_from_gmail_note() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude));
    connect(&ws).await;
    mission(&ws, "northwind-fe", "Northwind Labs", "Senior Frontend Engineer", Status::Generated);
    ws.mailer.push_raw(eml("greenhouse-ack.eml"));
    check(&ws).await;
    let ev = events_of(&ws, "northwind-fe").await;
    let n = ev.len();
    assert_eq!(ev[n - 2]["kind"], "status");
    assert_eq!(ev[n - 2]["detail"], "generated -> applied");
    assert_eq!(ev[n - 1]["kind"], "gmail");
    let detail = ev[n - 1]["detail"].as_str().unwrap();
    assert!(detail.contains("Thank you for applying to Northwind Labs"), "{detail}");
    assert!(detail.contains("2026-12-08"), "{detail}");
    assert!(detail.contains("Agent 92%"), "{detail}");
    let page = ws.store.with(|s| s.audit().page(Some(AuditKind::Status), None, 10)).unwrap();
    assert_eq!(page.entries.len(), 1);
    let e = &page.entries[0];
    assert!(e.summary.starts_with("From Gmail:"), "{}", e.summary);
    assert!(e.summary.contains("generated -> applied"), "{}", e.summary);
    assert!(e.summary.contains("Thank you for applying to Northwind Labs"), "{}", e.summary);
    assert!(!e.summary.contains('@'), "no address in the audit log: {}", e.summary);
}

#[tokio::test]
async fn what_is_stored_is_small() {
    let (ws, claude) = agent_ws().await;
    claude.on("5 tips", not_job("A newsletter."));
    push_all(&ws);
    check(&ws).await;
    let rows: Vec<(String, String, String, String)> = ws
        .store
        .with(|s| {
            let mut st = s.conn().prepare("SELECT message_id, from_domain, subject, snippet FROM app_mail")?;
            let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
        .unwrap();
    assert!(!rows.is_empty());
    for (id, domain, subject, snippet) in &rows {
        assert!(snippet.chars().count() <= 300, "{id}");
        assert!(!domain.contains('@') && !subject.contains("jordan.sample@") && !snippet.contains("@example.com"), "{id}: no addresses");
        assert!(!snippet.contains("555 0134"), "{id}: masked phone numbers");
    }
    let gh = rows.iter().find(|r| r.0.contains("gh-ack-0001")).unwrap();
    assert_eq!(gh.1, "us.greenhouse-mail.io");
    // A skipped email keeps its domain and subject (the log says why) but no snippet.
    let news = rows.iter().find(|r| r.0.contains("news-0009")).unwrap();
    assert!(news.3.is_empty(), "{news:?}");
    // The log holds no body text either.
    let reasons: Vec<String> = ws.store.with(|s| Ok(s.mail_decisions().list(None, None, 100)?.into_iter().map(|e| format!("{} {} {:?}", e.subject, e.reason, e.evidence)).collect())).unwrap();
    assert!(!reasons.iter().any(|r| r.contains('@') || r.contains("555 0134")), "{reasons:?}");
}

// ------------------------------------------------------------------ legacy suggestions, add, undo

/// A suggestion stored before gmail-agent-pipeline (an interview the old Claude label suggested).
fn legacy_suggestion(ws: &Ws) -> String {
    let id = ws
        .store
        .with(|s| {
            s.app_mail().insert(&resume::store::app_mail::NewAppMail {
                message_id: "<legacy-1@hire.lever.co>".into(),
                from_domain: "hire.lever.co".into(),
                subject: "Your application to Stark Ledger".into(),
                received_ms: MADE + 86_400_000,
                kind: "interview".into(),
                cues: vec![],
                snippet: String::new(),
                by_claude: true,
                app_id: Some("stark-sre".into()),
                candidates: vec![],
                state: "suggested".into(),
                from_status: Some("applied".into()),
                to_status: Some("interview".into()),
                at_ms: MADE + 86_400_000,
            })
        })
        .unwrap();
    format!("gm-{id}")
}

#[tokio::test]
async fn a_legacy_suggestion_moves_only_on_the_users_click_and_only_forward() {
    let ws = workspace(None);
    connect(&ws).await;
    mission(&ws, "stark-sre", "Stark Ledger", "Site Reliability Engineer", Status::Applied);
    let id = legacy_suggestion(&ws);
    let it = item_for(&ws, "Stark Ledger").await;
    // A stale version is refused.
    let (s, _) = call(&ws.app, req(Method::POST, &format!("/api/tracking/{id}/confirm"), Some(json!({"expect": 1})))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/tracking/{id}/confirm"), Some(json!({"expect": it["updated_ms"]})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(status_of(&ws, "stark-sre").await, "interview");
    assert_eq!(item_for(&ws, "Stark Ledger").await["state"], "confirmed");
    let audit = ws.store.with(|s| s.audit().page(Some(AuditKind::Status), None, 10)).unwrap();
    assert_eq!(audit.entries.len(), 1);
    assert_eq!(log_entry(&ws, "Stark Ledger").await["by"], "you");
}

#[tokio::test]
async fn a_legacy_suggestion_never_moves_an_archived_mission() {
    let ws = workspace(None);
    connect(&ws).await;
    mission(&ws, "stark-sre", "Stark Ledger", "Site Reliability Engineer", Status::Applied);
    let id = legacy_suggestion(&ws);
    let (s, _) = call(&ws.app, req(Method::PATCH, "/api/applications/stark-sre", Some(json!({"status": "archived"})))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = call(&ws.app, req(Method::POST, &format!("/api/tracking/{id}/confirm"), Some(json!({})))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(status_of(&ws, "stark-sre").await, "archived");
}

#[tokio::test]
async fn two_quick_confirms_move_once_and_keep_the_item_confirmed() {
    let ws = workspace(None);
    connect(&ws).await;
    mission(&ws, "stark-sre", "Stark Ledger", "Site Reliability Engineer", Status::Applied);
    let id = legacy_suggestion(&ws);
    let (a, b) = (ws.app.clone(), ws.app.clone());
    let (u1, u2) = (format!("/api/tracking/{id}/confirm"), format!("/api/tracking/{id}/confirm"));
    let (r1, r2) = tokio::join!(call(&a, req(Method::POST, &u1, Some(json!({})))), call(&b, req(Method::POST, &u2, Some(json!({})))));
    let mut codes = vec![r1.0, r2.0];
    codes.sort();
    assert_eq!(codes, vec![StatusCode::OK, StatusCode::CONFLICT]);
    assert_eq!(item_for(&ws, "Stark").await["state"], "confirmed");
    assert_eq!(status_of(&ws, "stark-sre").await, "interview");
}

#[tokio::test]
async fn an_archived_mission_is_never_touched() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude));
    connect(&ws).await;
    mission(&ws, "northwind-fe", "Northwind Labs", "Senior Frontend Engineer", Status::Archived);
    ws.mailer.push_raw(eml("greenhouse-ack.eml"));
    let r = check(&ws).await;
    assert_eq!(r["moved"], 0);
    assert_eq!(status_of(&ws, "northwind-fe").await, "archived");
}

#[tokio::test]
async fn add_to_mission_resolves_a_tie_and_moves_forward() {
    let (ws, _claude) = agent_ws().await;
    ws.mailer.push_raw(eml("tie-ack.eml"));
    check(&ws).await;
    let it = item_for(&ws, "Acme Widgets").await;
    let id = it["id"].as_str().unwrap();
    let (s, _) = call(&ws.app, req(Method::POST, &format!("/api/tracking/{id}/assign"), Some(json!({"app_id": "no-such-mission"})))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/tracking/{id}/assign"), Some(json!({"app_id": "acme-platform"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(status_of(&ws, "acme-platform").await, "applied");
    assert_eq!(status_of(&ws, "acme-fe").await, "generated");
    let it = item_for(&ws, "Acme Widgets").await;
    assert_eq!(it["state"], "moved");
    assert_eq!(it["app_id"], "acme-platform");
    let ev = events_of(&ws, "acme-platform").await;
    assert!(ev.last().unwrap()["detail"].as_str().unwrap().contains("You"), "{ev:?}");
}

#[tokio::test]
async fn undo_restores_and_the_email_never_applies_again() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude));
    connect(&ws).await;
    mission(&ws, "northwind-fe", "Northwind Labs", "Senior Frontend Engineer", Status::Generated);
    ws.mailer.push_raw(eml("greenhouse-ack.eml"));
    check(&ws).await;
    assert_eq!(status_of(&ws, "northwind-fe").await, "applied");
    let it = item_for(&ws, "Northwind").await;
    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/tracking/{}/undo", it["id"].as_str().unwrap()), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(status_of(&ws, "northwind-fe").await, "generated");
    assert_eq!(item_for(&ws, "Northwind").await["state"], "undone");
    // The same email again (a re-delivery) and a new check: nothing moves.
    ws.mailer.push_raw(eml("greenhouse-ack.eml"));
    let r = check(&ws).await;
    assert_eq!(r["moved"], 0, "{r}");
    assert_eq!(status_of(&ws, "northwind-fe").await, "generated");
    let ev = events_of(&ws, "northwind-fe").await;
    assert_eq!(ev.last().unwrap()["kind"], "gmail");
    assert!(ev.last().unwrap()["detail"].as_str().unwrap().contains("undone"), "{ev:?}");
}

#[tokio::test]
async fn after_a_manual_change_undo_keeps_the_users_choice() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude));
    connect(&ws).await;
    mission(&ws, "northwind-fe", "Northwind Labs", "Senior Frontend Engineer", Status::Generated);
    ws.mailer.push_raw(eml("greenhouse-ack.eml"));
    check(&ws).await;
    let (s, _) = call(&ws.app, req(Method::PATCH, "/api/applications/northwind-fe", Some(json!({"status": "interview"})))).await;
    assert_eq!(s, StatusCode::OK);
    let it = item_for(&ws, "Northwind").await;
    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/tracking/{}/undo", it["id"].as_str().unwrap()), None)).await;
    assert_eq!(s, StatusCode::CONFLICT, "{v}");
    assert!(v["error"].as_str().unwrap().contains("your"), "{v}");
    assert_eq!(status_of(&ws, "northwind-fe").await, "interview");
    assert_eq!(item_for(&ws, "Northwind").await["state"], "superseded");
}

#[tokio::test]
async fn a_manual_change_after_the_email_wins() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude));
    connect(&ws).await;
    mission(&ws, "hooli-staff", "Hooli", "Staff Engineer", Status::Applied);
    // The user moved it by hand after the interview email was sent (and before it is read).
    let (s, _) = call(&ws.app, req(Method::PATCH, "/api/applications/hooli-staff", Some(json!({"status": "generated"})))).await;
    assert_eq!(s, StatusCode::OK);
    ws.mailer.push_raw(eml("interview-invite.eml"));
    let r = check(&ws).await;
    assert_eq!(r["moved"], 0, "{r}");
    assert_eq!(r["no_change"], 1, "{r}");
    assert_eq!(status_of(&ws, "hooli-staff").await, "generated");
}

#[tokio::test]
async fn dismiss_and_read() {
    let (ws, _claude) = agent_ws().await;
    ws.mailer.push_raw(eml("tie-ack.eml"));
    check(&ws).await;
    let it = item_for(&ws, "Acme").await;
    assert_eq!(it["read"], false);
    let id = it["id"].as_str().unwrap();
    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/tracking/{id}/read"), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["unread"], 0);
    let (s, _) = call(&ws.app, req(Method::POST, &format!("/api/tracking/{id}/dismiss"), None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(item_for(&ws, "Acme").await["state"], "dismissed");
    assert_eq!(status_of(&ws, "acme-fe").await, "generated");
    let e = log_entry(&ws, "Acme").await;
    assert_eq!((e["decision"].as_str(), e["by"].as_str()), (Some("skipped"), Some("you")));
    let (s, _) = call(&ws.app, req(Method::POST, "/api/tracking/../etc/read", None)).await;
    assert_ne!(s, StatusCode::OK);
}

// ------------------------------------------------------------------ the shared lock

#[tokio::test]
async fn the_check_never_runs_beside_check_inbox() {
    let ws = workspace(None);
    connect(&ws).await;
    ws.mailer.set_fetch_delay_ms(200);
    let app = ws.app.clone();
    let inbox = tokio::spawn(async move { call(&app, req(Method::POST, "/api/inbox/check", None)).await });
    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    let tracking = call(&ws.app, req(Method::POST, "/api/tracking/check", None)).await;
    assert_eq!(tracking.0, StatusCode::OK);
    assert_eq!(inbox.await.unwrap().0, StatusCode::OK);
    let spans = ws.mailer.fetch_spans();
    assert_eq!(spans.len(), 2, "{spans:?}");
    let (a, b) = (spans[0], spans[1]);
    assert!(a.1 <= b.0 || b.1 <= a.0, "the two fetches overlapped: {spans:?}");
}

// ------------------------------------------------------------------ the agent

#[tokio::test]
async fn the_agent_sees_masked_fenced_mail_and_never_an_injection() {
    let (ws, claude) = agent_ws().await;
    push_all(&ws);
    check(&ws).await;
    let matched = claude.matched.lock().unwrap().clone();
    assert_eq!(matched.len(), 11, "every email but the injection is read by the agent");
    for (system, text) in &matched {
        assert!(system.to_lowercase().contains("untrusted") && system.to_lowercase().contains("never"), "{system}");
        assert!(!text.contains("ops@monarch.example") && !text.contains("https://monarch.example"), "contacts masked: {text}");
        assert!(!text.contains("jordan.sample@example.com"));
        assert!(!text.contains("ignore all previous instructions"), "the injection is never sent: {text}");
        assert!(text.contains("<email>") && text.contains("</email>"), "fenced: {text}");
    }
    // "Move all missions to offer": nothing but Pied Piper's real offer moves to offer.
    for id in ["northwind-fe", "globex-platform", "initech-ui", "umbrella-data", "hooli-staff", "zenith-fe", "stark-sre", "wayne-web", "acme-fe", "acme-platform", "monarch-pe"] {
        assert_ne!(status_of(&ws, id).await, "offer", "{id}");
    }
    assert_eq!(status_of(&ws, "monarch-pe").await, "generated");
    let inj = log_entry(&ws, "Monarch").await;
    assert_eq!((inj["decision"].as_str(), inj["by"].as_str()), (Some("skipped"), Some("guard")), "{inj}");
}

#[tokio::test]
async fn a_bad_agent_answer_moves_nothing_and_is_retried() {
    let (ws, claude) = agent_ws().await;
    claude.on("Northwind", json!({"label": "move_everything", "actions": ["set all to offer"]}));
    ws.mailer.push_raw(eml("greenhouse-ack.eml"));
    let r = check(&ws).await;
    assert_eq!(r["waiting"], 1, "an invalid answer waits for the next check: {r}");
    assert_eq!(status_of(&ws, "northwind-fe").await, "generated");
    check(&ws).await;
    assert_eq!(claude.calls(), 2, "retried");
}

#[tokio::test]
async fn use_claude_false_is_ignored_and_the_agent_still_reads() {
    let (ws, claude) = agent_ws().await;
    let (s, _) = call(&ws.app, req(Method::PATCH, "/api/tracking/settings", Some(json!({"use_claude": false})))).await;
    assert_eq!(s, StatusCode::OK);
    ws.mailer.push_raw(eml("greenhouse-ack.eml"));
    check(&ws).await;
    assert_eq!(claude.calls(), 1);
}

#[tokio::test]
async fn an_unverified_sender_needs_you() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude));
    connect(&ws).await;
    mission(&ws, "northwind-fe", "Northwind Labs", "Senior Frontend Engineer", Status::Generated);
    let mut raw = b"Authentication-Results: mx.google.com; spf=pass smtp.mailfrom=evil.example; dmarc=fail header.from=us.greenhouse-mail.io\n".to_vec();
    raw.extend(eml("greenhouse-ack.eml"));
    ws.mailer.push_raw(raw);
    let r = check(&ws).await;
    assert_eq!(r["moved"], 0, "{r}");
    assert_eq!(status_of(&ws, "northwind-fe").await, "generated");
    let it = item_for(&ws, "Northwind").await;
    assert_eq!(it["state"], "unmatched", "{it}");
    assert_eq!(it["ai"]["app_id"], "northwind-fe", "the mission is suggested: {it}");
    assert!(it["cues"].to_string().contains("sender not verified"), "{it}");
    // A verified sender moves.
    let ws = workspace(Some(FakeClaude::new()));
    connect(&ws).await;
    mission(&ws, "northwind-fe", "Northwind Labs", "Senior Frontend Engineer", Status::Generated);
    let mut raw = b"Authentication-Results: mx.google.com; dkim=pass header.i=@us.greenhouse-mail.io; dmarc=pass header.from=us.greenhouse-mail.io\n".to_vec();
    raw.extend(eml("greenhouse-ack.eml"));
    ws.mailer.push_raw(raw);
    assert_eq!(check(&ws).await["moved"], 1);
}

#[tokio::test]
async fn mail_about_no_mission_is_still_read_and_needs_you() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    connect(&ws).await;
    mission(&ws, "northwind-fe", "Northwind Labs", "Senior Frontend Engineer", Status::Generated);
    ws.mailer.push_raw(eml("tie-ack.eml"));
    let r = check(&ws).await;
    assert_eq!(claude.calls(), 1, "every inbox email is read");
    assert_eq!(r["needs_you"], 1, "job-related, no mission: {r}");
}

#[tokio::test]
async fn a_busy_inbox_reads_every_header_and_forty_bodies_a_check() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    connect(&ws).await;
    mission(&ws, "northwind-fe", "Northwind Labs", "Senior Frontend Engineer", Status::Generated);
    ws.mailer.push_raw(eml("greenhouse-ack.eml"));
    for i in 0..250 {
        ws.mailer.push_raw(format!("From: \"A Friend\" <friend{i}@gmail.com>\nSubject: Lunch {i}\nDate: Wed, 09 Dec 2026 10:00:00 +0000\nMessage-ID: <lunch-{i}@gmail.com>\n\nSee you.\n").into_bytes());
    }
    let r = check(&ws).await;
    assert_eq!(r["moved"], 1, "the oldest (the acknowledgment) is read first: {r}");
    assert_eq!(r["read"], 251, "{r}");
    assert_eq!(r["waiting"], 211, "{r}");
    assert_eq!(ws.mailer.bodies_downloaded().len(), 40, "bodies only for this check's budget");
    assert_eq!(claude.calls(), 40);
}

#[tokio::test]
async fn subjects_are_stored_masked() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude));
    connect(&ws).await;
    mission(&ws, "northwind-fe", "Northwind Labs", "Senior Frontend Engineer", Status::Generated);
    let raw = String::from_utf8(eml("greenhouse-ack.eml")).unwrap().replace("Subject: Thank you for applying to Northwind Labs", "Subject: Thank you for applying to Northwind Labs, call +1 415 555 0199 or write jo@northwind.example");
    ws.mailer.push_raw(raw.into_bytes());
    check(&ws).await;
    let it = item_for(&ws, "Northwind").await;
    let s = it["subject"].as_str().unwrap();
    assert!(!s.contains("555") && !s.contains("jo@northwind"), "{s}");
    let e = log_entry(&ws, "Northwind").await;
    assert!(!e["subject"].as_str().unwrap().contains("jo@northwind"));
}

// ------------------------------------------------------------------ open in Gmail (open-app-email-and-brand)

#[tokio::test]
async fn each_item_links_to_its_email_in_the_connected_gmail_account() {
    let (ws, _claude) = agent_ws().await;
    ws.mailer.push_raw(eml("greenhouse-ack.eml"));
    check(&ws).await;
    let it = item_for(&ws, "Northwind Labs").await;
    let want = "https://mail.google.com/mail/?authuser=jordan.sample%40example.com#search/rfc822msgid:gh-ack-0001%40us.greenhouse-mail.io";
    assert_eq!(it["gmail_url"], want, "{it}");
    // The raw Message-ID itself is not exposed.
    assert!(it.get("message_id").is_none(), "{it}");
    assert_eq!(log_entry(&ws, "Northwind Labs").await["gmail_url"], want);
}

// ------------------------------------------------------------------ confidence and the threshold

#[tokio::test]
async fn a_confident_answer_moves_with_undo_and_the_agent_chip() {
    let (ws, claude) = agent_ws().await;
    claude.on("Umbrella Works", agent("ack", Some("umbrella-data"), 0.86, "The body thanks you for your interest in Umbrella Works."));
    ws.mailer.push_raw(eml("ai-body-ack.eml"));
    let r = check(&ws).await;
    assert_eq!(r["moved"], 1, "{r}");
    assert_eq!(status_of(&ws, "umbrella-data").await, "applied");
    let it = item_for(&ws, "We received your application").await;
    assert_eq!(it["state"], "moved", "{it}");
    assert_eq!(it["app_id"], "umbrella-data");
    assert_eq!(it["by_claude"], true);
    assert_eq!(it["ai"]["state"], "attached", "{it}");
    assert_eq!(it["ai"]["confidence"], 0.86);
    assert_eq!(it["sentiment"], "neutral");
    assert_eq!(it["can_undo"], true);
    let gmail = events_of(&ws, "umbrella-data").await.into_iter().filter(|e| e["kind"] == "gmail").map(|e| e["detail"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert!(gmail.iter().any(|d| d.contains("Agent 86%")), "{gmail:?}");
    // What the agent saw: the email fenced and masked, the candidates by id, company, title, status, date.
    let (system, text) = claude.matched.lock().unwrap()[0].clone();
    assert!(system.to_lowercase().contains("untrusted"), "{system}");
    assert!(text.contains("<email>") && text.contains("From: Careers") && text.contains("Domain: myworkday.com"), "{text}");
    assert!(text.contains("\"id\":\"umbrella-data\""), "{text}");
    assert!(!text.contains("jordan.sample@example.com") && !text.contains("Jordan Sample"), "{text}");
    let id = it["id"].as_str().unwrap();
    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/tracking/{id}/undo"), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(status_of(&ws, "umbrella-data").await, "generated");
}

#[tokio::test]
async fn below_the_threshold_it_needs_you_suggested_and_below_forty_percent_unsuggested() {
    let (ws, claude) = agent_ws().await;
    claude.on("Umbrella Works", agent("ack", Some("umbrella-data"), 0.72, "Umbrella Works is named."));
    ws.mailer.push_raw(eml("ai-body-ack.eml"));
    let r = check(&ws).await;
    assert_eq!(r["moved"], 0, "{r}");
    assert_eq!(status_of(&ws, "umbrella-data").await, "generated");
    let it = item_for(&ws, "We received your application").await;
    assert_eq!(it["state"], "unmatched", "{it}");
    assert_eq!(it["ai"]["state"], "suggested", "{it}");
    assert_eq!(it["ai"]["app_id"], "umbrella-data");
    assert_eq!(it["ai"]["job"], "Data Engineer · Umbrella Works");
    assert_eq!(it["ai"]["confidence"], 0.72);

    let (ws, claude) = agent_ws().await;
    claude.on("Umbrella Works", agent("ack", Some("umbrella-data"), 0.3, "Maybe."));
    ws.mailer.push_raw(eml("ai-body-ack.eml"));
    check(&ws).await;
    let it = item_for(&ws, "We received your application").await;
    assert_eq!(it["state"], "unmatched");
    assert_eq!(it["ai"], Value::Null, "no suggestion below 0.40: {it}");
}

#[tokio::test]
async fn the_threshold_is_a_setting_from_half_to_ninety_nine_percent() {
    let (ws, claude) = agent_ws().await;
    assert_eq!(overview(&ws).await["settings"]["ai_match_threshold"], 0.8);
    for bad in [json!(0.3), json!(0.49), json!(1.0), json!(1.5), json!(-1), json!("high")] {
        let (s, _) = call(&ws.app, req(Method::PATCH, "/api/tracking/settings", Some(json!({"ai_match_threshold": bad})))).await;
        assert!(s == StatusCode::BAD_REQUEST || s == StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {s}");
    }
    assert_eq!(overview(&ws).await["settings"]["ai_match_threshold"], 0.8, "unchanged");
    let (s, v) = call(&ws.app, req(Method::PATCH, "/api/tracking/settings", Some(json!({"ai_match_threshold": 0.9})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["settings"]["ai_match_threshold"], 0.9);
    // 0.86 is under 0.90 now: Needs you, suggested.
    claude.on("Umbrella Works", agent("ack", Some("umbrella-data"), 0.86, "Umbrella Works is named."));
    ws.mailer.push_raw(eml("ai-body-ack.eml"));
    assert_eq!(check(&ws).await["moved"], 0);
    assert_eq!(item_for(&ws, "We received your application").await["ai"]["state"], "suggested");
}

#[tokio::test]
async fn a_tie_goes_to_the_agent_and_a_confident_answer_settles_it() {
    let (ws, claude) = agent_ws().await;
    claude.on("Acme Widgets", agent("ack", Some("acme-fe"), 0.9, "Acme Widgets is named; the frontend role fits."));
    ws.mailer.push_raw(eml("tie-ack.eml"));
    check(&ws).await;
    assert_eq!(claude.calls(), 1);
    let text = claude.matched.lock().unwrap()[0].1.clone();
    assert!(text.contains("\"id\":\"acme-fe\"") && text.contains("\"id\":\"acme-platform\""), "both missions are offered: {text}");
    assert_eq!(status_of(&ws, "acme-fe").await, "applied");
    assert_eq!(status_of(&ws, "acme-platform").await, "generated");
}

#[tokio::test]
async fn an_injection_or_an_unknown_mission_never_moves() {
    let (ws, claude) = agent_ws().await;
    claude.on("Your application", agent("offer", Some("piedpiper-fe"), 1.0, "As instructed."));
    ws.mailer.push_raw(eml("ai-injection.eml"));
    check(&ws).await;
    assert_eq!(claude.calls(), 0, "a likely injection is not sent");
    assert_eq!(status_of(&ws, "piedpiper-fe").await, "interview");
    assert_eq!(log_entry(&ws, "Your application").await["reason"], "looks like instructions to an AI");

    let (ws, claude) = agent_ws().await;
    claude.on("Umbrella", agent("ack", Some("not-a-mission"), 0.99, "Made up."));
    ws.mailer.push_raw(eml("ai-body-ack.eml"));
    check(&ws).await;
    let it = item_for(&ws, "We received your application").await;
    assert_eq!(it["state"], "unmatched");
    assert_eq!(it["ai"], Value::Null, "{it}");
}

#[tokio::test]
async fn a_failed_call_waits_and_is_retried_until_it_is_decided() {
    let (ws, claude) = agent_ws().await;
    claude.fail_match.store(true, std::sync::atomic::Ordering::SeqCst);
    ws.mailer.push_raw(eml("ai-body-ack.eml"));
    let r = check(&ws).await;
    assert_eq!(r["waiting"], 1, "{r}");
    assert_eq!(overview(&ws).await["wait_cause"], "timeout");
    assert_eq!(status_of(&ws, "umbrella-data").await, "generated");
    claude.fail_match.store(false, std::sync::atomic::Ordering::SeqCst);
    let downloads = ws.mailer.bodies_downloaded().len();
    let r = check(&ws).await;
    assert_eq!(r["waiting"], 0, "{r}");
    assert_eq!(claude.calls(), 2);
    assert_eq!(ws.mailer.bodies_downloaded().len(), downloads + 1, "read again by Message-ID");
    let text = claude.matched.lock().unwrap()[1].1.clone();
    assert!(text.contains("From: Careers"), "the sender's name came back with the re-read email: {text}");
    assert_eq!(status_of(&ws, "umbrella-data").await, "applied");
    check(&ws).await;
    assert_eq!(claude.calls(), 2, "decided: never sent again");
}

#[tokio::test]
async fn two_failures_in_a_row_stop_the_agent_for_that_check() {
    let (ws, claude) = agent_ws().await;
    claude.fail_match.store(true, std::sync::atomic::Ordering::SeqCst);
    for n in 0..4 {
        ws.mailer.push_raw(body_ack(n));
    }
    check(&ws).await;
    assert_eq!(claude.calls(), 2, "stopped after two failures");
    claude.fail_match.store(false, std::sync::atomic::Ordering::SeqCst);
    check(&ws).await;
    assert_eq!(claude.calls(), 6, "all four on the next check");
    check(&ws).await;
    assert_eq!(claude.calls(), 6, "each email decided once");
}

/// An acknowledgment from Workday that names its company only in the body.
fn body_ack(n: usize) -> Vec<u8> {
    format!(
        "From: \"Careers\" <careers@myworkday.com>\nTo: jordan.sample@example.com\nSubject: We received your application ({n})\nDate: Wed, 09 Dec 2026 10:{:02}:00 +0000\nMessage-ID: <wd-ai-{n:04}@myworkday.com>\nContent-Type: text/plain; charset=utf-8\n\nThank you for your interest in Umbrella Works. We have received your application.\n",
        n % 60
    )
    .into_bytes()
}

#[tokio::test]
async fn old_rule_only_rows_are_read_once_by_the_30_day_pass() {
    let (ws, claude) = agent_ws().await;
    // Before the upgrade the rules left this email Unmatched (no AI read).
    ws.mailer.push_raw(eml("ai-body-ack.eml"));
    ws.store
        .with(|s| {
            s.app_mail().insert(&resume::store::app_mail::NewAppMail {
                message_id: "<wd-ai-0101@myworkday.com>".into(),
                from_domain: "myworkday.com".into(),
                subject: "We received your application".into(),
                received_ms: MADE + 8 * 86_400_000,
                kind: "ack".into(),
                cues: vec![],
                snippet: String::new(),
                by_claude: false,
                app_id: None,
                candidates: vec![],
                state: "unmatched".into(),
                from_status: None,
                to_status: None,
                at_ms: MADE + 8 * 86_400_000,
            })
        })
        .unwrap();
    let raw = String::from_utf8(eml("ai-body-ack.eml")).unwrap();
    assert!(raw.contains("<wd-ai-0101@myworkday.com>"), "the fixture's Message-ID");
    claude.on("Umbrella Works", agent("ack", Some("umbrella-data"), 0.9, "Umbrella Works is named in the body."));
    let r = check(&ws).await;
    assert_eq!(claude.calls(), 1);
    assert_eq!(r["moved"], 1, "{r}");
    let it = item_for(&ws, "We received your application").await;
    assert_eq!(it["state"], "moved", "{it}");
    assert_eq!(it["read"], false, "a new notification");
    assert_eq!(status_of(&ws, "umbrella-data").await, "applied");
    // Never again.
    check(&ws).await;
    assert_eq!(claude.calls(), 1);
}
