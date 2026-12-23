//! Compatibility pin (desktop-core-portable): the owner runs
//! `./target/release/resume serve --port <p>` from a checkout whose `data/` already holds their
//! database, profile and account. That command, from that folder, must keep using that `data/`:
//! no move, copy, reset or re-seed, and nothing new under the OS data dir.
//!
//! The test runs the built binary from this checkout. Run it against a release build as well:
//! `cargo test --release --test checkout_data`.
//!
//! Safety: it only runs when this checkout has no `data/` of its own (a clean worktree), creates
//! a fictional one (Jordan Sample) and removes exactly what it created. Where a `data/` already
//! exists (someone's real data) it is skipped and never touched, with a SKIPPED marker; on CI
//! (env `CI` set) that is a failure instead, so the check cannot pass without running.

mod session_link;

use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

/// In this stream's port range (never the owner's HUD port).
const PORT: u16 = 9311;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

/// Removes `data/` (and `output/` when the run created it) on every exit path.
struct Cleanup {
    paths: Vec<PathBuf>,
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        for p in &self.paths {
            let _ = std::fs::remove_dir_all(p);
        }
    }
}

struct Server {
    child: Child,
    token: String,
    log: std::sync::mpsc::Receiver<String>,
}

fn start(home: &Path) -> Server {
    let bin = PathBuf::from(env!("CARGO_BIN_EXE_resume"));
    // The owner's layout: the binary under <checkout>/target/<profile>/, run from <checkout>.
    let mut child = Command::new(&bin)
        .current_dir(root())
        .args(["serve", "--port", &PORT.to_string()])
        .env("HOME", home)
        .env("XDG_DATA_HOME", home.join(".local/share"))
        .env("XDG_CACHE_HOME", home.join(".cache"))
        .env("XDG_CONFIG_HOME", home.join(".config"))
        .env_remove("RESUME_DATA_DIR")
        .env("RESUME_FAKE_MAIL", "1")
        .env("RESUME_FAKE_ASSISTANT", "1")
        .env("RESUME_FAKE_KEYCHAIN", "1")
        .env("RESUME_NO_APPLY_BROWSER", "1")
        .env("RESUME_SCHEDULER", "off")
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let stderr = std::io::BufReader::new(child.stderr.take().unwrap());
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for l in stderr.lines().map_while(Result::ok) {
            if tx.send(l).is_err() {
                break;
            }
        }
    });
    let started = Instant::now();
    let mut seen = vec![];
    loop {
        match rx.recv_timeout(Duration::from_secs(1)) {
            Ok(l) if l.contains("HUD online at") => {
                let token = l.split("/__session?t=").nth(1).expect("the one-time session link").split_whitespace().next().unwrap().to_string();
                let token = session_link::open(PORT, &token);
                return Server { child, token, log: rx };
            }
            Ok(l) => seen.push(l),
            Err(_) => {}
        }
        if started.elapsed() > Duration::from_secs(60) || child.try_wait().unwrap().is_some() {
            let _ = child.kill();
            panic!("resume serve did not come online:\n{}", seen.join("\n"));
        }
    }
}

impl Server {
    fn call(&self, method: &str, path: &str, body: &str) -> (u16, String) {
        let mut s = std::net::TcpStream::connect(("127.0.0.1", PORT)).unwrap();
        write!(
            s,
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{PORT}\r\nCookie: bm_session={}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            self.token,
            body.len()
        )
        .unwrap();
        let mut raw = String::new();
        let _ = s.read_to_string(&mut raw);
        let status = raw.split_whitespace().nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
        (status, raw)
    }

    fn stop(mut self) -> String {
        unsafe { libc::kill(self.child.id() as i32, libc::SIGINT) };
        let started = Instant::now();
        while self.child.try_wait().unwrap().is_none() {
            if started.elapsed() > Duration::from_secs(10) {
                let _ = self.child.kill();
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = self.child.wait();
        self.log.try_iter().collect::<Vec<_>>().join("\n")
    }
}

fn snapshot(dir: &Path) -> Vec<(String, Vec<u8>)> {
    ["profile.toml", "lexicon.txt", "marker.txt"].iter().map(|n| (n.to_string(), std::fs::read(dir.join(n)).unwrap())).collect()
}

/// Whether the compatibility test must be skipped: `Some(marker)` when `data/` already exists (it is
/// never touched). On CI (env `CI` set) an existing `data/` is a failure, not a skip: the checkout
/// is meant to be clean, and a silent skip would let the guarantee go unchecked.
fn skip_reason(data: &Path, ci: bool) -> Option<String> {
    if !data.exists() {
        return None;
    }
    assert!(!ci, "{} exists on CI: the compatibility check needs a clean checkout and must not be skipped", data.display());
    Some(format!("SKIPPED serve_from_a_checkout_keeps_using_its_existing_data_dir: {} exists (real data is never touched); run in a clean checkout", data.display()))
}

#[test]
fn skip_is_visible_outside_ci() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(skip_reason(&dir.path().join("data"), false), None, "a clean checkout runs the test");
    let reason = skip_reason(dir.path(), false).expect("an existing data/ is skipped");
    assert!(reason.starts_with("SKIPPED"), "{reason}");
}

#[test]
#[should_panic(expected = "exists on CI")]
fn existing_data_on_ci_fails() {
    let dir = tempfile::tempdir().unwrap();
    skip_reason(dir.path(), true);
}

#[test]
fn serve_from_a_checkout_keeps_using_its_existing_data_dir() {
    let data = root().join("data");
    if let Some(reason) = skip_reason(&data, std::env::var_os("CI").is_some()) {
        eprintln!("{reason}");
        return;
    }
    let output = root().join("output");
    let mut cleanup = Cleanup { paths: vec![data.clone()] };
    if !output.exists() {
        cleanup.paths.push(output);
    }
    let home = tempfile::tempdir().unwrap();

    // An existing data/ with fictional content, as a long-used checkout has.
    std::fs::create_dir_all(&data).unwrap();
    std::fs::copy(root().join("tests/fixtures/profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(root().join("tests/fixtures/lexicon.txt"), data.join("lexicon.txt")).unwrap();
    std::fs::write(data.join("marker.txt"), "Jordan Sample's existing data folder\n").unwrap();
    let before = snapshot(&data);

    // First run: save the account.
    let s = start(home.path());
    let (st, raw) = s.call("PUT", "/api/account", r#"{"name":"Jordan Sample","email":"jordan.sample@example.com"}"#);
    let log = s.stop();
    assert_eq!(st, 200, "{raw}\n{log}");
    assert!(data.join("resume.db").exists(), "the database is created in the checkout's data/: {log}");
    assert_eq!(snapshot(&data), before, "existing files are neither reset nor re-seeded");

    // Second run: the same database, so the same account.
    let s = start(home.path());
    let (st, raw) = s.call("GET", "/api/account", "");
    let log = s.stop();
    assert_eq!(st, 200, "{raw}\n{log}");
    assert!(raw.contains("jordan.sample@example.com"), "the account saved in run 1 is read from the same data/: {raw}\n{log}");
    assert_eq!(snapshot(&data), before);

    // Nothing was moved or copied to an OS data dir.
    for os_dir in ["Library/Application Support/com.bullmastiff.resume-hud", ".local/share/resume-hud", "Library/Application Support/resume-hud"] {
        assert!(!home.path().join(os_dir).exists(), "{os_dir} was created; the checkout's data/ must stay in use");
    }
    drop(cleanup);
}
