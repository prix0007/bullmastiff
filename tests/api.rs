//! HTTP API for the HUD, driven in-process with a fake builder (no LaTeX needed).

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::{Keyword, Output, Report, TailorOpts};
use resume::server::{router, AppConfig, AppState};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tower::ServiceExt;

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    root: std::path::PathBuf,
}

fn fake_report(match_pct: f64) -> Report {
    Report {
        match_pct,
        claim_pct: 100.0,
        verified_pct: Some(match_pct),
        headline: "Software Engineer".into(),
        total_terms: 2,
        matched: vec![Keyword { term: "React".into(), surface: "React".into(), count: 2, weight: 2.0 }],
        gaps: vec![Keyword { term: "Kubernetes".into(), surface: "Kubernetes".into(), count: 1, weight: 1.0 }],
        pages: 2,
        ..Default::default()
    }
}

static RELEASE_SLOW: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn workspace() -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let out_dir = root.join("output");
    let out_for_builder = out_dir.clone();
    let builder: resume::server::Builder = Arc::new(move |_jd: &str, opts: &TailorOpts, log: &mut dyn FnMut(String)| {
        let _jd = _jd.to_string();
        if opts.job.contains("FAIL") || _jd.contains("FAILJD") {
            anyhow::bail!("LaTeX compilation failed: boom");
        }
        if opts.job.contains("PANIC") {
            panic!("builder exploded");
        }
        while opts.job.to_ascii_uppercase().contains("HOLD") && !RELEASE_SLOW_CASE.load(std::sync::atomic::Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(5));
        }
        for (prefix, flag) in [("BUSY", &RELEASE_BUSY), ("QUEUE", &RELEASE_QUEUE), ("LIMIT", &RELEASE_LIMIT), ("FULL", &RELEASE_FULL)] {
            while opts.job.starts_with(prefix) && !flag.load(std::sync::atomic::Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        while opts.job.contains("SLOW") && !RELEASE_SLOW.load(std::sync::atomic::Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(5));
        }
        log("Scanned JD: 2 keywords recognised".into());
        log("Compiling LaTeX (pass 1)...".into());
        let stem = format!("Jordan-{}-Resume", resume::engine::slugify(&opts.job));
        std::fs::create_dir_all(&out_for_builder)?;
        let pdf = out_for_builder.join(format!("{stem}.pdf"));
        std::fs::write(&pdf, b"%PDF-1.4 fake")?;
        let tex = out_for_builder.join(format!("{stem}.tex"));
        std::fs::write(&tex, "\\documentclass{article}")?;
        let report_txt = out_for_builder.join(format!("{stem}.ats.txt"));
        std::fs::write(&report_txt, "report")?;
        Ok(Output { stem, pdf, tex, report_txt, report: fake_report(80.0) })
    });
    let analyzer: resume::server::Analyzer = Arc::new(|jd: &str| {
        let mut r = fake_report(50.0);
        r.total_terms = jd.split_whitespace().count();
        Ok(r)
    });
    let fetcher: resume::server::Fetcher = Arc::new(|url: &str, log: &mut dyn FnMut(String)| {
        if url.contains("fail") {
            anyhow::bail!("Could not extract a usable job description from this link. Paste the JD text instead.");
        }
        log("Fetching the page ...".into());
        let posting = resume::fetch::JobPosting {
            title: Some("Senior Frontend Engineer".into()),
            company: Some("Nova Labs".into()),
            text: "Nova Labs wants React and TypeScript. Responsibilities: build things. Requirements: Next.js.".into(),
            url: url.to_string(),
            strategy: resume::fetch::Strategy::JsonLd,
        };
        let quality = resume::evals::Quality { score: 0.91, pass: true, checks: vec![] };
        Ok((posting, quality))
    });
    let cfg = AppConfig {
        store: resume::store::import::open_data_dir(&root.join("data")).unwrap().store,
        jobs_dir: root.join("jobs"),
        out_dir,
        builder,
        analyzer,
        fetcher,
    };
    let app = router(AppState::new(cfg).unwrap());
    Ws { _dir: dir, app, root }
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

async fn send(app: &Router, r: Request<Body>) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let res = app.clone().oneshot(r).await.unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let bytes = res.into_body().collect().await.unwrap().to_bytes().to_vec();
    (status, headers, bytes)
}

async fn json_of(app: &Router, r: Request<Body>) -> (StatusCode, Value) {
    let (s, _, b) = send(app, r).await;
    (s, serde_json::from_slice(&b).unwrap_or(Value::Null))
}

async fn run_to_end(app: &Router, job: &str) -> Value {
    run_jd_to_end(app, job, "React engineer wanted").await
}

async fn run_jd_to_end(app: &Router, job: &str, jd: &str) -> Value {
    let (s, v) = json_of(app, req(Method::POST, "/api/runs", Some(json!({"jd": jd, "job": job})))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let id = v["run_id"].as_str().unwrap().to_string();
    for _ in 0..200 {
        let (s, v) = json_of(app, req(Method::GET, &format!("/api/runs/{id}"), None)).await;
        assert_eq!(s, StatusCode::OK);
        if v["status"] != "running" && v["status"] != "queued" {
            return v;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("run never finished");
}

#[tokio::test]
async fn serves_the_hud_page_with_security_headers() {
    let ws = workspace();
    let (s, h, b) = send(&ws.app, req(Method::GET, "/", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert!(h[header::CONTENT_TYPE].to_str().unwrap().starts_with("text/html"));
    assert!(String::from_utf8_lossy(&b).contains("<title>"));
    assert!(h.contains_key(header::CONTENT_SECURITY_POLICY));
    assert_eq!(h["x-content-type-options"], "nosniff");
}

#[tokio::test]
async fn analyze_returns_a_report_and_rejects_bad_input() {
    let ws = workspace();
    let (s, v) = json_of(&ws.app, req(Method::POST, "/api/analyze", Some(json!({"jd": "React TypeScript"})))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["total_terms"], 2);
    let (s, _) = json_of(&ws.app, req(Method::POST, "/api/analyze", Some(json!({"jd": "   "})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let huge = "x".repeat(300_000);
    let (s, _, _) = send(&ws.app, req(Method::POST, "/api/analyze", Some(json!({ "jd": huge })))).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn a_run_streams_its_log_and_creates_an_application() {
    let ws = workspace();
    let v = run_to_end(&ws.app, "Nova Labs Analytics Engineer").await;
    assert_eq!(v["status"], "done", "{v}");
    assert_eq!(v["app_id"], "nova-labs-analytics-engineer");
    let log: Vec<String> = serde_json::from_value(v["log"].clone()).unwrap();
    assert!(log.iter().any(|l| l.contains("Compiling LaTeX")));
    // The JD is saved for later rebuilds.
    assert!(ws.root.join("jobs/Nova-Labs-Analytics-Engineer.txt").exists());

    let (s, apps) = json_of(&ws.app, req(Method::GET, "/api/applications", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(apps.as_array().unwrap().len(), 1);
    assert_eq!(apps[0]["report"]["match_pct"], 80.0);
}

#[tokio::test]
async fn a_failed_run_reports_the_error() {
    let ws = workspace();
    let v = run_to_end(&ws.app, "FAIL Co").await;
    assert_eq!(v["status"], "failed");
    assert!(v["error"].as_str().unwrap().contains("boom"));
    let (_, apps) = json_of(&ws.app, req(Method::GET, "/api/applications", None)).await;
    assert!(apps.as_array().unwrap().is_empty());
}

#[tokio::test]
async fn run_input_is_validated() {
    let ws = workspace();
    for body in [json!({"jd": "React", "job": "  !!! "}), json!({"jd": "", "job": "Acme"}), json!({"jd": "React", "job": "A".repeat(200)})] {
        let (s, _) = json_of(&ws.app, req(Method::POST, "/api/runs", Some(body.clone()))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}");
    }
    let (s, _) = json_of(&ws.app, req(Method::GET, "/api/runs/does-not-exist", None)).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn status_and_notes_can_be_updated() {
    let ws = workspace();
    run_to_end(&ws.app, "Acme Frontend").await;
    let (s, v) = json_of(
        &ws.app,
        req(Method::PATCH, "/api/applications/acme-frontend", Some(json!({"status": "applied", "notes": "via referral"}))),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "applied");
    assert_eq!(v["notes"], "via referral");
    let (s, _) = json_of(&ws.app, req(Method::PATCH, "/api/applications/acme-frontend", Some(json!({"status": "hired!!"})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = json_of(&ws.app, req(Method::PATCH, "/api/applications/nope", Some(json!({"status": "applied"})))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn pdf_preview_is_inline_and_download_is_counted() {
    let ws = workspace();
    run_to_end(&ws.app, "Acme Frontend").await;

    let (s, h, b) = send(&ws.app, req(Method::GET, "/pdf/acme-frontend", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(h[header::CONTENT_TYPE], "application/pdf");
    assert!(h[header::CONTENT_DISPOSITION].to_str().unwrap().starts_with("inline"));
    assert_eq!(b, b"%PDF-1.4 fake");

    for _ in 0..2 {
        let (s, h, _) = send(&ws.app, req(Method::GET, "/download/acme-frontend", None)).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(
            h[header::CONTENT_DISPOSITION],
            "attachment; filename=\"Jordan-Acme-Frontend-Resume.pdf\""
        );
    }
    let (_, app) = json_of(&ws.app, req(Method::GET, "/api/applications/acme-frontend", None)).await;
    assert_eq!(app["downloads"], 2);
    let (_, stats) = json_of(&ws.app, req(Method::GET, "/api/stats", None)).await;
    assert_eq!(stats["downloads"], 2);
    assert_eq!(stats["total"], 1);
    assert_eq!(stats["top_gaps"][0][0], "Kubernetes");
}

#[tokio::test]
async fn delete_removes_the_application() {
    let ws = workspace();
    run_to_end(&ws.app, "Acme Frontend").await;
    let (s, _, _) = send(&ws.app, req(Method::DELETE, "/api/applications/acme-frontend", None)).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, _, _) = send(&ws.app, req(Method::GET, "/pdf/acme-frontend", None)).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

// ------------------------------------------------------------------ security

#[tokio::test]
async fn foreign_host_header_is_rejected() {
    let ws = workspace();
    let r = Request::builder().uri("/api/stats").header(header::HOST, "evil.example:7878").body(Body::empty()).unwrap();
    let (s, _, _) = send(&ws.app, r).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "DNS-rebinding guard");
    for ok in ["localhost:7878", "127.0.0.1", "[::1]:7878"] {
        let r = Request::builder().uri("/api/stats").header(header::HOST, ok).body(Body::empty()).unwrap();
        assert_eq!(send(&ws.app, r).await.0, StatusCode::OK, "{ok}");
    }
}

#[tokio::test]
async fn cross_origin_writes_are_rejected() {
    let ws = workspace();
    let r = Request::builder()
        .method(Method::POST)
        .uri("/api/runs")
        .header(header::HOST, "127.0.0.1:7878")
        .header(header::ORIGIN, "https://evil.example")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"jd": "React", "job": "Acme"}).to_string()))
        .unwrap();
    assert_eq!(send(&ws.app, r).await.0, StatusCode::FORBIDDEN, "CSRF guard");
    let r = Request::builder()
        .method(Method::DELETE)
        .uri("/api/applications/x")
        .header(header::HOST, "127.0.0.1:7878")
        .header("sec-fetch-site", "cross-site")
        .body(Body::empty())
        .unwrap();
    assert_eq!(send(&ws.app, r).await.0, StatusCode::FORBIDDEN);
    // Same-origin requests from the HUD itself are fine.
    let r = Request::builder()
        .method(Method::POST)
        .uri("/api/analyze")
        .header(header::HOST, "127.0.0.1:7878")
        .header(header::ORIGIN, "http://127.0.0.1:7878")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"jd": "React"}).to_string()))
        .unwrap();
    assert_eq!(send(&ws.app, r).await.0, StatusCode::OK);
}

#[tokio::test]
async fn traversal_ids_never_reach_the_filesystem() {
    let ws = workspace();
    for uri in ["/pdf/..%2F..%2Fetc%2Fpasswd", "/download/..", "/pdf/A", "/api/applications/a.b"] {
        let (s, _, _) = send(&ws.app, req(Method::GET, uri, None)).await;
        assert!(s == StatusCode::BAD_REQUEST || s == StatusCode::NOT_FOUND, "{uri} -> {s}");
    }
}

#[tokio::test]
async fn files_outside_the_output_dir_are_never_served() {
    let ws = workspace();
    run_to_end(&ws.app, "Acme Frontend").await;
    // Tamper with the stored record so it points outside output/.
    let store = resume::store::import::open_data_dir(&ws.root.join("data")).unwrap().store;
    let secret = ws.root.join("secret.pdf");
    std::fs::write(&secret, "secret").unwrap();
    store
        .with(|s| {
            let mut a = s.applications().get("acme-frontend")?.unwrap();
            a.pdf = secret.clone();
            s.applications().upsert(&a)
        })
        .unwrap();
    let app = router(
        AppState::new(AppConfig {
            store,
            jobs_dir: ws.root.join("jobs"),
            out_dir: ws.root.join("output"),
            builder: Arc::new(|_: &str, _: &TailorOpts, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
            analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
            fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
        })
        .unwrap(),
    );
    let (s, _, b) = send(&app, req(Method::GET, "/pdf/acme-frontend", None)).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_ne!(b, b"secret");
}

#[tokio::test]
async fn concurrent_runs_of_the_same_job_conflict() {
    let ws = workspace();
    let body = json!({"jd": "React", "job": "SLOW Co"});
    let (s, first) = json_of(&ws.app, req(Method::POST, "/api/runs", Some(body.clone()))).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let (s, _) = json_of(&ws.app, req(Method::POST, "/api/runs", Some(body.clone()))).await;
    assert_eq!(s, StatusCode::CONFLICT, "same job already building");
    RELEASE_SLOW.store(true, std::sync::atomic::Ordering::SeqCst);
    let id = first["run_id"].as_str().unwrap().to_string();
    for _ in 0..300 {
        let (_, v) = json_of(&ws.app, req(Method::GET, &format!("/api/runs/{id}"), None)).await;
        if v["status"] == "done" {
            // Lock released: the same job can be built again.
            let (s, _) = json_of(&ws.app, req(Method::POST, "/api/runs", Some(body))).await;
            assert_eq!(s, StatusCode::ACCEPTED);
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("slow run never finished");
}

// ------------------------------------------------------------------ review fixes (ECC rust-reviewer)

static RELEASE_SLOW_CASE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tokio::test]
async fn job_lock_ignores_case() {
    // "HOLD Case" and "hold case" share an id and (on macOS) the same files: they must not build concurrently.
    struct Release;
    impl Drop for Release {
        fn drop(&mut self) {
            RELEASE_SLOW_CASE.store(true, std::sync::atomic::Ordering::SeqCst);
        }
    }
    let _release = Release; // even if an assert fails, never leave a builder spinning (tokio waits for it)
    let ws = workspace();
    let (s, _) = json_of(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": "React", "job": "HOLD Case"})))).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let (s, _) = json_of(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": "React", "job": "hold case"})))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    RELEASE_SLOW_CASE.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[tokio::test]
async fn lock_is_released_before_the_run_reports_done() {
    let ws = workspace();
    for _ in 0..30 {
        let v = run_to_end(&ws.app, "Quick Rebuild").await;
        assert_eq!(v["status"], "done");
        // Immediately rebuilding must never see a stale lock.
        let (s, v) = json_of(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": "React", "job": "Quick Rebuild"})))).await;
        assert_eq!(s, StatusCode::ACCEPTED, "{v}");
        let id = v["run_id"].as_str().unwrap().to_string();
        for _ in 0..200 {
            let (_, r) = json_of(&ws.app, req(Method::GET, &format!("/api/runs/{id}"), None)).await;
            if r["status"] != "running" && r["status"] != "queued" { break; }
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    }
}

#[tokio::test]
async fn failed_rebuild_keeps_the_previous_job_description() {
    let ws = workspace();
    assert_eq!(run_jd_to_end(&ws.app, "Keep JD", "original React description").await["status"], "done");
    assert_eq!(run_jd_to_end(&ws.app, "Keep JD", "FAILJD new text").await["status"], "failed");
    let saved = std::fs::read_to_string(ws.root.join("jobs/Keep-JD.txt")).unwrap();
    assert_eq!(saved, "original React description");
}

#[tokio::test]
async fn a_panicking_builder_fails_the_run_and_frees_the_lock() {
    let ws = workspace();
    let v = run_to_end(&ws.app, "PANIC Co").await;
    assert_eq!(v["status"], "failed");
    assert!(v["error"].as_str().unwrap().contains("crashed"));
    let (s, _) = json_of(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": "React", "job": "PANIC Co"})))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "lock released after panic");
}

#[tokio::test]
async fn download_of_a_deleted_record_is_not_a_500() {
    let ws = workspace();
    run_to_end(&ws.app, "Gone Soon").await;
    send(&ws.app, req(Method::DELETE, "/api/applications/gone-soon", None)).await;
    let (s, _, _) = send(&ws.app, req(Method::GET, "/download/gone-soon", None)).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

// ------------------------------------------------------------------ review fixes (ECC security-reviewer)

#[tokio::test]
async fn origin_must_match_host_and_port_exactly() {
    let ws = workspace();
    for (origin, site) in [("http://localhost:3000", "same-site"), ("http://127.0.0.1:9999", "same-site")] {
        let r = Request::builder()
            .method(Method::POST)
            .uri("/api/analyze")
            .header(header::HOST, "127.0.0.1:7878")
            .header(header::ORIGIN, origin)
            .header("sec-fetch-site", site)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"jd": "React"}).to_string()))
            .unwrap();
        assert_eq!(send(&ws.app, r).await.0, StatusCode::FORBIDDEN, "{origin}");
    }
    let r = Request::builder()
        .uri("/download/x")
        .header(header::HOST, "127.0.0.1:7878")
        .header("sec-fetch-site", "same-site")
        .body(Body::empty())
        .unwrap();
    assert_eq!(send(&ws.app, r).await.0, StatusCode::FORBIDDEN, "same-site (other port) download");
}

static RELEASE_BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static RELEASE_QUEUE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static RELEASE_LIMIT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

struct ReleaseOnDrop(&'static std::sync::atomic::AtomicBool);
impl Drop for ReleaseOnDrop {
    fn drop(&mut self) {
        self.0.store(true, std::sync::atomic::Ordering::SeqCst);
    }
}

async fn runs(app: &Router) -> Vec<Value> {
    let (s, v) = json_of(app, req(Method::GET, "/api/runs", None)).await;
    assert_eq!(s, StatusCode::OK);
    v.as_array().unwrap().clone()
}

#[tokio::test]
async fn builds_beyond_two_are_queued_and_run_when_a_slot_frees() {
    let _release = ReleaseOnDrop(&RELEASE_QUEUE);
    let ws = workspace();
    for job in ["QUEUE A", "QUEUE B", "QUEUE C", "QUEUE D"] {
        let (s, v) = json_of(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": "React", "job": job})))).await;
        assert_eq!(s, StatusCode::ACCEPTED, "{job}: {v}");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    // Two run in parallel, the rest wait their turn with a queue position.
    let mut settled = false;
    for _ in 0..200 {
        let all = runs(&ws.app).await;
        let running = all.iter().filter(|r| r["status"] == "running").count();
        let queued: Vec<&Value> = all.iter().filter(|r| r["status"] == "queued").collect();
        if running == 2 && queued.len() == 2 {
            let mut pos: Vec<(String, u64)> =
                queued.iter().map(|r| (r["job"].as_str().unwrap().to_string(), r["position"].as_u64().unwrap())).collect();
            pos.sort_by_key(|x| x.1);
            assert_eq!(pos, vec![("QUEUE C".to_string(), 1), ("QUEUE D".to_string(), 2)]);
            settled = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(settled, "{:?}", runs(&ws.app).await);
    RELEASE_QUEUE.store(true, std::sync::atomic::Ordering::SeqCst);
    for _ in 0..300 {
        if runs(&ws.app).await.iter().all(|r| r["status"] == "done") {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("queue never drained: {:?}", runs(&ws.app).await);
}

#[tokio::test]
async fn the_queue_is_bounded() {
    let _release = ReleaseOnDrop(&RELEASE_LIMIT);
    let ws = workspace();
    for i in 0..resume::server::MAX_IN_FLIGHT {
        let (s, _) = json_of(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": "React", "job": format!("LIMIT {i}")})))).await;
        assert_eq!(s, StatusCode::ACCEPTED);
    }
    let (s, _) = json_of(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": "React", "job": "LIMIT overflow"})))).await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn script_is_external_and_csp_forbids_inline_script() {
    let ws = workspace();
    let (_, h, b) = send(&ws.app, req(Method::GET, "/", None)).await;
    let csp = h[header::CONTENT_SECURITY_POLICY].to_str().unwrap().to_string();
    let script_src = csp.split(';').find(|d| d.trim().starts_with("script-src")).unwrap();
    assert!(!script_src.contains("unsafe-inline"), "{csp}");
    let html = String::from_utf8_lossy(&b);
    // The HUD (frontend/dist) loads one external module script; the page has no inline script.
    assert!(html.contains(r#"<script type="module" crossorigin src="/assets/app.js""#), "{html}");
    assert!(!html.contains("<script>"), "{html}");
    let (s, h, b) = send(&ws.app, req(Method::GET, "/assets/app.js", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert!(h[header::CONTENT_TYPE].to_str().unwrap().starts_with("text/javascript"));
    assert!(String::from_utf8_lossy(&b).contains("hud-app"), "the HUD entry defines <hud-app>");
}

// ------------------------------------------------------------------ job links

async fn url_run_to_end(app: &Router, body: Value) -> Value {
    let (s, v) = json_of(app, req(Method::POST, "/api/runs", Some(body))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let id = v["run_id"].as_str().unwrap().to_string();
    for _ in 0..300 {
        let (_, v) = json_of(app, req(Method::GET, &format!("/api/runs/{id}"), None)).await;
        if v["status"] != "running" && v["status"] != "queued" {
            return v;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("url run never finished");
}

#[tokio::test]
async fn a_job_link_is_fetched_named_and_built() {
    let ws = workspace();
    let v = url_run_to_end(&ws.app, json!({"url": "https://nova.example/jobs/senior-frontend"})).await;
    assert_eq!(v["status"], "done", "{v}");
    assert_eq!(v["app_id"], "senior-frontend-engineer-nova-labs");
    let log: Vec<String> = serde_json::from_value(v["log"].clone()).unwrap();
    assert!(log.iter().any(|l| l.contains("Fetching")), "{log:?}");
    assert!(log.iter().any(|l| l.contains("quality 0.91")), "{log:?}");

    let (_, app) = json_of(&ws.app, req(Method::GET, "/api/applications/senior-frontend-engineer-nova-labs", None)).await;
    // jd-title-headline D6: "<role> · <company>".
    assert_eq!(app["job"], "Senior Frontend Engineer · Nova Labs");
    assert_eq!(app["report"]["source"]["url"], "https://nova.example/jobs/senior-frontend");
    assert_eq!(app["report"]["source"]["strategy"], "json-ld");
    assert_eq!(app["report"]["source"]["quality"], 0.91);
    let saved = std::fs::read_to_string(ws.root.join("jobs/Senior-Frontend-Engineer-Nova-Labs.txt")).unwrap();
    assert!(saved.contains("Nova Labs wants React"));
}

#[tokio::test]
async fn an_explicit_job_name_overrides_the_derived_one() {
    let ws = workspace();
    let v = url_run_to_end(&ws.app, json!({"url": "https://nova.example/jobs/x", "job": "Nova Web Role"})).await;
    assert_eq!(v["app_id"], "nova-web-role");
}

#[tokio::test]
async fn an_unreadable_link_fails_with_paste_guidance() {
    let ws = workspace();
    let v = url_run_to_end(&ws.app, json!({"url": "https://blocked.example/fail"})).await;
    assert_eq!(v["status"], "failed");
    assert!(v["error"].as_str().unwrap().contains("Paste the JD"), "{v}");
}

#[tokio::test]
async fn bad_links_and_empty_requests_are_rejected_up_front() {
    let ws = workspace();
    for body in [
        json!({"url": "ftp://example.com/job"}),
        json!({"url": "javascript:alert(1)"}),
        json!({"url": "not a link"}),
        json!({"job": "No Input"}),
    ] {
        let (s, _) = json_of(&ws.app, req(Method::POST, "/api/runs", Some(body.clone()))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}");
    }
}

#[tokio::test]
async fn a_different_posting_with_the_same_derived_name_gets_its_own_record() {
    let ws = workspace();
    let a = url_run_to_end(&ws.app, json!({"url": "https://nova.example/jobs/one"})).await;
    let b = url_run_to_end(&ws.app, json!({"url": "https://other-board.example/nova/two"})).await;
    assert_eq!(a["status"], "done");
    assert_eq!(b["status"], "done");
    assert_ne!(a["app_id"], b["app_id"], "second posting must not overwrite the first");
    // Re-running the same link is a rebuild of the same record.
    let c = url_run_to_end(&ws.app, json!({"url": "https://nova.example/jobs/one"})).await;
    assert_eq!(c["app_id"], a["app_id"]);
}

// ------------------------------------------------------------------ batch files

#[tokio::test]
async fn batch_parse_previews_a_links_file() {
    let ws = workspace();
    let text = "# shortlist\nhttps://nova.example/jobs/1, https://NOVA.example/jobs/1\nftp://nope.example/x; https://helix.example/jobs/2";
    let (s, v) = json_of(&ws.app, req(Method::POST, "/api/batch/parse", Some(json!({ "text": text })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["valid"], json!(["https://nova.example/jobs/1", "https://helix.example/jobs/2"]));
    assert_eq!(v["invalid"], json!(["ftp://nope.example/x"]));
    assert_eq!(v["duplicates"], 1);
    assert_eq!(v["truncated"], 0);
}

#[tokio::test]
async fn batch_queues_valid_links_and_rejects_the_rest_individually() {
    let ws = workspace();
    let (s, v) = json_of(
        &ws.app,
        req(Method::POST, "/api/batch", Some(json!({ "urls": ["https://nova.example/jobs/a", "javascript:alert(1)", "https://other.example/b"] }))),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let queued = v["queued"].as_array().unwrap();
    assert_eq!(queued.len(), 2);
    assert_eq!(queued[0]["url"], "https://nova.example/jobs/a");
    assert!(queued[0]["run_id"].as_str().unwrap().starts_with("run-"));
    let rejected = v["rejected"].as_array().unwrap();
    assert_eq!(rejected.len(), 1);
    assert_eq!(rejected[0]["url"], "javascript:alert(1)");
    // Both queued builds finish and become distinct applications.
    let mut ids = vec![];
    for q in queued {
        let id = q["run_id"].as_str().unwrap();
        for _ in 0..300 {
            let (_, r) = json_of(&ws.app, req(Method::GET, &format!("/api/runs/{id}"), None)).await;
            if r["status"] == "done" {
                ids.push(r["app_id"].as_str().unwrap().to_string());
                break;
            }
            assert_ne!(r["status"], "failed", "{r}");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
    assert_eq!(ids.len(), 2);
    assert_ne!(ids[0], ids[1], "same derived name from two postings must not collide");
}

#[tokio::test]
async fn batch_requests_are_bounded_and_guarded() {
    let ws = workspace();
    let many: Vec<String> = (0..resume::batch::MAX_BATCH_LINKS + 1).map(|i| format!("https://x.example/{i}")).collect();
    let (s, _) = json_of(&ws.app, req(Method::POST, "/api/batch", Some(json!({ "urls": many })))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "more than MAX_BATCH_LINKS urls");
    let (s, _) = json_of(&ws.app, req(Method::POST, "/api/batch", Some(json!({ "urls": [] })))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let r = Request::builder()
        .method(Method::POST)
        .uri("/api/batch")
        .header(header::HOST, "127.0.0.1:7878")
        .header(header::ORIGIN, "https://evil.example")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"urls": ["https://x.example/1"]}).to_string()))
        .unwrap();
    assert_eq!(send(&ws.app, r).await.0, StatusCode::FORBIDDEN);
}

static RELEASE_FULL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tokio::test]
async fn a_full_queue_yields_a_partial_batch_with_reasons() {
    let _release = ReleaseOnDrop(&RELEASE_FULL);
    let ws = workspace();
    // Fill all but two slots with held builds.
    for i in 0..resume::server::MAX_IN_FLIGHT - 2 {
        let (s, _) = json_of(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": "React", "job": format!("FULL {i}")})))).await;
        assert_eq!(s, StatusCode::ACCEPTED);
    }
    let urls: Vec<String> = (0..4).map(|i| format!("https://full.example/{i}")).collect();
    let (s, v) = json_of(&ws.app, req(Method::POST, "/api/batch", Some(json!({ "urls": urls })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["queued"].as_array().unwrap().len(), 2);
    let rejected = v["rejected"].as_array().unwrap();
    assert_eq!(rejected.len(), 2);
    assert!(rejected[0]["error"].as_str().unwrap().contains("queue is full"), "{v}");
}

/// Another process on the same data directory (e.g. `resume mcp`) records a build.
fn record_elsewhere(root: &std::path::Path, job: &str, match_pct: f64) -> String {
    let store = resume::store::SharedStore::open(&root.join("data").join(resume::store::import::DB_FILE)).unwrap();
    let mut t = resume::tracker::Tracker::load(store).unwrap();
    let slug = resume::engine::slugify(job);
    t.record_build(resume::tracker::BuildRecord {
        job: job.into(),
        slug: slug.clone(),
        jd_file: root.join("jobs").join(format!("{slug}.txt")),
        pdf: root.join("output").join(format!("Jordan-{slug}-Resume.pdf")),
        tex: root.join("output").join(format!("Jordan-{slug}-Resume.tex")),
        report: fake_report(match_pct),
    })
    .unwrap()
}

#[tokio::test]
async fn applications_written_by_another_process_show_up_and_are_not_overwritten() {
    let ws = workspace();
    run_to_end(&ws.app, "Acme Frontend").await;
    // Built from the MCP server while the HUD runs.
    let id = record_elsewhere(&ws.root, "Mcp Built Role", 77.0);
    let (s, v) = json_of(&ws.app, req(Method::GET, "/api/applications", None)).await;
    assert_eq!(s, StatusCode::OK);
    let ids: Vec<&str> = v.as_array().unwrap().iter().map(|a| a["id"].as_str().unwrap()).collect();
    assert!(ids.contains(&id.as_str()) && ids.contains(&"acme-frontend"), "{ids:?}");
    let (s, v) = json_of(&ws.app, req(Method::GET, &format!("/api/applications/{id}"), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    // A rebuild elsewhere of an application the HUD already knows is what the HUD then changes.
    record_elsewhere(&ws.root, "Acme Frontend", 91.0);
    let (s, v) = json_of(&ws.app, req(Method::PATCH, "/api/applications/acme-frontend", Some(json!({"status": "applied"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["report"]["match_pct"], 91.0, "the HUD overwrote a newer build: {v}");
    assert_eq!(v["builds"], 2, "{v}");
    let (_, stats) = json_of(&ws.app, req(Method::GET, "/api/stats", None)).await;
    assert_eq!(stats["total"], 2, "{stats}");
}
