//! Resume build options (add-resume-build-options) and the Resumes Rebuild control
//! (add-resume-rebuild), over HTTP against the real build engine on a copy of the FICTIONAL
//! Jordan Sample profile.
//!
//! - Settings → Resume defaults: `GET/PUT/DELETE /api/resume-defaults`, persisted server-side and
//!   fed to every HUD build path (a new build, a rebuild, a batch, the assistant's rebuild).
//! - Per-resume options: `GET/PUT /api/applications/{id}/options` (saved with the mission; a save
//!   rebuilds it).
//! - Stale detection: `GET /api/applications/build-state` says which resumes were built from an
//!   older profile or older defaults.
//! - A rebuild keeps the resume's per-resume edits (overrides) and its status.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::{Paths, TailorOpts};
use resume::server::{router, AppConfig, AppState, EditorConfig};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tower::ServiceExt;

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    /// The build options every build was given, in order.
    seen: Arc<Mutex<Vec<Value>>>,
}

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn workspace() -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let mut cfg = AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(&root).unwrap().store);
    let seen: Arc<Mutex<Vec<Value>>> = Arc::default();
    let (real, log) = (cfg.builder.clone(), seen.clone());
    cfg.builder = Arc::new(move |jd: &str, opts: &TailorOpts, l: &mut dyn FnMut(String)| {
        log.lock().unwrap().push(serde_json::to_value(opts).unwrap());
        real(jd, opts, l)
    });
    // Batch links resolve to the fixture job description (no network).
    cfg.fetcher = Arc::new(|url: &str, _: &mut dyn FnMut(String)| {
        let posting = resume::fetch::JobPosting {
            url: url.to_string(),
            title: Some("Frontend Engineer".into()),
            company: Some("Batch Co".into()),
            text: std::fs::read_to_string(fixtures().join("jd-frontend.txt")).unwrap(),
            strategy: resume::fetch::Strategy::JsonLd,
        };
        Ok((posting, resume::evals::Quality { score: 0.9, pass: true, checks: vec![] }))
    });
    let state = AppState::new(cfg).unwrap();
    state.enable_editor(EditorConfig { paths, backups: root.join("profile.backups"), assistant: None, claude_bin: None }).unwrap();
    Ws { app: router(state), _dir: dir, seen }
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

async fn call(app: &Router, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(req(method, uri, body)).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn wait_run(app: &Router, id: &str) -> Value {
    for _ in 0..6000 {
        let (_, r) = call(app, Method::GET, &format!("/api/runs/{id}"), None).await;
        if r["status"] == "done" || r["status"] == "failed" {
            assert_eq!(r["status"], "done", "{r}");
            return r;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("run never finished")
}

fn jd() -> String {
    std::fs::read_to_string(fixtures().join("jd-frontend.txt")).unwrap()
}

async fn build(ws: &Ws, job: &str, extra: Value) -> String {
    let mut body = json!({"jd": jd(), "job": job});
    for (k, v) in extra.as_object().cloned().unwrap_or_default() {
        body[k] = v;
    }
    let (s, v) = call(&ws.app, Method::POST, "/api/runs", Some(body)).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    wait_run(&ws.app, v["run_id"].as_str().unwrap()).await["app_id"].as_str().unwrap().to_string()
}

async fn app_of(ws: &Ws, id: &str) -> Value {
    call(&ws.app, Method::GET, &format!("/api/applications/{id}"), None).await.1
}

async fn rebuild(ws: &Ws, id: &str) {
    let (s, v) = call(&ws.app, Method::POST, &format!("/api/applications/{id}/rebuild"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    wait_run(&ws.app, v["run_id"].as_str().unwrap()).await;
}

async fn state_of(ws: &Ws) -> Value {
    let (s, v) = call(&ws.app, Method::GET, "/api/applications/build-state", None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

fn lines(a: &Value) -> Vec<String> {
    a["report"]["document"].as_array().unwrap().iter().map(|l| l["id"].as_str().unwrap().to_string()).collect()
}

fn last_opts(ws: &Ws) -> Value {
    ws.seen.lock().unwrap().last().cloned().unwrap()
}

// ------------------------------------------------------------------ Settings → Resume defaults

#[tokio::test]
async fn resume_defaults_start_empty_list_the_profile_choices_and_persist() {
    let ws = workspace();
    let (s, d) = call(&ws.app, Method::GET, "/api/resume-defaults", None).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    assert_eq!(d["options"], json!({}), "nothing saved: every field is automatic");
    assert_eq!(d["profile"]["page_default"], 2, "the profile's own page limit");
    assert_eq!(d["profile"]["headlines"][0], "Data Analyst (SQL, Python, dbt, Looker)");
    assert!(d["profile"]["summaries"].as_array().unwrap().len() >= 2);
    assert_eq!(d["profile"]["links"][0]["label"], "example.com/in/jordan-sample");
    // Only the sections the template prints and the profile has content for.
    let secs = &d["profile"]["sections"];
    for k in ["summary", "skills", "experience", "projects", "education", "certifications"] {
        assert_eq!(secs[k], true, "{k}: {secs}");
    }
    // No keyword knob: the engine has none, so the API offers none.
    assert!(d["options"].get("keywords").is_none() && d["profile"].get("keywords").is_none());

    let want = json!({"pages": 1, "headline": "Senior Data Analyst (SQL, Python, dbt, Statistics)", "sections": {"projects": false}, "hidden_links": ["example.org/jordan-sample"]});
    let (s, v) = call(&ws.app, Method::PUT, "/api/resume-defaults", Some(json!({"options": want}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (_, d) = call(&ws.app, Method::GET, "/api/resume-defaults", None).await;
    assert_eq!(d["options"]["pages"], 1);
    assert_eq!(d["options"]["headline"], want["headline"]);
    assert_eq!(d["options"]["sections"]["projects"], false);
    assert_eq!(d["options"]["sections"]["experience"], true, "unnamed sections stay on");
    assert_eq!(d["options"]["hidden_links"], json!(["example.org/jordan-sample"]));

    // Reset to defaults.
    let (s, v) = call(&ws.app, Method::DELETE, "/api/resume-defaults", None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(call(&ws.app, Method::GET, "/api/resume-defaults", None).await.1["options"], json!({}));
}

#[tokio::test]
async fn resume_defaults_are_validated() {
    let ws = workspace();
    for (bad, why) in [
        (json!({"pages": 5}), "pages"),
        (json!({"pages": "two"}), "pages"),
        (json!({"headline": "Chief Imaginary Officer"}), "headline not in the profile"),
        (json!({"summary": "A summary the profile does not have"}), "summary not in the profile"),
        (json!({"hidden_links": ["not-a-link-of-mine"]}), "unknown link"),
        (json!({"sections": {"experience": false, "projects": false, "skills": false, "education": false}}), "no content left"),
        (json!({"keywords": 30}), "no such knob"),
    ] {
        let (s, v) = call(&ws.app, Method::PUT, "/api/resume-defaults", Some(json!({"options": bad}))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{why}: {v}");
        assert!(v["error"].as_str().is_some_and(|e| !e.is_empty()), "{why}: says why: {v}");
    }
    // Experience may be off while another content section stays.
    let (s, v) = call(&ws.app, Method::PUT, "/api/resume-defaults", Some(json!({"options": {"sections": {"experience": false}}}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

#[tokio::test]
async fn the_defaults_feed_a_new_build_and_change_what_it_prints() {
    let ws = workspace();
    let opts = json!({"pages": 1, "sections": {"projects": false, "summary": false}, "hidden_links": ["example.org/jordan-sample"]});
    let (s, v) = call(&ws.app, Method::PUT, "/api/resume-defaults", Some(json!({"options": opts}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let id = build(&ws, "Defaults Co Frontend", json!({})).await;
    assert_eq!(last_opts(&ws)["build"]["pages"], 1, "the builder got the defaults: {}", last_opts(&ws));
    let a = app_of(&ws, &id).await;
    assert_eq!(a["report"]["page_limit"], 1, "{}", a["report"]);
    assert_eq!(a["report"]["pages"], 1);
    // The page count is the PDF's own (a section that spills onto a last page counts).
    let info = std::process::Command::new("pdfinfo").arg(a["pdf"].as_str().unwrap()).output().unwrap();
    let pdf_pages = String::from_utf8_lossy(&info.stdout).lines().find_map(|l| l.strip_prefix("Pages:").map(|n| n.trim().parse::<u64>().unwrap())).unwrap();
    assert_eq!(a["report"]["pages"].as_u64(), Some(pdf_pages), "the report's page count is the PDF's");
    let ids = lines(&a);
    assert!(!ids.iter().any(|l| l.starts_with("proj/")), "projects off: {ids:?}");
    assert!(!ids.iter().any(|l| l.starts_with("summary/")), "summary off: {ids:?}");
    let tex = std::fs::read_to_string(a["tex"].as_str().unwrap()).unwrap();
    assert!(!tex.contains("\\section{Projects}") && !tex.contains("\\section{Summary}"));
    assert!(tex.contains("\\section{Experience}"));
    assert!(!tex.contains("example.org/jordan-sample") && tex.contains("example.com/in/jordan-sample"), "the hidden link is left out");
    // Honest page fitting: what was left out to fit is listed, never shortened text.
    let trimmed = a["report"]["trimmed"].as_array().unwrap();
    assert!(trimmed.iter().all(|t| t.as_str().unwrap().starts_with("bullet") || t.as_str().unwrap().starts_with("project") || t.as_str().unwrap().starts_with("non-matching")), "{trimmed:?}");
}

#[tokio::test]
async fn fit_content_has_no_page_limit_and_trims_nothing() {
    let ws = workspace();
    call(&ws.app, Method::PUT, "/api/resume-defaults", Some(json!({"options": {"pages": "fit"}}))).await;
    let id = build(&ws, "Fit Co Frontend", json!({})).await;
    let a = app_of(&ws, &id).await;
    assert_eq!(a["report"]["fit_content"], true, "{}", a["report"]);
    assert_eq!(a["report"]["trimmed"], json!([]));
}

#[tokio::test]
async fn a_fixed_headline_and_summary_are_used() {
    let ws = workspace();
    let (_, d) = call(&ws.app, Method::GET, "/api/resume-defaults", None).await;
    let h = d["profile"]["headlines"][2].as_str().unwrap().to_string();
    let sum = d["profile"]["summaries"][3].as_str().unwrap().to_string();
    let (s, v) = call(&ws.app, Method::PUT, "/api/resume-defaults", Some(json!({"options": {"headline": h, "summary": sum}}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let id = build(&ws, "Fixed Co Frontend", json!({})).await;
    let a = app_of(&ws, &id).await;
    assert_eq!(a["report"]["headline"], h.as_str());
    assert!(lines(&a).contains(&"summary/3".to_string()), "{:?}", lines(&a));
}

// ------------------------------------------------------------------ per-resume options

#[tokio::test]
async fn per_resume_options_override_the_defaults_for_that_resume_only_and_rebuild_it() {
    let ws = workspace();
    let a1 = build(&ws, "One Co Frontend", json!({})).await;
    let a2 = build(&ws, "Two Co Frontend", json!({})).await;
    let st = state_of(&ws).await;
    assert_eq!(st["items"][&a1]["label"], "Uses your defaults", "{st}");
    assert_eq!(st["items"][&a1]["custom"], false);

    let (s, v) = call(&ws.app, Method::PUT, &format!("/api/applications/{a1}/options"), Some(json!({"options": {"pages": 1, "sections": {"projects": false}}}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    wait_run(&ws.app, v["run_id"].as_str().expect("saving the options rebuilds")).await;
    let a = app_of(&ws, &a1).await;
    assert_eq!(a["report"]["page_limit"], 1);
    assert!(!lines(&a).iter().any(|l| l.starts_with("proj/")));
    let st = state_of(&ws).await;
    assert_eq!(st["items"][&a1]["label"], "Custom: 1 page, 1 section off", "{st}");
    assert_eq!(st["items"][&a1]["custom"], true);
    assert_eq!(st["items"][&a2]["label"], "Uses your defaults");
    let (_, o) = call(&ws.app, Method::GET, &format!("/api/applications/{a1}/options"), None).await;
    assert_eq!(o["options"]["pages"], 1, "{o}");
    assert_eq!(o["effective"]["pages"], 1);

    // A later rebuild keeps them.
    rebuild(&ws, &a1).await;
    assert_eq!(last_opts(&ws)["build"]["pages"], 1, "{}", last_opts(&ws));
    // Back to the defaults.
    let (s, v) = call(&ws.app, Method::PUT, &format!("/api/applications/{a1}/options"), Some(json!({"options": null}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    wait_run(&ws.app, v["run_id"].as_str().unwrap()).await;
    assert_eq!(state_of(&ws).await["items"][&a1]["label"], "Uses your defaults");
    // Bad options are refused before anything is saved.
    let (s, _) = call(&ws.app, Method::PUT, &format!("/api/applications/{a1}/options"), Some(json!({"options": {"pages": 9}}))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = call(&ws.app, Method::PUT, "/api/applications/no-such-app/options", Some(json!({"options": {"pages": 1}}))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn options_given_with_a_new_build_are_kept_as_that_resumes_own() {
    let ws = workspace();
    let id = build(&ws, "Launch Co Frontend", json!({"options": {"pages": 1, "sections": {"projects": false}}})).await;
    assert_eq!(last_opts(&ws)["build"]["pages"], 1);
    let st = state_of(&ws).await;
    assert_eq!(st["items"][&id]["custom"], true, "{st}");
    rebuild(&ws, &id).await;
    assert_eq!(last_opts(&ws)["build"]["sections"]["projects"], false, "{}", last_opts(&ws));
}

#[tokio::test]
async fn every_build_path_gets_the_options() {
    let ws = workspace();
    call(&ws.app, Method::PUT, "/api/resume-defaults", Some(json!({"options": {"pages": 1}}))).await;
    // A new build.
    let id = build(&ws, "Path Co Frontend", json!({})).await;
    assert_eq!(last_opts(&ws)["build"]["pages"], 1);
    // A rebuild.
    rebuild(&ws, &id).await;
    assert_eq!(last_opts(&ws)["build"]["pages"], 1);
    // A batch of links.
    let (s, v) = call(&ws.app, Method::POST, "/api/batch", Some(json!({"urls": ["https://jobs.example.com/batch-1"]}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    wait_run(&ws.app, v["queued"][0]["run_id"].as_str().unwrap()).await;
    assert_eq!(last_opts(&ws)["build"]["pages"], 1, "{}", last_opts(&ws));
    // A batch with its own options.
    let (_, v) = call(&ws.app, Method::POST, "/api/batch", Some(json!({"urls": ["https://jobs.example.com/batch-2"], "options": {"pages": "fit"}}))).await;
    wait_run(&ws.app, v["queued"][0]["run_id"].as_str().unwrap()).await;
    assert_eq!(last_opts(&ws)["build"]["pages"], "fit");
}

// ------------------------------------------------------------------ stale detection

#[tokio::test]
async fn a_profile_change_marks_built_resumes_stale_until_rebuilt() {
    let ws = workspace();
    let id = build(&ws, "Stale Co Frontend", json!({})).await;
    let st = state_of(&ws).await;
    assert_eq!(st["items"][&id]["stale"], false, "just built: {st}");
    assert_eq!(st["stale"], 0);
    // A profile edit (as a re-import or a new role would).
    let (s, v) = call(&ws.app, Method::POST, "/api/profile/ops", Some(json!({"op": "set_text", "id": "summary/0", "text": "Frontend engineer who ships accessible React apps."}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let st = state_of(&ws).await;
    assert_eq!(st["items"][&id]["stale"], true, "{st}");
    assert_eq!(st["stale"], 1);
    assert_eq!(st["items"][&id]["reason"], "profile", "{st}");
    rebuild(&ws, &id).await;
    assert_eq!(state_of(&ws).await["items"][&id]["stale"], false);
}

#[tokio::test]
async fn changing_the_defaults_marks_resumes_that_use_them_stale() {
    let ws = workspace();
    let a1 = build(&ws, "Uses Co Frontend", json!({})).await;
    let a2 = build(&ws, "Own Co Frontend", json!({"options": {"pages": 2}})).await;
    let (_, v) = call(&ws.app, Method::PUT, "/api/resume-defaults", Some(json!({"options": {"pages": 1}}))).await;
    assert_eq!(v["stale"], 1, "the PUT says how many resumes are now stale: {v}");
    let st = state_of(&ws).await;
    assert_eq!(st["items"][&a1]["stale"], true, "{st}");
    assert_eq!(st["items"][&a1]["reason"], "options", "the defaults changed, not the profile: {st}");
    assert_eq!(st["items"][&a2]["stale"], false, "its own page limit did not change: {st}");
}

// ------------------------------------------------------------------ a rebuild keeps edits and status

#[tokio::test]
async fn a_rebuild_keeps_the_resumes_overrides_hidden_lines_and_status() {
    let ws = workspace();
    let id = build(&ws, "Keep Co Frontend", json!({})).await;
    let a = app_of(&ws, &id).await;
    let exp: Vec<String> = lines(&a).into_iter().filter(|l| l.starts_with("exp/0/")).collect();
    let (s, v) = call(&ws.app, Method::POST, "/api/edits", Some(json!({"app_id": id, "id": exp[0], "text": "Hand-edited for this job only", "scope": "resume", "rebuild": false}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, _) = call(&ws.app, Method::POST, "/api/edits", Some(json!({"app_id": id, "id": exp[1], "hide": true, "scope": "resume", "rebuild": false}))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = call(&ws.app, Method::PATCH, &format!("/api/applications/{id}"), Some(json!({"status": "applied", "notes": "Sent on Monday"}))).await;
    assert_eq!(s, StatusCode::OK);
    rebuild(&ws, &id).await;
    let a = app_of(&ws, &id).await;
    let doc = a["report"]["document"].as_array().unwrap();
    let edited = doc.iter().find(|l| l["id"] == exp[0].as_str()).expect("the edited line is still printed");
    assert_eq!(edited["text"], "Hand-edited for this job only");
    assert_eq!(edited["overridden"], true);
    assert!(!doc.iter().any(|l| l["id"] == exp[1].as_str()), "the hidden line stays hidden");
    assert_eq!(a["status"], "applied");
    assert_eq!(a["notes"], "Sent on Monday");
    assert_eq!(a["builds"], 2);
}

/// The page count the build reports (and fits to) is the PDF's own: a last section that spills onto
/// a new page at the very end of the document is counted (it once read 1 for a 2-page PDF).
#[tokio::test]
async fn the_reported_page_count_is_the_pdfs() {
    let ws = workspace();
    call(&ws.app, Method::PUT, "/api/resume-defaults", Some(json!({"options": {"pages": 1, "sections": {"projects": false, "summary": false}}}))).await;
    let id = build(&ws, "Count Co Frontend", json!({})).await;
    let a = app_of(&ws, &id).await;
    let info = std::process::Command::new("pdfinfo").arg(a["pdf"].as_str().unwrap()).output().unwrap();
    let pdf_pages = String::from_utf8_lossy(&info.stdout).lines().find_map(|l| l.strip_prefix("Pages:").map(|n| n.trim().parse::<u64>().unwrap())).unwrap();
    assert_eq!(a["report"]["pages"].as_u64(), Some(pdf_pages), "{}", a["report"]["trimmed"]);
    assert_eq!(pdf_pages, 1, "fitted to one page: {}", a["report"]["trimmed"]);
}

/// "Use my defaults" sticks for a resume built with its own page limit: the older build's limit is
/// not read back as its own, before or after the rebuild.
#[tokio::test]
async fn back_to_the_defaults_sticks_for_a_resume_built_with_a_page_limit() {
    let ws = workspace();
    let id = build(&ws, "Limit Co Frontend", json!({"max_pages": 2})).await;
    assert_eq!(state_of(&ws).await["items"][&id]["label"], "Custom: 2 pages");
    let (s, v) = call(&ws.app, Method::PUT, &format!("/api/applications/{id}/options"), Some(json!({"options": null}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(state_of(&ws).await["items"][&id]["label"], "Uses your defaults", "right away");
    wait_run(&ws.app, v["run_id"].as_str().unwrap()).await;
    assert_eq!(state_of(&ws).await["items"][&id]["label"], "Uses your defaults", "after the rebuild");
    assert!(last_opts(&ws)["build"].get("pages").is_none(), "{}", last_opts(&ws));
}

// ------------------------------------------------------------------ a run carries its resume's id

/// finish-small-leftovers: a rebuild's run names its resume while it is queued or running, so the
/// HUD tells which resume is building by id (not by job title); a new job's run has none until built.
#[tokio::test]
async fn a_rebuild_run_carries_its_resumes_id_while_it_builds() {
    let ws = workspace();
    let id = build(&ws, "Runid Co Frontend", json!({})).await;
    let (s, v) = call(&ws.app, Method::POST, &format!("/api/applications/{id}/rebuild"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let run = v["run_id"].as_str().unwrap().to_string();
    let (_, r) = call(&ws.app, Method::GET, &format!("/api/runs/{run}"), None).await;
    assert!(r["status"] == "queued" || r["status"] == "running", "{r}");
    assert_eq!(r["app_id"], json!(id), "the queued rebuild names its resume: {r}");
    assert_eq!(wait_run(&ws.app, &run).await["app_id"], json!(id));
    // A brand-new job: no resume yet, so no id until it is built.
    let (s, v) = call(&ws.app, Method::POST, "/api/runs", Some(json!({"jd": jd(), "job": "Fresh Co Frontend"}))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let fresh = v["run_id"].as_str().unwrap().to_string();
    let (_, r) = call(&ws.app, Method::GET, &format!("/api/runs/{fresh}"), None).await;
    if r["status"] == "queued" || r["status"] == "running" {
        assert_eq!(r["app_id"], Value::Null, "{r}");
    }
    wait_run(&ws.app, &fresh).await;
}
