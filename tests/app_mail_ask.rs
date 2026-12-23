//! gmail-ack-flow's "Needs you" on the agent path (gmail-agent-pipeline), over HTTP with the fake
//! mailer's raw inbox and a scripted agent: what nothing settles needs the user (with the agent's
//! reason, suggestion and the names the email gives), Add to mission with a label (rejections and
//! offers move at once) and Undo back to Needs you, Not a job email; learned sender aliases as
//! hints only. Every company, person and address is FICTIONAL.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::{Provider, Purpose};
use resume::editor_api::EditorConfig;
use resume::engine::{Paths, Report, Source};
use resume::mail::{FakeMailer, MemorySecrets};
use resume::server::{router, AppConfig, AppState, OutreachConfig};
use resume::store::SharedStore;
use resume::tracker::{Application, Event, Status};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

/// 1 Dec 2026: the missions are made before every email (8-10 Dec 2026).
const MADE: u64 = 1_796_083_200_000;

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    store: SharedStore,
    mailer: Arc<FakeMailer>,
}

/// One agent read per email (`Purpose::MailAgent`): scripted by a needle in the prompt, else not
/// job-related; or a failure.
struct FakeClaude {
    script: Mutex<Vec<(String, Value)>>,
    prompts: Mutex<Vec<String>>,
    fail: AtomicBool,
}

impl FakeClaude {
    fn new() -> Arc<Self> {
        Arc::new(FakeClaude { script: Mutex::new(vec![]), prompts: Mutex::new(vec![]), fail: AtomicBool::new(false) })
    }
    fn on(&self, needle: &str, answer: Value) {
        self.script.lock().unwrap().push((needle.into(), answer));
    }
    fn calls(&self) -> usize {
        self.prompts.lock().unwrap().len()
    }
}

impl Provider for FakeClaude {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        assert_eq!(req.purpose, Purpose::MailAgent, "one agent read per email");
        let text = req.messages.iter().map(|m| m.content.clone()).collect::<Vec<_>>().join("\n");
        self.prompts.lock().unwrap().push(text.clone());
        if self.fail.load(Ordering::SeqCst) {
            anyhow::bail!("Claude timed out");
        }
        let hit = self.script.lock().unwrap().iter().find(|(n, _)| text.contains(n.as_str())).map(|(_, v)| v.clone());
        Ok(hit.unwrap_or_else(|| json!({"job_related": false, "label": "none", "sentiment": "neutral", "mission_id": null, "confidence": 0.0, "reason": "Not about a job application.", "company": null, "title": null})))
    }
}

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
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
    Ws { _dir: dir, app: router(state), store, mailer }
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

impl Ws {
    async fn call(&self, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        let res = self.app.clone().oneshot(req(method, uri, body)).await.unwrap();
        let s = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn connect(&self) {
        let (s, v) = self.call(Method::PUT, "/api/mail/account", Some(json!({"email": "jordan.sample@example.com", "from_name": "Jordan Sample", "app_password": "abcd efgh ijkl mnop"}))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }

    async fn ai_switch(&self, on: bool) {
        let (s, v) = self.call(Method::PUT, "/api/ai/provider", Some(json!({"provider": if on { "api" } else { "off" }}))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }

    fn mission(&self, id: &str, company: &str, title: &str, status: Status) {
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
            report: Report { source: Some(Source { url: String::new(), strategy: "test".into(), title: Some(title.into()), company: Some(company.into()), quality: 1.0, checks: vec![] }), ..Default::default() },
            events,
            company: None,
            company_by: None,
            company_ai: false,
            role: None,
            role_by: None,
            role_ai: false,
        };
        self.store.with(|s| s.applications().upsert(&a)).unwrap();
    }

    fn missions(&self) {
        self.mission("spe-platform", "SPE", "Platform Engineer", Status::Generated);
        self.mission("initech-ui", "Initech", "UI Engineer", Status::Generated);
        self.mission("hooli-staff", "Hooli", "Staff Engineer", Status::Applied);
    }

    async fn check(&self) -> Value {
        let (s, v) = self.call(Method::POST, "/api/tracking/check", None).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        v
    }

    async fn overview(&self) -> Value {
        let (s, v) = self.call(Method::GET, "/api/tracking", None).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        v
    }

    async fn item(&self, subject_part: &str) -> Value {
        let v = self.overview().await;
        v["items"].as_array().unwrap().iter().find(|i| i["subject"].as_str().unwrap_or_default().contains(subject_part)).cloned().unwrap_or_else(|| panic!("no item for {subject_part}: {v}"))
    }

    async fn status(&self, id: &str) -> String {
        let (s, v) = self.call(Method::GET, &format!("/api/applications/{id}"), None).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        v["status"].as_str().unwrap().to_string()
    }

    async fn gmail_events(&self, id: &str) -> Vec<String> {
        let (_, v) = self.call(Method::GET, &format!("/api/applications/{id}"), None).await;
        v["events"].as_array().unwrap().iter().filter(|e| e["kind"] == "gmail").map(|e| e["detail"].as_str().unwrap().to_string()).collect()
    }
}

fn raw(from: &str, subject: &str, id: &str, body: &str) -> Vec<u8> {
    format!("From: {from}\nTo: jordan.sample@example.com\nSubject: {subject}\nDate: Wed, 09 Dec 2026 10:00:00 +0000\nMessage-ID: <{id}>\nContent-Type: text/plain; charset=utf-8\n\n{body}\n").into_bytes()
}

/// An Oracle (Taleo-style) confirmation the rules call "other": no ack phrase, no company in the
/// subject or the sender's name.
fn oracle() -> Vec<u8> {
    raw(
        "\"Careers\" <no-reply@hcm.oraclecloud.com>",
        "Submission confirmation",
        "oracle-0001@hcm.oraclecloud.com",
        "Hello Jordan,\n\nWe confirm receipt of your submission to Silver Pine Energy.\n\nTalent Acquisition",
    )
}

/// An iCIMS product digest: not about any application.
fn digest(n: usize) -> Vec<u8> {
    raw("\"iCIMS\" <news@icims.com>", &format!("Your talent community digest {n}"), &format!("icims-digest-{n:04}@icims.com"), "Five tips for writing a better profile headline this month.")
}

fn ai(id: Option<&str>, kind: &str, confidence: f64, reason: &str) -> Value {
    let label = if kind == "other" { "none" } else { kind };
    json!({ "job_related": true, "label": label, "sentiment": "neutral", "mission_id": id, "confidence": confidence, "reason": reason, "company": null, "title": null })
}

fn named(id: Option<&str>, kind: &str, confidence: f64, reason: &str, company: &str, title: &str) -> Value {
    let mut v = ai(id, kind, confidence, reason);
    v["company"] = json!(company);
    v["title"] = json!(title);
    v
}

// ------------------------------------------------------------------ one agent read

#[tokio::test]
async fn a_confirmation_with_no_phrase_cue_is_read_and_a_confident_ack_moves_with_undo() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    ws.connect().await;
    ws.missions();
    claude.on("We confirm receipt", ai(Some("spe-platform"), "ack", 0.9, "A submission confirmation from Silver Pine Energy (SPE)."));
    ws.mailer.push_raw(oracle());
    let r = ws.check().await;
    assert_eq!(claude.calls(), 1);
    assert_eq!(r["moved"], 1, "{r}");
    assert_eq!(ws.status("spe-platform").await, "applied");
    let it = ws.item("Submission confirmation").await;
    assert_eq!(it["state"], "moved", "{it}");
    assert_eq!(it["kind"], "ack");
    assert_eq!(it["can_undo"], true);
    assert!(ws.gmail_events("spe-platform").await.iter().any(|d| d.contains("Agent 90%")), "the move says the agent decided");
}

#[tokio::test]
async fn not_job_related_is_skipped_with_its_reason_and_never_asked() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    ws.connect().await;
    ws.missions();
    ws.mailer.push_raw(digest(1));
    let r = ws.check().await;
    assert_eq!(claude.calls(), 1);
    assert_eq!(r["needs_you"], 0, "{r}");
    let v = ws.overview().await;
    assert!(v["items"].as_array().unwrap().is_empty(), "not listed as needing you: {v}");
    let skipped = v["skipped"].as_array().expect("the skipped list");
    assert_eq!(skipped.len(), 1, "{v}");
    assert_eq!(skipped[0]["subject"], "Your talent community digest 1");
    assert_eq!(skipped[0]["ai_reason"], "Not about a job application.");
    assert!(skipped[0]["snippet"].is_null(), "no snippet for a skipped email");
    assert_eq!(v["unread"], 0);
}

#[tokio::test]
async fn under_the_threshold_it_needs_you_and_a_failure_waits() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    ws.connect().await;
    ws.missions();
    claude.on("We confirm receipt", named(Some("spe-platform"), "ack", 0.6, "Looks like a confirmation, but which SPE role?", "Silver Pine Energy", ""));
    ws.mailer.push_raw(oracle());
    let r = ws.check().await;
    assert_eq!(r["moved"], 0, "{r}");
    assert_eq!(ws.status("spe-platform").await, "generated");
    let it = ws.item("Submission confirmation").await;
    assert_eq!(it["state"], "unmatched", "{it}");
    assert_eq!(it["needs_you"], true);
    assert_eq!(it["ai"]["state"], "suggested");
    assert_eq!(it["ai"]["app_id"], "spe-platform");
    assert_eq!(it["ai"]["reason"], "Looks like a confirmation, but which SPE role?");
    assert_eq!(it["ai_company"], "Silver Pine Energy", "named in the email");
    assert!(it["new_mission"].is_null(), "no role named: no New mission");
    assert_eq!(it["read"], false, "a notification");

    // A failure: the email waits for the agent (never silently skipped) and is sent again.
    let claude = FakeClaude::new();
    claude.fail.store(true, Ordering::SeqCst);
    let ws = workspace(Some(claude.clone()));
    ws.connect().await;
    ws.missions();
    ws.mailer.push_raw(oracle());
    let r = ws.check().await;
    assert_eq!(r["waiting"], 1, "{r}");
    claude.fail.store(false, Ordering::SeqCst);
    claude.on("We confirm receipt", ai(Some("spe-platform"), "ack", 0.6, "Which SPE role?"));
    ws.check().await;
    assert_eq!(claude.calls(), 2, "retried on the next check");
    assert_eq!(ws.item("Submission confirmation").await["needs_you"], true);
}

#[tokio::test]
async fn a_role_and_company_named_in_the_email_offer_new_mission() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    ws.connect().await;
    ws.missions();
    claude.on("Data Engineer opening", named(None, "ack", 0.0, "A confirmation from Globex, which has no mission.", "Globex", "Data Engineer"));
    ws.mailer.push_raw(raw("\"Careers\" <no-reply@jobs.icims.com>", "Submission confirmation", "icims-0001@jobs.icims.com", "We confirm receipt of your submission to Globex for the Data Engineer opening."));
    ws.check().await;
    let it = ws.item("Submission confirmation").await;
    assert_eq!(it["state"], "unmatched", "{it}");
    assert_eq!(it["new_mission"], "Data Engineer · Globex");
}

#[tokio::test]
async fn with_ai_off_mail_waits_and_is_never_decided_by_rules() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    ws.connect().await;
    ws.missions();
    ws.ai_switch(false).await;
    ws.mailer.push_raw(oracle());
    let r = ws.check().await;
    assert_eq!(claude.calls(), 0);
    assert_eq!(r["waiting"], 1, "{r}");
    let v = ws.overview().await;
    assert!(v["items"].as_array().unwrap().is_empty(), "{v}");
    assert_eq!(ws.status("spe-platform").await, "generated");
}

// ------------------------------------------------------------------ answering Needs you

async fn needs_you(ws: &Ws, claude: &FakeClaude) -> String {
    claude.on("We confirm receipt", ai(Some("spe-platform"), "ack", 0.6, "Which SPE role?"));
    ws.mailer.push_raw(oracle());
    ws.check().await;
    let it = ws.item("Submission confirmation").await;
    assert_eq!(it["state"], "unmatched", "{it}");
    it["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn add_to_mission_as_a_confirmation_moves_and_undo_puts_it_back_to_needs_you() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    ws.connect().await;
    ws.missions();
    let id = needs_you(&ws, &claude).await;
    let (s, v) = ws.call(Method::POST, &format!("/api/tracking/{id}/assign"), Some(json!({"app_id": "spe-platform", "kind": "ack"}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["item"]["state"], "moved", "{v}");
    assert_eq!(v["item"]["kind"], "ack");
    assert_eq!(v["item"]["can_undo"], true);
    assert_eq!(ws.status("spe-platform").await, "applied");
    // Oracle's shared hcm host writes for many companies: no alias is kept.
    assert!(ws.store.with(|s| s.app_mail().aliases_for("hcm.oraclecloud.com")).unwrap().is_empty());
    // Undo: the mission back to generated, the email back to Needs you.
    let (s, v) = ws.call(Method::POST, &format!("/api/tracking/{id}/undo"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(ws.status("spe-platform").await, "generated");
    assert_eq!(v["item"]["state"], "unmatched", "{v}");
    assert!(v["item"]["app_id"].is_null());
    assert_eq!(v["item"]["needs_you"], true);
}

#[tokio::test]
async fn add_a_rejection_moves_at_once_and_just_info_moves_nothing() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    ws.connect().await;
    ws.missions();
    let id = needs_you(&ws, &claude).await;
    let (s, v) = ws.call(Method::POST, &format!("/api/tracking/{id}/assign"), Some(json!({"app_id": "hooli-staff", "kind": "rejection"}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["item"]["state"], "moved", "a rejection moves at once: {v}");
    assert_eq!(v["item"]["to_status"], "rejected");
    assert_eq!(ws.status("hooli-staff").await, "rejected");
    // Undo: the mission back to applied, the email back to Needs you.
    let (s, v) = ws.call(Method::POST, &format!("/api/tracking/{id}/undo"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["item"]["state"], "unmatched");
    assert_eq!(ws.status("hooli-staff").await, "applied");
    // Just info.
    let (s, v) = ws.call(Method::POST, &format!("/api/tracking/{id}/assign"), Some(json!({"app_id": "initech-ui", "kind": "other"}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["item"]["state"], "info", "{v}");
    assert_eq!(ws.status("initech-ui").await, "generated");
    // A label that does not exist is refused.
    let (s, v) = ws.call(Method::POST, &format!("/api/tracking/{id}/undo"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, _) = ws.call(Method::POST, &format!("/api/tracking/{id}/assign"), Some(json!({"app_id": "initech-ui", "kind": "accept_all"}))).await;
    assert!(s.is_client_error());
}

#[tokio::test]
async fn not_a_job_email_skips_it() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    ws.connect().await;
    ws.missions();
    let id = needs_you(&ws, &claude).await;
    let (s, v) = ws.call(Method::POST, &format!("/api/tracking/{id}/not-job"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let o = ws.overview().await;
    assert!(o["items"].as_array().unwrap().is_empty(), "{o}");
    assert_eq!(o["skipped"].as_array().unwrap().len(), 1, "{o}");
    assert_eq!(o["unread"], 0);
    let (s, _) = ws.call(Method::POST, "/api/tracking/gm-999/not-job", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

// ------------------------------------------------------------------ aliases are hints

#[tokio::test]
async fn a_tenant_alias_is_a_hint_for_the_same_sender_next_time() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    ws.connect().await;
    ws.missions();
    // An acknowledgment from SPE's Workday tenant that never names SPE: it needs the user.
    claude.on("wd-first", ai(None, "ack", 0.0, "Which mission?"));
    ws.mailer.push_raw(raw("\"Careers\" <no-reply@spe.wd5.myworkdayjobs.com>", "Application received wd-first", "wd-1@spe.wd5.myworkdayjobs.com", "Thank you for applying. We have received your application."));
    ws.check().await;
    let it = ws.item("Application received").await;
    assert_eq!(it["state"], "unmatched", "{it}");
    let id = it["id"].as_str().unwrap();
    // The user adds it as just info: the mission stays, the choice is remembered.
    let (s, v) = ws.call(Method::POST, &format!("/api/tracking/{id}/assign"), Some(json!({"app_id": "spe-platform", "kind": "other"}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(ws.status("spe-platform").await, "generated");
    assert_eq!(ws.store.with(|s| s.app_mail().aliases_for("spe.wd5.myworkdayjobs.com")).unwrap().len(), 1);
    // The next email from that tenant: the agent is told the past choice, and decides.
    claude.on("wd-second", ai(Some("spe-platform"), "ack", 0.9, "Mail from this tenant was about SPE before."));
    ws.mailer.push_raw(raw("\"Careers\" <no-reply@spe.wd5.myworkdayjobs.com>", "Thanks for applying wd-second", "wd-2@spe.wd5.myworkdayjobs.com", "Thank you for applying. We have received your application."));
    ws.check().await;
    let p = claude.prompts.lock().unwrap().last().unwrap().clone();
    assert!(p.contains("<hints>") && p.contains("spe-platform"), "{p}");
    // The agent decided (the sender's tenant names SPE, so the answer is grounded): it moves.
    assert_eq!(ws.status("spe-platform").await, "applied");
    // An unsure agent with the same hint moves nothing: the alias alone never decides.
    ws.mission("spe-platform", "SPE", "Platform Engineer", Status::Generated);
    claude.on("wd-third", ai(None, "ack", 0.0, "Unsure."));
    ws.mailer.push_raw(raw("\"Careers\" <no-reply@spe.wd5.myworkdayjobs.com>", "Update wd-third", "wd-3@spe.wd5.myworkdayjobs.com", "Thank you for applying."));
    ws.check().await;
    assert_eq!(ws.status("spe-platform").await, "generated");
    assert_eq!(ws.item("wd-third").await["needs_you"], true);
}

#[tokio::test]
async fn a_shared_domain_is_never_an_alias_nor_a_hint() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    ws.connect().await;
    ws.missions();
    claude.on("receipt", ai(None, "ack", 0.0, "A confirmation, but no mission is named."));
    let first = raw("\"Careers\" <no-reply@us.greenhouse-mail.io>", "Application update", "gh-a@us.greenhouse-mail.io", "We confirm receipt of your submission.");
    ws.mailer.push_raw(first);
    ws.check().await;
    let it = ws.item("Application update").await;
    assert_eq!(it["state"], "unmatched", "a confirmation with no mission: it needs you: {it}");
    let id = it["id"].as_str().unwrap();
    let (s, v) = ws.call(Method::POST, &format!("/api/tracking/{id}/assign"), Some(json!({"app_id": "initech-ui", "kind": "other"}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let before = claude.calls();
    ws.mailer.push_raw(raw("\"Careers\" <no-reply@us.greenhouse-mail.io>", "Application update", "gh-b@us.greenhouse-mail.io", "We confirm receipt of your submission."));
    ws.check().await;
    assert_eq!(claude.calls(), before + 1, "the agent reads it");
    let p = claude.prompts.lock().unwrap().last().unwrap().clone();
    // review 5: a shared ATS host is many companies: no alias is kept and no hint is sent.
    assert!(!p.contains("<hints>"), "no hint from a shared host: {p}");
    assert!(ws.store.with(|s| s.app_mail().aliases_for("us.greenhouse-mail.io")).unwrap().is_empty());
    assert!(!p.contains("jordan.sample@example.com"));
}

#[tokio::test]
async fn a_job_board_is_never_an_alias_and_never_moves_a_mission() {
    // review 1: the user tied a hirist.tech email to one of two Acme roles; a later Acme email from
    // the same board (many companies write through it) must not move that role on its own.
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    ws.connect().await;
    ws.missions();
    ws.mission("acme-fe", "Acme Widgets", "Frontend Engineer", Status::Generated);
    ws.mission("acme-platform", "Acme Widgets", "Platform Engineer", Status::Generated);
    claude.on("review it soon", ai(Some("acme-fe"), "ack", 0.6, "Acme Widgets, but which role?"));
    ws.mailer.push_raw(raw("\"Hirist\" <jobs@hirist.tech>", "Your application to Acme Widgets", "hirist-1@hirist.tech", "Thank you for applying. We will review it soon."));
    ws.check().await;
    let it = ws.item("Your application to Acme Widgets").await;
    assert_eq!(it["state"], "unmatched", "a tie: {it}");
    let (s, v) = ws.call(Method::POST, &format!("/api/tracking/{}/assign", it["id"].as_str().unwrap()), Some(json!({"app_id": "acme-fe", "kind": "other"}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(ws.store.with(|s| s.app_mail().aliases_for("hirist.tech")).unwrap().is_empty(), "no alias for a job board");
    claude.on("has been received", ai(Some("acme-fe"), "ack", 0.6, "Acme Widgets, but which role?"));
    ws.mailer.push_raw(raw("\"Hirist\" <jobs@hirist.tech>", "Acme Widgets: your application", "hirist-2@hirist.tech", "Your application to Acme Widgets has been received."));
    let r = ws.check().await;
    assert_eq!(r["moved"], 0, "{r}");
    assert_eq!(ws.status("acme-fe").await, "generated");
    assert_eq!(ws.item("Acme Widgets: your application").await["state"], "unmatched");
}

#[tokio::test]
async fn undo_of_an_add_forgets_the_alias() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    ws.connect().await;
    ws.missions();
    claude.on("We have received", ai(None, "ack", 0.0, "Which mission?"));
    ws.mailer.push_raw(raw("\"Careers\" <no-reply@spe.wd5.myworkdayjobs.com>", "Application received", "wd-1@spe.wd5.myworkdayjobs.com", "Thank you for applying. We have received your application."));
    ws.check().await;
    let id = ws.item("Application received").await["id"].as_str().unwrap().to_string();
    let (s, v) = ws.call(Method::POST, &format!("/api/tracking/{id}/assign"), Some(json!({"app_id": "spe-platform", "kind": "ack"}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(ws.status("spe-platform").await, "applied");
    assert_eq!(ws.store.with(|s| s.app_mail().aliases_for("spe.wd5.myworkdayjobs.com")).unwrap().len(), 1);
    let (s, v) = ws.call(Method::POST, &format!("/api/tracking/{id}/undo"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(ws.status("spe-platform").await, "generated");
    assert!(ws.store.with(|s| s.app_mail().aliases_for("spe.wd5.myworkdayjobs.com")).unwrap().is_empty(), "the alias is forgotten");
}

#[tokio::test]
async fn not_a_job_email_survives_the_30_day_agent_read() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()));
    ws.connect().await;
    ws.missions();
    claude.on("We have received", ai(None, "ack", 0.0, "Which mission?"));
    ws.mailer.push_raw(raw("\"Careers\" <no-reply@spe.wd5.myworkdayjobs.com>", "Application received", "wd-1@spe.wd5.myworkdayjobs.com", "Thank you for applying. We have received your application."));
    // AI off first: it waits, so the 30-day read stays open.
    ws.ai_switch(false).await;
    ws.mailer.push_raw(digest(7));
    ws.check().await;
    ws.ai_switch(true).await;
    ws.check().await;
    let id = ws.item("Application received").await["id"].as_str().unwrap().to_string();
    let (s, v) = ws.call(Method::POST, &format!("/api/tracking/{id}/not-job"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let before = claude.calls();
    let mut t: Value = ws.store.with(|s| s.settings().get("mail_tracking")).unwrap().unwrap();
    t["agent_backfill_done"] = json!(false);
    ws.store.with(|s| s.settings().set("mail_tracking", &t)).unwrap();
    ws.check().await;
    assert_eq!(claude.calls(), before, "the user's decision is never sent to the agent again");
    let o = ws.overview().await;
    assert!(o["items"].as_array().unwrap().is_empty(), "{o}");
}
