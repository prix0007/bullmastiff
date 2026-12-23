//! desktop-core-portable 6.1 (design D3): `resume migrate-data` copies an existing data folder
//! into a new, empty one. It is opt-in only, refuses a live source or a non-empty target, checks
//! every table's row count, and never writes to the source.
//!
//! Every test builds its own fictional source (Jordan Sample) in a temp folder. The "is a server
//! running" check is always pointed at a test port (9320-9339), never the HUD's default port.
#![cfg(unix)]

use resume::cli::migrate::{self, MigrateOpts, Progress};
use resume::store::privacy::user_tables;
use rusqlite::Connection;
use std::collections::BTreeMap;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::Arc;

/// A port nothing listens on (the "server running" probe finds no one).
const QUIET_PORT: u16 = 9337;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn write(p: &Path, body: &str) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, body).unwrap();
}

/// Rows in every user table, whatever its columns (checks and foreign keys are off on this
/// connection only, so the generic values are accepted). A table a trigger already filled (the job
/// index's map) keeps the trigger's rows.
fn fill_every_table(conn: &Connection) {
    conn.execute_batch("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON;").unwrap();
    for t in user_tables(conn).unwrap() {
        let cols: Vec<(String, String)> = {
            let mut st = conn.prepare(&format!("SELECT name, type FROM pragma_table_info('{t}')")).unwrap();
            st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().collect::<Result<_, _>>().unwrap()
        };
        let have: i64 = conn.query_row(&format!("SELECT count(*) FROM \"{t}\""), [], |r| r.get(0)).unwrap();
        for row in (have + 1)..=2i64 {
            let names: Vec<String> = cols.iter().map(|(n, _)| format!("\"{n}\"")).collect();
            let values: Vec<String> = cols
                .iter()
                .map(|(n, ty)| {
                    let ty = ty.to_ascii_uppercase();
                    if ty.contains("INT") {
                        format!("{row}")
                    } else if ty.contains("REAL") || ty.contains("FLOA") || ty.contains("DOUB") {
                        format!("{row}.5")
                    } else if ty.contains("BLOB") {
                        "x'00'".into()
                    } else if n == "value" || n.ends_with("_json") || n == "data" || n == "payload" {
                        "'{}'".into()
                    } else {
                        format!("'{t}-{n}-{row}'")
                    }
                })
                .collect();
            let sql = format!("INSERT OR IGNORE INTO \"{t}\" ({}) VALUES ({})", names.join(", "), values.join(", "));
            conn.execute(&sql, []).unwrap_or_else(|e| panic!("{sql}: {e}"));
        }
    }
}

/// A checkout-shaped source: `<root>/data` (database with rows in every table, profile, lexicon,
/// sources, backups, the auto-apply browser profile), `<root>/output` and `<root>/jobs`.
fn source(root: &Path) -> PathBuf {
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::copy(fixtures().join("profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), data.join("lexicon.txt")).unwrap();
    {
        let store = resume::store::Store::open(&data.join("resume.db")).unwrap();
        fill_every_table(store.conn());
    }
    write(&data.join("sources/jordan-sample.txt"), "Jordan Sample, data analyst");
    write(&data.join("profile.backups/profile-1.toml"), "# an older profile");
    write(&data.join("backups/20261201-000000-000/export.json"), "{}");
    write(&data.join("apply-browser/Default/Preferences"), "{\"fictional\":true}");
    write(&root.join("output/Jordan-Example-Resume.pdf"), "%PDF-1.5 fictional");
    write(&root.join("jobs/example-analyst.txt"), "A fictional job description.");
    data
}

/// Every file under `dir` with its bytes (the source must be byte-for-byte unchanged).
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

/// The paths that differ between two snapshots (added, removed or changed).
fn changed(a: &BTreeMap<PathBuf, Vec<u8>>, b: &BTreeMap<PathBuf, Vec<u8>>) -> Vec<PathBuf> {
    a.keys().chain(b.keys()).filter(|k| a.get(*k) != b.get(*k)).cloned().collect::<std::collections::BTreeSet<_>>().into_iter().collect()
}

/// The SQLite files beside the database that only an open connection creates.
const SIDECARS: &[&str] = &["resume.db-wal", "resume.db-shm", "resume.db-journal"];

/// The source as the owner leaves it after a clean shutdown: no -wal, -shm or -journal file.
fn assert_clean(data: &Path) {
    let found: Vec<&str> = SIDECARS.iter().copied().filter(|f| data.join(f).exists()).collect();
    assert!(found.is_empty(), "the source has SQLite side files {found:?} in {}", data.display());
}

/// Row counts read from a byte copy of the database (and its WAL), so counting never creates
/// -wal or -shm files in the source.
fn counts_of_copy(db: &Path) -> BTreeMap<String, u64> {
    let tmp = tempfile::tempdir().unwrap();
    let copy = tmp.path().join("resume.db");
    std::fs::copy(db, &copy).unwrap();
    let wal = db.with_file_name("resume.db-wal");
    if wal.is_file() {
        std::fs::copy(&wal, tmp.path().join("resume.db-wal")).unwrap();
    }
    counts(&copy)
}

fn counts(db: &Path) -> BTreeMap<String, u64> {
    let c = Connection::open_with_flags(db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    user_tables(&c)
        .unwrap()
        .into_iter()
        .map(|t| {
            let n: u64 = c.query_row(&format!("SELECT count(*) FROM \"{t}\""), [], |r| r.get(0)).unwrap();
            (t, n)
        })
        .collect()
}

fn cli(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_resume"))
        .arg("migrate-data")
        .args(args)
        .args(["--live-port", &QUIET_PORT.to_string()])
        .env("RESUME_FAKE_MAIL", "1")
        .env("RESUME_FAKE_ASSISTANT", "1")
        .env("RESUME_FAKE_KEYCHAIN", "1")
        .output()
        .unwrap()
}

fn text(o: &Output) -> String {
    format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))
}

fn mode(p: &Path) -> u32 {
    std::fs::metadata(p).unwrap().permissions().mode() & 0o777
}

fn opts(from: &Path, to: &Path) -> MigrateOpts {
    let mut o = MigrateOpts::new(from.to_path_buf(), to.to_path_buf());
    o.live_ports = vec![QUIET_PORT];
    o
}

#[test]
fn a_checkout_migrates_with_equal_counts_and_the_source_is_untouched() {
    let d = tempfile::tempdir().unwrap();
    let src_root = d.path().join("old-checkout");
    let data = source(&src_root);
    // Counted on a copy: even a read-only SQLite connection leaves -wal and -shm files behind.
    let want = counts_of_copy(&data.join("resume.db"));
    assert_clean(&data);
    let before = snapshot(&src_root);
    assert!(want.values().all(|&n| n > 0), "the fixture fills every table: {want:?}");
    let to = d.path().join("new-data");

    let o = cli(&["--from", src_root.to_str().unwrap(), "--to", to.to_str().unwrap()]);
    assert!(o.status.success(), "{}", text(&o));

    assert_eq!(counts(&to.join("resume.db")), want, "every table has the same row count");
    assert_eq!(changed(&snapshot(&src_root), &before), Vec::<PathBuf>::new(), "no source file changed, appeared or disappeared");
    assert_clean(&data);
    for f in ["profile.toml", "lexicon.txt", "sources/jordan-sample.txt", "profile.backups/profile-1.toml", "backups/20261201-000000-000/export.json"] {
        assert!(to.join(f).is_file(), "{f} copied");
    }
    assert!(to.join("output/Jordan-Example-Resume.pdf").is_file(), "the sibling output/ comes along");
    assert!(to.join("jobs/example-analyst.txt").is_file(), "the sibling jobs/ comes along");
    assert!(!to.join("apply-browser").exists() && !to.join("cache/apply-browser").exists(), "no browser profile without the flag");

    let marker: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(to.join("migrated-from.json")).unwrap()).unwrap();
    assert_eq!(marker["from"].as_str(), Some(src_root.to_str().unwrap()), "{marker}");
    assert!(marker["at"].as_u64().is_some_and(|t| t > 0), "{marker}");
    assert_eq!(marker["counts"]["applications"].as_u64(), Some(want["applications"]), "{marker}");
    assert_eq!(marker["app_version"].as_str(), Some(env!("CARGO_PKG_VERSION")), "{marker}");

    // Modes: folders 0700, files 0600.
    for dir in [to.clone(), to.join("sources"), to.join("backups"), to.join("output"), to.join("jobs")] {
        assert_eq!(mode(&dir), 0o700, "{}", dir.display());
    }
    for f in ["resume.db", "profile.toml", "sources/jordan-sample.txt", "output/Jordan-Example-Resume.pdf", "migrated-from.json"] {
        assert_eq!(mode(&to.join(f)), 0o600, "{f}");
    }
}

#[test]
fn a_data_folder_itself_can_be_the_source() {
    let d = tempfile::tempdir().unwrap();
    let data = source(&d.path().join("checkout"));
    assert_clean(&data);
    let want = counts_of_copy(&data.join("resume.db"));
    let to = d.path().join("new-data");
    let o = cli(&["--from", data.to_str().unwrap(), "--to", to.to_str().unwrap()]);
    assert!(o.status.success(), "{}", text(&o));
    assert_eq!(counts(&to.join("resume.db")), want);
    assert_clean(&data);
}

#[test]
fn a_dry_run_writes_nothing() {
    let d = tempfile::tempdir().unwrap();
    let src_root = d.path().join("old");
    let data = source(&src_root);
    assert_clean(&data);
    let before = snapshot(&src_root);
    let to = d.path().join("new-data");
    let o = cli(&["--from", src_root.to_str().unwrap(), "--to", to.to_str().unwrap(), "--dry-run"]);
    assert!(o.status.success(), "{}", text(&o));
    let out = text(&o);
    assert!(out.contains("applications") && out.contains("Dry run"), "the plan names the tables: {out}");
    assert!(!to.exists(), "a dry run creates no target");
    assert_eq!(changed(&snapshot(&src_root), &before), Vec::<PathBuf>::new(), "a dry run writes nothing to the source");
    assert_clean(&data);
}

#[test]
fn a_non_empty_target_is_refused() {
    let d = tempfile::tempdir().unwrap();
    let src_root = d.path().join("old");
    source(&src_root);
    let to = d.path().join("busy");
    write(&to.join("keep-me.txt"), "already here");
    let o = cli(&["--from", src_root.to_str().unwrap(), "--to", to.to_str().unwrap()]);
    assert!(!o.status.success(), "{}", text(&o));
    assert!(text(&o).contains("isn't empty"), "{}", text(&o));
    assert_eq!(std::fs::read_dir(&to).unwrap().count(), 1, "nothing was added");
    assert_eq!(std::fs::read_to_string(to.join("keep-me.txt")).unwrap(), "already here");
}

#[test]
fn a_source_whose_server_answers_is_refused() {
    use std::io::{Read, Write};
    let d = tempfile::tempdir().unwrap();
    let src_root = d.path().join("old");
    source(&src_root);
    let to = d.path().join("new-data");
    // A stand-in server answering /api/health on a test port.
    let port = 9334;
    let listener = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
    let server = std::thread::spawn(move || {
        if let Ok((mut s, _)) = listener.accept() {
            let mut buf = [0u8; 512];
            let _ = s.read(&mut buf);
            let _ = s.write_all(b"HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
        }
    });
    let o = Command::new(env!("CARGO_BIN_EXE_resume"))
        .args(["migrate-data", "--from", src_root.to_str().unwrap(), "--to", to.to_str().unwrap(), "--live-port", &port.to_string()])
        .output()
        .unwrap();
    server.join().unwrap();
    assert!(!o.status.success(), "{}", text(&o));
    assert!(text(&o).contains("Stop the running server first"), "{}", text(&o));
    assert!(!to.exists(), "nothing was copied");
}

#[test]
fn a_locked_source_is_refused() {
    let d = tempfile::tempdir().unwrap();
    let src_root = d.path().join("old");
    let data = source(&src_root);
    let to = d.path().join("new-data");
    let lock = resume::store::lock::DataLock::acquire(&data, resume::store::lock::LockKind::Serve).unwrap();
    let err = migrate::run(&opts(&src_root, &to), &mut |_| {}).unwrap_err();
    drop(lock);
    assert!(format!("{err:#}").contains("Stop the running server first"), "{err:#}");
    assert!(!to.exists(), "nothing was copied");
}

#[test]
fn a_count_mismatch_removes_the_partial_target_and_names_the_table() {
    let d = tempfile::tempdir().unwrap();
    let src_root = d.path().join("old");
    let data = source(&src_root);
    assert_clean(&data);
    let before = snapshot(&src_root);
    let to = d.path().join("new-data");
    let mut o = opts(&src_root, &to);
    // Simulate a bad copy: one row goes missing from the target before the counts are compared.
    o.tamper = Some(Arc::new(|db: &Path| {
        Connection::open(db).unwrap().execute("DELETE FROM applications WHERE rowid IN (SELECT rowid FROM applications LIMIT 1)", []).unwrap();
    }));
    let err = migrate::run(&o, &mut |_| {}).unwrap_err();
    let msg = format!("{err:#}");
    assert!(msg.contains("applications"), "the error names the table: {msg}");
    assert!(!to.exists(), "the partial target is removed");
    assert_eq!(changed(&snapshot(&src_root), &before), Vec::<PathBuf>::new());
    assert_clean(&data);
    assert!(data.join("resume.db").is_file());
}

#[test]
fn the_browser_profile_is_copied_only_with_the_flag() {
    let d = tempfile::tempdir().unwrap();
    let src_root = d.path().join("old");
    source(&src_root);
    let to = d.path().join("new-data");
    let cache = d.path().join("cache");
    let mut o = opts(&src_root, &to);
    o.cache = Some(cache.clone());
    o.with_browser_profile = true;
    let mut events: Vec<Progress> = vec![];
    let done = migrate::run(&o, &mut |e| events.push(e.clone())).unwrap();
    assert!(done.plan.browser_profile_bytes.is_some_and(|b| b > 0), "the plan reports the profile's size");
    assert!(cache.join("apply-browser/Default/Preferences").is_file(), "the profile goes to the cache folder");
    assert!(!to.join("apply-browser").exists(), "not into the data folder");
    assert_eq!(mode(&cache.join("apply-browser")), 0o700);
    let steps: Vec<&str> = events.iter().map(|e| e.step.as_str()).collect();
    for s in ["check", "database", "verify", "files", "browser", "done"] {
        assert!(steps.contains(&s), "a {s} progress event: {steps:?}");
    }
}

#[test]
fn a_target_inside_the_source_is_refused() {
    let d = tempfile::tempdir().unwrap();
    let src_root = d.path().join("old");
    let data = source(&src_root);
    let to = data.join("nested");
    let err = migrate::run(&opts(&src_root, &to), &mut |_| {}).unwrap_err();
    assert!(format!("{err:#}").contains("inside"), "{err:#}");
    assert!(!to.exists());
}

#[test]
fn a_browser_cache_inside_the_source_is_refused() {
    let d = tempfile::tempdir().unwrap();
    let src_root = d.path().join("old");
    let data = source(&src_root);
    let before = snapshot(&src_root);
    let to = d.path().join("new-data");
    for cache in [data.join("cache"), src_root.join("output/cache"), src_root.clone(), d.path().to_path_buf()] {
        let mut o = opts(&src_root, &to);
        o.cache = Some(cache.clone());
        o.with_browser_profile = true;
        let err = migrate::run(&o, &mut |_| {}).unwrap_err();
        assert!(format!("{err:#}").contains("inside"), "{}: {err:#}", cache.display());
        assert!(!to.exists(), "nothing was copied for {}", cache.display());
    }
    assert_eq!(changed(&snapshot(&src_root), &before), Vec::<PathBuf>::new(), "nothing was written to the source");
    // Without the flag the cache folder is never used, so it is not checked.
    let mut o = opts(&src_root, &to);
    o.cache = Some(data.join("cache"));
    migrate::run(&o, &mut |_| {}).unwrap();
    assert!(!data.join("cache").exists());
}

#[test]
fn a_folder_without_data_is_refused() {
    let d = tempfile::tempdir().unwrap();
    let empty = d.path().join("nothing-here");
    std::fs::create_dir_all(&empty).unwrap();
    let to = d.path().join("new-data");
    let err = migrate::run(&opts(&empty, &to), &mut |_| {}).unwrap_err();
    assert!(format!("{err:#}").contains("No Bullmastiff data"), "{err:#}");
    assert!(!to.exists());
}

// ------------------------------------------------------------------ POST /api/migrate

mod api {
    use super::*;
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use resume::engine::Paths;
    use resume::server::{router, AppConfig, AppState};
    use resume::store::import::open_data_dir;
    use tower::ServiceExt;

    fn app(root: &Path) -> axum::Router {
        std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
        std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
        let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
        paths.out = root.join("output");
        paths.jobs = root.join("jobs");
        router(AppState::new(AppConfig::with_engine(paths, open_data_dir(root).unwrap().store)).unwrap())
    }

    async fn post(app: &axum::Router, body: serde_json::Value) -> (StatusCode, String, String) {
        let r = Request::builder()
            .method(Method::POST)
            .uri("/api/migrate")
            .header(header::HOST, "127.0.0.1:9333")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let res = app.clone().oneshot(r).await.unwrap();
        let s = res.status();
        let ct = res.headers().get(header::CONTENT_TYPE).map(|v| v.to_str().unwrap().to_string()).unwrap_or_default();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (s, ct, String::from_utf8_lossy(&bytes).into_owned())
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_route_streams_progress_and_ends_with_done() {
        let d = tempfile::tempdir().unwrap();
        let hud = d.path().join("hud");
        std::fs::create_dir_all(&hud).unwrap();
        let a = app(&hud);
        let src_root = d.path().join("old");
        let data = source(&src_root);
        assert_clean(&data);
        let before = snapshot(&src_root);
        let to = d.path().join("new-data");
        let (s, ct, body) = post(&a, serde_json::json!({ "from": src_root, "to": to, "dry_run": false, "live_ports": [QUIET_PORT] })).await;
        assert_eq!(s, StatusCode::OK, "{body}");
        assert!(ct.starts_with("text/event-stream"), "{ct}");
        assert!(body.contains("event: progress"), "{body}");
        assert!(body.contains("event: done"), "{body}");
        assert!(!body.contains("event: error"), "{body}");
        assert!(counts(&to.join("resume.db"))["applications"] > 0);
        assert_eq!(changed(&snapshot(&src_root), &before), Vec::<PathBuf>::new());
        assert_clean(&data);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_route_reports_a_refusal_as_an_error_event() {
        let d = tempfile::tempdir().unwrap();
        let hud = d.path().join("hud");
        std::fs::create_dir_all(&hud).unwrap();
        let a = app(&hud);
        let src_root = d.path().join("old");
        source(&src_root);
        // The HUD's own (non-empty) data folder is never a target.
        let (s, _, body) = post(&a, serde_json::json!({ "from": src_root, "to": hud, "live_ports": [QUIET_PORT] })).await;
        assert_eq!(s, StatusCode::OK, "{body}");
        assert!(body.contains("event: error"), "{body}");
        assert!(body.contains("isn't empty"), "{body}");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_relative_path_is_a_bad_request() {
        let d = tempfile::tempdir().unwrap();
        let hud = d.path().join("hud");
        std::fs::create_dir_all(&hud).unwrap();
        let a = app(&hud);
        let (s, _, body) = post(&a, serde_json::json!({ "from": "old/data", "to": "/tmp/x" })).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}");
    }
}
