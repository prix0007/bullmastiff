//! Mission actions over HTTP (add-assistant tasks 6.1 and 7.1): `mission.edit_line`,
//! `mission.hide_line` / `mission.show_line`, `mission.set_headline`, `mission.rebuild` and
//! `mission.set_notes`. Each is a card first; an accept is checked again on current data, audited
//! and (except a rebuild) undoable. Every test runs on its own temporary data directory with the
//! FICTIONAL Jordan Sample profile; the builder is a stand-in that prints the profile's lines with
//! the resume's overrides applied, so a rebuild shows what an accept changed.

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
    dir: tempfile::TempDir,
    app: Router,
    id: String,
}

const JOB: &str = "Demo Labs Analyst";

impl Ws {
    fn profile(&self) -> resume::profile::Profile {
        resume::profile::Profile::load(&self.dir.path().join("data/profile.toml")).unwrap()
    }
    fn backups(&self) -> usize {
        std::fs::read_dir(self.dir.path().join("data/profile.backups")).map(|r| r.filter_map(Result::ok).filter(|e| e.path().extension().is_some_and(|x| x == "toml")).count()).unwrap_or(0)
    }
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
    let mut paths = Paths::new(&data.join("profile.toml"), &data.join("lexicon.txt"));
    paths.out = out_dir.clone();
    paths.jobs = root.join("jobs");
    let mut build_paths = paths.clone();
    build_paths.overrides = Some(store.clone());
    let out_b = out_dir.clone();
    // The stand-in build: the summary and every shown bullet of the first role, overrides applied.
    let builder: resume::server::Builder = Arc::new(move |_jd: &str, opts: &TailorOpts, _log: &mut dyn FnMut(String)| {
        let (p, _, touched) = build_paths.load_for(&opts.job)?;
        let stem = format!("Jordan-{}-Resume", resume::engine::slugify(&opts.job));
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
    let mut ws = Ws { dir, app: router(state), id: String::new() };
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

const TOP: &str = "Built a weekly sales dashboard in SQL and Python used by 4 regional teams";

// ------------------------------------------------------------------ mission.edit_line

#[tokio::test]
async fn edit_a_line_on_this_resume_only_then_undo() {
    let ws = workspace().await;
    let v = ws.ask("Make my top bullet punchier").await;
    let c = card(&v, 0);
    assert_eq!(c["name"], "mission.edit_line", "{v}");
    assert_eq!(c["area"], "missions");
    assert_eq!(c["title"], "Edit a line on Demo Labs Analyst (this resume only)");
    assert_eq!(c["guard"]["status"], "ok", "{c}");
    assert_eq!(c["source"]["label"], "From your profile");
    assert!(c["before"].as_str().unwrap().contains("weekly sales dashboard"));
    assert!(c["after"].as_str().unwrap().ends_with("(sharpened)"), "{c}");
    // Read the resume first (a tool round), then answered.
    assert_eq!(v["message"]["tools"][0]["name"], "applications.get");
    // Nothing changes before an accept.
    assert_eq!(Ws::line(&ws.application().await, "exp/0/b/0"), TOP);

    let (s, a) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["actions"][0]["status"], "applied");
    assert_eq!(a["actions"][0]["can_undo"], true);
    assert_eq!(a["runs"].as_array().map_or(0, Vec::len), 1, "a rebuild was queued: {a}");
    let built = ws.built(2).await;
    assert!(Ws::line(&built, "exp/0/b/0").ends_with("(sharpened)"));
    // The profile is untouched: the change is this resume's override.
    assert!(ws.profile().experience[0].bullets[0].text.starts_with("Built a weekly sales dashboard"));
    assert!(!ws.profile().experience[0].bullets[0].text.contains("sharpened"));
    assert_eq!(ws.backups(), 0);
    let log = ws.audit().await;
    assert!(log.contains("Assistant: edited a line on Demo Labs Analyst (this resume)"), "{log}");
    assert!(!log.contains("sharpened"), "the audit never holds text");

    let (s, u) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK, "{u}");
    assert_eq!(u["actions"][0]["status"], "open");
    let built = ws.built(3).await;
    assert_eq!(Ws::line(&built, "exp/0/b/0"), TOP);
    assert!(ws.audit().await.contains("Assistant: undo of a line edit on Demo Labs Analyst"));
}

#[tokio::test]
async fn edit_a_line_everywhere_writes_the_profile_and_undo_restores_it() {
    let ws = workspace().await;
    let v = ws.ask("Make my top bullet punchier everywhere").await;
    let c = card(&v, 0);
    assert_eq!(c["title"], "Edit a line everywhere (your profile)", "{c}");
    let (s, a) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert!(ws.profile().experience[0].bullets[0].text.ends_with("(sharpened)"));
    assert_eq!(ws.backups(), 1, "one backup, as every profile write");
    let built = ws.built(2).await;
    assert!(Ws::line(&built, "exp/0/b/0").ends_with("(sharpened)"));
    let (s, u) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK, "{u}");
    assert!(!ws.profile().experience[0].bullets[0].text.contains("sharpened"));
}

#[tokio::test]
async fn a_fabricated_line_is_blocked_and_cannot_be_accepted() {
    let ws = workspace().await;
    let v = ws.ask("Say I used Kubernetes there").await;
    let c = card(&v, 0);
    assert_eq!(c["name"], "mission.edit_line");
    assert_eq!(c["guard"]["status"], "blocked", "{c}");
    assert!(c["guard"]["reason"].as_str().unwrap().contains("Kubernetes"), "{c}");
    let (s, e) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{e}");
    assert_eq!(e["code"], "blocked");
    assert_eq!(ws.application().await["builds"], 1, "nothing was rebuilt");
}

#[tokio::test]
async fn a_line_edit_is_stale_when_the_line_changed_since() {
    let ws = workspace().await;
    let v = ws.ask("Make my top bullet punchier").await;
    // The line is edited by hand on this resume before the accept.
    let (s, e) = ws.call(Method::POST, "/api/edits", Some(json!({ "app_id": ws.id, "id": "exp/0/b/0", "text": "Built a weekly sales dashboard by hand", "scope": "resume", "rebuild": false }))).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    let (s, e) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(e["code"], "stale");
}

#[tokio::test]
async fn undo_of_a_line_edit_refuses_when_the_line_changed_again() {
    let ws = workspace().await;
    let v = ws.ask("Make my top bullet punchier").await;
    assert_eq!(ws.accept(&v, &["a1"]).await.0, StatusCode::OK);
    ws.built(2).await;
    let (s, _) = ws.call(Method::POST, "/api/edits", Some(json!({ "app_id": ws.id, "id": "exp/0/b/0", "text": "Built a weekly sales dashboard by hand", "scope": "resume", "rebuild": false }))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, e) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(e["code"], "stale");
}

// ------------------------------------------------------------------ mission.hide_line / show_line

#[tokio::test]
async fn hide_a_bullet_on_this_resume_show_it_again_and_undo() {
    let ws = workspace().await;
    let second = "Cleaned and merged 3 legacy customer lists into one reviewed table in PostgreSQL";
    let v = ws.ask("Hide line exp/0/b/1").await;
    let c = card(&v, 0);
    assert_eq!(c["name"], "mission.hide_line", "{v}");
    assert_eq!(c["title"], "Hide a line on Demo Labs Analyst");
    assert_eq!(c["guard"]["status"], "ok");
    let (s, a) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    let built = ws.built(2).await;
    assert_eq!(Ws::line(&built, "exp/0/b/1"), "", "hidden on this resume");
    assert_eq!(ws.profile().experience[0].bullets.len(), 4, "still in the profile");
    assert!(ws.audit().await.contains("Assistant: hid a line on Demo Labs Analyst"));
    // The resume says which bullets it hides, so the assistant can show one again.
    let v2 = ws.ask("Show line exp/0/b/1").await;
    assert_eq!(card(&v2, 0)["title"], "Show a hidden line on Demo Labs Analyst", "{v2}");
    // Undo of the hide prints it again; the show card is then stale.
    let (s, u) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK, "{u}");
    let built = ws.built(3).await;
    assert_eq!(Ws::line(&built, "exp/0/b/1"), second);
    let (s, e) = ws.accept(&v2, &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(e["code"], "stale");
}

#[tokio::test]
async fn a_hide_is_stale_when_the_profile_moved_the_bullet() {
    let ws = workspace().await;
    let v = ws.ask("Hide line exp/0/b/1").await;
    // The first bullet is deleted in the profile: exp/0/b/1 is now a different bullet.
    let (s, e) = ws.call(Method::POST, "/api/profile/ops", Some(json!({ "op": "delete", "id": "exp/0/b/0" }))).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    let (s, e) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
}

// ------------------------------------------------------------------ mission.set_headline

#[tokio::test]
async fn use_another_profile_headline_then_undo() {
    let ws = workspace().await;
    let p = ws.profile();
    assert_eq!(ws.application().await["report"]["headline"], p.headlines[0]);
    let v = ws.ask("Use headline 2").await;
    let c = card(&v, 0);
    assert_eq!(c["name"], "mission.set_headline", "{v}");
    assert_eq!(c["title"], "Use another headline on Demo Labs Analyst");
    assert_eq!(c["after"], p.headlines[1]);
    let (s, a) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["runs"].as_array().map_or(0, Vec::len), 1);
    let built = ws.built(2).await;
    assert_eq!(built["report"]["headline"], p.headlines[1]);
    assert!(ws.audit().await.contains("Assistant: changed the headline of Demo Labs Analyst"));
    let (s, u) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK, "{u}");
    let built = ws.built(3).await;
    assert_eq!(built["report"]["headline"], p.headlines[0]);
}

#[tokio::test]
async fn a_headline_change_is_stale_after_another_build_changed_it() {
    let ws = workspace().await;
    let v = ws.ask("Use headline 2").await;
    let v2 = ws.ask("Use headline 2").await;
    assert_eq!(ws.accept(&v, &["a1"]).await.0, StatusCode::OK);
    ws.built(2).await;
    let (s, e) = ws.accept(&v2, &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(e["code"], "stale");
}

// ------------------------------------------------------------------ mission.rebuild

#[tokio::test]
async fn queue_a_rebuild_which_has_no_undo() {
    let ws = workspace().await;
    let v = ws.ask("Rebuild this resume please").await;
    let c = card(&v, 0);
    assert_eq!(c["name"], "mission.rebuild", "{v}");
    assert_eq!(c["title"], "Rebuild Demo Labs Analyst");
    let (s, a) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["actions"][0]["status"], "applied");
    assert_eq!(a["actions"][0]["can_undo"], false, "a rebuild has no undo");
    assert_eq!(a["runs"].as_array().map_or(0, Vec::len), 1);
    ws.built(2).await;
    let (s, e) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert!(ws.audit().await.contains("Assistant: queued a rebuild of Demo Labs Analyst"));
}

// ------------------------------------------------------------------ mission.set_notes

#[tokio::test]
async fn set_the_notes_then_undo() {
    let ws = workspace().await;
    let (s, _) = ws.call(Method::PATCH, &format!("/api/applications/{}", ws.id), Some(json!({ "notes": "Recruiter is Demo Person" }))).await;
    assert!(s.is_success());
    let v = ws.ask("Set notes: Recruiter is Demo Person. Follow up next week").await;
    let c = card(&v, 0);
    assert_eq!(c["name"], "mission.set_notes", "{v}");
    assert_eq!(c["title"], "Update the notes on Demo Labs Analyst");
    assert_eq!(c["guard"]["status"], "ok", "{c}");
    assert_eq!(c["destructive"], false);
    let (s, a) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(ws.application().await["notes"], "Recruiter is Demo Person. Follow up next week");
    let log = ws.audit().await;
    assert!(log.contains("Assistant: updated the notes of Demo Labs Analyst"), "{log}");
    assert!(!log.contains("Follow up"), "the audit never holds text");
    let (s, u) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK, "{u}");
    assert_eq!(ws.application().await["notes"], "Recruiter is Demo Person");
}

#[tokio::test]
async fn notes_that_drop_what_was_there_need_their_own_accept_and_go_stale() {
    let ws = workspace().await;
    let (s, _) = ws.call(Method::PATCH, &format!("/api/applications/{}", ws.id), Some(json!({ "notes": "Recruiter is Demo Person" }))).await;
    assert!(s.is_success());
    let v = ws.ask("Set notes: Follow up next week. Rebuild after").await;
    let cards = v["message"]["actions"].as_array().unwrap();
    assert_eq!(cards[0]["name"], "mission.set_notes", "{v}");
    assert_eq!(cards[0]["destructive"], true);
    // Notes from the message pass the guard.
    let v2 = ws.ask("Set notes: Interview went well").await;
    assert_eq!(card(&v2, 0)["guard"]["status"], "ok");
    // The notes change by hand: the card is stale.
    let (s, _) = ws.call(Method::PATCH, &format!("/api/applications/{}", ws.id), Some(json!({ "notes": "Changed by hand" }))).await;
    assert!(s.is_success());
    let (s, e) = ws.accept(&v2, &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
    assert_eq!(e["code"], "stale");
}

// ------------------------------------------------------------------ 7.1: replies about a resume are fact-checked

#[tokio::test]
async fn a_reply_about_a_resume_that_adds_a_fact_is_kept_and_marked() {
    let ws = workspace().await;
    // resume-chat "Unverified replies are kept and marked", in the assistant.
    let v = ws.ask("Say I used Kubernetes there").await;
    assert_eq!(v["message"]["content"], "Added Kubernetes as asked.");
    let note = v["message"]["unverified"].as_str().unwrap_or_default();
    assert!(note.contains("Kubernetes"), "{v}");
    // Saved with the message.
    let (_, t) = ws.call(Method::GET, &format!("/api/assistant/threads/{}", v["thread"].as_str().unwrap()), None).await;
    assert!(t["messages"][1]["unverified"].as_str().unwrap_or_default().contains("Kubernetes"), "{t}");
    // A reply with only profile facts carries no mark.
    let v = ws.ask("Make my top bullet punchier").await;
    assert!(v["message"]["unverified"].is_null(), "{v}");
}

/// Review round 1 (MEDIUM): an undo of a show (or hide) never lands on another bullet after the
/// profile moved bullets.
#[tokio::test]
async fn undo_of_a_show_is_stale_when_the_profile_moved_the_bullet() {
    let ws = workspace().await;
    let (s, e) = ws.call(Method::POST, "/api/edits", Some(json!({ "app_id": ws.id, "id": "exp/0/b/2", "hide": true, "scope": "resume", "rebuild": false }))).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    let v = ws.ask("Show line exp/0/b/2").await;
    assert_eq!(ws.accept(&v, &["a1"]).await.0, StatusCode::OK);
    ws.built(2).await;
    let (s, e) = ws.call(Method::POST, "/api/profile/ops", Some(json!({ "op": "delete", "id": "exp/0/b/0" }))).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    let (s, e) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
}

#[tokio::test]
async fn a_line_edit_card_shows_stale_once_the_line_changed() {
    let ws = workspace().await;
    let v = ws.ask("Make my top bullet punchier").await;
    assert!(v["message"]["actions"][0]["stale"].is_null(), "{v}");
    let thread = v["thread"].as_str().unwrap().to_string();
    let card = |t: &Value| t["messages"].as_array().unwrap().iter().rev().find(|m| m["role"] == "assistant").unwrap()["actions"][0].clone();
    let (_, t) = ws.call(Method::GET, &format!("/api/assistant/threads/{thread}"), None).await;
    assert!(card(&t)["stale"].is_null(), "{t}");
    // The line is edited by hand on this resume.
    let (s, e) = ws.call(Method::POST, "/api/edits", Some(json!({ "app_id": ws.id, "id": "exp/0/b/0", "text": "Built a weekly sales dashboard by hand", "scope": "resume", "rebuild": false }))).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    // Reopening the thread shows the card stale, with the reason; Accept is refused.
    let (_, t) = ws.call(Method::GET, &format!("/api/assistant/threads/{thread}"), None).await;
    let c = card(&t);
    assert_eq!(c["status"], "open", "{c}");
    assert!(c["stale"].as_str().is_some_and(|r| r.contains("changed")), "{c}");
    let (s, _) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT);
}

#[tokio::test]
async fn accepting_one_line_edit_makes_another_on_the_same_line_stale() {
    let ws = workspace().await;
    let first = ws.ask("Make my top bullet punchier").await;
    let second = ws.ask("Make my top bullet sharper").await;
    let (s, r) = ws.accept(&second, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let thread = first["thread"].as_str().unwrap();
    let (_, t) = ws.call(Method::GET, &format!("/api/assistant/threads/{thread}"), None).await;
    let first_session = first["message"]["session"].as_str().unwrap();
    let m = t["messages"].as_array().unwrap().iter().find(|m| m["session"] == first_session).unwrap();
    assert!(m["actions"][0]["stale"].as_str().is_some(), "{m}");
}

// ------------------------------------------------------------------ mission.set_options, resume_defaults.set (add-resume-build-options)

#[tokio::test]
async fn set_this_resumes_build_options_then_undo() {
    let ws = workspace().await;
    let v = ws.ask("Make this a 1-page resume").await;
    let c = card(&v, 0);
    assert_eq!(c["name"], "mission.set_options", "{v}");
    assert_eq!(c["area"], "missions");
    assert_eq!(c["title"], "Build options for Demo Labs Analyst");
    assert_eq!(c["before"], "Uses your defaults", "{c}");
    assert_eq!(c["after"], "Custom: 1 page", "{c}");
    let (s, a) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["actions"][0]["can_undo"], true);
    assert_eq!(a["runs"].as_array().map_or(0, Vec::len), 1, "saving the options rebuilds: {a}");
    ws.built(2).await;
    let (_, o) = ws.call(Method::GET, &format!("/api/applications/{}/options", ws.id), None).await;
    assert_eq!(o["options"]["pages"], 1, "{o}");
    assert!(ws.audit().await.contains("Assistant: changed the build options of Demo Labs Analyst"));
    let (s, u) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK, "{u}");
    ws.built(3).await;
    let (_, o) = ws.call(Method::GET, &format!("/api/applications/{}/options", ws.id), None).await;
    assert_eq!(o["options"], Value::Null, "{o}");
}

#[tokio::test]
async fn set_the_resume_defaults_then_undo() {
    let ws = workspace().await;
    let v = ws.ask("Set my resume defaults to 1 page").await;
    let c = card(&v, 0);
    assert_eq!(c["name"], "resume_defaults.set", "{v}");
    assert_eq!(c["title"], "Change your resume defaults");
    assert_eq!(c["after"], "Page limit: 1 page", "{c}");
    let (s, a) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["actions"][0]["can_undo"], true);
    let (_, d) = ws.call(Method::GET, "/api/resume-defaults", None).await;
    assert_eq!(d["options"]["pages"], 1, "{d}");
    assert!(ws.audit().await.contains("Assistant: changed the resume defaults (page limit)"));
    // The resume built before is now stale (it can be rebuilt).
    let (_, st) = ws.call(Method::GET, "/api/applications/build-state", None).await;
    assert_eq!(st["items"][&ws.id]["stale"], true, "{st}");
    let (s, u) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK, "{u}");
    let (_, d) = ws.call(Method::GET, "/api/resume-defaults", None).await;
    assert_eq!(d["options"], json!({}), "{d}");
    // A second change made on the old defaults is stale once these changed.
    let v1 = ws.ask("Set my resume defaults to 1 page").await;
    let v2 = ws.ask("Set my resume defaults to 1 page").await;
    assert_eq!(ws.accept(&v1, &["a1"]).await.0, StatusCode::OK);
    let (s, e) = ws.accept(&v2, &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{e}");
}
