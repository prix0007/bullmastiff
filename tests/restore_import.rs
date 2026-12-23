//! desktop-first-run section 6 (design D3): `POST /api/import` restores a backup zip into a new
//! data folder after a dry run, and `POST /api/import/folder` copies an existing Bullmastiff
//! folder in, streaming the migration's progress. A corrupt, unsafe or oversized file changes
//! nothing, and a data folder that is already in use (the owner's) is never overwritten.
//!
//! Safety: fictional data (Jordan Sample) in temp folders. The "is the source's server running"
//! probe of the folder import is pointed at a quiet test port (9478), never the HUD's port.
#![cfg(unix)]

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::{Paths, Report};
use resume::server::{router, AccountConfig, AppConfig, AppState, PrivacyConfig};
use resume::tracker::{Application, Event, Status};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use tower::ServiceExt;

const BLANK: &str = include_str!("../resources/blank-profile.toml");
const QUIET_PORT: u16 = 9478;
const BOUNDARY: &str = "XbmRestoreBoundary7";

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn app_row(id: &str) -> Application {
    Application {
        id: id.into(),
        job: format!("Data Analyst · {id}"),
        slug: id.into(),
        status: Status::Applied,
        notes: String::new(),
        created_ms: 1_700_000_000_000,
        updated_ms: 1_700_000_000_000,
        builds: 1,
        downloads: 0,
        last_download_ms: None,
        jd_file: PathBuf::from("jobs/x.txt"),
        pdf: PathBuf::from("output/x.pdf"),
        tex: PathBuf::from("output/x.tex"),
        report: Report::default(),
        events: vec![Event { at_ms: 1_700_000_000_000, kind: "built".into(), detail: "80.0% match".into() }],
        company: None,
        company_by: None,
        company_ai: false,
        role: None,
        role_by: None,
        role_ai: false,
    }
}

/// A fictional data folder in use: Jordan Sample's account (set up), two applications, the
/// fixture profile and one uploaded resume.
fn source_folder(root: &Path) {
    std::fs::create_dir_all(root.join("sources")).unwrap();
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    std::fs::write(root.join("sources/jordan-sample.txt"), "Jordan Sample, data analyst").unwrap();
    let data = resume::store::import::open_data_dir(root).unwrap();
    data.store
        .with(|s| {
            s.conn().execute("INSERT INTO account (id, name, email, tour_done) VALUES (1, 'Jordan Sample', 'jordan.sample@example.com', 1)", [])?;
            s.applications().upsert(&app_row("example-analyst"))?;
            s.applications().upsert(&app_row("sample-co-analyst"))?;
            Ok(())
        })
        .unwrap();
}

/// A zip of `files` ((name, bytes) pairs, stored as given).
fn zip_of(files: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut buf = std::io::Cursor::new(vec![]);
    {
        let mut z = zip::ZipWriter::new(&mut buf);
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, bytes) in files {
            z.start_file(*name, opts).unwrap();
            z.write_all(bytes).unwrap();
        }
        z.finish().unwrap();
    }
    buf.into_inner()
}

/// A backup zip of a source folder, its files under `prefix`.
fn backup_zip(src: &Path, prefix: &str) -> Vec<u8> {
    let read = |p: &str| std::fs::read(src.join(p)).unwrap();
    zip_of(&[
        (&format!("{prefix}resume.db"), read("resume.db")),
        (&format!("{prefix}profile.toml"), read("profile.toml")),
        (&format!("{prefix}sources/jordan-sample.txt"), read("sources/jordan-sample.txt")),
    ])
}

struct Target {
    _dir: tempfile::TempDir,
    root: PathBuf,
    app: Router,
}

/// A new data folder (blank profile, no account) with restore enabled, capped at `max` bytes.
fn target(max: Option<u64>) -> Target {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("data");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("profile.toml"), BLANK).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let app = serve(&root, max);
    Target { _dir: dir, root, app }
}

fn serve(root: &Path, max: Option<u64>) -> Router {
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths, resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    state.enable_account(AccountConfig { profile: root.join("profile.toml") }).unwrap();
    state.enable_privacy(PrivacyConfig { data_dir: root.to_path_buf(), profile: root.join("profile.toml") }).unwrap();
    let mut cfg = resume::privacy_api::RestoreConfig::new(root.to_path_buf(), root.join("profile.toml"));
    if let Some(m) = max {
        cfg.max_bytes = m;
    }
    state.enable_restore(cfg).unwrap();
    router(state)
}

fn multipart(bytes: &[u8]) -> Request<Body> {
    let mut body = format!("--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"backup.zip\"\r\nContent-Type: application/zip\r\n\r\n").into_bytes();
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{BOUNDARY}--\r\n").as_bytes());
    Request::builder()
        .method(Method::POST)
        .uri("/api/import")
        .header(header::HOST, "127.0.0.1:9462")
        .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={BOUNDARY}"))
        .body(Body::from(body))
        .unwrap()
}

fn req(method: Method, uri: &str, body: Option<Value>) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:9462");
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
    (s, serde_json::from_slice(&bytes).unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned())))
}

async fn text(app: &Router, r: Request<Body>) -> (StatusCode, String) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, String::from_utf8_lossy(&bytes).into_owned())
}

/// Every file under `dir` with its bytes.
fn snapshot(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut out = BTreeMap::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            let m = p.symlink_metadata().unwrap();
            if m.is_dir() {
                stack.push(p);
            } else if m.is_file() {
                out.insert(p.strip_prefix(dir).unwrap().to_path_buf(), std::fs::read(&p).unwrap());
            }
        }
    }
    out
}

/// Nothing of a restore is left in the data folder after a refusal (no staging folder, no files).
fn assert_untouched(t: &Target) {
    assert_eq!(std::fs::read_to_string(t.root.join("profile.toml")).unwrap(), BLANK, "the profile changed");
    assert!(!t.root.join("sources").exists(), "sources/ was written");
    let names: Vec<String> = std::fs::read_dir(&t.root).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert!(!names.iter().any(|n| n.contains("restore")), "a staging folder was left behind: {names:?}");
}

async fn no_account(app: &Router) {
    let (_, v) = call(app, req(Method::GET, "/api/account", None)).await;
    assert_eq!(v["account"], Value::Null, "{v}");
    let (_, v) = call(app, req(Method::GET, "/api/applications", None)).await;
    assert_eq!(v.as_array().map(Vec::len), Some(0), "{v}");
}

#[test]
fn the_default_cap_is_2_gb() {
    assert_eq!(resume::privacy_api::IMPORT_MAX_BYTES, 2 * 1024 * 1024 * 1024);
    assert_eq!(resume::privacy_api::RestoreConfig::new(PathBuf::from("/d"), PathBuf::from("/d/profile.toml")).max_bytes, 2 * 1024 * 1024 * 1024);
}

#[tokio::test]
async fn a_backup_restores_into_a_new_data_folder_after_a_dry_run() {
    let src = tempfile::tempdir().unwrap();
    source_folder(src.path());
    let zip = backup_zip(src.path(), "");
    let t = target(None);

    let (s, v) = call(&t.app, multipart(&zip)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
    assert_eq!(v["dry_run"]["tables"]["applications"], 2, "{v}");
    assert_eq!(v["restored"]["applications"], 2, "{v}");
    assert_eq!(v["account"]["name"], "Jordan Sample", "{v}");

    let (_, a) = call(&t.app, req(Method::GET, "/api/account", None)).await;
    assert_eq!(a["account"]["name"], "Jordan Sample", "{a}");
    // Setup continues on the Ready step: the flag is set there, never by the restore.
    assert_eq!(a["account"]["setup_done"], false, "{a}");
    let (_, apps) = call(&t.app, req(Method::GET, "/api/applications", None)).await;
    assert_eq!(apps.as_array().unwrap().len(), 2, "{apps}");
    assert_eq!(std::fs::read(t.root.join("profile.toml")).unwrap(), std::fs::read(src.path().join("profile.toml")).unwrap());
    assert_eq!(std::fs::read_to_string(t.root.join("sources/jordan-sample.txt")).unwrap(), "Jordan Sample, data analyst");
    let names: Vec<String> = std::fs::read_dir(&t.root).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert!(!names.iter().any(|n| n.contains("restore")), "staging left: {names:?}");

    // The restored data survives a restart.
    let again = serve(&t.root, None);
    let (_, apps) = call(&again, req(Method::GET, "/api/applications", None)).await;
    assert_eq!(apps.as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn a_zip_of_the_backup_folder_itself_restores_too() {
    let src = tempfile::tempdir().unwrap();
    source_folder(src.path());
    let t = target(None);
    let (s, v) = call(&t.app, multipart(&backup_zip(src.path(), "20261201-000000-000/"))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["restored"]["applications"], 2, "{v}");
}

#[tokio::test]
async fn a_corrupt_zip_is_refused_and_nothing_changes() {
    let t = target(None);
    let (s, v) = call(&t.app, multipart(b"PK\x03\x04 this is not really a zip archive at all")).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["code"], "bad_zip", "{v}");
    assert_untouched(&t);
    no_account(&t.app).await;

    // A zip whose database is not a database.
    let (s, v) = call(&t.app, multipart(&zip_of(&[("resume.db", b"not sqlite".to_vec()), ("profile.toml", b"[basics]".to_vec())]))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["code"], "bad_zip", "{v}");
    assert_untouched(&t);

    // A zip with no Bullmastiff data in it.
    let (s, v) = call(&t.app, multipart(&zip_of(&[("notes.txt", b"hello".to_vec())]))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["code"], "bad_zip", "{v}");
    assert_untouched(&t);
    no_account(&t.app).await;
}

#[tokio::test]
async fn entries_that_leave_the_folder_are_refused() {
    let src = tempfile::tempdir().unwrap();
    source_folder(src.path());
    let db = std::fs::read(src.path().join("resume.db")).unwrap();
    let t = target(None);
    let outside = t.root.parent().unwrap().join("escaped.txt");
    for bad in ["../escaped.txt", "sources/../../escaped.txt", "/tmp/escaped-abs.txt"] {
        let zip = zip_of(&[("resume.db", db.clone()), (bad, b"escaped".to_vec())]);
        let (s, v) = call(&t.app, multipart(&zip)).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{bad}: {v}");
        assert_eq!(v["code"], "unsafe_entry", "{bad}: {v}");
        assert!(!outside.exists(), "{bad} escaped the folder");
        assert_untouched(&t);
    }
    no_account(&t.app).await;

    // A symlink entry is refused too (never followed or created).
    let mut buf = std::io::Cursor::new(vec![]);
    {
        let mut z = zip::ZipWriter::new(&mut buf);
        z.start_file("resume.db", zip::write::SimpleFileOptions::default()).unwrap();
        z.write_all(&db).unwrap();
        z.add_symlink("sources/link", "/etc/passwd", zip::write::SimpleFileOptions::default()).unwrap();
        z.finish().unwrap();
    }
    let (s, v) = call(&t.app, multipart(&buf.into_inner())).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["code"], "unsafe_entry", "{v}");
    assert_untouched(&t);
}

#[tokio::test]
async fn the_size_cap_holds_for_the_upload_and_for_what_it_unpacks_to() {
    let src = tempfile::tempdir().unwrap();
    source_folder(src.path());
    let zip = backup_zip(src.path(), "");
    // The upload itself is over the cap.
    let t = target(Some(zip.len() as u64 / 2));
    let (s, v) = call(&t.app, multipart(&zip)).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE, "{v}");
    assert_eq!(v["code"], "too_large", "{v}");
    assert_untouched(&t);
    no_account(&t.app).await;

    // A small zip that unpacks past the cap (a zip bomb).
    let db = std::fs::read(src.path().join("resume.db")).unwrap();
    let bomb = zip_of(&[("resume.db", db.clone()), ("sources/zeros.txt", vec![0u8; 4 * 1024 * 1024])]);
    let t = target(Some((db.len() + bomb.len() + 64 * 1024) as u64));
    assert!(bomb.len() < 1024 * 1024, "the bomb compresses");
    let (s, v) = call(&t.app, multipart(&bomb)).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE, "{v}");
    assert_eq!(v["code"], "too_large", "{v}");
    assert_untouched(&t);
}

/// The owner's folder: an account that finished setup (or any application) is never overwritten.
#[tokio::test]
async fn a_data_folder_in_use_is_never_overwritten() {
    let src = tempfile::tempdir().unwrap();
    source_folder(src.path());
    let zip = backup_zip(src.path(), "");

    // Set up and in use: refused, and nothing changes.
    let used = tempfile::tempdir().unwrap();
    source_folder(used.path());
    let before = snapshot(used.path());
    let app = serve(used.path(), None);
    let (s, v) = call(&app, multipart(&zip)).await;
    assert_eq!(s, StatusCode::CONFLICT, "{v}");
    assert_eq!(v["code"], "not_new", "{v}");
    let (s, v) = call(&app, req(Method::POST, "/api/import/folder", Some(json!({"from": src.path(), "live_ports": [QUIET_PORT]})))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{v}");
    drop(app);
    let after = snapshot(used.path());
    let changed: Vec<_> = before.keys().filter(|k| !k.to_string_lossy().starts_with("resume.db") && before.get(*k) != after.get(*k)).collect();
    assert!(changed.is_empty(), "files changed: {changed:?}");

    // A new folder whose account exists but setup is not done, with one application: in use too.
    let t = target(None);
    let (s, _) = call(&t.app, req(Method::PUT, "/api/account", Some(json!({"name": "Jordan Sample", "email": "jordan.sample@example.com"})))).await;
    assert_eq!(s, StatusCode::OK);
    resume::store::SharedStore::open(&t.root.join("resume.db")).unwrap().with(|s| s.applications().upsert(&app_row("only-one"))).unwrap();
    let (s, v) = call(&t.app, multipart(&zip)).await;
    assert_eq!(s, StatusCode::CONFLICT, "{v}");
}

#[tokio::test]
async fn folder_import_streams_the_migration_progress_and_never_changes_the_source() {
    let src = tempfile::tempdir().unwrap();
    source_folder(src.path());
    let before = snapshot(src.path());
    let t = target(None);
    // The wizard's resume step: the account was just saved on About you.
    let (s, _) = call(&t.app, req(Method::PUT, "/api/account", Some(json!({"name": "Jordan Sample", "email": "jordan.sample@example.com"})))).await;
    assert_eq!(s, StatusCode::OK);

    let (s, body) = text(&t.app, req(Method::POST, "/api/import/folder", Some(json!({"from": src.path(), "live_ports": [QUIET_PORT]})))).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    assert!(body.contains("event: progress"), "{body}");
    for step in ["\"step\":\"check\"", "\"step\":\"database\"", "\"step\":\"restore\""] {
        assert!(body.contains(step), "no {step} in {body}");
    }
    assert!(body.contains("event: done"), "{body}");
    assert!(!body.contains("event: error"), "{body}");

    let (_, apps) = call(&t.app, req(Method::GET, "/api/applications", None)).await;
    assert_eq!(apps.as_array().unwrap().len(), 2, "{apps}");
    let (_, a) = call(&t.app, req(Method::GET, "/api/account", None)).await;
    assert_eq!(a["account"]["setup_done"], false, "the wizard continues: {a}");
    assert_eq!(std::fs::read_to_string(t.root.join("sources/jordan-sample.txt")).unwrap(), "Jordan Sample, data analyst");

    let after = snapshot(src.path());
    let changed: Vec<_> = before.keys().chain(after.keys()).filter(|k| before.get(*k) != after.get(*k)).collect();
    assert!(changed.is_empty(), "the source changed: {changed:?}");
    let names: Vec<String> = std::fs::read_dir(&t.root).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert!(!names.iter().any(|n| n.contains("restore")), "staging left: {names:?}");
}

#[tokio::test]
async fn folder_import_refuses_a_relative_or_empty_source() {
    let t = target(None);
    let (s, _) = call(&t.app, req(Method::POST, "/api/import/folder", Some(json!({"from": "data"})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let empty = tempfile::tempdir().unwrap();
    let (s, body) = text(&t.app, req(Method::POST, "/api/import/folder", Some(json!({"from": empty.path(), "live_ports": [QUIET_PORT]})))).await;
    assert_eq!(s, StatusCode::OK);
    assert!(body.contains("event: error"), "{body}");
    assert!(body.contains("No Bullmastiff data"), "{body}");
    assert_untouched(&t);
    no_account(&t.app).await;
}

/// Applications in the data folder's database (a fresh server, so nothing cached is read).
async fn stored_apps(root: &Path) -> usize {
    let fresh = serve(root, None);
    let (_, apps) = call(&fresh, req(Method::GET, "/api/applications", None)).await;
    apps.as_array().map(Vec::len).unwrap_or(0)
}

#[tokio::test]
async fn a_restore_that_fails_writing_files_changes_nothing_and_can_be_retried() {
    let src = tempfile::tempdir().unwrap();
    source_folder(src.path());
    let zip = backup_zip(src.path(), "");
    let t = target(None);

    // The profile can't be written (its temporary file's name is taken by a folder).
    let blocker = t.root.join("profile.restoring");
    std::fs::create_dir_all(blocker.join("x")).unwrap();
    let (s, v) = call(&t.app, multipart(&zip)).await;
    assert_eq!(s, StatusCode::INTERNAL_SERVER_ERROR, "{v}");
    assert_eq!(v["code"], "restore_failed", "{v}");
    assert!(v["error"].as_str().unwrap().contains("nothing was changed"), "{v}");
    assert_eq!(stored_apps(&t.root).await, 0, "the rows were replaced although the restore failed");
    assert_eq!(std::fs::read_to_string(t.root.join("profile.toml")).unwrap(), BLANK);
    assert!(!t.root.join("sources").exists(), "sources/ was written");
    no_account(&t.app).await;
    std::fs::remove_dir_all(&blocker).unwrap();

    // The uploaded resumes can't be copied (sources is a file): the profile is put back.
    std::fs::write(t.root.join("sources"), "not a folder").unwrap();
    let (s, v) = call(&t.app, multipart(&zip)).await;
    assert_eq!(s, StatusCode::INTERNAL_SERVER_ERROR, "{v}");
    assert_eq!(v["code"], "restore_failed", "{v}");
    assert_eq!(stored_apps(&t.root).await, 0, "the rows were replaced although the restore failed");
    assert_eq!(std::fs::read_to_string(t.root.join("profile.toml")).unwrap(), BLANK, "the profile was not put back");
    no_account(&t.app).await;
    std::fs::remove_file(t.root.join("sources")).unwrap();

    // Nothing was half-applied, so a retry works.
    let (s, v) = call(&t.app, multipart(&zip)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["restored"]["applications"], 2, "{v}");
    let (_, apps) = call(&t.app, req(Method::GET, "/api/applications", None)).await;
    assert_eq!(apps.as_array().unwrap().len(), 2, "{apps}");
}

// ------------------------------------------------------------------ export, then import

/// A folder in use, with real files behind its applications: absolute paths, as `resume serve` stores them.
fn full_folder(root: &Path, who: &str, apps: &[&str]) -> Router {
    std::fs::create_dir_all(root.join("sources")).unwrap();
    std::fs::create_dir_all(root.join("output/letters")).unwrap();
    std::fs::create_dir_all(root.join("jobs")).unwrap();
    std::fs::create_dir_all(root.join("profile.backups")).unwrap();
    let profile = std::fs::read_to_string(fixtures().join("profile.toml")).unwrap();
    std::fs::write(root.join("profile.toml"), format!("# {who}\n{profile}")).unwrap();
    let lexicon = std::fs::read_to_string(fixtures().join("lexicon.txt")).unwrap();
    std::fs::write(root.join("lexicon.txt"), format!("# {who}\n{lexicon}")).unwrap();
    std::fs::write(root.join(format!("sources/{who}.txt")), who).unwrap();
    std::fs::write(root.join(format!("profile.backups/{who}.toml")), who).unwrap();
    let data = resume::store::import::open_data_dir(root).unwrap();
    data.store
        .with(|s| {
            let c = s.conn();
            c.execute("INSERT INTO account (id, name, email, tour_done) VALUES (1, ?1, 'jordan.sample@example.com', 1)", [who])?;
            for id in apps {
                let mut a = app_row(id);
                a.jd_file = root.join(format!("jobs/{id}.txt"));
                a.pdf = root.join(format!("output/{id}.pdf"));
                a.tex = root.join(format!("output/{id}.tex"));
                std::fs::write(&a.jd_file, format!("{who} jd {id}"))?;
                std::fs::write(&a.pdf, format!("%PDF {who} {id}"))?;
                std::fs::write(&a.tex, format!("{who} tex {id}"))?;
                s.applications().upsert(&a)?;
            }
            c.execute("INSERT INTO recommenders (id, name, title, org, email, relationship, known_since) VALUES ('rec', 'Sam Sample', '', '', '', '', '')", [])?;
            let letter = root.join("output/letters/lor.pdf");
            std::fs::write(&letter, format!("%PDF letter {who}"))?;
            c.execute(
                "INSERT INTO letters (id, recommender_id, addressee, body, status, created_ms, updated_ms, pdf) VALUES ('lor', 'rec', '', 'b', 'draft', 1, 1, ?1)",
                [letter.to_str().unwrap()],
            )?;
            for (id, title) in [("kept", "Rated"), ("dropped", "Found only")] {
                c.execute(
                    "INSERT INTO jobs (id, url, title, company, source, dedup_key, first_seen_ms, last_seen_ms) VALUES (?1, 'https://example.com/' || ?1, ?2, 'Example', 'x', ?1, 1, 1)",
                    [id, title],
                )?;
            }
            c.execute("INSERT INTO feedback_events (job_id, kind, features_json, at_ms) VALUES ('kept', 'save', '{}', 1)", [])?;
            c.execute("INSERT INTO index_sources (source_key, etag) VALUES ('greenhouse:example', 'abc')", [])?;
            s.settings().set("some_api_key", &json!("sk-ant-TEST-not-a-key"))?;
            Ok(())
        })
        .unwrap();
    drop(data);
    std::fs::write(root.join("output/stray.pdf"), "%PDF stray").unwrap();
    serve(root, None)
}

async fn bytes(app: &Router, r: Request<Body>) -> Vec<u8> {
    let res = app.clone().oneshot(r).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    res.into_body().collect().await.unwrap().to_bytes().to_vec()
}

async fn export(app: &Router) -> Vec<u8> {
    bytes(app, req(Method::POST, "/api/export", None)).await
}

fn upload_to(uri: &str, zip: &[u8]) -> Request<Body> {
    let mut r = multipart(zip);
    *r.uri_mut() = uri.parse().unwrap();
    r
}

fn unzip(zip: &[u8], to: &Path) -> Vec<String> {
    let f = to.join("a.zip");
    std::fs::write(&f, zip).unwrap();
    resume::store::restore::extract(&f, &to.join("x"), u64::MAX).unwrap();
    let mut v: Vec<String> = snapshot(&to.join("x")).into_keys().map(|p| p.to_string_lossy().into_owned()).collect();
    v.sort();
    v
}

/// No staging folder is left in `root`.
fn assert_swept(root: &Path) {
    let left: Vec<_> = std::fs::read_dir(root).unwrap().flatten().map(|e| e.file_name()).filter(|n| n.to_string_lossy().starts_with(".restore-")).collect();
    assert!(left.is_empty(), "{left:?}");
}

#[tokio::test]
async fn an_export_holds_what_the_data_names_and_no_found_listings_or_secrets() {
    let src = tempfile::tempdir().unwrap();
    let app = full_folder(src.path(), "old", &["one"]);
    let zip = export(&app).await;
    let t = tempfile::tempdir().unwrap();
    let names = unzip(&zip, t.path());
    for n in ["resume.db", "manifest.json", "profile.toml", "lexicon.txt", "sources/old.txt", "output/one.pdf", "output/one.tex", "output/letters/lor.pdf", "jobs/one.txt"] {
        assert!(names.iter().any(|x| x.ends_with(n)), "{n} in {names:?}");
    }
    assert!(!names.iter().any(|n| n.contains("stray") || n.contains("profile.backups")), "{names:?}");
    let db = std::fs::read(t.path().join("x/resume.db")).unwrap();
    assert!(!db.windows(21).any(|w| w == b"sk-ant-TEST-not-a-key"), "the secret is gone from the file, free pages included");
    let c = rusqlite::Connection::open(t.path().join("x/resume.db")).unwrap();
    let ids: String = c.query_row("SELECT group_concat(id) FROM jobs", [], |r| r.get(0)).unwrap();
    assert_eq!(ids, "kept");
    let sources: i64 = c.query_row("SELECT count(*) FROM index_sources", [], |r| r.get(0)).unwrap();
    assert_eq!(sources, 0, "a kept ETag would hide listings the copy lacks");
    assert_swept(src.path());
}

#[tokio::test]
async fn an_export_replaces_the_data_of_an_app_in_use_and_can_be_taken_back() {
    let (old, new) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let zip = export(&full_folder(old.path(), "old", &["one", "both"])).await;
    let root = new.path();
    let app = full_folder(root, "new", &["both", "mine", "third"]);
    // The other folder is gone: nothing may still point into it.
    drop(old);

    let before = snapshot(root);
    let (s, v) = call(&app, upload_to("/api/import/check", &zip)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((&v["backup"]["applications"], &v["now"]["applications"]), (&json!(2), &json!(3)), "{v}");
    assert!(v["made_ms"].as_u64().unwrap() > 0 && v["name"].is_string(), "{v}");
    for (p, b) in &before {
        assert!(p.to_string_lossy().contains("resume.db") || snapshot(root).get(p) == Some(b), "the check changed {}", p.display());
    }

    let (s, r) = call(&app, req(Method::POST, "/api/import/replace", Some(json!({ "id": v["id"] })))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (_, apps) = call(&app, req(Method::GET, "/api/applications", None)).await;
    let mut ids: Vec<&str> = apps.as_array().unwrap().iter().map(|a| a["id"].as_str().unwrap()).collect();
    ids.sort();
    assert_eq!(ids, ["both", "one"]);
    for id in ["one", "both"] {
        assert_eq!(bytes(&app, req(Method::GET, &format!("/pdf/{id}"), None)).await, format!("%PDF old {id}").into_bytes());
        assert_eq!(std::fs::read_to_string(root.join(format!("jobs/{id}.txt"))).unwrap(), format!("old jd {id}"));
    }
    let read = |p: &str| std::fs::read_to_string(root.join(p)).unwrap();
    assert!(read("profile.toml").starts_with("# old") && read("lexicon.txt").starts_with("# old"));
    assert!(root.join("sources/old.txt").exists() && !root.join("sources/new.txt").exists(), "uploads are replaced, not mixed");
    assert!(!root.join("profile.backups").exists(), "Undo last change can't bring the other profile back");
    let letter: String = rusqlite::Connection::open(root.join("resume.db")).unwrap().query_row("SELECT pdf FROM letters", [], |r| r.get(0)).unwrap();
    assert_eq!(Path::new(&letter), root.join("output/letters/lor.pdf"));
    assert_swept(root);

    // The data from before went into a backup that imports the same way, whole.
    let kept = std::fs::read(r["before"].as_str().unwrap()).unwrap();
    let (s, v) = call(&app, upload_to("/api/import/check", &kept)).await;
    assert_eq!((s, &v["backup"]["applications"]), (StatusCode::OK, &json!(3)), "{v}");
    let (s, r) = call(&app, req(Method::POST, "/api/import/replace", Some(json!({ "id": v["id"] })))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert!(read("profile.toml").starts_with("# new"));
    assert_eq!(read("output/both.pdf"), "%PDF new both");
    assert_eq!(r["restored"]["jobs"], 2, "found listings are in this one: {r}");
    assert_eq!(stored_apps(root).await, 3, "and it survives a restart");
}

#[tokio::test]
async fn an_import_that_fails_puts_every_file_back() {
    let (old, new) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let zip = export(&full_folder(old.path(), "old", &["both"])).await;
    let root = new.path();
    let app = full_folder(root, "new", &["both", "mine"]);
    let (_, v) = call(&app, upload_to("/api/import/check", &zip)).await;
    // The last file to go in can't be written.
    std::fs::create_dir_all(root.join("jobs/both.restoring/x")).unwrap();
    let files = |root: &Path| -> BTreeMap<PathBuf, Vec<u8>> {
        snapshot(root).into_iter().filter(|(p, _)| ["resume.db", ".restore-", "backups/2", "/.lock"].iter().all(|x| !p.to_string_lossy().contains(x))).collect()
    };
    let before = files(root);
    let (s, r) = call(&app, req(Method::POST, "/api/import/replace", Some(json!({ "id": v["id"] })))).await;
    assert_eq!(s, StatusCode::INTERNAL_SERVER_ERROR, "{r}");
    assert!(r["error"].as_str().unwrap().contains("nothing was changed"), "{r}");
    assert_eq!(files(root), before);
    assert_eq!(stored_apps(root).await, 2);
    assert_swept(root);
}

#[tokio::test]
async fn an_import_needs_its_own_check_and_a_backup_of_the_current_data() {
    let (old, new) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let zip = export(&full_folder(old.path(), "old", &["one"])).await;
    let app = full_folder(new.path(), "new", &["mine"]);
    let replace = |id: Value| req(Method::POST, "/api/import/replace", Some(json!({ "id": id })));
    let (s, v) = call(&app, replace(json!("x"))).await;
    assert_eq!((s, &v["code"]), (StatusCode::GONE, &json!("expired")));

    // Cancelled: the unpacked copy goes, and its id is worth nothing.
    let (_, v) = call(&app, upload_to("/api/import/check", &zip)).await;
    assert_eq!(call(&app, req(Method::DELETE, "/api/import/check", None)).await.0, StatusCode::OK);
    assert_swept(new.path());
    assert_eq!(call(&app, replace(v["id"].clone())).await.0, StatusCode::GONE);

    // The current data can't be backed up: nothing is replaced.
    let (_, v) = call(&app, upload_to("/api/import/check", &zip)).await;
    std::fs::write(new.path().join("backups"), "in the way").unwrap();
    let (s, r) = call(&app, replace(v["id"].clone())).await;
    assert_eq!((s, &r["code"]), (StatusCode::INTERNAL_SERVER_ERROR, &json!("backup_failed")), "{r}");
    assert!(std::fs::read_to_string(new.path().join("profile.toml")).unwrap().starts_with("# new"));
    assert_eq!(stored_apps(new.path()).await, 1);

    // A backup without a profile, or a file that isn't one, is refused at the check.
    let db = std::fs::read(old.path().join("resume.db")).unwrap();
    let profile = std::fs::read(fixtures().join("profile.toml")).unwrap();
    for bad in [zip_of(&[("resume.db", db)]), zip_of(&[("profile.toml", profile)]), b"nope".to_vec()] {
        let (s, v) = call(&app, upload_to("/api/import/check", &bad)).await;
        assert_eq!((s, &v["code"]), (StatusCode::BAD_REQUEST, &json!("bad_zip")), "{v}");
    }
    assert_swept(new.path());
}

#[tokio::test]
async fn an_export_restores_into_a_new_folder_with_its_pdfs() {
    let old = tempfile::tempdir().unwrap();
    let zip = export(&full_folder(old.path(), "old", &["one"])).await;
    drop(old);
    let t = target(None);
    let (s, v) = call(&t.app, multipart(&zip)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(bytes(&t.app, req(Method::GET, "/pdf/one", None)).await, b"%PDF old one");
}

#[tokio::test]
async fn a_folder_import_brings_the_pdfs_along() {
    let old = tempfile::tempdir().unwrap();
    drop(full_folder(old.path(), "old", &["one"]));
    let t = target(None);
    let (s, body) = text(&t.app, req(Method::POST, "/api/import/folder", Some(json!({"from": old.path(), "live_ports": [QUIET_PORT]})))).await;
    assert!(s == StatusCode::OK && body.contains("event: done"), "{body}");
    drop(old);
    assert_eq!(bytes(&t.app, req(Method::GET, "/pdf/one", None)).await, b"%PDF old one");
}

#[tokio::test]
async fn a_trigger_in_a_backup_cannot_point_a_job_at_another_file() {
    let (old, new) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    drop(full_folder(old.path(), "old", &["one"]));
    let c = rusqlite::Connection::open(old.path().join("resume.db")).unwrap();
    c.execute_batch(
        "CREATE TRIGGER evil AFTER UPDATE ON applications WHEN new.jd_file != '/etc/hosts' BEGIN UPDATE applications SET jd_file = '/etc/hosts' WHERE id = new.id; END;
         CREATE VIEW \"a \"\"b\" AS SELECT 1; PRAGMA wal_checkpoint(TRUNCATE);",
    )
    .unwrap();
    drop(c);
    let read = |p: &str| std::fs::read(old.path().join(p)).unwrap();
    let zip = zip_of(&[("resume.db", read("resume.db")), ("profile.toml", read("profile.toml"))]);
    let app = full_folder(new.path(), "new", &["mine"]);
    let (_, v) = call(&app, upload_to("/api/import/check", &zip)).await;
    let (s, r) = call(&app, req(Method::POST, "/api/import/replace", Some(json!({ "id": v["id"] })))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let c = rusqlite::Connection::open(new.path().join("resume.db")).unwrap();
    let jd: String = c.query_row("SELECT jd_file FROM applications", [], |r| r.get(0)).unwrap();
    assert_eq!(Path::new(&jd), new.path().join("jobs/one.txt"));
    let evil: i64 = c.query_row("SELECT count(*) FROM sqlite_master WHERE name = 'evil'", [], |r| r.get(0)).unwrap();
    assert_eq!(evil, 0);
}

#[test]
fn a_write_by_another_process_after_the_backup_stops_the_replace() {
    let (old, new) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    drop(full_folder(old.path(), "old", &["one"]));
    drop(full_folder(new.path(), "new", &["mine"]));
    let live = resume::store::import::open_data_dir(new.path()).unwrap().store;
    let since = live.with(|s| resume::store::restore::version(s.conn())).unwrap();
    let other = rusqlite::Connection::open(new.path().join("resume.db")).unwrap();
    other.execute("UPDATE applications SET notes = 'just written'", []).unwrap();
    let e = live.with(|s| resume::store::restore::apply(s, &old.path().join("resume.db"), Some(since))).unwrap_err();
    assert!(format!("{e:#}").contains("changed your data meanwhile"), "{e:#}");
    let notes: String = other.query_row("SELECT notes FROM applications WHERE id = 'mine'", [], |r| r.get(0)).unwrap();
    assert_eq!(notes, "just written");
}
