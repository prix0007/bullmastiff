//! Phase 3 T1: the feedback API, search persistence and dismissed listings, and the events that
//! builds and tracker status changes record on their own.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::{Output, Paths, Report, TailorOpts};
use resume::fetch::Sources;
use resume::jobsearch::Endpoints;
use resume::server::{router, AppConfig, AppState, JobSearchConfig};
use resume::store::SharedStore;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

struct Fake;
impl Sources for Fake {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        let file = url.trim_start_matches("https://fixtures.test/").split('?').next().unwrap().to_string();
        std::fs::read_to_string(fixtures().join("jobs/search").join(file)).map_err(|e| anyhow::anyhow!("{e}"))
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    store: SharedStore,
}

/// A workspace with the Jobs stage on fixture sources and a fake (instant) resume builder.
fn workspace() -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    // No place in the profile: these tests are about feedback, not where the user can work (with the
    // current role in Bengaluru, fix-d's profile fallback would hide the US, EU and on-site fixtures).
    std::fs::write(root.join("profile.toml"), std::fs::read_to_string(fixtures().join("profile.toml")).unwrap().replace("location = \"Springfield, USA\"", "location = \"\"")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let out_b = paths.out.clone();
    let builder: resume::server::Builder = Arc::new(move |_jd: &str, opts: &TailorOpts, _log: &mut dyn FnMut(String)| {
        let stem = format!("Jordan-{}-Resume", resume::engine::slugify(&opts.job));
        std::fs::create_dir_all(&out_b)?;
        let (pdf, tex, report_txt) = (out_b.join(format!("{stem}.pdf")), out_b.join(format!("{stem}.tex")), out_b.join(format!("{stem}.ats.txt")));
        std::fs::write(&pdf, b"%PDF-1.4 fake")?;
        std::fs::write(&tex, "x")?;
        std::fs::write(&report_txt, "r")?;
        Ok(Output { stem, pdf, tex, report_txt, report: Report { match_pct: 80.0, ..Default::default() } })
    });
    let store = resume::store::import::open_data_dir(&root.join("data")).unwrap().store;
    let cfg = AppConfig {
        store: store.clone(),
        jobs_dir: paths.jobs.clone(),
        out_dir: paths.out.clone(),
        builder,
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let state = AppState::new(cfg).unwrap();
    state.enable_jobsearch(JobSearchConfig { paths, sources: Arc::new(Fake), endpoints: Endpoints::with_base("https://fixtures.test") }).unwrap();
    Ws { _dir: dir, app: router(state), store }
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

async fn search(ws: &Ws) -> Value {
    let (s, v) = call(&ws.app, req(Method::POST, "/api/jobs/search", Some(json!({"q": "react"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

fn ids(v: &Value, key: &str) -> Vec<String> {
    v[key].as_array().unwrap().iter().map(|l| l["id"].as_str().unwrap().to_string()).collect()
}

async fn post_feedback(ws: &Ws, body: Value) -> (StatusCode, Value) {
    call(&ws.app, req(Method::POST, "/api/feedback", Some(body))).await
}

async fn learning(ws: &Ws) -> Value {
    let (s, v) = call(&ws.app, req(Method::GET, "/api/learning/status", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

#[tokio::test]
async fn a_search_stores_its_results_as_jobs_with_a_scored_match_and_a_run() {
    let ws = workspace();
    let v = search(&ws).await;
    let results = v["results"].as_array().unwrap();
    assert!(results.len() >= 2, "{v}");
    let (jobs, runs) = ws.store.with(|s| Ok((s.jobs().list()?, s.jobs().runs(10)?))).unwrap();
    assert_eq!(jobs.len(), results.len(), "every ranked result is stored (filtered ones are not scored)");
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].result_count, results.len());
    assert_eq!(runs[0].query["q"], "react");
    for l in results {
        let id = l["id"].as_str().unwrap();
        let m = ws.store.with(|s| s.jobs().latest_match(id)).unwrap().expect("a match");
        assert_eq!(m.search_run_id, Some(runs[0].id));
        assert!((m.score - l["fit"].as_f64().unwrap()).abs() < 1e-9);
        assert!(resume::learning::feedback::feature_vector(&m.features).is_some(), "{}", m.features);
    }
    // A second search refreshes the same rows instead of duplicating them.
    search(&ws).await;
    assert_eq!(ws.store.with(|s| s.jobs().list()).unwrap().len(), results.len());
}

#[tokio::test]
async fn every_kind_is_accepted_once_per_job_with_its_snapshot() {
    let ws = workspace();
    let v = search(&ws).await;
    let job = ids(&v, "results")[0].clone();
    // Save and Dismiss replace each other, so Save goes on its own job.
    let other = ids(&v, "results")[1].clone();
    let (s, r) = post_feedback(&ws, json!({"job_id": other, "kind": "save"})).await;
    assert_eq!((s, r["created"].clone()), (StatusCode::CREATED, json!(true)), "{r}");
    for kind in ["dismiss", "build", "apply", "interview", "offer", "reject"] {
        let (s, r) = post_feedback(&ws, json!({"job_id": job, "kind": kind})).await;
        assert_eq!(s, StatusCode::CREATED, "{kind}: {r}");
        assert_eq!(r["created"], true);
        assert_eq!(r["has_features"], true);
        let (s, again) = post_feedback(&ws, json!({"job_id": job, "kind": kind})).await;
        assert_eq!(s, StatusCode::OK, "{kind}: {again}");
        assert_eq!((again["id"].clone(), again["created"].clone()), (r["id"].clone(), json!(false)));
        assert_eq!(again["removed"], json!([]), "{kind}: {again}");
    }
    let st = learning(&ws).await;
    assert_eq!(st["total"], 7);
    assert_eq!(st["labelled"], 6, "reject is not trained on");
    assert_eq!(st["positives"], 5);
    assert_eq!(st["negatives"], 1);
    assert_eq!(st["min_events"], 30);
    assert_eq!(st["needed"], 24);
}

#[tokio::test]
async fn invalid_feedback_is_refused_naming_the_problem_and_nothing_is_stored() {
    let ws = workspace();
    let v = search(&ws).await;
    let job = ids(&v, "results")[0].clone();
    let cases = [
        (json!({"job_id": "0000000000000000", "kind": "save"}), "job_id"),
        (json!({"job_id": job, "kind": "love"}), "kind"),
        (json!({"job_id": job}), "kind"),
        (json!({"kind": "save"}), "job_id"),
        (json!({"job_id": job, "kind": "save", "title": "x"}), "title"),
        (json!({"job_id": 7, "kind": "save"}), "job_id"),
        (json!({"job_id": job, "kind": "apply", "app_id": "no-such-app"}), "app_id"),
        (json!({"job_id": job, "kind": "apply", "app_id": "../x"}), "app_id"),
        (json!([1, 2]), "body"),
    ];
    for (body, field) in cases {
        let (s, r) = post_feedback(&ws, body.clone()).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}: {r}");
        let msg = r["error"].as_str().unwrap_or_default();
        assert!(msg.contains(field), "{body}: {msg:?} should name {field}");
        assert_eq!(r["field"], field, "{body}");
    }
    let (s, r) = call(&ws.app, raw(Method::POST, "/api/feedback", Some(String::new()))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{r}");
    assert!(r["error"].as_str().unwrap().contains("empty"), "{r}");
    let (s, _) = call(&ws.app, raw(Method::POST, "/api/feedback", Some("{not json".into()))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let big = json!({"job_id": job, "kind": "save", "pad": "x".repeat(8 * 1024)}).to_string();
    let (s, _) = call(&ws.app, raw(Method::POST, "/api/feedback", Some(big))).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(learning(&ws).await["total"], 0, "nothing stored");
}

#[tokio::test]
async fn undo_deletes_the_event_and_a_second_undo_is_not_found() {
    let ws = workspace();
    let v = search(&ws).await;
    let job = ids(&v, "results")[0].clone();
    let (_, r) = post_feedback(&ws, json!({"job_id": job, "kind": "dismiss"})).await;
    let id = r["id"].as_i64().unwrap();
    let (s, _) = call(&ws.app, req(Method::DELETE, &format!("/api/feedback/{id}"), None)).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, _) = call(&ws.app, req(Method::DELETE, &format!("/api/feedback/{id}"), None)).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = call(&ws.app, req(Method::DELETE, "/api/feedback/abc", None)).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(learning(&ws).await["total"], 0);
}

#[tokio::test]
async fn dismissed_jobs_leave_later_results_and_come_back_after_undo() {
    let ws = workspace();
    let v = search(&ws).await;
    let all = ids(&v, "results");
    let gone = all[1].clone();
    let (_, r) = post_feedback(&ws, json!({"job_id": gone, "kind": "dismiss"})).await;
    let fid = r["id"].as_i64().unwrap();

    let v = search(&ws).await;
    assert!(!ids(&v, "results").contains(&gone), "dismissed listings are hidden from results");
    assert_eq!(ids(&v, "dismissed"), vec![gone.clone()], "and listed separately for Show dismissed");
    assert_eq!(v["feedback"][&gone]["dismiss"], fid);
    assert_eq!(ids(&v, "results").len(), all.len() - 1);

    call(&ws.app, req(Method::DELETE, &format!("/api/feedback/{fid}"), None)).await;
    let v = search(&ws).await;
    assert_eq!(ids(&v, "results"), all, "undo restores it in its place");
    assert!(v["dismissed"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn save_adds_to_the_saved_list_and_undoing_it_removes_it() {
    let ws = workspace();
    let v = search(&ws).await;
    let top = v["results"][0].clone();
    let job = top["id"].as_str().unwrap().to_string();
    let (s, r) = post_feedback(&ws, json!({"job_id": job, "kind": "save"})).await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    let fid = r["id"].as_i64().unwrap();
    let (_, sl) = call(&ws.app, req(Method::GET, "/api/jobs/shortlist", None)).await;
    let items = sl["items"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["id"], job.as_str());
    assert_eq!(items[0]["title"], top["title"]);
    assert_eq!(items[0]["url"], top["url"]);
    assert!(items[0].get("explanation").is_none(), "the saved list never keeps an explanation");
    // The next search shows it as saved.
    let v = search(&ws).await;
    assert_eq!(v["feedback"][&job]["save"], fid);

    let (s, _) = call(&ws.app, req(Method::DELETE, &format!("/api/feedback/{fid}"), None)).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (_, sl) = call(&ws.app, req(Method::GET, "/api/jobs/shortlist", None)).await;
    assert!(sl["items"].as_array().unwrap().is_empty(), "unsaving removes it from the saved list");
}

#[tokio::test]
async fn removing_a_saved_listing_from_the_list_unsaves_it() {
    let ws = workspace();
    let v = search(&ws).await;
    let job = ids(&v, "results")[0].clone();
    post_feedback(&ws, json!({"job_id": job, "kind": "save"})).await;
    let (s, _) = call(&ws.app, req(Method::DELETE, &format!("/api/jobs/shortlist/{job}"), None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(learning(&ws).await["total"], 0);
    let v = search(&ws).await;
    assert!(v["feedback"].get(&job).is_none(), "{}", v["feedback"]);
}

#[tokio::test]
async fn feedback_list_holds_ids_kinds_and_times_only() {
    let ws = workspace();
    let v = search(&ws).await;
    let job = ids(&v, "results")[0].clone();
    post_feedback(&ws, json!({"job_id": job, "kind": "save"})).await;
    let (s, list) = call(&ws.app, req(Method::GET, "/api/feedback", None)).await;
    assert_eq!(s, StatusCode::OK, "{list}");
    let e = &list["events"][0];
    let mut keys: Vec<&str> = e.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort();
    assert_eq!(keys, vec!["app_id", "at_ms", "has_features", "id", "job_id", "kind"], "no listing text or feature values in the list");
}

async fn wait_build(ws: &Ws, body: Value) -> String {
    let (s, v) = call(&ws.app, req(Method::POST, "/api/runs", Some(body))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let id = v["run_id"].as_str().unwrap().to_string();
    for _ in 0..500 {
        let (_, r) = call(&ws.app, req(Method::GET, &format!("/api/runs/{id}"), None)).await;
        if r["status"] == "done" {
            return r["app_id"].as_str().unwrap().to_string();
        }
        assert_ne!(r["status"], "failed", "{r}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("build never finished")
}

#[tokio::test]
async fn building_from_a_result_and_moving_its_status_record_events() {
    let ws = workspace();
    let v = search(&ws).await;
    let l = v["results"][0].clone();
    let job = l["id"].as_str().unwrap().to_string();
    let jd = "Senior React engineer. TypeScript, Next.js, testing with Playwright. ".repeat(3);
    let app = wait_build(&ws, json!({"jd": jd, "job": "Nova React", "source_url": l["url"], "source_title": l["title"], "source_company": l["company"]})).await;
    let (s, _) = call(&ws.app, req(Method::PATCH, &format!("/api/applications/{app}"), Some(json!({"status": "applied"})))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, list) = call(&ws.app, req(Method::GET, "/api/feedback", None)).await;
    let ev = list["events"].as_array().unwrap();
    let kinds: Vec<&str> = ev.iter().map(|e| e["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, vec!["build", "apply"]);
    assert!(ev.iter().all(|e| e["job_id"] == job.as_str() && e["app_id"] == app.as_str() && e["has_features"] == true), "{list}");

    // A pasted JD with no listing: a Build event without features.
    let other = wait_build(&ws, json!({"jd": jd, "job": "Pasted Role"})).await;
    let (_, list) = call(&ws.app, req(Method::GET, "/api/feedback", None)).await;
    let last = list["events"].as_array().unwrap().last().unwrap().clone();
    assert_eq!((last["kind"].as_str(), last["app_id"].as_str(), last["has_features"].as_bool()), (Some("build"), Some(other.as_str()), Some(false)));
    assert!(last["job_id"].is_null());
    let st = learning(&ws).await;
    assert_eq!((st["total"].as_u64(), st["labelled"].as_u64(), st["without_features"].as_u64()), (Some(3), Some(2), Some(1)));

    // Dismissing never removes a tracker record or a built resume.
    post_feedback(&ws, json!({"job_id": job, "kind": "dismiss"})).await;
    let (s, _) = call(&ws.app, req(Method::GET, &format!("/api/applications/{app}"), None)).await;
    assert_eq!(s, StatusCode::OK);
}

#[tokio::test]
async fn feedback_with_a_known_application_is_linked_to_it() {
    let ws = workspace();
    let v = search(&ws).await;
    let job = ids(&v, "results")[0].clone();
    let app = wait_build(&ws, json!({"jd": "React TypeScript engineer ".repeat(5), "job": "Linked App"})).await;
    let (s, r) = post_feedback(&ws, json!({"job_id": job, "kind": "interview", "app_id": app})).await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    let (_, list) = call(&ws.app, req(Method::GET, "/api/feedback", None)).await;
    let e = list["events"].as_array().unwrap().iter().find(|e| e["kind"] == "interview").unwrap().clone();
    assert_eq!(e["app_id"], app.as_str());
}

#[tokio::test]
async fn dismissing_a_saved_listing_replaces_its_save_and_takes_it_off_the_saved_list() {
    let ws = workspace();
    let v = search(&ws).await;
    let job = ids(&v, "results")[0].clone();
    let (_, saved) = post_feedback(&ws, json!({"job_id": job, "kind": "save"})).await;
    let save_id = saved["id"].as_i64().unwrap();
    assert_eq!(saved["removed"], json!([]));

    let (s, r) = post_feedback(&ws, json!({"job_id": job, "kind": "dismiss"})).await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    assert_eq!(r["removed"], json!([{"id": save_id, "kind": "save"}]), "the client learns which pressed state to clear");
    let st = learning(&ws).await;
    assert_eq!((st["labelled"].clone(), st["positives"].clone(), st["negatives"].clone()), (json!(1), json!(0), json!(1)), "{st}");
    let (_, sl) = call(&ws.app, req(Method::GET, "/api/jobs/shortlist", None)).await;
    assert!(sl["items"].as_array().unwrap().is_empty(), "a dismissed listing is not saved: {sl}");
    let v = search(&ws).await;
    assert_eq!(v["feedback"][&job], json!({"dismiss": r["id"]}), "{}", v["feedback"]);
}

#[tokio::test]
async fn saving_a_dismissed_listing_replaces_its_dismiss_and_brings_it_back() {
    let ws = workspace();
    let v = search(&ws).await;
    let all = ids(&v, "results");
    let job = all[1].clone();
    let (_, d) = post_feedback(&ws, json!({"job_id": job, "kind": "dismiss"})).await;
    let (s, r) = post_feedback(&ws, json!({"job_id": job, "kind": "save"})).await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    assert_eq!(r["removed"], json!([{"id": d["id"], "kind": "dismiss"}]));
    let st = learning(&ws).await;
    assert_eq!((st["labelled"].clone(), st["positives"].clone(), st["negatives"].clone()), (json!(1), json!(1), json!(0)), "{st}");
    let (_, sl) = call(&ws.app, req(Method::GET, "/api/jobs/shortlist", None)).await;
    assert_eq!(ids(&sl, "items"), vec![job.clone()]);
    let v = search(&ws).await;
    assert_eq!(ids(&v, "results"), all, "back in the results");
    assert!(v["dismissed"].as_array().unwrap().is_empty());
}

/// A listing saved the pre-T1 way (POST /api/jobs/shortlist): on the saved list, no Save event.
async fn legacy_save(ws: &Ws, listing: &Value) {
    let (s, r) = call(&ws.app, req(Method::POST, "/api/jobs/shortlist", Some(json!({"listing": listing})))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
}

async fn saved_ids(ws: &Ws) -> Vec<String> {
    let (_, sl) = call(&ws.app, req(Method::GET, "/api/jobs/shortlist", None)).await;
    ids(&sl, "items")
}

#[tokio::test]
async fn dismissing_a_listing_saved_without_a_save_event_reports_it_left_saved_and_undo_can_bring_it_back() {
    let ws = workspace();
    let v = search(&ws).await;
    let listing = v["results"][0].clone();
    let job = listing["id"].as_str().unwrap().to_string();
    legacy_save(&ws, &listing).await;
    assert_eq!(saved_ids(&ws).await, vec![job.clone()]);

    let (s, r) = post_feedback(&ws, json!({"job_id": job, "kind": "dismiss"})).await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    assert_eq!(r["removed"], json!([]), "no Save event was replaced");
    assert_eq!(r["unsaved"], json!(true), "the client must learn the listing left Saved: {r}");
    assert!(saved_ids(&ws).await.is_empty(), "a dismissed listing is not saved");

    // Undo as the HUD does it when the listing left Saved: take the Dismiss back, then Save again.
    let (s, _) = call(&ws.app, req(Method::DELETE, &format!("/api/feedback/{}", r["id"]), None)).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, r) = post_feedback(&ws, json!({"job_id": job, "kind": "save"})).await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    assert_eq!(saved_ids(&ws).await, vec![job.clone()], "Undo brings it back to Saved");
}

#[tokio::test]
async fn dismiss_reports_unsaved_only_when_the_listing_left_the_saved_list() {
    let ws = workspace();
    let v = search(&ws).await;
    let all = ids(&v, "results");
    let (_, r) = post_feedback(&ws, json!({"job_id": all[0], "kind": "dismiss"})).await;
    assert_eq!(r["unsaved"], json!(false), "it was never saved: {r}");
    post_feedback(&ws, json!({"job_id": all[1], "kind": "save"})).await;
    let (_, r) = post_feedback(&ws, json!({"job_id": all[1], "kind": "dismiss"})).await;
    assert_eq!(r["unsaved"], json!(true), "{r}");
    let (_, r) = post_feedback(&ws, json!({"job_id": all[1], "kind": "save"})).await;
    assert_eq!(r["unsaved"], json!(false), "a Save never unsaves: {r}");
}

#[tokio::test]
async fn a_search_shows_a_listing_saved_without_a_save_event_as_saved() {
    let ws = workspace();
    let v = search(&ws).await;
    let listing = v["results"][0].clone();
    let job = listing["id"].as_str().unwrap().to_string();
    legacy_save(&ws, &listing).await;
    let v = search(&ws).await;
    let save = &v["feedback"][&job]["save"];
    assert!(save.as_i64().is_some(), "on the saved list means saved: {}", v["feedback"]);
    // That Save is a real event: undoing it unsaves the listing, and a Dismiss replaces it.
    let (_, r) = post_feedback(&ws, json!({"job_id": job, "kind": "dismiss"})).await;
    assert_eq!(r["removed"], json!([{"id": save, "kind": "save"}]), "{r}");
    assert!(saved_ids(&ws).await.is_empty());
}
