//! jd-title-headline D4 over HTTP: the Claude role read beside the company read, on each tracking
//! check. A mission whose role is unknown (`role_by` none) is asked once, on the background model,
//! with only its name and the JD's first 1,500 characters; an answer is kept only at confidence 0.5
//! or more and only when the JD's first 1,500 characters or the listing title contain it word for
//! word. At most 10 missions a check; the user's own role is never asked about or replaced.
//!
//! Every company and person here is fictional.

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
use resume::tracker::{Application, Event, Status, Tracker};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

/// 10 Dec 2026, 12:00 UTC.
const MADE: u64 = 1_796_904_000_000;

/// One role request as Claude saw it.
#[derive(Clone, Debug)]
struct Seen {
    purpose: Purpose,
    background: bool,
    text: String,
}

/// A Claude for the role read (a request whose schema asks for `role`), scripted by a needle in
/// the prompt, else a default; the company read always answers null. It records the role calls.
struct FakeClaude {
    script: Mutex<Vec<(String, Value)>>,
    otherwise: Mutex<Value>,
    roles: Mutex<Vec<Seen>>,
}

impl FakeClaude {
    fn new() -> Arc<Self> {
        Arc::new(FakeClaude { script: Mutex::new(vec![]), otherwise: Mutex::new(json!({"role": null, "confidence": 0.0})), roles: Mutex::new(vec![]) })
    }
    fn on(&self, needle: &str, answer: Value) {
        self.script.lock().unwrap().push((needle.into(), answer));
    }
    fn otherwise(&self, answer: Value) {
        *self.otherwise.lock().unwrap() = answer;
    }
    fn role_calls(&self) -> usize {
        self.roles.lock().unwrap().len()
    }
}

fn asks_role(req: &resume::ai::Request) -> bool {
    req.schema.pointer("/properties/role").is_some()
}

impl Provider for FakeClaude {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        let text = req.messages.iter().map(|m| m.content.clone()).collect::<Vec<_>>().join("\n");
        match req.purpose {
            Purpose::MissionCompany if asks_role(req) => {
                self.roles.lock().unwrap().push(Seen { purpose: req.purpose, background: req.purpose.background(), text: text.clone() });
                let hit = self.script.lock().unwrap().iter().find(|(n, _)| text.contains(n.as_str())).map(|(_, v)| v.clone());
                Ok(hit.unwrap_or_else(|| self.otherwise.lock().unwrap().clone()))
            }
            Purpose::MissionCompany => Ok(json!({"company": null, "confidence": 0.0})),
            Purpose::MailAgent => resume::ai::Fake.complete(req),
            p => panic!("not used here: {p:?}"),
        }
    }
}

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    store: SharedStore,
}

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// A mission straight into the store: its JD in `jobs/<id>.txt`, its role fields as given and,
/// when given, the listing title it was fetched with.
struct Seed<'a> {
    id: &'a str,
    job: &'a str,
    jd: &'a str,
    role: Option<&'a str>,
    role_by: Option<&'a str>,
    listing_title: Option<&'a str>,
}

impl<'a> Seed<'a> {
    fn unknown(id: &'a str, job: &'a str, jd: &'a str) -> Self {
        Seed { id, job, jd, role: None, role_by: Some("none"), listing_title: None }
    }
}

fn seed(store: &SharedStore, root: &Path, m: Seed) {
    std::fs::create_dir_all(root.join("jobs")).unwrap();
    let jd_file = root.join("jobs").join(format!("{}.txt", m.id));
    std::fs::write(&jd_file, m.jd).unwrap();
    let mut report = Report::default();
    if let Some(t) = m.listing_title {
        report.source = Some(Source { url: "https://jobs.example.com/1".into(), strategy: "json-ld".into(), title: Some(t.into()), company: Some("Quillfeather Labs".into()), quality: 0.9, checks: vec![] });
    }
    let a = Application {
        id: m.id.into(),
        job: m.job.into(),
        slug: m.id.into(),
        status: Status::Generated,
        notes: String::new(),
        created_ms: MADE,
        updated_ms: MADE,
        builds: 1,
        downloads: 0,
        last_download_ms: None,
        jd_file,
        pdf: PathBuf::from("output/x.pdf"),
        tex: PathBuf::from("output/x.tex"),
        report,
        events: vec![Event { at_ms: MADE, kind: "built".into(), detail: "80.0% match".into() }],
        company: Some("Quillfeather Labs".into()),
        company_by: Some("user".into()),
        company_ai: false,
        role: m.role.map(str::to_string),
        role_by: m.role_by.map(str::to_string),
        role_ai: false,
    };
    store.with(|s| s.applications().upsert(&a)).unwrap();
}

fn workspace(provider: Option<Arc<dyn Provider>>, seeds: impl FnOnce(&SharedStore, &Path)) -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let store = resume::store::import::open_data_dir(&root.join("data")).unwrap().store;
    seeds(&store, &root);
    let cfg = AppConfig {
        store: store.clone(),
        jobs_dir: root.join("jobs"),
        out_dir: root.join("output"),
        builder: Arc::new(|_: &str, _: &resume::engine::TailorOpts, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let state = AppState::new(cfg).unwrap();
    let mut paths = Paths::new(&fixtures().join("profile.toml"), &fixtures().join("lexicon.txt"));
    paths.out = root.join("output");
    if let Some(p) = provider {
        state.enable_editor(EditorConfig { paths: paths.clone(), backups: root.join("data/profile.backups"), assistant: Some(p), claude_bin: None }).unwrap();
    }
    state
        .enable_outreach(OutreachConfig { paths, mailer: Arc::new(FakeMailer::default()), secrets: Arc::new(MemorySecrets::default()), polisher: None, poll_every: None })
        .unwrap();
    Ws { _dir: dir, app: router(state), store }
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

async fn check(ws: &Ws) {
    let (s, v) = call(&ws.app, req(Method::POST, "/api/tracking/check", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

fn role_of(a: &Value) -> (Option<&str>, Option<&str>, bool) {
    (a.get("role").and_then(Value::as_str), a.get("role_by").and_then(Value::as_str), a.get("role_ai").and_then(Value::as_bool).unwrap_or(false))
}

const PLATFORM_JD: &str = "Quillfeather Labs\nWe are looking for a Senior Platform Engineer to own our build systems.\nYou will work in Rust and TypeScript.";

#[tokio::test]
async fn a_grounded_role_is_kept_once_on_the_background_model() {
    let claude = FakeClaude::new();
    claude.on("own our build systems", json!({"role": "Senior Platform Engineer", "confidence": 0.8}));
    let ws = workspace(Some(claude.clone()), |store, root| seed(store, root, Seed::unknown("ql-platform", "Quillfeather Labs pasted job", PLATFORM_JD)));
    connect(&ws).await;
    check(&ws).await;
    let a = app(&ws, "ql-platform").await;
    assert_eq!(role_of(&a), (Some("Senior Platform Engineer"), Some("claude"), true), "{a}");
    let seen = claude.roles.lock().unwrap().clone();
    assert_eq!(seen.len(), 1, "{seen:?}");
    assert_eq!(seen[0].purpose, Purpose::MissionCompany, "the role read runs on the mission-company purpose");
    assert!(seen[0].background, "which is a background purpose: the background model");
    assert!(seen[0].text.contains("<job>") && seen[0].text.contains("Name: Quillfeather Labs pasted job"), "fenced, with the mission name: {}", seen[0].text);
    check(&ws).await;
    assert_eq!(claude.role_calls(), 1, "never asked twice");
}

#[tokio::test]
async fn only_the_name_and_the_first_1500_jd_characters_are_sent_masked() {
    let claude = FakeClaude::new();
    let tail = "Distinguished Fellow of Everything. ".repeat(80);
    let jd = format!("Quillfeather Labs hiring. Write to jordan.sample@example.com.\nBackend Engineer\n{}\nSECRET-TAIL-MARKER", tail);
    let ws = workspace(Some(claude.clone()), |store, root| seed(store, root, Seed::unknown("ql-long", "Quillfeather <b>Backend</b>", &jd)));
    connect(&ws).await;
    check(&ws).await;
    let seen = claude.roles.lock().unwrap().clone();
    assert_eq!(seen.len(), 1);
    let t = &seen[0].text;
    assert!(!t.contains("SECRET-TAIL-MARKER") && t.chars().count() < 1_800, "only the first 1,500 JD characters: {}", t.chars().count());
    assert!(!t.contains("jordan.sample@example.com"), "contacts are masked: {t}");
    assert!(!t.contains("<b>"), "the text cannot close the fence: {t}");
}

#[tokio::test]
async fn a_made_up_role_is_refused_and_not_asked_again() {
    let claude = FakeClaude::new();
    claude.otherwise(json!({"role": "Staff Platform Engineer", "confidence": 0.97}));
    let ws = workspace(Some(claude.clone()), |store, root| seed(store, root, Seed::unknown("ql-platform", "Quillfeather Labs pasted job", PLATFORM_JD)));
    connect(&ws).await;
    check(&ws).await;
    let a = app(&ws, "ql-platform").await;
    assert_eq!(role_of(&a), (None, Some("none"), true), "a rank the JD never writes is invented: {a}");
    check(&ws).await;
    assert_eq!(claude.role_calls(), 1, "asked once, refused, never again");
    // The asked marker survives a restart: a fresh tracker over the same store still has it.
    let t = Tracker::load(ws.store.clone()).unwrap();
    assert!(t.get("ql-platform").unwrap().role_ai);
}

#[tokio::test]
async fn the_confidence_floor_is_one_half() {
    let claude = FakeClaude::new();
    claude.on("Name: low", json!({"role": "Senior Platform Engineer", "confidence": 0.49}));
    claude.on("Name: floor", json!({"role": "Senior Platform Engineer", "confidence": 0.5}));
    let ws = workspace(Some(claude.clone()), |store, root| {
        seed(store, root, Seed::unknown("low", "low", PLATFORM_JD));
        seed(store, root, Seed::unknown("floor", "floor", PLATFORM_JD));
    });
    connect(&ws).await;
    check(&ws).await;
    assert_eq!(role_of(&app(&ws, "low").await), (None, Some("none"), true));
    assert_eq!(role_of(&app(&ws, "floor").await), (Some("Senior Platform Engineer"), Some("claude"), true));
}

#[tokio::test]
async fn the_listing_title_grounds_an_answer_too() {
    let claude = FakeClaude::new();
    claude.otherwise(json!({"role": "lead frontend engineer", "confidence": 0.9}));
    let ws = workspace(Some(claude.clone()), |store, root| {
        seed(store, root, Seed { listing_title: Some("Lead Frontend Engineer"), ..Seed::unknown("listed", "Quillfeather Labs listing", "Quillfeather Labs\nYou will build our design system.") });
    });
    connect(&ws).await;
    check(&ws).await;
    let a = app(&ws, "listed").await;
    assert_eq!(role_of(&a), (Some("lead frontend engineer"), Some("claude"), true), "case-insensitive, word for word in the listing title: {a}");
}

#[tokio::test]
async fn at_most_ten_missions_a_check() {
    let claude = FakeClaude::new();
    let ws = workspace(Some(claude.clone()), |store, root| {
        for i in 0..12 {
            seed(store, root, Seed::unknown(&format!("m-{i:02}"), &format!("mission {i}"), PLATFORM_JD));
        }
    });
    connect(&ws).await;
    check(&ws).await;
    assert_eq!(claude.role_calls(), 10, "at most 10 a check");
    check(&ws).await;
    assert_eq!(claude.role_calls(), 12, "the rest on the next check");
    check(&ws).await;
    assert_eq!(claude.role_calls(), 12, "then none");
}

#[tokio::test]
async fn a_known_or_user_role_is_never_asked_about() {
    let claude = FakeClaude::new();
    claude.otherwise(json!({"role": "Senior Platform Engineer", "confidence": 0.9}));
    let ws = workspace(Some(claude.clone()), |store, root| {
        seed(store, root, Seed { role: Some("Platform Engineer"), role_by: Some("user"), ..Seed::unknown("users-own", "users own", PLATFORM_JD) });
        seed(store, root, Seed { role: None, role_by: Some("user"), ..Seed::unknown("user-cleared", "user cleared", PLATFORM_JD) });
        seed(store, root, Seed { role: Some("Senior Platform Engineer"), role_by: Some("text"), ..Seed::unknown("from-text", "from text", PLATFORM_JD) });
        seed(store, root, Seed { role: Some("Senior Platform Engineer"), role_by: Some("source"), ..Seed::unknown("from-source", "from source", PLATFORM_JD) });
    });
    connect(&ws).await;
    check(&ws).await;
    assert_eq!(claude.role_calls(), 0, "only an unknown role is asked about");
    assert_eq!(role_of(&app(&ws, "users-own").await), (Some("Platform Engineer"), Some("user"), false));
    assert_eq!(role_of(&app(&ws, "user-cleared").await), (None, Some("user"), false), "a cleared role stays cleared");
}

#[test]
fn claudes_answer_never_replaces_the_users_role() {
    // The user set a role while Claude was being asked: the late answer marks the mission asked
    // and changes nothing else.
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let store = resume::store::import::open_data_dir(&root.join("data")).unwrap().store;
    seed(&store, &root, Seed { role: Some("Platform Engineer"), role_by: Some("user"), ..Seed::unknown("users-own", "users own", PLATFORM_JD) });
    let mut t = Tracker::load(store.clone()).unwrap();
    t.set_role_from_claude("users-own", Some("Senior Platform Engineer".into())).unwrap();
    let a = Tracker::load(store).unwrap().get("users-own").unwrap().clone();
    assert_eq!((a.role.as_deref(), a.role_by.as_deref(), a.role_ai), (Some("Platform Engineer"), Some("user"), true));
}

#[test]
fn claudes_answer_fills_an_unknown_role() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let store = resume::store::import::open_data_dir(&root.join("data")).unwrap().store;
    seed(&store, &root, Seed::unknown("unknown", "unknown", PLATFORM_JD));
    seed(&store, &root, Seed::unknown("refused", "refused", PLATFORM_JD));
    let mut t = Tracker::load(store.clone()).unwrap();
    t.set_role_from_claude("unknown", Some("Senior Platform Engineer".into())).unwrap();
    t.set_role_from_claude("refused", None).unwrap();
    let t = Tracker::load(store).unwrap();
    let a = t.get("unknown").unwrap();
    assert_eq!((a.role.as_deref(), a.role_by.as_deref(), a.role_ai), (Some("Senior Platform Engineer"), Some("claude"), true));
    let a = t.get("refused").unwrap();
    assert_eq!((a.role.as_deref(), a.role_by.as_deref(), a.role_ai), (None, Some("none"), true));
}

#[tokio::test]
async fn the_fake_provider_answers_the_role_read_deterministically() {
    // RESUME_FAKE_ASSISTANT=1: the first role line of the JD, which is grounded by construction.
    let ws = workspace(Some(Arc::new(resume::ai::Fake)), |store, root| {
        seed(store, root, Seed::unknown("fake-role", "Quillfeather Labs pasted job", "Quillfeather Labs\nSenior Data Engineer\nYou will build our pipelines."));
        seed(store, root, Seed::unknown("fake-none", "Quillfeather Labs other job", "Quillfeather Labs\nWe make paper goods."));
    });
    connect(&ws).await;
    check(&ws).await;
    assert_eq!(role_of(&app(&ws, "fake-role").await), (Some("Senior Data Engineer"), Some("claude"), true));
    assert_eq!(role_of(&app(&ws, "fake-none").await), (None, Some("none"), true));
}
