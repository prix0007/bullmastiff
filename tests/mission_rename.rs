//! Renaming a mission (mission-rename): `PATCH /api/applications/{id}` with `job`, and the
//! assistant's `mission.rename`. A rename changes the display name only: the id, the stored files,
//! the per-resume overrides and the history stay, a rebuild keeps the mission, and the download
//! name follows the new name. FICTIONAL data (Jordan Sample) on a temporary data directory.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::{Fake, Provider};
use resume::engine::{Output, Paths, Report, TailorOpts};
use resume::mail::{FakeMailer, MemorySecrets};
use resume::server::{router, AppConfig, AppState, EditorConfig, OutreachConfig, PrivacyConfig};
use resume::tailor::DocLine;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    id: String,
}

const JOB: &str = "Demo Labs Analyst";

impl Ws {
    async fn call(&self, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:7878");
        let body = match body {
            Some(v) => {
                b = b.header(header::CONTENT_TYPE, "application/json");
                Body::from(v.to_string())
            }
            None => Body::empty(),
        };
        let res = self.app.clone().oneshot(b.body(body).unwrap()).await.unwrap();
        let s = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }
    /// Ask with the resume open in Resumes (the context the Resumes "Ask Claude" button sets).
    async fn ask(&self, message: &str) -> Value {
        let ctx = json!({ "stage": "resumes", "item": { "kind": "application", "id": self.id, "label": JOB } });
        let (s, v) = self.call(Method::POST, "/api/assistant", Some(json!({ "message": message, "context": ctx }))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        v
    }
    async fn accept(&self, v: &Value, ids: &[&str]) -> (StatusCode, Value) {
        self.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": v["message"]["session"], "ids": ids }))).await
    }
    async fn undo(&self, v: &Value, id: &str) -> (StatusCode, Value) {
        self.call(Method::POST, "/api/assistant/undo", Some(json!({ "session": v["message"]["session"], "id": id }))).await
    }
    async fn application(&self) -> Value {
        self.call(Method::GET, &format!("/api/applications/{}", self.id), None).await.1
    }
    /// Wait until no build is running and the resume has been built `builds` times.
    async fn built(&self, builds: u64) -> Value {
        for _ in 0..400 {
            let a = self.application().await;
            let (_, runs) = self.call(Method::GET, "/api/runs", None).await;
            let running = runs.as_array().is_some_and(|r| r.iter().any(|x| x["status"] == "running" || x["status"] == "queued"));
            if a["builds"].as_u64() == Some(builds) && !running {
                return a;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("the resume was not rebuilt {builds} times: {}", self.application().await);
    }
    fn line(a: &Value, id: &str) -> String {
        a["report"]["document"].as_array().unwrap().iter().find(|l| l["id"] == id).map(|l| l["text"].as_str().unwrap().to_string()).unwrap_or_default()
    }
    async fn audit(&self) -> String {
        self.call(Method::GET, "/api/audit-log?kind=profile_edit", None).await.1.to_string()
    }
}

/// A workspace with one built resume ("Demo Labs Analyst").
async fn workspace() -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::copy(fixtures().join("apply/profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), data.join("lexicon.txt")).unwrap();
    let store = resume::store::import::open_data_dir(&data).unwrap().store;
    let out_dir = root.join("output");
    // The download routes only serve files under the output directory as it is at start.
    std::fs::create_dir_all(&out_dir).unwrap();
    let mut paths = Paths::new(&data.join("profile.toml"), &data.join("lexicon.txt"));
    paths.out = out_dir.clone();
    paths.jobs = root.join("jobs");
    let mut build_paths = paths.clone();
    build_paths.overrides = Some(store.clone());
    let out_b = out_dir.clone();
    // The stand-in build: the summary and every shown bullet of the first role, overrides applied.
    let builder: resume::server::Builder = Arc::new(move |_jd: &str, opts: &TailorOpts, _log: &mut dyn FnMut(String)| {
        let (p, _, touched) = build_paths.load_for(opts.key())?;
        let stem = format!("Jordan-{}-Resume", resume::engine::slugify(opts.key()));
        TITLES.lock().unwrap().push(opts.job.clone());
        std::fs::create_dir_all(&out_b)?;
        let pdf = out_b.join(format!("{stem}.pdf"));
        std::fs::write(&pdf, b"%PDF-1.4 fake")?;
        let tex = out_b.join(format!("{stem}.tex"));
        std::fs::write(&tex, "x")?;
        let report_txt = out_b.join(format!("{stem}.ats.txt"));
        std::fs::write(&report_txt, "r")?;
        let mut document = vec![DocLine { id: "summary/0".into(), section: "Summary".into(), text: p.summaries[0].text.clone(), raw: p.summaries[0].text.clone(), overridden: touched.contains("summary/0") }];
        let role = &p.experience[0];
        for (i, b) in role.bullets.iter().enumerate().filter(|(_, b)| !b.hidden) {
            let id = format!("exp/0/b/{i}");
            document.push(DocLine { id: id.clone(), section: format!("{} · {}", role.title, role.company), text: b.text.replace("**", ""), raw: b.text.clone(), overridden: touched.contains(&id) });
        }
        let headline = opts.headline.clone().unwrap_or_else(|| p.headlines[0].clone());
        Ok(Output { stem, pdf, tex, report_txt, report: Report { match_pct: 80.0, headline, document, ..Default::default() } })
    });
    let cfg = AppConfig {
        store,
        jobs_dir: root.join("jobs"),
        out_dir,
        builder,
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let state = AppState::new(cfg).unwrap();
    let ai: Arc<dyn Provider> = Arc::new(Fake);
    state.enable_editor(EditorConfig { paths: paths.clone(), backups: data.join("profile.backups"), assistant: Some(ai), claude_bin: None }).unwrap();
    state
        .enable_outreach(OutreachConfig { paths, mailer: Arc::new(FakeMailer::default()), secrets: Arc::new(MemorySecrets::default()), polisher: None, poll_every: None })
        .unwrap();
    state.enable_privacy(PrivacyConfig { data_dir: data.clone(), profile: data.join("profile.toml") }).unwrap();
    let mut ws = Ws { _dir: dir, app: router(state), id: String::new() };
    let (s, r) = ws.call(Method::POST, "/api/runs", Some(json!({ "jd": "Data analyst wanted: SQL, Python, Tableau", "job": JOB }))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{r}");
    for _ in 0..400 {
        let (_, apps) = ws.call(Method::GET, "/api/applications", None).await;
        if let Some(a) = apps.as_array().and_then(|a| a.first()) {
            ws.id = a["id"].as_str().unwrap().to_string();
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(!ws.id.is_empty(), "the resume was not built");
    ws.built(1).await;
    ws
}

fn card(v: &Value, i: usize) -> &Value {
    &v["message"]["actions"][i]
}


/// The job names the stand-in builder was given (the PDF title metadata).
static TITLES: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

const NEW: &str = "Globex Data Analyst";

impl Ws {
    async fn rename(&self, body: Value) -> (StatusCode, Value) {
        self.call(Method::PATCH, &format!("/api/applications/{}", self.id), Some(body)).await
    }
    async fn apps(&self) -> Vec<Value> {
        self.call(Method::GET, "/api/applications", None).await.1.as_array().cloned().unwrap_or_default()
    }
    async fn raw(&self, uri: &str) -> (StatusCode, axum::http::HeaderMap) {
        let req = Request::builder().method(Method::GET).uri(uri).header(header::HOST, "127.0.0.1:7878").body(Body::empty()).unwrap();
        let res = self.app.clone().oneshot(req).await.unwrap();
        (res.status(), res.headers().clone())
    }
}

// ------------------------------------------------------------------ PATCH job

#[tokio::test]
async fn rename_trims_records_an_event_and_keeps_the_id_and_files() {
    let ws = workspace().await;
    let before = ws.application().await;
    let (s, a) = ws.rename(json!({ "job": format!("  {NEW}  ") })).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["job"], NEW, "trimmed");
    assert_eq!(a["id"], before["id"]);
    assert_eq!(a["slug"], before["slug"], "the stable key stays");
    for k in ["pdf", "tex", "jd_file", "status", "notes", "builds", "downloads", "created_ms"] {
        assert_eq!(a[k], before[k], "{k} is unchanged by a rename");
    }
    assert!(std::path::Path::new(a["pdf"].as_str().unwrap()).exists(), "the stored PDF is where it was");
    assert!(std::path::Path::new(a["jd_file"].as_str().unwrap()).exists(), "the stored JD is where it was");
    let ev = a["events"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(ev["kind"], "renamed");
    assert_eq!(ev["detail"], format!("{JOB} -> {NEW}"));
    assert_eq!(a["events"].as_array().unwrap().len(), before["events"].as_array().unwrap().len() + 1, "the history is kept");
    // Read back from the list (what Pipeline and the cards use).
    let apps = ws.apps().await;
    assert_eq!(apps.len(), 1);
    assert_eq!(apps[0]["job"], NEW);
    // The same name again is a no-op: no second event.
    let (s, a2) = ws.rename(json!({ "job": NEW })).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(a2["events"].as_array().unwrap().len(), a["events"].as_array().unwrap().len());
}

#[tokio::test]
async fn bad_names_are_refused_and_change_nothing() {
    let ws = workspace().await;
    let (s, r) = ws.call(Method::POST, "/api/runs", Some(json!({ "jd": "Data analyst wanted: SQL", "job": "Other Co Engineer" }))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{r}");
    for _ in 0..400 {
        if ws.apps().await.len() == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    ws.built(1).await;
    for bad in [json!(""), json!("   "), json!("x".repeat(121)), json!("!!! ---"), json!("Demo\u{7}Labs"), json!("Line\nbreak"), json!("other co engineer"), json!(42)] {
        let (s, e) = ws.rename(json!({ "job": bad })).await;
        assert!(s == StatusCode::BAD_REQUEST || s == StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {s} {e}");
        assert_eq!(ws.application().await["job"], JOB, "{bad} changed nothing");
    }
    // 120 characters is fine.
    let long = format!("Demo {}", "a".repeat(115));
    let (s, a) = ws.rename(json!({ "job": long })).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["job"].as_str().unwrap().chars().count(), 120);
}

#[tokio::test]
async fn a_stale_rename_is_refused() {
    let ws = workspace().await;
    let (s, e) = ws.rename(json!({ "job": NEW, "expect_job": "Something Else" })).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(ws.application().await["job"], JOB);
    let (s, a) = ws.rename(json!({ "job": NEW, "expect_job": JOB })).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["job"], NEW);
}

#[tokio::test]
async fn a_rebuild_after_a_rename_keeps_the_mission_its_files_and_overrides() {
    let ws = workspace().await;
    // A per-resume override, keyed by the mission (not by its name).
    let (s, e) = ws.call(Method::POST, "/api/edits", Some(json!({ "app_id": ws.id, "id": "exp/0/b/0", "text": "Built a weekly sales dashboard by hand", "scope": "resume", "rebuild": false }))).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    let before = ws.application().await;
    let (s, _) = ws.rename(json!({ "job": NEW })).await;
    assert_eq!(s, StatusCode::OK);
    let (s, r) = ws.call(Method::POST, &format!("/api/applications/{}/rebuild", ws.id), None).await;
    assert!(s.is_success(), "{s} {r}");
    let a = ws.built(2).await;
    let apps = ws.apps().await;
    assert_eq!(apps.len(), 1, "a rebuild never makes a second mission: {apps:?}");
    assert_eq!(a["id"], before["id"]);
    assert_eq!(a["job"], NEW, "the rebuild keeps the new name");
    assert_eq!(a["pdf"], before["pdf"], "the same files");
    assert_eq!(a["jd_file"], before["jd_file"]);
    assert_eq!(Ws::line(&a, "exp/0/b/0"), "Built a weekly sales dashboard by hand", "the override still applies");
    assert!(TITLES.lock().unwrap().iter().any(|t| t.as_str() == NEW), "the PDF title uses the new name");
    // An edit after the rename still lands on this resume's overrides.
    let (s, e) = ws.call(Method::POST, "/api/edits", Some(json!({ "app_id": ws.id, "id": "exp/0/b/1", "hide": true, "scope": "resume", "rebuild": true }))).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    let a = ws.built(3).await;
    assert_eq!(Ws::line(&a, "exp/0/b/1"), "", "hidden on this resume");
    assert_eq!(Ws::line(&a, "exp/0/b/0"), "Built a weekly sales dashboard by hand");
    assert_eq!(ws.apps().await.len(), 1);
}

#[tokio::test]
async fn the_download_name_follows_the_new_name() {
    let ws = workspace().await;
    let pdf = ws.application().await["pdf"].as_str().unwrap().to_string();
    let (s, h) = ws.raw(&format!("/download/{}", ws.id)).await;
    assert_eq!(s, StatusCode::OK);
    assert!(h[header::CONTENT_DISPOSITION].to_str().unwrap().contains("Jordan-Demo-Labs-Analyst-Resume.pdf"));
    ws.rename(json!({ "job": "Globex: Data Analyst (C++)" })).await;
    let (s, h) = ws.raw(&format!("/download/{}", ws.id)).await;
    assert_eq!(s, StatusCode::OK);
    let cd = h[header::CONTENT_DISPOSITION].to_str().unwrap().to_string();
    assert!(cd.contains("attachment; filename=\"Jordan-Globex-Data-Analyst-Cplusplus-Resume.pdf\""), "{cd}");
    let (_, h) = ws.raw(&format!("/pdf/{}", ws.id)).await;
    assert!(h[header::CONTENT_DISPOSITION].to_str().unwrap().contains("Jordan-Globex-Data-Analyst-Cplusplus-Resume.pdf"));
    assert!(std::path::Path::new(&pdf).exists(), "the stored file keeps its name");
    assert_eq!(ws.application().await["pdf"], pdf.as_str());
}

// ------------------------------------------------------------------ mission.rename

#[tokio::test]
async fn the_assistant_renames_then_undoes() {
    let ws = workspace().await;
    let v = ws.ask(&format!("Rename to: {NEW}")).await;
    let c = card(&v, 0);
    assert_eq!(c["name"], "mission.rename", "{v}");
    assert_eq!(c["area"], "missions");
    assert_eq!(c["title"], format!("Rename {JOB}"));
    assert_eq!(c["before"], JOB);
    assert_eq!(c["after"], NEW);
    assert_eq!(ws.application().await["job"], JOB, "nothing changes before an accept");
    let (s, a) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["actions"][0]["status"], "applied");
    assert_eq!(a["actions"][0]["can_undo"], true);
    assert_eq!(a["runs"].as_array().map_or(0, Vec::len), 0, "a rename builds nothing");
    let app = ws.application().await;
    assert_eq!(app["job"], NEW);
    assert_eq!(app["id"], ws.id.as_str());
    let log = ws.audit().await;
    assert!(log.contains(&format!("Assistant: renamed {JOB}")), "{log}");
    let (s, u) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK, "{u}");
    assert_eq!(ws.application().await["job"], JOB);
    assert!(ws.audit().await.contains("Assistant: undo of a rename"), "the undo is audited");
}

#[tokio::test]
async fn a_rename_card_goes_stale_and_its_undo_too() {
    let ws = workspace().await;
    let v = ws.ask(&format!("Rename to: {NEW}")).await;
    assert_eq!(card(&v, 0)["name"], "mission.rename", "{v}");
    ws.rename(json!({ "job": "Renamed By Hand" })).await;
    let (s, e) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(e["code"], "stale", "{e}");
    assert_eq!(ws.application().await["job"], "Renamed By Hand");

    let v = ws.ask(&format!("Rename to: {NEW}")).await;
    let (s, a) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    ws.rename(json!({ "job": "Changed Again" })).await;
    let (s, e) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(ws.application().await["job"], "Changed Again");
}

#[tokio::test]
async fn the_assistant_refuses_bad_names() {
    let ws = workspace().await;
    for bad in ["Rename to: !!!", &format!("Rename to: {JOB}"), &format!("Rename to: {}", "y".repeat(121))] {
        let v = ws.ask(bad).await;
        assert!(v["message"]["actions"].as_array().is_none_or(|a| a.iter().all(|c| c["name"] != "mission.rename")), "{bad}: no card is made: {v}");
        assert_eq!(ws.application().await["job"], JOB);
    }
}

/// Review round 1: a new build under a renamed mission's old name (its files) or under another
/// mission's name is refused; a long `+` name that slugifies past an id still rebuilds.
#[tokio::test]
async fn a_new_build_never_takes_over_a_renamed_mission() {
    let ws = workspace().await;
    ws.rename(json!({ "job": NEW })).await;
    for job in [JOB, NEW, "globex data analyst"] {
        let (s, e) = ws.call(Method::POST, "/api/runs", Some(json!({ "jd": "Data analyst wanted: SQL", "job": job }))).await;
        assert_eq!(s, StatusCode::CONFLICT, "{job}: {e}");
    }
    assert_eq!(ws.apps().await.len(), 1);
    assert_eq!(ws.application().await["job"], NEW);
    let plus = format!("C{}", "+".repeat(60));
    let (s, a) = ws.rename(json!({ "job": plus })).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    let (s, r) = ws.call(Method::POST, &format!("/api/applications/{}/rebuild", ws.id), None).await;
    assert!(s.is_success(), "{s} {r}");
    let a = ws.built(2).await;
    assert_eq!(a["job"], plus.as_str());
    assert_eq!(ws.apps().await.len(), 1);
}
