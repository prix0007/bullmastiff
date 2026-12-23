//! job-index phase E (tasks 5.1): job aggregators with official APIs (Adzuna, Jooble). Parsers on
//! recorded fictional fixtures; requests carry only the words, the place and the key; keys live
//! only in the secret store (an in-memory one here, the Keychain in the app); a provider without
//! a key is off; the cache, the daily budget, a rejected key and a 429; results stored as board
//! listings that age out and lose to a company board's copy; Remove; the HTTP client's hosts and
//! errors. Never the live network.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::fetch::{AggregatorRequest, Sources};
use resume::jobs::aggregators::{self, AggConfig, Aggregators, Provider};
use resume::jobs::feeds::BoardJob;
use resume::jobs::index;
use resume::jobsearch::Endpoints;
use resume::mail::{MemorySecrets, SecretStore};
use resume::server::{router, AppConfig, AppState, CompaniesConfig, JobSearchConfig};
use resume::store::{SharedStore, Store};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tower::ServiceExt;

const NOW: u64 = 1_765_300_000_000;
const ADZUNA_ID: &str = "fake-app-id";
const ADZUNA_KEY: &str = "fake-app-key-0123";
const JOOBLE_KEY: &str = "fake-jooble-key-4567";

fn fixture(name: &str) -> String {
    std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/jobs/search").join(name)).unwrap()
}

fn place() -> AggConfig {
    AggConfig { location: "Bengaluru".into(), country: "in".into() }
}

// ------------------------------------------------------------------ parsers

#[test]
fn adzuna_results_parse_with_stable_ids_redirect_links_and_no_predicted_salary() {
    let jobs = aggregators::parse_adzuna(&fixture("adzuna-in.json"), "in").unwrap();
    assert_eq!(jobs.len(), 3);
    let a = &jobs[0].listing;
    assert_eq!(a.title, "Senior Frontend Engineer", "HTML stripped");
    assert_eq!(a.company, "Nimbus Demo");
    assert_eq!(a.location, "Bengaluru, India");
    assert_eq!(a.url, "https://www.adzuna.in/land/ad/4987321650?se=fictional&v=1", "the redirect link is the apply link");
    assert_eq!(a.source, "adzuna");
    assert_eq!(jobs[0].external_id, "4987321650");
    assert_eq!(a.salary.as_ref().map(|s| (s.min, s.max, s.currency.as_str())), Some((2_400_000, 3_200_000, "INR")));
    assert!(jobs[1].listing.salary.is_none(), "a predicted salary is left out");
    assert_eq!(jobs[2].external_id, "4987321652", "numeric ids too");
    assert!(jobs[2].listing.remote);
    // The id stays when the tracking link changes.
    let again = aggregators::parse_adzuna(&fixture("adzuna-in.json").replace("se=fictional", "se=other"), "in").unwrap();
    assert_eq!(again[0].listing.id, a.id);
    assert!(aggregators::parse_adzuna("{\"oops\":1}", "in").is_err());
    assert!(aggregators::parse_adzuna("<html>", "in").is_err());
}

#[test]
fn jooble_jobs_parse() {
    let jobs = aggregators::parse_jooble(&fixture("jooble.json")).unwrap();
    assert_eq!(jobs.len(), 2);
    let a = &jobs[0].listing;
    assert_eq!(a.title, "Frontend Developer - React");
    assert_eq!(a.company, "Initech Demo");
    assert!(a.url.starts_with("https://in.jooble.org/desc/"));
    assert_eq!(a.source, "jooble");
    assert!(!a.description.contains("<b>") && a.description.contains("React"));
    assert_eq!(jobs[0].external_id, "-7312458890123456789");
    assert!(jobs[1].listing.remote);
    assert!(aggregators::parse_jooble("[]").is_err());
}

// ------------------------------------------------------------------ requests

#[test]
fn a_request_names_only_the_words_the_place_and_the_key() {
    let ep = Endpoints::real();
    let keys = vec![("app_id".to_string(), ADZUNA_ID.to_string()), ("app_key".to_string(), ADZUNA_KEY.to_string())];
    let (url, body) = aggregators::request(Provider::Adzuna, &ep, &keys, &place(), "frontend developer").unwrap();
    assert!(body.is_none());
    let u = url::Url::parse(&url).unwrap();
    assert_eq!(u.host_str(), Some("api.adzuna.com"));
    assert_eq!(u.path(), "/v1/api/jobs/in/search/1");
    let mut names: Vec<String> = u.query_pairs().map(|(k, _)| k.into_owned()).collect();
    names.sort();
    assert_eq!(names, vec!["app_id", "app_key", "results_per_page", "what", "where"]);
    assert!(u.query_pairs().any(|(k, v)| k == "what" && v == "frontend developer"));
    assert!(u.query_pairs().any(|(k, v)| k == "where" && v == "Bengaluru"));

    let keys = vec![("api_key".to_string(), JOOBLE_KEY.to_string())];
    let (url, body) = aggregators::request(Provider::Jooble, &ep, &keys, &place(), "frontend developer").unwrap();
    assert_eq!(url, format!("https://jooble.org/api/{JOOBLE_KEY}"));
    let b: Value = serde_json::from_str(&body.unwrap()).unwrap();
    assert_eq!(b, json!({ "keywords": "frontend developer", "location": "Bengaluru" }), "only the words and the place");
}

#[test]
fn the_place_defaults_to_the_profile_city_in_india_and_is_checked() {
    let store = Store::open_in_memory().unwrap();
    assert_eq!(aggregators::config(&store, Some("Bengaluru, Karnataka, India")).unwrap(), place());
    assert!(aggregators::set_config(&store, &AggConfig { location: "x".repeat(81), country: "in".into() }).is_err());
    assert!(aggregators::set_config(&store, &AggConfig { location: "Pune".into(), country: "zz".into() }).is_err());
    aggregators::set_config(&store, &AggConfig { location: "  Pune ".into(), country: "in".into() }).unwrap();
    assert_eq!(aggregators::config(&store, Some("Bengaluru")).unwrap().location, "Pune");
}

// ------------------------------------------------------------------ the search (fake sources)

/// Answers aggregator requests from the fixtures, recording each URL and body; `status` forces an
/// HTTP error.
#[derive(Default)]
struct Fake {
    asked: Mutex<Vec<(String, Option<String>)>>,
    status: Mutex<Option<u16>>,
}

impl Sources for Fake {
    fn get(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("not a feed")
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
    fn aggregator(&self, req: &AggregatorRequest<'_>) -> anyhow::Result<String> {
        self.asked.lock().unwrap().push((req.url.to_string(), req.json_body.map(str::to_string)));
        if let Some(code) = *self.status.lock().unwrap() {
            return Err(resume::fetch::FeedStatus { code, retry_after_s: Some(120) }.into());
        }
        Ok(if req.url.contains("adzuna") { fixture("adzuna-in.json") } else { fixture("jooble.json") })
    }
}

fn setup() -> (SharedStore, Aggregators, Arc<MemorySecrets>) {
    let secrets = Arc::new(MemorySecrets::default());
    (SharedStore::in_memory().unwrap(), Aggregators::new(secrets.clone(), Duration::ZERO), secrets)
}

fn save(store: &SharedStore, a: &Aggregators, p: Provider) {
    let fields = match p {
        Provider::Adzuna => json!({ "app_id": ADZUNA_ID, "app_key": ADZUNA_KEY }),
        Provider::Jooble => json!({ "api_key": JOOBLE_KEY }),
    };
    store
        .with(|db| {
            a.save_key(db, p, fields.as_object().unwrap()).unwrap();
            Ok(())
        })
        .unwrap();
}

#[test]
fn a_provider_without_a_key_is_off() {
    let (_store, a, _) = setup();
    assert!(!a.configured(Provider::Adzuna));
    assert!(a.tasks(&["frontend".into()]).is_empty(), "no task without a key");
}

#[test]
fn keys_live_only_in_the_secret_store() {
    let (store, a, secrets) = setup();
    save(&store, &a, Provider::Adzuna);
    assert_eq!(secrets.get("adzuna.app_key").unwrap().as_deref(), Some(ADZUNA_KEY));
    let fake = Fake::default();
    a.search(&store, &fake, &Endpoints::with_base("https://fixtures.test"), Provider::Adzuna, &place(), "frontend", NOW, false).unwrap();
    // Nothing in the database holds the key.
    let dump: String = store
        .with(|db| {
            let mut out = String::new();
            for t in resume::store::privacy::user_tables(db.conn())? {
                let rows: Vec<String> = db.conn().prepare(&format!("SELECT * FROM \"{t}\""))?.query_map([], |r| {
                    let n = r.as_ref().column_count();
                    Ok((0..n).map(|i| format!("{:?}", r.get_ref(i).unwrap())).collect::<Vec<_>>().join("|"))
                })?.collect::<rusqlite::Result<_>>()?;
                out += &rows.join("\n");
            }
            Ok(out)
        })
        .unwrap();
    assert!(!dump.contains(ADZUNA_KEY) && !dump.contains(ADZUNA_ID), "a key reached the database");
    // A bad field is refused and names the field.
    let err = store.with(|db| Ok(a.save_key(db, Provider::Jooble, json!({ "api_key": "has space" }).as_object().unwrap()))).unwrap().unwrap_err();
    assert_eq!(err.0, "api_key");
    let err = store.with(|db| Ok(a.save_key(db, Provider::Jooble, json!({ "api_key": "ok", "extra": "x" }).as_object().unwrap()))).unwrap().unwrap_err();
    assert_eq!(err.0, "body");
}

#[test]
fn search_stores_board_listings_caches_and_keeps_to_the_budget() {
    let (store, a, _) = setup();
    save(&store, &a, Provider::Jooble);
    let fake = Fake::default();
    let ep = Endpoints::with_base("https://fixtures.test");
    let f = a.search(&store, &fake, &ep, Provider::Jooble, &place(), "react", NOW, false).unwrap().unwrap();
    assert_eq!((f.listings, f.new), (2, 2));
    let (url, body) = fake.asked.lock().unwrap()[0].clone();
    assert_eq!(url, format!("https://fixtures.test/jooble/api/{JOOBLE_KEY}"));
    assert_eq!(serde_json::from_str::<Value>(&body.unwrap()).unwrap(), json!({ "keywords": "react", "location": "Bengaluru" }));
    let open: i64 = store.with(|db| Ok(db.conn().query_row("SELECT count(*) FROM jobs WHERE source_key = 'board:jooble' AND status = 'open'", [], |r| r.get(0))?)).unwrap();
    assert_eq!(open, 2);
    // Asked again within the hour: from the cache, no request.
    assert!(a.search(&store, &fake, &ep, Provider::Jooble, &place(), "react", NOW + 10 * 60_000, false).unwrap().is_none());
    assert_eq!(fake.asked.lock().unwrap().len(), 1);
    // Another query: a request.
    a.search(&store, &fake, &ep, Provider::Jooble, &place(), "vue", NOW + 10 * 60_000, false).unwrap();
    assert_eq!(fake.asked.lock().unwrap().len(), 2);
    // The daily budget.
    for i in 0..Provider::Jooble.daily_budget() {
        let _ = a.search(&store, &fake, &ep, Provider::Jooble, &place(), &format!("q{i}"), NOW + 20 * 60_000, false);
    }
    let n = fake.asked.lock().unwrap().len() as u32;
    assert_eq!(n, Provider::Jooble.daily_budget(), "never more than the day's budget");
    let err = a.search(&store, &fake, &ep, Provider::Jooble, &place(), "another", NOW + 20 * 60_000, false).unwrap_err();
    assert!(format!("{err}").contains("today"), "{err}");
    // Board listings: never closed by absence, hidden after 21 days unseen.
    let pq = resume::matching::query::parse("").unwrap_or_default();
    store.with(|db| {
        db.index_runs().start("manual", NOW)?;
        Ok(())
    })
    .unwrap();
    let later = store.with(|db| index::candidates(db, &pq, NOW + 22 * 86_400_000, 100)).unwrap();
    assert!(later.iter().all(|l| l.source != "jooble"), "aged out");
}

#[test]
fn a_rejected_key_stops_the_provider_and_a_429_backs_it_off() {
    let (store, a, _) = setup();
    save(&store, &a, Provider::Adzuna);
    let fake = Fake::default();
    let ep = Endpoints::with_base("https://fixtures.test");
    *fake.status.lock().unwrap() = Some(410);
    let err = a.search(&store, &fake, &ep, Provider::Adzuna, &place(), "react", NOW, false).unwrap_err();
    let msg = format!("{err:#}");
    assert!(msg.contains("rejected"), "{msg}");
    assert!(!msg.contains(ADZUNA_KEY) && !msg.contains(ADZUNA_ID), "the key is never in an error: {msg}");
    let v = store.with(|db| a.view(db, Provider::Adzuna, "in")).unwrap();
    assert_eq!(v.status, "key_rejected");
    *fake.status.lock().unwrap() = None;
    assert!(a.search(&store, &fake, &ep, Provider::Adzuna, &place(), "vue", NOW + 1000, false).is_err(), "stopped until the key changes");
    assert_eq!(fake.asked.lock().unwrap().len(), 1);
    save(&store, &a, Provider::Adzuna);
    a.search(&store, &fake, &ep, Provider::Adzuna, &place(), "vue", NOW + 2000, false).unwrap();
    assert_eq!(fake.asked.lock().unwrap().len(), 2, "saving the key again turns it back on");

    *fake.status.lock().unwrap() = Some(429);
    assert!(a.search(&store, &fake, &ep, Provider::Adzuna, &place(), "go", NOW + 3000, false).is_err());
    let v = store.with(|db| a.view(db, Provider::Adzuna, "in")).unwrap();
    assert_eq!(v.status, "rate_limited");
    assert_eq!(v.retry_at_ms, Some(NOW + 3000 + 120_000), "Retry-After");
    *fake.status.lock().unwrap() = None;
    assert!(a.search(&store, &fake, &ep, Provider::Adzuna, &place(), "rust", NOW + 60_000, false).is_err(), "waits");
    assert!(a.search(&store, &fake, &ep, Provider::Adzuna, &place(), "rust", NOW + 200_000, false).is_ok(), "then goes on");
}

#[test]
fn remove_turns_it_off_and_takes_its_listings_out() {
    let (store, a, secrets) = setup();
    save(&store, &a, Provider::Adzuna);
    a.search(&store, &Fake::default(), &Endpoints::with_base("https://fixtures.test"), Provider::Adzuna, &place(), "react", NOW, false).unwrap();
    let closed = store.with(|db| a.remove_key(db, Provider::Adzuna, NOW)).unwrap();
    assert_eq!(closed, 3);
    assert!(secrets.get("adzuna.app_key").unwrap().is_none() && secrets.get("adzuna.app_id").unwrap().is_none());
    assert!(!a.configured(Provider::Adzuna));
    assert_eq!(store.with(|db| a.view(db, Provider::Adzuna, "in")).unwrap().status, "off");
}

#[test]
fn a_company_board_copy_of_the_same_role_wins() {
    let mut az = aggregators::parse_adzuna(&fixture("adzuna-in.json"), "in").unwrap().remove(0).listing;
    let gh = resume::jobsearch::Listing {
        id: "gh7001".into(),
        title: "Senior Frontend Engineer".into(),
        company: "Nimbus Demo".into(),
        location: "Bengaluru, India".into(),
        url: "https://job-boards.greenhouse.io/nimbusdemo/jobs/7001".into(),
        source: "greenhouse:nimbusdemo".into(),
        description: "Short.".into(),
        ..Default::default()
    };
    az.description = "A much longer description than the company board's copy has. ".repeat(5);
    let (out, folded) = resume::jobsearch::group(vec![az.clone(), gh.clone()]);
    assert_eq!(folded, 1);
    assert_eq!(out[0].source, "greenhouse:nimbusdemo", "the company board's copy is the card");
    assert_eq!(out[0].also_on[0].source, "adzuna");
}

#[test]
fn the_refresh_asks_each_keyed_provider_for_the_refresh_queries() {
    let (store, a, _) = setup();
    save(&store, &a, Provider::Jooble);
    let fake = Fake::default();
    let ep = Endpoints::with_base("https://fixtures.test");
    let gate = resume::jobs::feeds::HostGate::new(Duration::ZERO);
    let deps = index::RefreshDeps { store: &store, sources: &fake, ep: &ep, gate: &gate, feeds: vec![], queries: vec!["frontend".into(), "react".into()], aggregators: Some((&a, place())) };
    let ctl = index::Refresh::new("manual", NOW);
    let run = index::refresh_all(&deps, &ctl, &|| NOW).unwrap();
    assert_eq!(fake.asked.lock().unwrap().len(), 2, "Jooble only (Adzuna has no key), one per query");
    assert_eq!(run.new_count, 2);
    let _ = BoardJob { external_id: String::new(), listing: Default::default() };
}

// ------------------------------------------------------------------ the HTTP client

/// A loopback server answering one canned response per connection and recording each request.
fn server(status: &'static str, body: &'static str) -> (String, Arc<Mutex<Vec<String>>>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = l.local_addr().unwrap();
    let seen = Arc::new(Mutex::new(Vec::<String>::new()));
    let s2 = seen.clone();
    std::thread::spawn(move || {
        for stream in l.incoming() {
            let Ok(mut stream) = stream else { break };
            let mut r = BufReader::new(stream.try_clone().unwrap());
            let mut head = String::new();
            let mut len = 0;
            loop {
                let mut line = String::new();
                if r.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    len = v.trim().parse().unwrap_or(0);
                }
                head.push_str(&line);
            }
            let mut b = vec![0; len];
            let _ = r.read_exact(&mut b);
            head.push_str(&String::from_utf8_lossy(&b));
            s2.lock().unwrap().push(head);
            let out = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            let _ = stream.write_all(out.as_bytes());
        }
    });
    (format!("http://{addr}"), seen)
}

#[test]
fn the_http_client_sends_the_feed_agent_no_cookies_and_never_echoes_the_url() {
    let (base, seen) = server("200 OK", "{\"totalCount\":0,\"jobs\":[]}");
    let http = resume::fetch::HttpSources { allow_private: true, use_browser: false };
    let url = format!("{base}/jooble/api/{JOOBLE_KEY}");
    let body = http.aggregator(&AggregatorRequest { url: &url, json_body: Some("{\"keywords\":\"react\",\"location\":\"Bengaluru\"}"), max_bytes: 1024 }).unwrap();
    assert!(body.contains("totalCount"));
    let head = seen.lock().unwrap()[0].to_ascii_lowercase();
    assert!(head.starts_with("post /jooble/api/"), "{head}");
    assert!(head.contains(&format!("user-agent: {}", resume::portals::FEED_USER_AGENT.to_ascii_lowercase())));
    assert!(!head.contains("cookie:") && !head.contains("referer:"));
    assert!(head.contains("\"keywords\":\"react\""));

    let (base, _) = server("403 Forbidden", "{}");
    let url = format!("{base}/jooble/api/{JOOBLE_KEY}");
    let err = http.aggregator(&AggregatorRequest { url: &url, json_body: Some("{}"), max_bytes: 1024 }).unwrap_err();
    assert!(!format!("{err:#}").contains(JOOBLE_KEY), "{err:#}");
    assert_eq!(resume::jobs::feeds::FetchFailure::of(&err).status, Some(403));
    // Nothing listens here: the error names no URL either.
    let dead = format!("http://127.0.0.1:9/jooble/api/{JOOBLE_KEY}");
    let err = http.aggregator(&AggregatorRequest { url: &dead, json_body: Some("{}"), max_bytes: 1024 }).unwrap_err();
    assert!(!format!("{err:#}").contains(JOOBLE_KEY), "{err:#}");
    // Without the test switch, only the aggregator hosts over HTTPS.
    let strict = resume::fetch::HttpSources { allow_private: false, use_browser: false };
    for bad in ["https://example.com/api/x", "http://jooble.org/api/x", "https://jooble.org.evil.test/api/x"] {
        assert!(strict.aggregator(&AggregatorRequest { url: bad, json_body: None, max_bytes: 1024 }).is_err(), "{bad}");
    }
}

// ------------------------------------------------------------------ the API

fn app(root: &std::path::Path) -> (Router, Arc<MemorySecrets>) {
    let f = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    std::fs::copy(f.join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(f.join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    state.enable_jobsearch(JobSearchConfig { paths, sources: Arc::new(Fake::default()), endpoints: Endpoints::with_base("https://fixtures.test") }).unwrap();
    state.enable_companies(CompaniesConfig { seed: vec![], gap: Duration::ZERO }).unwrap();
    let secrets = Arc::new(MemorySecrets::default());
    state.enable_aggregators(secrets.clone()).unwrap();
    (router(state), secrets)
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

async fn call(app: &Router, r: Request<Body>) -> (StatusCode, Value, String) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let text = String::from_utf8_lossy(&bytes).into_owned();
    (s, serde_json::from_str(&text).unwrap_or(Value::Null), text)
}

#[tokio::test]
async fn the_aggregators_api_saves_tests_and_removes_keys_without_ever_showing_them() {
    let d = tempfile::tempdir().unwrap();
    let (a, secrets) = app(d.path());
    let (s, v, _) = call(&a, req(Method::GET, "/api/aggregators", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let ids: Vec<&str> = v["providers"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["adzuna", "jooble"], "Careerjet is not offered");
    assert_eq!(v["providers"][0]["status"], "off");
    assert_eq!(v["providers"][0]["signup_url"], "https://developer.adzuna.com/signup");
    assert_eq!(v["config"]["country"], "in");

    let (s, v, _) = call(&a, req(Method::PUT, "/api/aggregators/jooble/key", Some(json!({ "api_key": "" })))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["field"], "api_key");
    let (s, v, _) = call(&a, req(Method::PUT, "/api/aggregators/careerjet/key", Some(json!({ "api_key": "x" })))).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "{v}");

    let (s, v, text) = call(&a, req(Method::PUT, "/api/aggregators/jooble/key", Some(json!({ "api_key": JOOBLE_KEY })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(!text.contains(JOOBLE_KEY), "never echoed");
    assert_eq!(v["provider"]["configured"], true);
    assert_eq!(secrets.get("jooble.api_key").unwrap().as_deref(), Some(JOOBLE_KEY));

    let (s, v, text) = call(&a, req(Method::POST, "/api/aggregators/jooble/test", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["listings"], 2);
    assert!(!text.contains(JOOBLE_KEY));
    let (_, v, text) = call(&a, req(Method::GET, "/api/aggregators", None)).await;
    assert!(!text.contains(JOOBLE_KEY));
    assert_eq!(v["providers"][1]["status"], "ok");
    assert_eq!(v["providers"][1]["listings"], 2);

    let (s, v, _) = call(&a, req(Method::PUT, "/api/aggregators/config", Some(json!({ "location": "Pune", "country": "in" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, v, _) = call(&a, req(Method::PUT, "/api/aggregators/config", Some(json!({ "location": "Pune", "country": "xx" })))).await;
    assert_eq!((s, v["field"].as_str()), (StatusCode::BAD_REQUEST, Some("country")));

    let (s, v, _) = call(&a, req(Method::DELETE, "/api/aggregators/jooble/key", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["provider"]["status"], "off");
    assert!(secrets.get("jooble.api_key").unwrap().is_none());
}
