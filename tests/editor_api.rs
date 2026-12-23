//! Editor + chat API against the real build engine on a temporary profile copy.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::server::{router, AppConfig, AppState, EditorConfig};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tower::ServiceExt;

struct Ws {
    dir: tempfile::TempDir,
    app: Router,
}

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn workspace(with_assistant: bool) -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(&root).unwrap().store)).unwrap();
    state
        .enable_editor(EditorConfig {
            paths,
            backups: root.join("profile.backups"),
            assistant: with_assistant.then(|| Arc::new(resume::ai::Fake) as Arc<dyn resume::ai::Provider>),
            claude_bin: None,
        })
        .unwrap();
    Ws { app: router(state), dir }
}

/// A job's overrides as stored (read over a second connection to the workspace's database).
fn stored_overrides(ws: &Ws, job: &str) -> resume::overrides::Overrides {
    resume::store::SharedStore::open(&ws.dir.path().join("resume.db")).unwrap().with(|s| s.overrides().get(job)).unwrap()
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

async fn wait_run(app: &Router, id: &str) -> Value {
    for _ in 0..3000 {
        let (_, r) = call(app, req(Method::GET, &format!("/api/runs/{id}"), None)).await;
        if r["status"] == "done" || r["status"] == "failed" {
            assert_eq!(r["status"], "done", "{r}");
            return r;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("run never finished")
}

async fn build_app(app: &Router, job: &str) -> String {
    let jd = std::fs::read_to_string(fixtures().join("jd-frontend.txt")).unwrap();
    let (s, v) = call(app, req(Method::POST, "/api/runs", Some(json!({"jd": jd, "job": job})))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    wait_run(app, v["run_id"].as_str().unwrap()).await["app_id"].as_str().unwrap().to_string()
}

async fn doc_of(app: &Router, id: &str) -> Vec<Value> {
    let (_, a) = call(app, req(Method::GET, &format!("/api/applications/{id}"), None)).await;
    a["report"]["document"].as_array().unwrap().clone()
}

#[tokio::test]
async fn profile_doc_ops_and_undo() {
    let ws = workspace(false);
    let (s, d) = call(&ws.app, req(Method::GET, "/api/profile/doc", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(d["experience"][0]["bullets"][0]["id"], "exp/0/b/0");
    assert!(d["summaries"][0]["id"] == "summary/0" && d["skills"][0]["id"] == "skillgroup/0");
    assert_eq!(d["can_undo"], false);
    let (s, v) = call(&ws.app, req(Method::POST, "/api/profile/ops", Some(json!({"op": "set_text", "id": "exp/0/b/0", "text": "Edited via API"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (_, d) = call(&ws.app, req(Method::GET, "/api/profile/doc", None)).await;
    assert_eq!(d["experience"][0]["bullets"][0]["text"], "Edited via API");
    assert_eq!(d["can_undo"], true);
    let (s, _) = call(&ws.app, req(Method::POST, "/api/profile/ops", Some(json!({"op": "set_text", "id": "exp/0/b/0", "text": "  "})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, v) = call(&ws.app, req(Method::POST, "/api/profile/undo", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["undone"], true);
    let (_, d) = call(&ws.app, req(Method::GET, "/api/profile/doc", None)).await;
    assert_ne!(d["experience"][0]["bullets"][0]["text"], "Edited via API");
}

#[tokio::test]
async fn edits_for_one_resume_rebuild_it_without_touching_the_profile() {
    let ws = workspace(false);
    let profile_before = std::fs::read_to_string(ws.dir.path().join("profile.toml")).unwrap();
    let app = build_app(&ws.app, "Edit Co Frontend").await;
    let doc = doc_of(&ws.app, &app).await;
    let line = doc.iter().find(|l| l["id"].as_str().unwrap().starts_with("exp/0/")).unwrap();
    let id = line["id"].as_str().unwrap().to_string();

    let (s, v) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": id, "text": "Overridden for this job only", "scope": "resume"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    wait_run(&ws.app, v["run_id"].as_str().unwrap()).await;
    let after = doc_of(&ws.app, &app).await;
    let l = after.iter().find(|l| l["id"] == id.as_str()).unwrap();
    assert_eq!(l["text"], "Overridden for this job only");
    assert_eq!(l["overridden"], true);
    assert_eq!(std::fs::read_to_string(ws.dir.path().join("profile.toml")).unwrap(), profile_before);

    // Hide another bullet on this resume only.
    let other = after.iter().find(|l| l["id"].as_str().unwrap().starts_with("exp/0/") && l["id"] != id.as_str()).unwrap()["id"].as_str().unwrap().to_string();
    let (_, v) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": other, "hide": true, "scope": "resume"})))).await;
    wait_run(&ws.app, v["run_id"].as_str().unwrap()).await;
    assert!(!doc_of(&ws.app, &app).await.iter().any(|l| l["id"] == other.as_str()));
    // Hiding everywhere isn't a thing (use delete in the profile editor).
    let (s, _) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": other, "hide": true, "scope": "everywhere"})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn edits_everywhere_update_the_profile_and_the_resume() {
    let ws = workspace(false);
    let app = build_app(&ws.app, "Everywhere Co Role").await;
    let id = doc_of(&ws.app, &app).await.iter().find(|l| l["id"].as_str().unwrap().starts_with("exp/0/")).unwrap()["id"].as_str().unwrap().to_string();
    let (s, v) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": id, "text": "Updated in the master profile", "scope": "everywhere"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    wait_run(&ws.app, v["run_id"].as_str().unwrap()).await;
    assert!(std::fs::read_to_string(ws.dir.path().join("profile.toml")).unwrap().contains("Updated in the master profile"));
    let l = doc_of(&ws.app, &app).await.into_iter().find(|l| l["id"] == id.as_str()).unwrap();
    assert_eq!(l["text"], "Updated in the master profile");
    assert_eq!(l["overridden"], false);
}

#[tokio::test]
async fn chat_answers_and_proposes_guarded_edits() {
    let ws = workspace(true);
    let (_, st) = call(&ws.app, req(Method::GET, "/api/chat/status", None)).await;
    assert_eq!(st["available"], true);
    let app = build_app(&ws.app, "Chat Co Role").await;
    let (s, v) = call(&ws.app, req(Method::POST, "/api/chat", Some(json!({"app_id": app, "messages": [{"role": "user", "content": "Make my top bullet punchier"}]})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(!v["reply"].as_str().unwrap().is_empty());
    let p = &v["proposals"][0];
    assert_eq!(p["allowed"], true, "{p}");
    assert!(p["new_text"].as_str().unwrap().ends_with("(sharpened)"));
    assert!(!p["old_text"].as_str().unwrap().is_empty());
    assert!(v["reply_unverified"].is_null(), "a reply that only names a line is not marked: {v}");
    let (_, v) = call(&ws.app, req(Method::POST, "/api/chat", Some(json!({"app_id": app, "messages": [{"role": "user", "content": "Say I used Kubernetes"}]})))).await;
    assert_eq!(v["proposals"][0]["allowed"], false);
    assert!(v["proposals"][0]["problem"].as_str().unwrap().contains("Kubernetes"));
    // The reply itself ("Added Kubernetes as asked.") is kept but marked: Kubernetes isn't in the profile.
    assert!(v["reply_unverified"].as_str().unwrap().contains("Kubernetes"), "{v}");
    let (_, t) = call(&ws.app, req(Method::GET, &format!("/api/chat/thread/{app}"), None)).await;
    let last = t["messages"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["role"], "assistant");
    assert!(last["reply_unverified"].as_str().unwrap().contains("Kubernetes"), "saved with the reply: {last}");
    let first_reply = &t["messages"][1];
    assert!(first_reply.get("reply_unverified").is_none_or(Value::is_null), "a clean reply is not marked: {first_reply}");
    // A saved conversation keeps the mark (and only a short string).
    let msgs = json!([{"role": "user", "content": "q"}, {"role": "assistant", "content": "a", "reply_unverified": "adds skills not in your profile (Go)"}]);
    let (s, v) = call(&ws.app, req(Method::PUT, &format!("/api/chat/thread/{app}"), Some(json!({"messages": msgs})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (_, t) = call(&ws.app, req(Method::GET, &format!("/api/chat/thread/{app}"), None)).await;
    assert_eq!(t["messages"][1]["reply_unverified"], "adds skills not in your profile (Go)");

    let none = workspace(false);
    let (_, st) = call(&none.app, req(Method::GET, "/api/chat/status", None)).await;
    assert_eq!(st["available"], false);
    let (s, v) = call(&none.app, req(Method::POST, "/api/chat", Some(json!({"messages": [{"role": "user", "content": "hi"}]})))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    // desktop-ai-provider 7.2: plain copy pointing at Settings, no environment variable.
    assert_eq!(v["error"], resume::ai::copy::AI_OFF);
}

#[tokio::test]
async fn editor_writes_are_csrf_guarded() {
    let ws = workspace(true);
    for uri in ["/api/edits", "/api/profile/ops", "/api/chat"] {
        let r = Request::builder()
            .method(Method::POST)
            .uri(uri)
            .header(header::HOST, "127.0.0.1:7878")
            .header(header::ORIGIN, "https://evil.example")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("{}"))
            .unwrap();
        assert_eq!(call(&ws.app, r).await.0, StatusCode::FORBIDDEN, "{uri}");
    }
}

#[tokio::test]
async fn edits_are_checked_against_the_text_the_user_saw() {
    let ws = workspace(false);
    let app = build_app(&ws.app, "Stale Co Role").await;
    let id = doc_of(&ws.app, &app).await.iter().find(|l| l["id"].as_str().unwrap().starts_with("exp/0/")).unwrap()["id"].as_str().unwrap().to_string();
    let (s, v) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": id, "text": "New", "scope": "everywhere", "expected_old": "not what is there"})))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{v}");
    let (s, _) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": id, "text": "New", "scope": "resume", "expected_old": "not what is there"})))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert!(!std::fs::read_to_string(ws.dir.path().join("profile.toml")).unwrap().contains("\"New\""));
}

#[tokio::test]
async fn profile_deletes_carry_resume_overrides_along() {
    let ws = workspace(false);
    let app = build_app(&ws.app, "Reindex Co Role").await;
    let (s, v) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": "exp/0/b/2", "text": "Override on bullet two", "scope": "resume", "rebuild": false})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, v) = call(&ws.app, req(Method::POST, "/api/profile/ops", Some(json!({"op": "delete", "id": "exp/0/b/0"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let o = stored_overrides(&ws, "Reindex Co Role");
    assert_eq!(o.replace.get("exp/0/b/1").map(String::as_str), Some("Override on bullet two"));
    assert!(!o.replace.contains_key("exp/0/b/2"));
}

#[tokio::test]
async fn edits_during_a_rebuild_are_saved_and_rebuilt_after_it() {
    let ws = workspace(false);
    let jd = std::fs::read_to_string(fixtures().join("jd-frontend.txt")).unwrap();
    let (_, v) = call(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": jd, "job": "Busy Co Role", "max_pages": 3})))).await;
    let first = wait_run(&ws.app, v["run_id"].as_str().unwrap()).await;
    let app = first["app_id"].as_str().unwrap().to_string();
    let id = doc_of(&ws.app, &app).await.iter().find(|l| l["id"].as_str().unwrap().starts_with("exp/0/")).unwrap()["id"].as_str().unwrap().to_string();
    // Start a rebuild, then edit while it runs.
    let (_, r) = call(&ws.app, req(Method::POST, &format!("/api/applications/{app}/rebuild"), None)).await;
    let (s, v) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": id, "text": "Edited mid-rebuild", "scope": "resume"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["rebuild_pending"], true, "{v}");
    wait_run(&ws.app, r["run_id"].as_str().unwrap()).await;
    for _ in 0..400 {
        let doc = doc_of(&ws.app, &app).await;
        if doc.iter().any(|l| l["text"] == "Edited mid-rebuild") {
            let (_, a) = call(&ws.app, req(Method::GET, &format!("/api/applications/{app}"), None)).await;
            assert_eq!(a["report"]["max_pages"], 3, "rebuilds keep the page limit");
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("pending rebuild never applied the edit");
}

#[tokio::test]
async fn a_described_brief_builds_a_resume_and_is_kept_for_rebuilds() {
    let ws = workspace(false);
    let brief = "Analytics-leaning resume for data roles. Emphasize SQL, Python, dbt and Docker.";
    let (s, v) = call(&ws.app, req(Method::POST, "/api/runs", Some(json!({"brief": brief, "job": "Platform Brief"})))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let run = wait_run(&ws.app, v["run_id"].as_str().unwrap()).await;
    let app = run["app_id"].as_str().unwrap().to_string();
    let (_, a) = call(&ws.app, req(Method::GET, &format!("/api/applications/{app}"), None)).await;
    assert_eq!(a["report"]["from_brief"], true, "{}", a["report"]);
    let matched: Vec<String> = a["report"]["matched"].as_array().unwrap().iter().map(|k| k["term"].as_str().or(k["canonical"].as_str()).unwrap_or_default().to_string()).collect();
    for want in ["SQL", "Python", "Docker"] {
        assert!(matched.iter().any(|m| m == want), "{want} in {matched:?}");
    }
    // Rebuilds stay brief builds.
    let (_, r) = call(&ws.app, req(Method::POST, &format!("/api/applications/{app}/rebuild"), None)).await;
    wait_run(&ws.app, r["run_id"].as_str().unwrap()).await;
    let (_, a) = call(&ws.app, req(Method::GET, &format!("/api/applications/{app}"), None)).await;
    assert_eq!(a["report"]["from_brief"], true);
}

#[tokio::test]
async fn briefs_need_a_job_name_and_recognisable_keywords() {
    let ws = workspace(false);
    for body in [
        json!({"brief": "Emphasize Rust and Go", "job": ""}),
        json!({"brief": "   ", "job": "Empty Brief"}),
        json!({"brief": "make it look nice please", "job": "Vague Brief"}),
        json!({"brief": "Rust", "jd": "React engineer", "job": "Both Given"}),
    ] {
        let (s, v) = call(&ws.app, req(Method::POST, "/api/runs", Some(body.clone()))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body} -> {v}");
    }
    let (_, v) = call(&ws.app, req(Method::POST, "/api/runs", Some(json!({"brief": "make it look nice please", "job": "Vague Brief"})))).await;
    assert!(v["error"].as_str().unwrap_or_default().contains("skills"), "{v}");
}

#[tokio::test]
async fn everywhere_edits_work_on_overridden_lines_and_clear_legacy_overrides() {
    let ws = workspace(false);
    let app = build_app(&ws.app, "Over Co Role").await;
    let doc = doc_of(&ws.app, &app).await;
    let line = doc.iter().find(|l| l["id"].as_str().unwrap().starts_with("exp/0/")).unwrap().clone();
    let id = line["id"].as_str().unwrap().to_string();
    let (s, v) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": id, "text": "Resume-only wording", "scope": "resume", "expected_old": line["raw"]})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    wait_run(&ws.app, v["run_id"].as_str().unwrap()).await;
    // The line now shows the override; saving it everywhere sends that text as expected_old.
    let (s, v) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": id, "text": "Everywhere wording", "scope": "everywhere", "expected_old": "Resume-only wording"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    wait_run(&ws.app, v["run_id"].as_str().unwrap()).await;
    let (_, a) = call(&ws.app, req(Method::GET, &format!("/api/applications/{app}"), None)).await;
    assert!(a["report"]["document"].as_array().unwrap().iter().any(|l| l["text"] == "Everywhere wording"), "{}", a["report"]["document"]);
    assert_eq!(a["report"]["stale_overrides"], json!([]), "the superseded override is cleared, not left stale");

    // A legacy override (no remembered text) is cleared by an everywhere edit too.
    let legacy: resume::overrides::Overrides = serde_json::from_value(json!({"replace": {id.clone(): "Legacy override"}, "hide": []})).unwrap();
    resume::store::SharedStore::open(&ws.dir.path().join("resume.db")).unwrap().with(|s| s.overrides().put("Over Co Role", &legacy)).unwrap();
    let (s, v) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": id, "text": "Newest wording", "scope": "everywhere", "rebuild": false})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let o = stored_overrides(&ws, "Over Co Role");
    assert!(!o.replace.contains_key(&id), "{o:?}");
    assert!(!ws.dir.path().join("overrides").exists(), "overrides live in the store, not in files");
}

#[tokio::test]
async fn stale_overrides_are_reported_on_the_rebuilt_resume() {
    let ws = workspace(false);
    let app = build_app(&ws.app, "Stale Report Role").await;
    let doc = doc_of(&ws.app, &app).await;
    let id = doc.iter().find(|l| l["id"].as_str().unwrap().starts_with("exp/0/")).unwrap()["id"].as_str().unwrap().to_string();
    let (s, _) = call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": id, "text": "Per-resume text", "scope": "resume", "rebuild": false})))).await;
    assert_eq!(s, StatusCode::OK);
    // The profile line changes underneath it (from the Profile stage).
    let (s, _) = call(&ws.app, req(Method::POST, "/api/profile/ops", Some(json!({"op": "set_text", "id": id, "text": "Profile rewrite"})))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, r) = call(&ws.app, req(Method::POST, &format!("/api/applications/{app}/rebuild"), None)).await;
    wait_run(&ws.app, r["run_id"].as_str().unwrap()).await;
    let (_, a) = call(&ws.app, req(Method::GET, &format!("/api/applications/{app}"), None)).await;
    assert_eq!(a["report"]["stale_overrides"], json!([id]));
}

#[tokio::test]
async fn undo_also_restores_reindexed_overrides() {
    let ws = workspace(false);
    let app = build_app(&ws.app, "Undo Co Role").await;
    call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": "exp/0/b/2", "text": "Override two", "scope": "resume", "rebuild": false})))).await;
    call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": "exp/0/b/0", "text": "Override zero", "scope": "resume", "rebuild": false})))).await;
    let (s, _) = call(&ws.app, req(Method::POST, "/api/profile/ops", Some(json!({"op": "delete", "id": "exp/0/b/0"})))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(stored_overrides(&ws, "Undo Co Role").replace.get("exp/0/b/1").map(String::as_str), Some("Override two"));
    let (_, v) = call(&ws.app, req(Method::POST, "/api/profile/undo", None)).await;
    assert_eq!(v["undone"], true);
    let o = stored_overrides(&ws, "Undo Co Role");
    assert_eq!(o.replace.get("exp/0/b/2").map(String::as_str), Some("Override two"), "{o:?}");
    assert_eq!(o.replace.get("exp/0/b/0").map(String::as_str), Some("Override zero"));
}

#[tokio::test]
async fn undo_with_an_unreadable_override_snapshot_changes_nothing() {
    let ws = workspace(false);
    let app = build_app(&ws.app, "Snap Co Role").await;
    call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": "exp/0/b/2", "text": "Override two", "scope": "resume", "rebuild": false})))).await;
    let (s, _) = call(&ws.app, req(Method::POST, "/api/profile/ops", Some(json!({"op": "delete", "id": "exp/0/b/0"})))).await;
    assert_eq!(s, StatusCode::OK);
    // The snapshot saved next to the backup is damaged.
    let side = std::fs::read_dir(ws.dir.path().join("profile.backups"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| p.to_string_lossy().ends_with(".overrides.json"))
        .expect("the delete saved an override snapshot");
    std::fs::write(&side, json!({"snap-co-role.json": "{ broken"}).to_string()).unwrap();
    let profile = std::fs::read_to_string(ws.dir.path().join("profile.toml")).unwrap();
    let overrides = stored_overrides(&ws, "Snap Co Role");
    let (s, v) = call(&ws.app, req(Method::POST, "/api/profile/undo", None)).await;
    assert_eq!(s, StatusCode::INTERNAL_SERVER_ERROR);
    let msg = v["error"].as_str().unwrap();
    assert!(msg.contains(side.file_name().unwrap().to_str().unwrap()), "the error names the snapshot to fix or remove: {msg}");
    assert_eq!(std::fs::read_to_string(ws.dir.path().join("profile.toml")).unwrap(), profile, "the profile is not undone alone");
    assert_eq!(serde_json::to_value(stored_overrides(&ws, "Snap Co Role")).unwrap(), serde_json::to_value(&overrides).unwrap());

    // Removing it, as the message says, lets Undo restore the profile alone.
    std::fs::remove_file(&side).unwrap();
    let (s, v) = call(&ws.app, req(Method::POST, "/api/profile/undo", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["undone"], true);
}

#[tokio::test]
async fn undo_whose_override_restore_fails_leaves_the_profile_as_it_was() {
    let ws = workspace(false);
    let app = build_app(&ws.app, "Lock Co Role").await;
    call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": "exp/0/b/2", "text": "Override two", "scope": "resume", "rebuild": false})))).await;
    let (s, _) = call(&ws.app, req(Method::POST, "/api/profile/ops", Some(json!({"op": "delete", "id": "exp/0/b/0"})))).await;
    assert_eq!(s, StatusCode::OK);
    let profile = std::fs::read_to_string(ws.dir.path().join("profile.toml")).unwrap();
    // The database refuses the restore (as a busy or failing disk would).
    let db = resume::store::SharedStore::open(&ws.dir.path().join("resume.db")).unwrap();
    db.with(|s| Ok(s.conn().execute_batch("CREATE TRIGGER no_restore BEFORE UPDATE ON overrides BEGIN SELECT RAISE(ABORT, 'disk full'); END;")?)).unwrap();
    let (s, _) = call(&ws.app, req(Method::POST, "/api/profile/undo", None)).await;
    assert_eq!(s, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(std::fs::read_to_string(ws.dir.path().join("profile.toml")).unwrap(), profile, "the profile is not undone without its overrides");
    // Once the database accepts writes again, the same Undo works.
    db.with(|s| Ok(s.conn().execute_batch("DROP TRIGGER no_restore;")?)).unwrap();
    let (s, v) = call(&ws.app, req(Method::POST, "/api/profile/undo", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(stored_overrides(&ws, "Lock Co Role").replace.get("exp/0/b/2").map(String::as_str), Some("Override two"));
}

#[tokio::test]
async fn undo_whose_database_commit_fails_puts_the_profile_back() {
    let ws = workspace(false);
    let app = build_app(&ws.app, "Commit Co Role").await;
    call(&ws.app, req(Method::POST, "/api/edits", Some(json!({"app_id": app, "id": "exp/0/b/2", "text": "Override two", "scope": "resume", "rebuild": false})))).await;
    let (s, _) = call(&ws.app, req(Method::POST, "/api/profile/ops", Some(json!({"op": "delete", "id": "exp/0/b/0"})))).await;
    assert_eq!(s, StatusCode::OK);
    let profile = std::fs::read_to_string(ws.dir.path().join("profile.toml")).unwrap();
    // Every statement succeeds but COMMIT fails (a deferred foreign key, as an I/O error would).
    let db = resume::store::SharedStore::open(&ws.dir.path().join("resume.db")).unwrap();
    db.with(|s| {
        Ok(s.conn().execute_batch(
            "CREATE TABLE commit_breaker (app TEXT REFERENCES applications (id) DEFERRABLE INITIALLY DEFERRED);
             CREATE TRIGGER break_commit AFTER UPDATE ON overrides BEGIN INSERT INTO commit_breaker VALUES ('no-such-app'); END;",
        )?)
    })
    .unwrap();
    let (s, _) = call(&ws.app, req(Method::POST, "/api/profile/undo", None)).await;
    assert_eq!(s, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(std::fs::read_to_string(ws.dir.path().join("profile.toml")).unwrap(), profile, "the profile is put back");
    let (_, d) = call(&ws.app, req(Method::GET, "/api/profile/doc", None)).await;
    assert_eq!(d["can_undo"], true, "the backup is kept for another try");
    db.with(|s| Ok(s.conn().execute_batch("DROP TRIGGER break_commit; DROP TABLE commit_breaker;")?)).unwrap();
    let (s, v) = call(&ws.app, req(Method::POST, "/api/profile/undo", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(stored_overrides(&ws, "Commit Co Role").replace.get("exp/0/b/2").map(String::as_str), Some("Override two"));
}

#[tokio::test]
async fn undo_without_override_changes_does_not_wait_for_the_database() {
    let ws = workspace(false);
    let (s, _) = call(&ws.app, req(Method::POST, "/api/profile/ops", Some(json!({"op": "set_text", "id": "exp/0/b/0", "text": "Reworded lead bullet"})))).await;
    assert_eq!(s, StatusCode::OK);
    // Another connection holds the write lock (a long CLI run, say).
    let db = resume::store::SharedStore::open(&ws.dir.path().join("resume.db")).unwrap();
    db.with(|s| Ok(s.conn().execute_batch("BEGIN IMMEDIATE")?)).unwrap();
    let started = std::time::Instant::now();
    let (s, v) = call(&ws.app, req(Method::POST, "/api/profile/undo", None)).await;
    db.with(|s| Ok(s.conn().execute_batch("ROLLBACK")?)).unwrap();
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(started.elapsed() < Duration::from_secs(2), "took {:?}", started.elapsed());
}

#[cfg(unix)]
#[tokio::test]
async fn an_undo_that_happened_is_reported_as_done_even_if_its_backup_stays() {
    use std::os::unix::fs::PermissionsExt;
    let ws = workspace(false);
    let original = std::fs::read_to_string(ws.dir.path().join("profile.toml")).unwrap();
    let (s, _) = call(&ws.app, req(Method::POST, "/api/profile/ops", Some(json!({"op": "set_text", "id": "exp/0/b/0", "text": "Reworded lead bullet"})))).await;
    assert_eq!(s, StatusCode::OK);
    let backups = ws.dir.path().join("profile.backups");
    std::fs::set_permissions(&backups, std::fs::Permissions::from_mode(0o500)).unwrap();
    let (s, v) = call(&ws.app, req(Method::POST, "/api/profile/undo", None)).await;
    std::fs::set_permissions(&backups, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["undone"], true);
    assert!(v["warning"].as_str().is_some_and(|w| w.contains("remove")), "{v}");
    assert_eq!(std::fs::read_to_string(ws.dir.path().join("profile.toml")).unwrap(), original);
}

#[tokio::test]
async fn a_conversation_that_cannot_be_read_is_not_overwritten_by_the_next_reply() {
    let ws = workspace(true);
    let a = build_app(&ws.app, "Unread Co Role").await;
    let (s, _) = call(&ws.app, req(Method::POST, "/api/chat", Some(json!({"app_id": a, "messages": [{"role": "user", "content": "First question"}]})))).await;
    assert_eq!(s, StatusCode::OK);
    // The stored conversation stops decoding (as a failed read would).
    let db = resume::store::SharedStore::open(&ws.dir.path().join("resume.db")).unwrap();
    db.with(|s| Ok(s.conn().execute("UPDATE chat_threads SET messages_json = '{\"kept\": true}' WHERE app_id = ?1", [&a])?)).unwrap();
    let (s, v) = call(&ws.app, req(Method::POST, "/api/chat", Some(json!({"app_id": a, "messages": [{"role": "user", "content": "Second question"}]})))).await;
    assert_eq!(s, StatusCode::OK, "the reply still reaches the user: {v}");
    let raw: String = db.with(|s| Ok(s.conn().query_row("SELECT messages_json FROM chat_threads WHERE app_id = ?1", [&a], |r| r.get(0))?)).unwrap();
    assert_eq!(raw, r#"{"kept": true}"#, "the unreadable history was not replaced by the latest exchange");
}

#[tokio::test]
async fn each_resume_keeps_its_own_saved_conversation() {
    let ws = workspace(true);
    let a = build_app(&ws.app, "Thread Co Role").await;
    let b = build_app(&ws.app, "Other Co Role").await;
    let (s, v) = call(&ws.app, req(Method::POST, "/api/chat", Some(json!({"app_id": a, "messages": [{"role": "user", "content": "Make my top bullet punchier"}]})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    // Saved after the reply: the question, the answer and its proposals.
    let (s, t) = call(&ws.app, req(Method::GET, &format!("/api/chat/thread/{a}"), None)).await;
    assert_eq!(s, StatusCode::OK);
    let msgs = t["messages"].as_array().unwrap();
    assert_eq!(msgs.len(), 2, "{t}");
    assert_eq!(msgs[0]["content"], "Make my top bullet punchier");
    assert_eq!(msgs[1]["role"], "assistant");
    assert!(msgs[1]["proposals"].as_array().is_some_and(|p| !p.is_empty()));
    // Another resume has its own (empty) thread.
    let (_, t2) = call(&ws.app, req(Method::GET, &format!("/api/chat/thread/{b}"), None)).await;
    assert_eq!(t2["messages"], json!([]));
    // Counts for mission badges.
    let (_, c) = call(&ws.app, req(Method::GET, "/api/chat/threads", None)).await;
    assert_eq!(c[&a], 2, "{c}");
    assert!(c.get(&b).is_none());
    // The client can save applied/dismissed state; bad threads are rejected.
    let mut edited = t["messages"].clone();
    edited[1]["proposals"][0]["applied"] = json!(true);
    let (s, _) = call(&ws.app, req(Method::PUT, &format!("/api/chat/thread/{a}"), Some(json!({"messages": edited})))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, t) = call(&ws.app, req(Method::GET, &format!("/api/chat/thread/{a}"), None)).await;
    assert_eq!(t["messages"][1]["proposals"][0]["applied"], true);
    let too_many: Vec<Value> = (0..201).map(|i| json!({"role": "user", "content": format!("m{i}")})).collect();
    let (s, _) = call(&ws.app, req(Method::PUT, &format!("/api/chat/thread/{a}"), Some(json!({"messages": too_many})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = call(&ws.app, req(Method::PUT, &format!("/api/chat/thread/{a}"), Some(json!({"messages": [{"role": "system", "content": "x"}]})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = call(&ws.app, req(Method::GET, "/api/chat/thread/..%2Fetc", None)).await;
    assert!(s == StatusCode::BAD_REQUEST || s == StatusCode::NOT_FOUND);
    // Clear, then delete the resume: the thread file goes too.
    let (s, _) = call(&ws.app, req(Method::DELETE, &format!("/api/chat/thread/{a}"), None)).await;
    assert_eq!(s, StatusCode::OK);
    let (_, t) = call(&ws.app, req(Method::GET, &format!("/api/chat/thread/{a}"), None)).await;
    assert_eq!(t["messages"], json!([]));
    call(&ws.app, req(Method::POST, "/api/chat", Some(json!({"app_id": b, "messages": [{"role": "user", "content": "hi"}]})))).await;
    let (_, counts) = call(&ws.app, req(Method::GET, "/api/chat/threads", None)).await;
    assert_eq!(counts[&b], 2, "{counts}");
    let (s, _) = call(&ws.app, req(Method::DELETE, &format!("/api/applications/{b}"), None)).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (_, counts) = call(&ws.app, req(Method::GET, "/api/chat/threads", None)).await;
    assert!(counts.get(&b).is_none(), "{counts}");
    let (_, t) = call(&ws.app, req(Method::GET, &format!("/api/chat/thread/{b}"), None)).await;
    assert_eq!(t["messages"], json!([]));
    assert!(!ws.dir.path().join("chats").exists(), "conversations live in the store, not in files");
}
