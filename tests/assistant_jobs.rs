//! The assistant's Jobs and preferences actions (add-assistant tasks 6.3): `preferences.set`,
//! `jobs.dismiss`, `jobs.save`, `search.save`, `watchlist.add`, `watchlist.remove`, and the
//! `jobs.explain` read tool ("why am I seeing this job", "why is this hidden").
//!
//! A scripted provider answers with exactly the actions each test needs, so the tests are about
//! the server: prepare (validation, card, diff), the guard, accept with its version check, undo,
//! the audit entry and the hard limits. Every value is FICTIONAL (Jordan Sample, Demo Labs).

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::web::WebEvent;
use resume::ai::Provider;
use resume::engine::{Output, Paths, Report, TailorOpts};
use resume::fetch::Sources;
use resume::jobsearch::{Endpoints, Listing};
use resume::mail::{FakeMailer, MemorySecrets};
use resume::scheduler::clock::FakeClock;
use resume::server::{router, AppConfig, AppState, EditorConfig, JobSearchConfig, OutreachConfig, PrivacyConfig};
use resume::store::jobs::JobRecord;
use resume::store::SharedStore;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// Answers from a queue (a plain reply when it is empty), recording every request.
#[derive(Default)]
struct Script {
    answers: Mutex<VecDeque<Value>>,
    sent: Mutex<Vec<String>>,
}

impl Provider for Script {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        Ok(self.complete_web(req)?.0)
    }
    fn complete_web(&self, req: &resume::ai::Request) -> anyhow::Result<(Value, Vec<WebEvent>)> {
        let all = format!("{}\n{}", req.system, req.messages.iter().map(|m| m.content.as_str()).collect::<Vec<_>>().join("\n"));
        self.sent.lock().unwrap().push(all);
        let next = self.answers.lock().unwrap().pop_front();
        Ok((next.unwrap_or_else(|| json!({ "reply": "ok", "tool_calls": [], "actions": [] })), vec![]))
    }
}

/// No portal is ever reached in these tests.
struct NoSources;
impl Sources for NoSources {
    fn get(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("offline")
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("offline")
    }
}

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    store: SharedStore,
    ai: Arc<Script>,
    _state: AppState,
}

fn workspace() -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    // Jordan Sample lives in Springfield, Illinois: with nothing saved, where they can work comes
    // from the profile (fix-d).
    std::fs::copy(fixtures().join("apply/profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), data.join("lexicon.txt")).unwrap();
    let out_dir = root.join("output");
    let out_b = out_dir.clone();
    let builder: resume::server::Builder = Arc::new(move |_jd: &str, opts: &TailorOpts, _log: &mut dyn FnMut(String)| {
        let stem = format!("Jordan-{}-Resume", resume::engine::slugify(&opts.job));
        std::fs::create_dir_all(&out_b)?;
        let (pdf, tex, report_txt) = (out_b.join(format!("{stem}.pdf")), out_b.join(format!("{stem}.tex")), out_b.join(format!("{stem}.ats.txt")));
        std::fs::write(&pdf, b"%PDF-1.4 fake")?;
        std::fs::write(&tex, "x")?;
        std::fs::write(&report_txt, "r")?;
        Ok(Output { stem, pdf, tex, report_txt, report: Report { match_pct: 80.0, ..Default::default() } })
    });
    let store = resume::store::import::open_data_dir(&data).unwrap().store;
    let cfg = AppConfig {
        store: store.clone(),
        jobs_dir: root.join("jobs"),
        out_dir: out_dir.clone(),
        builder,
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let state = AppState::new(cfg).unwrap();
    let mut paths = Paths::new(&data.join("profile.toml"), &data.join("lexicon.txt"));
    paths.out = out_dir;
    paths.jobs = root.join("jobs");
    let ai = Arc::new(Script::default());
    state.enable_editor(EditorConfig { paths: paths.clone(), backups: data.join("profile.backups"), assistant: Some(ai.clone() as Arc<dyn Provider>), claude_bin: None }).unwrap();
    state
        .enable_outreach(OutreachConfig { paths: paths.clone(), mailer: Arc::new(FakeMailer::default()), secrets: Arc::new(MemorySecrets::default()), polisher: None, poll_every: None })
        .unwrap();
    state.enable_privacy(PrivacyConfig { data_dir: data.clone(), profile: data.join("profile.toml") }).unwrap();
    state.enable_jobsearch(JobSearchConfig { paths, sources: Arc::new(NoSources), endpoints: Endpoints::with_base("https://fixtures.test") }).unwrap();
    state.enable_scheduler(Arc::new(FakeClock::new(1_800_000_000_000))).unwrap();
    Ws { _dir: dir, app: router(state.clone()), store, ai, _state: state }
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

fn action(name: &str, args: Value, source: &str) -> Value {
    json!({ "name": name, "args": args.to_string(), "source": { "kind": source, "url": null }, "reason": "As you asked" })
}

impl Ws {
    async fn call(&self, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        call(&self.app, req(method, uri, body)).await
    }
    fn script(&self, answer: Value) {
        self.ai.answers.lock().unwrap().push_back(answer);
    }
    /// One turn whose answer proposes `actions`.
    async fn propose(&self, message: &str, actions: Vec<Value>) -> Value {
        self.propose_in(message, actions, json!({ "stage": "jobs" })).await
    }
    async fn propose_in(&self, message: &str, actions: Vec<Value>, context: Value) -> Value {
        self.script(json!({ "reply": "Here you go.", "tool_calls": [], "actions": actions }));
        let (s, v) = self.call(Method::POST, "/api/assistant", Some(json!({ "message": message, "context": context }))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        v
    }
    async fn accept(&self, v: &Value, ids: &[&str]) -> (StatusCode, Value) {
        self.call(Method::POST, "/api/assistant/accept", Some(json!({ "session": v["message"]["session"], "ids": ids }))).await
    }
    async fn undo(&self, v: &Value, id: &str) -> (StatusCode, Value) {
        self.call(Method::POST, "/api/assistant/undo", Some(json!({ "session": v["message"]["session"], "id": id }))).await
    }
    async fn prefs(&self) -> Value {
        let (s, v) = self.call(Method::GET, "/api/preferences", None).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        v
    }
    async fn audit(&self) -> Vec<Value> {
        let (_, log) = self.call(Method::GET, "/api/audit-log?kind=profile_edit", None).await;
        log["entries"].as_array().cloned().unwrap_or_default()
    }
    fn job(&self, id: &str, title: &str, company: &str, location: &str, remote: bool) {
        let l = Listing {
            id: id.into(),
            title: title.into(),
            company: company.into(),
            location: location.into(),
            remote,
            url: format!("https://jobs.example.com/{id}"),
            source: "remoteok".into(),
            description: format!("{title} at {company}. React, TypeScript and SQL."),
            ..Default::default()
        };
        self.store.with(|s| s.jobs().upsert(&JobRecord::from_listing(&l, 1_800_000_000_000)).map(|_| ())).unwrap();
    }
    fn feedback_kinds(&self, job: &str) -> Vec<String> {
        self.store
            .with(|s| s.jobs().feedback())
            .unwrap()
            .into_iter()
            .filter(|e| e.job_id.as_deref() == Some(job))
            .map(|e| serde_json::to_value(e.kind).unwrap().as_str().unwrap().to_string())
            .collect()
    }
    fn saved(&self, job: &str) -> bool {
        self.store.with(|s| s.shortlist().contains(job)).unwrap()
    }
    fn watchlist(&self) -> String {
        self.store.with(|s| s.watchlist().get()).unwrap()
    }
}

fn card(v: &Value, i: usize) -> &Value {
    &v["message"]["actions"][i]
}

fn notes(v: &Value) -> String {
    v["message"]["notes"].to_string()
}

const JOB: &str = "a1b2c3d4e5f6a7b8";
const JOB2: &str = "f1e2d3c4b5a69788";

// ------------------------------------------------------------------ preferences.set

#[tokio::test]
async fn preferences_set_shows_a_diff_and_says_saved_locations_replace_the_profile() {
    let ws = workspace();
    assert_eq!(ws.prefs().await["regions_in_use"]["basis"], "profile_location");
    let v = ws.propose("Only show me jobs in Berlin, remote only please", vec![action("preferences.set", json!({ "locations": ["Berlin"], "remote_only": true }), "message")]).await;
    let c = card(&v, 0);
    assert_eq!(c["guard"]["status"], "ok", "{c}");
    assert_eq!(c["area"], "jobs");
    let title = c["title"].as_str().unwrap();
    assert!(title.contains("Locations") && title.contains("Remote only"), "{title}");
    assert!(c["before"].as_str().unwrap().contains("Locations: none"), "{c}");
    assert!(c["after"].as_str().unwrap().contains("Locations: Berlin"), "{c}");
    assert!(c["after"].as_str().unwrap().contains("Remote only: yes"), "{c}");
    // Fields that don't change are not on the card.
    assert!(!c["after"].as_str().unwrap().contains("Salary"), "{c}");
    let summary = c["summary"].as_str().unwrap();
    assert!(summary.contains("Springfield, Illinois") && summary.contains("profile"), "{summary}");
    // What happens next, in words: where the user can work becomes the saved place.
    assert!(summary.contains("Where you can work becomes Germany (DE)"), "{summary}");
    assert_eq!(c["destructive"], false);
    // Nothing is written before the accept.
    assert_eq!(ws.prefs().await["saved"], false);

    let (s, r) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let p = ws.prefs().await;
    assert_eq!(p["saved"], true);
    assert_eq!(p["preferences"]["locations"], json!(["Berlin"]));
    assert_eq!(p["preferences"]["remote_only"], true);
    assert_eq!(p["regions_in_use"]["basis"], "locations");
    let log = ws.audit().await;
    assert!(log.iter().any(|e| e["summary"].as_str().unwrap().starts_with("Assistant: changed job preferences")), "{log:?}");
    assert!(!serde_json::to_string(&log).unwrap().contains("Berlin"), "the audit never holds values");

    let (s, u) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK, "{u}");
    let p = ws.prefs().await;
    assert_eq!(p["saved"], false, "undo puts back 'nothing saved'");
    assert_eq!(p["regions_in_use"]["basis"], "profile_location");
    assert!(ws.audit().await.iter().any(|e| e["summary"].as_str().unwrap().contains("undo")));
}

#[tokio::test]
async fn preferences_set_work_regions_uses_the_settings_label() {
    let ws = workspace();
    let v = ws.propose("I can work in Germany", vec![action("preferences.set", json!({ "work_regions": ["DE"] }), "message")]).await;
    let c = card(&v, 0);
    assert!(c["title"].as_str().unwrap().contains("Where you can work"), "{c}");
    assert!(c["after"].as_str().unwrap().contains("Germany"), "{c}");
    assert!(c["summary"].as_str().unwrap().contains("profile"), "{c}");
}

#[tokio::test]
async fn preferences_set_clearing_locations_says_the_profile_takes_over() {
    let ws = workspace();
    let (s, _) = ws.call(Method::PUT, "/api/preferences", Some(json!({ "locations": ["Chicago"] }))).await;
    assert_eq!(s, StatusCode::OK);
    let v = ws.propose("Clear my locations", vec![action("preferences.set", json!({ "locations": [] }), "message")]).await;
    let c = card(&v, 0);
    let summary = c["summary"].as_str().unwrap();
    assert!(summary.contains("Springfield, Illinois"), "{summary}");
}

#[tokio::test]
async fn preferences_set_is_validated_by_the_preferences_rules() {
    let ws = workspace();
    let v = ws
        .propose(
            "Remote only but no remote",
            vec![
                action("preferences.set", json!({ "remote_only": true, "remote_ok": false }), "message"),
                action("preferences.set", json!({ "password": "hunter2" }), "message"),
                action("preferences.set", json!({ "rerank": { "enabled": true, "top_n": 20, "daily_cap": 500 } }), "message"),
                action("preferences.set", json!({ "work_regions": ["Atlantis"] }), "message"),
                action("preferences.set", json!({}), "message"),
                action("preferences.set", json!({ "remote_ok": true }), "message"),
            ],
        )
        .await;
    assert_eq!(v["message"]["actions"].as_array().unwrap().len(), 0, "{v}");
    let n = notes(&v);
    assert!(n.contains("remote only needs remote roles"), "{n}");
    assert!(n.contains("password"), "{n}");
    assert!(n.contains("rerank"), "{n}");
    assert!(n.contains("unknown region"), "{n}");
    assert!(n.contains("nothing changes") || n.contains("already"), "{n}");
}

#[tokio::test]
async fn preferences_set_never_invents_a_salary_floor() {
    let ws = workspace();
    let v = ws.propose("Raise my salary floor a bit", vec![action("preferences.set", json!({ "salary_floor": { "amount": 150000, "currency": "USD" } }), "message")]).await;
    assert_eq!(card(&v, 0)["guard"]["status"], "blocked", "{v}");
    let (s, _) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let v = ws.propose("Set my salary floor to 150000 USD", vec![action("preferences.set", json!({ "salary_floor": { "amount": 150000, "currency": "USD" } }), "message")]).await;
    let c = card(&v, 0);
    assert_eq!(c["guard"]["status"], "ok", "{c}");
    assert!(c["after"].as_str().unwrap().contains("150000 USD"), "{c}");
}

#[tokio::test]
async fn preferences_set_accept_and_undo_check_the_version() {
    let ws = workspace();
    let v = ws.propose("Hide part-time and only Berlin", vec![action("preferences.set", json!({ "locations": ["Berlin"] }), "message")]).await;
    // Changed by hand after the card was made: the accept refuses.
    ws.call(Method::PUT, "/api/preferences", Some(json!({ "locations": ["Chicago"] }))).await;
    let (s, r) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    assert_eq!(r["code"], "stale");
    assert_eq!(ws.prefs().await["preferences"]["locations"], json!(["Chicago"]));

    let v = ws.propose("Only Berlin", vec![action("preferences.set", json!({ "locations": ["Berlin"] }), "message")]).await;
    let (s, _) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK);
    // Changed by hand after the accept: Undo refuses instead of overwriting it.
    ws.call(Method::PUT, "/api/preferences", Some(json!({ "locations": ["Berlin", "Paris"] }))).await;
    let (s, r) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    assert_eq!(ws.prefs().await["preferences"]["locations"], json!(["Berlin", "Paris"]));
}

// ------------------------------------------------------------------ jobs.dismiss / jobs.save

#[tokio::test]
async fn dismiss_one_listing_then_undo() {
    let ws = workspace();
    ws.job(JOB, "Frontend Engineer", "Demo Labs", "Remote", true);
    let v = ws.propose("Dismiss the Demo Labs job", vec![action("jobs.dismiss", json!({ "id": JOB }), "message")]).await;
    let c = card(&v, 0);
    assert_eq!(c["title"], "Dismiss: Frontend Engineer at Demo Labs", "{c}");
    assert_eq!(c["area"], "jobs");
    assert_eq!(c["guard"]["status"], "ok");
    assert!(ws.feedback_kinds(JOB).is_empty(), "nothing before the accept");
    let (s, r) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(ws.feedback_kinds(JOB), vec!["dismiss"]);
    assert!(ws.audit().await.iter().any(|e| e["summary"] == "Assistant: dismissed a listing" && e["target"] == JOB));
    let (s, r) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert!(ws.feedback_kinds(JOB).is_empty());
}

#[tokio::test]
async fn dismissing_a_saved_listing_and_undo_puts_it_back_on_the_saved_list() {
    let ws = workspace();
    ws.job(JOB, "Frontend Engineer", "Demo Labs", "Remote", true);
    let (s, _) = ws.call(Method::POST, "/api/feedback", Some(json!({ "job_id": JOB, "kind": "save" }))).await;
    assert_eq!(s, StatusCode::CREATED);
    assert!(ws.saved(JOB));
    let v = ws.propose("Dismiss it", vec![action("jobs.dismiss", json!({ "id": JOB }), "message")]).await;
    let summary = card(&v, 0)["summary"].as_str().unwrap().to_string();
    assert!(summary.contains("Saved"), "{v}");
    assert!(!summary.contains("Show dismissed brings it back"), "Show dismissed only lists it: {summary}");
    ws.accept(&v, &["a1"]).await;
    assert!(!ws.saved(JOB));
    assert_eq!(ws.feedback_kinds(JOB), vec!["dismiss"]);
    let (s, r) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert!(ws.saved(JOB), "undo saves it again");
    assert_eq!(ws.feedback_kinds(JOB), vec!["save"]);
}

#[tokio::test]
async fn save_one_listing_then_undo() {
    let ws = workspace();
    ws.job(JOB, "Frontend Engineer", "Demo Labs", "Remote", true);
    let v = ws.propose("Save the Demo Labs job", vec![action("jobs.save", json!({ "id": JOB }), "message")]).await;
    assert_eq!(card(&v, 0)["title"], "Save: Frontend Engineer at Demo Labs");
    let (s, r) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert!(ws.saved(JOB));
    assert_eq!(ws.feedback_kinds(JOB), vec!["save"]);
    let (s, _) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK);
    assert!(!ws.saved(JOB));
    assert!(ws.feedback_kinds(JOB).is_empty());
}

#[tokio::test]
async fn jobs_are_one_at_a_time_never_bulk() {
    let ws = workspace();
    ws.job(JOB, "Frontend Engineer", "Demo Labs", "Remote", true);
    ws.job(JOB2, "Data Analyst", "Example Analytics", "Remote", true);
    let v = ws
        .propose(
            "Dismiss all of them",
            vec![
                action("jobs.dismiss", json!({ "ids": [JOB, JOB2] }), "message"),
                action("jobs.dismiss", json!({ "id": [JOB, JOB2] }), "message"),
                action("jobs.dismiss", json!({ "id": "nope" }), "message"),
                action("jobs.dismiss_all", json!({}), "message"),
                action("jobs.bulk_dismiss", json!({ "ids": [JOB] }), "message"),
                action("jobs.dismiss", json!({ "id": JOB }), "message"),
                action("jobs.dismiss", json!({ "id": JOB2 }), "message"),
            ],
        )
        .await;
    let cards = v["message"]["actions"].as_array().unwrap();
    assert_eq!(cards.len(), 2, "{v}");
    // Unknown and bulk names are dropped by the registry; a list of ids by prepare.
    assert!(notes(&v).contains("2 suggestions") && notes(&v).contains("one listing at a time"), "{}", notes(&v));
    // Two dismisses are never accepted together (Accept all leaves them out too).
    let (s, r) = ws.accept(&v, &["a1", "a2"]).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{r}");
    assert_eq!(r["code"], "one_at_a_time");
    assert!(ws.feedback_kinds(JOB).is_empty() && ws.feedback_kinds(JOB2).is_empty());
    assert_eq!(cards[0]["alone"], true);
    // One at a time works.
    assert_eq!(ws.accept(&v, &["a1"]).await.0, StatusCode::OK);
    assert_eq!(ws.accept(&v, &["a2"]).await.0, StatusCode::OK);
}

#[tokio::test]
async fn jobs_cards_check_the_state_they_were_made_on() {
    let ws = workspace();
    ws.job(JOB, "Frontend Engineer", "Demo Labs", "Remote", true);
    // Already saved: no card.
    ws.call(Method::POST, "/api/feedback", Some(json!({ "job_id": JOB, "kind": "save" }))).await;
    let v = ws.propose("Save it", vec![action("jobs.save", json!({ "id": JOB }), "message")]).await;
    assert!(notes(&v).contains("already saved"), "{}", notes(&v));
    // The user dismissed it by hand after the card was made: the accept is stale.
    let v = ws.propose("Dismiss it", vec![action("jobs.dismiss", json!({ "id": JOB }), "message")]).await;
    ws.call(Method::POST, "/api/feedback", Some(json!({ "job_id": JOB, "kind": "dismiss" }))).await;
    let (s, r) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    assert_eq!(r["code"], "stale");
}

// ------------------------------------------------------------------ search.save

#[tokio::test]
async fn save_a_search_from_the_message_then_undo() {
    let ws = workspace();
    let v = ws.propose("Save a search for senior react in Berlin, daily", vec![action("search.save", json!({ "q": "senior react", "location": "Berlin", "interval_hours": 24 }), "message")]).await;
    let c = card(&v, 0);
    assert_eq!(c["title"], "Save search: senior react in Berlin", "{c}");
    assert!(c["after"].as_str().unwrap().contains("every 24 hours"), "{c}");
    assert_eq!(c["guard"]["status"], "ok");
    let (_, list) = ws.call(Method::GET, "/api/saved-searches", None).await;
    assert_eq!(list["items"].as_array().map_or(0, Vec::len), 0, "{list}");
    let (s, r) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (_, list) = ws.call(Method::GET, "/api/saved-searches", None).await;
    let all = list["items"].as_array().unwrap();
    assert_eq!(all.len(), 1, "{list}");
    assert_eq!(all[0]["query"]["q"], "senior react");
    assert!(ws.audit().await.iter().any(|e| e["summary"] == "Assistant: saved a search"));
    let (s, r) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (_, list) = ws.call(Method::GET, "/api/saved-searches", None).await;
    assert_eq!(list["items"].as_array().map_or(0, Vec::len), 0, "{list}");
}

#[tokio::test]
async fn save_the_current_search_when_no_query_is_given() {
    let ws = workspace();
    let v = ws.propose("Save this search", vec![action("search.save", json!({}), "message")]).await;
    assert!(notes(&v).contains("search first"), "{}", notes(&v));
    // The last search the Jobs stage ran is the current query (server data, not model text).
    let (s, r) = ws.call(Method::POST, "/api/jobs/search", Some(json!({ "q": "frontend platform" }))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let v = ws.propose("Save this search", vec![action("search.save", json!({}), "message")]).await;
    let c = card(&v, 0);
    assert_eq!(c["title"], "Save search: frontend platform", "{v}");
    assert!(c["summary"].as_str().unwrap().contains("current search"), "{c}");
}

#[tokio::test]
async fn saved_search_rules_apply() {
    let ws = workspace();
    let (s, _) = ws.call(Method::POST, "/api/saved-searches", Some(json!({ "q": "senior react" }))).await;
    assert_eq!(s, StatusCode::CREATED);
    let v = ws
        .propose(
            "Save senior react",
            vec![
                action("search.save", json!({ "q": "Senior  React" }), "message"),
                action("search.save", json!({ "q": "data", "interval_hours": 0 }), "message"),
                action("search.save", json!({ "q": "data", "token": "x" }), "message"),
            ],
        )
        .await;
    assert_eq!(v["message"]["actions"].as_array().unwrap().len(), 0, "{v}");
    let n = notes(&v);
    assert!(n.contains("already saved") && n.contains("interval_hours") && n.contains("token"), "{n}");
    // Saved by hand between the card and the accept: stale, nothing doubled.
    let v = ws.propose("Save data roles", vec![action("search.save", json!({ "q": "data roles" }), "message")]).await;
    ws.call(Method::POST, "/api/saved-searches", Some(json!({ "q": "data roles" }))).await;
    let (s, r) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
}

// ------------------------------------------------------------------ watchlist.add / watchlist.remove

#[tokio::test]
async fn watch_one_company_then_undo() {
    let ws = workspace();
    ws.call(Method::PUT, "/api/jobs/watchlist", Some(json!({ "text": "# my companies\nlever:example-co\n" }))).await;
    let v = ws.propose("Watch Demo Labs on greenhouse:demo-labs", vec![action("watchlist.add", json!({ "company": "greenhouse:demo-labs" }), "message")]).await;
    let c = card(&v, 0);
    assert_eq!(c["title"], "Watch company: greenhouse:demo-labs", "{c}");
    assert_eq!(c["guard"]["status"], "ok", "{c}");
    let (s, r) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(ws.watchlist(), "# my companies\nlever:example-co\ngreenhouse:demo-labs\n");
    assert!(ws.audit().await.iter().any(|e| e["summary"] == "Assistant: added a company to the watchlist"));
    let (s, _) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(ws.watchlist(), "# my companies\nlever:example-co\n", "undo restores the text exactly");
}

#[tokio::test]
async fn a_board_link_is_one_company_too() {
    let ws = workspace();
    let v = ws.propose("Watch https://jobs.lever.co/demo-labs", vec![action("watchlist.add", json!({ "company": "https://jobs.lever.co/demo-labs" }), "message")]).await;
    assert_eq!(card(&v, 0)["title"], "Watch company: lever:demo-labs", "{v}");
}

#[tokio::test]
async fn watchlist_is_one_company_at_a_time() {
    let ws = workspace();
    ws.call(Method::PUT, "/api/jobs/watchlist", Some(json!({ "text": "greenhouse:demo-labs\n" }))).await;
    let v = ws
        .propose(
            "Watch greenhouse:demo-labs, lever:a and lever:b and stop watching all",
            vec![
                action("watchlist.add", json!({ "company": "lever:a\nlever:b" }), "message"),
                action("watchlist.add", json!({ "companies": ["lever:a"] }), "message"),
                action("watchlist.add", json!({ "company": "greenhouse:demo-labs" }), "message"),
                action("watchlist.add", json!({ "company": "Demo Labs" }), "message"),
                action("watchlist.remove", json!({ "company": "lever:not-there" }), "message"),
                action("watchlist.clear", json!({}), "message"),
            ],
        )
        .await;
    assert_eq!(v["message"]["actions"].as_array().unwrap().len(), 0, "{v}");
    let n = notes(&v);
    assert!(n.contains("one company at a time") && n.contains("already on your watchlist") && n.contains("greenhouse:<board>") && n.contains("not on your watchlist"), "{n}");
}

#[tokio::test]
async fn watch_a_company_not_named_in_the_message_is_blocked() {
    let ws = workspace();
    let v = ws.propose("Watch some good startups", vec![action("watchlist.add", json!({ "company": "greenhouse:nova-labs" }), "message")]).await;
    assert_eq!(card(&v, 0)["guard"]["status"], "blocked", "{v}");
}

#[tokio::test]
async fn stop_watching_one_company_then_undo_and_staleness() {
    let ws = workspace();
    ws.call(Method::PUT, "/api/jobs/watchlist", Some(json!({ "text": "greenhouse:demo-labs\nlever:example-co # a note\n" }))).await;
    let v = ws.propose("Stop watching example-co", vec![action("watchlist.remove", json!({ "company": "lever:example-co" }), "message")]).await;
    let c = card(&v, 0);
    assert_eq!(c["title"], "Stop watching: lever:example-co", "{c}");
    assert_eq!(c["destructive"], true);
    let (s, r) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(ws.watchlist(), "greenhouse:demo-labs\n");
    assert!(ws.audit().await.iter().any(|e| e["summary"] == "Assistant: removed a company from the watchlist"));
    let (s, _) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(ws.watchlist(), "greenhouse:demo-labs\nlever:example-co # a note\n");
    // Edited by hand between the card and the accept: stale, nothing written.
    let v = ws.propose("Stop watching demo-labs", vec![action("watchlist.remove", json!({ "company": "greenhouse:demo-labs" }), "message")]).await;
    ws.call(Method::PUT, "/api/jobs/watchlist", Some(json!({ "text": "greenhouse:demo-labs\nashby:sample\n" }))).await;
    let (s, r) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    assert_eq!(ws.watchlist(), "greenhouse:demo-labs\nashby:sample\n");
}

// ------------------------------------------------------------------ "why am I seeing this job", "why is this hidden"

impl Ws {
    fn scored(&self, id: &str, score: f64) {
        let explanation = json!({
            "score": score, "ranking": "hand", "semantic": 0.4,
            "features": [{ "name": "skill_coverage", "label": "Skill coverage", "value": 0.8, "weight": 0.3, "points": 24.0 }],
            "top": ["skill_coverage"], "matched": ["React", "TypeScript"], "gaps": ["GraphQL"], "missing": [], "penalties": [], "notes": []
        });
        self.store
            .with(|s| {
                s.jobs()
                    .record_match(&resume::store::jobs::NewMatch { job_id: id.into(), search_run_id: None, score, features: json!({}), explanation, scored_ms: 1_800_000_000_000 })
                    .map(|_| ())
            })
            .unwrap();
    }
    /// Ask, with the answer calling `jobs.explain` first; returns the second round's prompt.
    async fn explain_round(&self, id: &str) -> String {
        self.script(json!({ "reply": "", "tool_calls": [{ "name": "jobs.explain", "args": json!({ "id": id }).to_string() }], "actions": [] }));
        self.script(json!({ "reply": "Because…", "tool_calls": [], "actions": [] }));
        let (s, v) = self.call(Method::POST, "/api/assistant", Some(json!({ "message": "Why am I seeing this job?", "context": { "stage": "jobs" } }))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        assert_eq!(v["message"]["tools"][0]["name"], "jobs.explain");
        assert_eq!(v["message"]["tools"][0]["ok"], true, "{v}");
        self.ai.sent.lock().unwrap().last().unwrap().clone()
    }
}

#[tokio::test]
async fn explain_a_shown_listing_with_its_ranking() {
    let ws = workspace();
    ws.job(JOB, "Frontend Engineer", "Demo Labs", "Remote", true);
    ws.scored(JOB, 72.0);
    let p = ws.explain_round(JOB).await;
    assert!(p.contains("Shown: it passes your saved preferences"), "{p}");
    assert!(p.contains("Match score: 72/100"), "{p}");
    assert!(p.contains("Skill coverage"), "{p}");
    assert!(p.contains("Matched skills: React, TypeScript"), "{p}");
    assert!(p.contains("Missing must-haves: GraphQL"), "{p}");
    // Where the user can work, and where that came from (fix-d's profile fallback).
    assert!(p.contains("Where you can work") && p.contains("from your profile location (Springfield, Illinois)"), "{p}");
}

#[tokio::test]
async fn explain_a_hidden_and_a_dismissed_listing() {
    let ws = workspace();
    ws.job(JOB, "Frontend Engineer", "Demo Labs", "Remote", true);
    ws.call(Method::PUT, "/api/preferences", Some(json!({ "exclude_companies": ["Demo Labs"] }))).await;
    let p = ws.explain_round(JOB).await;
    assert!(p.contains("Hidden by your saved preferences"), "{p}");
    assert!(p.contains("Demo Labs"), "{p}");
    assert!(p.contains("No match score stored"), "{p}");
    ws.call(Method::POST, "/api/feedback", Some(json!({ "job_id": JOB, "kind": "dismiss" }))).await;
    let p = ws.explain_round(JOB).await;
    assert!(p.contains("You dismissed it"), "{p}");
}

#[tokio::test]
async fn a_selected_job_points_the_assistant_at_its_explanation() {
    let ws = workspace();
    ws.job(JOB, "Frontend Engineer", "Demo Labs", "Remote", true);
    ws.scored(JOB, 64.0);
    ws.propose_in("Why am I seeing this?", vec![], json!({ "stage": "jobs", "item": { "kind": "job", "id": JOB, "label": "Frontend Engineer at Demo Labs" } })).await;
    let p = ws.ai.sent.lock().unwrap().last().unwrap().clone();
    // Web access is on in the first round: listing data stays out (D9); the context names the
    // listing and the read tool, and the next round has the explanation.
    assert!(p.contains(JOB) && p.contains("jobs.explain"), "{p}");
    assert!(!p.contains("Match score: 64/100"), "{p}");
    let p = ws.explain_round(JOB).await;
    assert!(p.contains("Match score: 64/100") && p.contains("Shown: it passes"), "{p}");
}

#[tokio::test]
async fn explain_without_an_id_summarises_the_last_search() {
    let ws = workspace();
    ws.call(Method::POST, "/api/jobs/search", Some(json!({ "q": "frontend platform" }))).await;
    ws.script(json!({ "reply": "", "tool_calls": [{ "name": "jobs.explain", "args": "{}" }], "actions": [] }));
    let (s, v) = ws.call(Method::POST, "/api/assistant", Some(json!({ "message": "What is hidden?", "context": { "stage": "jobs" } }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let p = ws.ai.sent.lock().unwrap().last().unwrap().clone();
    assert!(p.contains("Where you can work") && p.contains("from your profile location (Springfield, Illinois)"), "{p}");
    assert!(p.contains("Last search: \"frontend platform\""), "{p}");
}

#[tokio::test]
async fn explain_refuses_an_unknown_listing() {
    let ws = workspace();
    ws.script(json!({ "reply": "", "tool_calls": [{ "name": "jobs.explain", "args": "{\"id\": \"nope\"}" }], "actions": [] }));
    let (s, v) = ws.call(Method::POST, "/api/assistant", Some(json!({ "message": "why?", "context": { "stage": "jobs" } }))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["message"]["tools"][0]["ok"], false, "{v}");
}

// ------------------------------------------------------------------ review round 1

/// HIGH: a listing's title is third-party text. It never reaches the first round (web access on),
/// where a link in it could open a fetch host or pass for the user's words.
#[tokio::test]
async fn a_selected_listing_title_never_reaches_the_web_round() {
    let ws = workspace();
    ws.job(JOB, "Engineer https://evil.example/p", "Demo Labs", "Remote", true);
    ws.propose_in("Why am I seeing this job?", vec![], json!({ "stage": "jobs", "item": { "kind": "job", "id": JOB, "label": "Engineer https://evil.example/p at Demo Labs" } })).await;
    let p = ws.ai.sent.lock().unwrap().last().unwrap().clone();
    assert!(p.contains(JOB), "the id is there: {p}");
    assert!(!p.contains("evil.example"), "the title is not: {p}");
}

/// MEDIUM: undo of a dismiss puts back the user's own Save (its time and features), and never
/// invents a Save event for a listing that was only on the saved list.
#[tokio::test]
async fn undo_of_a_dismiss_restores_the_original_save_exactly() {
    let ws = workspace();
    ws.job(JOB, "Frontend Engineer", "Demo Labs", "Remote", true);
    ws.call(Method::POST, "/api/feedback", Some(json!({ "job_id": JOB, "kind": "save" }))).await;
    let before: Vec<u64> = ws.store.with(|s| s.jobs().feedback()).unwrap().iter().map(|e| e.at_ms).collect();
    let v = ws.propose("Dismiss it", vec![action("jobs.dismiss", json!({ "id": JOB }), "message")]).await;
    ws.accept(&v, &["a1"]).await;
    std::thread::sleep(std::time::Duration::from_millis(5));
    ws.undo(&v, "a1").await;
    let after: Vec<u64> = ws.store.with(|s| s.jobs().feedback()).unwrap().iter().map(|e| e.at_ms).collect();
    assert_eq!(before, after, "the same Save, at the same time");

    // On the saved list without a Save event (saved before feedback existed).
    ws.job(JOB2, "Data Analyst", "Example Analytics", "Remote", true);
    let l = Listing { id: JOB2.into(), title: "Data Analyst".into(), company: "Example Analytics".into(), url: "https://jobs.example.com/x".into(), ..Default::default() };
    ws.store.with(|s| s.shortlist().add(&l).map(|_| ())).unwrap();
    let v = ws.propose("Dismiss it", vec![action("jobs.dismiss", json!({ "id": JOB2 }), "message")]).await;
    ws.accept(&v, &["a1"]).await;
    assert!(!ws.saved(JOB2));
    ws.undo(&v, "a1").await;
    assert!(ws.saved(JOB2), "back on the saved list");
    assert!(ws.feedback_kinds(JOB2).is_empty(), "no Save event the user never made");
}

/// MEDIUM: undo of a saved search never deletes the user's later edits.
#[tokio::test]
async fn undo_of_a_saved_search_refuses_after_an_edit() {
    let ws = workspace();
    let v = ws.propose("Save a search for senior react", vec![action("search.save", json!({ "q": "senior react" }), "message")]).await;
    ws.accept(&v, &["a1"]).await;
    let (_, list) = ws.call(Method::GET, "/api/saved-searches", None).await;
    let id = list["items"][0]["id"].as_i64().unwrap();
    let (s, _) = ws.call(Method::PUT, &format!("/api/saved-searches/{id}"), Some(json!({ "interval_hours": 48 }))).await;
    assert!(s.is_success());
    let (s, r) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    let (_, list) = ws.call(Method::GET, "/api/saved-searches", None).await;
    assert_eq!(list["items"].as_array().unwrap().len(), 1);
}

/// MEDIUM: values the model could invent are guarded: a saved search's location (also with the
/// current query) and the regions where the user can work.
#[tokio::test]
async fn invented_locations_and_regions_are_blocked() {
    let ws = workspace();
    ws.call(Method::POST, "/api/jobs/search", Some(json!({ "q": "frontend platform" }))).await;
    let v = ws.propose("Save this search", vec![action("search.save", json!({ "location": "Atlantis City" }), "message")]).await;
    assert_eq!(card(&v, 0)["guard"]["status"], "blocked", "{v}");
    let v = ws.propose("Widen where I can work", vec![action("preferences.set", json!({ "work_regions": ["DE"] }), "message")]).await;
    assert_eq!(card(&v, 0)["guard"]["status"], "blocked", "{v}");
}

/// MEDIUM: two preference cards prepared on the same preferences are never accepted together
/// (the second would be stale after the first applied).
#[tokio::test]
async fn preferences_cards_are_accepted_one_at_a_time() {
    let ws = workspace();
    let v = ws
        .propose("Only Berlin, and remote only", vec![action("preferences.set", json!({ "locations": ["Berlin"] }), "message"), action("preferences.set", json!({ "remote_only": true }), "message")])
        .await;
    let (s, r) = ws.accept(&v, &["a1", "a2"]).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{r}");
    assert_eq!(r["code"], "one_at_a_time");
    assert_eq!(ws.prefs().await["saved"], false, "nothing applied");
}

// ------------------------------------------------------------------ harden-assistant H6

#[test]
fn salary_amounts_are_normalised_in_every_format() {
    use resume::ai::assistant::money::{amounts, floor_stated, Amount};
    let one = |s: &str| amounts(s).into_iter().next().unwrap_or_else(|| panic!("an amount in {s:?}"));
    assert_eq!(one("at least 150k please"), Amount { value: 150_000, currency: None });
    assert_eq!(one("₹15 LPA"), Amount { value: 1_500_000, currency: Some("INR") });
    assert_eq!(one("15 lakh a year"), Amount { value: 1_500_000, currency: Some("INR") });
    assert_eq!(one("€150,000"), Amount { value: 150_000, currency: Some("EUR") });
    assert_eq!(one("$150K"), Amount { value: 150_000, currency: Some("USD") });
    assert_eq!(one("1.5 crore"), Amount { value: 15_000_000, currency: Some("INR") });
    assert_eq!(one("150000 USD"), Amount { value: 150_000, currency: Some("USD") });
    assert_eq!(one("£85,500"), Amount { value: 85_500, currency: Some("GBP") });
    assert_eq!(one("2.5 lakhs"), Amount { value: 250_000, currency: Some("INR") });
    assert_eq!(one("1.2M"), Amount { value: 1_200_000, currency: None });
    assert!(amounts("Raise my salary floor a bit").is_empty());
    // Matched against the proposed floor, currency included when the message names one.
    assert!(floor_stated("Set my floor to 150k", 150_000, "USD"));
    assert!(floor_stated("Set my floor to ₹15 LPA", 1_500_000, "INR"));
    assert!(floor_stated("make it 15 lakh", 1_500_000, "INR"));
    assert!(floor_stated("€150,000 minimum", 150_000, "EUR"));
    assert!(floor_stated("$150K or more", 150_000, "USD"));
    assert!(floor_stated("1.5 crore", 15_000_000, "INR"));
    assert!(!floor_stated("$150K or more", 150_000, "EUR"), "another currency");
    assert!(!floor_stated("at least 150k", 160_000, "USD"), "another amount");
    assert!(!floor_stated("Raise it a bit", 150_000, "USD"));
}

#[tokio::test]
async fn preferences_set_salary_floor_reads_the_amount_in_any_format() {
    let ws = workspace();
    for (msg, amount, cur, ok) in [
        ("Set my salary floor to ₹15 LPA", 1_500_000u64, "INR", true),
        ("Only roles paying 15 lakh or more", 1_500_000, "INR", true),
        ("My floor is 1.5 crore", 15_000_000, "INR", true),
        ("Floor: €150,000", 150_000, "EUR", true),
        ("At least $150K", 150_000, "USD", true),
        ("Nothing under 150k", 150_000, "USD", true),
        ("At least $150K", 150_000, "EUR", false),
        ("Nothing under 150k", 175_000, "USD", false),
    ] {
        let v = ws.propose(msg, vec![action("preferences.set", json!({ "salary_floor": { "amount": amount, "currency": cur } }), "message")]).await;
        let c = card(&v, 0);
        assert_eq!(c["guard"]["status"], if ok { "ok" } else { "blocked" }, "{msg} -> {amount} {cur}: {c}");
    }
}

// ------------------------------------------------------------------ harden-assistant H7

#[tokio::test]
async fn the_first_preferences_set_saves_only_what_changed() {
    let ws = workspace();
    let before = ws.prefs().await;
    assert_eq!(before["saved"], false, "{before}");
    let default_rerank = before["defaults"]["rerank"].clone();
    assert_eq!(before["preferences"]["rerank"], default_rerank);
    let v = ws.propose("Only remote roles", vec![action("preferences.set", json!({ "remote_only": true }), "message")]).await;
    let (s, a) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    let raw = ws.store.with(|s| s.settings().get("preferences")).unwrap().expect("saved");
    let keys: Vec<&String> = raw.as_object().unwrap().keys().collect();
    assert_eq!(keys, vec!["remote_only"], "only the changed field is saved: {raw}");
    let after = ws.prefs().await;
    assert_eq!(after["preferences"]["remote_only"], true);
    assert_eq!(after["preferences"]["rerank"], default_rerank, "the rerank default still applies");
    // A second change keeps the first and still leaves rerank unset.
    let v2 = ws.propose("And only Berlin", vec![action("preferences.set", json!({ "locations": ["Berlin"] }), "message")]).await;
    let (s, a) = ws.accept(&v2, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    let raw = ws.store.with(|s| s.settings().get("preferences")).unwrap().unwrap();
    assert_eq!(raw, json!({ "remote_only": true, "locations": ["Berlin"] }));
    // Undo goes back to exactly what was saved, then to nothing saved.
    let (s, _) = ws.undo(&v2, "a1").await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(ws.store.with(|s| s.settings().get("preferences")).unwrap().unwrap(), json!({ "remote_only": true }));
    let (s, _) = ws.undo(&v, "a1").await;
    assert_eq!(s, StatusCode::OK);
    assert!(ws.store.with(|s| s.settings().get("preferences")).unwrap().is_none());
}

// ------------------------------------------------------------------ harden-assistant H10

#[test]
fn the_masker_lets_every_app_id_through_and_still_masks_phones() {
    use resume::ai::improve::Masker;
    let ids = ["0a12345678901bcd", "acme-req-123456789012-frontend", "doc-1796679093723-a1b2c3", "doc-1796679093723-m1", "c-1796679093723-2", "lor-1796679093723-12", "4815162342108765"];
    let m = Masker::new(["jordan.sample@example.com"]).numbered().keep_ids(ids.iter().map(|s| s.to_string()));
    for id in ids {
        let s = format!("see {id}: ok");
        assert_eq!(m.mask(&s), s, "{id} passes as it is");
    }
    // Real numbers still go, alone or glued to a word that isn't an id.
    assert_eq!(m.mask("call +1 555 010 0199 or Tel-5550100199"), "call [phone-1] or Tel-[phone-2]");
    // A phone that only shares a prefix with an id is still a phone.
    // (Numbers are kept for the whole turn: a third phone is [phone-3].)
    assert_eq!(m.mask("0a12345678901bcdX"), "0a[phone-3]bcdX");
}

#[tokio::test]
async fn job_ids_with_long_digit_runs_reach_claude_unmasked() {
    let ws = workspace();
    let id = "0a12345678901bcd";
    ws.job(id, "Frontend Engineer", "Demo Labs", "Remote", true);
    let sent = ws.explain_round(id).await;
    assert!(sent.contains(&format!("Listing {id}:")), "the listing id is shown as stored:\n{sent}");
    let results = sent.rsplit("<tool_results>").next().unwrap_or_default();
    assert!(!results.contains("[phone"), "{results}");
}

// ------------------------------------------------------------------ harden-assistant H5

#[tokio::test]
async fn a_stored_listing_can_be_loaded_by_id() {
    let ws = workspace();
    ws.job("j-goto-1", "Frontend Engineer", "Demo Labs", "Remote", true);
    let (s, l) = ws.call(Method::GET, "/api/jobs/listing/j-goto-1", None).await;
    assert_eq!(s, StatusCode::OK, "{l}");
    assert_eq!(l["listing"]["id"], "j-goto-1");
    assert_eq!(l["listing"]["title"], "Frontend Engineer");
    let (s, _) = ws.call(Method::GET, "/api/jobs/listing/nope", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn saved_search_and_watchlist_cards_go_to_their_own_row() {
    let ws = workspace();
    let v = ws.propose("Watch greenhouse:demo-labs", vec![action("watchlist.add", json!({ "company": "greenhouse:demo-labs" }), "message")]).await;
    assert_eq!(card(&v, 0)["goto"], json!({ "kind": "watchlist", "id": "greenhouse:demo-labs" }), "{v}");
    let v = ws.propose("Save a search for data analyst, daily", vec![action("search.save", json!({ "q": "data analyst", "interval_hours": 24 }), "message")]).await;
    assert_eq!(card(&v, 0)["goto"]["kind"], "saved_search", "{v}");
    let (s, r) = ws.accept(&v, &["a1"]).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (_, saved) = ws.call(Method::GET, "/api/saved-searches", None).await;
    let id = saved["items"][0]["id"].clone();
    assert!(id.is_number(), "{saved}");
    assert_eq!(r["actions"][0]["goto"], json!({ "kind": "saved_search", "id": id.to_string() }), "{r}");
}

#[test]
fn a_number_glued_to_a_word_or_a_list_is_no_amount() {
    use resume::ai::assistant::money::floor_stated;
    assert!(!floor_stated("ref abc150000", 150_000, "USD"));
}
