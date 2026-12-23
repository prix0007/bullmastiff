#![allow(dead_code, unused_imports)]
//! Letters of recommendation HTTP API (fake mailer, real tectonic).

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::Provider;
use resume::compose::EmailFacts;
use resume::engine::{Output, Paths, Report, TailorOpts};
use resume::mail::{FakeMailer, MemorySecrets};
use resume::outreach::Incoming;
use resume::server::{router, AppConfig, AppState, OutreachConfig};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tower::ServiceExt;

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    mailer: Arc<FakeMailer>,
    secrets: Arc<MemorySecrets>,
}

#[derive(Default)]
struct FakePolisher(Mutex<Option<(String, String)>>);
impl Provider for FakePolisher {
    fn complete(&self, _req: &resume::ai::Request) -> anyhow::Result<Value> {
        let (subject, body) = self.0.lock().unwrap().clone().ok_or_else(|| anyhow::anyhow!("no polish configured"))?;
        Ok(json!({ "subject": subject, "body": body }))
    }
}

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn workspace(polisher: Option<Arc<FakePolisher>>) -> Ws {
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
        let report = Report {
            match_pct: 80.0,
            matched: vec![resume::engine::Keyword { term: "React".into(), surface: "React".into(), count: 2, weight: 2.0 }],
            ..Default::default()
        };
        Ok(Output { stem, pdf, tex, report_txt, report })
    });
    let cfg = AppConfig {
        store: resume::store::import::open_data_dir(&root.join("data")).unwrap().store,
        jobs_dir: root.join("jobs"),
        out_dir,
        builder,
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let state = AppState::new(cfg).unwrap();
    let mailer = Arc::new(FakeMailer::default());
    let secrets = Arc::new(MemorySecrets::default());
    let mut paths = Paths::new(&fixtures().join("profile.toml"), &fixtures().join("lexicon.txt"));
    paths.out = root.join("output");
    state
        .enable_outreach(OutreachConfig {
            paths,
            mailer: mailer.clone(),
            secrets: secrets.clone(),
            polisher: polisher.map(|p| p as Arc<dyn Provider>),
            poll_every: None,
        })
        .unwrap();
    Ws { _dir: dir, app: router(state), mailer, secrets }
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
    let text = String::from_utf8_lossy(&bytes).to_string();
    (s, serde_json::from_str(&text).unwrap_or(Value::Null), text)
}

/// Build one tracked application ("Acme Senior Frontend") through the normal run path.
async fn make_app(app: &Router, job: &str) -> String {
    let jd = std::fs::read_to_string(fixtures().join("jd-frontend.txt")).unwrap();
    let (s, v, _) = call(app, req(Method::POST, "/api/runs", Some(json!({"jd": jd, "job": job})))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let id = v["run_id"].as_str().unwrap().to_string();
    for _ in 0..300 {
        let (_, r, _) = call(app, req(Method::GET, &format!("/api/runs/{id}"), None)).await;
        if r["status"] == "done" {
            return r["app_id"].as_str().unwrap().to_string();
        }
        assert_ne!(r["status"], "failed", "{r}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("build never finished")
}

async fn connect(ws: &Ws) {
    let (s, v, text) = call(
        &ws.app,
        req(Method::PUT, "/api/mail/account", Some(json!({"email": "jordan.sample@example.com", "from_name": "Jordan Sample", "app_password": "abcd efgh ijkl mnop"}))),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(!text.contains("abcd efgh"), "password must never be echoed");
}

async fn contact(ws: &Ws, app_id: &str, email: &str) -> String {
    let (s, v, _) = call(&ws.app, req(Method::POST, "/api/contacts", Some(json!({"app_id": app_id, "name": "Jane Doe", "email": email, "role": "Recruiter"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v["id"].as_str().unwrap().to_string()
}

async fn draft(ws: &Ws, app_id: &str, contact_id: &str, kind: &str) -> Value {
    let (s, v, _) = call(&ws.app, req(Method::POST, "/api/emails/draft", Some(json!({"app_id": app_id, "contact_id": contact_id, "kind": kind})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

async fn send(ws: &Ws, email_id: &str) -> (StatusCode, Value) {
    let (s, v, _) = call(&ws.app, req(Method::POST, &format!("/api/emails/{email_id}/send"), Some(json!({"confirm": true})))).await;
    (s, v)
}

async fn outreach(ws: &Ws) -> Value {
    let (s, v, text) = call(&ws.app, req(Method::GET, "/api/outreach", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert!(!text.contains("abcd efgh"), "password must never be returned");
    v
}


const REC: &str = r#"{"name": "Alex Kim", "title": "Engineering Manager", "org": "Northwind Analytics", "email": "alex@northwind.example",
  "relationship": "Jordan's engineering manager on the Ledgerline team", "known_since": "2023",
  "notes": "He mentored two new hires.", "evidence": ["exp/0/b/0", "exp/0/b/1"]}"#;

async fn add_rec(ws: &Ws) -> String {
    let (s, v, _) = call(&ws.app, req(Method::POST, "/api/recommenders", Some(serde_json::from_str(REC).unwrap()))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v["id"].as_str().unwrap().to_string()
}

async fn generate(ws: &Ws, rec: &str, app: Option<&str>) -> Value {
    let (s, v, _) = call(&ws.app, req(Method::POST, "/api/letters/generate", Some(json!({"recommender_id": rec, "app_id": app})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

#[tokio::test]
async fn bullet_catalog_and_recommender_validation() {
    let ws = workspace(None);
    let (s, v, _) = call(&ws.app, req(Method::GET, "/api/profile/bullets", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v[0]["id"], "exp/0/b/0");
    assert!(v[0]["text"].as_str().unwrap().len() > 20);
    let mut bad: Value = serde_json::from_str(REC).unwrap();
    bad["evidence"] = json!(["exp/42/b/0"]);
    let (s, _, _) = call(&ws.app, req(Method::POST, "/api/recommenders", Some(bad))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let id = add_rec(&ws).await;
    let (_, all, _) = call(&ws.app, req(Method::GET, "/api/letters", None)).await;
    assert_eq!(all["recommenders"][0]["id"], id.as_str());
    let (s, _, _) = call(&ws.app, req(Method::DELETE, &format!("/api/recommenders/{id}"), None)).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn generate_render_and_serve_a_watermarked_draft_then_approve() {
    let ws = workspace(None);
    let app = make_app(&ws.app, "Acme Senior Frontend").await;
    let rec = add_rec(&ws).await;
    let l = generate(&ws, &rec, Some(&app)).await;
    let body = l["body"].as_str().unwrap();
    // jd-title-headline D5: the mission name is never the role.
    assert!(!body.contains("Acme Senior Frontend") && body.contains("Alex Kim") && body.contains("He mentored two new hires."), "{body}");
    let id = l["id"].as_str().unwrap().to_string();

    let (s, r, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{id}/render"), None)).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["watermarked"], true);
    let pdf = r["letter"]["pdf"].as_str().unwrap();
    assert!(pdf.contains("/letters/Jordan-LOR-Alex-Kim-Acme-Senior-Frontend-") && pdf.ends_with(".pdf"), "{pdf}");
    let res = ws.app.clone().oneshot(req(Method::GET, &format!("/letters/{id}/pdf"), None)).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.headers()[header::CONTENT_TYPE], "application/pdf");

    let (s, _, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{id}/approve"), Some(json!({})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "approval needs an explicit confirmation");
    let version = l["updated_ms"].as_u64().unwrap();
    let (s, _, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{id}/approve"), Some(json!({"confirm": true, "version": version - 1})))).await;
    assert_eq!(s, StatusCode::CONFLICT, "approval is bound to the exact text the user saw");
    let (s, v, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{id}/approve"), Some(json!({"confirm": true, "version": version})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "approved");
    let (_, r, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{id}/render"), None)).await;
    assert_eq!(r["watermarked"], false);

    let (s, v, _) = call(&ws.app, req(Method::PATCH, &format!("/api/letters/{id}"), Some(json!({"addressee": "Dear Committee", "body": "Edited"})))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["status"], "draft", "edits revoke approval");
}

#[tokio::test]
async fn send_for_review_attaches_the_draft_and_shares_the_daily_cap() {
    let ws = workspace(None);
    let rec = add_rec(&ws).await;
    let id = generate(&ws, &rec, None).await["id"].as_str().unwrap().to_string();
    let (s, _, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{id}/send"), Some(json!({"confirm": true})))).await;
    assert_eq!(s, StatusCode::CONFLICT, "connect Gmail first");
    connect(&ws).await;
    call(&ws.app, req(Method::PATCH, "/api/mail/settings", Some(json!({"daily_cap": 1})))).await;
    let (s, _, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{id}/send"), Some(json!({})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, v, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{id}/send"), Some(json!({"confirm": true})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "sent_for_review");
    let sent = ws.mailer.sent();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].to_email, "alex@northwind.example");
    assert!(sent[0].attachment.as_ref().unwrap().0.starts_with("Jordan-LOR-Alex-Kim"));
    assert!(sent[0].body.contains("edit") && sent[0].subject.to_lowercase().contains("review"));
    // The shared cap now blocks further sends today.
    let id2 = generate(&ws, &rec, None).await["id"].as_str().unwrap().to_string();
    let (s, _, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{id2}/send"), Some(json!({"confirm": true})))).await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn letter_writes_are_csrf_guarded() {
    let ws = workspace(None);
    let r = Request::builder()
        .method(Method::POST)
        .uri("/api/letters/lor-1-1/approve")
        .header(header::HOST, "127.0.0.1:7878")
        .header("sec-fetch-site", "cross-site")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"confirm": true}).to_string()))
        .unwrap();
    assert_eq!(call(&ws.app, r).await.0, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn letters_are_dated_with_the_viewers_local_date() {
    let ws = workspace(None);
    let rec = add_rec(&ws).await;
    let id = generate(&ws, &rec, None).await["id"].as_str().unwrap().to_string();
    let (s, r, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{id}/render"), Some(json!({"date": "5 December 2026"})))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let pdf = std::path::PathBuf::from(r["letter"]["pdf"].as_str().unwrap());
    let tex = std::fs::read_dir(pdf.parent().unwrap().join("build").join(&id)).unwrap()
        .filter_map(|e| e.ok()).find(|e| e.path().extension().is_some_and(|x| x == "tex")).unwrap().path();
    assert!(std::fs::read_to_string(tex).unwrap().contains("5 December 2026"));
    let (s, _, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{id}/render"), Some(json!({"date": "x\ny"})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "dates are one short line");
}

#[tokio::test]
async fn each_letter_has_its_own_pdf_and_review_copies_are_always_watermarked() {
    let ws = workspace(None);
    connect(&ws).await;
    let rec = add_rec(&ws).await;
    let a = generate(&ws, &rec, None).await;
    let b = generate(&ws, &rec, None).await;
    let (_, ra, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{}/render", a["id"].as_str().unwrap()), None)).await;
    let (_, rb, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{}/render", b["id"].as_str().unwrap()), None)).await;
    assert_ne!(ra["letter"]["pdf"], rb["letter"]["pdf"], "two General letters must not share a file");

    let id = a["id"].as_str().unwrap();
    let v = a["updated_ms"].as_u64().unwrap();
    let (s, _, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{id}/approve"), Some(json!({"confirm": true, "version": v})))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{id}/send"), Some(json!({"confirm": true})))).await;
    assert_eq!(s, StatusCode::OK);
    let pdf = std::path::PathBuf::from(ra["letter"]["pdf"].as_str().unwrap());
    let tex = std::fs::read_dir(pdf.parent().unwrap().join("build").join(id)).unwrap()
        .filter_map(|e| e.ok()).find(|e| e.path().extension().is_some_and(|x| x == "tex")).unwrap().path();
    assert!(std::fs::read_to_string(tex).unwrap().contains("DRAFT prepared by"), "review copies are watermarked even after approval");
}
