//! profile-entry-add-delete: add, edit, move and delete whole experience roles, education entries
//! and projects through `POST /api/profile/ops`, with one backup each and "Undo last change", on
//! the FICTIONAL profile tests/fixtures/apply/profile.toml (Jordan Sample). Per-resume overrides
//! follow their lines when roles and projects shift.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::server::{router, AppConfig, AppState, EditorConfig};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::Duration;
use tower::ServiceExt;

struct Ws {
    dir: tempfile::TempDir,
    app: Router,
}

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn workspace() -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    std::fs::copy(fixtures().join("apply/profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(&root).unwrap().store)).unwrap();
    state.enable_editor(EditorConfig { paths, backups: root.join("profile.backups"), assistant: None, claude_bin: None }).unwrap();
    Ws { app: router(state), dir }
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

async fn op(app: &Router, body: Value) -> (StatusCode, Value) {
    call(app, req(Method::POST, "/api/profile/ops", Some(body))).await
}

async fn ok(app: &Router, body: Value) -> Value {
    let (s, v) = op(app, body.clone()).await;
    assert_eq!(s, StatusCode::OK, "{body}: {v}");
    v
}

async fn doc(app: &Router) -> Value {
    call(app, req(Method::GET, "/api/profile/doc", None)).await.1
}

async fn undo(app: &Router) {
    let (s, v) = call(app, req(Method::POST, "/api/profile/undo", None)).await;
    assert_eq!((s, &v["undone"]), (StatusCode::OK, &json!(true)), "{v}");
}

fn len(d: &Value, key: &str) -> usize {
    d[key].as_array().unwrap().len()
}

async fn wait_run(app: &Router, id: &str) -> Value {
    for _ in 0..3000 {
        let (_, r) = call(app, req(Method::GET, &format!("/api/runs/{id}"), None)).await;
        if r["status"] == "done" || r["status"] == "failed" {
            return r;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("run never finished")
}

async fn build(app: &Router, job: &str) -> (Value, String) {
    let (s, v) = call(app, req(Method::POST, "/api/runs", Some(json!({"jd": "Data Analyst. SQL, Python, Tableau dashboards and weekly reporting for regional teams.", "job": job})))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let run = wait_run(app, v["run_id"].as_str().unwrap()).await;
    let id = run["app_id"].as_str().unwrap_or_default().to_string();
    (run, id)
}

fn overrides(ws: &Ws, job: &str) -> resume::overrides::Overrides {
    resume::store::SharedStore::open(&ws.dir.path().join("resume.db")).unwrap().with(|s| s.overrides().get(job)).unwrap()
}

#[tokio::test]
async fn the_doc_lists_roles_education_and_projects_with_ids_and_split_dates() {
    let ws = workspace();
    let d = doc(&ws.app).await;
    let r = &d["experience"][0];
    assert_eq!((r["id"].as_str(), r["location"].as_str()), (Some("role/0"), Some("Springfield, Illinois")));
    assert_eq!((r["start"].as_str(), r["end"].as_str()), (Some("January 2021"), Some("Present")));
    let e = &d["education"][0];
    assert_eq!((e["id"].as_str(), e["school"].as_str(), e["degree"].as_str()), (Some("edu/0"), Some("Sample State University"), Some("B.S. in Statistics")));
    assert_eq!((e["start"].as_str(), e["end"].as_str()), (Some("2014"), Some("2018")));
    let p = &d["projects"][0];
    assert_eq!((p["id"].as_str(), p["dates"].as_str(), p["start"].as_str()), (Some("proj/0"), Some("March 2022 -- May 2022"), Some("March 2022")));
}

#[tokio::test]
async fn add_a_role_with_its_first_bullet_then_undo() {
    let ws = workspace();
    let n = len(&doc(&ws.app).await, "experience");
    let v = ok(
        &ws.app,
        json!({"op": "add_role", "title": "  Reporting Intern ", "company": "Sample Data Lab", "location": "Remote", "start": "June 2017", "end": "present", "bullet": " Cleaned **sample** survey tables for weekly reports "}),
    )
    .await;
    assert_eq!(v["id"], format!("role/{n}"));
    let d = doc(&ws.app).await;
    let r = &d["experience"][n];
    assert_eq!((r["title"].as_str(), r["company"].as_str(), r["location"].as_str()), (Some("Reporting Intern"), Some("Sample Data Lab"), Some("Remote")));
    assert_eq!(r["dates"], "June 2017 -- Present");
    assert_eq!(r["bullets"][0]["text"], "Cleaned **sample** survey tables for weekly reports");
    assert_eq!(r["bullets"][0]["id"], format!("exp/{n}/b/0"));
    // The earlier roles and their bullets are untouched.
    assert_eq!(d["experience"][0]["bullets"].as_array().unwrap().len(), 4);
    undo(&ws.app).await;
    assert_eq!(len(&doc(&ws.app).await, "experience"), n);
}

#[tokio::test]
async fn a_role_without_a_bullet_gets_one_later_and_still_builds() {
    let ws = workspace();
    let v = ok(&ws.app, json!({"op": "add_role", "title": "Volunteer Analyst", "company": "Sample Food Bank", "location": "", "start": "2016", "end": "2017"})).await;
    let r: usize = v["id"].as_str().unwrap().trim_start_matches("role/").parse().unwrap();
    let d = doc(&ws.app).await;
    assert_eq!(d["experience"][r]["bullets"].as_array().unwrap().len(), 0);
    assert_eq!(d["experience"][r]["dates"], "2016 -- 2017");
    let (run, _) = build(&ws.app, "Empty Role Labs Analyst").await;
    assert_eq!(run["status"], "done", "a role with no bullets builds: {run}");
    let v = ok(&ws.app, json!({"op": "add_bullet", "role": r, "text": "Counted sample donations every week"})).await;
    assert_eq!(v["id"], format!("exp/{r}/b/0"));
    assert_eq!(doc(&ws.app).await["experience"][r]["bullets"][0]["text"], "Counted sample donations every week");
}

#[tokio::test]
async fn edit_a_roles_fields_and_undo() {
    let ws = workspace();
    let before = doc(&ws.app).await;
    ok(&ws.app, json!({"op": "set_role", "id": "role/1", "title": "Reporting Analyst", "company": "Sample Retail Co", "location": "Chicago, Illinois", "start": "June 2018", "end": "January 2021"})).await;
    let r = doc(&ws.app).await["experience"][1].clone();
    assert_eq!((r["title"].as_str(), r["location"].as_str(), r["dates"].as_str()), (Some("Reporting Analyst"), Some("Chicago, Illinois"), Some("June 2018 -- January 2021")));
    assert_eq!(r["bullets"], before["experience"][1]["bullets"], "bullets are kept");
    undo(&ws.app).await;
    assert_eq!(doc(&ws.app).await["experience"], before["experience"]);
}

#[tokio::test]
async fn move_a_role_and_its_overrides_follow() {
    let ws = workspace();
    let (_, app) = build(&ws.app, "Move Labs Analyst").await;
    let (s, v) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": "exp/1/b/0", "text": "Override on the junior role", "scope": "resume", "rebuild": false})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let before = doc(&ws.app).await;
    ok(&ws.app, json!({"op": "move", "id": "role/1", "up": true})).await;
    let d = doc(&ws.app).await;
    assert_eq!(d["experience"][0]["title"], before["experience"][1]["title"]);
    assert_eq!(d["experience"][1]["title"], before["experience"][0]["title"]);
    assert_eq!(d["experience"][0]["bullets"][0]["text"], before["experience"][1]["bullets"][0]["text"], "a role moves with its bullets");
    let o = overrides(&ws, "Move Labs Analyst");
    assert_eq!(o.replace.get("exp/0/b/0").map(String::as_str), Some("Override on the junior role"));
    assert!(!o.replace.contains_key("exp/1/b/0"));
    // Not past either end.
    assert_eq!(op(&ws.app, json!({"op": "move", "id": "role/0", "up": true})).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(op(&ws.app, json!({"op": "move", "id": "role/1", "up": false})).await.0, StatusCode::BAD_REQUEST);
    undo(&ws.app).await;
    assert_eq!(doc(&ws.app).await["experience"], before["experience"]);
    let o = overrides(&ws, "Move Labs Analyst");
    assert_eq!(o.replace.get("exp/1/b/0").map(String::as_str), Some("Override on the junior role"), "Undo puts the override back too");
}

#[tokio::test]
async fn deleting_a_role_shifts_later_roles_overrides_and_drops_its_own() {
    let ws = workspace();
    let (_, app) = build(&ws.app, "Delete Labs Analyst").await;
    for (id, text) in [("exp/0/b/1", "Override on the first role"), ("exp/1/b/1", "Override on the second role")] {
        let (s, v) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": id, "text": text, "scope": "resume", "rebuild": false})))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }
    let before = doc(&ws.app).await;
    ok(&ws.app, json!({"op": "delete", "id": "role/0"})).await;
    let d = doc(&ws.app).await;
    assert_eq!(len(&d, "experience"), 1);
    assert_eq!(d["experience"][0]["title"], before["experience"][1]["title"]);
    let o = overrides(&ws, "Delete Labs Analyst");
    assert_eq!(o.replace.get("exp/0/b/1").map(String::as_str), Some("Override on the second role"));
    assert!(!o.replace.values().any(|t| t == "Override on the first role"), "the deleted role's override is gone");
    undo(&ws.app).await;
    assert_eq!(doc(&ws.app).await["experience"], before["experience"]);
    assert_eq!(overrides(&ws, "Delete Labs Analyst").replace.get("exp/0/b/1").map(String::as_str), Some("Override on the first role"));
}

#[tokio::test]
async fn the_last_role_can_be_deleted_and_a_resume_still_builds() {
    let ws = workspace();
    while len(&doc(&ws.app).await, "experience") > 0 {
        ok(&ws.app, json!({"op": "delete", "id": "role/0"})).await;
    }
    let raw = std::fs::read_to_string(ws.dir.path().join("profile.toml")).unwrap();
    assert!(!raw.contains("[[experience"), "no stray experience tables are left");
    let (run, _) = build(&ws.app, "No Roles Labs Analyst").await;
    assert_eq!(run["status"], "done", "{run}");
    // And a role can be added back to an empty experience section.
    let v = ok(&ws.app, json!({"op": "add_role", "title": "Data Analyst", "company": "Example Analytics", "location": "Remote", "start": "2021", "end": "Present", "bullet": "Built a weekly dashboard"})).await;
    assert_eq!(v["id"], "role/0");
}

#[tokio::test]
async fn education_add_edit_move_delete_and_undo() {
    let ws = workspace();
    let before = doc(&ws.app).await;
    let v = ok(&ws.app, json!({"op": "add_education", "school": " Example Community College ", "degree": "A.S. in Mathematics", "location": "Springfield, Illinois", "start": "2012", "end": "2014"})).await;
    assert_eq!(v["id"], "edu/1");
    let d = doc(&ws.app).await;
    assert_eq!((d["education"][1]["school"].as_str(), d["education"][1]["dates"].as_str()), (Some("Example Community College"), Some("2012 -- 2014")));
    ok(&ws.app, json!({"op": "set_education", "id": "edu/1", "school": "Example Community College", "degree": "A.A. in Mathematics", "location": "", "start": "2012", "end": "2014"})).await;
    assert_eq!(doc(&ws.app).await["education"][1]["degree"], "A.A. in Mathematics");
    ok(&ws.app, json!({"op": "move", "id": "edu/1", "up": true})).await;
    assert_eq!(doc(&ws.app).await["education"][0]["school"], "Example Community College");
    ok(&ws.app, json!({"op": "delete", "id": "edu/0"})).await;
    ok(&ws.app, json!({"op": "delete", "id": "edu/0"})).await;
    assert_eq!(len(&doc(&ws.app).await, "education"), 0, "the last education entry can go");
    for _ in 0..5 {
        undo(&ws.app).await;
    }
    assert_eq!(doc(&ws.app).await["education"], before["education"]);
}

#[tokio::test]
async fn project_add_edit_bullets_move_delete_and_overrides() {
    let ws = workspace();
    let before = doc(&ws.app).await;
    let v = ok(&ws.app, json!({"op": "add_project", "name": "Sample Weather Board", "stack": "Python, Tableau", "start": "2023", "end": "Present", "bullet": "A dashboard of public sample weather data"})).await;
    assert_eq!(v["id"], "proj/1");
    let d = doc(&ws.app).await;
    assert_eq!((d["projects"][1]["name"].as_str(), d["projects"][1]["dates"].as_str()), (Some("Sample Weather Board"), Some("2023 -- Present")));
    assert_eq!(d["projects"][1]["bullets"][0]["text"], "A dashboard of public sample weather data");
    // No dates, no bullet: allowed for a project; a bullet can follow.
    let v = ok(&ws.app, json!({"op": "add_project", "name": "Sample Notes App", "stack": "", "start": "", "end": ""})).await;
    assert_eq!(v["id"], "proj/2");
    let v = ok(&ws.app, json!({"op": "add_project_bullet", "project": 2, "text": "A tiny notes app for sample data"})).await;
    assert_eq!(v["id"], "proj/2/b/0");
    ok(&ws.app, json!({"op": "set_project", "id": "proj/2", "name": "Sample Notes", "stack": "SQLite", "start": "2024", "end": "2024"})).await;
    let p = doc(&ws.app).await["projects"][2].clone();
    assert_eq!((p["name"].as_str(), p["stack"].as_str(), p["dates"].as_str()), (Some("Sample Notes"), Some("SQLite"), Some("2024 -- 2024")));

    let (_, app) = build(&ws.app, "Project Labs Analyst").await;
    let (s, v) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": "proj/1/b/0", "text": "Override on the weather board", "scope": "resume", "rebuild": false})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    ok(&ws.app, json!({"op": "delete", "id": "proj/0"})).await;
    let o = overrides(&ws, "Project Labs Analyst");
    assert_eq!(o.replace.get("proj/0/b/0").map(String::as_str), Some("Override on the weather board"));
    ok(&ws.app, json!({"op": "move", "id": "proj/0", "up": false})).await;
    assert_eq!(overrides(&ws, "Project Labs Analyst").replace.get("proj/1/b/0").map(String::as_str), Some("Override on the weather board"));
    assert_eq!(doc(&ws.app).await["projects"][1]["name"], "Sample Weather Board");
    while len(&doc(&ws.app).await, "projects") > 0 {
        ok(&ws.app, json!({"op": "delete", "id": "proj/0"})).await;
    }
    let (run, _) = build(&ws.app, "No Projects Labs Analyst").await;
    assert_eq!(run["status"], "done", "{run}");
    let _ = before;
}

#[tokio::test]
async fn invalid_entry_ops_are_refused_and_change_nothing() {
    let ws = workspace();
    let before = doc(&ws.app).await;
    let long = "x".repeat(301);
    for body in [
        json!({"op": "add_role", "title": "  ", "company": "Sample Co", "start": "2020", "end": "2021"}),
        json!({"op": "add_role", "title": "Analyst", "company": "", "start": "2020", "end": "2021"}),
        json!({"op": "add_role", "title": "Analyst", "company": "Sample Co", "start": "", "end": "2021"}),
        json!({"op": "add_role", "title": "Analyst", "company": "Sample Co", "start": "2020", "end": ""}),
        json!({"op": "add_role", "title": long, "company": "Sample Co", "start": "2020", "end": "2021"}),
        json!({"op": "add_role", "title": "Ana\nlyst", "company": "Sample Co", "start": "2020", "end": "2021"}),
        json!({"op": "add_role", "title": "Analyst", "company": "Sample Co", "start": "2020 \\textbf{x}", "end": "2021"}),
        json!({"op": "add_role", "title": "Analyst", "company": "Sample Co", "start": "2020 & 2021", "end": "2022"}),
        json!({"op": "add_role", "title": "Analyst", "company": "Sample Co", "start": "2020", "end": "2021", "bullet": "x".repeat(2001)}),
        json!({"op": "add_education", "school": "", "degree": "B.S.", "start": "2010", "end": "2014"}),
        json!({"op": "add_education", "school": "Sample U", "degree": " ", "start": "2010", "end": "2014"}),
        json!({"op": "add_project", "name": "", "stack": "Python"}),
        json!({"op": "add_project", "name": "Sample", "start": "", "end": "2024"}),
        json!({"op": "set_role", "id": "role/9", "title": "A", "company": "B", "start": "2020", "end": "2021"}),
        json!({"op": "set_role", "id": "edu/0", "title": "A", "company": "B", "start": "2020", "end": "2021"}),
        json!({"op": "set_education", "id": "edu/5", "school": "A", "degree": "B", "start": "2020", "end": "2021"}),
        json!({"op": "set_project", "id": "proj/7", "name": "A"}),
        json!({"op": "add_project_bullet", "project": 9, "text": "x"}),
        json!({"op": "delete", "id": "role/99"}),
        json!({"op": "delete", "id": "edu/99"}),
        json!({"op": "delete", "id": "proj/99"}),
        json!({"op": "move", "id": "edu/0", "up": true}),
    ] {
        let (s, v) = op(&ws.app, body.clone()).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}: {v}");
    }
    let after = doc(&ws.app).await;
    for key in ["experience", "education", "projects"] {
        assert_eq!(after[key], before[key], "{key}");
    }
    assert_eq!(after["can_undo"], false, "no backup was made");
}

#[tokio::test]
async fn entry_ops_are_audited_without_their_text() {
    let ws = workspace();
    ok(&ws.app, json!({"op": "add_role", "title": "Audit Sample Title", "company": "Audit Sample Company", "location": "", "start": "2020", "end": "2021", "bullet": "Audit sample bullet text"})).await;
    ok(&ws.app, json!({"op": "add_education", "school": "Audit Sample School", "degree": "Audit Sample Degree", "location": "", "start": "2010", "end": "2014"})).await;
    ok(&ws.app, json!({"op": "add_project", "name": "Audit Sample Project", "stack": "", "start": "", "end": ""})).await;
    ok(&ws.app, json!({"op": "delete", "id": "role/0"})).await;
    let (_, log) = call(&ws.app, req(Method::GET, "/api/audit-log", None)).await;
    let all = log.to_string();
    for want in ["Profile edit: add_role", "Profile edit: add_education", "Profile edit: add_project", "Profile edit: delete role/0"] {
        assert!(all.contains(want), "{want}: {all}");
    }
    assert!(!all.contains("Audit Sample"), "{all}");
}

#[test]
fn the_assistants_go_to_item_targets_a_role_an_education_entry_or_a_project() {
    use resume::ai::assistant::profile::{goto, prepare, Kind};
    let p = resume::profile::Profile::load(&fixtures().join("apply/profile.toml")).unwrap();
    let (_, _, c) = prepare(&p, Kind::Update, &json!({"section": "role", "target": "role/1", "fields": {"title": "Reporting Analyst"}})).unwrap();
    let g = goto(&c, None).expect("a role card has Go to item");
    assert_eq!((g["kind"].as_str(), g["section"].as_str(), g["text"].as_str()), (Some("profile_item"), Some("role"), Some("Reporting Analyst · Sample Retail Co")));
    let (_, _, c) = prepare(&p, Kind::Add, &json!({"section": "role", "fields": {"title": "Intern", "company": "Sample Lab", "dates": "2017 -- 2018", "bullets": ["Did sample work"]}})).unwrap();
    assert_eq!(goto(&c, None).unwrap()["text"], "Intern · Sample Lab");
    let (_, _, c) = prepare(&p, Kind::Update, &json!({"section": "education", "target": "edu/0", "fields": {"degree": "B.A. in Statistics"}})).unwrap();
    let g = goto(&c, None).unwrap();
    assert_eq!((g["section"].as_str(), g["text"].as_str()), (Some("edu"), Some("B.A. in Statistics · Sample State University")));
    let (_, _, c) = prepare(&p, Kind::Update, &json!({"section": "project", "target": "proj/0", "fields": {"stack": "Python, SQLite, Flask"}})).unwrap();
    let g = goto(&c, None).unwrap();
    assert_eq!((g["section"].as_str(), g["text"].as_str()), (Some("project"), Some("Recipe Finder")));
    let (_, _, c) = prepare(&p, Kind::Move, &json!({"section": "role", "target": "role/1", "to": 0})).unwrap();
    assert_eq!(goto(&c, None).unwrap()["text"], "Junior Analyst · Sample Retail Co");
    let (_, _, c) = prepare(&p, Kind::Remove, &json!({"section": "role", "target": "role/0"})).unwrap();
    assert_eq!(goto(&c, None).unwrap()["removed"], true);
}

#[tokio::test]
async fn a_new_role_and_its_bullet_print_after_the_last_role_and_before_the_next_section() {
    let ws = workspace();
    ok(&ws.app, json!({"op": "add_role", "title": "Placement Sample Role", "company": "Sample Co", "location": "", "start": "2016", "end": "2017", "bullet": "Placement sample bullet"})).await;
    ok(&ws.app, json!({"op": "add_education", "school": "Placement Sample School", "degree": "B.A.", "location": "", "start": "2010", "end": "2014"})).await;
    let raw = std::fs::read_to_string(ws.dir.path().join("profile.toml")).unwrap();
    let at = |s: &str| raw.find(s).unwrap_or_else(|| panic!("{s} missing:\n{raw}"));
    assert!(at("Answered ad-hoc data questions") < at("Placement Sample Role"), "{raw}");
    assert!(at("Placement Sample Role") < at("Placement sample bullet"), "{raw}");
    assert!(at("Placement sample bullet") < at("[[projects]]"), "{raw}");
    assert!(at("Sample State University") < at("Placement Sample School"), "{raw}");
    // A comment in the file survives.
    assert!(raw.contains("# A FICTIONAL full profile"));
}

/// Review fix: a fresh profile (`experience = []`, `education = []`, `projects = []`) takes its
/// first role, education entry and project.
#[tokio::test]
async fn a_fresh_profile_takes_its_first_role_education_entry_and_project() {
    let ws = workspace();
    std::fs::copy(fixtures().join("sources/blank-profile.toml"), ws.dir.path().join("profile.toml")).unwrap();
    assert_eq!(ok(&ws.app, json!({"op": "add_role", "title": "Data Analyst", "company": "Example Analytics", "location": "", "start": "2021", "end": "Present"})).await["id"], "role/0");
    assert_eq!(ok(&ws.app, json!({"op": "add_education", "school": "Sample State University", "degree": "B.S.", "location": "", "start": "2014", "end": "2018"})).await["id"], "edu/0");
    assert_eq!(ok(&ws.app, json!({"op": "add_project", "name": "Recipe Finder", "stack": "", "start": "", "end": ""})).await["id"], "proj/0");
    let d = doc(&ws.app).await;
    assert_eq!((len(&d, "experience"), len(&d, "education"), len(&d, "projects")), (1, 1, 1));
}

/// Review fix: editing a title keeps dates the form can't express ("Summer 2019 (remote)").
#[tokio::test]
async fn editing_a_role_keeps_its_unchanged_stored_dates() {
    let ws = workspace();
    let path = ws.dir.path().join("profile.toml");
    let raw = std::fs::read_to_string(&path).unwrap().replace("June 2018 -- December 2020", "Summer 2019 (remote)");
    std::fs::write(&path, raw).unwrap();
    let r = doc(&ws.app).await["experience"][1].clone();
    ok(&ws.app, json!({"op": "set_role", "id": "role/1", "title": "Reporting Analyst", "company": r["company"], "location": r["location"], "start": r["start"], "end": r["end"]})).await;
    let r = doc(&ws.app).await["experience"][1].clone();
    assert_eq!((r["title"].as_str(), r["dates"].as_str()), (Some("Reporting Analyst"), Some("Summer 2019 (remote)")));
    // Changed dates are checked as new ones.
    assert_eq!(op(&ws.app, json!({"op": "set_role", "id": "role/1", "title": "Reporting Analyst", "company": "Sample Retail Co", "start": "Summer 2019 (remote)", "end": "2021"})).await.0, StatusCode::BAD_REQUEST);
}
