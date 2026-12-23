//! profile-add-delete: add and delete headlines, summaries and skill groups (and rename a group)
//! through `POST /api/profile/ops`, with one backup each and "Undo last change", on the FICTIONAL
//! profile tests/fixtures/apply/profile.toml (Jordan Sample).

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

async fn doc(app: &Router) -> Value {
    call(app, req(Method::GET, "/api/profile/doc", None)).await.1
}

async fn undo(app: &Router) {
    let (s, v) = call(app, req(Method::POST, "/api/profile/undo", None)).await;
    assert_eq!((s, &v["undone"]), (StatusCode::OK, &json!(true)), "{v}");
}

fn texts(d: &Value, key: &str) -> Vec<String> {
    d[key].as_array().unwrap().iter().map(|x| x["text"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn add_a_headline_a_summary_and_a_skill_group_then_undo_each() {
    let ws = workspace();
    let before = doc(&ws.app).await;
    let (nh, ns, ng) = (before["headlines"].as_array().unwrap().len(), before["summaries"].as_array().unwrap().len(), before["skills"].as_array().unwrap().len());

    let (s, v) = op(&ws.app, json!({"op": "add_headline", "text": "  Reporting Analyst (SQL, Looker)  "})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["id"], format!("headline/{nh}"));
    let d = doc(&ws.app).await;
    assert_eq!(texts(&d, "headlines").last().unwrap(), "Reporting Analyst (SQL, Looker)");
    assert_eq!(d["can_undo"], true);
    undo(&ws.app).await;
    assert_eq!(doc(&ws.app).await["headlines"].as_array().unwrap().len(), nh);

    let (s, v) = op(&ws.app, json!({"op": "add_summary", "text": "Analyst who turns sample data into weekly reports."})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["id"], format!("summary/{ns}"));
    assert_eq!(texts(&doc(&ws.app).await, "summaries").last().unwrap(), "Analyst who turns sample data into weekly reports.");
    undo(&ws.app).await;
    assert_eq!(doc(&ws.app).await["summaries"].as_array().unwrap().len(), ns);

    let (s, v) = op(&ws.app, json!({"op": "add_skill_group", "category": " Cloud ", "text": "BigQuery, dbt (core, cloud), Airflow"})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["id"], format!("skillgroup/{ng}"));
    let g = doc(&ws.app).await["skills"][ng].clone();
    assert_eq!((g["category"].as_str(), g["text"].as_str()), (Some("Cloud"), Some("BigQuery, dbt (core, cloud), Airflow")));
    undo(&ws.app).await;
    assert_eq!(doc(&ws.app).await["skills"].as_array().unwrap().len(), ng);
}

#[tokio::test]
async fn delete_each_kind_and_undo_it() {
    let ws = workspace();
    let before = doc(&ws.app).await;
    for (id, key) in [("headline/0", "headlines"), ("summary/0", "summaries"), ("skillgroup/0", "skills")] {
        let n = before[key].as_array().unwrap().len();
        let (s, v) = op(&ws.app, json!({"op": "delete", "id": id})).await;
        assert_eq!(s, StatusCode::OK, "{id}: {v}");
        let d = doc(&ws.app).await;
        assert_eq!(d[key].as_array().unwrap().len(), n - 1, "{id}");
        assert_eq!(d[key][0]["text"], before[key][1]["text"], "{id}: the next item moved up");
        undo(&ws.app).await;
        assert_eq!(doc(&ws.app).await[key], before[key], "{id}: undo restores it");
    }
}

#[tokio::test]
async fn rename_a_skill_group() {
    let ws = workspace();
    let (s, v) = op(&ws.app, json!({"op": "set_category", "id": "skillgroup/0", "category": "Query languages"})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(doc(&ws.app).await["skills"][0]["category"], "Query languages");
    undo(&ws.app).await;
    assert_ne!(doc(&ws.app).await["skills"][0]["category"], "Query languages");
}

#[tokio::test]
async fn invalid_adds_are_refused_and_change_nothing() {
    let ws = workspace();
    let before = doc(&ws.app).await;
    let long = "x".repeat(2001);
    for body in [
        json!({"op": "add_headline", "text": "   "}),
        json!({"op": "add_summary", "text": ""}),
        json!({"op": "add_summary", "text": long}),
        json!({"op": "add_skill_group", "category": "", "text": "SQL"}),
        json!({"op": "add_skill_group", "category": "Tools", "text": " , , "}),
        json!({"op": "set_category", "id": "skillgroup/0", "category": "  "}),
        json!({"op": "set_category", "id": "summary/0", "category": "Nope"}),
        json!({"op": "delete", "id": "headline/99"}),
    ] {
        let (s, v) = op(&ws.app, body.clone()).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}: {v}");
    }
    let after = doc(&ws.app).await;
    assert_eq!((after["headlines"].clone(), after["summaries"].clone(), after["skills"].clone()), (before["headlines"].clone(), before["summaries"].clone(), before["skills"].clone()));
    assert_eq!(after["can_undo"], false, "no backup was made");
}

/// finish-small-leftovers: the last headline stays (the resume header always prints one); the last
/// summary and the last skill group can go, and a resume still builds, with no Summary section.
#[tokio::test]
async fn the_last_headline_stays_but_the_last_summary_and_skill_group_can_go() {
    let ws = workspace();
    // Down to one headline and one summary.
    while doc(&ws.app).await["headlines"].as_array().unwrap().len() > 1 {
        assert_eq!(op(&ws.app, json!({"op": "delete", "id": "headline/0"})).await.0, StatusCode::OK);
    }
    while doc(&ws.app).await["summaries"].as_array().unwrap().len() > 1 {
        assert_eq!(op(&ws.app, json!({"op": "delete", "id": "summary/0"})).await.0, StatusCode::OK);
    }
    let (s, v) = op(&ws.app, json!({"op": "delete", "id": "headline/0"})).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(v["error"].as_str().unwrap_or_default().contains("at least one headline"), "{v}");
    let (s, v) = op(&ws.app, json!({"op": "delete", "id": "summary/0"})).await;
    assert_eq!(s, StatusCode::OK, "the last summary can go: {v}");
    let d = doc(&ws.app).await;
    assert!(d["summaries"].as_array().unwrap().is_empty(), "{d}");
    // Undo brings it back; delete it again for the build below.
    undo(&ws.app).await;
    assert_eq!(doc(&ws.app).await["summaries"].as_array().unwrap().len(), 1);
    assert_eq!(op(&ws.app, json!({"op": "delete", "id": "summary/0"})).await.0, StatusCode::OK);
    while !doc(&ws.app).await["skills"].as_array().unwrap().is_empty() {
        let (s, v) = op(&ws.app, json!({"op": "delete", "id": "skillgroup/0"})).await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }
    // A resume still builds from one headline, no summary and no skills: no Summary section.
    let (s, v) = call(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": "Data Analyst. SQL, Python, dashboards and weekly reporting for regional teams.", "job": "Sample Analytics Analyst"})))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let run = wait_run(&ws.app, v["run_id"].as_str().unwrap()).await;
    assert_eq!(run["status"], "done", "{run}");
    let (_, a) = call(&ws.app, req(Method::GET, &format!("/api/applications/{}", run["app_id"].as_str().unwrap()), None)).await;
    let lines = a["report"]["document"].as_array().unwrap();
    assert!(!lines.is_empty(), "{a}");
    assert!(!lines.iter().any(|l| l["section"] == "Summary"), "no Summary section: {a}");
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

#[tokio::test]
async fn deleting_a_summary_carries_resume_overrides_along() {
    let ws = workspace();
    let (s, v) = call(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": "Data Analyst. SQL, Python, dashboards.", "job": "Override Labs Analyst"})))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let app = wait_run(&ws.app, v["run_id"].as_str().unwrap()).await["app_id"].as_str().unwrap().to_string();
    let (s, v) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": "summary/1", "text": "Override on summary two", "scope": "resume", "rebuild": false})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(op(&ws.app, json!({"op": "delete", "id": "summary/0"})).await.0, StatusCode::OK);
    let o = resume::store::SharedStore::open(&ws.dir.path().join("resume.db")).unwrap().with(|s| s.overrides().get("Override Labs Analyst")).unwrap();
    assert_eq!(o.replace.get("summary/0").map(String::as_str), Some("Override on summary two"));
    assert!(!o.replace.contains_key("summary/1"));
}

#[tokio::test]
async fn a_mission_whose_headline_was_deleted_rebuilds_with_a_headline_that_exists() {
    let ws = workspace();
    let (s, v) = call(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": "Data Analyst. SQL, Python, Tableau dashboards.", "job": "Headline Labs Analyst"})))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let app = wait_run(&ws.app, v["run_id"].as_str().unwrap()).await["app_id"].as_str().unwrap().to_string();
    let (_, a) = call(&ws.app, req(Method::GET, &format!("/api/applications/{app}"), None)).await;
    let used = a["report"]["headline"].as_str().unwrap().to_string();
    let d = doc(&ws.app).await;
    let i = texts(&d, "headlines").iter().position(|h| *h == used).expect("the built headline is a profile headline");
    assert_eq!(op(&ws.app, json!({"op": "delete", "id": format!("headline/{i}")})).await.0, StatusCode::OK);
    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/applications/{app}/rebuild"), Some(json!({})))).await;
    assert!(s.is_success(), "{v}");
    let run = wait_run(&ws.app, v["run_id"].as_str().unwrap()).await;
    assert_eq!(run["status"], "done", "{run}");
    let (_, a) = call(&ws.app, req(Method::GET, &format!("/api/applications/{app}"), None)).await;
    let now = a["report"]["headline"].as_str().unwrap().to_string();
    assert_ne!(now, used, "the deleted headline is not used again");
    assert!(texts(&doc(&ws.app).await, "headlines").contains(&now), "{now}");
}

#[tokio::test]
async fn each_add_and_delete_is_audited_without_its_text() {
    let ws = workspace();
    assert_eq!(op(&ws.app, json!({"op": "add_summary", "text": "Audit sample summary text."})).await.0, StatusCode::OK);
    assert_eq!(op(&ws.app, json!({"op": "delete", "id": "skillgroup/0"})).await.0, StatusCode::OK);
    let (_, log) = call(&ws.app, req(Method::GET, "/api/audit-log", None)).await;
    let all = log.to_string();
    assert!(all.contains("Profile edit: add_summary"), "{all}");
    assert!(all.contains("Profile edit: delete skillgroup/0"), "{all}");
    assert!(!all.contains("Audit sample summary text."));
}
