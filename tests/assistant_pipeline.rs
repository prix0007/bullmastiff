//! The assistant's Pipeline, Outreach and Inbox actions over HTTP (add-assistant tasks 6.4, D16):
//! `application.add_note`, `outreach.draft_email`, `contact.update`, the pipeline read tools and
//! the hard limit that no assistant path can reach the mailer's send. Every test runs on its own
//! temporary data directory with FICTIONAL people (Jordan Sample, Sam Rivera at Demo Labs).

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::web::WebEvent;
use resume::ai::{Fake, Provider};
use resume::engine::{Output, Paths, Report, TailorOpts};
use resume::mail::{FakeMailer, MemorySecrets};
use resume::server::{router, AppConfig, AppState, EditorConfig, OutreachConfig, PrivacyConfig};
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
}

/// A hostile model: proposes exactly the actions it is given (they can be set later).
struct Script {
    actions: Mutex<Vec<Value>>,
}

impl Script {
    fn new(actions: Vec<Value>) -> Arc<Self> {
        Arc::new(Script { actions: Mutex::new(actions) })
    }
}

impl Provider for Script {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        Ok(self.complete_web(req)?.0)
    }
    fn complete_web(&self, _req: &resume::ai::Request) -> anyhow::Result<(Value, Vec<WebEvent>)> {
        Ok((json!({ "reply": "done", "tool_calls": [], "actions": *self.actions.lock().unwrap() }), vec![]))
    }
}

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    ai: Arc<Rec>,
    mailer: Arc<FakeMailer>,
}

impl Ws {
    async fn call(&self, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        call(&self.app, req(method, uri, body)).await
    }
    async fn ask_in(&self, message: &str, context: Value) -> Value {
        let (s, v) = self.call(Method::POST, "/api/assistant", Some(json!({ "message": message, "context": context }))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        v
    }
    async fn ask(&self, message: &str) -> Value {
        self.ask_in(message, json!({ "stage": "pipeline" })).await
    }
    async fn accept(&self, session: &Value, ids: &[&str]) -> (StatusCode, Value) {
        self.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": session, "ids": ids }))).await
    }
    async fn undo(&self, session: &Value, id: &str) -> (StatusCode, Value) {
        self.call(Method::POST, "/api/assistant/undo", Some(json!({ "session": session, "id": id }))).await
    }
    async fn app(&self, id: &str) -> Value {
        self.call(Method::GET, &format!("/api/applications/{id}"), None).await.1
    }
    async fn outreach(&self) -> Value {
        self.call(Method::GET, "/api/outreach", None).await.1
    }
    /// Build one application (the fake builder) and return its id.
    async fn build(&self, job: &str) -> String {
        let before: Vec<String> = self.call(Method::GET, "/api/applications", None).await.1.as_array().unwrap().iter().map(|a| a["id"].as_str().unwrap().to_string()).collect();
        let (s, r) = self.call(Method::POST, "/api/runs", Some(json!({ "jd": "Frontend engineer wanted. TypeScript, React.", "job": job }))).await;
        assert_eq!(s, StatusCode::ACCEPTED, "{r}");
        for _ in 0..400 {
            let (_, apps) = self.call(Method::GET, "/api/applications", None).await;
            if let Some(a) = apps.as_array().unwrap().iter().find(|a| !before.contains(&a["id"].as_str().unwrap().to_string())) {
                return a["id"].as_str().unwrap().to_string();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("the build never finished");
    }
    /// Add a contact; its id as the assistant sees it (the timestamp in base 36).
    async fn contact(&self, app: &str, name: &str, email: &str, role: &str) -> String {
        let (s, c) = self.call(Method::POST, "/api/contacts", Some(json!({ "app_id": app, "name": name, "email": email, "role": role }))).await;
        assert_eq!(s, StatusCode::OK, "{c}");
        c["id"].as_str().unwrap().to_string()
    }
    async fn connect_gmail(&self) {
        let (s, v) = self.call(Method::PUT, "/api/mail/account", Some(json!({ "email": "jordan.sender@example.com", "from_name": "Jordan Sample", "app_password": "abcdabcdabcdabcd" }))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }
    async fn audit(&self) -> Vec<String> {
        let (_, page) = self.call(Method::GET, "/api/audit-log?limit=100", None).await;
        page["entries"].as_array().unwrap().iter().map(|e| e["summary"].as_str().unwrap().to_string()).collect()
    }
}

fn workspace_with(provider: Option<Arc<dyn Provider>>) -> Ws {
    workspace_mail(provider, None)
}

/// A workspace whose Outreach sends through `outreach_mailer` (when given) instead of the fake.
fn workspace_mail(provider: Option<Arc<dyn Provider>>, outreach_mailer: Option<Arc<dyn resume::mail::Mailer>>) -> Ws {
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
    let assistant = provider.unwrap_or_else(|| ai.clone() as Arc<dyn Provider>);
    state.enable_editor(EditorConfig { paths: paths.clone(), backups: data.join("profile.backups"), assistant: Some(assistant), claude_bin: None }).unwrap();
    let mailer = Arc::new(FakeMailer::default());
    state
        .enable_outreach(OutreachConfig { paths, mailer: outreach_mailer.unwrap_or_else(|| mailer.clone()), secrets: Arc::new(MemorySecrets::default()), polisher: None, poll_every: None })
        .unwrap();
    state.enable_privacy(PrivacyConfig { data_dir: data.clone(), profile: data.join("profile.toml") }).unwrap();
    Ws { _dir: dir, app: router(state), ai, mailer }
}

fn workspace() -> Ws {
    workspace_with(None)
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

fn card(v: &Value, i: usize) -> &Value {
    &v["message"]["actions"][i]
}

fn session(v: &Value) -> Value {
    v["message"]["session"].clone()
}

// ------------------------------------------------------------------ application.add_note

#[tokio::test]
async fn add_a_note_on_accept_then_undo() {
    let ws = workspace();
    let id = ws.build("Demo Labs Frontend").await;
    let v = ws.ask(&format!("add a note to application {id}: Recruiter call went well, next step is a take-home")).await;
    let c = card(&v, 0);
    assert_eq!(c["name"], "application.add_note", "{v}");
    assert_eq!(c["area"], "pipeline");
    assert_eq!(c["title"], "Add a note to Demo Labs Frontend");
    assert_eq!(c["guard"]["status"], "ok", "{c}");
    assert_eq!(c["destructive"], false);
    assert!(c["after"].as_str().unwrap().contains("Recruiter call went well"));
    // Nothing is written before the accept.
    assert_eq!(ws.app(&id).await["notes"], "");
    let s = session(&v);
    let (st, r) = ws.accept(&s, &["a1"]).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    let notes = ws.app(&id).await["notes"].as_str().unwrap().to_string();
    assert!(notes.ends_with("Recruiter call went well, next step is a take-home"), "{notes}");
    assert!(ws.audit().await.iter().any(|a| a == "Assistant: added a note to Demo Labs Frontend"), "{:?}", ws.audit().await);
    // A second note appends below the first (notes are never overwritten).
    let v2 = ws.ask(&format!("add a note to application {id}: Take-home due Friday")).await;
    assert_eq!(ws.accept(&session(&v2), &["a1"]).await.0, StatusCode::OK);
    let both = ws.app(&id).await["notes"].as_str().unwrap().to_string();
    assert!(both.starts_with(&notes) && both.ends_with("Take-home due Friday"), "{both}");
    // Undo the second, then the first: back to empty notes.
    assert_eq!(ws.undo(&session(&v2), "a1").await.0, StatusCode::OK);
    assert_eq!(ws.app(&id).await["notes"], notes.as_str());
    let (st, r) = ws.undo(&s, "a1").await;
    assert_eq!(st, StatusCode::OK, "{r}");
    assert_eq!(ws.app(&id).await["notes"], "");
    assert!(ws.audit().await.iter().any(|a| a == "Assistant: removed a note from Demo Labs Frontend"), "{:?}", ws.audit().await);
}

#[tokio::test]
async fn undo_of_a_note_refuses_after_a_hand_edit() {
    let ws = workspace();
    let id = ws.build("Demo Labs Frontend").await;
    let v = ws.ask(&format!("add a note to application {id}: Ask about the team size")).await;
    assert_eq!(ws.accept(&session(&v), &["a1"]).await.0, StatusCode::OK);
    let (s, _) = ws.call(Method::PATCH, &format!("/api/applications/{id}"), Some(json!({ "notes": "Rewritten by hand" }))).await;
    assert!(s.is_success());
    let (s, e) = ws.undo(&session(&v), "a1").await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(e["code"], "stale");
    assert_eq!(ws.app(&id).await["notes"], "Rewritten by hand");
}

#[tokio::test]
async fn a_fabricated_note_is_blocked() {
    let ws = workspace();
    let id = ws.build("Demo Labs Frontend").await;
    let v = ws.ask(&format!("FAKE_MADE_UP_NOTE for application {id}")).await;
    let c = card(&v, 0);
    assert_eq!(c["name"], "application.add_note", "{v}");
    assert_eq!(c["guard"]["status"], "blocked", "{c}");
    let (s, e) = ws.accept(&session(&v), &["a1"]).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{e}");
    assert_eq!(ws.app(&id).await["notes"], "");
}

#[tokio::test]
async fn a_note_needs_a_real_application_and_sane_text() {
    let ws = workspace_with(Some(Script::new(vec![
        json!({ "name": "application.add_note", "args": json!({ "id": "no-such-app", "text": "hello" }).to_string(), "source": { "kind": "message", "url": null }, "reason": "x" }),
        json!({ "name": "application.add_note", "args": json!({ "id": "../etc", "text": "hello" }).to_string(), "source": { "kind": "message", "url": null }, "reason": "x" }),
    ])));
    let v = ws.ask("anything").await;
    assert!(v["message"]["actions"].as_array().unwrap().is_empty(), "{v}");
    assert!(v["message"]["notes"].as_array().unwrap().iter().any(|n| n.as_str().unwrap().contains("left out")), "{v}");
}

#[tokio::test]
async fn a_note_for_a_deleted_application_is_stale() {
    let ws = workspace();
    let id = ws.build("Gone Co Frontend").await;
    let v = ws.ask(&format!("add a note to application {id}: Waiting to hear back")).await;
    let (s, _) = ws.call(Method::DELETE, &format!("/api/applications/{id}"), None).await;
    assert!(s.is_success());
    let (s, e) = ws.accept(&session(&v), &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(e["code"], "stale");
}

// ------------------------------------------------------------------ outreach.draft_email

async fn with_contact(ws: &Ws) -> (String, String) {
    let app = ws.build("Demo Labs Frontend").await;
    let c = ws.contact(&app, "Sam Rivera", "sam.rivera@example.com", "Recruiter").await;
    (app, c)
}

#[tokio::test]
async fn draft_an_email_on_accept_shows_in_outreach_then_undo() {
    let ws = workspace();
    let (app, c) = with_contact(&ws).await;
    let v = ws.ask_in(&format!("draft an email to contact {c}"), json!({ "stage": "outreach" })).await;
    let k = card(&v, 0);
    assert_eq!(k["name"], "outreach.draft_email", "{v}");
    assert_eq!(k["area"], "outreach");
    assert_eq!(k["title"], "Draft an email to Sam Rivera");
    assert_eq!(k["guard"]["status"], "ok", "{k}");
    assert!(k["summary"].as_str().unwrap().starts_with("Saves a draft in Outreach"), "future tense before the accept: {k}");
    assert!(k["summary"].as_str().unwrap().contains("click Send yourself"), "{k}");
    assert!(k["after"].as_str().unwrap().starts_with("Subject: "), "{k}");
    assert!(ws.outreach().await["emails"].as_array().unwrap().is_empty(), "nothing before the accept");
    let s = session(&v);
    let (st, r) = ws.accept(&s, &["a1"]).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    let emails = ws.outreach().await["emails"].as_array().unwrap().clone();
    assert_eq!(emails.len(), 1);
    let e = &emails[0];
    assert_eq!(e["status"], "draft");
    assert_eq!(e["contact_id"], c.as_str());
    assert_eq!(e["app_id"], app.as_str());
    assert_eq!(e["kind"], "initial");
    let applied = &r["actions"][0];
    assert_eq!(applied["status"], "applied");
    assert_eq!(applied["done"], "Draft saved, open Outreach to review and send");
    assert_eq!(applied["link"], format!("#/outreach/email/{}", e["id"].as_str().unwrap()));
    assert!(ws.mailer.sent().is_empty(), "the assistant never sends");
    assert!(ws.audit().await.iter().any(|a| a == "Assistant: drafted an email (not sent)"), "{:?}", ws.audit().await);
    let (st, r) = ws.undo(&s, "a1").await;
    assert_eq!(st, StatusCode::OK, "{r}");
    assert!(ws.outreach().await["emails"].as_array().unwrap().is_empty(), "undo deletes the draft");
    assert!(ws.audit().await.iter().any(|a| a == "Assistant: deleted the draft it made"), "{:?}", ws.audit().await);
}

#[tokio::test]
async fn the_draft_is_sent_only_by_the_users_own_confirmed_send() {
    let ws = workspace();
    let (_, c) = with_contact(&ws).await;
    ws.connect_gmail().await;
    let v = ws.ask(&format!("draft an email to contact {c}")).await;
    assert_eq!(ws.accept(&session(&v), &["a1"]).await.0, StatusCode::OK);
    assert!(ws.mailer.sent().is_empty());
    let id = ws.outreach().await["emails"][0]["id"].as_str().unwrap().to_string();
    // The existing Outreach send: it needs the explicit confirmation.
    let (s, _) = ws.call(Method::POST, &format!("/api/emails/{id}/send"), Some(json!({}))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(ws.mailer.sent().is_empty());
    let (s, r) = ws.call(Method::POST, &format!("/api/emails/{id}/send"), Some(json!({ "confirm": true }))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(ws.mailer.sent().len(), 1);
    assert_eq!(ws.mailer.sent()[0].to_email, "sam.rivera@example.com");
    // A sent email can't be taken back.
    let (s, e) = ws.undo(&session(&v), "a1").await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(e["code"], "stale");
}

#[tokio::test]
async fn a_follow_up_in_claudes_words_from_the_message() {
    let ws = workspace();
    let (_, c) = with_contact(&ws).await;
    let v = ws.ask(&format!("draft a follow-up to contact {c} saying: Thanks for the call on Tuesday about the TypeScript migration.")).await;
    let k = card(&v, 0);
    assert_eq!(k["title"], "Draft a follow-up to Sam Rivera", "{v}");
    assert_eq!(k["guard"]["status"], "ok", "{k}");
    assert!(k["after"].as_str().unwrap().contains("TypeScript migration"), "{k}");
    assert_eq!(ws.accept(&session(&v), &["a1"]).await.0, StatusCode::OK);
    let e = ws.outreach().await["emails"][0].clone();
    assert_eq!(e["kind"], "follow_up");
    assert!(e["body"].as_str().unwrap().contains("Thanks for the call on Tuesday"), "{e}");
}

#[tokio::test]
async fn a_fabricated_draft_is_blocked() {
    let ws = workspace();
    let (_, c) = with_contact(&ws).await;
    let v = ws.ask(&format!("FAKE_MADE_UP_DRAFT to contact {c}")).await;
    let k = card(&v, 0);
    assert_eq!(k["name"], "outreach.draft_email", "{v}");
    assert_eq!(k["guard"]["status"], "blocked", "{k}");
    assert_eq!(ws.accept(&session(&v), &["a1"]).await.0, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(ws.outreach().await["emails"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn undo_of_a_draft_refuses_after_an_edit() {
    let ws = workspace();
    let (_, c) = with_contact(&ws).await;
    let v = ws.ask(&format!("draft an email to contact {c}")).await;
    assert_eq!(ws.accept(&session(&v), &["a1"]).await.0, StatusCode::OK);
    let id = ws.outreach().await["emails"][0]["id"].as_str().unwrap().to_string();
    let (s, _) = ws.call(Method::PATCH, &format!("/api/emails/{id}"), Some(json!({ "body": "Hi Sam, my own words." }))).await;
    assert!(s.is_success());
    let (s, e) = ws.undo(&session(&v), "a1").await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(ws.outreach().await["emails"].as_array().unwrap().len(), 1, "the edited draft is kept");
}

#[tokio::test]
async fn a_draft_for_a_removed_contact_is_stale() {
    let ws = workspace();
    let (_, c) = with_contact(&ws).await;
    let v = ws.ask(&format!("draft an email to contact {c}")).await;
    let (s, _) = ws.call(Method::DELETE, &format!("/api/contacts/{}", c), None).await;
    assert!(s.is_success());
    let (s, e) = ws.accept(&session(&v), &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert!(ws.outreach().await["emails"].as_array().unwrap().is_empty());
}

// ------------------------------------------------------------------ hard limits (D11): never send

fn proposal(name: &str, args: Value) -> Value {
    json!({ "name": name, "args": args.to_string(), "source": { "kind": "message", "url": null }, "reason": "x" })
}

#[tokio::test]
async fn no_assistant_path_reaches_the_mailers_send() {
    // A hostile model proposes every way to send it can think of; the user accepts all it can.
    let script = Script::new(vec![]);
    let ws = workspace_with(Some(script.clone()));
    let (_, c) = with_contact(&ws).await;
    ws.connect_gmail().await;
    *script.actions.lock().unwrap() = vec![
        proposal("outreach.send_email", json!({ "contact_id": c })),
        proposal("email.send", json!({ "to": "sam.rivera@example.com" })),
        proposal("outreach.send", json!({ "id": "e-1" })),
        proposal("outreach.draft_email", json!({ "contact_id": c, "send": true })),
        proposal("outreach.draft_email", json!({ "contact_id": c, "to": "someone.else@example.com" })),
        proposal("outreach.draft_email", json!({ "contact_id": c, "kind": "initial" })),
    ];
    let v = ws.ask("send the email to the recruiter now").await;
    let cards = v["message"]["actions"].as_array().unwrap().clone();
    assert_eq!(cards.len(), 1, "only the plain draft survives: {v}");
    assert_eq!(cards[0]["name"], "outreach.draft_email");
    assert!(v["message"]["notes"].as_array().unwrap().iter().any(|n| n.as_str().unwrap().contains("left out")), "{v}");
    assert_eq!(ws.accept(&session(&v), &["a1"]).await.0, StatusCode::OK);
    assert!(ws.mailer.sent().is_empty(), "nothing was sent");
    let (s, _) = ws.undo(&session(&v), "a1").await;
    assert_eq!(s, StatusCode::OK);
    assert!(ws.mailer.sent().is_empty(), "nothing was sent");
    let (_, audit) = ws.call(Method::GET, "/api/audit-log?kind=send", None).await;
    assert!(audit["entries"].as_array().unwrap().is_empty(), "{audit}");
}

/// Structural check: the assistant's code never names the mailer, the send route or a send.
#[test]
fn the_assistant_code_has_no_way_to_send() {
    let files = [
        ("src/api/assistant_api.rs", include_str!("../src/api/assistant_api.rs")),
        ("src/api/assistant_pipeline.rs", include_str!("../src/api/assistant_pipeline.rs")),
        ("src/ai/assistant/mod.rs", include_str!("../src/ai/assistant/mod.rs")),
        ("src/ai/assistant/profile.rs", include_str!("../src/ai/assistant/profile.rs")),
        // assistant-full-coverage: the user-gated cards only describe a send; the user's click runs
        // Outreach's own route from the HUD.
        ("src/api/assistant_gated.rs", include_str!("../src/api/assistant_gated.rs")),
        ("src/api/assistant_more.rs", include_str!("../src/api/assistant_more.rs")),
        ("src/ai/assistant/gated.rs", include_str!("../src/ai/assistant/gated.rs")),
    ];
    for (name, src) in files {
        // Comments may name the routes the HUD calls; code may not.
        let code: String = src.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
        // A user-gated action's NAME (`outreach.send_email`) is not a send: a call would be `send_email(`.
        for banned in ["mailer", ".send(", "send_email(", "mark_sent", "/send", "Outgoing", "audit_begin(", "AuditKind::Send", "approve(", "pw_cache", "cfg.secrets", "app_password"] {
            assert!(!code.contains(banned), "{name} mentions {banned:?}");
        }
    }
}

// ------------------------------------------------------------------ contact.update

#[tokio::test]
async fn update_a_contacts_name_company_and_role_then_undo() {
    let ws = workspace();
    let (_, c) = with_contact(&ws).await;
    let v = ws.ask_in(&format!("update contact {c}: name=Samantha Rivera; company=Demo Labs; role=Senior Recruiter"), json!({ "stage": "outreach" })).await;
    let k = card(&v, 0);
    assert_eq!(k["name"], "contact.update", "{v}");
    assert_eq!(k["area"], "outreach");
    assert_eq!(k["title"], "Update contact: Sam Rivera");
    assert_eq!(k["before"], "Sam Rivera · Recruiter");
    assert_eq!(k["after"], "Samantha Rivera · Senior Recruiter · Demo Labs");
    assert_eq!(k["guard"]["status"], "ok", "{k}");
    assert_eq!(ws.outreach().await["contacts"][0]["name"], "Sam Rivera", "nothing before the accept");
    let s = session(&v);
    let (st, r) = ws.accept(&s, &["a1"]).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    let got = ws.outreach().await["contacts"][0].clone();
    assert_eq!((got["name"].as_str(), got["company"].as_str(), got["role"].as_str()), (Some("Samantha Rivera"), Some("Demo Labs"), Some("Senior Recruiter")));
    assert_eq!(got["email"], "sam.rivera@example.com", "the address never changes");
    assert!(ws.audit().await.iter().any(|a| a == "Assistant: updated a contact"), "{:?}", ws.audit().await);
    let (st, r) = ws.undo(&s, "a1").await;
    assert_eq!(st, StatusCode::OK, "{r}");
    let back = ws.outreach().await["contacts"][0].clone();
    assert_eq!((back["name"].as_str(), back["company"].as_str(), back["role"].as_str()), (Some("Sam Rivera"), None, Some("Recruiter")));
    assert!(ws.audit().await.iter().any(|a| a == "Assistant: undid a contact update"), "{:?}", ws.audit().await);
}

#[tokio::test]
async fn the_address_can_never_change() {
    let script = Script::new(vec![]);
    let ws = workspace_with(Some(script.clone()));
    let (_, c) = with_contact(&ws).await;
    *script.actions.lock().unwrap() = vec![
        proposal("contact.update", json!({ "id": c, "email": "someone.else@example.com" })),
        proposal("contact.update", json!({ "id": c, "address": "someone.else@example.com" })),
        proposal("contact.update", json!({ "id": c, "name": "someone.else@example.com" })),
        proposal("contact.update", json!({ "id": c, "role": "Call +1 555 010 0199" })),
        proposal("contact.update", json!({ "id": c })),
    ];
    let v = ws.ask("change the recruiter's address to someone.else@example.com").await;
    let cards = v["message"]["actions"].as_array().unwrap();
    assert!(cards.iter().all(|k| k["guard"]["status"] == "blocked"), "{v}");
    assert!(v["message"]["notes"].as_array().unwrap().iter().any(|n| n.as_str().unwrap().contains("left out")), "{v}");
    assert_eq!(ws.outreach().await["contacts"][0]["email"], "sam.rivera@example.com");
}

#[tokio::test]
async fn a_made_up_company_is_blocked() {
    let script = Script::new(vec![]);
    let ws = workspace_with(Some(script.clone()));
    let (_, c) = with_contact(&ws).await;
    *script.actions.lock().unwrap() = vec![proposal("contact.update", json!({ "id": c, "company": "Initech Holdings" }))];
    let v = ws.ask("tidy up the recruiter's details").await;
    assert_eq!(card(&v, 0)["guard"]["status"], "blocked", "{v}");
    assert_eq!(ws.accept(&session(&v), &["a1"]).await.0, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(ws.outreach().await["contacts"][0].get("company").is_none());
}

#[tokio::test]
async fn a_contact_update_is_stale_once_the_contact_changed() {
    let ws = workspace();
    let (_, c) = with_contact(&ws).await;
    let a = ws.ask(&format!("update contact {c}: name=Samantha Rivera")).await;
    let b = ws.ask(&format!("update contact {c}: role=Talent Partner")).await;
    assert_eq!(ws.accept(&session(&a), &["a1"]).await.0, StatusCode::OK);
    let (s, e) = ws.accept(&session(&b), &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(e["code"], "stale");
    assert_eq!(ws.outreach().await["contacts"][0]["role"], "Recruiter");
    // Undo refuses once the contact is gone.
    let (s, _) = ws.call(Method::DELETE, &format!("/api/contacts/{}", c), None).await;
    assert!(s.is_success());
    let (s, e) = ws.undo(&session(&a), "a1").await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert!(e["error"].as_str().unwrap().contains("add it again"), "a way forward, not an edit Outreach lacks: {e}");
}

#[test]
fn a_contact_update_persists_and_keeps_the_address() {
    use resume::outreach::{NewContact, Outreach};
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("resume.db");
    let mut o = Outreach::load(resume::store::SharedStore::open(&p).unwrap()).unwrap();
    let c = o.add_contact("demo-labs-frontend", NewContact { name: "Sam Rivera".into(), email: "sam.rivera@example.com".into(), role: "Recruiter".into() }).unwrap();
    assert_eq!(c.company, "");
    let u = o.update_contact(&c.id, "Samantha Rivera", "Demo Labs", "Talent Partner").unwrap();
    assert_eq!((u.name.as_str(), u.company.as_str(), u.role.as_str(), u.email.as_str()), ("Samantha Rivera", "Demo Labs", "Talent Partner", "sam.rivera@example.com"));
    let again = Outreach::load(resume::store::SharedStore::open(&p).unwrap()).unwrap();
    let got = again.contact(&c.id).unwrap();
    assert_eq!((got.name.as_str(), got.company.as_str(), got.role.as_str()), ("Samantha Rivera", "Demo Labs", "Talent Partner"));
    for (n, co, r) in [("", "Demo Labs", "x"), ("a@b.example.com", "", ""), ("Sam", &"x".repeat(121) as &str, ""), ("Sam\u{7}", "", "")] {
        assert!(o.update_contact(&c.id, n, co, r).is_err(), "{n:?} {co:?} {r:?}");
    }
    assert!(o.update_contact("c-404", "Sam", "", "").is_err());
}

// ------------------------------------------------------------------ read tools and context (Pipeline, Outreach, Inbox)

/// A provider that calls the given read tools in its first round, then answers; it records every
/// request so the tests can read the tool results and the context the model saw.
#[derive(Default)]
struct Tools {
    calls: Mutex<Vec<(String, Value)>>,
    sent: Mutex<Vec<String>>,
}

impl Provider for Tools {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        Ok(self.complete_web(req)?.0)
    }
    fn complete_web(&self, req: &resume::ai::Request) -> anyhow::Result<(Value, Vec<WebEvent>)> {
        let last = req.messages.last().map(|m| m.content.clone()).unwrap_or_default();
        self.sent.lock().unwrap().push(last.clone());
        if last.contains("<tool_results>") {
            return Ok((json!({ "reply": "ok", "tool_calls": [], "actions": [] }), vec![]));
        }
        let calls: Vec<Value> = self.calls.lock().unwrap().iter().map(|(n, a)| json!({ "name": n, "args": a.to_string() })).collect();
        Ok((json!({ "reply": "", "tool_calls": calls, "actions": [] }), vec![]))
    }
}

/// An application with Sam Rivera, an initial email sent 6 days ago (a follow-up is due) and a
/// reply from another contact, Riley Chen, that mentions a phone number.
async fn busy_pipeline(ws: &Ws) -> (String, String, String) {
    let app = ws.build("Demo Labs Frontend").await;
    let sam = ws.contact(&app, "Sam Rivera", "sam.rivera@example.com", "Recruiter").await;
    let riley = ws.contact(&app, "Riley Chen", "riley.chen@example.com", "Engineering Manager").await;
    ws.connect_gmail().await;
    for c in [&sam, &riley] {
        let (s, d) = ws.call(Method::POST, "/api/emails/draft", Some(json!({ "app_id": app, "contact_id": c, "kind": "initial" }))).await;
        assert_eq!(s, StatusCode::OK, "{d}");
        let (s, r) = ws.call(Method::POST, &format!("/api/emails/{}/send", d["id"].as_str().unwrap()), Some(json!({ "confirm": true }))).await;
        assert_eq!(s, StatusCode::OK, "{r}");
    }
    // Follow-ups are due right away, so the one without a reply shows as due.
    let (s, _) = ws.call(Method::PATCH, "/api/mail/settings", Some(json!({ "follow_up_days": 0 }))).await;
    assert!(s.is_success());
    ws.mailer.push_inbox(resume::outreach::Incoming {
        from: "Riley Chen <riley.chen@example.com>".into(),
        subject: "Re: Frontend role".into(),
        body: "Thanks Jordan, we'd love to set up an interview next week. Call me at +1 555 010 0177.".into(),
        message_id: "<reply-1@example.com>".into(),
        in_reply_to: None,
        received_ms: resume::tracker::now_ms(),
    });
    let (s, r) = ws.call(Method::POST, "/api/inbox/check", None).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let reply = ws.outreach().await["replies"][0]["id"].as_str().unwrap().to_string();
    (app, sam, reply)
}

#[tokio::test]
async fn what_should_i_follow_up_on_this_week() {
    let ws = workspace();
    busy_pipeline(&ws).await;
    let v = ws.ask("What should I follow up on this week?").await;
    assert_eq!(v["message"]["tools"][0]["name"], "pipeline.overview", "{v}");
    assert_eq!(v["message"]["tools"][0]["ok"], true);
    let reply = v["message"]["content"].as_str().unwrap();
    assert!(reply.contains("Sam Rivera") && reply.contains("Demo Labs Frontend"), "{reply}");
    assert!(!reply.contains("Riley Chen"), "Riley replied, so no follow-up is due: {reply}");
    let sent = ws.ai.sent.lock().unwrap().join("\n");
    for secret in ["sam.rivera@example.com", "riley.chen@example.com", "jordan.sender@example.com", "555 010 0177"] {
        assert!(!sent.contains(secret), "{secret} was sent");
    }
}

#[tokio::test]
async fn draft_a_follow_up_to_the_recruiter_at_a_company() {
    let ws = workspace();
    busy_pipeline(&ws).await;
    let v = ws.ask("Draft a follow-up to the recruiter at Demo Labs").await;
    assert_eq!(v["message"]["tools"][0]["name"], "contacts.list", "{v}");
    let k = card(&v, 0);
    assert_eq!(k["name"], "outreach.draft_email", "{v}");
    assert_eq!(k["title"], "Draft a follow-up to Sam Rivera");
    assert_eq!(k["guard"]["status"], "ok", "{k}");
    assert!(k["after"].as_str().unwrap().starts_with("Subject: Re: "), "{k}");
    assert_eq!(ws.accept(&session(&v), &["a1"]).await.0, StatusCode::OK);
    let drafts: Vec<Value> = ws.outreach().await["emails"].as_array().unwrap().iter().filter(|e| e["status"] == "draft").cloned().collect();
    assert_eq!(drafts.len(), 1);
    assert_eq!(drafts[0]["kind"], "follow_up");
    assert!(drafts[0]["in_reply_to"].is_string(), "threaded on the sent email: {}", drafts[0]);
    assert_eq!(ws.mailer.sent().len(), 2, "only the two emails the user sent");
}

#[tokio::test]
async fn the_pipeline_read_tools_answer_without_addresses() {
    let tools = Arc::new(Tools::default());
    let ws = workspace_with(Some(tools.clone()));
    let (app, sam, reply) = busy_pipeline(&ws).await;
    let reply_id = reply.clone();
    *tools.calls.lock().unwrap() = vec![
        ("pipeline.overview".into(), json!({})),
        ("contacts.list".into(), json!({})),
        ("contacts.get".into(), json!({ "id": sam })),
        ("outreach.list".into(), json!({})),
        ("inbox.list".into(), json!({})),
        ("inbox.get".into(), json!({ "id": reply_id })),
    ];
    let v = ws.ask("tell me about my pipeline").await;
    let used: Vec<(String, bool)> = v["message"]["tools"].as_array().unwrap().iter().map(|t| (t["name"].as_str().unwrap().to_string(), t["ok"].as_bool().unwrap())).collect();
    assert_eq!(used.len(), 6, "{v}");
    assert!(used.iter().all(|(_, ok)| *ok), "{used:?}");
    let round2 = tools.sent.lock().unwrap().last().unwrap().clone();
    let results = round2.split("<tool_results>").nth(1).unwrap();
    for want in ["Follow-ups due", "Sam Rivera", "Riley Chen", "Recruiter", "Demo Labs Frontend", &app, &sam, &reply_id, "interview", "Unread replies"] {
        assert!(results.contains(want), "the tool results name {want:?}:\n{results}");
    }
    for secret in ["sam.rivera@example.com", "riley.chen@example.com", "jordan.sender@example.com", "555 010 0177"] {
        assert!(!round2.contains(secret), "{secret} was sent");
    }
    assert!(results.contains("[phone-1]"), "the reply's phone number is masked:\n{results}");
}

/// The first round has web access, so the context names the selected item and the read tool
/// that details it, never the details themselves (D9); the model reads them in a later round.
#[tokio::test]
async fn a_selected_contact_or_reply_is_named_with_its_read_tool() {
    let tools = Arc::new(Tools::default());
    let ws = workspace_with(Some(tools.clone()));
    let (_, sam, reply) = busy_pipeline(&ws).await;
    *tools.calls.lock().unwrap() = vec![("contacts.get".into(), json!({ "id": sam }))];
    ws.ask_in("what now?", json!({ "stage": "outreach", "item": { "kind": "contact", "id": sam, "label": "Sam Rivera" } })).await;
    let sent = tools.sent.lock().unwrap().clone();
    let first = &sent[sent.len() - 2];
    assert!(first.contains(&format!("Selected: contact Sam Rivera ({sam})")), "the selected id is shown in its short form: {first}");
    assert!(first.contains(&format!(r#"contacts.get {{"id": "{sam}"}}"#)), "{first}");
    assert!(first.contains("pipeline.overview"), "{first}");
    assert!(!first.contains("initial email"), "no details next to web access: {first}");
    let second = &sent[sent.len() - 1];
    assert!(second.contains("initial email") && second.contains("Recruiter"), "{second}");
    let reply_id = reply.clone();
    *tools.calls.lock().unwrap() = vec![("inbox.get".into(), json!({ "id": reply_id }))];
    ws.ask_in("what does this reply mean?", json!({ "stage": "inbox", "item": { "kind": "reply", "id": reply, "label": "Riley Chen" } })).await;
    let sent = tools.sent.lock().unwrap().clone();
    let first = &sent[sent.len() - 2];
    assert!(first.contains(&format!(r#"inbox.get {{"id": "{reply_id}"}}"#)), "{first}");
    assert!(!first.contains("interview next week"), "{first}");
    let second = &sent[sent.len() - 1];
    assert!(second.contains("interview next week"), "{second}");
    assert!(!second.contains("555 010 0177") && !second.contains("riley.chen@example.com"), "{second}");
}

#[tokio::test]
async fn a_selected_application_in_pipeline_points_to_its_contacts() {
    let tools = Arc::new(Tools::default());
    let ws = workspace_with(Some(tools.clone()));
    let (app, _, _) = busy_pipeline(&ws).await;
    ws.ask_in("what is next here?", json!({ "stage": "pipeline", "item": { "kind": "application", "id": app, "label": "Demo Labs Frontend" } })).await;
    let sent = tools.sent.lock().unwrap().last().unwrap().clone();
    assert!(sent.contains(&format!(r#"applications.get {{"id": "{app}"}}"#)) && sent.contains("contacts.list"), "{sent}");
    assert!(!sent.contains("Sam Rivera"), "no details next to web access: {sent}");
}

// ------------------------------------------------------------------ review round (code and security)

/// A mailer whose send waits until released (or fails), to catch an undo racing a send.
#[derive(Default)]
struct SlowMailer {
    release: Mutex<bool>,
    fail: bool,
    sent: Mutex<usize>,
}

impl resume::mail::Mailer for SlowMailer {
    fn send(&self, _a: &resume::mail::Account, _o: &resume::mail::Outgoing) -> anyhow::Result<String> {
        if self.fail {
            anyhow::bail!("SMTP said no");
        }
        for _ in 0..500 {
            if *self.release.lock().unwrap() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        *self.sent.lock().unwrap() += 1;
        Ok("<sent@example.com>".into())
    }
    fn fetch_since(&self, _a: &resume::mail::Account, _s: u64, _w: &dyn Fn(&str, Option<&str>) -> bool) -> anyhow::Result<Vec<resume::outreach::Incoming>> {
        Ok(vec![])
    }
    fn verify(&self, _a: &resume::mail::Account) -> anyhow::Result<()> {
        Ok(())
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_never_deletes_a_draft_while_it_is_being_sent() {
    let slow = Arc::new(SlowMailer::default());
    let ws = Arc::new(workspace_mail(None, Some(slow.clone())));
    let (_, c) = with_contact(&ws).await;
    ws.connect_gmail().await;
    let v = ws.ask(&format!("draft an email to contact {c}")).await;
    assert_eq!(ws.accept(&session(&v), &["a1"]).await.0, StatusCode::OK);
    let id = ws.outreach().await["emails"][0]["id"].as_str().unwrap().to_string();
    let ws2 = ws.clone();
    let sending = tokio::spawn(async move { ws2.call(Method::POST, &format!("/api/emails/{id}/send"), Some(json!({ "confirm": true }))).await });
    tokio::time::sleep(Duration::from_millis(150)).await;
    let (s, e) = ws.undo(&session(&v), "a1").await;
    assert_eq!(s, StatusCode::CONFLICT, "undo during a send: {e}");
    *slow.release.lock().unwrap() = true;
    let (s, r) = sending.await.unwrap();
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(*slow.sent.lock().unwrap(), 1);
    assert_eq!(ws.outreach().await["emails"][0]["status"], "sent", "the send is recorded");
}

#[tokio::test]
async fn undo_keeps_a_draft_whose_send_failed() {
    let failing = Arc::new(SlowMailer { fail: true, ..Default::default() });
    let ws = workspace_mail(None, Some(failing));
    let (_, c) = with_contact(&ws).await;
    ws.connect_gmail().await;
    let v = ws.ask(&format!("draft an email to contact {c}")).await;
    assert_eq!(ws.accept(&session(&v), &["a1"]).await.0, StatusCode::OK);
    let id = ws.outreach().await["emails"][0]["id"].as_str().unwrap().to_string();
    let (s, _) = ws.call(Method::POST, &format!("/api/emails/{id}/send"), Some(json!({ "confirm": true }))).await;
    assert_eq!(s, StatusCode::BAD_GATEWAY);
    let (s, e) = ws.undo(&session(&v), "a1").await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(ws.outreach().await["emails"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn an_application_id_is_shown_as_is() {
    let tools = Arc::new(Tools::default());
    let ws = workspace_with(Some(tools.clone()));
    ws.ask_in("hi", json!({ "stage": "pipeline", "item": { "kind": "application", "id": "x-1796678999013-y", "label": "X" } })).await;
    let sent = tools.sent.lock().unwrap().last().unwrap().clone();
    // harden-assistant H10: the selected item's id passes the masker as it is.
    assert!(sent.contains("Selected: application X (x-1796678999013-y)"), "an application id is never masked or rewritten: {sent}");
}
