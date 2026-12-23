//! Outreach + Inbox HTTP API with a fake mailer, fake keychain and fake polisher.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::Provider;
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
    workspace_with_chat(polisher, None)
}

/// `chat`: the chat provider the editor has (Claude Code, say) when it is not the polisher.
fn workspace_with_chat(polisher: Option<Arc<FakePolisher>>, chat: Option<Arc<dyn Provider>>) -> Ws {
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
    if let Some(chat) = chat {
        state
            .enable_editor(resume::server::EditorConfig { paths: paths.clone(), backups: root.join("profile.backups"), assistant: Some(chat), claude_bin: None })
            .unwrap();
    }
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

#[tokio::test]
async fn gmail_account_is_verified_before_storing_and_never_echoed() {
    let ws = workspace(None);
    assert_eq!(outreach(&ws).await["settings"]["configured"], false);
    ws.mailer.fail_verify(true);
    let (s, _, _) = call(
        &ws.app,
        req(Method::PUT, "/api/mail/account", Some(json!({"email": "jordan.sample@example.com", "from_name": "Jordan", "app_password": "wrong"}))),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(resume::mail::SecretStore::get(&*ws.secrets, "jordan.sample@example.com").unwrap().is_none(), "failed verify stores nothing");
    ws.mailer.fail_verify(false);
    connect(&ws).await;
    let o = outreach(&ws).await;
    assert_eq!(o["settings"]["configured"], true);
    assert_eq!(o["settings"]["email"], "jordan.sample@example.com");
    let (s, _, _) = call(&ws.app, req(Method::DELETE, "/api/mail/account", None)).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert_eq!(outreach(&ws).await["settings"]["configured"], false);
}

#[tokio::test]
async fn draft_edit_send_attaches_the_pdf_and_marks_applied() {
    let ws = workspace(None);
    let app_id = make_app(&ws.app, "Acme Senior Frontend").await;
    // Validation.
    let (s, _, _) = call(&ws.app, req(Method::POST, "/api/contacts", Some(json!({"app_id": app_id, "name": "Jane", "email": "nope"})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _, _) = call(&ws.app, req(Method::POST, "/api/contacts", Some(json!({"app_id": "missing-app", "name": "Jane", "email": "jane@acme.example"})))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    let cid = contact(&ws, &app_id, "jane@acme.example").await;
    let d = draft(&ws, &app_id, &cid, "initial").await;
    assert_eq!(d["status"], "draft");
    assert!(d["body"].as_str().unwrap().contains("Hi Jane,"), "{d}");
    // jd-title-headline D5: the mission name is never the role.
    assert!(!d["subject"].as_str().unwrap().contains("Acme Senior Frontend"), "{d}");
    let eid = d["id"].as_str().unwrap().to_string();

    let (s, v, _) = call(&ws.app, req(Method::PATCH, &format!("/api/emails/{eid}"), Some(json!({"subject": "Hello Jane", "body": "Edited body"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");

    // Sending needs an explicit confirm and a connected account.
    let (s, _, _) = call(&ws.app, req(Method::POST, &format!("/api/emails/{eid}/send"), Some(json!({})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(send(&ws, &eid).await.0, StatusCode::CONFLICT, "connect Gmail first");
    connect(&ws).await;
    let (s, v) = send(&ws, &eid).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["status"], "sent");
    let sent = ws.mailer.sent();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].to_email, "jane@acme.example");
    assert_eq!(sent[0].subject, "Hello Jane");
    assert_eq!(sent[0].attachment.as_ref().unwrap().0, "Jordan-Acme-Senior-Frontend-Resume.pdf");
    // Sent emails are immutable; the application moved to "applied".
    let (s, _, _) = call(&ws.app, req(Method::PATCH, &format!("/api/emails/{eid}"), Some(json!({"subject": "x", "body": "y"})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (_, a, _) = call(&ws.app, req(Method::GET, &format!("/api/applications/{app_id}"), None)).await;
    assert_eq!(a["status"], "applied");
}

#[tokio::test]
async fn the_daily_cap_blocks_extra_sends() {
    let ws = workspace(None);
    connect(&ws).await;
    let (s, _, _) = call(&ws.app, req(Method::PATCH, "/api/mail/settings", Some(json!({"daily_cap": 1})))).await;
    assert_eq!(s, StatusCode::OK);
    let app_id = make_app(&ws.app, "Cap Co Role").await;
    let c1 = contact(&ws, &app_id, "a@cap.co").await;
    let c2 = contact(&ws, &app_id, "b@cap.co").await;
    let e1 = draft(&ws, &app_id, &c1, "initial").await["id"].as_str().unwrap().to_string();
    let e2 = draft(&ws, &app_id, &c2, "initial").await["id"].as_str().unwrap().to_string();
    assert_eq!(send(&ws, &e1).await.0, StatusCode::OK);
    let (s, v) = send(&ws, &e2).await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS, "{v}");
    assert_eq!(ws.mailer.sent().len(), 1);
}

#[tokio::test]
async fn inbox_check_records_replies_with_sentiment_and_moves_status() {
    let ws = workspace(None);
    connect(&ws).await;
    let a1 = make_app(&ws.app, "Acme Senior Frontend").await;
    let a2 = make_app(&ws.app, "Beta Full Stack").await;
    let c1 = contact(&ws, &a1, "jane@acme.example").await;
    let c2 = contact(&ws, &a2, "sam@beta.io").await;
    let e1 = draft(&ws, &a1, &c1, "initial").await["id"].as_str().unwrap().to_string();
    let e2 = draft(&ws, &a2, &c2, "initial").await["id"].as_str().unwrap().to_string();
    send(&ws, &e1).await;
    send(&ws, &e2).await;
    let first_id = ws.mailer.sent_ids()[0].clone();
    let now = resume::tracker::now_ms();
    ws.mailer.push_inbox(Incoming {
        from: "Jane Doe <jane@acme.example>".into(),
        subject: "Re: hello".into(),
        body: "Thanks Jordan! Are you available for a 30 minute call next week?".into(),
        message_id: "<in-1@acme.com>".into(),
        in_reply_to: Some(first_id),
        received_ms: now + 1000,
    });
    ws.mailer.push_inbox(Incoming {
        from: "sam@beta.io".into(),
        subject: "Re: hello".into(),
        body: "Unfortunately we have decided to move forward with other candidates.".into(),
        message_id: "<in-2@beta.io>".into(),
        in_reply_to: None,
        received_ms: now + 2000,
    });
    ws.mailer.push_inbox(Incoming {
        from: "news@shop.example".into(),
        subject: "Sale".into(),
        body: "50% off".into(),
        message_id: "<spam@shop>".into(),
        in_reply_to: None,
        received_ms: now + 3000,
    });
    let (s, v, _) = call(&ws.app, req(Method::POST, "/api/inbox/check", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["new"], 2, "only contacts' replies count");
    let (_, v, _) = call(&ws.app, req(Method::POST, "/api/inbox/check", None)).await;
    assert_eq!(v["new"], 0, "deduplicated");

    let o = outreach(&ws).await;
    let replies = o["replies"].as_array().unwrap();
    assert_eq!(replies.len(), 2);
    assert_eq!(o["unseen_replies"], 2);
    let label_of = |app: &str| replies.iter().find(|r| r["app_id"] == app).unwrap()["sentiment"]["label"].clone();
    assert_eq!(label_of(&a1), "interview");
    assert_eq!(label_of(&a2), "rejection");
    let (_, x, _) = call(&ws.app, req(Method::GET, &format!("/api/applications/{a1}"), None)).await;
    assert_eq!(x["status"], "interview");
    let (_, y, _) = call(&ws.app, req(Method::GET, &format!("/api/applications/{a2}"), None)).await;
    assert_eq!(y["status"], "applied", "rejections are flagged, never applied automatically (review fix)");

    let rid = replies[0]["id"].as_str().unwrap();
    let (s, _, _) = call(&ws.app, req(Method::POST, &format!("/api/replies/{rid}/seen"), None)).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert_eq!(outreach(&ws).await["unseen_replies"], 1);

    let (s, p, _) = call(&ws.app, req(Method::GET, "/api/sentiment", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(p["summary"]["contacted"], 2);
    assert_eq!(p["summary"]["replied"], 2);
    assert_eq!(p["summary"]["by_label"]["interview"], 1);
    assert_eq!(p["summary"]["by_label"]["rejection"], 1);
}

#[tokio::test]
async fn follow_ups_become_due_and_thread_onto_the_original() {
    let ws = workspace(None);
    connect(&ws).await;
    let (s, _, _) = call(&ws.app, req(Method::PATCH, "/api/mail/settings", Some(json!({"follow_up_days": 0})))).await;
    assert_eq!(s, StatusCode::OK);
    let a = make_app(&ws.app, "Gamma Web").await;
    let c = contact(&ws, &a, "kim@gamma.dev").await;
    let e = draft(&ws, &a, &c, "initial").await;
    send(&ws, e["id"].as_str().unwrap()).await;
    let o = outreach(&ws).await;
    assert_eq!(o["due_follow_ups"].as_array().unwrap().len(), 1, "{o}");
    let f = draft(&ws, &a, &c, "follow_up").await;
    assert!(f["subject"].as_str().unwrap().starts_with("Re: "), "{f}");
    assert_eq!(f["in_reply_to"], json!(ws.mailer.sent_ids()[0]));
    assert!(outreach(&ws).await["due_follow_ups"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn polish_keeps_facts_or_keeps_the_original() {
    let pol = Arc::new(FakePolisher::default());
    let ws = workspace(Some(pol.clone()));
    let a = make_app(&ws.app, "Delta Frontend").await;
    let c = contact(&ws, &a, "lee@delta.io").await;
    let d = draft(&ws, &a, &c, "initial").await;
    let eid = d["id"].as_str().unwrap().to_string();
    let original_body = d["body"].as_str().unwrap().to_string();

    *pol.0.lock().unwrap() = Some(("Delta role".into(), "Hi Lee, with 12 years of experience...".into()));
    let (s, v, _) = call(&ws.app, req(Method::POST, &format!("/api/emails/{eid}/polish"), None)).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let o = outreach(&ws).await;
    let e = o["emails"].as_array().unwrap().iter().find(|e| e["id"] == eid.as_str()).unwrap().clone();
    assert_eq!(e["body"], original_body, "rejected polish leaves the draft untouched");

    // The contact is Jane Doe: greeting someone else is a name the draft and profile don't have.
    *pol.0.lock().unwrap() = Some(("Frontend role at Delta".into(), "Hi Lee,\n\nShort and warm.\n\nThanks,\nJordan Sample".into()));
    let (s, v, _) = call(&ws.app, req(Method::POST, &format!("/api/emails/{eid}/polish"), None)).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert!(v["error"].as_str().unwrap().contains("Lee"), "{v}");

    *pol.0.lock().unwrap() = Some(("Frontend role at Delta".into(), "Hi Jane,\n\nShort and warm.\n\nThanks,\nJordan Sample".into()));
    let (s, v, _) = call(&ws.app, req(Method::POST, &format!("/api/emails/{eid}/polish"), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["polished"], true);
    assert_eq!(v["subject"], "Frontend role at Delta");

    let ws2 = workspace(None);
    let a2 = make_app(&ws2.app, "Eps Role").await;
    let c2 = contact(&ws2, &a2, "x@eps.io").await;
    let id2 = draft(&ws2, &a2, &c2, "initial").await["id"].as_str().unwrap().to_string();
    let (s, v, _) = call(&ws2.app, req(Method::POST, &format!("/api/emails/{id2}/polish"), None)).await;
    assert_eq!(s, StatusCode::CONFLICT, "no API key configured: {v}");
    // desktop-ai-provider 7.2: plain copy pointing at Settings, no environment variable.
    assert_eq!(v["error"], resume::ai::copy::AI_OFF);
}

/// Polish runs on the chosen AI provider (desktop-ai-provider D1, migration plan): with AI on
/// through Claude Code and no API key, Polish is offered and reaches that provider; it is never
/// refused for a missing key.
#[tokio::test]
async fn polish_runs_on_the_chosen_provider_without_an_api_key() {
    let chat = Arc::new(FakePolisher::default());
    let ws = workspace_with_chat(None, Some(chat.clone() as Arc<dyn Provider>));
    assert_eq!(outreach(&ws).await["settings"]["polish_available"], true);
    let a = make_app(&ws.app, "Zeta Role").await;
    let c = contact(&ws, &a, "x@zeta.io").await;
    let id = draft(&ws, &a, &c, "initial").await["id"].as_str().unwrap().to_string();
    *chat.0.lock().unwrap() = Some(("Zeta role".into(), "Hello,\n\nShort and warm.\n\nThanks,\nJordan Sample".into()));
    let (s, v, _) = call(&ws.app, req(Method::POST, &format!("/api/emails/{id}/polish"), None)).await;
    assert_ne!(s, StatusCode::CONFLICT, "{v}");
    assert_ne!(v["error"], resume::ai::copy::AI_OFF, "{v}");
    assert!(chat.0.lock().unwrap().is_some());
    assert_eq!((s, v["polished"].clone()), (StatusCode::OK, json!(true)), "{v}");
}

#[tokio::test]
async fn outreach_writes_are_csrf_guarded() {
    let ws = workspace(None);
    let r = Request::builder()
        .method(Method::PUT)
        .uri("/api/mail/account")
        .header(header::HOST, "127.0.0.1:7878")
        .header(header::ORIGIN, "https://evil.example")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"email": "a@b.co", "from_name": "x", "app_password": "y"}).to_string()))
        .unwrap();
    assert_eq!(call(&ws.app, r).await.0, StatusCode::FORBIDDEN);
    let r = Request::builder()
        .method(Method::POST)
        .uri("/api/emails/e-1/send")
        .header(header::HOST, "127.0.0.1:7878")
        .header("sec-fetch-site", "cross-site")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"confirm": true}).to_string()))
        .unwrap();
    assert_eq!(call(&ws.app, r).await.0, StatusCode::FORBIDDEN);
}

// ------------------------------------------------------------------ review fixes (ECC security review)

#[tokio::test]
async fn concurrent_sends_cannot_exceed_the_daily_cap() {
    let ws = workspace(None);
    connect(&ws).await;
    call(&ws.app, req(Method::PATCH, "/api/mail/settings", Some(json!({"daily_cap": 1})))).await;
    let a = make_app(&ws.app, "Race Co Role").await;
    let mut ids = vec![];
    for i in 0..6 {
        let c = contact(&ws, &a, &format!("p{i}@race.co")).await;
        ids.push(draft(&ws, &a, &c, "initial").await["id"].as_str().unwrap().to_string());
    }
    let sends = ids.iter().map(|id| {
        let app = ws.app.clone();
        let id = id.clone();
        tokio::spawn(async move {
            app.oneshot(req(Method::POST, &format!("/api/emails/{id}/send"), Some(json!({"confirm": true})))).await.unwrap().status()
        })
    });
    let statuses: Vec<StatusCode> = futures_join(sends).await;
    assert_eq!(statuses.iter().filter(|s| **s == StatusCode::OK).count(), 1, "{statuses:?}");
    assert_eq!(ws.mailer.sent().len(), 1);
}

#[tokio::test]
async fn one_draft_is_never_sent_twice() {
    let ws = workspace(None);
    connect(&ws).await;
    let a = make_app(&ws.app, "Twice Co Role").await;
    let c = contact(&ws, &a, "x@twice.co").await;
    let id = draft(&ws, &a, &c, "initial").await["id"].as_str().unwrap().to_string();
    let sends = (0..8).map(|_| {
        let app = ws.app.clone();
        let id = id.clone();
        tokio::spawn(async move {
            app.oneshot(req(Method::POST, &format!("/api/emails/{id}/send"), Some(json!({"confirm": true})))).await.unwrap().status()
        })
    });
    let statuses = futures_join(sends).await;
    assert_eq!(statuses.iter().filter(|s| **s == StatusCode::OK).count(), 1, "{statuses:?}");
    assert_eq!(ws.mailer.sent().len(), 1);
}

async fn futures_join(tasks: impl Iterator<Item = tokio::task::JoinHandle<StatusCode>>) -> Vec<StatusCode> {
    let mut out = vec![];
    for t in tasks.collect::<Vec<_>>() {
        out.push(t.await.unwrap());
    }
    out
}

#[tokio::test]
async fn a_future_dated_reply_cannot_stall_inbox_polling() {
    let ws = workspace(None);
    connect(&ws).await;
    let a = make_app(&ws.app, "Clock Co Role").await;
    let c = contact(&ws, &a, "spoof@clock.co").await;
    let e = draft(&ws, &a, &c, "initial").await["id"].as_str().unwrap().to_string();
    send(&ws, &e).await;
    let now = resume::tracker::now_ms();
    ws.mailer.push_inbox(Incoming {
        from: "spoof@clock.co".into(),
        subject: "Re".into(),
        body: "hi".into(),
        message_id: "<future@x>".into(),
        in_reply_to: None,
        received_ms: 4_102_444_800_000, // 2100
    });
    let (_, v, _) = call(&ws.app, req(Method::POST, "/api/inbox/check", None)).await;
    assert_eq!(v["new"], 1);
    ws.mailer.push_inbox(Incoming {
        from: "spoof@clock.co".into(),
        subject: "Re".into(),
        body: "a normal follow-up reply".into(),
        message_id: "<normal@x>".into(),
        in_reply_to: None,
        received_ms: now + 5_000,
    });
    let (_, v, _) = call(&ws.app, req(Method::POST, "/api/inbox/check", None)).await;
    assert_eq!(v["new"], 1, "polling still sees new mail after a future-dated message");
    let o = outreach(&ws).await;
    assert!(o["replies"].as_array().unwrap().iter().all(|r| r["received_ms"].as_u64().unwrap() <= resume::tracker::now_ms()), "dates are clamped to now");
}

#[tokio::test]
async fn an_inbox_interview_reply_records_one_interview_feedback_event() {
    let ws = workspace(None);
    connect(&ws).await;
    let a1 = make_app(&ws.app, "Acme Senior Frontend").await;
    let c1 = contact(&ws, &a1, "jane@acme.example").await;
    let e1 = draft(&ws, &a1, &c1, "initial").await["id"].as_str().unwrap().to_string();
    send(&ws, &e1).await;
    let sent = ws.mailer.sent_ids()[0].clone();
    let now = resume::tracker::now_ms();
    for (i, body) in ["Are you available for a 30 minute call next week?", "Could we schedule an interview call on Monday?"].iter().enumerate() {
        ws.mailer.push_inbox(Incoming {
            from: "Jane Doe <jane@acme.example>".into(),
            subject: "Re: hello".into(),
            body: (*body).into(),
            message_id: format!("<in-{i}@acme.com>"),
            in_reply_to: Some(sent.clone()),
            received_ms: now + 1000 + i as u64,
        });
        let (s, v, _) = call(&ws.app, req(Method::POST, "/api/inbox/check", None)).await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }
    let (s, list, _) = call(&ws.app, req(Method::GET, "/api/feedback", None)).await;
    assert_eq!(s, StatusCode::OK, "{list}");
    let kinds: Vec<&str> = list["events"].as_array().unwrap().iter().filter(|e| e["app_id"] == a1.as_str()).map(|e| e["kind"].as_str().unwrap()).collect();
    // Built from a pasted JD (Build), the sent email moved it to Applied, the reply to Interview.
    assert_eq!(kinds, vec!["build", "apply", "interview"]);
}

/// desktop-shell-macos D4: a new reply raises a native notification naming the mission only, and a
/// move to Interview raises one too; neither carries the email's sender, subject or text.
#[tokio::test]
async fn a_new_reply_raises_a_native_notification_without_email_content() {
    use resume::scheduler::notify::{self, Native};
    use std::sync::{Arc, Mutex};
    let got: Arc<Mutex<Vec<Native>>> = Arc::default();
    let sink = got.clone();
    notify::set_native_sink(Some(Arc::new(move |n: Native| sink.lock().unwrap().push(n))));
    let ws = workspace(None);
    connect(&ws).await;
    let a1 = make_app(&ws.app, "Zenith Native Notify Engineer").await;
    let c1 = contact(&ws, &a1, "jane@acme.example").await;
    let e1 = draft(&ws, &a1, &c1, "initial").await["id"].as_str().unwrap().to_string();
    send(&ws, &e1).await;
    let sent = ws.mailer.sent_ids()[0].clone();
    ws.mailer.push_inbox(Incoming {
        from: "Jane Doe <jane@acme.example>".into(),
        subject: "Re: hello secret-subject".into(),
        body: "Could we schedule an interview call on Monday? secret-body".into(),
        message_id: "<native-1@acme.com>".into(),
        in_reply_to: Some(sent),
        received_ms: resume::tracker::now_ms() + 1000,
    });
    let (s, v, _) = call(&ws.app, req(Method::POST, "/api/inbox/check", None)).await;
    notify::set_native_sink(None);
    assert_eq!(s, StatusCode::OK, "{v}");
    let got = got.lock().unwrap().clone();
    let mine: Vec<&Native> = got.iter().filter(|n| n.app_id.as_deref() == Some(a1.as_str())).collect();
    assert_eq!(mine.len(), 2, "{got:?}");
    assert_eq!(mine[0].title, "New reply");
    assert_eq!(mine[1].title, "Moved to Interview");
    for n in &mine {
        assert!(n.body.contains("Zenith Native Notify Engineer"), "{n:?}");
        for leak in ["jane", "Jane", "secret-subject", "secret-body", "schedule"] {
            assert!(!n.title.contains(leak) && !n.body.contains(leak), "{leak} in {n:?}");
        }
    }
}
