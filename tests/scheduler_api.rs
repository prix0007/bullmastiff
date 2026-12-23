//! Phase 3 T3 over HTTP: saved searches (CRUD, validation, the limit of 20), Run now through the
//! real pipeline on the search fixtures, new-match notifications, backoff by source, and what
//! leaves the machine. Temp data directories and fixture sources only; a fake clock.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::Provider;
use resume::engine::Paths;
use resume::fetch::Sources;
use resume::jobsearch::Endpoints;
use resume::scheduler::clock::{FakeClock, DAY_MS, HOUR_MS};
use resume::server::{router, AppConfig, AppState, EditorConfig, JobSearchConfig};
use resume::store::SharedStore;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

const T0: u64 = 20_400 * DAY_MS + HOUR_MS;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// The search fixtures, recording every URL asked for. A missing file is a failing source.
#[derive(Default)]
struct Files {
    asked: Mutex<Vec<String>>,
}
impl Sources for Files {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        self.asked.lock().unwrap().push(url.to_string());
        let file = url.trim_start_matches("https://fixtures.test/").split('?').next().unwrap().to_string();
        std::fs::read_to_string(fixtures().join("jobs/search").join(file)).map_err(|e| anyhow::anyhow!("{e}"))
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

/// The Fake provider, counting every call.
struct Counted(Arc<AtomicUsize>);
impl Provider for Counted {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        self.0.fetch_add(1, Ordering::SeqCst);
        resume::ai::Fake.complete(req)
    }
}

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    store: SharedStore,
    clock: Arc<FakeClock>,
    files: Arc<Files>,
    ai_calls: Arc<AtomicUsize>,
    state: AppState,
}

fn workspace_with(scheduler: bool) -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let store = resume::store::import::open_data_dir(&root.join("data")).unwrap().store;
    let state = AppState::new(AppConfig::with_engine(paths.clone(), store.clone())).unwrap();
    let ai_calls = Arc::new(AtomicUsize::new(0));
    state
        .enable_editor(EditorConfig { paths: paths.clone(), backups: root.join("profile.backups"), assistant: Some(Arc::new(Counted(ai_calls.clone()))), claude_bin: None })
        .unwrap();
    let files = Arc::new(Files::default());
    state.enable_jobsearch(JobSearchConfig { paths, sources: files.clone(), endpoints: Endpoints::with_base("https://fixtures.test") }).unwrap();
    let clock = Arc::new(FakeClock::new(T0));
    if scheduler {
        state.enable_scheduler(clock.clone()).unwrap();
    }
    Ws { app: router(state.clone()), state, store, clock, files, ai_calls, _dir: dir }
}

fn workspace() -> Ws {
    workspace_with(true)
}

fn raw(method: Method, uri: &str, body: Option<String>) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:7878");
    let body = match body {
        Some(v) => {
            b = b.header(header::CONTENT_TYPE, "application/json");
            Body::from(v)
        }
        None => Body::empty(),
    };
    b.body(body).unwrap()
}

fn req(method: Method, uri: &str, body: Option<Value>) -> Request<Body> {
    raw(method, uri, body.map(|v| v.to_string()))
}

async fn call(app: &Router, r: Request<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn create(ws: &Ws, body: Value) -> (StatusCode, Value) {
    call(&ws.app, req(Method::POST, "/api/saved-searches", Some(body))).await
}

async fn list(ws: &Ws) -> Value {
    let (s, v) = call(&ws.app, req(Method::GET, "/api/saved-searches", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

async fn run_now(ws: &Ws, id: &Value) -> Value {
    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/saved-searches/{id}/run"), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

async fn notifications(ws: &Ws) -> Value {
    let (s, v) = call(&ws.app, req(Method::GET, "/api/notifications", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

async fn set_watchlist(ws: &Ws, text: &str) {
    let (s, v) = call(&ws.app, req(Method::PUT, "/api/jobs/watchlist", Some(json!({ "text": text })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

fn stored(ws: &Ws) -> usize {
    ws.store.with(|db| db.scheduler().count()).unwrap()
}

#[tokio::test]
async fn save_list_edit_and_delete_a_search_with_its_next_run() {
    let ws = workspace();
    let (s, v) = create(&ws, json!({ "q": "  senior   react " })).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    assert_eq!(v["query"], json!({ "q": "senior react", "location": null, "remote_only": false }), "trimmed and squeezed");
    assert_eq!((v["interval_hours"].as_u64(), v["min_score"].as_u64(), v["enabled"].as_bool()), (Some(24), Some(60), Some(true)), "the defaults");
    assert_eq!(v["next_run_ms"], T0, "due right away");
    assert_eq!(v["last_run"], Value::Null);
    assert_eq!(v["running"], false);
    assert_eq!(v["backoff"], json!([]));
    let id = v["id"].clone();

    let l = list(&ws).await;
    assert_eq!(l["limit"], 20);
    assert_eq!(l["scheduler"]["background"], false, "no background task in tests");
    assert_eq!(l["items"].as_array().unwrap().len(), 1);
    assert_eq!(l["items"][0]["id"], id);

    let (s, v) = call(&ws.app, req(Method::PUT, &format!("/api/saved-searches/{id}"), Some(json!({ "interval_hours": 12, "min_score": 70, "enabled": false, "location": "Berlin", "remote_only": true })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((v["interval_hours"].as_u64(), v["min_score"].as_u64(), v["enabled"].as_bool()), (Some(12), Some(70), Some(false)));
    assert_eq!(v["query"], json!({ "q": "senior react", "location": "Berlin", "remote_only": true }));
    // A partial update keeps the rest.
    let (s, v) = call(&ws.app, req(Method::PUT, &format!("/api/saved-searches/{id}"), Some(json!({ "enabled": true })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((v["interval_hours"].as_u64(), v["enabled"].as_bool()), (Some(12), Some(true)));

    let (s, _) = call(&ws.app, req(Method::DELETE, &format!("/api/saved-searches/{id}"), None)).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert!(list(&ws).await["items"].as_array().unwrap().is_empty());
    for (m, uri) in [(Method::DELETE, format!("/api/saved-searches/{id}")), (Method::PUT, format!("/api/saved-searches/{id}")), (Method::POST, format!("/api/saved-searches/{id}/run"))] {
        let body = (m == Method::PUT).then(|| json!({ "enabled": true }));
        let (s, v) = call(&ws.app, req(m.clone(), &uri, body)).await;
        assert_eq!(s, StatusCode::NOT_FOUND, "{m} {uri}: {v}");
    }
}

#[tokio::test]
async fn invalid_saved_searches_are_rejected_naming_the_field_and_nothing_is_stored() {
    let ws = workspace();
    let cases = [
        (json!({ "q": "react", "interval_hours": 0 }), "interval_hours"),
        (json!({ "q": "react", "interval_hours": 169 }), "interval_hours"),
        (json!({ "q": "react", "interval_hours": 1.5 }), "interval_hours"),
        (json!({ "q": "react", "interval_hours": "24" }), "interval_hours"),
        (json!({ "q": "react", "min_score": -1 }), "min_score"),
        (json!({ "q": "react", "min_score": 101 }), "min_score"),
        (json!({ "q": "react", "enabled": "yes" }), "enabled"),
        (json!({ "q": "react", "remote_only": 1 }), "remote_only"),
        (json!({ "q": "react", "location": "x".repeat(101) }), "location"),
        (json!({ "q": "   " }), "q"),
        (json!({ "q": "r".repeat(201) }), "q"),
        (json!({ "interval_hours": 24 }), "q"),
        (json!({ "q": "react", "cron": "* * * * *" }), "cron"),
        (json!(["react"]), "body"),
    ];
    for (body, field) in cases {
        let (s, v) = create(&ws, body.clone()).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}: {v}");
        assert_eq!(v["field"], field, "{body}: {v}");
        assert!(v["error"].as_str().unwrap().contains(field) || field == "body", "{body}: {v}");
    }
    for body in ["", "   ", "not json"] {
        let (s, v) = call(&ws.app, raw(Method::POST, "/api/saved-searches", Some(body.into()))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body:?}: {v}");
        assert_eq!(v["field"], "body");
    }
    let (s, _) = call(&ws.app, raw(Method::POST, "/api/saved-searches", Some(json!({ "q": "x".repeat(5_000) }).to_string()))).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(stored(&ws), 0, "nothing stored");

    // The bounds themselves are fine.
    let (s, v) = create(&ws, json!({ "q": "react", "interval_hours": 1, "min_score": 0 })).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let (s, v) = create(&ws, json!({ "q": "svelte", "interval_hours": 168, "min_score": 100, "location": null })).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    // An update is validated too, and an empty one is refused.
    let id = &v["id"];
    for (body, field) in [(json!({ "interval_hours": 0 }), "interval_hours"), (json!({}), "body"), (json!({ "id": 3 }), "id")] {
        let (s, v) = call(&ws.app, req(Method::PUT, &format!("/api/saved-searches/{id}"), Some(body.clone()))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}: {v}");
        assert_eq!(v["field"], field);
    }
    assert_eq!(list(&ws).await["items"][1]["interval_hours"], 168, "unchanged");
}

#[tokio::test]
async fn at_most_20_saved_searches_and_one_per_query() {
    let ws = workspace();
    for i in 0..20 {
        let (s, v) = create(&ws, json!({ "q": format!("query {i}") })).await;
        assert_eq!(s, StatusCode::CREATED, "{v}");
    }
    let (s, v) = create(&ws, json!({ "q": "the 21st" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["field"], "limit");
    assert!(v["error"].as_str().unwrap().contains("20"), "{v}");
    assert_eq!(stored(&ws), 20);

    let (s, v) = create(&ws, json!({ "q": "QUERY   3" })).await;
    assert_eq!(s, StatusCode::CONFLICT, "{v}");
    assert!(v["existing"].is_number(), "{v}");
}

#[tokio::test]
async fn run_now_creates_one_notification_whose_run_opens_in_jobs_and_a_second_run_creates_none() {
    let ws = workspace();
    set_watchlist(&ws, "lever:orbitworks").await;
    let (_, v) = create(&ws, json!({ "q": "svelte", "min_score": 0 })).await;
    let id = v["id"].clone();
    assert_eq!(notifications(&ws).await, json!({ "items": [], "unread": 0 }));

    let r = run_now(&ws, &id).await;
    let run = &r["run"];
    assert_eq!(run["status"], "ok", "{r}");
    assert_eq!(run["result_count"], 2, "the two Svelte roles from the watched board: {r}");
    assert_eq!(run["new_count"], 2);
    assert_eq!(run["errors"], json!([]));
    let n = &r["notification"];
    assert_eq!(n["count"], 2);
    assert_eq!(n["read"], false);
    assert_eq!(n["query"], "svelte");
    assert_eq!(n["run_id"], run["id"]);
    assert_eq!(n["top"]["company"], "orbitworks");
    assert!(n["top"]["title"].as_str().unwrap().contains("Svelte"), "{n}");
    assert_eq!(r["item"]["last_run"]["id"], run["id"]);
    assert_eq!(r["item"]["next_run_ms"], T0 + 24 * HOUR_MS);

    let all = notifications(&ws).await;
    assert_eq!(all["unread"], 1);
    assert_eq!(all["items"].as_array().unwrap().len(), 1);

    // The run's results, as Jobs shows them: ranked listings with their explanation, the new ones named.
    let (s, rr) = call(&ws.app, req(Method::GET, &format!("/api/search-runs/{}", run["id"]), None)).await;
    assert_eq!(s, StatusCode::OK, "{rr}");
    let results = rr["results"].as_array().unwrap();
    assert_eq!(results.len(), 2);
    assert!(results[0]["fit"].as_f64().unwrap() >= results[1]["fit"].as_f64().unwrap(), "best first");
    assert!(results.iter().all(|l| l["explanation"]["features"].as_array().is_some_and(|f| f.len() == 8)), "{rr}");
    assert_eq!(rr["new"].as_array().unwrap().len(), 2);
    assert_eq!(rr["run"]["query"]["q"], "svelte");
    assert_eq!(rr["feedback"], json!({}));
    assert_eq!(rr["dismissed"], json!([]));
    let (s, _) = call(&ws.app, req(Method::GET, "/api/search-runs/99999", None)).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // The same listings again: nothing new, no notification.
    ws.clock.set(T0 + 25 * HOUR_MS);
    let again = run_now(&ws, &id).await;
    assert_eq!((again["run"]["result_count"].as_u64(), again["run"]["new_count"].as_u64()), (Some(2), Some(0)));
    assert_eq!(again["notification"], Value::Null);
    assert_eq!(notifications(&ws).await["unread"], 1);

    // Mark read (twice is fine), unknown is 404, read-all clears the rest.
    let nid = &n["id"];
    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/notifications/{nid}/read"), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["unread"], 0);
    let (s, _) = call(&ws.app, req(Method::POST, &format!("/api/notifications/{nid}/read"), None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(notifications(&ws).await["items"][0]["read"], true);
    let (s, _) = call(&ws.app, req(Method::POST, "/api/notifications/424242/read", None)).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = call(&ws.app, req(Method::POST, "/api/notifications/abc/read", None)).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, v) = call(&ws.app, req(Method::POST, "/api/notifications/read-all", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["unread"], 0);
}

#[tokio::test]
async fn a_failing_source_shows_its_backoff_while_the_others_results_still_arrive() {
    let ws = workspace();
    // offline-co has no board file: that source fails.
    set_watchlist(&ws, "lever:orbitworks\nlever:offline-co").await;
    let (_, v) = create(&ws, json!({ "q": "svelte", "interval_hours": 6, "min_score": 0 })).await;
    let id = v["id"].clone();
    let r = run_now(&ws, &id).await;
    assert_eq!(r["run"]["status"], "ok");
    assert_eq!(r["run"]["result_count"], 2, "orbitworks still answered");
    let errors = r["run"]["errors"].as_array().unwrap();
    assert_eq!(errors.len(), 1, "{r}");
    assert_eq!(errors[0]["source"], "lever:offline-co");
    let item = &list(&ws).await["items"][0];
    let b = &item["backoff"];
    assert_eq!(b.as_array().unwrap().len(), 1, "{item}");
    assert_eq!(b[0]["source"], "lever:offline-co");
    assert_eq!(b[0]["failures"], 1);
    assert_eq!(b[0]["retry_at_ms"], T0 + 6 * HOUR_MS);
    assert!(!b[0]["error"].as_str().unwrap().is_empty());
    assert_eq!(item["last_run"]["errors"][0]["source"], "lever:offline-co");

    // Fixed (the board appears): one success resets it.
    set_watchlist(&ws, "lever:orbitworks").await;
    ws.clock.set(T0 + 7 * HOUR_MS);
    run_now(&ws, &id).await;
    // The source was not asked this time, so its backoff stays until it answers again.
    assert_eq!(list(&ws).await["items"][0]["backoff"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn a_saved_run_sends_only_the_query_to_the_sources_and_never_calls_the_ai_provider() {
    let ws = workspace();
    // Even with the optional Claude rerank switched on for manual searches.
    let (s, v) = call(&ws.app, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(s, StatusCode::OK);
    let mut prefs = v["preferences"].clone();
    prefs["rerank"]["enabled"] = json!(true);
    let (s, v) = call(&ws.app, req(Method::PUT, "/api/preferences", Some(prefs))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    set_watchlist(&ws, "lever:orbitworks").await;
    let (_, v) = create(&ws, json!({ "q": "svelte typescript", "min_score": 0 })).await;
    ws.files.asked.lock().unwrap().clear();
    let r = run_now(&ws, &v["id"]).await;
    assert_eq!(r["run"]["status"], "ok");
    assert_eq!(ws.ai_calls.load(Ordering::SeqCst), 0, "no AI provider call");
    let asked = ws.files.asked.lock().unwrap().clone();
    assert!(!asked.is_empty());
    let profile = std::fs::read_to_string(fixtures().join("profile.toml")).unwrap();
    let name_line = profile.lines().find(|l| l.trim_start().starts_with("name")).unwrap();
    let name = name_line.split('"').nth(1).unwrap();
    for url in &asked {
        assert!(url.starts_with("https://fixtures.test/"), "{url}");
        let query: Vec<(String, String)> = url::Url::parse(url).unwrap().query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        for (k, v) in &query {
            assert!(matches!(k.as_str(), "search" | "query" | "story"), "{url}");
            if k != "story" {
                assert_eq!(v, "svelte typescript", "{url}");
            }
        }
        assert!(!url.to_lowercase().contains(&name.to_lowercase()), "{url}");
    }
}

#[tokio::test]
async fn cancel_without_a_run_and_an_unknown_run_are_answered_plainly() {
    let ws = workspace();
    let (_, v) = create(&ws, json!({ "q": "react" })).await;
    let (s, c) = call(&ws.app, req(Method::POST, &format!("/api/saved-searches/{}/cancel", v["id"]), None)).await;
    assert_eq!(s, StatusCode::OK, "{c}");
    assert_eq!(c["cancelled"], false);
    for uri in ["/api/saved-searches/abc/run", "/api/saved-searches/-1/cancel"] {
        let (s, _) = call(&ws.app, req(Method::POST, uri, None)).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{uri}");
    }
}

#[tokio::test]
async fn without_the_scheduler_the_routes_say_so() {
    let ws = workspace_with(false);
    let (s, v) = call(&ws.app, req(Method::GET, "/api/saved-searches", None)).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "{v}");
    assert!(v["error"].as_str().unwrap().contains("not enabled"), "{v}");
    let (s, _) = call(&ws.app, req(Method::GET, "/api/notifications", None)).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn the_apps_scheduler_runs_a_due_search_on_its_tick() {
    let ws = workspace();
    set_watchlist(&ws, "lever:orbitworks").await;
    let (_, v) = create(&ws, json!({ "q": "svelte", "min_score": 0, "interval_hours": 2 })).await;
    let sched = ws.state.scheduler().expect("enabled");
    assert_eq!(sched.tick().await.ran, vec![v["id"].as_i64().unwrap()]);
    assert_eq!(notifications(&ws).await["unread"], 1);
    let item = &list(&ws).await["items"][0];
    assert_eq!(item["last_run"]["status"], "ok");
    assert_eq!(item["next_run_ms"], T0 + 2 * HOUR_MS);
    ws.clock.set(T0 + HOUR_MS);
    assert!(sched.tick().await.ran.is_empty());
    ws.clock.set(T0 + 2 * HOUR_MS);
    assert_eq!(sched.tick().await.ran.len(), 1);
    assert_eq!(notifications(&ws).await["unread"], 1, "nothing new the second time");
    assert!(Path::new(&fixtures().join("jobs/search/lever-orbitworks.json")).is_file());
}
