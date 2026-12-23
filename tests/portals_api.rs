//! Phase 3 T4 over HTTP: Settings → Job sources (the catalogue with switches, access modes and
//! last fetch), a Jobs search over the enabled feeds with "Also search on…" links, and saved
//! searches using the same switches. Temp data directories and fixture sources only.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::fetch::Sources;
use resume::jobsearch::Endpoints;
use resume::scheduler::clock::{FakeClock, DAY_MS, HOUR_MS};
use resume::server::{router, AppConfig, AppState, JobSearchConfig};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

#[derive(Default)]
struct Files {
    asked: Mutex<Vec<String>>,
    failing: Mutex<HashSet<String>>,
}
impl Sources for Files {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        self.asked.lock().unwrap().push(url.to_string());
        let file = url.trim_start_matches("https://fixtures.test/").split('?').next().unwrap().to_string();
        if self.failing.lock().unwrap().contains(&file) {
            anyhow::bail!("HTTP 503 from fixtures.test");
        }
        std::fs::read_to_string(fixtures().join("jobs/search").join(file)).map_err(|e| anyhow::anyhow!("{e}"))
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    files: Arc<Files>,
}

fn workspace() -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let store = resume::store::import::open_data_dir(&root.join("data")).unwrap().store;
    let state = AppState::new(AppConfig::with_engine(paths.clone(), store)).unwrap();
    let files = Arc::new(Files::default());
    state.enable_jobsearch(JobSearchConfig { paths, sources: files.clone(), endpoints: Endpoints::with_base("https://fixtures.test") }).unwrap();
    state.enable_scheduler(Arc::new(FakeClock::new(20_400 * DAY_MS + HOUR_MS))).unwrap();
    Ws { app: router(state), files, _dir: dir }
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

async fn call(app: &Router, r: Request<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn get(ws: &Ws, uri: &str) -> Value {
    let (s, v) = call(&ws.app, raw(Method::GET, uri, None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

async fn switch(ws: &Ws, id: &str, on: bool) -> (StatusCode, Value) {
    call(&ws.app, raw(Method::PUT, &format!("/api/portals/{id}"), Some(json!({ "enabled": on }).to_string()))).await
}

async fn search(ws: &Ws, q: &str) -> Value {
    let (s, v) = call(&ws.app, raw(Method::POST, "/api/jobs/search", Some(json!({ "q": q, "location": "Bengaluru" }).to_string()))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

fn portal<'a>(list: &'a Value, id: &str) -> &'a Value {
    list["portals"].as_array().unwrap().iter().find(|p| p["id"] == id).unwrap_or_else(|| panic!("{id} not listed"))
}

#[tokio::test]
async fn the_catalogue_is_listed_with_categories_access_and_defaults() {
    let ws = workspace();
    let v = get(&ws, "/api/portals").await;
    assert!(v["portals"].as_array().unwrap().len() >= 125);
    assert_eq!(v["categories"].as_array().unwrap().len(), 12);
    let ro = portal(&v, "remoteok");
    assert_eq!(ro["access"], "feed");
    assert_eq!(ro["enabled"], true);
    assert_eq!(ro["default_enabled"], true);
    assert!(ro["status"].is_null(), "never fetched yet");
    assert!(ro["terms"].as_str().unwrap().contains("Remote OK"));
    let li = portal(&v, "linkedin");
    assert_eq!(li["access"], "search");
    assert_eq!(li["no_automation"], true);
    let rust = portal(&v, "rustjobs");
    assert_eq!(rust["enabled"], false, "the fixture profile does not name Rust");
    let py = portal(&v, "python-jobs");
    assert_eq!(py["enabled"], true, "the fixture profile names Python");
    assert_eq!(v["enabled_count"].as_u64().unwrap() as usize, v["portals"].as_array().unwrap().iter().filter(|p| p["enabled"] == true).count());
}

#[tokio::test]
async fn a_switch_is_saved_and_validated() {
    let ws = workspace();
    let (s, v) = switch(&ws, "python-jobs", true).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["portal"]["enabled"], true);
    assert_eq!(portal(&get(&ws, "/api/portals").await, "python-jobs")["enabled"], true);
    let (s, _) = switch(&ws, "remoteok", false).await;
    assert_eq!(s, StatusCode::OK);
    let list = get(&ws, "/api/portals").await;
    assert_eq!(portal(&list, "remoteok")["enabled"], false);
    assert_eq!(portal(&list, "remoteok")["default_enabled"], true);

    let (s, v) = switch(&ws, "not-a-portal", true).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "{v}");
    for body in [json!({}).to_string(), json!({ "enabled": "yes" }).to_string(), json!({ "enabled": true, "extra": 1 }).to_string(), "".to_string(), "x".repeat(5000)] {
        let (s, v) = call(&ws.app, raw(Method::PUT, "/api/portals/remoteok", Some(body.clone()))).await;
        assert!(s.is_client_error(), "{body}: {s} {v}");
    }
    assert_eq!(portal(&get(&ws, "/api/portals").await, "remoteok")["enabled"], false, "nothing changed");
}

#[tokio::test]
async fn a_search_includes_the_enabled_feeds_offers_search_links_and_records_each_fetch() {
    let ws = workspace();
    switch(&ws, "python-jobs", true).await;
    switch(&ws, "remotive", false).await;
    switch(&ws, "indeed", true).await;
    switch(&ws, "linkedin", false).await;
    ws.files.failing.lock().unwrap().insert("himalayas.json".into());
    let r = search(&ws, "django").await;
    let results = r["results"].as_array().unwrap();
    assert!(results.iter().any(|l| l["source"] == "python-jobs" && l["title"] == "Django Developer"), "{r}");
    assert!(results.iter().all(|l| l["explanation"].is_object()));
    let searched: Vec<&str> = r["searched"].as_array().unwrap().iter().map(|s| s.as_str().unwrap()).collect();
    assert!(searched.contains(&"python-jobs") && searched.contains(&"remoteok"));
    assert!(!searched.contains(&"remotive"), "switched off");
    assert!(ws.files.asked.lock().unwrap().iter().all(|u| !u.contains("remotive")));
    assert_eq!(r["errors"][0]["source"], "himalayas");

    // "Also search on…": enabled portals that are not fetched, with the query and location.
    let also = r["also"].as_array().unwrap();
    let indeed = also.iter().find(|a| a["id"] == "indeed").expect("indeed is on");
    assert_eq!(indeed["url"], "https://www.indeed.com/jobs?q=django&l=Bengaluru");
    assert!(also.iter().all(|a| a["id"] != "linkedin"), "switched off");
    assert!(also.iter().all(|a| a["access"] != "feed"));

    // Each feed's last fetch is shown in Settings.
    let list = get(&ws, "/api/portals").await;
    let py = &portal(&list, "python-jobs")["status"];
    assert_eq!(py["ok"], true, "{py}");
    assert_eq!(py["count"], 2);
    let hm = &portal(&list, "himalayas")["status"];
    assert_eq!(hm["ok"], false);
    assert!(hm["error"].as_str().unwrap().contains("503"), "{hm}");
    assert!(portal(&list, "remotive")["status"].is_null(), "not asked");
    assert!(portal(&list, "linkedin")["status"].is_null(), "links are never fetched");
}

#[tokio::test]
async fn saved_searches_use_the_same_switches_and_send_only_the_query() {
    let ws = workspace();
    switch(&ws, "python-jobs", true).await;
    switch(&ws, "arbeitnow", false).await;
    let (s, v) = call(&ws.app, raw(Method::POST, "/api/saved-searches", Some(json!({ "q": "django", "min_score": 0 }).to_string()))).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    ws.files.asked.lock().unwrap().clear();
    let (s, r) = call(&ws.app, raw(Method::POST, &format!("/api/saved-searches/{}/run", v["id"]), None)).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["run"]["status"], "ok", "{r}");
    assert!(r["run"]["new_count"].as_u64().unwrap() >= 1, "{r}");
    let asked = ws.files.asked.lock().unwrap().clone();
    assert!(asked.iter().any(|u| u.contains("python-jobs.rss")));
    assert!(asked.iter().all(|u| !u.contains("arbeitnow")), "{asked:?}");
    for url in &asked {
        let pairs: Vec<(String, String)> = url::Url::parse(url).unwrap().query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        for (k, v) in pairs {
            assert!(matches!(k.as_str(), "search" | "query" | "story"), "{url}");
            if k != "story" {
                assert_eq!(v, "django", "{url}");
            }
        }
    }
    let list = get(&ws, "/api/portals").await;
    assert_eq!(portal(&list, "python-jobs")["status"]["ok"], true);
}
