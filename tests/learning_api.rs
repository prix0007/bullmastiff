//! Phase 3 T2: the learning status, retrain and "Use learned ranking" API, and Jobs searches
//! ranked by the weights in use.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::{Output, Paths, Report, TailorOpts};
use resume::fetch::Sources;
use resume::jobsearch::Endpoints;
use resume::server::{router, AppConfig, AppState, JobSearchConfig};
use resume::learning::feedback::FeedbackKind;
use resume::store::jobs::NewFeedback;
use resume::store::SharedStore;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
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
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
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

async fn learning(ws: &Ws) -> Value {
    let (s, v) = call(&ws.app, req(Method::GET, "/api/learning/status", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

// ---------------------------------------------------------------- seeded feedback

struct Lcg(u64);
impl Lcg {
    fn unit(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
}

/// `n` labelled events (Save or Dismiss, no job link) whose label follows a taste the hand
/// weights cannot see (recent listings with short descriptions), so the gate passes at 60.
fn seed(ws: &Ws, n: usize) {
    let mut r = Lcg(8);
    ws.store
        .with(|s| {
            for i in 0..n {
                let x: Vec<f64> = (0..8).map(|_| (r.unit() * 100.0).round() / 100.0).collect();
                let positive = 3.0 * x[5] - 3.0 * x[7] - 2.0 * x[0] > 0.0;
                let features = Value::Object(resume::learning::feedback::FEATURES.iter().zip(&x).map(|(k, v)| (k.to_string(), json!(v))).collect());
                let kind = if positive { FeedbackKind::Save } else { FeedbackKind::Dismiss };
                s.jobs().record_feedback(&NewFeedback { job_id: None, app_id: Some(format!("seed-{i}")), kind, features, at_ms: 1_000 * (i as u64 + 1) })?;
            }
            Ok(())
        })
        .unwrap();
}

async fn retrain(ws: &Ws) -> (StatusCode, Value) {
    call(&ws.app, req(Method::POST, "/api/learning/retrain", None)).await
}

async fn set_use(ws: &Ws, body: Option<String>) -> (StatusCode, Value) {
    call(&ws.app, raw(Method::PUT, "/api/learning/settings", body)).await
}

#[tokio::test]
async fn status_before_any_retrain_uses_the_hand_weights() {
    let ws = workspace();
    let v = learning(&ws).await;
    assert_eq!(v["labelled"], 0);
    assert_eq!(v["min_events"], 30);
    assert_eq!(v["min_gain"], 0.03);
    assert_eq!(v["use_learned"], true, "on by default");
    assert_eq!(v["in_use"], "hand");
    assert_eq!(v["decision"], Value::Null);
}

#[tokio::test]
async fn retrain_with_too_few_events_keeps_the_hand_weights_and_says_why() {
    let ws = workspace();
    seed(&ws, 12);
    let (s, v) = retrain(&ws).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["labelled"], 12);
    assert_eq!(v["in_use"], "hand");
    let d = &v["decision"];
    assert_eq!(d["used"], false);
    assert_eq!(d["refusal"], "too_few");
    assert!(d["reason"].as_str().unwrap().contains("18 more events needed"), "{d}");
    assert!(d["trained_ms"].as_u64().unwrap() > 0);
    assert_eq!(learning(&ws).await["decision"], *d, "the decision is stored");
}

#[tokio::test]
async fn retrain_that_passes_the_gate_ranks_the_next_search_with_the_learned_model() {
    let ws = workspace();
    let before = search(&ws).await;
    assert_eq!(before["ranking"], "hand");
    assert!(before["results"].as_array().unwrap().iter().all(|l| l["explanation"]["ranking"] == "hand"));

    seed(&ws, 60);
    let (s, v) = retrain(&ws).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let d = &v["decision"];
    assert_eq!(d["used"], true, "{d}");
    assert_eq!(d["n_events"], 60);
    assert_eq!((d["n_train"].as_u64(), d["n_held"].as_u64()), (Some(42), Some(18)));
    let (l, h) = (d["auc_learned"].as_f64().unwrap(), d["auc_hand"].as_f64().unwrap());
    assert!(l - h >= 0.03, "{d}");
    assert!(d["reason"].as_str().unwrap().starts_with("Learned ranking in use"), "{d}");
    assert_eq!(d["model"]["weights"].as_array().unwrap().len(), 8);
    assert_eq!(v["in_use"], "learned");

    let after = search(&ws).await;
    assert_eq!(after["ranking"], "learned");
    let results = after["results"].as_array().unwrap();
    assert_eq!(ids(&after, "results").len(), ids(&before, "results").len(), "the same listings pass stage 1");
    for l in results {
        assert_eq!(l["explanation"]["ranking"], "learned");
        let fit = l["fit"].as_f64().unwrap();
        assert!((0.0..=100.0).contains(&fit));
    }
    assert_eq!(after["filtered"].as_array().map(Vec::len), before["filtered"].as_array().map(Vec::len));
}

#[tokio::test]
async fn use_learned_ranking_off_forces_the_hand_weights_and_is_remembered() {
    let ws = workspace();
    seed(&ws, 60);
    assert_eq!(retrain(&ws).await.1["in_use"], "learned");
    let (s, v) = set_use(&ws, Some(json!({"use_learned": false}).to_string())).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["use_learned"], false);
    assert_eq!(v["in_use"], "hand");
    assert_eq!(v["decision"]["used"], true, "the gate's decision is unchanged; only the switch is off");
    assert_eq!(search(&ws).await["ranking"], "hand");
    assert_eq!(learning(&ws).await["use_learned"], false);
    let (s, v) = set_use(&ws, Some(json!({"use_learned": true}).to_string())).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["in_use"], "learned");
}

#[tokio::test]
async fn learning_settings_are_validated() {
    let ws = workspace();
    let cases: Vec<(Option<String>, StatusCode, &str)> = vec![
        (None, StatusCode::BAD_REQUEST, "body"),
        (Some("   ".into()), StatusCode::BAD_REQUEST, "body"),
        (Some("not json".into()), StatusCode::BAD_REQUEST, "body"),
        (Some("[]".into()), StatusCode::BAD_REQUEST, "body"),
        (Some(json!({}).to_string()), StatusCode::BAD_REQUEST, "use_learned"),
        (Some(json!({"use_learned": "yes"}).to_string()), StatusCode::BAD_REQUEST, "use_learned"),
        (Some(json!({"use_learned": true, "min_gain": 0.0}).to_string()), StatusCode::BAD_REQUEST, "min_gain"),
    ];
    for (body, code, field) in cases {
        let (s, v) = set_use(&ws, body.clone()).await;
        assert_eq!(s, code, "{body:?}: {v}");
        assert_eq!(v["field"], field, "{body:?}: {v}");
    }
    let big = format!("{{\"use_learned\": true, \"x\": \"{}\"}}", "a".repeat(8 * 1024));
    let (s, _) = set_use(&ws, Some(big)).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(learning(&ws).await["use_learned"], true, "nothing was changed");
}

#[tokio::test]
async fn retrain_skips_rejects_and_events_without_a_snapshot() {
    let ws = workspace();
    seed(&ws, 20);
    ws.store
        .with(|s| {
            s.jobs().record_feedback(&NewFeedback { job_id: None, app_id: Some("r".into()), kind: FeedbackKind::Reject, features: json!({}), at_ms: 1 })?;
            s.jobs().record_feedback(&NewFeedback { job_id: None, app_id: Some("b".into()), kind: FeedbackKind::Build, features: json!({}), at_ms: 2 })?;
            Ok(())
        })
        .unwrap();
    let (_, v) = retrain(&ws).await;
    assert_eq!(v["decision"]["n_events"], 20);
    assert_eq!(v["labelled"], 20);
}
