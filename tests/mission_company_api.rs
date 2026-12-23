//! gmail-match-company over HTTP, with the fake mailer's raw inbox and a scripted Claude: the
//! company of every mission (derived once at startup and on the next check, never over the user's
//! own), `PATCH /api/applications/{id} {company}`, the one-shot Claude fallback (a hallucinated
//! company is refused), a pasted-JD mission matched by an acknowledgment that predates it, and the
//! one-time re-evaluation of stored Unmatched rows and rescan of the last 30 days.
//!
//! Every company and person here is fictional.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::{Provider, Purpose};
use resume::editor_api::EditorConfig;
use resume::engine::{Paths, Report};
use resume::mail::{FakeMailer, MemorySecrets};
use resume::server::{router, AppConfig, AppState, OutreachConfig};
use resume::store::app_mail::NewAppMail;
use resume::store::SharedStore;
use resume::tracker::{Application, Event, Status};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

const DAY: u64 = 86_400_000;
/// 10 Dec 2026, 12:00 UTC: when the pasted-JD missions were made.
const MADE: u64 = 1_796_904_000_000;
/// 8 Dec 2026: the acknowledgments, two days before.
const ACK_DATE: &str = "Tue, 08 Dec 2026 10:00:00 +0000";

/// A Claude for the company fallback (by a needle in the prompt, else a default) and the AI match
/// (always "no mission"). It counts the company calls.
struct FakeClaude {
    script: Mutex<Vec<(String, Value)>>,
    otherwise: Mutex<Value>,
    company_calls: Mutex<Vec<String>>,
}

impl FakeClaude {
    fn new() -> Arc<Self> {
        Arc::new(FakeClaude { script: Mutex::new(vec![]), otherwise: Mutex::new(json!({"company": null, "confidence": 0.0})), company_calls: Mutex::new(vec![]) })
    }
    fn on(&self, needle: &str, answer: Value) {
        self.script.lock().unwrap().push((needle.into(), answer));
    }
    fn otherwise(&self, answer: Value) {
        *self.otherwise.lock().unwrap() = answer;
    }
    fn company_calls(&self) -> usize {
        self.company_calls.lock().unwrap().len()
    }
}

impl Provider for FakeClaude {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        let text = req.messages.iter().map(|m| m.content.clone()).collect::<Vec<_>>().join("\n");
        match req.purpose {
            // The role read (jd-title-headline D4) shares the purpose: it is not counted here.
            Purpose::MissionCompany if req.schema.pointer("/properties/role").is_some() => Ok(json!({"role": null, "confidence": 0.0})),
            Purpose::MissionCompany => {
                self.company_calls.lock().unwrap().push(text.clone());
                let hit = self.script.lock().unwrap().iter().find(|(n, _)| text.contains(n.as_str())).map(|(_, v)| v.clone());
                Ok(hit.unwrap_or_else(|| self.otherwise.lock().unwrap().clone()))
            }
            // The email agent answers as the deterministic fake does.
            Purpose::MailAgent => resume::ai::Fake.complete(req),
            p => panic!("not used here: {p:?}"),
        }
    }
}

struct Ws {
    dir: tempfile::TempDir,
    app: Router,
    store: SharedStore,
    mailer: Arc<FakeMailer>,
}

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn open_store(root: &Path) -> SharedStore {
    resume::store::import::open_data_dir(&root.join("data")).unwrap().store
}

/// A pasted-JD mission (no listing) straight into the store, its JD in `jobs/<id>.txt` when given.
fn pasted(store: &SharedStore, root: &Path, id: &str, job: &str, jd: Option<&str>, created_ms: u64) {
    let jd_file = root.join("jobs").join(format!("{id}.txt"));
    if let Some(t) = jd {
        std::fs::create_dir_all(root.join("jobs")).unwrap();
        std::fs::write(&jd_file, t).unwrap();
    }
    let a = Application {
        id: id.into(),
        job: job.into(),
        slug: id.into(),
        status: Status::Generated,
        notes: String::new(),
        created_ms,
        updated_ms: created_ms,
        builds: 1,
        downloads: 0,
        last_download_ms: None,
        jd_file,
        pdf: PathBuf::from("output/x.pdf"),
        tex: PathBuf::from("output/x.tex"),
        report: Report::default(),
        events: vec![Event { at_ms: created_ms, kind: "built".into(), detail: "80.0% match".into() }],
        company: None,
        company_by: None,
        company_ai: false,
        role: None,
        role_by: None,
        role_ai: false,
    };
    store.with(|s| s.applications().upsert(&a)).unwrap();
}

fn workspace_with(claude: Option<Arc<FakeClaude>>, seed: impl FnOnce(&SharedStore, &Path)) -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let store = open_store(&root);
    seed(&store, &root);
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
    Ws { dir, app: router(state), store, mailer }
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

async fn app(ws: &Ws, id: &str) -> Value {
    let (s, v) = call(&ws.app, req(Method::GET, &format!("/api/applications/{id}"), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

async fn check(ws: &Ws) -> Value {
    let (s, v) = call(&ws.app, req(Method::POST, "/api/tracking/check", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

fn ack(company: &str, msg_id: &str, date: &str) -> Vec<u8> {
    ack_from(company, "no-reply@us.greenhouse-mail.io", msg_id, date)
}

/// An acknowledgment from the company's own address (the header filter needs its company).
fn ack_from(company: &str, from: &str, msg_id: &str, date: &str) -> Vec<u8> {
    format!(
        "From: \"{company} Talent\" <{from}>\r\nTo: jordan.sample@example.com\r\nSubject: Thank you for applying to {company}\r\nDate: {date}\r\nMessage-ID: <{msg_id}>\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHi Jordan,\r\n\r\nThank you for applying to {company}. We received your application and will review it soon.\r\n"
    )
    .into_bytes()
}

fn stored_row(message_id: &str, company: &str, state: &str) -> NewAppMail {
    NewAppMail {
        message_id: format!("<{message_id}>"),
        from_domain: "us.greenhouse-mail.io".into(),
        subject: format!("Thank you for applying to {company}"),
        received_ms: MADE - 2 * DAY,
        kind: "ack".into(),
        cues: vec!["thank you for applying".into()],
        snippet: format!("Thank you for applying to {company}."),
        by_claude: false,
        app_id: None,
        candidates: vec![],
        state: state.into(),
        from_status: None,
        to_status: None,
        at_ms: MADE - 2 * DAY,
    }
}

fn settings(ws: &Ws) -> Value {
    ws.store.with(|s| s.settings().get_as::<Value>("mail_tracking")).unwrap().unwrap_or(Value::Null)
}

fn set_settings(ws: &Ws, v: Value) {
    ws.store.with(|s| s.settings().set_as("mail_tracking", &v)).unwrap();
}

fn row_state(ws: &Ws, message_id: &str) -> String {
    ws.store
        .with(|s| Ok(s.conn().query_row("SELECT state FROM app_mail WHERE message_id = ?1", [format!("<{message_id}>")], |r| r.get::<_, String>(0))?))
        .unwrap()
}

const NORTHWIND_JD: &str = "Secure every identity.\nNorthwind secures sign-in for thousands of teams. We are looking for builders.\n\nSenior Software Engineer - Support Tooling\nYou will build internal tools in React and TypeScript.";

// ------------------------------------------------------------------ the company

#[tokio::test]
async fn every_mission_gets_a_company_at_startup_and_the_users_is_kept() {
    let ws = workspace_with(None, |store, root| {
        pasted(store, root, "northwind-sse", "Northwind: Senior Software Engineer", Some(NORTHWIND_JD), MADE);
        pasted(store, root, "contoso-ui", "Contoso, Web Senior UI Engineer", None, MADE);
        pasted(store, root, "about-jd", "Senior Software Engineer", Some("About Fabrikam\nFabrikam is hiring a Senior Software Engineer."), MADE);
        pasted(store, root, "nothing", "Senior Software Engineer - Frontend", Some("The Role\nYou will build things."), MADE);
        pasted(store, root, "users-own", "Wingtip, Developer", Some("About Wingtip\nWingtip is hiring."), MADE);
        store.with(|s| Ok(s.conn().execute("UPDATE applications SET company = 'Wingtip Toys', company_by = 'user' WHERE id = 'users-own'", [])?)).unwrap();
    });
    let a = app(&ws, "northwind-sse").await;
    assert_eq!((a["company"].as_str(), a["company_by"].as_str()), (Some("Northwind"), Some("text")), "{a}");
    let a = app(&ws, "contoso-ui").await;
    assert_eq!((a["company"].as_str(), a["company_by"].as_str()), (Some("Contoso"), Some("guess")), "no JD to confirm it: {a}");
    let a = app(&ws, "about-jd").await;
    assert_eq!((a["company"].as_str(), a["company_by"].as_str()), (Some("Fabrikam"), Some("text")), "{a}");
    let a = app(&ws, "nothing").await;
    assert_eq!((a.get("company"), a["company_by"].as_str()), (None, Some("none")), "{a}");
    let a = app(&ws, "users-own").await;
    assert_eq!((a["company"].as_str(), a["company_by"].as_str()), (Some("Wingtip Toys"), Some("user")), "never over the user's own: {a}");
}

#[tokio::test]
async fn patch_sets_the_company_and_it_is_never_derived_over() {
    let ws = workspace_with(None, |store, root| pasted(store, root, "contoso-ui", "Contoso, Web Senior UI Engineer", Some("About Contoso\nContoso is hiring."), MADE));
    let (s, v) = call(&ws.app, req(Method::PATCH, "/api/applications/contoso-ui", Some(json!({"company": "  Contoso   Pharmaceuticals "})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((v["company"].as_str(), v["company_by"].as_str()), (Some("Contoso Pharmaceuticals"), Some("user")), "{v}");
    assert_eq!(v["job"], "Contoso, Web Senior UI Engineer", "the name stays");
    // Too long, or more than one line: refused, nothing changed.
    for bad in ["x".repeat(81), "Contoso\nLtd".to_string()] {
        let (s, _) = call(&ws.app, req(Method::PATCH, "/api/applications/contoso-ui", Some(json!({"company": bad})))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
    }
    // A check runs the backfill again: the user's value stays.
    connect(&ws).await;
    check(&ws).await;
    assert_eq!(app(&ws, "contoso-ui").await["company"], "Contoso Pharmaceuticals");
    // Empty clears it, still the user's choice.
    let (s, v) = call(&ws.app, req(Method::PATCH, "/api/applications/contoso-ui", Some(json!({"company": ""})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((v["company"].clone(), v["company_by"].as_str()), (Value::Null, Some("user")), "{v}");
    check(&ws).await;
    assert_eq!(app(&ws, "contoso-ui").await["company"], Value::Null);
    let (s, _) = call(&ws.app, req(Method::PATCH, "/api/applications/no-such-mission", Some(json!({"company": "Contoso"})))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn claude_names_a_guessed_company_once_and_a_hallucination_is_refused() {
    let claude = FakeClaude::new();
    claude.on("Name: Litware", json!({"company": "Litware", "confidence": 0.9}));
    claude.otherwise(json!({"company": "Umbrella Corporation", "confidence": 0.97}));
    let ws = workspace_with(Some(claude.clone()), |store, root| {
        pasted(store, root, "litware-fe", "Litware, Software Engineer Frontend, India", Some("Software Engineer Frontend, India\nThe Role\nYou will build review tools for analysts."), MADE);
        pasted(store, root, "toys-sse", "Senior Software Engineer", Some("The Role\nWe build toys for curious kids. You will own the storefront."), MADE);
        pasted(store, root, "northwind-sse", "Northwind: Senior Software Engineer", Some(NORTHWIND_JD), MADE);
    });
    connect(&ws).await;
    check(&ws).await;
    assert_eq!(claude.company_calls(), 2, "only the guess and the unknown are sent; a confirmed company is not");
    let a = app(&ws, "litware-fe").await;
    assert_eq!((a["company"].as_str(), a["company_by"].as_str(), a["company_ai"].as_bool()), (Some("Litware"), Some("claude"), Some(true)), "{a}");
    let a = app(&ws, "toys-sse").await;
    assert_eq!((a["company"].clone(), a["company_by"].as_str(), a["company_ai"].as_bool()), (Value::Null, Some("none"), Some(true)), "a company the text never names is refused: {a}");
    let sent = claude.company_calls.lock().unwrap().clone();
    assert!(sent.iter().all(|p| p.contains("<job>") && p.chars().count() < 1_800), "fenced, the first 1,500 JD characters");
    // Once per mission.
    check(&ws).await;
    assert_eq!(claude.company_calls(), 2, "never asked twice");
}

#[tokio::test]
async fn without_claude_a_guess_stays_and_nothing_is_sent() {
    let ws = workspace_with(None, |store, root| pasted(store, root, "litware-fe", "Litware, Software Engineer Frontend, India", Some("The Role\nYou build tools."), MADE));
    connect(&ws).await;
    check(&ws).await;
    let a = app(&ws, "litware-fe").await;
    assert_eq!((a["company"].as_str(), a["company_by"].as_str(), a.get("company_ai")), (Some("Litware"), Some("guess"), None), "{a}");
}

// ------------------------------------------------------------------ matching

#[tokio::test]
async fn a_pasted_jd_mission_is_matched_by_an_acknowledgment_from_before_it() {
    let ws = workspace_with(Some(FakeClaude::new()), |store, root| pasted(store, root, "northwind-sse", "Northwind: Senior Software Engineer", Some(NORTHWIND_JD), MADE));
    connect(&ws).await;
    ws.mailer.push_raw(ack("Northwind", "gh-northwind-0001@greenhouse-mail.io", ACK_DATE));
    let r = check(&ws).await;
    assert_eq!(r["moved"], 1, "{r}");
    assert_eq!(app(&ws, "northwind-sse").await["status"], "applied");
}

#[tokio::test]
async fn the_user_changing_the_status_after_the_email_still_wins() {
    let ws = workspace_with(Some(FakeClaude::new()), |store, root| pasted(store, root, "northwind-sse", "Northwind: Senior Software Engineer", Some(NORTHWIND_JD), MADE));
    connect(&ws).await;
    // The user moved it to applied and back to generated after the email came.
    for s in ["applied", "generated"] {
        let (st, v) = call(&ws.app, req(Method::PATCH, "/api/applications/northwind-sse", Some(json!({"status": s})))).await;
        assert_eq!(st, StatusCode::OK, "{v}");
    }
    ws.mailer.push_raw(ack("Northwind", "gh-northwind-0002@greenhouse-mail.io", ACK_DATE));
    let r = check(&ws).await;
    assert_eq!(r["moved"], 0, "{r}");
    assert_eq!(app(&ws, "northwind-sse").await["status"], "generated");
}

// ------------------------------------------------------------------ the one-time 30-day agent read

#[tokio::test]
async fn rule_only_rows_are_read_again_once_and_decided_rows_are_left_alone() {
    let ws = workspace_with(Some(FakeClaude::new()), |store, root| {
        pasted(store, root, "northwind-sse", "Northwind: Senior Software Engineer", Some(NORTHWIND_JD), MADE);
        pasted(store, root, "litware-fe", "Litware, Software Engineer Frontend, India", None, MADE);
    });
    connect(&ws).await;
    // From before this change: an Unmatched row only the rules decided (its email still in Gmail).
    ws.mailer.push_raw(ack("Northwind", "gh-northwind-0003@greenhouse-mail.io", ACK_DATE));
    ws.store.with(|s| s.app_mail().insert(&stored_row("gh-northwind-0003@greenhouse-mail.io", "Northwind", "unmatched")).map(drop)).unwrap();
    // A dismissed one is the user's choice, and one an AI already read: both left alone.
    ws.mailer.push_raw(ack("Northwind", "gh-northwind-0004@greenhouse-mail.io", ACK_DATE));
    ws.store.with(|s| s.app_mail().insert(&stored_row("gh-northwind-0004@greenhouse-mail.io", "Northwind", "dismissed")).map(drop)).unwrap();
    ws.mailer.push_raw(ack("Litware", "gh-litware-0003@greenhouse-mail.io", ACK_DATE));
    ws.store
        .with(|s| {
            let id = s.app_mail().insert(&stored_row("gh-litware-0003@greenhouse-mail.io", "Litware", "unmatched"))?;
            s.app_mail().set_ai(id, &resume::store::app_mail::AiNote::plain("none"))
        })
        .unwrap();
    set_settings(&ws, json!({"cursor_ms": resume::tracker::now_ms(), "last_check_ms": resume::tracker::now_ms() - 60_000}));
    check(&ws).await;
    assert_eq!(row_state(&ws, "gh-northwind-0003@greenhouse-mail.io"), "moved");
    assert_eq!(row_state(&ws, "gh-northwind-0004@greenhouse-mail.io"), "dismissed");
    assert_eq!(row_state(&ws, "gh-litware-0003@greenhouse-mail.io"), "unmatched");
    assert_eq!(app(&ws, "northwind-sse").await["status"], "applied");
    assert_eq!(app(&ws, "litware-fe").await["status"], "generated");
    assert_eq!(settings(&ws)["agent_backfill_done"], true, "{}", settings(&ws));
    // Once: a rule-only row stored later is not read again by a later check.
    ws.mailer.push_raw(ack("Litware", "gh-litware-0001@greenhouse-mail.io", ACK_DATE));
    ws.store.with(|s| s.app_mail().insert(&stored_row("gh-litware-0001@greenhouse-mail.io", "Litware", "unmatched")).map(drop)).unwrap();
    check(&ws).await;
    assert_eq!(row_state(&ws, "gh-litware-0001@greenhouse-mail.io"), "unmatched");
    assert_eq!(app(&ws, "litware-fe").await["status"], "generated");
}

#[tokio::test]
async fn the_last_30_days_are_read_by_the_agent_once() {
    let ws = workspace_with(Some(FakeClaude::new()), |store, root| {
        pasted(store, root, "northwind-sse", "Northwind: Senior Software Engineer", Some(NORTHWIND_JD), MADE);
        pasted(store, root, "litware-fe", "Litware, Software Engineer Frontend, India", None, MADE);
        pasted(store, root, "fabrikam-be", "Fabrikam: Backend Engineer", None, MADE);
    });
    connect(&ws).await;
    let now = resume::tracker::now_ms();
    // Past the cursor: one the old header filter dropped (never stored), one stored as skipped, one too old.
    ws.mailer.push_raw_at(now - 10 * DAY, ack_from("Northwind", "careers@northwind.example", "northwind-ack@northwind.example", ACK_DATE));
    ws.mailer.push_raw_at(now - 5 * DAY, ack("Litware", "gh-litware-0002@greenhouse-mail.io", ACK_DATE));
    ws.store
        .with(|s| {
            let mut r = stored_row("gh-litware-0002@greenhouse-mail.io", "", "skipped");
            r.from_domain.clear();
            r.subject.clear();
            r.snippet.clear();
            r.cues.clear();
            s.app_mail().insert(&r).map(drop)
        })
        .unwrap();
    ws.mailer.push_raw_at(now - 40 * DAY, ack("Fabrikam", "gh-fabrikam-0001@greenhouse-mail.io", ACK_DATE));
    set_settings(&ws, json!({"cursor_ms": now, "last_check_ms": now - 60_000}));
    check(&ws).await;
    assert_eq!(app(&ws, "northwind-sse").await["status"], "applied", "read by the 30-day pass");
    assert_eq!(app(&ws, "litware-fe").await["status"], "applied", "a skipped row is read again");
    assert_eq!(row_state(&ws, "gh-litware-0002@greenhouse-mail.io"), "moved");
    assert_eq!(app(&ws, "fabrikam-be").await["status"], "generated", "older than 30 days");
    assert_eq!(settings(&ws)["agent_backfill_done"], true, "{}", settings(&ws));
}

#[tokio::test]
async fn the_30_day_read_runs_only_once() {
    let ws = workspace_with(Some(FakeClaude::new()), |store, root| pasted(store, root, "northwind-sse", "Northwind: Senior Software Engineer", Some(NORTHWIND_JD), MADE));
    connect(&ws).await;
    let now = resume::tracker::now_ms();
    ws.mailer.push_raw_at(now - 10 * DAY, ack_from("Northwind", "careers@northwind.example", "northwind-ack-2@northwind.example", ACK_DATE));
    set_settings(&ws, json!({"cursor_ms": now, "last_check_ms": now - 60_000, "agent_backfill_done": true}));
    check(&ws).await;
    assert_eq!(app(&ws, "northwind-sse").await["status"], "generated", "the cursor holds once the 30-day read is done");
    let _ = &ws.dir;
}
