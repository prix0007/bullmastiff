//! Generators HTTP API: jobs with steps, elapsed time, cancel and retryable errors; stored
//! documents (DRAFT until approved), guarded edits, approval, regeneration, the PDF (real
//! tectonic), and CLI parity. Temp dirs and the fixture profile only.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::Provider;
use resume::engine::{Output, Paths, Report, TailorOpts};
use resume::generate::{self as g, DocKind, GenInput};
use resume::server::{router, AppConfig, AppState, GenerateConfig};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn jd() -> String {
    std::fs::read_to_string(fixtures().join("jd-frontend.txt")).unwrap()
}

/// What the polish provider does.
enum Polish {
    /// Echo the draft after a delay, with `extra` appended.
    Echo { delay_ms: u64, extra: &'static str },
    Fail,
}

struct TestProvider(Polish);

impl Provider for TestProvider {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        match &self.0 {
            Polish::Fail => anyhow::bail!("the provider is overloaded"),
            Polish::Echo { delay_ms, extra } => {
                std::thread::sleep(Duration::from_millis(*delay_ms));
                let content = &req.messages[0].content;
                let start = content.find("<draft>\n").unwrap() + "<draft>\n".len();
                let end = content.find("\n</draft>").unwrap();
                let draft = content[start..end].replace("&lt;", "<").replace("&gt;", ">");
                Ok(json!({ "text": format!("{draft}{extra}") }))
            }
        }
    }
}

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
}

fn workspace(provider: Option<Polish>, timeout_ms: u64) -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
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
    let cfg = AppConfig {
        store: resume::store::import::open_data_dir(&root.join("data")).unwrap().store,
        jobs_dir: root.join("jobs"),
        out_dir: out_dir.clone(),
        builder,
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let state = AppState::new(cfg).unwrap();
    let mut paths = Paths::new(&fixtures().join("profile.toml"), &fixtures().join("lexicon.txt"));
    paths.out = out_dir;
    state
        .enable_generate(GenerateConfig {
            paths,
            provider: provider.map(|p| Arc::new(TestProvider(p)) as Arc<dyn Provider>),
            polish_timeout: Duration::from_millis(timeout_ms),
        })
        .unwrap();
    Ws { _dir: dir, app: router(state) }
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

/// GET a PDF: (status, x-document-status header, text layer).
async fn pdf(app: &Router, id: &str) -> (StatusCode, String, String) {
    let res = app.clone().oneshot(req(Method::GET, &format!("/pdf/doc/{id}"), None)).await.unwrap();
    let s = res.status();
    let status = res.headers().get("x-document-status").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    let ctype = res.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    if s != StatusCode::OK {
        return (s, status, String::new());
    }
    assert_eq!(ctype, "application/pdf");
    let dir = tempfile::tempdir().unwrap();
    let f = dir.path().join("doc.pdf");
    std::fs::write(&f, &bytes).unwrap();
    let o = std::process::Command::new("pdftotext").arg(&f).arg("-").output().unwrap();
    (s, status, String::from_utf8_lossy(&o.stdout).into_owned())
}

fn cover_req(polish: bool) -> Value {
    json!({ "jd": jd(), "company": "Example Corp", "role": "Senior Frontend Engineer", "job": "Example Corp Frontend", "polish": polish })
}

/// Start a job and return its id.
async fn start(app: &Router, slug: &str, body: Value) -> String {
    let (s, v) = call(app, req(Method::POST, &format!("/api/generate/{slug}"), Some(body))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    assert!(v["step"].is_string(), "{v}");
    v["job_id"].as_str().unwrap().to_string()
}

/// Poll a job until it leaves "running".
async fn finish(app: &Router, job: &str) -> Value {
    let t = Instant::now();
    loop {
        let (s, v) = call(app, req(Method::GET, &format!("/api/generate/jobs/{job}"), None)).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        assert!(v["elapsed_ms"].is_u64(), "{v}");
        if v["state"] != "running" {
            return v;
        }
        assert!(t.elapsed() < Duration::from_secs(20), "job never finished: {v}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

async fn generate_doc(app: &Router, slug: &str, body: Value) -> Value {
    let job = start(app, slug, body).await;
    let v = finish(app, &job).await;
    assert_eq!(v["state"], "done", "{v}");
    v["document"].clone()
}

fn deterministic_letter() -> String {
    let (p, lex) = Paths::new(&fixtures().join("profile.toml"), &fixtures().join("lexicon.txt")).load().unwrap();
    let input = GenInput { jd: jd(), company: Some("Example Corp".into()), role: Some("Senior Frontend Engineer".into()), questions: vec![] };
    g::draft(DocKind::CoverLetter, &p, &lex, &input).unwrap().body
}

async fn documents(app: &Router) -> Vec<Value> {
    let (s, v) = call(app, req(Method::GET, "/api/documents", None)).await;
    assert_eq!(s, StatusCode::OK);
    v["documents"].as_array().unwrap().clone()
}

// ------------------------------------------------------------------ the main journey

#[tokio::test]
async fn generate_review_edit_and_approve_a_cover_letter() {
    let ws = workspace(None, 5_000);
    let job = start(&ws.app, "cover-letter", cover_req(false)).await;
    let done = finish(&ws.app, &job).await;
    assert_eq!(done["state"], "done", "{done}");
    let steps: Vec<&str> = done["steps"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    assert_eq!(steps, ["Selecting evidence", "Checking facts"], "no polish, no PDF asked for");
    let doc = &done["document"];
    assert_eq!(doc["status"], "draft");
    assert_eq!(doc["kind"], "cover_letter");
    assert_eq!(doc["body"], deterministic_letter().as_str());
    assert!(doc["missing"].as_array().unwrap().iter().any(|x| x == "Redux"), "gaps are plain phrases: {doc}");
    assert!(doc["covered"].as_array().unwrap().iter().any(|x| x == "React"));
    assert_eq!(doc["guard"]["ok"], true);
    assert!(doc.get("inputs").and_then(|i| i.get("jd")).is_none(), "the JD is not echoed back");
    let id = doc["id"].as_str().unwrap().to_string();
    let version = doc["version"].as_u64().unwrap();

    let (s, got) = call(&ws.app, req(Method::GET, &format!("/api/documents/{id}"), None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(got["body"], doc["body"]);
    assert_eq!(documents(&ws.app).await.len(), 1);
    let (_, only) = call(&ws.app, req(Method::GET, "/api/documents?kind=interview_prep", None)).await;
    assert!(only["documents"].as_array().unwrap().is_empty());

    // A draft PDF carries the watermark.
    let (s, status, text) = pdf(&ws.app, &id).await;
    assert_eq!((s, status.as_str()), (StatusCode::OK, "draft"));
    assert!(text.contains("DRAFT") && text.contains("Example Corp"), "{text}");

    // Approval needs a confirmation and the version being approved.
    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/approve"), Some(json!({ "version": version })))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    let (s, _) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/approve"), Some(json!({ "confirm": true, "version": version + 1 })))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/approve"), Some(json!({ "confirm": true, "version": version })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "approved");
    let (s, status, text) = pdf(&ws.app, &id).await;
    assert_eq!((s, status.as_str()), (StatusCode::OK, "approved"));
    assert!(!text.contains("DRAFT") && text.contains("Jordan Sample"), "{text}");

    // A guarded edit returns an approved document to draft, with the watermark.
    let edited = doc["body"].as_str().unwrap().replacen("Thank you", "Many thanks", 1);
    let (s, v) = call(&ws.app, req(Method::PUT, &format!("/api/documents/{id}"), Some(json!({ "body": edited, "version": v["version"] })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "draft");
    assert_eq!(v["body"], edited.as_str());
    let (_, status, text) = pdf(&ws.app, &id).await;
    assert_eq!(status, "draft");
    assert!(text.contains("DRAFT"));
}

#[tokio::test]
async fn an_edit_that_adds_an_invented_fact_is_refused_and_nothing_changes() {
    let ws = workspace(None, 5_000);
    let doc = generate_doc(&ws.app, "cover-letter", cover_req(false)).await;
    let id = doc["id"].as_str().unwrap();
    let (_, approved) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/approve"), Some(json!({ "confirm": true, "version": doc["version"] })))).await;
    assert_eq!(approved["status"], "approved");
    for added in ["I led a team of 12.", "I also run Kubernetes in production."] {
        let body = format!("{}\n\n{added}", doc["body"].as_str().unwrap());
        let (s, v) = call(&ws.app, req(Method::PUT, &format!("/api/documents/{id}"), Some(json!({ "body": body, "version": approved["version"] })))).await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
        let err = v["error"].as_str().unwrap();
        assert!(err.contains("12") || err.contains("Kubernetes"), "names the blocked fact: {err}");
        assert_eq!(v["retryable"], false);
    }
    let (_, now) = call(&ws.app, req(Method::GET, &format!("/api/documents/{id}"), None)).await;
    assert_eq!(now["body"], doc["body"], "the stored text is unchanged");
    assert_eq!(now["status"], "approved", "a refused edit does not touch the approval");
    let (s, v) = call(&ws.app, req(Method::PUT, &format!("/api/documents/{id}"), Some(json!({ "body": "x".repeat(g::document::MAX_BODY_CHARS + 1), "version": now["version"] })))).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE, "{v}");
    assert_eq!(v["field"], "body");
}

#[tokio::test]
async fn a_draft_can_never_be_sent_or_exported_as_approved() {
    let ws = workspace(None, 5_000);
    let doc = generate_doc(&ws.app, "cover-letter", cover_req(false)).await;
    let id = doc["id"].as_str().unwrap();
    // Nothing sends a generated document.
    for path in [format!("/api/documents/{id}/send"), format!("/api/documents/{id}/email")] {
        let (s, _) = call(&ws.app, req(Method::POST, &path, Some(json!({ "confirm": true })))).await;
        assert!(s == StatusCode::NOT_FOUND || s == StatusCode::METHOD_NOT_ALLOWED, "{path}: {s}");
    }
    // An edit cannot set the status.
    let (s, _) = call(&ws.app, req(Method::PUT, &format!("/api/documents/{id}"), Some(json!({ "body": doc["body"], "version": doc["version"], "status": "approved" })))).await;
    assert!(s.is_client_error(), "unknown fields are refused: {s}");
    let (_, now) = call(&ws.app, req(Method::GET, &format!("/api/documents/{id}"), None)).await;
    assert_eq!(now["status"], "draft");
    // The PDF of a draft is always watermarked, whatever the query says.
    let res = ws.app.clone().oneshot(req(Method::GET, &format!("/pdf/doc/{id}?approved=1"), None)).await.unwrap();
    assert_eq!(res.headers().get("x-document-status").unwrap(), "draft");
    let (_, status, text) = pdf(&ws.app, id).await;
    assert_eq!(status, "draft");
    assert!(text.contains("DRAFT"));
    // Approving a stale version (the text changed since) is refused.
    let edited = doc["body"].as_str().unwrap().replacen("Thank you", "Many thanks", 1);
    let (_, e) = call(&ws.app, req(Method::PUT, &format!("/api/documents/{id}"), Some(json!({ "body": edited, "version": doc["version"] })))).await;
    let (s, _) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/approve"), Some(json!({ "confirm": true, "version": doc["version"] })))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(e["status"], "draft");
}

#[tokio::test]
async fn a_cross_site_pdf_request_is_refused_before_any_render() {
    let ws = workspace(None, 5_000);
    let doc = generate_doc(&ws.app, "cover-letter", cover_req(false)).await;
    let id = doc["id"].as_str().unwrap();
    // GET /pdf/doc/{id} runs a LaTeX render: like /download/, only our own page (or a direct
    // navigation) may trigger it.
    for site in ["cross-site", "same-site"] {
        let mut r = req(Method::GET, &format!("/pdf/doc/{id}"), None);
        r.headers_mut().insert("sec-fetch-site", site.parse().unwrap());
        let res = ws.app.clone().oneshot(r).await.unwrap();
        assert_eq!(res.status(), StatusCode::FORBIDDEN, "{site}");
    }
    let mut evil = req(Method::GET, &format!("/pdf/doc/{id}"), None);
    evil.headers_mut().insert(header::ORIGIN, "https://evil.example".parse().unwrap());
    assert_eq!(ws.app.clone().oneshot(evil).await.unwrap().status(), StatusCode::FORBIDDEN, "foreign Origin");
    let rendered = std::fs::read_dir(ws._dir.path().join("output/documents")).map(|d| d.flatten().any(|e| e.path().extension().is_some_and(|x| x == "pdf"))).unwrap_or(false);
    assert!(!rendered, "nothing was rendered for a refused request");
    for site in ["same-origin", "none"] {
        let mut r = req(Method::GET, &format!("/pdf/doc/{id}"), None);
        r.headers_mut().insert("sec-fetch-site", site.parse().unwrap());
        assert_eq!(ws.app.clone().oneshot(r).await.unwrap().status(), StatusCode::OK, "{site}");
    }
}

#[tokio::test]
async fn answers_and_interview_prep_are_generated_and_listed() {
    let ws = workspace(None, 5_000);
    let a = generate_doc(
        &ws.app,
        "answers",
        json!({ "jd": jd(), "company": "Example Corp", "questions": ["Why do you want to join Example Corp?", "What is your salary expectation?"] }),
    )
    .await;
    assert_eq!(a["kind"], "answers");
    let items = a["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["answered"], true);
    assert_eq!(items[1]["answered"], false);
    assert!(items[1]["note"].is_string());
    let p = generate_doc(&ws.app, "interview-prep", json!({ "jd": jd(), "role": "Senior Frontend Engineer" })).await;
    assert_eq!(p["kind"], "interview_prep");
    assert!(p["body"].as_str().unwrap().contains("Q: "));
    let (_, list) = call(&ws.app, req(Method::GET, "/api/documents?kind=answers", None)).await;
    assert_eq!(list["documents"].as_array().unwrap().len(), 1);
    assert_eq!(documents(&ws.app).await.len(), 2);
}

#[tokio::test]
async fn a_cover_letter_for_an_application_uses_its_jd_and_links_it() {
    let ws = workspace(None, 5_000);
    let (s, v) = call(&ws.app, req(Method::POST, "/api/runs", Some(json!({ "jd": jd(), "job": "Example Corp Frontend" })))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let run = v["run_id"].as_str().unwrap().to_string();
    let mut app_id = String::new();
    for _ in 0..300 {
        let (_, r) = call(&ws.app, req(Method::GET, &format!("/api/runs/{run}"), None)).await;
        if r["status"] == "done" {
            app_id = r["app_id"].as_str().unwrap().to_string();
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(!app_id.is_empty(), "the build finished");
    let doc = generate_doc(&ws.app, "cover-letter", json!({ "app_id": app_id, "company": "Example Corp" })).await;
    assert_eq!(doc["app_id"], app_id.as_str());
    // jd-title-headline D5: the mission name is never the role (the mission's role, else "this role").
    let body = doc["body"].as_str().unwrap();
    assert!(!body.contains("Example Corp Frontend") && body.contains("role at Example Corp"), "{body}");
    let (_, list) = call(&ws.app, req(Method::GET, &format!("/api/documents?app_id={app_id}"), None)).await;
    assert_eq!(list["documents"].as_array().unwrap().len(), 1);
    let (s, v) = call(&ws.app, req(Method::POST, "/api/generate/cover-letter", Some(json!({ "app_id": "no-such-app" })))).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "{v}");
}

// ------------------------------------------------------------------ validation and ids

#[tokio::test]
async fn invalid_requests_name_the_field_and_store_nothing() {
    let ws = workspace(None, 5_000);
    for (slug, body, field, code) in [
        ("cover-letter", json!({}), "jd", StatusCode::BAD_REQUEST),
        ("cover-letter", json!({ "jd": "   " }), "jd", StatusCode::BAD_REQUEST),
        ("answers", json!({ "jd": jd() }), "questions", StatusCode::BAD_REQUEST),
        ("answers", json!({ "jd": jd(), "questions": [""] }), "questions", StatusCode::BAD_REQUEST),
        ("cover-letter", json!({ "jd": jd(), "company": "Acme https://evil.example" }), "company", StatusCode::BAD_REQUEST),
        ("cover-letter", json!({ "jd": "x".repeat(g::document::MAX_JD_CHARS + 1) }), "jd", StatusCode::PAYLOAD_TOO_LARGE),
    ] {
        let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/generate/{slug}"), Some(body))).await;
        assert_eq!(s, code, "{slug} {field}: {v}");
        assert_eq!(v["field"], field, "{v}");
        assert!(v["error"].as_str().unwrap().contains(field), "the message names the field: {v}");
        assert_eq!(v["retryable"], false);
    }
    let (s, _) = call(&ws.app, req(Method::POST, "/api/generate/resume", Some(json!({ "jd": jd() })))).await;
    assert_eq!(s, StatusCode::NOT_FOUND, "only the three generators exist");
    let huge = json!({ "jd": "x".repeat(300 * 1024) });
    let (s, _) = call(&ws.app, req(Method::POST, "/api/generate/cover-letter", Some(huge))).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
    assert!(documents(&ws.app).await.is_empty(), "nothing was stored");
}

#[tokio::test]
async fn unknown_or_malformed_ids_are_404() {
    let ws = workspace(None, 5_000);
    let (s, _) = call(&ws.app, req(Method::POST, "/api/documents/doc-nope/approve", Some(json!({ "confirm": true, "version": 1 })))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = call(&ws.app, req(Method::GET, "/api/documents/doc-nope", None)).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = call(&ws.app, req(Method::PUT, "/api/documents/doc-nope", Some(json!({ "body": "x", "version": 1 })))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = call(&ws.app, req(Method::POST, "/api/documents/doc-nope/regenerate", Some(json!({})))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    for bad in ["doc-nope", "..%2F..%2Fetc%2Fpasswd", "DOC-1", "doc_1"] {
        let (s, _, _) = pdf(&ws.app, bad).await;
        assert_eq!(s, StatusCode::NOT_FOUND, "{bad}");
    }
    let (s, _) = call(&ws.app, req(Method::GET, "/api/generate/jobs/gen-nope", None)).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = call(&ws.app, req(Method::DELETE, "/api/generate/jobs/gen-nope", None)).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

// ------------------------------------------------------------------ polish, errors, cancel

#[tokio::test]
async fn a_polish_that_adds_a_number_is_discarded_with_a_note() {
    let ws = workspace(Some(Polish::Echo { delay_ms: 0, extra: "\n\nI led a team of 12." }), 5_000);
    let job = start(&ws.app, "cover-letter", cover_req(true)).await;
    let v = finish(&ws.app, &job).await;
    assert_eq!(v["state"], "done", "{v}");
    let steps: Vec<&str> = v["steps"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    assert_eq!(steps, ["Selecting evidence", "Polishing", "Checking facts"]);
    let doc = &v["document"];
    assert_eq!(doc["body"], deterministic_letter().as_str(), "the deterministic draft is kept");
    assert_eq!(doc["guard"]["polish_applied"], false);
    let note = doc["guard"]["polish_note"].as_str().unwrap();
    assert!(note.contains("12") && note.to_lowercase().contains("number"), "says what was blocked: {note}");
    assert!(doc["notes"].as_array().unwrap().iter().any(|n| n.as_str() == Some(note)));
    assert_eq!(doc["polished"], false);
}

#[tokio::test]
async fn a_clean_polish_is_applied() {
    let ws = workspace(Some(Polish::Echo { delay_ms: 0, extra: "" }), 5_000);
    let doc = generate_doc(&ws.app, "cover-letter", cover_req(true)).await;
    assert_eq!(doc["guard"]["polish_applied"], true);
    assert_eq!(doc["polished"], true);
}

#[tokio::test]
async fn a_provider_error_is_retryable_and_keeps_the_draft() {
    let ws = workspace(Some(Polish::Fail), 5_000);
    let job = start(&ws.app, "cover-letter", cover_req(true)).await;
    let v = finish(&ws.app, &job).await;
    assert_eq!(v["state"], "failed", "{v}");
    assert_eq!(v["error"]["retryable"], true);
    assert!(!v["error"]["message"].as_str().unwrap().is_empty());
    assert_eq!(v["document"]["status"], "draft", "the deterministic draft is still available: {v}");
    assert_eq!(v["document"]["body"], deterministic_letter().as_str());
}

#[tokio::test]
async fn a_polish_timeout_is_a_retryable_error() {
    let ws = workspace(Some(Polish::Echo { delay_ms: 2_000, extra: "" }), 200);
    let job = start(&ws.app, "cover-letter", cover_req(true)).await;
    let v = finish(&ws.app, &job).await;
    assert_eq!(v["state"], "failed", "{v}");
    assert_eq!(v["error"]["retryable"], true);
    assert!(v["error"]["message"].as_str().unwrap().contains("too long"), "{v}");
}

#[tokio::test]
async fn cancel_stops_a_running_polish_and_stores_nothing() {
    let ws = workspace(Some(Polish::Echo { delay_ms: 1_500, extra: "" }), 10_000);
    let job = start(&ws.app, "cover-letter", cover_req(true)).await;
    let t = Instant::now();
    loop {
        let (_, v) = call(&ws.app, req(Method::GET, &format!("/api/generate/jobs/{job}"), None)).await;
        if v["step"] == "Polishing" {
            assert_eq!(v["state"], "running");
            break;
        }
        assert!(t.elapsed() < Duration::from_secs(5), "never reached the polish: {v}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let (s, v) = call(&ws.app, req(Method::DELETE, &format!("/api/generate/jobs/{job}"), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["state"], "cancelled");
    // Past the moment the provider answers: still cancelled, still nothing stored.
    tokio::time::sleep(Duration::from_millis(1_800)).await;
    let (_, v) = call(&ws.app, req(Method::GET, &format!("/api/generate/jobs/{job}"), None)).await;
    assert_eq!(v["state"], "cancelled", "{v}");
    assert!(v["document"].is_null());
    assert!(documents(&ws.app).await.is_empty(), "a cancelled job stores no document");
}

#[tokio::test]
async fn polish_without_a_provider_keeps_the_draft_and_says_how_to_connect() {
    let ws = workspace(None, 5_000);
    let doc = generate_doc(&ws.app, "cover-letter", cover_req(true)).await;
    assert_eq!(doc["guard"]["polish_applied"], false);
    assert!(doc["guard"]["polish_note"].as_str().unwrap().contains("Connect"), "{doc}");
}

#[tokio::test]
async fn regenerate_rebuilds_the_same_document_as_a_draft() {
    let ws = workspace(None, 5_000);
    let doc = generate_doc(&ws.app, "cover-letter", cover_req(false)).await;
    let id = doc["id"].as_str().unwrap();
    let (_, a) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/approve"), Some(json!({ "confirm": true, "version": doc["version"] })))).await;
    assert_eq!(a["status"], "approved");
    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/regenerate"), Some(json!({ "confirm": true, "version": a["version"] })))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let done = finish(&ws.app, v["job_id"].as_str().unwrap()).await;
    assert_eq!(done["state"], "done", "{done}");
    assert_eq!(done["document"]["id"], id, "the same document");
    assert_eq!(done["document"]["status"], "draft");
    assert_eq!(done["document"]["body"], doc["body"]);
    assert_eq!(documents(&ws.app).await.len(), 1);
}

#[tokio::test]
async fn regenerate_never_replaces_approved_or_edited_text_without_a_confirmation() {
    let ws = workspace(None, 5_000);
    let doc = generate_doc(&ws.app, "cover-letter", cover_req(false)).await;
    let id = doc["id"].as_str().unwrap();
    let regen = |body: Value| req(Method::POST, &format!("/api/documents/{id}/regenerate"), Some(body));
    assert_eq!(doc["edited"], false, "{doc}");
    let (_, a) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/approve"), Some(json!({ "confirm": true, "version": doc["version"] })))).await;
    assert_eq!(a["status"], "approved");

    // Approved text: refused without a confirmation, and nothing changes.
    let (s, v) = call(&ws.app, regen(json!({}))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{v}");
    assert!(v["error"].as_str().unwrap().contains("approved"), "says why: {v}");
    assert_eq!(v["retryable"], false);
    let (_, now) = call(&ws.app, req(Method::GET, &format!("/api/documents/{id}"), None)).await;
    assert_eq!(now["status"], "approved", "a refused regenerate keeps the approval");
    // A stale version is refused even with a confirmation.
    let stale = a["version"].as_u64().unwrap() - 1;
    let (s, v) = call(&ws.app, regen(json!({ "confirm": true, "version": stale }))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{v}");
    assert!(v["error"].as_str().unwrap().contains("changed"), "{v}");

    // Hand-edited text: also refused without a confirmation.
    let edited = doc["body"].as_str().unwrap().replacen("Thank you", "Many thanks", 1);
    let (s, e) = call(&ws.app, req(Method::PUT, &format!("/api/documents/{id}"), Some(json!({ "body": edited, "version": a["version"] })))).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    assert_eq!(e["edited"], true, "an edit is recorded: {e}");
    let (s, v) = call(&ws.app, regen(json!({ "version": e["version"] }))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{v}");
    assert!(v["error"].as_str().unwrap().contains("edit"), "says why: {v}");
    let (_, now) = call(&ws.app, req(Method::GET, &format!("/api/documents/{id}"), None)).await;
    assert_eq!(now["body"], edited.as_str(), "the edit is kept");

    // Confirmed at the current version: the generated text replaces the edit.
    let (s, v) = call(&ws.app, regen(json!({ "confirm": true, "version": e["version"] }))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let done = finish(&ws.app, v["job_id"].as_str().unwrap()).await;
    assert_eq!(done["state"], "done", "{done}");
    assert_eq!(done["document"]["body"], deterministic_letter().as_str());
    assert_eq!(done["document"]["edited"], false);
    // A plain generated draft regenerates without a confirmation.
    let (s, v) = call(&ws.app, regen(json!({}))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    assert_eq!(finish(&ws.app, v["job_id"].as_str().unwrap()).await["state"], "done");
}

#[tokio::test]
async fn an_edit_saved_while_a_regenerate_runs_is_not_overwritten() {
    let ws = workspace(Some(Polish::Echo { delay_ms: 1_500, extra: "" }), 10_000);
    let doc = generate_doc(&ws.app, "cover-letter", cover_req(false)).await;
    let id = doc["id"].as_str().unwrap();
    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/regenerate"), Some(json!({ "polish": true, "version": doc["version"] })))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let job = v["job_id"].as_str().unwrap().to_string();
    let t = Instant::now();
    loop {
        let (_, v) = call(&ws.app, req(Method::GET, &format!("/api/generate/jobs/{job}"), None)).await;
        if v["step"] == "Polishing" {
            break;
        }
        assert!(t.elapsed() < Duration::from_secs(5), "never reached the polish: {v}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // The user saves an edit while the job polishes.
    let edited = doc["body"].as_str().unwrap().replacen("Thank you", "Many thanks", 1);
    let (s, e) = call(&ws.app, req(Method::PUT, &format!("/api/documents/{id}"), Some(json!({ "body": edited, "version": doc["version"] })))).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    let v = finish(&ws.app, &job).await;
    assert_eq!(v["state"], "failed", "the job stops instead of overwriting: {v}");
    assert_eq!(v["error"]["retryable"], true);
    assert!(v["error"]["message"].as_str().unwrap().contains("changed"), "{v}");
    let (_, now) = call(&ws.app, req(Method::GET, &format!("/api/documents/{id}"), None)).await;
    assert_eq!(now["body"], edited.as_str(), "the edit survives");
    assert_eq!(now["version"], e["version"]);
}

#[tokio::test]
async fn an_approval_saved_while_a_regenerate_runs_is_not_overwritten() {
    let ws = workspace(Some(Polish::Echo { delay_ms: 1_500, extra: "" }), 10_000);
    let doc = generate_doc(&ws.app, "cover-letter", cover_req(false)).await;
    let id = doc["id"].as_str().unwrap();
    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/regenerate"), Some(json!({ "polish": true, "version": doc["version"] })))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let job = v["job_id"].as_str().unwrap().to_string();
    let t = Instant::now();
    loop {
        let (_, v) = call(&ws.app, req(Method::GET, &format!("/api/generate/jobs/{job}"), None)).await;
        if v["step"] == "Polishing" {
            break;
        }
        assert!(t.elapsed() < Duration::from_secs(5), "never reached the polish: {v}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // The user approves the text while the job polishes.
    let (s, a) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/approve"), Some(json!({ "confirm": true, "version": doc["version"] })))).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["status"], "approved");
    assert_ne!(a["version"], doc["version"], "an approval is a new version: {a}");
    let v = finish(&ws.app, &job).await;
    assert_eq!(v["state"], "failed", "the job stops instead of overwriting the approval: {v}");
    assert_eq!(v["error"]["retryable"], true);
    assert!(v["error"]["message"].as_str().unwrap().contains("changed"), "{v}");
    let (_, now) = call(&ws.app, req(Method::GET, &format!("/api/documents/{id}"), None)).await;
    assert_eq!(now["status"], "approved", "the approval survives");
    assert_eq!(now["body"], doc["body"]);
    assert_eq!(now["version"], a["version"]);
}

#[tokio::test]
async fn approving_changes_the_version_so_a_pre_approval_read_is_stale() {
    let ws = workspace(None, 5_000);
    let doc = generate_doc(&ws.app, "cover-letter", cover_req(false)).await;
    let id = doc["id"].as_str().unwrap();
    let (s, a) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/approve"), Some(json!({ "confirm": true, "version": doc["version"] })))).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert!(a["version"].as_u64().unwrap() > doc["version"].as_u64().unwrap(), "{a}");
    // An edit made from the pre-approval read is refused; the approval stays.
    let edited = doc["body"].as_str().unwrap().replacen("Thank you", "Many thanks", 1);
    let (s, v) = call(&ws.app, req(Method::PUT, &format!("/api/documents/{id}"), Some(json!({ "body": edited, "version": doc["version"] })))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{v}");
    let (_, now) = call(&ws.app, req(Method::GET, &format!("/api/documents/{id}"), None)).await;
    assert_eq!(now["status"], "approved");
    // Approving again at the new version is a no-op that keeps the version.
    let (s, again) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/approve"), Some(json!({ "confirm": true, "version": a["version"] })))).await;
    assert_eq!(s, StatusCode::OK, "{again}");
    assert_eq!(again["version"], a["version"]);
}

#[tokio::test]
async fn a_pdf_can_be_rendered_as_part_of_the_job() {
    let ws = workspace(None, 5_000);
    let mut body = cover_req(false);
    body["pdf"] = json!(true);
    let job = start(&ws.app, "cover-letter", body).await;
    let v = finish(&ws.app, &job).await;
    assert_eq!(v["state"], "done", "{v}");
    let steps: Vec<&str> = v["steps"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    assert_eq!(steps, ["Selecting evidence", "Checking facts", "Rendering PDF"]);
    assert_eq!(v["document"]["pdf_url"], format!("/pdf/doc/{}", v["document"]["id"].as_str().unwrap()));
}

// ------------------------------------------------------------------ CLI parity

#[tokio::test]
async fn the_cli_writes_the_same_draft_and_gaps_as_the_api() {
    let ws = workspace(None, 5_000);
    let doc = generate_doc(&ws.app, "cover-letter", cover_req(false)).await;
    let out = std::process::Command::new(env!("CARGO_BIN_EXE_resume"))
        .arg("--profile")
        .arg(fixtures().join("profile.toml"))
        .arg("--lexicon")
        .arg(fixtures().join("lexicon.txt"))
        .args(["cover-letter", "--job", "Example Corp Frontend", "--company", "Example Corp", "--role", "Senior Frontend Engineer", "--json", "--jd"])
        .arg(fixtures().join("jd-frontend.txt"))
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let v: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(v["body"], doc["body"]);
    assert_eq!(v["gaps"], doc["missing"]);
    assert_eq!(v["status"], "draft", "the CLI marks its output as a draft");
    let plain = std::process::Command::new(env!("CARGO_BIN_EXE_resume"))
        .arg("--profile")
        .arg(fixtures().join("profile.toml"))
        .arg("--lexicon")
        .arg(fixtures().join("lexicon.txt"))
        .args(["interview-prep", "--job", "X", "--jd"])
        .arg(fixtures().join("jd-nova-labs.txt"))
        .output()
        .unwrap();
    assert!(plain.status.success(), "{}", String::from_utf8_lossy(&plain.stderr));
    let stderr = String::from_utf8_lossy(&plain.stderr);
    assert!(stderr.contains("Not in your profile") && stderr.contains("Kubernetes"), "gaps are reported: {stderr}");
    assert!(String::from_utf8_lossy(&plain.stdout).contains("Q: "));
}

// ------------------------------------------------------------------ the real server

#[test]
fn resume_serve_enables_the_generators() {
    use std::io::{Read, Write};
    let ws = tempfile::tempdir().unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    struct KillOnDrop(std::process::Child);
    impl Drop for KillOnDrop {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let _child = KillOnDrop(
        std::process::Command::new(env!("CARGO_BIN_EXE_resume"))
            .arg("--profile")
            .arg(fixtures().join("profile.toml"))
            .arg("--lexicon")
            .arg(fixtures().join("lexicon.txt"))
            .args(["serve", "--port", &port.to_string(), "--workspace"])
            .arg(ws.path())
            .env("RESUME_SESSION_TOKEN", "5e55".repeat(16))
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap(),
    );
    let mut body = String::new();
    for _ in 0..100 {
        if let Ok(mut s) = std::net::TcpStream::connect(("127.0.0.1", port)) {
            write!(s, "GET /api/documents HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nCookie: bm_session={}\r\nConnection: close\r\n\r\n", "5e55".repeat(16)).unwrap();
            s.read_to_string(&mut body).unwrap();
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(body.starts_with("HTTP/1.1 200"), "{body}");
    assert!(body.contains(r#""documents":[]"#), "{body}");
}

#[tokio::test]
async fn answers_and_prep_sheets_render_from_the_sheet_template_with_a_text_layer() {
    let ws = workspace(None, 5_000);
    let a = generate_doc(&ws.app, "answers", json!({ "jd": jd(), "company": "Example Corp", "questions": ["Why do you want to join Example Corp?"] })).await;
    let (s, status, text) = pdf(&ws.app, a["id"].as_str().unwrap()).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(status, "draft");
    assert!(text.contains("Why do you want to join Example Corp?"), "the question is in the text layer: {text}");
    assert!(text.contains("DRAFT"), "an unapproved sheet is watermarked");
    let p = generate_doc(&ws.app, "interview-prep", json!({ "jd": jd(), "role": "Senior Frontend Engineer" })).await;
    let (s, _, text) = pdf(&ws.app, p["id"].as_str().unwrap()).await;
    assert_eq!(s, StatusCode::OK);
    assert!(text.contains("Q:") || text.contains("Q: "), "prep questions are in the text layer: {text}");
    for gap in p["missing"].as_array().unwrap().iter().filter_map(Value::as_str) {
        assert!(text.contains("Not in your profile") && text.contains(gap), "gap {gap} printed in its own section: {text}");
    }
}

#[test]
fn cli_polish_without_an_api_key_keeps_the_draft_and_says_to_set_anthropic_api_key() {
    // The CLI polishes only through ANTHROPIC_API_KEY, so pointing at the HUD's Settings would
    // be the wrong next step.
    let out = std::process::Command::new(env!("CARGO_BIN_EXE_resume"))
        .arg("--profile")
        .arg(fixtures().join("profile.toml"))
        .arg("--lexicon")
        .arg(fixtures().join("lexicon.txt"))
        .env_remove("ANTHROPIC_API_KEY")
        .env_remove("RESUME_FAKE_ASSISTANT")
        .args(["cover-letter", "--job", "Example Corp Frontend", "--company", "Example Corp", "--polish", "--json", "--jd"])
        .arg(fixtures().join("jd-frontend.txt"))
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let v: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert!(v["body"].as_str().unwrap().contains("Example Corp"), "the deterministic draft is kept: {v}");
    let notes = v["notes"].to_string();
    assert!(notes.contains("ANTHROPIC_API_KEY"), "says how to enable polish here: {notes}");
    assert!(!notes.contains("Settings"), "the HUD's Settings do not connect the CLI: {notes}");
}

/// Spec audit-log "Approval and profile edit": approving a generated document is an approval like
/// a letter's, so it is in the audit log with its id and a short summary (never the text). A
/// refused approval and a repeat approval of the same version add nothing.
#[tokio::test]
async fn approving_a_document_is_recorded_in_the_audit_log() {
    let ws = workspace(None, 5_000);
    let doc = generate_doc(&ws.app, "cover-letter", cover_req(false)).await;
    let id = doc["id"].as_str().unwrap().to_string();
    let audit = || async {
        let (s, v) = call(&ws.app, req(Method::GET, "/api/audit-log?kind=approval", None)).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        v["entries"].as_array().unwrap().clone()
    };
    let (s, _) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/approve"), Some(json!({ "version": doc["version"] })))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(audit().await.is_empty(), "a refused approval is not recorded");

    let (s, v) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/approve"), Some(json!({ "confirm": true, "version": doc["version"] })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let entries = audit().await;
    assert_eq!(entries.len(), 1, "{entries:?}");
    assert_eq!(entries[0]["target"], id.as_str());
    let summary = entries[0]["summary"].as_str().unwrap();
    assert!(summary.to_lowercase().contains("cover letter"), "{summary}");
    assert!(!summary.contains("Example Corp") && !summary.contains("Jordan"), "no document text in the log: {summary}");

    let (s, _) = call(&ws.app, req(Method::POST, &format!("/api/documents/{id}/approve"), Some(json!({ "confirm": true, "version": v["version"] })))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(audit().await.len(), 1, "approving an approved document again records nothing new");
}
