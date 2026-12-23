//! job-index phase A (tasks 1.7): the Companies API. List with filters and counts; add by board
//! link, apply link, `ats:slug` and name (starter list first, then probing with slug variants, at
//! most 8 requests) with a confirm step before anything is saved; remove with Undo; pause; Retry;
//! the manual "Refresh companies" pass; live search reading the stored listings; and no request
//! carrying anything about the user. Fixture boards only (tests/fixtures/jobs/search), never the
//! live network.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::fetch::Sources;
use resume::jobs::companies::SeedCompany;
use resume::jobsearch::Endpoints;
use resume::server::{router, AppConfig, AppState, CompaniesConfig, JobSearchConfig};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// A fixture file by name, matched without case (SmartRecruiters identifiers keep their case).
fn fixture_file(name: &str) -> Option<String> {
    let dir = fixtures().join("jobs/search");
    let want = name.to_ascii_lowercase();
    std::fs::read_dir(&dir).ok()?.flatten().find(|e| e.file_name().to_string_lossy().to_ascii_lowercase() == want).and_then(|e| std::fs::read_to_string(e.path()).ok())
}

#[derive(Default)]
struct Fake {
    asked: Mutex<Vec<String>>,
}

impl Sources for Fake {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        self.asked.lock().unwrap().push(url.to_string());
        let file = url.trim_start_matches("https://fixtures.test/").split('?').next().unwrap().to_string();
        fixture_file(&file).ok_or_else(|| anyhow::Error::new(resume::fetch::FeedStatus { code: 404, retry_after_s: None }))
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

fn seed_entry(name: &str, ats: &str, slug: &str, category: &str) -> SeedCompany {
    SeedCompany { name: name.into(), ats: ats.into(), slug: slug.into(), category: category.into(), region: "Bengaluru".into(), verified_on: "2026-12-09".into(), ..Default::default() }
}

fn test_seed() -> Vec<SeedCompany> {
    vec![seed_entry("Nimbus Demo", "greenhouse", "nimbusdemo", "india-product"), seed_entry("Orbit Demo", "lever", "orbitdemo", "devtools")]
}

fn app_with(root: &std::path::Path, sources: Arc<dyn Sources + Send + Sync>, ep: Endpoints) -> Router {
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    state.enable_jobsearch(JobSearchConfig { paths, sources, endpoints: ep }).unwrap();
    state.enable_companies(CompaniesConfig { seed: test_seed(), gap: Duration::ZERO }).unwrap();
    router(state)
}

fn app(root: &std::path::Path) -> (Router, Arc<Fake>) {
    let fake = Arc::new(Fake::default());
    (app_with(root, fake.clone(), Endpoints::with_base("https://fixtures.test")), fake)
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

fn find<'a>(list: &'a Value, slug: &str) -> &'a Value {
    list["companies"].as_array().unwrap().iter().find(|c| c["slug"] == slug).unwrap_or_else(|| panic!("{slug} in {list}"))
}

async fn wait_refresh(a: &Router) -> Value {
    for _ in 0..400 {
        let (s, v) = call(a, req(Method::GET, "/api/jobs/index/status", None)).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        if v["running"] == false && !v["last_run"].is_null() {
            return v;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the refresh did not finish");
}

#[tokio::test]
async fn list_filters_counts_pause_remove_and_undo() {
    let d = tempfile::tempdir().unwrap();
    let (a, _) = app(d.path());
    let (s, v) = call(&a, req(Method::GET, "/api/companies", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["companies"].as_array().unwrap().len(), 2);
    assert_eq!(v["counts"], json!({ "total": 2, "enabled": 2, "paused": 0, "failing": 0, "gone": 0 }));
    assert!(v["categories"].as_array().unwrap().contains(&json!("india-product")));
    let nimbus = find(&v, "nimbusdemo").clone();
    assert_eq!(nimbus["ats"], "greenhouse");
    assert_eq!(nimbus["name"], "Nimbus Demo");
    assert_eq!(nimbus["origin"], "seed");
    assert_eq!(nimbus["status"], "enabled");
    assert_eq!(nimbus["board_url"], "https://job-boards.greenhouse.io/nimbusdemo");
    assert_eq!(nimbus["open_count"], 0);
    assert!(nimbus["last_fetch"].is_null(), "never fetched yet");
    let id = nimbus["id"].as_i64().unwrap();

    // Filters: by text, category and status.
    let (_, v) = call(&a, req(Method::GET, "/api/companies?q=orbit", None)).await;
    assert_eq!(v["companies"].as_array().unwrap().len(), 1);
    let (_, v) = call(&a, req(Method::GET, "/api/companies?category=india-product", None)).await;
    assert_eq!(v["companies"].as_array().unwrap().len(), 1);

    // Pause.
    let (s, v) = call(&a, req(Method::PATCH, &format!("/api/companies/{id}"), Some(json!({ "enabled": false })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["company"]["status"], "paused");
    let (_, v) = call(&a, req(Method::GET, "/api/companies?status=paused", None)).await;
    assert_eq!(v["companies"].as_array().unwrap().len(), 1);
    assert_eq!(v["counts"]["paused"], 1);
    let (s, v) = call(&a, req(Method::PATCH, &format!("/api/companies/{id}"), Some(json!({ "enabled": "yes" })))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    call(&a, req(Method::PATCH, &format!("/api/companies/{id}"), Some(json!({ "enabled": true })))).await;

    // Remove, then Undo.
    let (s, v) = call(&a, req(Method::DELETE, &format!("/api/companies/{id}"), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["undo"]["id"], id);
    let (_, v) = call(&a, req(Method::GET, "/api/companies", None)).await;
    assert_eq!(v["companies"].as_array().unwrap().len(), 1, "removed companies are not listed");
    let (s, v) = call(&a, req(Method::POST, &format!("/api/companies/{id}/restore"), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["company"]["status"], "enabled");
    let (_, v) = call(&a, req(Method::GET, "/api/companies", None)).await;
    assert_eq!(v["companies"].as_array().unwrap().len(), 2);

    let (s, _) = call(&a, req(Method::DELETE, "/api/companies/999999", None)).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Undo of a paused company's remove keeps it paused.
    call(&a, req(Method::PATCH, &format!("/api/companies/{id}"), Some(json!({ "enabled": false })))).await;
    let (_, v) = call(&a, req(Method::DELETE, &format!("/api/companies/{id}"), None)).await;
    assert_eq!(v["undo"]["enabled"], false);
    let (_, v) = call(&a, req(Method::POST, &format!("/api/companies/{id}/restore"), Some(v["undo"].clone()))).await;
    assert_eq!(v["company"]["status"], "paused");

    // Retry is for a failing board: a healthy one has nothing to retry.
    let (s, v) = call(&a, req(Method::POST, &format!("/api/companies/{id}/retry"), None)).await;
    assert_eq!(s, StatusCode::CONFLICT, "{v}");
}

#[tokio::test]
async fn add_by_link_apply_url_ats_slug_and_name_with_a_confirm_step() {
    let d = tempfile::tempdir().unwrap();
    let (a, fake) = app(d.path());
    let total = |v: &Value| v["companies"].as_array().unwrap().len();

    // An apply URL: one request for the open-role count; nothing is saved.
    let (s, v) = call(&a, req(Method::POST, "/api/companies/resolve", Some(json!({ "input": "https://jobs.ashbyhq.com/lumendemo/a1b2c3d4-0000-4000-8000-000000000001/application" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let c = &v["candidate"];
    assert_eq!((c["ats"].as_str(), c["slug"].as_str(), c["open_roles"].as_u64()), (Some("ashby"), Some("lumendemo"), Some(2)));
    assert_eq!(c["found_by"], "link");
    assert!(v["already"].is_null());
    let (_, l) = call(&a, req(Method::GET, "/api/companies", None)).await;
    assert_eq!(total(&l), 2, "nothing saved before the confirm");

    // Confirm.
    let (s, v) = call(&a, req(Method::POST, "/api/companies", Some(json!({ "ats": "ashby", "slug": "lumendemo", "name": "Lumen Demo" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["company"]["origin"], "user");
    let (_, l) = call(&a, req(Method::GET, "/api/companies", None)).await;
    assert_eq!(total(&l), 3);
    let (s, v) = call(&a, req(Method::POST, "/api/companies", Some(json!({ "ats": "ashby", "slug": "lumendemo", "name": "Lumen Demo" })))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{v}");

    // `ats:slug`: the board's own name.
    let (s, v) = call(&a, req(Method::POST, "/api/companies/resolve", Some(json!({ "input": "workable:harbordemo" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["candidate"]["name"], "Harbor Demo");
    assert_eq!(v["candidate"]["open_roles"], 2);

    // A board-root link of a company already in the list says so.
    let (s, v) = call(&a, req(Method::POST, "/api/companies/resolve", Some(json!({ "input": "https://jobs.lever.co/orbitdemo" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["already"]["removed"], false);

    // A name from the starter list resolves without probing.
    fake.asked.lock().unwrap().clear();
    let (s, v) = call(&a, req(Method::POST, "/api/companies/resolve", Some(json!({ "input": "nimbus demo" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["candidate"]["found_by"], "starter list");
    assert_eq!(v["candidate"]["slug"], "nimbusdemo");
    assert!(fake.asked.lock().unwrap().len() <= 1, "at most the count request: {:?}", fake.asked.lock().unwrap());

    // A name not in the list: probed with slug variants on the ATSs; SmartRecruiters names the company.
    fake.asked.lock().unwrap().clear();
    let (s, v) = call(&a, req(Method::POST, "/api/companies/resolve", Some(json!({ "input": "Monsoon Demo" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["candidate"]["ats"], "smartrecruiters");
    assert_eq!(v["candidate"]["slug"], "MonsoonDemo", "the board's own identifier");
    assert_eq!(v["candidate"]["name"], "Monsoon Demo");
    assert_eq!(v["candidate"]["found_by"], "search");
    assert!(fake.asked.lock().unwrap().len() <= 8);

    // Not found anywhere: at most 8 requests, nothing saved, a way forward.
    fake.asked.lock().unwrap().clear();
    let (s, v) = call(&a, req(Method::POST, "/api/companies/resolve", Some(json!({ "input": "Nonexistent Co" })))).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "{v}");
    assert_eq!(v["field"], "input");
    let msg = v["error"].as_str().unwrap();
    assert!(msg.contains("No public job board") && msg.contains("careers link"), "{msg}");
    let asked = fake.asked.lock().unwrap().clone();
    assert!(!asked.is_empty() && asked.len() <= 8, "at most 8 probes: {asked:?}");
    let (_, l) = call(&a, req(Method::GET, "/api/companies", None)).await;
    assert_eq!(total(&l), 3);
}

#[tokio::test]
async fn invalid_input_names_the_field() {
    let d = tempfile::tempdir().unwrap();
    let (a, fake) = app(d.path());
    for (input, needle) in [
        ("", "Type a company"),
        ("   ", "Type a company"),
        ("https://www.linkedin.com/company/acme/jobs", "LinkedIn"),
        ("https://www.naukri.com/acme-jobs", "can't be added"),
        ("javascript:alert(1)", "link"),
        ("lever:../etc", "board name"),
        ("taleo:acme", "Greenhouse, Lever, Ashby, Workable or SmartRecruiters"),
    ] {
        let (s, v) = call(&a, req(Method::POST, "/api/companies/resolve", Some(json!({ "input": input })))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{input}: {v}");
        assert_eq!(v["field"], "input", "{input}");
        assert!(v["error"].as_str().unwrap().contains(needle), "{input}: {v}");
    }
    let (s, v) = call(&a, req(Method::POST, "/api/companies/resolve", Some(json!({ "input": "x".repeat(400) })))).await;
    assert_eq!((s, v["field"].as_str()), (StatusCode::BAD_REQUEST, Some("input")));
    assert!(fake.asked.lock().unwrap().is_empty(), "nothing is fetched for invalid input");
    for (body, field) in [
        (json!({ "ats": "taleo", "slug": "acme", "name": "Acme" }), "ats"),
        (json!({ "ats": "lever", "slug": "a/b", "name": "Acme" }), "slug"),
        (json!({ "ats": "lever", "slug": "acme", "name": "" }), "name"),
        (json!({ "ats": "lever", "slug": "acme", "name": "A".repeat(200) }), "name"),
    ] {
        let (s, v) = call(&a, req(Method::POST, "/api/companies", Some(body.clone()))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}: {v}");
        assert_eq!(v["field"], field, "{body}: {v}");
    }
}

#[tokio::test]
async fn refresh_stores_listings_retry_and_live_search_reads_them() {
    let d = tempfile::tempdir().unwrap();
    let (a, _) = app(d.path());
    call(&a, req(Method::POST, "/api/companies", Some(json!({ "ats": "smartrecruiters", "slug": "MonsoonDemo", "name": "Monsoon Demo" })))).await;
    call(&a, req(Method::POST, "/api/companies", Some(json!({ "ats": "lever", "slug": "gonedemo", "name": "Gone Demo" })))).await;
    let (s, v) = call(&a, req(Method::POST, "/api/jobs/index/refresh", None)).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    assert_eq!(v["running"], true);
    let (s2, v2) = call(&a, req(Method::POST, "/api/jobs/index/refresh", None)).await;
    assert!(s2 == StatusCode::ACCEPTED || s2 == StatusCode::OK, "{v2}");
    let st = wait_refresh(&a).await;
    let run = &st["last_run"];
    assert_eq!(run["trigger"], "manual");
    assert_eq!(run["status"], "partial", "one board failed: {run}");
    assert_eq!(run["new_count"], 4 + 3 + 3, "nimbus 4, orbit 3, monsoon 3: {run}");
    assert!(run["errors"]["lever:gonedemo"].is_string(), "{run}");
    // One per board, two pages for SmartRecruiters, then (phase B, D3) one per SmartRecruiters
    // tech posting for its details (the fake answers 404: no description, not asked again).
    assert!(run["requests"].as_u64().unwrap() >= 5, "{run}");

    let (_, v) = call(&a, req(Method::GET, "/api/companies", None)).await;
    let monsoon = find(&v, "MonsoonDemo");
    assert_eq!(monsoon["open_count"], 3);
    assert_eq!(monsoon["last_fetch"]["status"], "200");
    let gone = find(&v, "gonedemo");
    assert_eq!(gone["status"], "failing");
    assert!(gone["last_fetch"]["error"].as_str().unwrap().contains("404"));
    assert!(gone["retry_at_ms"].as_u64().is_some(), "it backs off");
    assert_eq!(v["counts"]["failing"], 1);

    // Retry fetches it again at once (still missing: still failing, now 2 failures).
    let id = gone["id"].as_i64().unwrap();
    let (s, v) = call(&a, req(Method::POST, &format!("/api/companies/{id}/retry"), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["company"]["status"], "failing");

    // Phase A: the live search adds the stored company listings to its results.
    let (s, v) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({ "q": "frontend" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let sources: Vec<String> = v["results"].as_array().unwrap().iter().chain(v["filtered"].as_array().unwrap().iter().map(|f| &f["listing"])).map(|r| r["source"].as_str().unwrap_or_default().to_string()).collect();
    assert!(sources.iter().any(|s| s == "smartrecruiters:MonsoonDemo"), "{sources:?}");
    assert!(sources.iter().any(|s| s == "lever:orbitdemo"), "{sources:?}");

    // A paused company's listings leave the results.
    let (_, l) = call(&a, req(Method::GET, "/api/companies", None)).await;
    let orbit = find(&l, "orbitdemo")["id"].as_i64().unwrap();
    call(&a, req(Method::PATCH, &format!("/api/companies/{orbit}"), Some(json!({ "enabled": false })))).await;
    let (_, v) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({ "q": "frontend" })))).await;
    let all: Vec<&Value> = v["results"].as_array().unwrap().iter().chain(v["filtered"].as_array().unwrap().iter().map(|f| &f["listing"])).collect();
    assert!(all.iter().all(|r| r["source"] != "lever:orbitdemo"));
}

#[tokio::test]
async fn cancel_keeps_what_was_stored() {
    let d = tempfile::tempdir().unwrap();
    let (a, _) = app(d.path());
    let (s, _) = call(&a, req(Method::POST, "/api/jobs/index/cancel", None)).await;
    assert_eq!(s, StatusCode::CONFLICT, "nothing to cancel");
    call(&a, req(Method::POST, "/api/jobs/index/refresh", None)).await;
    call(&a, req(Method::POST, "/api/jobs/index/cancel", None)).await;
    let st = wait_refresh(&a).await;
    assert!(["cancelled", "ok"].contains(&st["last_run"]["status"].as_str().unwrap()), "{st}");
}

#[tokio::test]
async fn the_watchlist_api_marks_companies_watched() {
    let d = tempfile::tempdir().unwrap();
    let (a, _) = app(d.path());
    let text = "lever:orbitdemo\ngreenhouse:watchco\n";
    let (s, _) = call(&a, req(Method::PUT, "/api/jobs/watchlist", Some(json!({ "text": text })))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, v) = call(&a, req(Method::GET, "/api/jobs/watchlist", None)).await;
    assert_eq!(v["text"], text);
    let (_, l) = call(&a, req(Method::GET, "/api/companies", None)).await;
    assert_eq!(find(&l, "orbitdemo")["watched"], true);
    assert_eq!(find(&l, "watchco")["watched"], true);
    assert_eq!(find(&l, "nimbusdemo")["watched"], false);
    // Removing a watched company takes its line out of the watchlist; Undo puts it back.
    let id = find(&l, "watchco")["id"].as_i64().unwrap();
    let (_, removed) = call(&a, req(Method::DELETE, &format!("/api/companies/{id}"), None)).await;
    assert_eq!(removed["undo"], json!({ "id": id, "watched": true, "enabled": true }), "the Undo payload says it was watched and on");
    let (_, v) = call(&a, req(Method::GET, "/api/jobs/watchlist", None)).await;
    assert_eq!(v["text"], "lever:orbitdemo\n");
    call(&a, req(Method::POST, &format!("/api/companies/{id}/restore"), Some(removed["undo"].clone()))).await;
    let (_, v) = call(&a, req(Method::GET, "/api/jobs/watchlist", None)).await;
    assert!(v["text"].as_str().unwrap().contains("greenhouse:watchco"), "{v}");
}

// ------------------------------------------------------------------ privacy of the requests

/// A loopback server for tests/fixtures/jobs/search under /search/, recording every request head.
fn fixture_server() -> (String, Arc<Mutex<Vec<String>>>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = l.local_addr().unwrap();
    let seen = Arc::new(Mutex::new(Vec::<String>::new()));
    let s2 = seen.clone();
    std::thread::spawn(move || {
        for stream in l.incoming() {
            let Ok(mut stream) = stream else { break };
            let mut r = BufReader::new(stream.try_clone().unwrap());
            let mut head = String::new();
            loop {
                let mut line = String::new();
                if r.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                head.push_str(&line);
            }
            s2.lock().unwrap().push(head.clone());
            let path = head.split_whitespace().nth(1).unwrap_or("/").split('?').next().unwrap_or("/").to_string();
            let out = match path.strip_prefix("/search/").and_then(fixture_file) {
                Some(body) => format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()),
                None => "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string(),
            };
            let _ = stream.write_all(out.as_bytes());
        }
    });
    (format!("http://{addr}/search"), seen)
}

#[tokio::test]
async fn no_company_feed_request_carries_anything_about_the_user() {
    let d = tempfile::tempdir().unwrap();
    let (base, seen) = fixture_server();
    let http = resume::fetch::HttpSources { allow_private: true, use_browser: false };
    let a = app_with(d.path(), Arc::new(http), Endpoints::with_base(&base));
    call(&a, req(Method::POST, "/api/companies/resolve", Some(json!({ "input": "Monsoon Demo" })))).await;
    call(&a, req(Method::POST, "/api/companies/resolve", Some(json!({ "input": "https://jobs.ashbyhq.com/lumendemo" })))).await;
    call(&a, req(Method::POST, "/api/jobs/index/refresh", None)).await;
    wait_refresh(&a).await;
    let heads = seen.lock().unwrap().clone();
    assert!(heads.len() >= 5, "{heads:?}");
    let profile = std::fs::read_to_string(fixtures().join("profile.toml")).unwrap();
    let personal: Vec<String> = profile
        .lines()
        .filter_map(|l| {
            let (k, v) = l.split_once('=')?;
            ["name", "email", "phone", "location"].contains(&k.trim()).then(|| v.trim().trim_matches('"').to_string())
        })
        .filter(|v| v.len() >= 4)
        .collect();
    assert!(!personal.is_empty());
    for h in &heads {
        let lower = h.to_ascii_lowercase();
        assert!(lower.contains(&format!("user-agent: {}", resume::portals::FEED_USER_AGENT.to_ascii_lowercase())), "{h}");
        assert!(!lower.contains("cookie:") && !lower.contains("referer:") && !lower.contains("authorization:"), "{h}");
        for p in &personal {
            assert!(!lower.contains(&p.to_ascii_lowercase()), "{p} leaked in {h}");
        }
        let target = h.split_whitespace().nth(1).unwrap();
        assert!(!target.contains("q=") && !target.contains("location") && !target.contains("search="), "no query or place: {target}");
    }
}
