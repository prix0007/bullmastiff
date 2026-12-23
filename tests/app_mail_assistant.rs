//! The assistant and application emails (track-applications-from-gmail D11): `tracking.list`
//! reads the items without addresses, and `tracking.confirm_move` is a user-gated card for ONE
//! legacy suggested move (rows stored before gmail-agent-pipeline): red for rejected, green for
//! offer, never applied by accept, run by the user's click through `POST /api/tracking/{id}/confirm`
//! with the version the card showed. Every company and person is FICTIONAL.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::{Provider, Purpose};
use resume::engine::{Paths, Report, Source};
use resume::mail::{FakeMailer, MemorySecrets};
use resume::server::{router, AppConfig, AppState, EditorConfig, OutreachConfig, PrivacyConfig};
use resume::store::SharedStore;
use resume::tracker::{Application, Event, Status};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

const MADE: u64 = 1_796_083_200_000;

#[derive(Default)]
struct Script {
    answers: Mutex<VecDeque<Value>>,
    /// The text of every assistant request (to see what the read tool returned).
    seen: Mutex<Vec<String>>,
}

impl Provider for Script {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        // The email agent and the company fallback answer as the deterministic fake does.
        if matches!(req.purpose, Purpose::MailAgent | Purpose::MissionCompany) {
            return resume::ai::Fake.complete(req);
        }
        assert_eq!(req.purpose, Purpose::Assistant);
        self.seen.lock().unwrap().push(req.messages.iter().map(|m| m.content.clone()).collect::<Vec<_>>().join("\n"));
        Ok(self.answers.lock().unwrap().pop_front().unwrap_or_else(|| json!({ "reply": "ok", "tool_calls": [], "actions": [] })))
    }
}

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    ai: Arc<Script>,
    mailer: Arc<FakeMailer>,
    store: SharedStore,
}

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn workspace() -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::copy(fixtures().join("profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), data.join("lexicon.txt")).unwrap();
    let store = resume::store::import::open_data_dir(&data).unwrap().store;
    let cfg = AppConfig {
        store: store.clone(),
        jobs_dir: root.join("jobs"),
        out_dir: root.join("output"),
        builder: Arc::new(|_: &str, _: &resume::engine::TailorOpts, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let state = AppState::new(cfg).unwrap();
    let mut paths = Paths::new(&data.join("profile.toml"), &data.join("lexicon.txt"));
    paths.out = root.join("output");
    let ai = Arc::new(Script::default());
    state.enable_editor(EditorConfig { paths: paths.clone(), backups: data.join("profile.backups"), assistant: Some(ai.clone() as Arc<dyn Provider>), claude_bin: None }).unwrap();
    let mailer = Arc::new(FakeMailer::default());
    state.enable_outreach(OutreachConfig { paths, mailer: mailer.clone(), secrets: Arc::new(MemorySecrets::default()), polisher: None, poll_every: None }).unwrap();
    state.enable_privacy(PrivacyConfig { data_dir: data.clone(), profile: data.join("profile.toml") }).unwrap();
    Ws { _dir: dir, app: router(state), ai, mailer, store }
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

    async fn ready(&self) {
        let (s, v) = self.call(Method::PUT, "/api/mail/account", Some(json!({"email": "jordan.sample@example.com", "from_name": "Jordan Sample", "app_password": "abcd efgh ijkl mnop"}))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }

    /// A suggestion stored before gmail-agent-pipeline (the only kind `tracking.confirm_move` takes).
    fn legacy(&self, n: u32, subject: &str, kind: &str, app_id: &str, from: &str, to: &str) -> String {
        use resume::store::app_mail::NewAppMail;
        let id = self
            .store
            .with(|s| {
                s.app_mail().insert(&NewAppMail {
                    message_id: format!("<legacy-{n}@hire.lever.co>"),
                    from_domain: "hire.lever.co".into(),
                    subject: subject.into(),
                    received_ms: MADE + 86_400_000,
                    kind: kind.into(),
                    cues: vec![],
                    snippet: String::new(),
                    by_claude: false,
                    app_id: Some(app_id.into()),
                    candidates: vec![],
                    state: "suggested".into(),
                    from_status: Some(from.into()),
                    to_status: Some(to.into()),
                    at_ms: MADE + 86_400_000,
                })
            })
            .unwrap();
        format!("gm-{id}")
    }

    fn mission(&self, id: &str, company: &str, title: &str, status: Status) {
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
            events: vec![Event { at_ms: MADE, kind: "built".into(), detail: String::new() }, Event { at_ms: MADE, kind: "status".into(), detail: format!("generated -> {}", status.as_str()) }],
            company: None,
            company_by: None,
            company_ai: false,
            role: None,
            role_by: None,
            role_ai: false,
        };
        self.store.with(|s| s.applications().upsert(&a)).unwrap();
    }

    async fn check(&self, eml: &str) {
        self.mailer.push_raw(std::fs::read(fixtures().join("app-mail").join(eml)).unwrap());
        let (s, v) = self.call(Method::POST, "/api/tracking/check", None).await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }

    async fn item(&self) -> Value {
        self.call(Method::GET, "/api/tracking", None).await.1["items"][0].clone()
    }

    async fn ask(&self, actions: Vec<Value>) -> Value {
        self.ai.answers.lock().unwrap().push_back(json!({ "reply": "Here it is.", "tool_calls": [], "actions": actions }));
        let (s, v) = self.call(Method::POST, "/api/assistant", Some(json!({ "message": "Apply what Gmail suggests", "context": { "stage": "inbox" } }))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        v
    }
}

fn act(name: &str, args: Value) -> Value {
    json!({ "name": name, "args": args.to_string(), "source": { "kind": "message", "url": null }, "reason": "As you asked" })
}

#[tokio::test]
async fn a_rejection_card_is_red_gated_and_moves_only_on_the_click() {
    let ws = workspace();
    ws.ready().await;
    ws.mission("stark-sre", "Stark Ledger", "Site Reliability Engineer", Status::Applied);
    let id = ws.legacy(1, "Your application to Stark Ledger", "rejection", "stark-sre", "applied", "rejected");
    assert_eq!(ws.item().await["state"], "suggested");
    let v = ws.ask(vec![act("tracking.confirm_move", json!({ "id": id }))]).await;
    let c = &v["message"]["actions"][0];
    assert_eq!(c["kind"], "user_gated", "{c}");
    assert_eq!(c["gate"]["kind"], "confirm_move");
    assert_eq!(c["gate"]["intent"], "danger", "a rejection move is red");
    assert_eq!(c["gate"]["button"], "Move to rejected");
    assert!(c["gate"]["confirm"].as_str().unwrap().starts_with("Move Site Reliability Engineer · Stark Ledger to rejected"), "{c}");
    assert!(c["gate"]["preview"].to_string().contains("Your application to Stark Ledger"), "{c}");
    let session = v["message"]["session"].clone();
    // Accept never applies it.
    let (s, e) = ws.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": session, "ids": ["a1"] }))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(ws.call(Method::GET, "/api/applications/stark-sre", None).await.1["status"], "applied");
    // The click: gate, the Inbox endpoint with the card's version, gate-done.
    let (s, g) = ws.call(Method::POST, "/api/assistant/gate", Some(json!({ "session": session, "id": "a1" }))).await;
    assert_eq!(s, StatusCode::OK, "{g}");
    let version = g["gate"]["version"].clone();
    let (s, r) = ws.call(Method::POST, &format!("/api/tracking/{id}/confirm"), Some(json!({ "expect": version }))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (s, d) = ws.call(Method::POST, "/api/assistant/gate-done", Some(json!({ "session": session, "id": "a1" }))).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(d["actions"][0]["status"], "applied");
    assert_eq!(ws.call(Method::GET, "/api/applications/stark-sre", None).await.1["status"], "rejected");
}

#[tokio::test]
async fn an_offer_card_is_green() {
    let ws = workspace();
    ws.ready().await;
    ws.mission("piedpiper-fe", "Pied Piper", "Frontend Engineer", Status::Interview);
    let id = ws.legacy(2, "Offer: Frontend Engineer at Pied Piper", "offer", "piedpiper-fe", "interview", "offer");
    let v = ws.ask(vec![act("tracking.confirm_move", json!({ "id": id }))]).await;
    let c = &v["message"]["actions"][0];
    assert_eq!(c["gate"]["intent"], "success", "{c}");
    assert_eq!(c["gate"]["button"], "Move to offer");
}

#[tokio::test]
async fn a_card_takes_only_one_id_and_only_a_waiting_suggestion() {
    let ws = workspace();
    ws.ready().await;
    ws.mission("northwind-fe", "Northwind Labs", "Senior Frontend Engineer", Status::Generated);
    ws.mission("stark-sre", "Stark Ledger", "Site Reliability Engineer", Status::Applied);
    let sug = ws.legacy(3, "Your application to Stark Ledger", "rejection", "stark-sre", "applied", "rejected");
    ws.check("greenhouse-ack.eml").await;
    let items = ws.call(Method::GET, "/api/tracking", None).await.1["items"].as_array().unwrap().clone();
    let moved = items.iter().find(|i| i["state"] == "moved").unwrap()["id"].as_str().unwrap().to_string();
    for args in [json!({ "id": sug, "status": "offer" }), json!({ "ids": [sug] }), json!({ "id": moved })] {
        let v = ws.ask(vec![act("tracking.confirm_move", args.clone())]).await;
        let c = &v["message"]["actions"][0];
        assert_ne!(c["kind"], "user_gated", "{args}: {c}");
        assert_ne!(c["status"], "applied", "{args}");
    }
    assert_eq!(ws.call(Method::GET, "/api/applications/stark-sre", None).await.1["status"], "applied");
}

#[tokio::test]
async fn tracking_list_reads_items_without_addresses() {
    let ws = workspace();
    ws.ready().await;
    ws.mission("hooli-staff", "Hooli", "Staff Engineer", Status::Applied);
    ws.check("interview-invite.eml").await;
    ws.ai.answers.lock().unwrap().push_back(json!({ "reply": "", "tool_calls": [{ "name": "tracking.list", "args": "{}" }], "actions": [] }));
    let (s, v) = ws.call(Method::POST, "/api/assistant", Some(json!({ "message": "What did Gmail say?", "context": { "stage": "inbox" } }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let seen = ws.ai.seen.lock().unwrap().clone();
    let last = seen.last().unwrap();
    assert!(last.contains("gm-1") && last.contains("interview") && last.contains("hooli.example"), "{last}");
    assert!(last.contains("Staff Engineer · Hooli"), "{last}");
    assert!(!last.contains("talent@hooli.example") && !last.contains("jordan.sample@example.com"), "no addresses: {last}");
}

// ------------------------------------------------------------------ gmail-ack-flow D9

/// A needs-you email with Claude's suggestion (as a check with Claude on would leave it).
fn needs_you(ws: &Ws) -> String {
    use resume::store::app_mail::{AiNote, NewAppMail};
    let row = NewAppMail {
        message_id: "<oracle-0001@hcm.oraclecloud.com>".into(),
        from_domain: "hcm.oraclecloud.com".into(),
        subject: "Submission confirmation".into(),
        received_ms: MADE + 86_400_000,
        kind: "ack".into(),
        cues: vec!["Claude: acknowledgment".into()],
        snippet: "We confirm receipt of your submission to Silver Pine Energy.".into(),
        by_claude: true,
        app_id: None,
        candidates: vec![],
        state: "unmatched".into(),
        from_status: None,
        to_status: None,
        at_ms: MADE + 86_400_000,
    };
    let id = ws
        .store
        .with(|s| {
            let id = s.app_mail().insert(&row)?;
            s.app_mail().set_ai(id, &AiNote { state: "suggested", app_id: Some("spe-platform".into()), confidence: Some(0.6), reason: "Looks like a confirmation, but which SPE role?".into() })?;
            Ok(id)
        })
        .unwrap();
    format!("gm-{id}")
}

#[tokio::test]
async fn tracking_list_marks_emails_that_need_you_with_claudes_question() {
    let ws = workspace();
    ws.ready().await;
    ws.mission("spe-platform", "SPE", "Platform Engineer", Status::Generated);
    let id = needs_you(&ws);
    ws.ai.answers.lock().unwrap().push_back(json!({ "reply": "", "tool_calls": [{ "name": "tracking.list", "args": "{}" }], "actions": [] }));
    let (s, v) = ws.call(Method::POST, "/api/assistant", Some(json!({ "message": "What needs me?", "context": { "stage": "inbox" } }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let last = ws.ai.seen.lock().unwrap().last().unwrap().clone();
    assert!(last.contains(&id) && last.contains("needs you"), "{last}");
    assert!(last.contains("which SPE role?") && last.contains("Platform Engineer · SPE"), "Claude's question and its pick: {last}");
}

#[tokio::test]
async fn an_assign_card_adds_one_email_to_its_suggested_mission_only_on_the_click() {
    let ws = workspace();
    ws.ready().await;
    ws.mission("spe-platform", "SPE", "Platform Engineer", Status::Generated);
    let id = needs_you(&ws);
    let v = ws.ask(vec![act("tracking.assign", json!({ "id": id }))]).await;
    let c = &v["message"]["actions"][0];
    assert_eq!(c["kind"], "user_gated", "{c}");
    assert_eq!(c["gate"]["kind"], "assign_email");
    assert_eq!(c["gate"]["intent"], "success");
    assert_eq!(c["gate"]["sid"], "spe-platform", "the mission rides in the gate");
    assert!(c["gate"]["confirm"].as_str().unwrap().starts_with("Add this email to Platform Engineer · SPE as a confirmation"), "{c}");
    let session = v["message"]["session"].clone();
    let (s, _) = ws.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": session, "ids": ["a1"] }))).await;
    assert_eq!(s, StatusCode::CONFLICT, "accept never applies a gated card");
    assert_eq!(ws.call(Method::GET, "/api/applications/spe-platform", None).await.1["status"], "generated");
    let (s, g) = ws.call(Method::POST, "/api/assistant/gate", Some(json!({ "session": session, "id": "a1" }))).await;
    assert_eq!(s, StatusCode::OK, "{g}");
    let (s, r) = ws.call(Method::POST, &format!("/api/tracking/{id}/assign"), Some(json!({ "app_id": "spe-platform", "kind": "ack", "expect": g["gate"]["version"] }))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (s, d) = ws.call(Method::POST, "/api/assistant/gate-done", Some(json!({ "session": session, "id": "a1" }))).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(d["actions"][0]["status"], "applied");
    assert_eq!(ws.call(Method::GET, "/api/applications/spe-platform", None).await.1["status"], "applied");
    // A second card for the same email: it no longer needs you.
    let v = ws.ask(vec![act("tracking.assign", json!({ "id": id }))]).await;
    assert_ne!(v["message"]["actions"][0]["kind"], "user_gated");
}
