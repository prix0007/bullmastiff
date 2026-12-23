//! Preferences API (GET/PUT /api/preferences) and job search applying the hard filters.
//! Temp data directories and the search fixtures only.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::fetch::Sources;
use resume::jobsearch::Endpoints;
use resume::matching::preferences::Preferences;
use resume::server::{router, AppConfig, AppState, JobSearchConfig};
use resume::store::SharedStore;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

struct Fake;
impl Sources for Fake {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        let file = url.trim_start_matches("https://fixtures.test/").split('?').next().unwrap().to_string();
        let body = std::fs::read_to_string(fixtures().join("jobs/search").join(&file)).map_err(|e| anyhow::anyhow!("{e}"))?;
        // A long description for Quanta (filtered by location below), as real listings have.
        Ok(if file == "arbeitnow.json" { body.replacen("We build trading dashboards.", &"We build trading dashboards. ".repeat(80), 1) } else { body })
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

fn app(root: &Path) -> Router {
    if !root.join("profile.toml").exists() {
        std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
        std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    }
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    state.enable_jobsearch(JobSearchConfig { paths, sources: Arc::new(Fake), endpoints: Endpoints::with_base("https://fixtures.test") }).unwrap();
    router(state)
}

fn req(method: Method, uri: &str, body: Option<String>) -> Request<Body> {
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

async fn put(app: &Router, v: Value) -> (StatusCode, Value) {
    call(app, req(Method::PUT, "/api/preferences", Some(v.to_string()))).await
}

async fn get(app: &Router) -> Value {
    let (s, v) = call(app, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

#[tokio::test]
async fn defaults_until_saved_then_saved_values_survive_a_restart() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    let v = get(&a).await;
    assert_eq!(v["saved"], false);
    assert_eq!(v["preferences"], serde_json::to_value(Preferences::default()).unwrap());
    assert_eq!(v["defaults"], serde_json::to_value(Preferences::default()).unwrap());
    assert!(v["currencies"].as_array().unwrap().iter().any(|c| c == "INR"));
    assert_eq!(v["levels"], json!(["intern", "junior", "mid", "senior", "staff", "principal"]));

    let (s, v) = put(&a, json!({
        "remote_ok": true,
        "locations": [" Bengaluru ", "bengaluru"],
        "seniority_min": "mid",
        "seniority_max": "senior",
        "exclude_title_words": ["intern"],
        "exclude_companies": ["Quanta"],
        "salary_floor": {"amount": 3000000, "currency": "inr"},
        "weights": {"recency": 0.2}
    }))
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["preferences"]["locations"], json!(["Bengaluru"]), "normalised before saving");
    assert_eq!(v["preferences"]["salary_floor"]["currency"], "INR");
    assert_eq!(v["preferences"]["weights"]["recency"], 0.2);
    assert_eq!(v["preferences"]["weights"]["skill_coverage"], 0.25, "unset weights keep their defaults");
    let saved = v["preferences"].clone();
    drop(a);

    // A restart (new state on the same data directory) returns and applies the same preferences.
    let a = app(d.path());
    let v = get(&a).await;
    assert_eq!(v["saved"], true);
    assert_eq!(v["preferences"], saved);
}

#[tokio::test]
async fn invalid_preferences_are_rejected_by_field_and_nothing_changes() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    let (s, _) = put(&a, json!({"locations": ["Bengaluru"]})).await;
    assert_eq!(s, StatusCode::OK);
    let before = get(&a).await["preferences"].clone();

    let cases = [
        (json!({"weights": {"recency": -0.5}}), "weights.recency"),
        (json!({"weights": {"skill_coverage": 0, "must_have_coverage": 0, "seniority_fit": 0, "title_similarity": 0, "location_fit": 0, "recency": 0, "company_preference": 0, "source_quality": 0}}), "weights"),
        (json!({"seniority_min": "staff", "seniority_max": "junior"}), "seniority_min"),
        (json!({"favourite_colour": "blue"}), "favourite_colour"),
        (json!({"weights": {"vibes": 1}}), "vibes"),
        (json!({"salary_floor": {"amount": 0, "currency": "USD"}}), "salary_floor.amount"),
        (json!({"salary_floor": {"amount": 100000, "currency": "DOGE"}}), "salary_floor.currency"),
        (json!({"locations": ["x".repeat(500)]}), "locations"),
        (json!({"seniority_min": "wizard"}), ""),
        (json!(["not", "an", "object"]), ""),
    ];
    for (body, field) in cases {
        let (s, v) = put(&a, body.clone()).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body} -> {v}");
        let msg = v["error"].as_str().unwrap_or_default();
        assert!(!msg.is_empty(), "{body} has an error message");
        if !field.is_empty() {
            assert_eq!(v["field"], field, "{body} -> {v}");
            assert!(msg.contains(field), "the message names the field: {msg}");
        }
    }
    // An empty body, and a body that is not JSON.
    let (s, v) = call(&a, req(Method::PUT, "/api/preferences", Some(String::new()))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some("{not json".into()))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    // Far beyond any valid preferences.
    let huge = json!({"locations": ["Bengaluru"], "padding": "x".repeat(40_000)}).to_string();
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(huge))).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);

    assert_eq!(get(&a).await["preferences"], before, "rejected saves change nothing");
}

#[test]
fn the_store_keeps_preferences_and_ignores_a_value_it_cannot_read() {
    let store = SharedStore::in_memory().unwrap();
    assert_eq!(store.with(|s| s.preferences().get()).unwrap(), None);
    let p = Preferences { locations: vec!["Bengaluru".into()], ..Default::default() };
    store.with(|s| s.preferences().set(&p)).unwrap();
    assert_eq!(store.with(|s| s.preferences().get()).unwrap(), Some(p));
    // A value from an older or newer schema reads as "not saved" instead of failing every search.
    store.with(|s| s.settings().set("preferences", &json!({"remote_ok": "sometimes"}))).unwrap();
    assert_eq!(store.with(|s| s.preferences().get()).unwrap(), None);
}

async fn search(a: &Router) -> Value {
    let (s, v) = call(a, req(Method::POST, "/api/jobs/search", Some(json!({"q": "react"}).to_string()))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

fn titles(v: &Value) -> Vec<String> {
    v.as_array().unwrap().iter().map(|r| format!("{} @ {}", r["title"].as_str().unwrap(), r["company"].as_str().unwrap())).collect()
}

#[tokio::test]
async fn search_hides_listings_that_break_a_hard_filter_and_says_why() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());

    // Nothing saved: only where the user can work filters, from the profile (fix-d: the current
    // role is in Springfield, USA, so on-site Berlin is hidden as ineligible and the US-only Java
    // role stays).
    let v = search(&a).await;
    assert_eq!(v["regions_in_use"], json!({ "codes": ["US"], "basis": "recent_role", "place": "Springfield, USA" }));
    let all = titles(&v["results"]);
    assert!(!all.iter().any(|t| t.contains("Quanta")), "{all:?}");
    assert!(all.iter().any(|t| t.contains("Backend Engineer (Java)")), "a US-only role fits a user in the US: {all:?}");
    let hidden = v["filtered"].as_array().unwrap();
    assert!(hidden.iter().all(|f| f["reasons"][0]["filter"] == "eligibility"), "{hidden:?}");
    let quanta = hidden.iter().find(|f| f["listing"]["company"] == "Quanta GmbH").expect("Quanta is hidden, not dropped");
    assert_eq!(quanta["reasons"][0]["message"], "On-site in Berlin");
    assert!(v["filtered_counts"].as_object().unwrap().keys().all(|k| k == "eligibility"), "{}", v["filtered_counts"]);

    let (s, _) = put(&a, json!({"locations": ["Bengaluru"], "remote_ok": true, "exclude_title_words": ["backend"]})).await;
    assert_eq!(s, StatusCode::OK);
    let v = search(&a).await;
    let kept = titles(&v["results"]);
    assert!(!kept.iter().any(|t| t.contains("Quanta") || t.contains("Backend")), "{kept:?}");
    assert!(kept.iter().any(|t| t.contains("Senior React Engineer")), "remote roles stay: {kept:?}");
    let filtered = v["filtered"].as_array().unwrap();
    let quanta = filtered.iter().find(|f| f["listing"]["company"] == "Quanta GmbH").expect("Quanta is filtered, not dropped");
    assert_eq!(quanta["reasons"][0]["filter"], "location");
    assert!(quanta["reasons"][0]["message"].as_str().unwrap().contains("Berlin"));
    let java = filtered.iter().find(|f| f["listing"]["title"] == "Backend Engineer (Java)").unwrap();
    assert_eq!(java["reasons"][0]["filter"], "title_word");
    assert_eq!(java["reasons"][0]["message"], "title contains backend");
    assert_eq!(v["filtered_counts"]["location"], 1);
    assert_eq!(v["filtered_counts"]["title_word"], 1);
    // Stage 1 runs before scoring: filtered listings are not ranked.
    assert!(filtered.iter().all(|f| f["listing"]["fit"] == 0.0));
    // Hidden rows show no description, so only a short excerpt is sent.
    assert!(filtered.iter().all(|f| f["listing"]["description"].as_str().unwrap().chars().count() <= 300), "{filtered:?}");
}

#[tokio::test]
async fn when_everything_is_filtered_the_counts_say_which_filters_did_it() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    let (s, _) = put(&a, json!({"remote_ok": true, "remote_only": true, "exclude_title_words": ["engineer", "developer"]})).await;
    assert_eq!(s, StatusCode::OK);
    let v = search(&a).await;
    assert_eq!(v["results"], json!([]));
    assert!(!v["filtered"].as_array().unwrap().is_empty());
    let counts = v["filtered_counts"].as_object().unwrap();
    assert!(counts["title_word"].as_u64().unwrap() >= 3, "{counts:?}");
    assert!(counts["remote"].as_u64().unwrap() >= 1, "Quanta is on-site: {counts:?}");
}

#[tokio::test]
async fn a_salary_floor_keeps_listings_without_a_salary_and_notes_it() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path());
    let (s, _) = put(&a, json!({"salary_floor": {"amount": 100000, "currency": "USD"}})).await;
    assert_eq!(s, StatusCode::OK);
    let v = search(&a).await;
    let results = v["results"].as_array().unwrap();
    assert!(!results.is_empty());
    let nova = results.iter().find(|r| r["company"] == "Nova Labs").unwrap();
    assert!(nova["notes"].as_array().unwrap().iter().any(|n| n.as_str().unwrap().contains("salary not stated")), "{nova}");
}

// ---- improve-job-search Track B: the effective defaults (D15) ----

fn connected_app(root: &Path, connected: bool) -> Router {
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    state
        .enable_editor(resume::server::EditorConfig {
            paths: paths.clone(),
            backups: root.join("profile.backups"),
            assistant: connected.then(|| Arc::new(resume::ai::Fake) as Arc<dyn resume::ai::Provider>),
            claude_bin: None,
        })
        .unwrap();
    state.enable_jobsearch(JobSearchConfig { paths, sources: Arc::new(Fake), endpoints: Endpoints::with_base("https://fixtures.test") }).unwrap();
    router(state)
}

#[tokio::test]
async fn a_new_user_with_claude_connected_gets_the_ranking_on_in_both_preferences_and_defaults() {
    let d = tempfile::tempdir().unwrap();
    let a = connected_app(d.path(), true);
    let (s, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(s, StatusCode::OK, "{p}");
    assert_eq!(p["saved"], false);
    assert_eq!(p["preferences"]["rerank"]["enabled"], true, "{p}");
    assert_eq!(p["defaults"]["rerank"]["enabled"], true);
    assert!(p["work_regions_inferred"].is_array(), "shown when work_regions is empty: {p}");
    // A first save keeps the choice it was shown.
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(p["preferences"].to_string()))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!((p["saved"].as_bool(), p["preferences"]["rerank"]["enabled"].as_bool()), (Some(true), Some(true)));
}

#[tokio::test]
async fn without_claude_or_with_saved_preferences_the_ranking_default_does_not_apply() {
    let d = tempfile::tempdir().unwrap();
    let a = connected_app(d.path(), false);
    let (_, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(p["preferences"]["rerank"]["enabled"], false);
    assert_eq!(p["defaults"]["rerank"]["enabled"], false);
    let d = tempfile::tempdir().unwrap();
    let a = connected_app(d.path(), true);
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(json!({ "rerank": { "enabled": false }, "work_regions": ["IN"] }).to_string()))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(p["preferences"]["rerank"]["enabled"], false, "saved preferences are unchanged");
    assert_eq!(p["defaults"]["rerank"]["enabled"], true, "the defaults still say what a reset gives");
    assert!(p.get("work_regions_inferred").is_none(), "only when work_regions is empty: {p}");
}

#[tokio::test]
async fn work_regions_are_inferred_from_the_locations() {
    let d = tempfile::tempdir().unwrap();
    let a = connected_app(d.path(), false);
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(json!({ "locations": ["Bengaluru", "Remote", "Berlin"] }).to_string()))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(p["work_regions_inferred"], json!(["IN", "DE"]), "Bengaluru is India, Berlin is Germany: {p}");
    // Nothing to infer from.
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(json!({ "locations": ["Remote"] }).to_string()))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(p["work_regions_inferred"], json!([]));
}
