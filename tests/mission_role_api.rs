//! jd-title-headline, the mission's role (store and API): derived at build from the listing title,
//! then the JD's title line, then none; handed to the build as `TailorOpts.role`; derived once for
//! every existing mission at startup, never over the user's own; `PATCH /api/applications/{id}
//! {role}` (80 characters, trimmed, "" clears, 81 refused, nothing else changes); new missions named
//! "<role> · <company>".
//!
//! Every company and person here is fictional.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::{Output, Report, Source, TailorOpts};
use resume::server::{router, AppConfig, AppState};
use resume::store::SharedStore;
use resume::tracker::{Application, Event, Status};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tower::ServiceExt;

const PASTED: &str = "UI Developer\nAbout Northwind Labs\nAt Northwind Labs, we build developer tools.\nWe are looking for a UI Developer to build our React apps.\nRequired Skills\n- TypeScript\n- React";
const LISTING_JD: &str = "We build smart-contract tooling.\nYou will own our React frontends.\nRequired Skills\n- TypeScript\n- React";

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    /// The role every build was handed (`TailorOpts.role`), in order.
    roles: Arc<Mutex<Vec<Option<String>>>>,
    /// The fixed headline every build was handed (`TailorOpts.headline`), in order.
    headlines: Arc<Mutex<Vec<Option<String>>>>,
}

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn open_store(root: &Path) -> SharedStore {
    resume::store::import::open_data_dir(&root.join("data")).unwrap().store
}

/// A fetched listing by URL: its title and company.
fn listing(url: &str) -> (Option<&'static str>, Option<&'static str>) {
    if url.contains("emberforge") {
        (Some("Frontend Web Development Senior Engineer"), Some("Ember Forge"))
    } else if url.contains("india") {
        (Some("Software Engineer (India)"), Some("Quillfeather Labs"))
    } else {
        (Some("Platform Engineer"), Some("Quillfeather Labs"))
    }
}

fn workspace_with(seed: impl FnOnce(&SharedStore, &Path)) -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let store = open_store(&root);
    seed(&store, &root);
    let out_dir = root.join("output");
    let out2 = out_dir.clone();
    let roles = Arc::new(Mutex::new(vec![]));
    let roles2 = roles.clone();
    let headlines = Arc::new(Mutex::new(vec![]));
    let headlines2 = headlines.clone();
    let builder: resume::server::Builder = Arc::new(move |_jd: &str, opts: &TailorOpts, _log: &mut dyn FnMut(String)| {
        roles2.lock().unwrap().push(opts.role.clone());
        headlines2.lock().unwrap().push(opts.headline.clone());
        let stem = format!("Jordan-{}-Resume", resume::engine::slugify(&opts.job));
        std::fs::create_dir_all(&out2)?;
        let pdf = out2.join(format!("{stem}.pdf"));
        std::fs::write(&pdf, b"%PDF-1.4 fake")?;
        let tex = out2.join(format!("{stem}.tex"));
        std::fs::write(&tex, "x")?;
        let report_txt = out2.join(format!("{stem}.ats.txt"));
        std::fs::write(&report_txt, "report")?;
        // Like the engine: a fixed headline wins, else the profile's (this fake never uses the role).
        let (headline, origin) = match &opts.headline {
            Some(h) => (h.clone(), "fixed"),
            None => ("Data Analyst (SQL, Python, Tableau)".to_string(), "profile"),
        };
        let report = Report { match_pct: 80.0, pages: 1, headline, headline_origin: Some(origin.into()), ..Default::default() };
        Ok(Output { stem, pdf, tex, report_txt, report })
    });
    let analyzer: resume::server::Analyzer = Arc::new(|_jd: &str| Ok(Report::default()));
    let fetcher: resume::server::Fetcher = Arc::new(|url: &str, _log: &mut dyn FnMut(String)| {
        let (title, company) = listing(url);
        let posting = resume::fetch::JobPosting {
            title: title.map(str::to_string),
            company: company.map(str::to_string),
            text: LISTING_JD.into(),
            url: url.to_string(),
            strategy: resume::fetch::Strategy::Readable,
        };
        Ok((posting, resume::evals::Quality { score: 0.9, pass: true, checks: vec![] }))
    });
    let cfg = AppConfig { store, jobs_dir: root.join("jobs"), out_dir, builder, analyzer, fetcher };
    let state = AppState::new(cfg).unwrap();
    // The editor's rebuild route.
    let data = root.join("data");
    std::fs::copy(fixtures().join("apply/profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), data.join("lexicon.txt")).unwrap();
    let mut paths = resume::engine::Paths::new(&data.join("profile.toml"), &data.join("lexicon.txt"));
    paths.jobs = root.join("jobs");
    paths.out = root.join("output");
    state
        .enable_editor(resume::server::EditorConfig { paths, backups: data.join("profile.backups"), assistant: None, claude_bin: None })
        .unwrap();
    Ws { _dir: dir, app: router(state), roles, headlines }
}

fn workspace() -> Ws {
    workspace_with(|_, _| {})
}

/// A mission straight into the store: its listing (title, company), its JD in `jobs/<id>.txt` when
/// given, and its role fields.
fn seed(store: &SharedStore, root: &Path, id: &str, source: Option<(&str, &str)>, jd: Option<&str>, role: Option<&str>, role_by: Option<&str>) {
    let jd_file = root.join("jobs").join(format!("{id}.txt"));
    if let Some(t) = jd {
        std::fs::create_dir_all(root.join("jobs")).unwrap();
        std::fs::write(&jd_file, t).unwrap();
    }
    let source = source.map(|(t, c)| Source { url: format!("https://jobs.example.test/{id}"), title: Some(t.into()), company: Some(c.into()), ..Default::default() });
    let a = Application {
        id: id.into(),
        job: format!("Mission {id}"),
        slug: id.into(),
        status: Status::Generated,
        notes: String::new(),
        created_ms: 1_796_904_000_000,
        updated_ms: 1_796_904_000_000,
        builds: 1,
        downloads: 0,
        last_download_ms: None,
        jd_file,
        pdf: PathBuf::from("output/x.pdf"),
        tex: PathBuf::from("output/x.tex"),
        report: Report { source, ..Default::default() },
        events: vec![Event { at_ms: 1_796_904_000_000, kind: "built".into(), detail: "80.0% match".into() }],
        company: None,
        company_by: None,
        company_ai: false,
        role: role.map(str::to_string),
        role_by: role_by.map(str::to_string),
        role_ai: false,
    };
    store.with(|s| s.applications().upsert(&a)).unwrap();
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

async fn json_of(app: &Router, r: Request<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let b = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&b).unwrap_or(Value::Null))
}

async fn wait_run(app: &Router, id: &str) -> Value {
    for _ in 0..300 {
        let (_, v) = json_of(app, req(Method::GET, &format!("/api/runs/{id}"), None)).await;
        if v["status"] != "running" && v["status"] != "queued" {
            assert_eq!(v["status"], "done", "{v}");
            return v;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("run never finished");
}

async fn run(app: &Router, body: Value) -> Value {
    let (s, v) = json_of(app, req(Method::POST, "/api/runs", Some(body))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    wait_run(app, v["run_id"].as_str().unwrap()).await
}

async fn app_json(app: &Router, id: &str) -> Value {
    let (s, v) = json_of(app, req(Method::GET, &format!("/api/applications/{id}"), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

async fn patch(app: &Router, id: &str, body: Value) -> (StatusCode, Value) {
    json_of(app, req(Method::PATCH, &format!("/api/applications/{id}"), Some(body))).await
}

// ------------------------------------------------------------------ derivation at build

#[tokio::test]
async fn a_listing_build_takes_its_role_from_the_listing_title_and_is_named_role_and_company() {
    let ws = workspace();
    let v = run(&ws.app, json!({"url": "https://jobs.example.test/emberforge/1"})).await;
    // D6: "<role> · <company>" for a new mission with both.
    assert_eq!(v["app_id"], "frontend-web-development-senior-engineer-ember-forge", "{v}");
    let a = app_json(&ws.app, "frontend-web-development-senior-engineer-ember-forge").await;
    assert_eq!(a["job"], "Frontend Web Development Senior Engineer · Ember Forge");
    assert_eq!(a["role"], "Frontend Web Development Senior Engineer");
    assert_eq!(a["role_by"], "source");
    assert!(a.get("role_ai").is_none(), "role_ai is left out while false: {a}");
    // The build itself was handed the role for its headline.
    assert_eq!(*ws.roles.lock().unwrap(), vec![Some("Frontend Web Development Senior Engineer".to_string())]);
}

#[tokio::test]
async fn a_pasted_jd_takes_its_role_from_the_title_line() {
    let ws = workspace();
    let v = run(&ws.app, json!({"jd": PASTED})).await;
    assert_eq!(v["app_id"], "ui-developer-northwind-labs", "{v}");
    let a = app_json(&ws.app, "ui-developer-northwind-labs").await;
    assert_eq!(a["job"], "UI Developer · Northwind Labs");
    assert_eq!(a["role"], "UI Developer");
    assert_eq!(a["role_by"], "text");
    assert_eq!(*ws.roles.lock().unwrap(), vec![Some("UI Developer".to_string())]);
}

#[tokio::test]
async fn a_jd_with_no_title_has_no_role() {
    let ws = workspace();
    let v = run(&ws.app, json!({"jd": "We build tooling.\nYou will ship React frontends.\nRequired Skills\n- TypeScript", "job": "Quiet Mission"})).await;
    let a = app_json(&ws.app, v["app_id"].as_str().unwrap()).await;
    assert!(a.get("role").is_none(), "{a}");
    assert_eq!(a["role_by"], "none");
    assert_eq!(a["job"], "Quiet Mission", "a named mission keeps its name");
    assert_eq!(*ws.roles.lock().unwrap(), vec![None]);
}

#[tokio::test]
async fn a_rebuild_uses_the_users_role_and_never_derives_over_it() {
    let ws = workspace();
    let v = run(&ws.app, json!({"url": "https://jobs.example.test/platform/1"})).await;
    let id = v["app_id"].as_str().unwrap().to_string();
    assert_eq!(app_json(&ws.app, &id).await["role"], "Platform Engineer");
    let (s, a) = patch(&ws.app, &id, json!({"role": "Senior Platform Engineer"})).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    let (s, r) = json_of(&ws.app, req(Method::POST, &format!("/api/applications/{id}/rebuild"), None)).await;
    assert!(s.is_success(), "{r}");
    wait_run(&ws.app, r["run_id"].as_str().unwrap()).await;
    let a = app_json(&ws.app, &id).await;
    assert_eq!(a["role"], "Senior Platform Engineer");
    assert_eq!(a["role_by"], "user");
    let roles = ws.roles.lock().unwrap().clone();
    assert_eq!(roles.last().unwrap().as_deref(), Some("Senior Platform Engineer"), "{roles:?}");
}

#[tokio::test]
async fn a_cleared_role_builds_with_no_role() {
    let ws = workspace();
    let v = run(&ws.app, json!({"url": "https://jobs.example.test/platform/2"})).await;
    let id = v["app_id"].as_str().unwrap().to_string();
    let (s, _) = patch(&ws.app, &id, json!({"role": ""})).await;
    assert_eq!(s, StatusCode::OK);
    let (_, r) = json_of(&ws.app, req(Method::POST, &format!("/api/applications/{id}/rebuild"), None)).await;
    wait_run(&ws.app, r["run_id"].as_str().unwrap()).await;
    let a = app_json(&ws.app, &id).await;
    assert!(a.get("role").is_none(), "{a}");
    assert_eq!(a["role_by"], "user");
    assert_eq!(ws.roles.lock().unwrap().last().unwrap(), &None);
}

// needs clean stream: the stub `role_title` only trims, so the "(India)" tail stays until merge.
#[tokio::test]
async fn a_noisy_listing_title_is_cleaned_into_the_role() {
    let ws = workspace();
    let v = run(&ws.app, json!({"url": "https://jobs.example.test/india/1"})).await;
    let a = app_json(&ws.app, v["app_id"].as_str().unwrap()).await;
    assert_eq!(a["role"], "Software Engineer", "{a}");
    assert_eq!(a["role_by"], "source");
}

// ------------------------------------------------------------------ the one-time backfill

#[tokio::test]
async fn the_startup_backfill_derives_every_role_once_and_never_over_the_users() {
    let ws = workspace_with(|store, root| {
        seed(store, root, "from-listing", Some(("Software Engineer", "Quillfeather Labs")), Some(LISTING_JD), None, None);
        seed(store, root, "from-text", None, Some("Data Analyst\nAbout Quillfeather Labs\nWe analyse things."), None, None);
        seed(store, root, "nothing", None, None, None, None);
        seed(store, root, "users-own", Some(("Software Engineer", "Quillfeather Labs")), None, Some("Lead Tinkerer"), Some("user"));
        seed(store, root, "users-cleared", Some(("Software Engineer", "Quillfeather Labs")), None, None, Some("user"));
        // Derived before (once only): never derived again, even though the listing says otherwise.
        seed(store, root, "derived-before", Some(("Software Engineer", "Quillfeather Labs")), None, Some("Web Developer"), Some("source"));
    });
    let a = app_json(&ws.app, "from-listing").await;
    assert_eq!((a["role"].clone(), a["role_by"].clone()), (json!("Software Engineer"), json!("source")));
    let a = app_json(&ws.app, "from-text").await;
    assert_eq!((a["role"].clone(), a["role_by"].clone()), (json!("Data Analyst"), json!("text")));
    let a = app_json(&ws.app, "nothing").await;
    assert!(a.get("role").is_none(), "{a}");
    assert_eq!(a["role_by"], "none");
    let a = app_json(&ws.app, "users-own").await;
    assert_eq!((a["role"].clone(), a["role_by"].clone()), (json!("Lead Tinkerer"), json!("user")));
    let a = app_json(&ws.app, "users-cleared").await;
    assert!(a.get("role").is_none(), "{a}");
    assert_eq!(a["role_by"], "user");
    let a = app_json(&ws.app, "derived-before").await;
    assert_eq!((a["role"].clone(), a["role_by"].clone()), (json!("Web Developer"), json!("source")));
    // The mission names are left as they are.
    assert_eq!(app_json(&ws.app, "from-listing").await["job"], "Mission from-listing");
}

#[test]
fn derive_roles_counts_only_missions_never_derived() {
    let dir = tempfile::tempdir().unwrap();
    let store = open_store(dir.path());
    seed(&store, dir.path(), "a", Some(("Software Engineer", "Quillfeather Labs")), None, None, None);
    seed(&store, dir.path(), "b", None, None, Some("Web Developer"), Some("user"));
    let mut t = resume::tracker::Tracker::load(store.clone()).unwrap();
    assert_eq!(t.derive_roles().unwrap(), 1);
    assert_eq!(t.derive_roles().unwrap(), 0, "once only");
    let mut t = resume::tracker::Tracker::load(store).unwrap();
    assert_eq!(t.get("a").unwrap().role.as_deref(), Some("Software Engineer"));
    assert_eq!(t.derive_roles().unwrap(), 0, "the marker is stored");
}

// ------------------------------------------------------------------ PATCH role

#[tokio::test]
async fn patch_role_is_trimmed_the_users_and_changes_nothing_else() {
    let ws = workspace_with(|store, root| {
        seed(store, root, "m1", Some(("Software Engineer", "Quillfeather Labs")), Some(LISTING_JD), None, None);
    });
    let before = app_json(&ws.app, "m1").await;
    let eighty = format!("{} Engineer", "A".repeat(71));
    assert_eq!(eighty.chars().count(), 80);
    let (s, a) = patch(&ws.app, "m1", json!({"role": format!("  {eighty}  ")})).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["role"], eighty.as_str());
    assert_eq!(a["role_by"], "user");
    // Nothing else changes.
    let after = app_json(&ws.app, "m1").await;
    for k in ["job", "status", "notes", "company", "company_by", "slug", "report", "builds", "events"] {
        assert_eq!(after.get(k), before.get(k), "{k} changed");
    }
    // null or absent leaves it as it is.
    let (s, a) = patch(&ws.app, "m1", json!({"role": null, "notes": "hello"})).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["role"], eighty.as_str());
    // "" clears it, and it stays the user's.
    let (s, a) = patch(&ws.app, "m1", json!({"role": "   "})).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert!(a.get("role").is_none(), "{a}");
    assert_eq!(a["role_by"], "user");
}

#[tokio::test]
async fn patch_role_refuses_81_characters_or_two_lines_and_changes_nothing() {
    let ws = workspace_with(|store, root| {
        seed(store, root, "m1", Some(("Software Engineer", "Quillfeather Labs")), Some(LISTING_JD), None, None);
    });
    let before = app_json(&ws.app, "m1").await;
    let long = "B".repeat(81);
    let (s, v) = patch(&ws.app, "m1", json!({"role": long, "notes": "should not land"})).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    let (s, v) = patch(&ws.app, "m1", json!({"role": "UI Developer\nSecond line"})).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    let after = app_json(&ws.app, "m1").await;
    assert_eq!(after, before, "nothing changed");
}

#[tokio::test]
async fn patch_role_of_an_unknown_mission_is_404() {
    let ws = workspace();
    let (s, _) = patch(&ws.app, "no-such-mission", json!({"role": "UI Developer"})).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_rebuild_does_not_pin_the_last_builds_picked_headline() {
    let ws = workspace();
    let v = run(&ws.app, json!({"url": "https://jobs.example.test/platform/3"})).await;
    let id = v["app_id"].as_str().unwrap().to_string();
    let first = app_json(&ws.app, &id).await;
    assert_eq!(first["report"]["headline_origin"], "profile");
    let (s, r) = json_of(&ws.app, req(Method::POST, &format!("/api/applications/{id}/rebuild"), None)).await;
    assert!(s.is_success(), "{r}");
    wait_run(&ws.app, r["run_id"].as_str().unwrap()).await;
    let h = ws.headlines.lock().unwrap().clone();
    assert_eq!(h.last().unwrap(), &None, "a picked headline is not fixed on rebuild, so the role can win: {h:?}");
}

#[tokio::test]
async fn a_rebuild_keeps_a_fixed_headline() {
    let ws = workspace();
    let v = run(&ws.app, json!({"url": "https://jobs.example.test/platform/4", "headline": "Data Analyst (SQL, Python, Tableau)"})).await;
    let id = v["app_id"].as_str().unwrap().to_string();
    assert_eq!(app_json(&ws.app, &id).await["report"]["headline_origin"], "fixed");
    let (_, r) = json_of(&ws.app, req(Method::POST, &format!("/api/applications/{id}/rebuild"), None)).await;
    wait_run(&ws.app, r["run_id"].as_str().unwrap()).await;
    let h = ws.headlines.lock().unwrap().clone();
    assert_eq!(h.last().unwrap().as_deref(), Some("Data Analyst (SQL, Python, Tableau)"), "{h:?}");
}
