//! desktop-shell-macos 5.1 (design D11): a local, redacted crash record; pollers that survive a
//! panic; an issue link the user opens themselves. Every secret below is fictional.

use resume::core::crash;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[test]
fn redact_removes_every_secret_shape() {
    let cases: &[(&str, &str, &str)] = &[
        ("email", "mail jordan.sample@example.com now", "<email>"),
        ("anthropic key", "key sk-ant-TEST-not-a-key", "<key>"),
        ("openai-style key", "sk-proj-TEST-not-a-key-0000000000", "<key>"),
        ("github token", "ghp_TESTnotAkey00000000000000000000000", "<key>"),
        ("session token", "GET /__session?t=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "<token>"),
        ("cookie", "Cookie: bm_session=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "<token>"),
        ("bearer", "Authorization: Bearer abc.DEF-123_456.xyz", "<token>"),
        ("home path", "/Users/jordansample/Library/Application Support/app", "~/Library"),
        ("app password", "the app password abcd efgh ijkl mnop was saved", "<secret>"),
        ("app password, no spaces", "pw=abcdefghijklmnop;", "<secret>"),
    ];
    for (what, input, want) in cases {
        let out = crash::redact(input);
        assert!(out.contains(want), "{what}: {out:?} lacks {want:?}");
    }
    let out = crash::redact("jordan.sample@example.com /Users/jordansample/x sk-ant-TEST-not-a-key");
    for leak in ["jordan.sample@", "example.com", "jordansample", "not-a-key"] {
        assert!(!out.contains(leak), "{leak} leaked: {out}");
    }
    // Ordinary text is left alone.
    let plain = "thread 'main' panicked at src/app.rs:42:5: index out of bounds";
    assert_eq!(crash::redact(plain), plain);
}

/// The child half of [`a_panic_writes_a_redacted_crash_file`].
#[test]
fn crash_child() {
    let Some(dir) = std::env::var_os("BM_CRASH_DIR") else { return };
    crash::install_panic_hook(Path::new(&dir));
    panic!("boom for jordan.sample@example.com with sk-ant-TEST-not-a-key in /Users/jordansample/data");
}

#[test]
fn a_panic_writes_a_redacted_crash_file() {
    let dir = tempfile::tempdir().unwrap();
    let out = Command::new(std::env::current_exe().unwrap())
        .args(["crash_child", "--exact", "--nocapture", "--test-threads=1"])
        .env("BM_CRASH_DIR", dir.path())
        .env("RUST_BACKTRACE", "1")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .unwrap();
    assert!(!out.status.success(), "the child should have panicked");
    let files: Vec<_> = std::fs::read_dir(dir.path())
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.file_name().unwrap().to_string_lossy().starts_with("crash-") && p.extension().is_some_and(|e| e == "txt"))
        .collect();
    assert_eq!(files.len(), 1, "{files:?}");
    let text = std::fs::read_to_string(&files[0]).unwrap();
    assert!(text.contains(&format!("Version: {}", env!("CARGO_PKG_VERSION"))), "{text}");
    assert!(text.contains(&format!("OS: {}", std::env::consts::OS)), "{text}");
    assert!(text.contains("Backtrace:"), "{text}");
    assert!(text.contains("boom for <email>"), "{text}");
    for leak in ["jordan.sample", "not-a-key", "/Users/jordansample"] {
        assert!(!text.contains(leak), "{leak} leaked into the crash file:\n{text}");
    }
    assert!(crash::unreviewed(dir.path()).is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_panicking_poller_is_restarted() {
    let runs = Arc::new(AtomicUsize::new(0));
    let r = runs.clone();
    let handle = resume::scheduler::inbox::spawn_poller(Duration::from_millis(10), move || {
        let r = r.clone();
        async move {
            let n = r.fetch_add(1, Ordering::SeqCst);
            if n == 1 {
                panic!("a poller panics once");
            }
        }
    });
    let started = Instant::now();
    while runs.load(Ordering::SeqCst) < 5 && started.elapsed() < Duration::from_secs(5) {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(runs.load(Ordering::SeqCst) >= 5, "the poller stopped after its panic");
    assert!(!handle.is_finished());
    handle.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_supervised_task_restarts_after_a_panic() {
    let runs = Arc::new(AtomicUsize::new(0));
    let r = runs.clone();
    let handle = crash::supervise("test task", move || {
        let r = r.clone();
        async move {
            if r.fetch_add(1, Ordering::SeqCst) == 0 {
                panic!("first run panics");
            }
            // The second run ends normally: supervision stops there.
        }
    });
    tokio::time::timeout(Duration::from_secs(5), handle).await.expect("the supervisor ends").unwrap();
    assert_eq!(runs.load(Ordering::SeqCst), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_app_keeps_serving_after_a_poller_panic() {
    use resume::app::{self, Fakes, Layout, StartOpts};
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("Bullmastiff");
    let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    std::fs::create_dir_all(&data).unwrap();
    std::fs::copy(root.join("tests/fixtures/apply/profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(root.join("tests/fixtures/lexicon.txt"), data.join("lexicon.txt")).unwrap();
    let opts = StartOpts { port: 0, session: false, background: false, poll_every: None, fakes: Fakes::all(), apply_factory: None };
    let srv = app::start(Layout::standalone(&data).unwrap(), opts).await.unwrap();
    let p = resume::scheduler::inbox::spawn_poller(Duration::from_millis(5), || async { panic!("always") });
    tokio::time::sleep(Duration::from_millis(100)).await;
    let addr = srv.addr;
    let status = tokio::task::spawn_blocking(move || {
        use std::io::{Read, Write};
        let mut s = std::net::TcpStream::connect(addr).unwrap();
        write!(s, "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").unwrap();
        let mut raw = String::new();
        s.read_to_string(&mut raw).unwrap();
        raw.lines().next().unwrap_or("").to_string()
    })
    .await
    .unwrap();
    assert!(status.contains("200"), "{status}");
    p.abort();
    srv.shutdown().await;
}

#[test]
fn the_issue_url_is_truncated_and_uses_the_crash_template() {
    let body = "x ".repeat(20_000);
    let url = crash::issue_url("https://github.com/example-org/bullmastiff", &body);
    assert!(url.starts_with("https://github.com/example-org/bullmastiff/issues/new?template=crash.yml&body="), "{url}");
    let encoded = url.split("&body=").nth(1).unwrap();
    assert!(encoded.len() <= crash::ISSUE_BODY_LIMIT, "{} > {}", encoded.len(), crash::ISSUE_BODY_LIMIT);
    assert_eq!(crash::ISSUE_BODY_LIMIT, 6 * 1024);
    // A short body is kept whole, redacted.
    let url = crash::issue_url("https://github.com/example-org/bullmastiff", "hi jordan.sample@example.com");
    assert!(url.ends_with("hi%20%3Cemail%3E"), "{url}");
}

#[test]
fn logs_rotate_daily_and_keep_seven() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(crash::log_name(2026, 12, 3), "hud-2026-12-03.log");
    for d in 1..=9 {
        std::fs::write(dir.path().join(crash::log_name(2026, 12, d)), "x").unwrap();
    }
    std::fs::write(dir.path().join("crash-1.txt"), "keep me").unwrap();
    crash::prune_logs(dir.path(), crash::LOGS_KEPT);
    let mut left: Vec<String> = std::fs::read_dir(dir.path()).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    left.sort();
    assert_eq!(crash::LOGS_KEPT, 7);
    assert_eq!(left.iter().filter(|n| n.starts_with("hud-")).count(), 7, "{left:?}");
    assert!(!left.contains(&"hud-2026-12-01.log".to_string()) && left.contains(&"hud-2026-12-09.log".to_string()));
    assert!(left.contains(&"crash-1.txt".to_string()));
}

#[test]
fn the_diagnostics_report_is_redacted() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(crash::log_name(2026, 12, 9)), "sent to jordan.sample@example.com\nline two\n").unwrap();
    let report = crash::report(Some(dir.path()));
    assert!(report.contains(&format!("Version: {}", env!("CARGO_PKG_VERSION"))), "{report}");
    assert!(report.contains("<email>") && !report.contains("jordan.sample"), "{report}");
    assert!(report.contains("line two"));
    let none = crash::report(None);
    assert!(none.contains("Version:"));
}
