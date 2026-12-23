//! desktop-core-portable compatibility guard (design "Migration Plan"): a build run from a source
//! checkout that already has `data/` keeps using that `data/`. Nothing is moved, copied, reset or
//! re-seeded, and `migrate-data` never runs on its own. The secrets keep their Keychain service
//! names, so the items saved by an older build are still found.
//!
//! This is the owner's everyday command: `./target/release/resume serve --port <p>` from the
//! checkout, with no `--data-dir`, `--workspace` or `RESUME_DATA_DIR`. Two guards:
//!
//! - `a_build_run_from_a_checkout_keeps_using_its_data_folder` runs the built binary from this
//!   crate's checkout. It needs a checkout without `data/` (CI's fresh clone, a worktree), so it is
//!   `#[ignore]`d and fails, never passes silently, where `data/` already exists. CI runs it in the
//!   release profile (`desktop-ci.yml`, "Checkout data/ compatibility"):
//!   `cargo test --release --test checkout_data_compat -- --include-ignored`.
//! - `a_copied_binary_uses_the_data_folder_of_the_checkout_it_runs_from` runs anywhere: it copies
//!   the binary into `<tmp>/checkout/target/release/resume` beside a fictional `<tmp>/checkout/data`.
//!   It relies on runtime checkout detection (cp-dirs, design D1). Before it starts a server it asks
//!   `resume doctor` (read-only) which data folder the binary resolves, and stops there when that
//!   is not the temp checkout's, so it never serves another folder.
//!
//! Safety: only fictional data (Jordan Sample) in folders the test creates and removes; an
//! existing `data/` is never touched. Servers listen on test ports (9320-9339), with the fake mail,
//! assistant and keychain, and a temporary HOME.
#![cfg(unix)]

mod session_link;

use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const PORT: u16 = 9330;
const COPY_PORT: u16 = 9331;
const MARKER_KEY: &str = "compat.marker";

fn checkout() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

/// Removes what the test created in the checkout, even when an assertion fails.
struct Cleanup {
    paths: Vec<PathBuf>,
    child: Option<Child>,
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        if let Some(c) = &mut self.child {
            let _ = c.kill();
            let _ = c.wait();
        }
        for p in &self.paths {
            let _ = std::fs::remove_dir_all(p);
        }
    }
}

fn http_get(port: u16, path: &str, cookie: &str) -> (u16, String) {
    let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(60))).unwrap();
    write!(s, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nCookie: bm_session={cookie}\r\nConnection: close\r\n\r\n").unwrap();
    let mut raw = String::new();
    s.read_to_string(&mut raw).unwrap();
    let status = raw.split_whitespace().nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
    let body = raw.split_once("\r\n\r\n").map(|(_, b)| b.to_string()).unwrap_or_default();
    // A chunked body: keep the JSON object between the first '{' and the last '}'.
    let body = match (body.find('{'), body.rfind('}')) {
        (Some(a), Some(b)) if b > a => body[a..=b].to_string(),
        _ => body,
    };
    (status, body)
}

fn marker(db: &Path) -> Option<String> {
    let c = rusqlite::Connection::open_with_flags(db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    c.query_row("SELECT value FROM settings WHERE key = ?1", [MARKER_KEY], |r| r.get::<_, String>(0)).ok()
}

/// The fictional "existing" data folder: a profile, a lexicon and a database with a marker.
fn existing_data(data: &Path) {
    let fx = checkout().join("tests/fixtures");
    std::fs::create_dir_all(data).unwrap();
    std::fs::copy(fx.join("profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(fx.join("lexicon.txt"), data.join("lexicon.txt")).unwrap();
    let opened = resume::store::import::open_data_dir(data).unwrap();
    opened.store.with(|s| s.settings().set(MARKER_KEY, &serde_json::json!("jordan-sample-existing"))).unwrap();
}

fn fake_env(c: &mut Command, home: &Path) {
    c.env_remove("RESUME_DATA_DIR")
        .env("HOME", home)
        .env("RESUME_FAKE_MAIL", "1")
        .env("RESUME_FAKE_ASSISTANT", "1")
        .env("RESUME_FAKE_KEYCHAIN", "1")
        .env("RESUME_NO_APPLY_BROWSER", "1")
        .env("RESUME_SCHEDULER", "off");
}

/// The owner's command, `<bin> serve --port <port>` from `root` (no --data-dir, no --workspace, no
/// RESUME_DATA_DIR): it locks and reports `root/data`, keeps its database and profile, runs no
/// migration and writes nothing to the OS application folders.
fn serve_keeps_using(bin: &Path, root: &Path, port: u16, cleanup: &mut Cleanup) {
    let data = root.join("data");
    let profile_before = std::fs::read(data.join("profile.toml")).unwrap();
    let home = tempfile::tempdir().unwrap();
    let mut cmd = Command::new(bin);
    cmd.current_dir(root).args(["serve", "--port", &port.to_string()]);
    fake_env(&mut cmd, home.path());
    let mut child = cmd.stdout(Stdio::null()).stderr(Stdio::piped()).spawn().unwrap();
    let stderr = std::io::BufReader::new(child.stderr.take().unwrap());
    cleanup.child = Some(child);
    let mut lines = stderr.lines();
    let started = Instant::now();
    let mut log = vec![];
    let online = loop {
        match lines.next() {
            Some(Ok(l)) if l.contains("HUD online at") => break l,
            Some(Ok(l)) => log.push(l),
            _ => panic!("resume serve stopped before it was online:\n{}", log.join("\n")),
        }
        assert!(started.elapsed() < Duration::from_secs(120), "resume serve took too long:\n{}", log.join("\n"));
    };
    let _drain = std::thread::spawn(move || lines.map_while(Result::ok).count());
    let token = online.split("/__session?t=").nth(1).and_then(|t| t.split_whitespace().next()).expect("the one-time session link").to_string();
    let token = session_link::open(port, &token);

    // The server holds the checkout's data/ (its lock is there) and reports it as its data folder.
    assert!(resume::store::lock::holder(&data).unwrap().is_some(), "the server locked {}", data.display());
    let (status, body) = http_get(port, "/api/system", &token);
    assert_eq!(status, 200, "{body}");
    let report: serde_json::Value = serde_json::from_str(&body).unwrap_or_else(|e| panic!("{e}: {body}"));
    let data_check = report["checks"].as_array().unwrap().iter().find(|c| c["id"] == "data_dir").expect("a data_dir check").clone();
    let want = resume::core::system::display_path(&data, Some(home.path()));
    assert_eq!(data_check["path"].as_str(), Some(want.as_str()), "{report}");

    // Stop it cleanly (Ctrl-C), then look at what it left.
    let mut child = cleanup.child.take().unwrap();
    assert_eq!(unsafe { libc::kill(child.id() as i32, libc::SIGINT) }, 0);
    let stopped = Instant::now();
    while child.try_wait().unwrap().is_none() {
        assert!(stopped.elapsed() < Duration::from_secs(10), "resume serve did not stop");
        std::thread::sleep(Duration::from_millis(50));
    }

    assert_eq!(marker(&data.join("resume.db")).as_deref(), Some("\"jordan-sample-existing\""), "the same database, not a fresh one");
    assert_eq!(std::fs::read(data.join("profile.toml")).unwrap(), profile_before, "the profile was not re-seeded");
    assert!(!data.join("migrated-from.json").exists(), "migrate-data never runs on its own");
    let os_dirs: Vec<PathBuf> = ["Library/Application Support", "Library/Caches", "Library/Logs", ".local/share", ".config"]
        .iter()
        .map(|d| home.path().join(d))
        .filter(|p| p.exists())
        .collect();
    assert!(os_dirs.is_empty(), "nothing was written to the OS application folders: {os_dirs:?}");
}

#[test]
#[ignore = "needs a checkout without data/; CI runs it: cargo test --release --test checkout_data_compat -- --include-ignored"]
fn a_build_run_from_a_checkout_keeps_using_its_data_folder() {
    let root = checkout();
    let data = root.join("data");
    assert!(
        !data.exists(),
        "{} already has a data/ folder, and this test never touches existing data. Run it from a checkout without data/ (a fresh clone or a worktree); a_copied_binary_uses_the_data_folder_of_the_checkout_it_runs_from runs anywhere.",
        root.display()
    );
    let mut cleanup = Cleanup { paths: vec![data.clone()], child: None };
    if !root.join("output").exists() {
        cleanup.paths.push(root.join("output"));
    }
    existing_data(&data);
    serve_keeps_using(Path::new(env!("CARGO_BIN_EXE_resume")), &root, PORT, &mut cleanup);
}

#[test]
fn a_copied_binary_uses_the_data_folder_of_the_checkout_it_runs_from() {
    // A fictional checkout in a temp folder: the binary at target/release/resume, data/ beside it.
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap().join("checkout");
    let bin = root.join("target/release/resume");
    std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
    std::fs::copy(env!("CARGO_BIN_EXE_resume"), &bin).unwrap();
    std::fs::write(root.join("Cargo.toml"), "[package]\nname = \"resume\"\nversion = \"0.0.0\"\n").unwrap();
    let data = root.join("data");
    existing_data(&data);
    let mut cleanup = Cleanup { paths: vec![], child: None };

    // First ask the copy, read-only, which data folder it resolves. A build that would serve some
    // other folder (the one it was compiled in, the OS folders) stops here, before any server runs.
    let home = tempfile::tempdir().unwrap();
    let mut probe = Command::new(&bin);
    probe.current_dir(&root).args(["doctor", "--json"]);
    fake_env(&mut probe, home.path());
    let o = probe.output().unwrap();
    let report: serde_json::Value = serde_json::from_slice(&o.stdout).unwrap_or_else(|e| panic!("doctor --json ({e}): {}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr)));
    let got = report["checks"].as_array().unwrap().iter().find(|c| c["id"] == "data_dir").and_then(|c| c["path"].as_str()).unwrap_or_default().to_string();
    let want = resume::core::system::display_path(&data, Some(home.path()));
    assert_eq!(got, want, "the binary at {} resolves its data folder to {got}, not the checkout it runs from; no server was started", bin.display());

    serve_keeps_using(&bin, &root, COPY_PORT, &mut cleanup);
}

#[test]
fn secrets_keep_their_keychain_service_names() {
    // Items saved by an older build are looked up under these exact names.
    assert_eq!(resume::mail::transport::KEYCHAIN_SERVICE, "resume-hud-gmail");
    assert_eq!(resume::jobs::aggregators::KEYCHAIN_SERVICE, "resume-hud-aggregators");
}
