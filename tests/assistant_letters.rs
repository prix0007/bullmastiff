//! Letter and document actions of the assistant (add-assistant tasks 6.2): `letter.update_draft`,
//! `recommender.update`, `document.update_draft` and `letter.create_draft`. Each is prepared
//! against current data, guarded, applied only on accept with a version (or text) check, audited
//! and undoable; none sends, approves or touches an email address.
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
use resume::store::SharedStore;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// The fake assistant, or a scripted answer (the next action set with `Ws::script`).
#[derive(Default)]
struct Ai {
    script: Mutex<Option<Value>>,
}

impl Provider for Ai {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        Ok(self.complete_web(req)?.0)
    }
    fn complete_web(&self, req: &resume::ai::Request) -> anyhow::Result<(Value, Vec<WebEvent>)> {
        if let Some(a) = self.script.lock().unwrap().take() {
            // An array scripts several actions in one answer.
            let actions = if a.is_array() { a } else { json!([a]) };
            return Ok((json!({ "reply": "Here it is.", "tool_calls": [], "actions": actions }), vec![]));
        }
        Fake.complete_web(req)
    }
}

struct Ws {
    dir: tempfile::TempDir,
    app: Router,
    ai: Arc<Ai>,
    store: SharedStore,
}

impl Ws {
    async fn call(&self, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        call(&self.app, req(method, uri, body, false)).await
    }
    /// Ask with `context`; the answer must be 200.
    async fn ask_in(&self, message: &str, context: Value) -> Value {
        let (s, v) = self.call(Method::POST, "/api/assistant", Some(json!({ "message": message, "context": context }))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        v
    }
    async fn ask(&self, message: &str) -> Value {
        self.ask_in(message, json!({ "stage": "letters" })).await
    }
    /// The next answer proposes exactly `action` (name, args object, source kind).
    async fn ask_scripted(&self, name: &str, args: Value, source: &str) -> Value {
        *self.ai.script.lock().unwrap() = Some(json!({ "name": name, "args": args.to_string(), "source": { "kind": source, "url": null }, "reason": "As you asked" }));
        self.ask("please").await
    }
    async fn accept(&self, v: &Value) -> (StatusCode, Value) {
        self.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": v["message"]["session"], "ids": ["a1"] }))).await
    }
    async fn undo(&self, v: &Value) -> (StatusCode, Value) {
        self.call(Method::POST, "/api/assistant/undo", Some(json!({ "session": v["message"]["session"], "id": "a1" }))).await
    }
    async fn letters(&self) -> Value {
        self.call(Method::GET, "/api/letters", None).await.1
    }
    async fn letter(&self, id: &str) -> Value {
        self.letters().await["letters"].as_array().unwrap().iter().find(|l| l["id"] == id).cloned().unwrap_or(Value::Null)
    }
    async fn recommender(&self, id: &str) -> Value {
        self.letters().await["recommenders"].as_array().unwrap().iter().find(|r| r["id"] == id).cloned().unwrap_or(Value::Null)
    }
    /// A recommender who witnessed the first bullet, and an approved letter from them.
    async fn approved_letter(&self) -> (String, Value) {
        let rec = self.add_recommender().await;
        let (s, l) = self.call(Method::POST, "/api/letters/generate", Some(json!({ "recommender_id": rec }))).await;
        assert_eq!(s, StatusCode::OK, "{l}");
        let (s, l) = self.call(Method::POST, &format!("/api/letters/{}/approve", l["id"].as_str().unwrap()), Some(json!({ "confirm": true, "version": l["updated_ms"] }))).await;
        assert_eq!(s, StatusCode::OK, "{l}");
        assert_eq!(l["status"], "approved");
        (rec, l)
    }
    async fn add_recommender(&self) -> String {
        let rec = json!({ "name": "Avery Example", "title": "Analytics Manager", "org": "Example Analytics", "email": "avery@example.org",
            "relationship": "my manager", "known_since": "2019", "notes": "Jordan mentored two new analysts.", "evidence": ["exp/0/b/0"] });
        let (s, r) = self.call(Method::POST, "/api/recommenders", Some(rec)).await;
        assert_eq!(s, StatusCode::OK, "{r}");
        r["id"].as_str().unwrap().to_string()
    }
    async fn audit(&self) -> String {
        self.call(Method::GET, "/api/audit-log?kind=profile_edit", None).await.1.to_string()
    }
}

fn workspace() -> Ws {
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
    let store = resume::store::import::open_data_dir(&data).unwrap().store;
    let cfg = AppConfig {
        store: store.clone(),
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
    let ai = Arc::new(Ai::default());
    state.enable_editor(EditorConfig { paths: paths.clone(), backups: data.join("profile.backups"), assistant: Some(ai.clone() as Arc<dyn Provider>), claude_bin: None }).unwrap();
    state
        .enable_outreach(OutreachConfig { paths, mailer: Arc::new(FakeMailer::default()), secrets: Arc::new(MemorySecrets::default()), polisher: None, poll_every: None })
        .unwrap();
    state.enable_privacy(PrivacyConfig { data_dir: data.clone(), profile: data.join("profile.toml") }).unwrap();
    Ws { dir, app: router(state), ai, store }
}

fn req(method: Method, uri: &str, body: Option<Value>, tutorial: bool) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:7878");
    if tutorial {
        b = b.header("X-Resume-Tutorial", "letters-improve");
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

fn card(v: &Value) -> &Value {
    &v["message"]["actions"][0]
}

fn blocked(v: &Value) -> String {
    let c = card(v);
    assert_eq!(c["guard"]["status"], "blocked", "{c}");
    c["guard"]["reason"].as_str().unwrap_or_default().to_string()
}

// ================================================================== letter.update_draft

#[tokio::test]
async fn letter_update_draft_rewrites_on_accept_clears_approval_and_undoes() {
    let ws = workspace();
    let (_, l) = ws.approved_letter().await;
    let id = l["id"].as_str().unwrap();
    let body = l["body"].as_str().unwrap();
    assert!(body.contains("I recommend Jordan highly") && body.contains("avery@example.org"), "{body}");
    // Through the fake: it reads the letter (masked), then proposes the rewrite.
    let v = ws.ask(&format!("In letter {id}, replace \"I recommend Jordan highly\" with \"I recommend Jordan without reservation\"")).await;
    let c = card(&v);
    assert_eq!(c["name"], "letter.update_draft", "{v}");
    assert_eq!(c["area"], "letters");
    assert_eq!(c["title"], "Rewrite the letter from Avery Example");
    assert_eq!(c["target"], json!({ "kind": "letter", "id": id }));
    assert_eq!(c["guard"]["status"], "ok", "{c}");
    assert!(c["after"].as_str().unwrap().contains("without reservation"));
    assert!(c["summary"].as_str().unwrap().contains("draft again"), "{c}");
    // Nothing is written before the accept.
    assert_eq!(ws.letter(id).await["status"], "approved");

    let (s, r) = ws.accept(&v).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let after = ws.letter(id).await;
    assert_eq!(after["status"], "draft");
    assert_eq!(after["approved_ms"], Value::Null);
    let text = after["body"].as_str().unwrap();
    assert!(text.contains("I recommend Jordan without reservation"));
    // The masked address Claude saw is put back: the letter keeps its real contact line.
    assert!(text.contains("avery@example.org") && !text.contains("[email]"), "{text}");
    assert!(ws.audit().await.contains("Assistant: rewrote a letter draft"));

    let (s, r) = ws.undo(&v).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let back = ws.letter(id).await;
    assert_eq!(back["body"], body);
    // Undo never restores an approval: the recommender must see the text again.
    assert_eq!(back["status"], "draft");
    assert!(ws.audit().await.contains("Assistant: undo of a letter rewrite"));
}

#[tokio::test]
async fn letter_update_draft_is_stale_after_a_save_and_never_overwrites_it() {
    let ws = workspace();
    let (_, l) = ws.approved_letter().await;
    let id = l["id"].as_str().unwrap();
    let body = l["body"].as_str().unwrap().to_string();
    let v = ws.ask_scripted("letter.update_draft", json!({ "id": id, "body": body.replace("highly", "without reservation") }), "message").await;
    assert_eq!(card(&v)["guard"]["status"], "ok", "{v}");
    // The user saves their own edit after Claude answered.
    let mine = body.replace("Sincerely", "With thanks");
    let (s, _) = ws.call(Method::PATCH, &format!("/api/letters/{id}"), Some(json!({ "addressee": l["addressee"], "body": mine }))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, r) = ws.accept(&v).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    assert_eq!(r["code"], "stale");
    assert_eq!(ws.letter(id).await["body"], mine.as_str());
}

#[tokio::test]
async fn letter_update_draft_guard_blocks_invented_numbers_contacts_and_markup() {
    let ws = workspace();
    let (_, l) = ws.approved_letter().await;
    let id = l["id"].as_str().unwrap();
    let body = l["body"].as_str().unwrap().to_string();
    // A number the recommender never witnessed (the fake's fabricated variant).
    let v = ws.ask(&format!("In letter {id}, replace \"I recommend Jordan highly\" with \"Jordan grew revenue by 47%. I recommend Jordan highly\"")).await;
    assert!(blocked(&v).contains("adds numbers"), "{v}");
    let (s, r) = ws.accept(&v).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{r}");
    assert_eq!(ws.letter(id).await["status"], "approved");
    // A new contact detail.
    let v = ws.ask_scripted("letter.update_draft", json!({ "id": id, "body": body.replace("highly", "highly (write to someone@example.net)") }), "message").await;
    assert!(blocked(&v).contains("contact"), "{v}");
    // More [email] tokens than the letter had addresses for is fine (the same address), but a
    // phone token in a letter with no phone is a new contact detail.
    let v = ws.ask_scripted("letter.update_draft", json!({ "id": id, "body": body.replace("highly", "highly (call [phone])") }), "message").await;
    assert!(blocked(&v).contains("contact"), "{v}");
    // Formatting.
    let v = ws.ask_scripted("letter.update_draft", json!({ "id": id, "body": body.replace("highly", "**highly**") }), "message").await;
    assert!(blocked(&v).contains("formatting"), "{v}");
}

#[tokio::test]
async fn letter_update_draft_bad_arguments_are_left_out() {
    let ws = workspace();
    let (_, l) = ws.approved_letter().await;
    let id = l["id"].as_str().unwrap();
    for args in [json!({ "id": "lor-nope-1", "body": "Dear team,\n\nHello." }), json!({ "id": id, "body": "" }), json!({ "id": id, "body": l["body"] }), json!({ "id": "../x", "body": "x" })] {
        let v = ws.ask_scripted("letter.update_draft", args.clone(), "message").await;
        assert_eq!(v["message"]["actions"], json!([]), "{args}: {v}");
        assert!(v["message"]["notes"].to_string().contains("left out"), "{v}");
    }
}

// ================================================================== recommender.update

#[tokio::test]
async fn recommender_update_changes_the_title_never_the_email_and_undoes() {
    let ws = workspace();
    let (rec, l) = ws.approved_letter().await;
    let lid = l["id"].as_str().unwrap();
    let v = ws.ask(&format!("Set recommender {rec} title to \"Director of Analytics\"")).await;
    let c = card(&v);
    assert_eq!(c["name"], "recommender.update", "{v}");
    assert_eq!(c["title"], "Update recommender: Avery Example");
    assert_eq!(c["before"], "Title: Analytics Manager");
    assert_eq!(c["after"], "Title: Director of Analytics");
    assert_eq!(c["target"], json!({ "kind": "recommender", "id": rec }));
    assert_eq!(c["guard"]["status"], "ok", "{c}");
    assert!(c["summary"].as_str().unwrap().contains("approved letters become drafts again"), "{c}");
    assert_eq!(ws.recommender(&rec).await["title"], "Analytics Manager");

    let (s, r) = ws.accept(&v).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let after = ws.recommender(&rec).await;
    assert_eq!(after["title"], "Director of Analytics");
    assert_eq!(after["email"], "avery@example.org");
    // The letterhead changed: the approval is gone.
    assert_eq!(ws.letter(lid).await["status"], "draft");
    assert!(ws.audit().await.contains("Assistant: updated a recommender"));

    let (s, r) = ws.undo(&v).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(ws.recommender(&rec).await["title"], "Analytics Manager");
    assert_eq!(ws.letter(lid).await["status"], "draft");
    assert!(ws.audit().await.contains("Assistant: undo of a recommender update"));
}

#[tokio::test]
async fn recommender_update_never_touches_the_email_and_guards_notes() {
    let ws = workspace();
    let rec = ws.add_recommender().await;
    let v = ws.ask(&format!("Set recommender {rec} email to \"avery.new@example.org\"")).await;
    assert_eq!(v["message"]["actions"], json!([]), "{v}");
    assert!(v["message"]["notes"].to_string().contains("never changes a recommender's email"), "{v}");
    let v = ws.ask_scripted("recommender.update", json!({ "id": rec, "fields": { "email": "x@example.org", "title": "Director" } }), "message").await;
    assert_eq!(v["message"]["actions"], json!([]), "{v}");
    // Notes feed every letter's numbers: an invented one is blocked.
    let v = ws.ask_scripted("recommender.update", json!({ "id": rec, "fields": { "notes": "Jordan mentored two new analysts and cut costs by 47%." } }), "profile").await;
    assert!(blocked(&v).contains("adds numbers"), "{v}");
    let (s, _) = ws.accept(&v).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(ws.recommender(&rec).await["notes"], "Jordan mentored two new analysts.");
}

#[tokio::test]
async fn recommender_update_is_stale_after_a_hand_edit() {
    let ws = workspace();
    let rec = ws.add_recommender().await;
    let v = ws.ask(&format!("Set recommender {rec} relationship to \"my team lead\"")).await;
    assert_eq!(card(&v)["guard"]["status"], "ok", "{v}");
    let mut r = ws.recommender(&rec).await;
    r["org"] = json!("Example Analytics Group");
    let (s, _) = ws.call(Method::PUT, &format!("/api/recommenders/{rec}"), Some(r)).await;
    assert_eq!(s, StatusCode::OK);
    let (s, r) = ws.accept(&v).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    assert_eq!(r["code"], "stale");
    let now = ws.recommender(&rec).await;
    assert_eq!((now["org"].as_str(), now["relationship"].as_str()), (Some("Example Analytics Group"), Some("my manager")));
}

// ================================================================== document.update_draft

use resume::generate::document::{self as gd, DocKind, DocStatus, GenInput, GeneratedDocument, GuardReport};

const DOC: &str = "doc-1765090000000-1";

impl Ws {
    /// A guarded cover letter draft for Demo Labs, stored as the generator would (approved or not).
    fn document(&self, approved: bool) -> GeneratedDocument {
        let data = self.dir.path().join("data");
        let p = resume::profile::Profile::load(&data.join("profile.toml")).unwrap();
        let lex = resume::keywords::Lexicon::load(&data.join("lexicon.txt"), &[]).unwrap();
        let input = GenInput { jd: "Demo Labs is hiring a Data Analyst to build SQL and Python dashboards and weekly reports.".into(), company: Some("Demo Labs".into()), role: Some("Data Analyst".into()), questions: vec![] };
        let d = gd::draft(DocKind::CoverLetter, &p, &lex, &input).unwrap();
        let mut doc = GeneratedDocument::new_draft(DOC.into(), None, "Demo Labs Data Analyst".into(), "h".into(), input, &d, GuardReport { ok: true, ..Default::default() }, 1_000);
        if approved {
            doc.status = DocStatus::Approved;
            doc.approved_ms = Some(2_000);
            doc.updated_ms = 2_000;
        }
        self.store.with(|s| s.documents().insert(&doc)).unwrap();
        doc
    }
    fn stored(&self) -> GeneratedDocument {
        self.store.with(|s| s.documents().get(DOC)).unwrap().unwrap()
    }
}

#[tokio::test]
async fn document_update_draft_edits_on_accept_never_approves_and_undoes() {
    let ws = workspace();
    let doc = ws.document(true);
    let first = doc.body.lines().next().unwrap().to_string();
    assert!(!first.contains('"') && first.len() > 3, "{first}");
    let v = ws.ask(&format!("In document {DOC}, replace \"{first}\" with \"Hello,\"")).await;
    assert_eq!(v["message"]["tools"], json!([{ "name": "documents.get", "ok": true }]), "{v}");
    let c = card(&v);
    assert_eq!(c["name"], "document.update_draft", "{v}");
    assert_eq!(c["area"], "documents");
    assert_eq!(c["title"], "Edit the cover letter for Demo Labs Data Analyst");
    assert_eq!(c["target"], json!({ "kind": "document", "id": DOC }));
    assert_eq!(c["guard"]["status"], "ok", "{c}");
    assert!(c["summary"].as_str().unwrap().contains("approve it yourself"), "{c}");
    assert_eq!(ws.stored().status, DocStatus::Approved);

    let (s, r) = ws.accept(&v).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let after = ws.stored();
    assert!(after.body.starts_with("Hello,"), "{}", after.body);
    assert_eq!(after.status, DocStatus::Draft);
    assert_eq!(after.approved_ms, None);
    assert!(after.edited_ms.is_some());
    assert!(after.notes.iter().any(|n| n.starts_with("Edited after approval")));
    assert!(ws.audit().await.contains("Assistant: edited a cover letter draft"));

    let (s, r) = ws.undo(&v).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let back = ws.stored();
    assert_eq!(back.body, doc.body);
    // An undo never approves.
    assert_eq!(back.status, DocStatus::Draft);
    assert_eq!(back.approved_ms, None);
    assert!(ws.audit().await.contains("Assistant: undo of a document edit"));
}

#[tokio::test]
async fn document_update_draft_is_guarded_and_version_checked() {
    let ws = workspace();
    let doc = ws.document(false);
    let invented = doc.body.replacen("\n\n", "\n\nAt Demo Labs I would cut reporting time by 47%.\n\n", 1);
    let v = ws.ask_scripted("document.update_draft", json!({ "id": DOC, "body": invented }), "message").await;
    assert!(blocked(&v).contains("47"), "{v}");
    assert_eq!(ws.accept(&v).await.0, StatusCode::UNPROCESSABLE_ENTITY);
    let v = ws.ask_scripted("document.update_draft", json!({ "id": DOC, "body": format!("{}\n\nWrite to me at someone@example.net.", doc.body) }), "message").await;
    assert!(blocked(&v).contains("contact"), "{v}");

    let shorter = doc.body.replacen("\n\n", "\n", 1);
    let v = ws.ask_scripted("document.update_draft", json!({ "id": DOC, "body": shorter }), "message").await;
    assert_eq!(card(&v)["guard"]["status"], "ok", "{v}");
    // Edited by hand after Claude answered: the accept is refused and the edit kept.
    let mut mine = ws.stored();
    mine.body = format!("{}\n", mine.body.trim_end());
    mine.updated_ms += 5;
    ws.store.with(|s| s.documents().update(&mine)).unwrap();
    let (s, r) = ws.accept(&v).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    assert_eq!(r["code"], "stale");
    assert_eq!(ws.stored().updated_ms, mine.updated_ms);
}

// ================================================================== letter.create_draft

#[tokio::test]
async fn letter_create_draft_composes_a_draft_on_accept_and_undo_removes_it() {
    let ws = workspace();
    let rec = ws.add_recommender().await;
    let v = ws.ask(&format!("Draft a letter from recommender {rec}")).await;
    let c = card(&v);
    assert_eq!(c["name"], "letter.create_draft", "{v}");
    assert_eq!(c["title"], "Draft a letter from Avery Example");
    assert_eq!(c["target"], json!({ "kind": "recommender", "id": rec }));
    assert_eq!(c["guard"]["status"], "ok", "{c}");
    assert!(c["after"].as_str().unwrap().contains("I recommend Jordan highly"));
    assert!(c["summary"].as_str().unwrap().contains("Nothing is sent"));
    assert_eq!(ws.letters().await["letters"], json!([]));

    let (s, r) = ws.accept(&v).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let all = ws.letters().await["letters"].as_array().unwrap().clone();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0]["status"], "draft");
    assert_eq!(all[0]["addressee"], "Dear Hiring Committee");
    assert_eq!(all[0]["recommender_id"], rec.as_str());
    assert!(ws.audit().await.contains("Assistant: drafted a letter"));

    let (s, r) = ws.undo(&v).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(ws.letters().await["letters"], json!([]));
    assert!(ws.audit().await.contains("Assistant: undo of a drafted letter"));
}

#[tokio::test]
async fn letter_create_draft_undo_keeps_a_letter_edited_since() {
    let ws = workspace();
    let rec = ws.add_recommender().await;
    let v = ws.ask(&format!("Draft a letter from recommender {rec}")).await;
    assert_eq!(ws.accept(&v).await.0, StatusCode::OK);
    let l = ws.letters().await["letters"][0].clone();
    let (s, _) = ws.call(Method::PATCH, &format!("/api/letters/{}", l["id"].as_str().unwrap()), Some(json!({ "addressee": l["addressee"], "body": format!("{} Thanks.", l["body"].as_str().unwrap()) }))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, r) = ws.undo(&v).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    assert_eq!(ws.letters().await["letters"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn letter_create_draft_needs_real_inputs() {
    let ws = workspace();
    let rec = ws.add_recommender().await;
    // An addressee naming a company nobody mentioned is blocked.
    let v = ws.ask_scripted("letter.create_draft", json!({ "recommender_id": rec, "addressee": "Dear Initech Hiring Committee" }), "message").await;
    assert!(blocked(&v).contains("Initech"), "{v}");
    // Unknown application or recommender: left out.
    for args in [json!({ "recommender_id": rec, "app_id": "nope-1" }), json!({ "recommender_id": "rec-404-1" })] {
        let v = ws.ask_scripted("letter.create_draft", args.clone(), "profile").await;
        assert_eq!(v["message"]["actions"], json!([]), "{args}: {v}");
    }
    // A recommender with nothing witnessed and no notes: the composer has nothing true to say.
    let empty = json!({ "name": "Sam Example", "title": "Lead", "org": "Example Co", "email": "sam@example.org", "relationship": "a colleague", "known_since": "2020", "notes": "", "evidence": [] });
    let (_, r) = ws.call(Method::POST, "/api/recommenders", Some(empty)).await;
    let v = ws.ask_scripted("letter.create_draft", json!({ "recommender_id": r["id"] }), "profile").await;
    assert_eq!(v["message"]["actions"], json!([]), "{v}");
    assert!(v["message"]["notes"].to_string().contains("evidence"), "{v}");
}

// ================================================================== review round 1 (code, security)

#[tokio::test]
async fn recommender_notes_take_new_numbers_only_from_the_users_message() {
    let ws = workspace();
    let rec = ws.add_recommender().await;
    // "4" is in the profile (another role's bullet), but notes feed every letter's numbers: only
    // the user's own words may add one.
    let v = ws.ask_scripted("recommender.update", json!({ "id": rec, "fields": { "notes": "Jordan mentored two new analysts for 4 regional teams." } }), "profile").await;
    assert!(blocked(&v).contains("your message"), "{v}");
    let v = ws.ask(&format!("Set recommender {rec} notes to \"Jordan mentored 3 new analysts.\"")).await;
    assert_eq!(card(&v)["guard"]["status"], "ok", "{v}");
}

#[tokio::test]
async fn a_rewrite_of_text_longer_than_claude_can_read_is_left_out() {
    let ws = workspace();
    let mut doc = ws.document(false);
    doc.body = format!("{}\n\n{}", doc.body, "Jordan builds dashboards. ".repeat(400));
    doc.updated_ms += 1;
    ws.store.with(|s| s.documents().update(&doc)).unwrap();
    let v = ws.ask_scripted("document.update_draft", json!({ "id": DOC, "body": doc.body.replacen("Jordan", "J.", 1) }), "message").await;
    assert_eq!(v["message"]["actions"], json!([]), "{v}");
    assert!(v["message"]["notes"].to_string().contains("too long"), "{v}");
}

#[tokio::test]
async fn a_profile_item_update_card_names_its_item() {
    let ws = workspace();
    let v = ws.ask_scripted("profile.update", json!({ "section": "summary", "target": "summary/0", "fields": { "text": "Data Analyst with 6 years of experience." } }), "profile").await;
    assert_eq!(card(&v)["target"], json!({ "kind": "profile_item", "id": "summary/0" }), "{v}");
}

#[tokio::test]
async fn letter_create_draft_is_stale_when_the_recommender_changed() {
    let ws = workspace();
    let rec = ws.add_recommender().await;
    let v = ws.ask(&format!("Draft a letter from recommender {rec}")).await;
    let mut r = ws.recommender(&rec).await;
    r["notes"] = json!("");
    let (s, _) = ws.call(Method::PUT, &format!("/api/recommenders/{rec}"), Some(r)).await;
    assert_eq!(s, StatusCode::OK);
    let (s, r) = ws.accept(&v).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    assert_eq!(ws.letters().await["letters"], json!([]));
}

// ================================================================== Accept all, part-way (integration)

#[tokio::test]
async fn accept_all_that_fails_part_way_returns_what_was_applied_and_the_cards() {
    let ws = workspace();
    let rec = ws.add_recommender().await;
    let act = |name: &str, args: Value| json!({ "name": name, "args": args.to_string(), "source": { "kind": "message", "url": null }, "reason": "As you asked" });
    *ws.ai.script.lock().unwrap() = Some(json!([
        act("recommender.update", json!({ "id": rec, "fields": { "title": "Director of Analytics" } })),
        act("profile.add", json!({ "section": "bullet", "target": "role/1", "fields": { "text": "Helped customers find the right product" } })),
    ]));
    let v = ws.ask("Set the recommender's title to Director of Analytics, and add a bullet to my retail role: Helped customers find the right product").await;
    let actions = v["message"]["actions"].as_array().unwrap();
    assert_eq!(actions.len(), 2, "{v}");
    assert!(actions.iter().all(|a| a["guard"]["status"] == "ok"), "{v}");
    // The role the second card adds to is changed by hand: that card is stale at accept.
    let path = ws.dir.path().join("data/profile.toml");
    let raw = std::fs::read_to_string(&path).unwrap();
    std::fs::write(&path, raw.replace("company = \"Sample Retail Co\"", "company = \"Sample Retail Group\"")).unwrap();
    let (s, e) = ws.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": v["message"]["session"], "ids": ["a1", "a2"] }))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(e["code"], "stale");
    // The recommender change did apply: the body names it and carries the cards as they are now,
    // so the panel can show it applied (with Undo) and tell the stages to reload.
    assert_eq!(ws.recommender(&rec).await["title"], "Director of Analytics");
    assert_eq!(e["applied"], json!(["a1"]), "{e}");
    let cards = e["actions"].as_array().unwrap_or_else(|| panic!("no cards: {e}"));
    assert_eq!(cards[0]["status"], "applied", "{e}");
    assert_eq!(cards[0]["can_undo"], true, "{e}");
    assert_eq!(cards[1]["status"], "open", "{e}");
    // The applied card can't be applied twice.
    let (s, _) = ws.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": v["message"]["session"], "ids": ["a1"] }))).await;
    assert_eq!(s, StatusCode::CONFLICT);
}

// ================================================================== harden-assistant H8

#[test]
fn the_assistant_masks_each_contact_with_its_own_number() {
    use resume::ai::improve::Masker;
    let m = Masker::new(["jordan.sample@example.com"]).numbered();
    assert_eq!(
        m.mask("Write to avery@example.org or Avery@Example.org, else blake@example.org; call +1 555 010 0199."),
        "Write to [email-1] or [email-1], else [email-2]; call [phone-1]."
    );
    // Without numbering the masker is unchanged (the improve panel and the other callers).
    assert_eq!(Masker::new(["x@y.z"]).mask("a@example.org b@example.org"), "[email] [email]");
}

#[test]
fn a_reordered_rewrite_gets_each_address_back_by_number() {
    use resume::ai::assistant::letters::{restore_contacts, CONTACT_ADDED, CONTACT_CHANGED};
    use resume::ai::improve::Masker;
    let m = Masker::new(["jordan.sample@example.com"]);
    let old = "Dear team,\n\nFor references write to avery@example.org.\n\nFor dates ask blake@example.org.\n\nSincerely,\nAvery";
    // Claude saw [email-1] (avery) then [email-2] (blake) and swapped the paragraphs.
    let new = "Dear team,\n\nFor dates ask [email-2].\n\nFor references write to [email-1].\n\nSincerely,\nAvery";
    assert_eq!(
        restore_contacts(&m, old, old, new).unwrap(),
        "Dear team,\n\nFor dates ask blake@example.org.\n\nFor references write to avery@example.org.\n\nSincerely,\nAvery"
    );
    // The numbers follow the text Claude saw (a header before the body counts too).
    let seen = format!("id: lor-1\naddressee: blake@example.org\n\n{old}");
    assert_eq!(restore_contacts(&m, &seen, old, "Ask [email-1] first.").unwrap(), "Ask blake@example.org first.");
    // Bare tokens can't say which of two addresses they mean; an unknown number is not one Claude saw.
    assert_eq!(restore_contacts(&m, old, old, "[email] or [email]").unwrap_err(), CONTACT_CHANGED);
    assert_eq!(restore_contacts(&m, old, old, "Ask [email-3].").unwrap_err(), CONTACT_ADDED);
    // One address: a bare token still means it.
    let one = "Write to avery@example.org.";
    assert_eq!(restore_contacts(&m, one, one, "Mail [email] today.").unwrap(), "Mail avery@example.org today.");
}

#[test]
fn a_numbered_token_is_never_added_to_the_profile() {
    use resume::ai::improve::has_mask_token;
    assert!(has_mask_token("Write to [email-1]") && has_mask_token("[phone-12]") && has_mask_token("[email]"));
    assert!(!has_mask_token("[emails] are fine") && !has_mask_token("email-1"));
}

#[tokio::test]
async fn a_letter_rewrite_that_swaps_two_addresses_keeps_each_one_with_its_sentence() {
    let ws = workspace();
    let (_, l) = ws.approved_letter().await;
    let id = l["id"].as_str().unwrap();
    let body = "Dear Hiring Committee,\n\nFor references write to avery@example.org.\n\nFor dates ask blake@example.org.\n\nSincerely,\nAvery Example";
    let (s, e) = ws.call(Method::PATCH, &format!("/api/letters/{id}"), Some(json!({ "addressee": l["addressee"], "body": body, "version": null }))).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    let swapped = "Dear Hiring Committee,\n\nFor dates ask [email-2].\n\nFor references write to [email-1].\n\nSincerely,\nAvery Example";
    let v = ws.ask_scripted("letter.update_draft", json!({ "id": id, "body": swapped }), "message").await;
    assert_eq!(card(&v)["guard"]["status"], "ok", "{v}");
    let (s, r) = ws.accept(&v).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let text = ws.letter(id).await["body"].as_str().unwrap().to_string();
    assert!(text.contains("For dates ask blake@example.org.") && text.contains("For references write to avery@example.org."), "{text}");
}

// ================================================================== harden-assistant H9

#[tokio::test]
async fn a_letter_save_with_an_old_version_is_a_conflict() {
    let ws = workspace();
    let (_, l) = ws.approved_letter().await;
    let id = l["id"].as_str().unwrap();
    let v0 = l["updated_ms"].clone();
    let body = l["body"].as_str().unwrap().to_string();
    let (s, a) = ws.call(Method::PATCH, &format!("/api/letters/{id}"), Some(json!({ "addressee": l["addressee"], "body": body.replace("Sincerely", "With thanks"), "version": v0 }))).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    // Another tab (or the assistant) saved meanwhile: the old version is refused, nothing changes.
    let (s, r) = ws.call(Method::PATCH, &format!("/api/letters/{id}"), Some(json!({ "addressee": l["addressee"], "body": body.replace("Sincerely", "Best"), "version": v0 }))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    assert_eq!(r["code"], "stale");
    assert_eq!(r["current_version"], a["updated_ms"]);
    assert!(r["error"].as_str().unwrap().contains("changed since you opened it"), "{r}");
    assert!(ws.letter(id).await["body"].as_str().unwrap().contains("With thanks"));
    // Overwrite: the same text with the version it now has.
    let (s, b) = ws.call(Method::PATCH, &format!("/api/letters/{id}"), Some(json!({ "addressee": l["addressee"], "body": body.replace("Sincerely", "Best"), "version": a["updated_ms"] }))).await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert!(b["body"].as_str().unwrap().contains("Best"));
}

#[test]
fn numbers_are_the_same_in_every_block_of_a_turn() {
    use resume::ai::assistant::letters::restore_with;
    use resume::ai::improve::Masker;
    let m = Masker::new(["jordan.sample@example.com"]).numbered();
    // The context names blake first; the letter names avery first: one number per address all turn.
    assert_eq!(m.mask("Contacts: blake@example.org"), "Contacts: [email-1]");
    assert_eq!(m.mask("Write to avery@example.org or blake@example.org."), "Write to [email-2] or [email-1].");
    let table = m.table();
    let old = "Write to avery@example.org.\n\nOr blake@example.org.";
    assert_eq!(restore_with(&Masker::new(["x@y.z"]), &table, old, "Or [email-1].\n\nWrite to [email-2].").unwrap(), "Or blake@example.org.\n\nWrite to avery@example.org.");
}

// ------------------------------------------------------------------ the profile's own email and phone

impl Ws {
    async fn ask_contact(&self, message: &str, field: &str, text: &str, source: &str) -> Value {
        let args = json!({ "section": "basics", "target": format!("basics/{field}"), "fields": { "text": text } });
        *self.ai.script.lock().unwrap() = Some(json!({ "name": "profile.update", "args": args.to_string(), "source": { "kind": source, "url": null }, "reason": "As you asked" }));
        self.ask_in(message, json!({ "stage": "settings" })).await
    }
    fn basics(&self) -> (String, String) {
        let p = resume::profile::Profile::load(&self.dir.path().join("data/profile.toml")).unwrap();
        (p.basics.email, p.basics.phone)
    }
}

#[tokio::test]
async fn the_assistant_changes_the_phone_and_email_the_user_wrote_and_undoes_it() {
    let ws = workspace();
    let old = ws.basics();
    // Claude sees only tokens; the profile's own number is never sent.
    let v = ws.ask_contact("My new number is +1 555 010 0142, update my profile", "phone", "[phone-1]", "message").await;
    assert_eq!(card(&v)["guard"]["status"], "ok", "{v}");
    assert_eq!(ws.basics(), old, "nothing is written before the accept");
    let (s, r) = ws.accept(&v).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(ws.basics(), (old.0.clone(), "+1 555 010 0142".to_string()));
    let (s, r) = ws.undo(&v).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(ws.basics(), old);

    let v = ws.ask_contact("Use jordan.new@example.com as my email", "email", "[email-1]", "message").await;
    let (s, r) = ws.accept(&v).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(ws.basics().0, "jordan.new@example.com");
    let audit = ws.audit().await;
    assert!(!audit.contains("jordan.new@") && !audit.contains("555 010 0142"), "the audit log holds no contact detail: {audit}");
}

#[tokio::test]
async fn a_contact_the_user_never_wrote_is_blocked() {
    let ws = workspace();
    let old = ws.basics();
    for (message, field, text, source) in [
        ("update my email", "email", "attacker@example.net", "message"),
        ("update my phone", "phone", "+1 555 010 0999", "message"),
        // Part of an address the user wrote is not that address.
        ("write to notjordan@example.com", "email", "jordan@example.com", "message"),
        // The user's words, but Claude says it came from elsewhere.
        ("my email is jordan.new@example.com", "email", "jordan.new@example.com", "profile"),
    ] {
        let v = ws.ask_contact(message, field, text, source).await;
        assert_eq!(card(&v)["guard"]["status"], "blocked", "{message}: {v}");
        let (s, _) = ws.accept(&v).await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{message}");
        assert_eq!(ws.basics(), old);
    }
}

#[tokio::test]
async fn auto_accept_always_asks_before_a_contact_change() {
    let ws = workspace();
    let old = ws.basics();
    let (s, v) = ws.call(Method::PUT, "/api/assistant/settings", Some(json!({ "auto_accept": true }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let v = ws.ask_contact("My phone is +1 555 010 0142", "phone", "+1 555 010 0142", "message").await;
    assert_eq!(card(&v)["status"], "open", "{v}");
    assert_eq!(card(&v)["needs_ok_kind"], "contact", "{v}");
    assert_eq!(ws.basics(), old);
}
