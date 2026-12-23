//! desktop-shell-macos 3.1 (design D3): one server per data folder.
//!
//! A server takes `<data>/.lock` (an OS file lock, so a killed process releases it) and records
//! `{pid, started_at, kind}`. A second server on the same folder fails with `AlreadyRunning`
//! naming the holder; read-only opens (`resume mcp`, the store's plain open) still work, and a
//! migration of the folder refuses a locked source.
//!
//! Every test uses its own temp folder with the fictional profile (Jordan Sample) and fakes.

use resume::app::{self, Fakes, Layout, StartOpts};
use resume::store::lock::{self, AlreadyRunning, DataLock, LockKind};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn data_folder() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("Bullmastiff");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::copy(root().join("tests/fixtures/apply/profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(root().join("tests/fixtures/lexicon.txt"), data.join("lexicon.txt")).unwrap();
    (dir, data)
}

fn opts() -> StartOpts {
    StartOpts { port: 0, session: false, background: false, poll_every: None, fakes: Fakes::all(), apply_factory: None }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_second_start_on_the_same_folder_is_refused_naming_the_holder() {
    let (_t, data) = data_folder();
    let first = app::start(Layout::standalone(&data).unwrap(), opts()).await.unwrap();
    let err = match app::start(Layout::standalone(&data).unwrap(), opts()).await {
        Ok(_) => panic!("a second server started on a locked data folder"),
        Err(e) => e,
    };
    let running = lock::already_running(&err).unwrap_or_else(|| panic!("not AlreadyRunning: {err:#}"));
    let holder = running.holder.clone().expect("the holder's info");
    assert_eq!(holder.kind, LockKind::Desktop);
    assert_eq!(holder.pid, std::process::id());
    let msg = running.to_string();
    assert!(msg.starts_with("Bullmastiff is already running on this data folder"), "{msg}");
    assert!(msg.contains("desktop app") && msg.contains(&format!("pid {}", std::process::id())), "{msg}");
    assert_eq!(lock::EXIT_ALREADY_RUNNING, 3);
    first.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_lock_is_released_on_shutdown() {
    let (_t, data) = data_folder();
    let first = app::start(Layout::standalone(&data).unwrap(), opts()).await.unwrap();
    assert!(lock::holder(&data).unwrap().is_some(), "the running server holds the lock");
    first.shutdown().await;
    assert!(lock::holder(&data).unwrap().is_none(), "the lock is free after shutdown");
    let again = app::start(Layout::standalone(&data).unwrap(), opts()).await.unwrap();
    again.shutdown().await;
}

#[test]
fn the_cli_layout_locks_as_serve() {
    let (_t, data) = data_folder();
    let held = DataLock::acquire(&data, LockKind::Serve).unwrap();
    let err = DataLock::acquire(&data, LockKind::Desktop).expect_err("the second acquire fails");
    let running = err.downcast_ref::<AlreadyRunning>().expect("AlreadyRunning");
    let holder = running.holder.clone().unwrap();
    assert_eq!(holder.kind, LockKind::Serve);
    assert!(running.to_string().contains("resume serve"), "{running}");
    assert!(holder.started_at > 0);
    drop(held);
    DataLock::acquire(&data, LockKind::Desktop).unwrap();
}

#[test]
fn read_only_opens_work_while_the_lock_is_held() {
    let (_t, data) = data_folder();
    let _held = DataLock::acquire(&data, LockKind::Desktop).unwrap();
    // `resume doctor` and other read-only commands open the store without the lock.
    let opened = resume::store::import::open_data_dir(&data).unwrap();
    assert!(opened.lock.is_none());
    drop(opened);
    // `resume mcp` on the same folder answers `initialize`.
    let mut child = Command::new(env!("CARGO_BIN_EXE_resume"))
        .current_dir(&data)
        .arg("--profile")
        .arg(data.join("profile.toml"))
        .arg("--lexicon")
        .arg(data.join("lexicon.txt"))
        .args(["mcp", "--workspace"])
        .arg(&data)
        .env_remove("ANTHROPIC_API_KEY")
        .env("RESUME_FAKE_ASSISTANT", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    writeln!(
        stdin,
        r#"{{"jsonrpc":"2.0","id":1,"method":"initialize","params":{{"protocolVersion":"2024-11-05","capabilities":{{}},"clientInfo":{{"name":"t","version":"0"}}}}}}"#
    )
    .unwrap();
    stdin.flush().unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
    let _ = child.kill();
    let _ = child.wait();
    assert!(line.contains("\"id\":1") && line.contains("result"), "mcp did not answer while the lock was held: {line:?}");
}

#[test]
fn a_migration_refuses_a_locked_source() {
    let (_t, data) = data_folder();
    lock::ensure_unlocked(&data).unwrap();
    let held = DataLock::acquire(&data, LockKind::Desktop).unwrap();
    let err = lock::ensure_unlocked(&data).expect_err("a locked source is refused");
    assert!(err.downcast_ref::<AlreadyRunning>().is_some(), "{err:#}");
    drop(held);
    lock::ensure_unlocked(&data).unwrap();
}

/// The child half of [`the_lock_is_released_after_a_crash`]: holds the lock until killed.
#[test]
fn lock_holder_child() {
    let Some(dir) = std::env::var_os("BM_LOCK_CHILD_DIR") else { return };
    let _held = DataLock::acquire(Path::new(&dir), LockKind::Serve).unwrap();
    println!("HELD");
    std::io::stdout().flush().unwrap();
    std::thread::sleep(Duration::from_secs(60));
}

#[test]
fn the_lock_is_released_after_a_crash() {
    let (_t, data) = data_folder();
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["lock_holder_child", "--exact", "--nocapture", "--test-threads=1"])
        .env("BM_LOCK_CHILD_DIR", &data)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let out = child.stdout.take().unwrap();
    let mut reader = BufReader::new(out);
    let started = Instant::now();
    let mut line = String::new();
    while !line.contains("HELD") && started.elapsed() < Duration::from_secs(20) {
        line.clear();
        if reader.read_line(&mut line).unwrap() == 0 {
            break;
        }
    }
    assert!(line.contains("HELD"), "the child never took the lock");
    let holder = lock::holder(&data).unwrap().expect("the child holds the lock");
    assert_eq!(holder.pid, child.id());
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(lock::holder(&data).unwrap().is_none(), "a killed holder's lock is released by the OS");
    DataLock::acquire(&data, LockKind::Desktop).unwrap();
}

#[test]
fn resume_serve_on_a_locked_folder_exits_3() {
    let (_t, data) = data_folder();
    let _held = DataLock::acquire(&data, LockKind::Desktop).unwrap();
    let out = Command::new(env!("CARGO_BIN_EXE_resume"))
        .current_dir(&data)
        .arg("--profile")
        .arg(data.join("profile.toml"))
        .arg("--lexicon")
        .arg(data.join("lexicon.txt"))
        .args(["serve", "--port", "0", "--workspace"])
        .arg(&data)
        .env("RESUME_FAKE_MAIL", "1")
        .env("RESUME_FAKE_ASSISTANT", "1")
        .env("RESUME_FAKE_KEYCHAIN", "1")
        .env("RESUME_SCHEDULER", "off")
        .env("RESUME_NO_APPLY_BROWSER", "1")
        .output()
        .unwrap();
    let err = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(3), "stderr: {err}");
    assert!(err.contains("Bullmastiff is already running on this data folder (desktop app, pid"), "{err}");
}

/// The tray's Pause background checks (desktop-shell-macos D4): the pollers stop, then come back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn background_checks_pause_and_resume() {
    let (_t, data) = data_folder();
    let mut o = opts();
    o.background = true;
    o.poll_every = Some(Duration::from_secs(60));
    let mut srv = app::start(Layout::standalone(&data).unwrap(), o).await.unwrap();
    let running = srv.background_tasks();
    assert!(running > 0);
    srv.pause_background();
    assert!(srv.background_paused());
    assert_eq!(srv.background_tasks(), 0);
    srv.resume_background();
    assert!(!srv.background_paused());
    assert_eq!(srv.background_tasks(), running);
    srv.shutdown().await;
}
