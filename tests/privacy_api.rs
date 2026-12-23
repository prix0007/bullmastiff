//! P6 T1: export everything, delete everything, and the audit log, over the HTTP API.
//! Every test runs on its own temporary data directory (never data/) with a fake mailer.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::{Output, Paths, Report, TailorOpts};
use resume::mail::{Account, FakeMailer, Mailer, MemorySecrets, Outgoing};
use resume::outreach::Incoming;
use resume::server::{router, AccountConfig, AppConfig, AppState, EditorConfig, OutreachConfig, PrivacyConfig};
use resume::store::audit::{AuditKind, AuditOutcome};
use resume::store::privacy::DELETE_PHRASE;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// A mailer that can be told to fail (the real transport's errors, without the network).
#[derive(Default)]
struct Switchable {
    inner: FakeMailer,
    fail: AtomicBool,
}

impl Mailer for Switchable {
    fn send(&self, a: &Account, o: &Outgoing) -> anyhow::Result<String> {
        if self.fail.load(Ordering::SeqCst) {
            anyhow::bail!("SMTP said no");
        }
        self.inner.send(a, o)
    }
    fn fetch_since(&self, a: &Account, since_ms: u64, wanted: &dyn Fn(&str, Option<&str>) -> bool) -> anyhow::Result<Vec<Incoming>> {
        self.inner.fetch_since(a, since_ms, wanted)
    }
    fn verify(&self, a: &Account) -> anyhow::Result<()> {
        self.inner.verify(a)
    }
}

struct Ws {
    dir: tempfile::TempDir,
    app: Router,
    mailer: Arc<Switchable>,
}

impl Ws {
    fn data(&self) -> PathBuf {
        self.dir.path().join("data")
    }
    fn db(&self) -> resume::store::SharedStore {
        resume::store::SharedStore::open(&self.data().join("resume.db")).unwrap()
    }
}

fn workspace() -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::copy(fixtures().join("profile.toml"), data.join("profile.toml")).unwrap();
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
        let report = Report { match_pct: 80.0, ..Default::default() };
        Ok(Output { stem, pdf, tex, report_txt, report })
    });
    let cfg = AppConfig {
        store: resume::store::import::open_data_dir(&data).unwrap().store,
        jobs_dir: root.join("jobs"),
        out_dir: out_dir.clone(),
        builder,
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let state = AppState::new(cfg).unwrap();
    let mut paths = Paths::new(&data.join("profile.toml"), &data.join("lexicon.txt"));
    paths.out = out_dir;
    paths.jobs = root.join("jobs");
    state.enable_editor(EditorConfig { paths: paths.clone(), backups: data.join("profile.backups"), assistant: None, claude_bin: None }).unwrap();
    state.enable_account(AccountConfig { profile: data.join("profile.toml") }).unwrap();
    let mailer = Arc::new(Switchable::default());
    state
        .enable_outreach(OutreachConfig {
            paths,
            mailer: mailer.clone(),
            secrets: Arc::new(MemorySecrets::default()),
            polisher: None,
            poll_every: None,
        })
        .unwrap();
    state.enable_privacy(PrivacyConfig { data_dir: data.clone(), profile: data.join("profile.toml") }).unwrap();
    Ws { dir, app: router(state), mailer }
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

async fn sign_in(ws: &Ws) {
    let (s, v, _) = call(&ws.app, req(Method::PUT, "/api/account", Some(json!({"name": "Ada Lovelace", "email": "ada@example.com"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

async fn make_app(ws: &Ws, job: &str) -> String {
    let jd = std::fs::read_to_string(fixtures().join("jd-frontend.txt")).unwrap();
    let (s, v, _) = call(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": jd, "job": job})))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let id = v["run_id"].as_str().unwrap().to_string();
    for _ in 0..300 {
        let (_, r, _) = call(&ws.app, req(Method::GET, &format!("/api/runs/{id}"), None)).await;
        if r["status"] == "done" {
            return r["app_id"].as_str().unwrap().to_string();
        }
        assert_ne!(r["status"], "failed", "{r}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("build never finished")
}

async fn connect_mail(ws: &Ws) {
    let (s, v, _) = call(
        &ws.app,
        req(Method::PUT, "/api/mail/account", Some(json!({"email": "jordan.sample@example.com", "from_name": "Jordan", "app_password": "abcd efgh ijkl mnop"}))),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

/// A draft email to a new contact for `app_id`; returns the email id.
async fn draft_email(ws: &Ws, app_id: &str) -> String {
    let (s, c, _) = call(&ws.app, req(Method::POST, "/api/contacts", Some(json!({"app_id": app_id, "name": "Jane Doe", "email": "jane@acme.io", "role": "Recruiter"})))).await;
    assert_eq!(s, StatusCode::OK, "{c}");
    let (s, e, _) =
        call(&ws.app, req(Method::POST, "/api/emails/draft", Some(json!({"app_id": app_id, "contact_id": c["id"], "kind": "initial"})))).await;
    assert_eq!(s, StatusCode::OK, "{e}");
    e["id"].as_str().unwrap().to_string()
}

async fn audit(ws: &Ws, query: &str) -> Value {
    let (s, v, _) = call(&ws.app, req(Method::GET, &format!("/api/audit-log{query}"), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

fn kinds(page: &Value) -> Vec<String> {
    page["entries"].as_array().unwrap().iter().map(|e| e["kind"].as_str().unwrap().to_string()).collect()
}

/// Every file under `dir`, relative, sorted.
fn tree(dir: &Path) -> Vec<String> {
    fn walk(base: &Path, d: &Path, out: &mut Vec<String>) {
        for e in std::fs::read_dir(d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                walk(base, &p, out);
            } else {
                out.push(p.strip_prefix(base).unwrap().display().to_string());
            }
        }
    }
    let mut out = vec![];
    walk(dir, dir, &mut out);
    out.sort();
    out
}

// ------------------------------------------------------------------ export

#[tokio::test]
async fn export_returns_every_table_and_the_profile_without_secrets() {
    let ws = workspace();
    sign_in(&ws).await;
    let app_id = make_app(&ws, "Acme Senior Frontend").await;
    ws.db().with(|s| s.settings().set("anthropic_api_key", &json!("sk-ant-TEST-not-a-key"))).unwrap();
    ws.db().with(|s| s.settings().set("theme", &json!("dark"))).unwrap();

    let res = ws.app.clone().oneshot(req(Method::POST, "/api/export?format=json", None)).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let disposition = res.headers()[header::CONTENT_DISPOSITION].to_str().unwrap().to_string();
    assert!(disposition.starts_with("attachment;") && disposition.contains("resume-export-") && disposition.ends_with(".json\""), "{disposition}");
    let text = String::from_utf8(res.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
    let v: Value = serde_json::from_str(&text).unwrap();

    assert_eq!(v["format"], "resume-export/1");
    assert!(v["exported_ms"].as_u64().unwrap() > 0);
    assert_eq!(v["schema_version"], resume::store::migrations::MIGRATIONS.last().unwrap().version);
    assert_eq!(v["profile_toml"], std::fs::read_to_string(ws.data().join("profile.toml")).unwrap());
    let tables = v["tables"].as_object().unwrap();
    let in_db: Vec<String> = ws
        .db()
        .with(|s| {
            // Ordinary tables only: the job index's FTS5 table and its shadow tables are derived
            // data the app rebuilds (job-index phase B), not exported.
            let mut stmt = s.conn().prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations'")?;
            let names = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
            Ok(names)
        })
        .unwrap();
    for t in &in_db {
        assert!(tables.contains_key(t), "table {t} is exported");
    }
    assert_eq!(tables.len(), in_db.len(), "only store tables: {:?}", tables.keys().collect::<Vec<_>>());
    let apps = tables["applications"].as_array().unwrap();
    assert_eq!(apps.len(), 1);
    assert_eq!(apps[0]["id"], app_id.as_str());
    assert_eq!(tables["account"][0]["email"], "ada@example.com");
    assert!(tables["settings"].as_array().unwrap().iter().any(|r| r["key"] == "theme"), "ordinary settings are exported");
    assert!(!text.contains("sk-ant-TEST-not-a-key") && !text.contains("anthropic_api_key"), "secrets are never exported");
    assert!(!text.contains("abcd efgh"), "no mail password");

    let page = audit(&ws, "?kind=export").await;
    assert_eq!(kinds(&page), vec!["export"], "the export is audited");
}

#[tokio::test]
async fn export_includes_the_built_documents() {
    // Spec privacy-data "Full export": the archive holds the built documents too.
    let ws = workspace();
    sign_in(&ws).await;
    let app_id = make_app(&ws, "Acme Senior Frontend").await;
    // A stray file in output/ that no application owns is not exported.
    std::fs::write(ws.dir.path().join("output").join("stray.pdf"), b"%PDF stray").unwrap();

    let (s, v, text) = call(&ws.app, req(Method::POST, "/api/export?format=json", None)).await;
    assert_eq!(s, StatusCode::OK, "{text}");
    let docs = v["documents"].as_array().unwrap_or_else(|| panic!("documents in the bundle: {:?}", v.as_object().map(|o| o.keys().collect::<Vec<_>>())));
    assert_eq!(docs.len(), 1, "{docs:?}");
    assert_eq!(docs[0]["app_id"], app_id.as_str());
    assert_eq!(docs[0]["file"], format!("Jordan-{}-Resume.pdf", resume::engine::slugify("Acme Senior Frontend")));
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD.decode(docs[0]["base64"].as_str().unwrap()).unwrap();
    assert_eq!(bytes, b"%PDF-1.4 fake", "the built PDF round-trips");
    assert!(!text.contains("stray"), "only documents an application owns");
}

#[tokio::test]
async fn export_is_a_change_behind_the_first_run_gate_and_csrf_guard() {
    let ws = workspace();
    let (s, _, _) = call(&ws.app, req(Method::POST, "/api/export?format=json", None)).await;
    assert_eq!(s, StatusCode::PRECONDITION_REQUIRED);
    sign_in(&ws).await;
    let r = Request::builder()
        .method(Method::POST)
        .uri("/api/export?format=json")
        .header(header::HOST, "127.0.0.1:7878")
        .header(header::ORIGIN, "http://evil.example")
        .body(Body::empty())
        .unwrap();
    let (s, _, _) = call(&ws.app, r).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "a cross-origin page can't pull the export");
}

#[tokio::test]
async fn a_failed_export_writes_nothing_and_says_what_to_fix() {
    let ws = workspace();
    sign_in(&ws).await;
    make_app(&ws, "Acme Senior Frontend").await;
    // An unreadable profile: a directory where profile.toml should be.
    let profile = ws.data().join("profile.toml");
    std::fs::remove_file(&profile).unwrap();
    std::fs::create_dir(&profile).unwrap();
    let before = tree(&ws.data());

    let (s, v, _) = call(&ws.app, req(Method::POST, "/api/export?format=json", None)).await;
    assert!(s.is_server_error(), "{s} {v}");
    let err = v["error"].as_str().unwrap();
    assert!(err.contains("export failed") && err.contains("nothing was written"), "{err}");
    assert!(err.contains("profile.toml"), "the error names the file to fix: {err}");
    let after = tree(&ws.data());
    let no_db = |t: &[String]| t.iter().filter(|f| !f.starts_with("resume.db")).cloned().collect::<Vec<_>>();
    assert_eq!(no_db(&before), no_db(&after), "no partial archive is left behind");
    assert!(!ws.data().join("backups").exists());
    assert_eq!(kinds(&audit(&ws, "?kind=export").await), Vec::<String>::new(), "a failed export is not audited as done");
}

// ------------------------------------------------------------------ delete everything

#[tokio::test]
async fn delete_all_needs_the_exact_typed_phrase() {
    let ws = workspace();
    sign_in(&ws).await;
    make_app(&ws, "Acme Senior Frontend").await;
    let before = tree(&ws.data());
    for body in [None, Some(json!({})), Some(json!({"confirm": "yes"})), Some(json!({"confirm": DELETE_PHRASE.to_uppercase()})), Some(json!({"confirm": format!(" {DELETE_PHRASE}x")}))] {
        let (s, v, _) = call(&ws.app, req(Method::POST, "/api/delete-all", body.clone())).await;
        assert!(s == StatusCode::BAD_REQUEST || s == StatusCode::UNSUPPORTED_MEDIA_TYPE || s == StatusCode::UNPROCESSABLE_ENTITY, "{body:?}: {s} {v}");
        if s == StatusCode::BAD_REQUEST {
            assert!(v["error"].as_str().unwrap().contains(DELETE_PHRASE), "the error names the phrase to type: {v}");
        }
    }
    let (_, apps, _) = call(&ws.app, req(Method::GET, "/api/applications", None)).await;
    assert_eq!(apps.as_array().unwrap().len(), 1, "nothing was removed");
    assert!(!ws.data().join("backups").exists(), "no backup either");
    let after = tree(&ws.data());
    assert_eq!(before.iter().filter(|f| !f.starts_with("resume.db")).collect::<Vec<_>>(), after.iter().filter(|f| !f.starts_with("resume.db")).collect::<Vec<_>>());
}

#[tokio::test]
async fn delete_all_backs_up_first_clears_the_store_and_returns_to_first_run() {
    let ws = workspace();
    sign_in(&ws).await;
    let app_id = make_app(&ws, "Acme Senior Frontend").await;
    connect_mail(&ws).await;
    draft_email(&ws, &app_id).await;
    let profile_before = std::fs::read_to_string(ws.data().join("profile.toml")).unwrap();

    let (s, v, _) = call(&ws.app, req(Method::POST, "/api/delete-all", Some(json!({"confirm": DELETE_PHRASE})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["first_run"], true);
    assert!(v["removed"]["applications"].as_u64().unwrap() >= 1, "{v}");

    // The backup came first, under data/backups/<ts>/, and holds everything that was deleted.
    let backup = PathBuf::from(v["backup"].as_str().unwrap());
    assert_eq!(backup.parent().unwrap().canonicalize().unwrap(), ws.data().join("backups").canonicalize().unwrap());
    for f in ["resume.db", "export.json", "profile.toml"] {
        assert!(backup.join(f).is_file(), "backup has {f}: {:?}", tree(&backup));
    }
    let saved = resume::store::Store::open(&backup.join("resume.db")).unwrap();
    assert_eq!(saved.applications().list().unwrap().len(), 1, "the backup database holds the application");
    assert_eq!(saved.outreach().contacts().unwrap().len(), 1);
    let bundle: Value = serde_json::from_str(&std::fs::read_to_string(backup.join("export.json")).unwrap()).unwrap();
    assert_eq!(bundle["tables"]["applications"].as_array().unwrap().len(), 1);

    // The store is empty and the app is back at the first-run gate.
    let (_, apps, _) = call(&ws.app, req(Method::GET, "/api/applications", None)).await;
    assert_eq!(apps, json!([]));
    let (_, acct, _) = call(&ws.app, req(Method::GET, "/api/account", None)).await;
    assert_eq!(acct["account"], Value::Null);
    let (s, _, _) = call(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": "React engineer", "job": "Gate Co"})))).await;
    assert_eq!(s, StatusCode::PRECONDITION_REQUIRED, "first-run gate again");
    let (_, o, _) = call(&ws.app, req(Method::GET, "/api/outreach", None)).await;
    assert_eq!(o["contacts"], json!([]), "{o}");
    let fresh = ws.db();
    assert!(fresh.with(|s| s.account().get()).unwrap().is_none(), "cleared in the database too");
    assert!(fresh.with(|s| s.outreach().contacts()).unwrap().is_empty());

    // Only the deletion's own audit entry remains; the profile file is kept.
    let page = audit(&ws, "").await;
    assert_eq!(kinds(&page), vec!["delete"], "{page}");
    assert!(!page["entries"][0]["summary"].as_str().unwrap().is_empty());
    assert_eq!(std::fs::read_to_string(ws.data().join("profile.toml")).unwrap(), profile_before);
}

#[tokio::test]
async fn two_deletes_make_two_backups() {
    let ws = workspace();
    sign_in(&ws).await;
    let (s, a, _) = call(&ws.app, req(Method::POST, "/api/delete-all", Some(json!({"confirm": DELETE_PHRASE})))).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    sign_in(&ws).await;
    let (s, b, _) = call(&ws.app, req(Method::POST, "/api/delete-all", Some(json!({"confirm": DELETE_PHRASE})))).await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_ne!(a["backup"], b["backup"], "a backup is never overwritten");
}

#[tokio::test]
async fn delete_all_deletes_nothing_when_the_backup_cannot_be_written() {
    let ws = workspace();
    sign_in(&ws).await;
    make_app(&ws, "Acme Senior Frontend").await;
    // backups/ can't be created: a regular file is in the way.
    std::fs::write(ws.data().join("backups"), b"in the way").unwrap();

    let (s, v, _) = call(&ws.app, req(Method::POST, "/api/delete-all", Some(json!({"confirm": DELETE_PHRASE})))).await;
    assert!(s.is_server_error(), "{s} {v}");
    let err = v["error"].as_str().unwrap();
    assert!(err.contains("backup") && err.contains("nothing was deleted"), "{err}");

    let (_, apps, _) = call(&ws.app, req(Method::GET, "/api/applications", None)).await;
    assert_eq!(apps.as_array().unwrap().len(), 1, "the application is still there");
    let (_, acct, _) = call(&ws.app, req(Method::GET, "/api/account", None)).await;
    assert_eq!(acct["account"]["email"], "ada@example.com", "still signed in: {acct}");
    assert!(ws.db().with(|s| s.account().get()).unwrap().is_some(), "the database still holds the account");
    assert!(!kinds(&audit(&ws, "").await).contains(&"delete".to_string()), "no delete was recorded");
    assert!(ws.data().join("backups").is_file(), "the file in the way is left alone");
}

#[test]
fn a_backup_that_fails_midway_removes_its_partial_directory() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    let store = resume::store::Store::open(&data.join("resume.db")).unwrap();
    // The database copy succeeds, then reading the profile fails: it is a directory.
    let profile = data.join("profile.toml");
    std::fs::create_dir(&profile).unwrap();

    let err = resume::store::privacy::backup(&store, &data, &profile).unwrap_err();
    let msg = format!("{err:#}");
    assert!(msg.contains("nothing was deleted"), "{msg}");
    let left: Vec<_> = std::fs::read_dir(data.join("backups")).unwrap().map(|e| e.unwrap().path()).collect();
    assert!(left.is_empty(), "the partial backup was removed: {left:?}");
}

// ------------------------------------------------------------------ audit log API and hooks

#[tokio::test]
async fn profile_edits_are_audited_without_their_text() {
    let ws = workspace();
    sign_in(&ws).await;
    let (s, v, _) = call(&ws.app, req(Method::POST, "/api/profile/ops", Some(json!({"op": "set_text", "id": "exp/0/b/0", "text": "Secret new bullet text"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, _, _) = call(&ws.app, req(Method::POST, "/api/profile/undo", None)).await;
    assert_eq!(s, StatusCode::OK);
    let page = audit(&ws, "?kind=profile_edit").await;
    assert_eq!(kinds(&page), vec!["profile_edit", "profile_edit"], "{page}");
    let text = page.to_string();
    assert!(text.contains("exp/0/b/0") && text.contains("set_text") && text.to_lowercase().contains("undo"), "{text}");
    assert!(!text.contains("Secret new bullet text"), "no profile text in the log");
}

#[tokio::test]
async fn sends_are_audited_with_their_outcome_and_no_contact_details() {
    let ws = workspace();
    sign_in(&ws).await;
    let app_id = make_app(&ws, "Acme Senior Frontend").await;
    connect_mail(&ws).await;
    let ok = draft_email(&ws, &app_id).await;
    let (s, v, _) = call(&ws.app, req(Method::POST, &format!("/api/emails/{ok}/send"), Some(json!({"confirm": true})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    ws.mailer.fail.store(true, Ordering::SeqCst);
    let (s, c, _) = call(&ws.app, req(Method::POST, "/api/contacts", Some(json!({"app_id": app_id, "name": "Sam Roe", "email": "sam@acme.io", "role": "CTO"})))).await;
    assert_eq!(s, StatusCode::OK, "{c}");
    let (_, e, _) = call(&ws.app, req(Method::POST, "/api/emails/draft", Some(json!({"app_id": app_id, "contact_id": c["id"], "kind": "initial"})))).await;
    let bad = e["id"].as_str().unwrap().to_string();
    let (s, _, _) = call(&ws.app, req(Method::POST, &format!("/api/emails/{bad}/send"), Some(json!({"confirm": true})))).await;
    assert_eq!(s, StatusCode::BAD_GATEWAY);

    let page = audit(&ws, "?kind=send").await;
    let entries = page["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 2, "{page}");
    assert_eq!(entries[0]["target"], bad.as_str());
    assert_eq!(entries[0]["outcome"], "failed");
    assert_eq!(entries[1]["target"], ok.as_str());
    assert_eq!(entries[1]["outcome"], "ok");
    for e in entries {
        assert!(e["summary"].as_str().unwrap().contains(&app_id), "spec Send is recorded: the application id is in the entry: {e}");
    }
    let text = page.to_string();
    assert!(!text.contains('@') && !text.contains("Jane") && !text.contains("Sam Roe"), "no contact details: {text}");
}

#[tokio::test]
async fn a_send_whose_audit_entry_cannot_be_written_is_not_sent() {
    let ws = workspace();
    sign_in(&ws).await;
    let app_id = make_app(&ws, "Acme Senior Frontend").await;
    connect_mail(&ws).await;
    let id = draft_email(&ws, &app_id).await;
    // Break the audit log behind the app's back (a second connection to the temp database).
    ws.db().with(|s| Ok(s.conn().execute_batch("DROP TABLE audit_log")?)).unwrap();
    let (s, v, _) = call(&ws.app, req(Method::POST, &format!("/api/emails/{id}/send"), Some(json!({"confirm": true})))).await;
    assert_eq!(s, StatusCode::INTERNAL_SERVER_ERROR, "{v}");
    assert!(v["error"].as_str().unwrap().to_lowercase().contains("audit"), "{v}");
    assert!(ws.mailer.inner.sent().is_empty(), "nothing was sent");
}

#[tokio::test]
async fn letter_approvals_are_audited() {
    let ws = workspace();
    sign_in(&ws).await;
    let rec = json!({"name": "Alex Kim", "title": "Engineering Manager", "org": "Northwind Analytics", "email": "alex@northwind.example",
        "relationship": "Jordan's engineering manager on the Ledgerline team", "known_since": "2023",
        "notes": "He mentored two new hires.", "evidence": ["exp/0/b/0"]});
    let (s, r, _) = call(&ws.app, req(Method::POST, "/api/recommenders", Some(rec))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (s, l, _) = call(&ws.app, req(Method::POST, "/api/letters/generate", Some(json!({"recommender_id": r["id"], "app_id": null})))).await;
    assert_eq!(s, StatusCode::OK, "{l}");
    let id = l["id"].as_str().unwrap();
    let (s, v, _) = call(&ws.app, req(Method::POST, &format!("/api/letters/{id}/approve"), Some(json!({"confirm": true, "version": l["updated_ms"]})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let page = audit(&ws, "?kind=approval").await;
    assert_eq!(kinds(&page), vec!["approval"]);
    assert_eq!(page["entries"][0]["target"], id);
    assert!(!page.to_string().contains("Alex Kim"), "no recommender names: {page}");
}

#[tokio::test]
async fn the_audit_log_pages_filters_and_is_append_only() {
    let ws = workspace();
    sign_in(&ws).await;
    for _ in 0..3 {
        let (s, _, _) = call(&ws.app, req(Method::POST, "/api/export?format=json", None)).await;
        assert_eq!(s, StatusCode::OK);
    }
    ws.db().with(|s| s.audit().record(AuditKind::Import, "Imported test data", None).map(drop)).unwrap();

    let all = audit(&ws, "").await;
    assert_eq!(kinds(&all), vec!["import", "export", "export", "export"], "newest first");
    let p1 = audit(&ws, "?kind=export&limit=2").await;
    assert_eq!(kinds(&p1), vec!["export", "export"]);
    let cursor = p1["next_cursor"].as_i64().expect("a cursor for the next page");
    let p2 = audit(&ws, &format!("?kind=export&limit=2&cursor={cursor}")).await;
    assert_eq!(kinds(&p2), vec!["export"]);
    assert_eq!(p2["next_cursor"], Value::Null);
    assert!(all["entries"][0]["at_ms"].as_u64().unwrap() > 0);

    for bad in ["?kind=nope", "?limit=0", "?limit=abc", "?limit=1000", "?cursor=-1"] {
        let (s, v, _) = call(&ws.app, req(Method::GET, &format!("/api/audit-log{bad}"), None)).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{bad}: {v}");
    }
    let first = all["entries"][3]["id"].as_i64().unwrap();
    for m in [Method::POST, Method::PUT, Method::PATCH, Method::DELETE] {
        let (s, _, _) = call(&ws.app, req(m.clone(), "/api/audit-log", Some(json!({})))).await;
        assert_eq!(s, StatusCode::METHOD_NOT_ALLOWED, "{m} /api/audit-log");
        let (s, _, _) = call(&ws.app, req(m.clone(), &format!("/api/audit-log/{first}"), Some(json!({})))).await;
        assert!(s == StatusCode::METHOD_NOT_ALLOWED || s == StatusCode::NOT_FOUND, "{m} on one entry: {s}");
    }
    assert_eq!(kinds(&audit(&ws, "").await).len(), 4, "nothing changed");
    let _ = AuditOutcome::Ok;
}

#[test]
fn the_first_start_import_is_audited() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("account.json"), r#"{"name": "Ada", "email": "ada@example.com"}"#).unwrap();
    let opened = resume::store::import::open_data_dir(dir.path()).unwrap();
    assert!(opened.imported.is_some());
    let page = opened.store.with(|s| s.audit().page(None, None, 10)).unwrap();
    assert_eq!(page.entries.len(), 1);
    assert_eq!(page.entries[0].kind, AuditKind::Import);
    assert!(!page.entries[0].summary.contains('@'), "{}", page.entries[0].summary);
    // A later start (the database exists) imports nothing and records nothing.
    drop(opened);
    let again = resume::store::import::open_data_dir(dir.path()).unwrap();
    assert_eq!(again.store.with(|s| s.audit().count()).unwrap(), 1);
}
