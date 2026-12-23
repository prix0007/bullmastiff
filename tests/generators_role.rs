//! jd-title-headline 2.5 (D5): every generator takes the role and company from the mission.
//! Precedence: the request's value, then the mission's role or company (the user's edit
//! included), then the listing's title or company, then none. The mission name is never a role;
//! with no role a draft says "this role". Temp dirs, the fixture profile and fictional companies.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::{Keyword, Paths, Report, Source};
use resume::mail::{FakeMailer, MemorySecrets};
use resume::server::{router, AppConfig, AppState, GenerateConfig, OutreachConfig};
use resume::store::SharedStore;
use resume::tracker::{Application, BuildRecord, Tracker};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tower::ServiceExt;

/// A board-prefixed mission name: it must never reach a draft as the role.
const MISSION_NAME: &str = "Remote Board Senior Frontend Engineer at Quillfeather Labs";

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn jd() -> String {
    std::fs::read_to_string(fixtures().join("jd-frontend.txt")).unwrap()
}

/// How a seeded mission looks.
#[derive(Default)]
struct Seed {
    slug: &'static str,
    /// The listing's (title, company), as a build stores it in `report.source`.
    source: Option<(&'static str, &'static str)>,
    /// `Some(x)`: the user set the role to `x` (None clears it, so nothing is derived later).
    role: Option<Option<&'static str>>,
    /// The user's company for the mission.
    company: Option<&'static str>,
}

/// Record one mission straight into the store (before the server loads it).
fn seed(store: &SharedStore, root: &Path, s: &Seed) -> String {
    let jobs = root.join("jobs");
    let out = root.join("output");
    std::fs::create_dir_all(&jobs).unwrap();
    std::fs::create_dir_all(&out).unwrap();
    let jd_file = jobs.join(format!("{}.txt", s.slug));
    std::fs::write(&jd_file, jd()).unwrap();
    let pdf = out.join(format!("Jordan-{}-Resume.pdf", s.slug));
    std::fs::write(&pdf, b"%PDF-1.4 fake").unwrap();
    let tex = out.join(format!("Jordan-{}-Resume.tex", s.slug));
    std::fs::write(&tex, "x").unwrap();
    let report = Report {
        match_pct: 80.0,
        matched: vec![Keyword { term: "React".into(), surface: "React".into(), count: 2, weight: 2.0 }],
        source: s.source.map(|(title, company)| Source {
            url: format!("https://jobs.example.com/{}", s.slug),
            strategy: "test".into(),
            title: Some(title.into()),
            company: Some(company.into()),
            quality: 1.0,
            checks: vec![],
        }),
        ..Default::default()
    };
    let mut t = Tracker::load(store.clone()).unwrap();
    let id = t.record_build(BuildRecord { job: MISSION_NAME.into(), slug: s.slug.into(), jd_file, pdf, tex, report }).unwrap();
    if let Some(role) = s.role {
        t.set_role(&id, role.map(str::to_string)).unwrap();
    }
    if let Some(c) = s.company {
        t.set_company(&id, Some(c.into())).unwrap();
    }
    id
}

/// The edited mission: the user's role and company over a listing that says otherwise.
fn edited() -> Seed {
    Seed {
        slug: "edited",
        source: Some(("Senior Frontend Engineer", "Tidewater Listings Inc")),
        role: Some(Some("Frontend Platform Engineer")),
        company: Some("Northwind Traders"),
    }
}

/// No role anywhere (cleared by the user, no listing): drafts say "this role".
fn no_role() -> Seed {
    Seed { slug: "no-role", source: None, role: Some(None), company: Some("Quillfeather Labs") }
}

/// Only the listing: its title and company are used.
fn listing_only() -> Seed {
    Seed { slug: "listing-only", source: Some(("Senior Frontend Engineer", "Quillfeather Labs")), role: None, company: None }
}

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    apps: Vec<Application>,
}

fn workspace(seeds: &[Seed]) -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let store = resume::store::import::open_data_dir(&root.join("data")).unwrap().store;
    let ids: Vec<String> = seeds.iter().map(|s| seed(&store, &root, s)).collect();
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
    state.enable_generate(GenerateConfig { paths: paths.clone(), provider: None, polish_timeout: Duration::from_secs(5) }).unwrap();
    state
        .enable_outreach(OutreachConfig {
            paths,
            mailer: Arc::new(FakeMailer::default()),
            secrets: Arc::new(MemorySecrets::default()),
            polisher: None,
            poll_every: None,
        })
        .unwrap();
    let t = Tracker::load(store).unwrap();
    let apps = ids.iter().map(|id| t.get(id).cloned().unwrap()).collect();
    Ws { _dir: dir, app: router(state), apps }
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

/// Generate a document and return it once its job is done.
async fn generate(app: &Router, slug: &str, body: Value) -> Value {
    let (s, v) = call(app, req(Method::POST, &format!("/api/generate/{slug}"), Some(body))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let job = v["job_id"].as_str().unwrap().to_string();
    let t = Instant::now();
    loop {
        let (s, v) = call(app, req(Method::GET, &format!("/api/generate/jobs/{job}"), None)).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        if v["state"] != "running" {
            assert_eq!(v["state"], "done", "{v}");
            return v["document"].clone();
        }
        assert!(t.elapsed() < Duration::from_secs(20), "job never finished: {v}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// An initial outreach draft to a recruiter for the mission.
async fn outreach_draft(app: &Router, app_id: &str) -> Value {
    let (s, c) = call(app, req(Method::POST, "/api/contacts", Some(json!({"app_id": app_id, "name": "Jane Doe", "email": "jane@quillfeather.example", "role": "Recruiter"})))).await;
    assert_eq!(s, StatusCode::OK, "{c}");
    let (s, v) = call(app, req(Method::POST, "/api/emails/draft", Some(json!({"app_id": app_id, "contact_id": c["id"], "kind": "initial"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

const REC: &str = r#"{"name": "Alex Kim", "title": "Engineering Manager", "org": "Northwind Analytics", "email": "alex@northwind.example",
  "relationship": "Jordan's engineering manager on the Ledgerline team", "known_since": "2023",
  "notes": "He mentored two new hires.", "evidence": ["exp/0/b/0", "exp/0/b/1"]}"#;

async fn lor_letter(app: &Router, app_id: &str) -> Value {
    let (s, r) = call(app, req(Method::POST, "/api/recommenders", Some(serde_json::from_str(REC).unwrap()))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (s, v) = call(app, req(Method::POST, "/api/letters/generate", Some(json!({"recommender_id": r["id"], "app_id": app_id})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

fn text(v: &Value) -> String {
    v.to_string()
}

// ------------------------------------------------------------------ the helper

#[test]
fn role_company_is_the_missions_own_and_never_its_name() {
    let ws = workspace(&[edited(), no_role()]);
    let (role, company) = resume::store::missions::role_company(&ws.apps[0]);
    assert_eq!((role.as_deref(), company.as_deref()), (Some("Frontend Platform Engineer"), Some("Northwind Traders")));
    let (role, company) = resume::store::missions::role_company(&ws.apps[1]);
    assert_eq!((role.as_deref(), company.as_deref()), (None, Some("Quillfeather Labs")));
}

// ------------------------------------------------------------------ cover letters and answers

#[tokio::test]
async fn a_cover_letter_uses_the_missions_role_and_the_users_company() {
    let ws = workspace(&[edited()]);
    let doc = generate(&ws.app, "cover-letter", json!({ "app_id": ws.apps[0].id })).await;
    assert_eq!(doc["role"], "Frontend Platform Engineer", "{doc}");
    assert_eq!(doc["company"], "Northwind Traders", "the user's edit wins over the listing: {doc}");
    let body = doc["body"].as_str().unwrap();
    assert!(body.contains("the Frontend Platform Engineer role at Northwind Traders"), "{body}");
    assert!(!text(&doc["body"]).contains("Tidewater Listings"), "the listing's company is not used: {doc}");
    assert!(!text(&doc["body"]).contains(MISSION_NAME), "the mission name never reaches the draft");
}

#[tokio::test]
async fn a_value_typed_in_the_generator_wins() {
    let ws = workspace(&[edited()]);
    let doc = generate(&ws.app, "cover-letter", json!({ "app_id": ws.apps[0].id, "role": "Design Engineer", "company": "Example Corp" })).await;
    assert_eq!((doc["role"].clone(), doc["company"].clone()), (json!("Design Engineer"), json!("Example Corp")), "{doc}");
    assert!(doc["body"].as_str().unwrap().contains("the Design Engineer role at Example Corp"), "{doc}");
}

#[tokio::test]
async fn with_no_role_the_letter_says_this_role_never_the_mission_name() {
    let ws = workspace(&[no_role()]);
    let doc = generate(&ws.app, "cover-letter", json!({ "app_id": ws.apps[0].id })).await;
    assert!(doc["role"].is_null(), "the mission name is never a role: {doc}");
    assert_eq!(doc["company"], "Quillfeather Labs");
    let body = doc["body"].as_str().unwrap();
    assert!(body.contains("this role at Quillfeather Labs"), "{body}");
    assert!(!body.contains(MISSION_NAME) && !body.contains("Remote Board"), "{body}");
}

#[tokio::test]
async fn the_listing_is_the_fallback_for_a_mission_without_its_own_values() {
    let ws = workspace(&[listing_only()]);
    let doc = generate(&ws.app, "cover-letter", json!({ "app_id": ws.apps[0].id })).await;
    assert_eq!((doc["role"].clone(), doc["company"].clone()), (json!("Senior Frontend Engineer"), json!("Quillfeather Labs")), "{doc}");
}

#[tokio::test]
async fn answers_and_interview_prep_use_the_missions_role_and_company() {
    let ws = workspace(&[edited(), no_role()]);
    let doc = generate(&ws.app, "answers", json!({ "app_id": ws.apps[0].id, "questions": ["Why do you want this job?"] })).await;
    assert_eq!((doc["role"].clone(), doc["company"].clone()), (json!("Frontend Platform Engineer"), json!("Northwind Traders")), "{doc}");
    let doc = generate(&ws.app, "interview-prep", json!({ "app_id": ws.apps[1].id })).await;
    assert!(doc["role"].is_null(), "{doc}");
    assert_eq!(doc["company"], "Quillfeather Labs");
    assert!(!text(&doc["body"]).contains(MISSION_NAME), "the draft's text never names the mission: {doc}");
}

// ------------------------------------------------------------------ outreach

#[tokio::test]
async fn an_outreach_email_uses_the_users_company_and_the_missions_role() {
    let ws = workspace(&[edited()]);
    let e = outreach_draft(&ws.app, &ws.apps[0].id).await;
    let body = e["body"].as_str().unwrap();
    assert!(body.contains("the Frontend Platform Engineer role at Northwind Traders"), "{body}");
    assert!(e["subject"].as_str().unwrap().contains("Frontend Platform Engineer at Northwind Traders"), "{e}");
    assert!(!text(&e).contains("Tidewater Listings"), "{e}");
    assert!(!text(&e).contains(MISSION_NAME), "{e}");
}

#[tokio::test]
async fn an_outreach_email_with_no_role_says_this_role() {
    let ws = workspace(&[no_role()]);
    let e = outreach_draft(&ws.app, &ws.apps[0].id).await;
    let body = e["body"].as_str().unwrap();
    assert!(body.contains("this role at Quillfeather Labs"), "{body}");
    assert!(!body.contains("the  role") && !body.contains("the this role"), "{body}");
    assert!(!text(&e).contains(MISSION_NAME) && !text(&e).contains("Remote Board"), "{e}");
}

// ------------------------------------------------------------------ letters of recommendation

#[tokio::test]
async fn a_recommendation_letter_names_the_missions_role_and_company() {
    let ws = workspace(&[edited()]);
    let l = lor_letter(&ws.app, &ws.apps[0].id).await;
    let body = l["body"].as_str().unwrap();
    assert!(body.contains("for the Frontend Platform Engineer role at Northwind Traders"), "{body}");
    assert_eq!(l["addressee"], "Dear Northwind Traders Hiring Committee", "{l}");
    assert!(!text(&l).contains(MISSION_NAME), "{l}");
}

#[tokio::test]
async fn a_recommendation_letter_never_uses_the_mission_name_as_the_role() {
    let ws = workspace(&[no_role()]);
    let l = lor_letter(&ws.app, &ws.apps[0].id).await;
    let body = l["body"].as_str().unwrap();
    assert!(body.contains("for a role at Quillfeather Labs"), "{body}");
    assert!(!body.contains(MISSION_NAME) && !body.contains("Remote Board"), "{body}");
}

// ------------------------------------------------------------------ auto-apply

#[test]
fn auto_apply_names_the_users_company_over_the_listing_and_the_employer_slug() {
    let ws = workspace(&[edited(), listing_only(), Seed { slug: "bare", role: Some(None), ..Default::default() }]);
    assert_eq!(resume::apply::session::company_of(&ws.apps[0], "tidewater"), "Northwind Traders");
    assert_eq!(resume::apply::session::company_of(&ws.apps[1], "quill"), "Quillfeather Labs");
    let bare = resume::apply::session::company_of(&ws.apps[2], "demo-robotics");
    assert_eq!(bare, ws.apps[2].company.clone().unwrap_or_else(|| "Demo Robotics".into()), "the mission's own company, else the employer");
    assert_ne!(bare, MISSION_NAME, "never the mission name");
}
