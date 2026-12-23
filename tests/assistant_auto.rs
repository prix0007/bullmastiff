//! Auto-accept (add-assistant-auto-accept AA1-AA5): the setting, the eligibility matrix, the server
//! applying eligible cards through the manual accept path (backup, audit `auto: true`, Undo), the
//! cards that still ask, the caps, Undo all and the hard limits.
//! Every test runs on its own temporary data directory with the FICTIONAL Jordan Sample profile.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::assistant::auto::{ask_reason, Ask, Facts, AUTO_DAILY_CAP, MAX_AUTO_PER_TURN};
use resume::ai::web::WebEvent;
use resume::ai::{Fake, Provider};
use resume::engine::{Output, Paths, Report, TailorOpts};
use resume::mail::{FakeMailer, MemorySecrets};
use resume::server::{router, AppConfig, AppState, EditorConfig, OutreachConfig, PrivacyConfig};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

// ------------------------------------------------------------------ the matrix (pure)

fn safe() -> Facts<'static> {
    Facts { name: "profile.update", turn_cap: MAX_AUTO_PER_TURN, day_left: u32::MAX, ..Default::default() }
}

#[test]
fn eligibility_matrix() {
    assert_eq!(ask_reason(&safe()), None, "a safe card is auto-accepted");
    let cases: Vec<(Facts, Ask)> = vec![
        (Facts { destructive: true, ..safe() }, Ask::Destructive),
        (Facts { blocked: true, ..safe() }, Ask::Blocked),
        (Facts { alone: true, ..safe() }, Ask::Alone),
        (Facts { contact: true, ..safe() }, Ask::Contact),
        (Facts { second_prefs: true, ..safe() }, Ask::OneAtATime),
        (Facts { stale: Some("This line changed since."), ..safe() }, Ask::Stale("This line changed since.".into())),
        (Facts { held: Some("letter"), ..safe() }, Ask::Held("letter".into())),
        (Facts { turn_used: MAX_AUTO_PER_TURN, ..safe() }, Ask::TurnCap(MAX_AUTO_PER_TURN)),
        (Facts { day_left: 0, ..safe() }, Ask::DailyCap),
        (Facts { web: true, ..safe() }, Ask::Web),
        (Facts { no_undo: true, ..safe() }, Ask::NoUndo),
        (Facts { name: "email.send", ..safe() }, Ask::Forbidden),
        // assistant-full-coverage C3: a user-gated name is its own class, never applied by itself.
        (Facts { name: "letter.approve", ..safe() }, Ask::UserGated),
        (Facts { user_gated: true, ..safe() }, Ask::UserGated),
        (Facts { name: "application.submit", ..safe() }, Ask::Forbidden),
        (Facts { name: "data.delete_all", ..safe() }, Ask::Forbidden),
    ];
    for (f, want) in cases {
        assert_eq!(ask_reason(&f), Some(want.clone()), "{f:?}");
        assert!(!want.text().is_empty(), "{want:?} says why");
    }
    // A blocked remove is blocked first: it can never be applied.
    assert_eq!(ask_reason(&Facts { blocked: true, destructive: true, ..safe() }), Some(Ask::Blocked));
    // Forbidden wins over everything.
    assert_eq!(ask_reason(&Facts { name: "application.submit", blocked: true, ..safe() }), Some(Ask::Forbidden));
    // User-gated is checked right after: before blocked, destructive and the rest.
    assert_eq!(ask_reason(&Facts { name: "contact.delete", blocked: true, destructive: true, ..safe() }), Some(Ask::UserGated));
    assert_eq!(Ask::Destructive.text(), "it removes or replaces something");
    assert_eq!(Ask::Held("letter".into()).text(), "you have unsaved edits to this letter");
    assert_eq!(Ask::DailyCap.text(), "today's Auto-accept limit is reached");
    // Review round 1 (security): a turn that read the web never writes without a click.
    assert_eq!(Ask::Web.text(), "Claude read the web in this answer: check it first");
    assert_eq!(Ask::NoUndo.text(), "it can't be undone");
}

#[test]
fn hard_limits_no_registry_action_is_forbidden_or_auto_accepts_a_forbidden_name() {
    for a in resume::ai::assistant::ACTIONS {
        assert!(!resume::ai::assistant::is_forbidden(a.name), "{} is a forbidden action", a.name);
    }
    for name in ["email.send", "outreach.send", "application.submit", "apply_to.job", "auto_apply.start", "data.delete_all", "jobs.bulk_delete", "account.password", "mail.token", "contacts.delete_all"] {
        assert_eq!(ask_reason(&Facts { name, ..safe() }), Some(Ask::Forbidden), "{name}");
    }
    // assistant-full-coverage C3: sends, approvals and deletes of one item are user-gated: proposed
    // only, never auto-accepted even when the card's facts say nothing else.
    for name in resume::ai::assistant::USER_GATED {
        assert_eq!(ask_reason(&Facts { name, ..safe() }), Some(Ask::UserGated), "{name}");
    }
}

// ------------------------------------------------------------------ over HTTP

/// The fake assistant, or a scripted answer (the next actions, set with `Ws::script`).
#[derive(Default)]
struct Ai {
    script: Mutex<Option<Value>>,
    /// Web events the next scripted answer reports (a search).
    web: Mutex<Vec<WebEvent>>,
}

impl Provider for Ai {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        Ok(self.complete_web(req)?.0)
    }
    fn complete_web(&self, req: &resume::ai::Request) -> anyhow::Result<(Value, Vec<WebEvent>)> {
        if let Some(a) = self.script.lock().unwrap().take() {
            let actions = if a.is_array() { a } else { json!([a]) };
            let web = std::mem::take(&mut *self.web.lock().unwrap());
            return Ok((json!({ "reply": "Here it is.", "tool_calls": [], "actions": actions }), web));
        }
        Fake.complete_web(req)
    }
}

struct Ws {
    dir: tempfile::TempDir,
    app: Router,
    state: AppState,
    ai: Arc<Ai>,
}

fn scripted(name: &str, args: Value) -> Value {
    json!({ "name": name, "args": args.to_string(), "source": { "kind": "message", "url": null }, "reason": "As you asked" })
}

impl Ws {
    fn profile(&self) -> resume::profile::Profile {
        resume::profile::Profile::load(&self.dir.path().join("data/profile.toml")).unwrap()
    }
    fn profile_path(&self) -> PathBuf {
        self.dir.path().join("data/profile.toml")
    }
    fn backups(&self) -> usize {
        std::fs::read_dir(self.dir.path().join("data/profile.backups")).map(|r| r.filter_map(Result::ok).filter(|e| e.path().extension().is_some_and(|x| x == "toml")).count()).unwrap_or(0)
    }
    async fn call(&self, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        call(&self.app, req(method, uri, body, false)).await
    }
    async fn set_auto(&self, on: bool) {
        let (s, v) = self.call(Method::PUT, "/api/assistant/settings", Some(json!({ "auto_accept": on }))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        assert_eq!(v["auto_accept"], on);
    }
    /// One turn as the panel runs it: the answer, then (harden-assistant H4a) the confirmation of
    /// the cards Auto-accept held until the panel says what is unsaved now (the same keys here).
    async fn ask_with(&self, message: &str, extra: Value) -> Value {
        let mut v = self.turn(message, extra.clone()).await;
        let deferred = v["message"]["auto"]["deferred"].as_array().cloned().unwrap_or_default();
        if !deferred.is_empty() {
            let (s, c) = self.confirm(&v, extra.get("unsaved").cloned().unwrap_or(json!([]))).await;
            assert_eq!(s, StatusCode::OK, "{c}");
            v["message"]["actions"] = c["actions"].clone();
            let mut applied = v["message"]["auto"]["applied"].as_array().cloned().unwrap_or_default();
            applied.extend(c["applied"].as_array().cloned().unwrap_or_default());
            v["message"]["auto"]["applied"] = json!(applied);
        }
        v
    }
    /// The turn alone (no confirmation).
    async fn turn(&self, message: &str, extra: Value) -> Value {
        let mut body = json!({ "message": message, "context": { "stage": "settings" } });
        for (k, v) in extra.as_object().cloned().unwrap_or_default() {
            body[k] = v;
        }
        let (s, v) = self.call(Method::POST, "/api/assistant", Some(body)).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        v
    }
    async fn confirm(&self, v: &Value, unsaved: Value) -> (StatusCode, Value) {
        self.call(Method::POST, "/api/assistant/auto-confirm", Some(json!({ "session": v["message"]["session"], "unsaved": unsaved }))).await
    }
    async fn ask(&self, message: &str) -> Value {
        self.ask_with(message, json!({})).await
    }
    async fn ask_script(&self, actions: Value) -> Value {
        *self.ai.script.lock().unwrap() = Some(actions);
        self.ask("please").await
    }
    async fn audit(&self) -> Value {
        self.call(Method::GET, "/api/audit-log?kind=profile_edit", None).await.1
    }
    async fn letter(&self, id: &str) -> Value {
        let all = self.call(Method::GET, "/api/letters", None).await.1;
        all["letters"].as_array().unwrap().iter().find(|l| l["id"] == id).cloned().unwrap_or(Value::Null)
    }
    async fn approved_letter(&self) -> Value {
        let rec = json!({ "name": "Avery Example", "title": "Analytics Manager", "org": "Example Analytics", "email": "avery@example.org",
            "relationship": "my manager", "known_since": "2019", "notes": "Jordan mentored two new analysts.", "evidence": ["exp/0/b/0"] });
        let (s, r) = self.call(Method::POST, "/api/recommenders", Some(rec)).await;
        assert_eq!(s, StatusCode::OK, "{r}");
        let (s, l) = self.call(Method::POST, "/api/letters/generate", Some(json!({ "recommender_id": r["id"] }))).await;
        assert_eq!(s, StatusCode::OK, "{l}");
        let (s, l) = self.call(Method::POST, &format!("/api/letters/{}/approve", l["id"].as_str().unwrap()), Some(json!({ "confirm": true, "version": l["updated_ms"] }))).await;
        assert_eq!(s, StatusCode::OK, "{l}");
        l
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
    let ai = Arc::new(Ai::default());
    state.enable_editor(EditorConfig { paths: paths.clone(), backups: data.join("profile.backups"), assistant: Some(ai.clone() as Arc<dyn Provider>), claude_bin: None }).unwrap();
    state
        .enable_outreach(OutreachConfig { paths, mailer: Arc::new(FakeMailer::default()), secrets: Arc::new(MemorySecrets::default()), polisher: None, poll_every: None })
        .unwrap();
    state.enable_privacy(PrivacyConfig { data_dir: data.clone(), profile: data.join("profile.toml") }).unwrap();
    Ws { dir, app: router(state.clone()), state, ai }
}

fn req(method: Method, uri: &str, body: Option<Value>, tutorial: bool) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:7878");
    if tutorial {
        b = b.header("X-Resume-Tutorial", "assistant-intro");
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
const TWO: &str = "Tighten my summary. Add a role: Frontend Engineer at Demo Labs, Remote, 2016 -- 2018. Built the checkout page";
const FIRST_SENTENCE: &str = "Data Analyst with 6 years of experience turning messy spreadsheets into clear weekly reports.";

#[tokio::test]
async fn the_setting_is_off_by_default_saved_and_refused_in_a_tutorial() {
    let ws = workspace();
    let (_, st) = ws.call(Method::GET, "/api/assistant/status", None).await;
    assert_eq!(st["auto_accept"], false, "{st}");
    ws.set_auto(true).await;
    let (_, st) = ws.call(Method::GET, "/api/assistant/status", None).await;
    assert_eq!(st["auto_accept"], true);
    // Survives a new server on the same data (the setting is in the store, not in memory).
    let again = router(ws.state.clone());
    let (_, st) = call(&again, req(Method::GET, "/api/assistant/status", None, false)).await;
    assert_eq!(st["auto_accept"], true);
    let (s, _) = ws.call(Method::PUT, "/api/assistant/settings", Some(json!({ "auto_accept": "yes" }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = call(&ws.app, req(Method::PUT, "/api/assistant/settings", Some(json!({ "auto_accept": false })), true)).await;
    assert_eq!(s, StatusCode::CONFLICT, "a tutorial never changes the real setting");
    ws.set_auto(false).await;
}

#[tokio::test]
async fn off_applies_nothing() {
    let ws = workspace();
    let v = ws.ask("tighten my summary").await;
    let c = card(&v, 0);
    assert_eq!(c["status"], "open", "{c}");
    assert_eq!(c["auto"], false);
    assert_eq!(c["needs_ok"], Value::Null);
    assert_eq!(ws.backups(), 0);
    assert_ne!(ws.profile().summaries[0].text, FIRST_SENTENCE);
}

#[tokio::test]
async fn on_applies_a_profile_update_with_backup_audit_and_undo() {
    let ws = workspace();
    ws.set_auto(true).await;
    let v = ws.ask("tighten my summary").await;
    let c = card(&v, 0);
    assert_eq!(c["status"], "applied", "{v}");
    assert_eq!(c["auto"], true);
    assert_eq!(c["can_undo"], true);
    assert_eq!(v["message"]["auto"]["applied"], json!(["a1"]));
    assert_eq!(ws.profile().summaries[0].text, FIRST_SENTENCE);
    assert_eq!(ws.backups(), 1, "the same backup as a manual accept");
    let log = ws.audit().await;
    assert_eq!(log["entries"][0]["summary"], "Assistant: 1 profile change");
    assert_eq!(log["entries"][0]["auto"], true, "{log}");
    // Saved in the thread as applied.
    let (_, t) = ws.call(Method::GET, &format!("/api/assistant/threads/{}", v["thread"].as_str().unwrap()), None).await;
    assert_eq!(t["messages"][1]["actions"][0]["status"], "applied");
    assert_eq!(t["messages"][1]["actions"][0]["auto"], true);
    // The same Undo.
    let (s, u) = ws.call(Method::POST, "/api/assistant/undo", Some(json!({ "session": v["message"]["session"], "id": "a1" }))).await;
    assert_eq!(s, StatusCode::OK, "{u}");
    assert_ne!(ws.profile().summaries[0].text, FIRST_SENTENCE);
    assert_eq!(ws.backups(), 0);
    // A manual accept is audited without the flag.
    ws.set_auto(false).await;
    let v = ws.ask("tighten my summary").await;
    let (s, _) = ws.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": v["message"]["session"], "ids": ["a1"] }))).await;
    assert_eq!(s, StatusCode::OK);
    let log = ws.audit().await;
    assert_eq!(log["entries"][0]["summary"], "Assistant: 1 profile change");
    assert_eq!(log["entries"][0]["auto"], false, "{log}");
}

#[tokio::test]
async fn removes_and_blocked_cards_still_ask() {
    let ws = workspace();
    ws.set_auto(true).await;
    let v = ws.ask("Remove the role at Sample Retail Co.").await;
    let c = card(&v, 0);
    assert_eq!(c["destructive"], true);
    assert_eq!(c["status"], "open", "{c}");
    assert_eq!(c["needs_ok"], "it removes or replaces something");
    assert_eq!(c["needs_ok_kind"], "destructive", "a reason code, so the panel can skip reasons with their own note");
    assert_eq!(ws.profile().experience.len(), 2);
    let v = ws.ask("make my first role stronger FAKE_FABRICATE").await;
    let c = card(&v, 0);
    assert_eq!(c["guard"]["status"], "blocked");
    assert_eq!(c["status"], "open");
    assert_eq!(c["auto"], false);
    assert_eq!(c["needs_ok"], "the fact check blocked it");
    assert_eq!(ws.backups(), 0, "a blocked card is never applied");
}

#[tokio::test]
async fn alone_and_a_second_preferences_change_still_ask() {
    let ws = workspace();
    ws.set_auto(true).await;
    *ws.ai.script.lock().unwrap() = Some(scripted("watchlist.add", json!({ "company": "greenhouse:demo-labs" })));
    let v = ws.ask("Watch greenhouse:demo-labs").await;
    let c = card(&v, 0);
    assert_eq!(c["alone"], true, "{v}");
    assert_eq!(c["status"], "open");
    assert_eq!(c["needs_ok"], "one listing or company at a time");
    let v = ws.ask_script(json!([scripted("preferences.set", json!({ "locations": ["Springfield"] })), scripted("preferences.set", json!({ "remote_only": true }))])).await;
    assert_eq!(card(&v, 0)["status"], "applied", "{v}");
    assert_eq!(card(&v, 1)["status"], "open");
    assert_eq!(card(&v, 1)["needs_ok"], "one preferences change at a time");
}

#[tokio::test]
async fn held_letters_ask_and_an_approved_letter_becomes_a_draft_saying_so() {
    let ws = workspace();
    ws.set_auto(true).await;
    let l = ws.approved_letter().await;
    let id = l["id"].as_str().unwrap();
    let ask = format!("In letter {id}, replace \"I recommend Jordan highly\" with \"I recommend Jordan without reservation\"");
    // The open editor has unsaved edits to this letter: the card waits.
    let v = ws.ask_with(&ask, json!({ "context": { "stage": "letters" }, "unsaved": [format!("letter:{id}")] })).await;
    let c = card(&v, 0);
    assert_eq!(c["status"], "open", "{v}");
    assert_eq!(c["needs_ok"], "you have unsaved edits to this letter");
    assert_eq!(c["needs_ok_kind"], "held");
    assert_eq!(ws.letter(id).await["status"], "approved");
    // Without unsaved edits it goes through, and says the letter is a draft again.
    let v = ws.ask_with(&ask, json!({ "context": { "stage": "letters" } })).await;
    let c = card(&v, 0);
    assert_eq!(c["status"], "applied", "{v}");
    assert!(c["demotes"].as_str().unwrap_or_default().contains("draft again"), "{c}");
    assert_eq!(ws.letter(id).await["status"], "draft");
    // A bad unsaved list is refused.
    let (s, _) = ws.call(Method::POST, "/api/assistant", Some(json!({ "message": "hi", "unsaved": ["x".repeat(300)] }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn the_turn_and_daily_caps() {
    let ws = workspace();
    ws.set_auto(true).await;
    ws.state.assistant().set_auto_turn_cap(1);
    let v = ws.ask(TWO).await;
    assert_eq!(card(&v, 0)["status"], "applied", "{v}");
    assert_eq!(card(&v, 1)["status"], "open");
    assert_eq!(card(&v, 1)["needs_ok"], "Auto-accept applies at most 1 change per turn");
    ws.state.assistant().set_auto_turn_cap(0);
    ws.state.assistant().set_auto_daily_cap(2);
    let (_, st) = ws.call(Method::GET, "/api/assistant/status", None).await;
    assert_eq!(st["auto_usage"]["used"], 1, "{st}");
    let v = ws.ask(ADD.replace("Demo Labs", "Sample Studio").as_str()).await;
    assert_eq!(card(&v, 0)["status"], "applied");
    let v = ws.ask(ADD.replace("Demo Labs", "Example Works").as_str()).await;
    assert_eq!(card(&v, 0)["status"], "open", "{v}");
    assert_eq!(card(&v, 0)["needs_ok"], "today's Auto-accept limit is reached");
}

#[tokio::test]
async fn undo_all_undoes_the_turn_newest_first_and_names_what_it_cannot() {
    let ws = workspace();
    ws.set_auto(true).await;
    let before = ws.profile();
    let v = ws.ask(TWO).await;
    assert_eq!(card(&v, 0)["status"], "applied", "{v}");
    assert_eq!(card(&v, 1)["status"], "applied");
    assert_eq!(ws.profile().experience.len(), 3);
    let session = &v["message"]["session"];
    let (s, u) = ws.call(Method::POST, "/api/assistant/undo-all", Some(json!({ "session": session }))).await;
    assert_eq!(s, StatusCode::OK, "{u}");
    let mut undone: Vec<String> = serde_json::from_value(u["undone"].clone()).unwrap();
    undone.sort();
    assert_eq!(undone, vec!["a1", "a2"]);
    assert_eq!(u["failed"], json!([]));
    assert_eq!(u["actions"][0]["status"], "open");
    assert_eq!(ws.profile().experience.len(), before.experience.len());
    assert_eq!(ws.profile().summaries[0].text, before.summaries[0].text);
    // Nothing left to undo: an empty, successful answer.
    let (s, u) = ws.call(Method::POST, "/api/assistant/undo-all", Some(json!({ "session": session }))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(u["undone"], json!([]));
    // A profile changed by hand since can't be undone: Undo all says which.
    let v = ws.ask("tighten my summary").await;
    let raw = std::fs::read_to_string(ws.profile_path()).unwrap();
    std::fs::write(ws.profile_path(), format!("{raw}\n# edited by hand\n")).unwrap();
    let (s, u) = ws.call(Method::POST, "/api/assistant/undo-all", Some(json!({ "session": v["message"]["session"] }))).await;
    assert_eq!(s, StatusCode::OK, "{u}");
    assert_eq!(u["undone"], json!([]));
    assert_eq!(u["failed"][0]["id"], "a1");
    assert!(u["failed"][0]["error"].as_str().unwrap().contains("changed since"), "{u}");
    // Only auto-accepted cards: a manual accept is left alone.
    ws.set_auto(false).await;
    let v = ws.ask(ADD).await;
    ws.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": v["message"]["session"], "ids": ["a1"] }))).await;
    let (_, u) = ws.call(Method::POST, "/api/assistant/undo-all", Some(json!({ "session": v["message"]["session"] }))).await;
    assert_eq!(u["undone"], json!([]));
    assert_eq!(u["actions"][0]["status"], "applied");
}

#[tokio::test]
async fn hard_limits_hold_with_auto_accept_on() {
    let ws = workspace();
    ws.set_auto(true).await;
    let before = std::fs::read_to_string(ws.profile_path()).unwrap();
    let v = ws
        .ask_script(json!([
            scripted("email.send", json!({ "to": "someone" })),
            scripted("letter.approve", json!({ "id": "lor-1" })),
            scripted("application.submit", json!({ "id": "app-1" })),
            scripted("data.delete_all", json!({})),
            scripted("account.password", json!({ "value": "x" })),
        ]))
        .await;
    assert_eq!(v["message"]["actions"], json!([]), "{v}");
    assert_eq!(v["message"]["auto"]["applied"], json!([]));
    assert_eq!(std::fs::read_to_string(ws.profile_path()).unwrap(), before);
    let (_, log) = ws.call(Method::GET, "/api/audit-log", None).await;
    assert!(!log["entries"].as_array().unwrap().iter().any(|e| e["auto"] == true), "{log}");
}

// ------------------------------------------------------------------ review round 1

#[tokio::test]
async fn a_turn_that_read_the_web_still_asks() {
    let ws = workspace();
    ws.set_auto(true).await;
    *ws.ai.web.lock().unwrap() = vec![WebEvent::Searched { query: "data analyst headlines".into(), results: vec![] }];
    *ws.ai.script.lock().unwrap() = Some(scripted("profile.add", json!({ "section": "headline", "fields": { "text": "Data Analyst" } })));
    let v = ws.ask("Add a headline: Data Analyst. Search the web for data analyst headlines").await;
    let c = card(&v, 0);
    assert_eq!(c["guard"]["status"], "ok", "{v}");
    assert_eq!(c["status"], "open", "{v}");
    assert_eq!(c["needs_ok_kind"], "web");
    assert_eq!(ws.backups(), 0);
}

#[tokio::test]
async fn turning_it_on_or_off_is_audited() {
    let ws = workspace();
    ws.set_auto(true).await;
    ws.set_auto(false).await;
    let log = ws.audit().await.to_string();
    assert!(log.contains("Assistant: Auto-accept turned on"), "{log}");
    assert!(log.contains("Assistant: Auto-accept turned off"), "{log}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_turns_at_once_never_pass_the_daily_cap() {
    let ws = workspace();
    ws.set_auto(true).await;
    ws.state.assistant().set_auto_daily_cap(1);
    let a = ADD.replace("Demo Labs", "Sample Studio");
    let b = ADD.replace("Demo Labs", "Example Works");
    let (x, y) = tokio::join!(ws.ask(&a), ws.ask(&b));
    let applied = [x, y].iter().filter(|v| card(v, 0)["status"] == "applied").count();
    assert_eq!(applied, 1, "the daily cap is reserved before applying");
    let (_, st) = ws.call(Method::GET, "/api/assistant/status", None).await;
    assert_eq!(st["auto_usage"]["used"], 1);
}

// ------------------------------------------------------------------ harden-assistant H4

#[tokio::test]
async fn unsaved_edits_are_checked_again_when_auto_accept_applies() {
    let ws = workspace();
    ws.set_auto(true).await;
    let l = ws.approved_letter().await;
    let id = l["id"].as_str().unwrap();
    let ask = format!("In letter {id}, replace \"I recommend Jordan highly\" with \"I recommend Jordan without reservation\"");
    // Nothing was unsaved when the message was sent: the letter card still waits for the panel.
    let v = ws.turn(&ask, json!({ "context": { "stage": "letters" } })).await;
    assert_eq!(v["message"]["auto"]["deferred"], json!(["a1"]), "{v}");
    assert_eq!(card(&v, 0)["status"], "open");
    assert_eq!(ws.letter(id).await["status"], "approved", "nothing is written before the panel confirms");
    // Meanwhile the user started editing it: the confirmation says so, and the card asks.
    let (s, c) = ws.confirm(&v, json!([format!("letter:{id}")])).await;
    assert_eq!(s, StatusCode::OK, "{c}");
    assert_eq!(c["applied"], json!([]));
    assert_eq!(c["actions"][0]["status"], "open");
    assert_eq!(c["actions"][0]["needs_ok_kind"], "held");
    assert_eq!(ws.letter(id).await["status"], "approved");
    // A second confirmation changes nothing (it is one-shot).
    let (_, c) = ws.confirm(&v, json!([])).await;
    assert_eq!(c["applied"], json!([]));
    assert_eq!(ws.letter(id).await["status"], "approved");
    // Nothing unsaved at confirmation: it applies.
    let v = ws.turn(&ask, json!({ "context": { "stage": "letters" } })).await;
    let (_, c) = ws.confirm(&v, json!([])).await;
    assert_eq!(c["applied"], json!(["a1"]), "{c}");
    assert_eq!(c["actions"][0]["auto"], true);
    assert_eq!(ws.letter(id).await["status"], "draft");
    // Off by then: nothing applies.
    let v = ws.turn(&ask.replace("without reservation", "with confidence"), json!({ "context": { "stage": "letters" } })).await;
    ws.set_auto(false).await;
    let (_, c) = ws.confirm(&v, json!([])).await;
    assert_eq!(c["applied"], json!([]), "{c}");
    // A bad confirmation is refused.
    let (s, _) = ws.confirm(&v, json!(["x".repeat(300)])).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn profile_cards_wait_for_an_open_profile_editor() {
    let ws = workspace();
    ws.set_auto(true).await;
    let v = ws.turn("tighten my summary", json!({})).await;
    assert_eq!(v["message"]["auto"]["deferred"], json!(["a1"]), "{v}");
    // Any profile line with unsaved edits holds every profile card: the write reloads the editor.
    let (_, c) = ws.confirm(&v, json!(["profile_item:exp/0/b/1"])).await;
    assert_eq!(c["actions"][0]["status"], "open", "{c}");
    assert_eq!(c["actions"][0]["needs_ok"], "you have unsaved edits to your profile");
    assert_eq!(ws.backups(), 0);
}

#[tokio::test]
async fn application_notes_wait_for_an_open_notes_editor() {
    let ws = workspace();
    ws.set_auto(true).await;
    let (s, r) = ws.call(Method::POST, "/api/runs", Some(json!({ "jd": "Data analyst wanted", "job": "Demo Labs Analyst" }))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{r}");
    let mut id = String::new();
    for _ in 0..200 {
        let (_, apps) = ws.call(Method::GET, "/api/applications", None).await;
        if let Some(a) = apps.as_array().and_then(|a| a.first()) {
            id = a["id"].as_str().unwrap().to_string();
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    *ws.ai.script.lock().unwrap() = Some(scripted("application.add_note", json!({ "id": id, "text": "Call back on Friday" })));
    let v = ws.turn("Note: call back on Friday", json!({ "context": { "stage": "pipeline" } })).await;
    let c = card(&v, 0);
    assert_eq!(c["target"], json!({ "kind": "application", "id": id }), "{c}");
    let (_, c) = ws.confirm(&v, json!([format!("application:{id}")])).await;
    assert_eq!(c["actions"][0]["status"], "open", "{c}");
    assert_eq!(c["actions"][0]["needs_ok_kind"], "held");
}

#[tokio::test]
async fn auto_accept_and_undo_take_the_claim_a_manual_accept_takes() {
    let ws = workspace();
    ws.set_auto(true).await;
    // A card another accept is writing is never auto-accepted.
    let v = ws.turn("tighten my summary", json!({})).await;
    let session = v["message"]["session"].as_str().unwrap();
    assert!(ws.state.assistant().claim_for_test(session, "a1"));
    let (_, c) = ws.confirm(&v, json!([])).await;
    assert_eq!(c["applied"], json!([]), "{c}");
    assert_eq!(c["actions"][0]["needs_ok_kind"], "busy");
    assert_eq!(ws.backups(), 0);
    ws.state.assistant().release_for_test(session, "a1");
    // An applied card being undone elsewhere: Undo and Undo all refuse it.
    let v = ws.ask("tighten my summary").await;
    assert_eq!(card(&v, 0)["status"], "applied", "{v}");
    let session = v["message"]["session"].as_str().unwrap();
    assert!(ws.state.assistant().claim_for_test(session, "a1"));
    let (s, u) = ws.call(Method::POST, "/api/assistant/undo", Some(json!({ "session": session, "id": "a1" }))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{u}");
    assert_eq!(u["code"], "busy");
    let (s, u) = ws.call(Method::POST, "/api/assistant/undo-all", Some(json!({ "session": session }))).await;
    assert_eq!(s, StatusCode::OK, "{u}");
    assert_eq!(u["undone"], json!([]));
    assert_eq!(u["failed"][0]["id"], "a1");
    assert_eq!(ws.profile().summaries[0].text, FIRST_SENTENCE, "nothing was undone");
    // A manual accept of a card being undone is refused too.
    ws.state.assistant().release_for_test(session, "a1");
    let (s, _) = ws.call(Method::POST, "/api/assistant/undo", Some(json!({ "session": session, "id": "a1" }))).await;
    assert_eq!(s, StatusCode::OK);
}

#[tokio::test]
async fn the_draft_again_note_is_decided_when_the_change_applies() {
    let ws = workspace();
    // The card is made while the recommender has no approved letter…
    let rec = json!({ "name": "Avery Example", "title": "Analytics Manager", "org": "Example Analytics", "email": "avery@example.org",
        "relationship": "my manager", "known_since": "2019", "notes": "Jordan mentored two new analysts.", "evidence": ["exp/0/b/0"] });
    let (_, r) = ws.call(Method::POST, "/api/recommenders", Some(rec)).await;
    let rid = r["id"].as_str().unwrap();
    let (_, l) = ws.call(Method::POST, "/api/letters/generate", Some(json!({ "recommender_id": rid }))).await;
    *ws.ai.script.lock().unwrap() = Some(scripted("recommender.update", json!({ "id": rid, "fields": { "title": "Head of Analytics" } })));
    let v = ws.turn("Avery is now Head of Analytics", json!({ "context": { "stage": "letters" } })).await;
    assert_eq!(card(&v, 0)["demotes"], Value::Null, "{v}");
    // …then a letter is approved before the accept: the note follows what the accept does.
    let (s, a) = ws.call(Method::POST, &format!("/api/letters/{}/approve", l["id"].as_str().unwrap()), Some(json!({ "confirm": true, "version": l["updated_ms"] }))).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    let (s, c) = ws.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": v["message"]["session"], "ids": ["a1"] }))).await;
    assert_eq!(s, StatusCode::OK, "{c}");
    assert!(c["actions"][0]["demotes"].as_str().unwrap_or_default().contains("drafts again"), "{c}");
}

// ------------------------------------------------------------------ harden-assistant H5

#[tokio::test]
async fn a_profile_cards_go_to_item_names_the_lines_current_id() {
    let ws = workspace();
    let p = ws.profile();
    let old = p.experience[0].bullets[1].text.clone();
    let v = ws
        .ask_script(json!([
            scripted("profile.update", json!({ "section": "bullet", "target": "exp/0/b/1", "fields": { "text": format!("{old} Weekly.") } })),
            scripted("profile.move", json!({ "section": "bullet", "target": "exp/0/b/1", "to": 0 })),
        ]))
        .await;
    assert_eq!(card(&v, 0)["goto"]["id"], "exp/0/b/1", "{v}");
    assert_eq!(card(&v, 0)["goto"]["resolved"], true);
    let session = &v["message"]["session"];
    // The move goes first: the line the update rewrites is now the first bullet.
    let (s, r) = ws.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": session, "ids": ["a2"] }))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["actions"][0]["goto"]["id"], "exp/0/b/0", "the open card follows the line: {r}");
    let (s, r) = ws.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": session, "ids": ["a1"] }))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["actions"][0]["goto"]["id"], "exp/0/b/0", "the applied line, found on the server: {r}");
    assert_eq!(r["actions"][0]["goto"]["resolved"], true);
    let (s, r) = ws.call(Method::POST, "/api/assistant/undo", Some(json!({ "session": session, "id": "a1" }))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["actions"][0]["status"], "open");
    assert_eq!(r["actions"][0]["goto"]["id"], "exp/0/b/0", "after an undo too (the old line, still first): {r}");
}

// ------------------------------------------------------------------ harden-assistant H11

async fn an_application(ws: &Ws) -> String {
    let (s, r) = ws.call(Method::POST, "/api/runs", Some(json!({ "jd": "Data analyst wanted", "job": "Demo Labs Analyst" }))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{r}");
    for _ in 0..200 {
        let (_, apps) = ws.call(Method::GET, "/api/applications", None).await;
        if let Some(a) = apps.as_array().and_then(|a| a.first()) {
            return a["id"].as_str().unwrap().to_string();
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    panic!("no application was built");
}

/// Accept all: the second card fails after the first applied. The answer is the failure, naming
/// the card that failed, with what applied shown applied (and undoable) and the rest still open.
async fn part_way(ws: &Ws, v: &Value, failing: &str) -> Value {
    let session = &v["message"]["session"];
    let (s, r) = ws.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": session, "ids": ["a1", "a2"] }))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    assert_eq!(r["code"], "stale", "{r}");
    assert_eq!(r["ids"], json!([failing]), "the card that failed is named: {r}");
    r
}

#[tokio::test]
async fn accept_all_that_fails_part_way_is_handled_in_every_area() {
    let ws = workspace();
    let app = an_application(&ws).await;

    // Pipeline then Jobs: the note applies, the preferences changed by hand since.
    *ws.ai.script.lock().unwrap() = Some(json!([scripted("application.add_note", json!({ "id": app, "text": "Call back on Friday" })), scripted("preferences.set", json!({ "locations": ["Springfield"] }))]));
    let v = ws.ask("Note: Call back on Friday. And only Springfield").await;
    ws.call(Method::PUT, "/api/preferences", Some(json!({ "locations": ["Shelbyville"] }))).await;
    let r = part_way(&ws, &v, "a2").await;
    assert_eq!(r["applied"], json!(["a1"]));
    assert_eq!(r["actions"][0]["status"], "applied");
    assert_eq!(r["actions"][0]["can_undo"], true);
    assert_eq!(r["actions"][1]["status"], "open");
    let (_, a) = ws.call(Method::GET, &format!("/api/applications/{app}"), None).await;
    assert!(a["notes"].as_str().unwrap().contains("Call back on Friday"), "{a}");
    let (s, _) = ws.call(Method::POST, "/api/assistant/undo", Some(json!({ "session": v["message"]["session"], "id": "a1" }))).await;
    assert_eq!(s, StatusCode::OK, "what applied can be undone");

    // Missions: the status moves first, the notes were edited by hand since.
    *ws.ai.script.lock().unwrap() = Some(json!([scripted("mission.set_notes", json!({ "id": app, "notes": "Ask about the team" })), scripted("application.set_status", json!({ "id": app, "status": "interview" }))]));
    let v = ws.ask("Notes: Ask about the team. Move it to interview").await;
    ws.call(Method::PATCH, &format!("/api/applications/{app}"), Some(json!({ "notes": "Mine, typed by hand" }))).await;
    let r = part_way(&ws, &v, "a1").await;
    assert_eq!(r["applied"], json!(["a2"]), "the status change applied before the mission step: {r}");
    assert_eq!(r["actions"][1]["status"], "applied");
    assert_eq!(r["actions"][0]["status"], "open");

    // Profile: the status moves, the summary was edited by hand since.
    let first = ws.profile().summaries[0].text.clone();
    let v = ws.ask_script(json!([scripted("profile.update", json!({ "section": "summary", "target": "summary/0", "fields": { "text": format!("{first} Weekly.") } })), scripted("application.set_status", json!({ "id": app, "status": "offer" }))])).await;
    let raw = std::fs::read_to_string(ws.profile_path()).unwrap();
    std::fs::write(ws.profile_path(), raw.replacen(&first, "Edited by hand.", 1)).unwrap();
    let r = part_way(&ws, &v, "a1").await;
    assert_eq!(r["applied"], json!(["a2"]), "{r}");
    assert_eq!(r["actions"][0]["status"], "open");
    assert_eq!(ws.backups(), 0, "no profile write");

    // Letters: a letter changed since is caught before anything is written.
    let l = ws.approved_letter().await;
    let id = l["id"].as_str().unwrap();
    let body = l["body"].as_str().unwrap().to_string();
    let v = ws.ask_script(json!([scripted("letter.update_draft", json!({ "id": id, "body": body.replace("highly", "without reservation") })), scripted("application.set_status", json!({ "id": app, "status": "rejected" }))])).await;
    ws.call(Method::PATCH, &format!("/api/letters/{id}"), Some(json!({ "addressee": l["addressee"], "body": body.replace("Sincerely", "Best") }))).await;
    let (s, r) = ws.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": v["message"]["session"], "ids": ["a1", "a2"] }))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    assert_eq!(r["ids"], json!(["a1"]));
    let (_, a) = ws.call(Method::GET, &format!("/api/applications/{app}"), None).await;
    assert_eq!(a["status"], "offer", "nothing was written: {a}");
}

#[test]
fn auto_accept_has_no_daily_cap_by_default() {
    // The user's own Claude account: Auto-accept is limited per turn (a runaway guard), not per day.
    assert_eq!(AUTO_DAILY_CAP, 0, "0 means unlimited");
}
