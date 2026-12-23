//! missions-filter (D15): `POST /api/test/missions` copies one built mission into many fictional ones
//! for the E2E scale test. It exists only when the server runs with `RESUME_TEST_SEED=1`
//! (`resume::server::TEST_SEED`). Every company here is FICTIONAL.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::{Output, Report, TailorOpts};
use resume::server::{router, AppConfig, AppState};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn state(root: &std::path::Path) -> AppState {
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::copy(fixtures().join("apply/profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), data.join("lexicon.txt")).unwrap();
    let out_dir = root.join("output");
    let out_b = out_dir.clone();
    let builder: resume::server::Builder = Arc::new(move |_jd: &str, opts: &TailorOpts, _log: &mut dyn FnMut(String)| {
        let stem = format!("Jordan-{}-Resume", resume::engine::slugify(&opts.job));
        std::fs::create_dir_all(&out_b)?;
        let pdf = out_b.join(format!("{stem}.pdf"));
        std::fs::write(&pdf, b"%PDF-1.4 fake")?;
        let tex = out_b.join(format!("{stem}.tex"));
        std::fs::write(&tex, "x")?;
        let report_txt = out_b.join(format!("{stem}.ats.txt"));
        std::fs::write(&report_txt, "r")?;
        Ok(Output { stem, pdf, tex, report_txt, report: Report { match_pct: 80.0, ..Default::default() } })
    });
    AppState::new(AppConfig {
        store: resume::store::import::open_data_dir(&data).unwrap().store,
        jobs_dir: root.join("jobs"),
        out_dir,
        builder,
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    })
    .unwrap()
}

async fn call(app: &Router, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:7878");
    let body = match body {
        Some(v) => {
            b = b.header(header::CONTENT_TYPE, "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    let res = app.clone().oneshot(b.body(body).unwrap()).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

#[tokio::test]
async fn the_seed_route_copies_a_built_mission_only_in_test_mode() {
    let dir = tempfile::tempdir().unwrap();
    let st = state(dir.path());
    let seed = json!({ "from": "x", "missions": [] });

    // Off by default: the route does not exist.
    let app = router(st.clone());
    let (s, _) = call(&app, Method::POST, "/api/test/missions", Some(seed)).await;
    // No API route: only the HUD's GET catch-all, so a POST is refused.
    assert!(matches!(s, StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED), "{s}");

    resume::server::TEST_SEED.store(true, Ordering::SeqCst);
    let app = router(st.clone());
    let (s, r) = call(&app, Method::POST, "/api/runs", Some(json!({ "jd": "Frontend engineer wanted at Demo Labs. TypeScript, React.", "job": "Demo Labs Frontend" }))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{r}");
    let mut from = String::new();
    for _ in 0..400 {
        let (_, apps) = call(&app, Method::GET, "/api/applications", None).await;
        if let Some(a) = apps.as_array().unwrap().first() {
            from = a["id"].as_str().unwrap().to_string();
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(!from.is_empty(), "the build never finished");

    let body = json!({ "from": from, "missions": [
        { "id": "seed-001", "job": "Frontend Engineer · Acme Widgets", "company": "Acme Widgets", "title": "Frontend Engineer", "status": "interview", "match_pct": 71.5, "age_days": 3 },
        { "id": "seed-002", "job": "Platform Engineer · Globex", "company": "Globex", "status": "archived", "match_pct": 40, "age_days": 30 },
    ] });
    let (s, r) = call(&app, Method::POST, "/api/test/missions", Some(body)).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["added"], 2);
    let (_, a) = call(&app, Method::GET, "/api/applications/seed-001", None).await;
    assert_eq!(a["job"], "Frontend Engineer · Acme Widgets");
    assert_eq!(a["status"], "interview");
    assert_eq!(a["report"]["match_pct"], 71.5);
    assert_eq!(a["report"]["source"]["company"], "Acme Widgets");
    assert_eq!(a["report"]["source"]["title"], "Frontend Engineer");
    // The stage was reached `age_days` ago (a status event), and the copy keeps the template's PDF.
    let ev = a["events"].as_array().unwrap();
    assert!(ev.iter().any(|e| e["kind"] == "status" && e["detail"].as_str().unwrap().ends_with("-> interview")), "{a}");
    let (_, tpl) = call(&app, Method::GET, &format!("/api/applications/{from}"), None).await;
    assert_eq!(a["pdf"], tpl["pdf"]);
    let (_, apps) = call(&app, Method::GET, "/api/applications", None).await;
    assert_eq!(apps.as_array().unwrap().len(), 3);

    // Bad input is refused whole.
    for bad in [
        json!({ "from": "nope", "missions": [{ "id": "seed-003", "job": "X", "status": "applied", "match_pct": 1, "age_days": 1 }] }),
        json!({ "from": from, "missions": [{ "id": "Bad Id", "job": "X", "status": "applied", "match_pct": 1, "age_days": 1 }] }),
        json!({ "from": from, "missions": [{ "id": "seed-004", "job": "X", "status": "hired", "match_pct": 1, "age_days": 1 }] }),
    ] {
        let (s, _) = call(&app, Method::POST, "/api/test/missions", Some(bad)).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
    }
    let (_, apps) = call(&app, Method::GET, "/api/applications", None).await;
    assert_eq!(apps.as_array().unwrap().len(), 3);
}
