//! desktop-shell-macos 2.1 (design D1, D5) and the minimal session gate the shell needs
//! (desktop-security-hardening D1): `resume::app::start` binds a random loopback port on a temp
//! data folder, hands out a per-launch session cookie, and shuts down gracefully within 5 s
//! (pollers stopped, the auto-apply browser closed, the WAL truncated). `resume serve` does the same
//! on Ctrl-C.
//!
//! Every test runs on its own temporary data folder with fake mail, a fake assistant, an in-memory
//! keychain and the scripted fake browser. Nothing touches `data/` or the network.

mod session_link;

use resume::app::{self, Fakes, Layout, StartOpts};
use resume::apply::fake::{self, FakeFactory};
use resume::engine::{Report, Source};
use resume::tracker::{BuildRecord, Tracker};
use std::io::{Read, Write};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

/// A fresh data folder seeded with the FICTIONAL apply profile (Jordan Sample).
fn data_folder() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("Bullmastiff");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::copy(root().join("tests/fixtures/apply/profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(root().join("tests/fixtures/lexicon.txt"), data.join("lexicon.txt")).unwrap();
    (dir, data)
}

fn opts(session: bool) -> StartOpts {
    StartOpts { port: 0, session, background: true, poll_every: Some(Duration::from_millis(50)), fakes: Fakes::all(), apply_factory: None }
}

struct Http {
    status: u16,
    head: String,
    body: String,
}

impl Http {
    fn header(&self, name: &str) -> Option<String> {
        self.head.lines().find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.trim().eq_ignore_ascii_case(name).then(|| v.trim().to_string())
        })
    }
}

/// One plain HTTP/1.1 GET on the blocking pool (no client library, Connection: close).
async fn get(addr: SocketAddr, path: &str, cookie: Option<&str>) -> Http {
    let path = path.to_string();
    let cookie = cookie.map(str::to_string);
    tokio::task::spawn_blocking(move || {
        let mut s = std::net::TcpStream::connect(addr).unwrap();
        let c = cookie.map(|c| format!("Cookie: {c}\r\n")).unwrap_or_default();
        write!(s, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n{c}Connection: close\r\n\r\n", addr.port()).unwrap();
        let mut raw = String::new();
        s.read_to_string(&mut raw).unwrap();
        let (head, body) = raw.split_once("\r\n\r\n").unwrap_or((raw.as_str(), ""));
        let status = head.split_whitespace().nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
        Http { status, head: head.to_string(), body: body.to_string() }
    })
    .await
    .unwrap()
}

fn wal_len(data: &Path) -> u64 {
    std::fs::metadata(data.join(format!("{}-wal", resume::store::import::DB_FILE))).map(|m| m.len()).unwrap_or(0)
}

#[test]
fn standalone_layout_keeps_everything_in_the_data_folder() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("fresh");
    let layout = Layout::standalone(&data).unwrap();
    let p = &layout.paths;
    for f in [&p.profile, &p.lexicon, &p.preamble] {
        assert!(f.starts_with(&data), "{} is outside the data folder", f.display());
        assert!(f.is_file(), "{} was not seeded", f.display());
    }
    assert!(p.out.starts_with(&data) && p.jobs.starts_with(&data));
    assert_eq!(p.root, data, "relative paths resolve inside the data folder, never the checkout");
    // The blank profile, never anybody's real one.
    let profile = std::fs::read_to_string(&p.profile).unwrap();
    assert_eq!(profile, std::fs::read_to_string(root().join("resources/blank-profile.toml")).unwrap());
    // A file the user already has is kept.
    std::fs::write(&p.profile, "# mine\n").unwrap();
    let again = Layout::standalone(&data).unwrap();
    assert_eq!(std::fs::read_to_string(&again.paths.profile).unwrap(), "# mine\n");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn start_binds_a_random_port_and_serves_the_session_exchange() {
    let (_dir, data) = data_folder();
    let srv = app::start(Layout::standalone(&data).unwrap(), opts(true)).await.unwrap();
    assert!(srv.addr.ip().is_loopback());
    assert_ne!(srv.addr.port(), 0);
    assert_ne!(srv.addr.port(), 7878, "never the CLI's default port");
    let token = srv.token().expect("a session token when the gate is on").to_string();
    assert_eq!(token.len(), 64, "32 random bytes, hex");
    assert!(token.chars().all(|c| c.is_ascii_hexdigit()));
    let url = srv.session_url();
    let code = url.strip_prefix(&format!("http://127.0.0.1:{}/__session?t=", srv.addr.port())).expect("a session link").to_string();
    assert_eq!(code.len(), 64, "32 random bytes, hex");
    assert_ne!(code, token, "the link never carries the token");
    assert_ne!(srv.session_url(), url, "each link is new");

    // No cookie: the API refuses, the embedded UI is still served.
    assert_eq!(get(srv.addr, "/api/health", None).await.status, 401);
    assert_eq!(get(srv.addr, "/pdf/nope", None).await.status, 401);
    assert_eq!(get(srv.addr, "/", None).await.status, 200);

    // A wrong token sets nothing.
    let bad = get(srv.addr, "/__session?t=00", None).await;
    assert_eq!(bad.status, 401);
    assert!(bad.header("set-cookie").is_none());
    assert!(bad.body.contains("session ended"), "{}", bad.body);
    assert_eq!(get(srv.addr, "/api/health", Some("bm_session=00")).await.status, 401);

    // The right one: an HttpOnly, SameSite=Strict cookie and a redirect to the HUD.
    let ok = get(srv.addr, &format!("/__session?t={code}"), None).await;
    assert_eq!(ok.status, 303);
    assert_eq!(ok.header("location").as_deref(), Some("/"));
    let cookie = ok.header("set-cookie").expect("a session cookie");
    assert!(cookie.starts_with(&format!("bm_session={token}")), "{cookie}");
    for attr in ["HttpOnly", "SameSite=Strict", "Path=/"] {
        assert!(cookie.contains(attr), "{cookie} lacks {attr}");
    }
    let health = get(srv.addr, "/api/health", Some(&format!("bm_session={token}"))).await;
    assert_eq!(health.status, 200, "{}", health.body);

    // The link is used up: 401 and no cookie, but a browser already signed in is just sent on.
    let again = get(srv.addr, &format!("/__session?t={code}"), None).await;
    assert_eq!(again.status, 401);
    assert!(again.header("set-cookie").is_none());
    assert_eq!(get(srv.addr, &format!("/__session?t={code}"), Some(&format!("bm_session={token}"))).await.status, 303);

    let report = srv.shutdown().await;
    assert!(!report.timed_out);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn without_the_gate_the_cli_behaviour_is_unchanged() {
    let (_dir, data) = data_folder();
    let srv = app::start(Layout::standalone(&data).unwrap(), opts(false)).await.unwrap();
    assert!(srv.token().is_none());
    assert_eq!(srv.session_url(), format!("http://127.0.0.1:{}/", srv.addr.port()));
    assert_eq!(get(srv.addr, "/api/health", None).await.status, 200);
    assert_eq!(get(srv.addr, "/__session?t=00", None).await.status, 404);
    srv.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn shutdown_stops_pollers_closes_the_browser_and_truncates_the_wal() {
    let (_dir, data) = data_folder();
    let factory = FakeFactory::new(fake::all_pages());
    let ctl = factory.control();
    let mut o = opts(true);
    o.apply_factory = Some(Arc::new(factory));
    let srv = app::start(Layout::standalone(&data).unwrap(), o).await.unwrap();
    let addr = srv.addr;

    // A mission with a supported listing, and an auto-apply session holding the fake browser.
    let paths = srv.paths().clone();
    std::fs::create_dir_all(&paths.jobs).unwrap();
    let jd = paths.jobs.join("demo.txt");
    std::fs::write(&jd, "Demo Robotics is hiring a Data Analyst to build SQL and Python dashboards and weekly reports.").unwrap();
    let pdf = paths.out.join("Jordan-demo-Resume.pdf");
    std::fs::write(&pdf, b"%PDF-1.4 fake").unwrap();
    let source = Source { url: fake::GREENHOUSE_4001.into(), strategy: "jsonld".into(), title: Some("Data Analyst".into()), company: Some("Demo Robotics".into()), quality: 1.0, checks: vec![] };
    let report = Report { match_pct: 80.0, source: Some(source), ..Default::default() };
    let mut tracker = Tracker::load(srv.store()).unwrap();
    let id = tracker.record_build(BuildRecord { job: "demo".into(), slug: "demo".into(), jd_file: jd, pdf: pdf.clone(), tex: pdf.with_extension("tex"), report }).unwrap();
    let mission = tracker.get(&id).cloned().unwrap();
    let apply = srv.apply().expect("auto-apply is on");
    apply.start(&mission).unwrap();
    let until = Instant::now() + Duration::from_secs(10);
    while ctl.launches() == 0 {
        assert!(Instant::now() < until, "the fake browser never launched");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(srv.apply_active(), "an application is being filled");
    assert!(!ctl.closed());

    // Some writes, so the WAL has frames to checkpoint.
    for i in 0..5 {
        srv.store().with(|s| s.audit().record(resume::store::audit::AuditKind::Import, &format!("write {i}"), None)).unwrap();
    }
    assert!(wal_len(&data) > 0, "the WAL holds the writes before shutdown");
    assert!(srv.background_tasks() > 0, "pollers were spawned");

    let started = Instant::now();
    let report = srv.shutdown().await;
    assert!(started.elapsed() < Duration::from_secs(5), "shutdown took {:?}", started.elapsed());
    assert!(!report.timed_out);
    assert!(report.pollers_stopped > 0 && report.pollers_finished, "{report:?}");
    assert!(report.apply_closed, "{report:?}");
    assert!(ctl.closed(), "the auto-apply browser is gone");
    assert!(report.wal_truncated, "{report:?}");
    assert_eq!(wal_len(&data), 0, "the WAL is empty after the checkpoint");
    assert!(std::net::TcpStream::connect(addr).is_err(), "no longer listening");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_start_error_names_the_reason() {
    let dir = tempfile::tempdir().unwrap();
    // A file where the data folder should be: the folder cannot be opened.
    let data = dir.path().join("not-a-folder");
    std::fs::write(&data, "x").unwrap();
    let err = Layout::standalone(&data).map(|_| ()).unwrap_err();
    assert!(format!("{err:#}").contains("not-a-folder"), "{err:#}");
}

#[test]
fn serve_shuts_down_gracefully_on_ctrl_c() {
    use std::io::BufRead;
    let (_dir, ws) = data_folder();
    let mut child = std::process::Command::new(env!("CARGO_BIN_EXE_resume"))
        .args(["--profile"])
        .arg(root().join("tests/fixtures/profile.toml"))
        .arg("--lexicon")
        .arg(root().join("tests/fixtures/lexicon.txt"))
        .args(["serve", "--port", "0", "--workspace"])
        .arg(&ws)
        .env("RESUME_FAKE_MAIL", "1")
        .env("RESUME_FAKE_ASSISTANT", "1")
        .env("RESUME_FAKE_KEYCHAIN", "1")
        .env("RESUME_NO_APPLY_BROWSER", "1")
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let stderr = std::io::BufReader::new(child.stderr.take().unwrap());
    let mut lines = stderr.lines();
    let online = lines.by_ref().map_while(Result::ok).find(|l| l.contains("HUD online at")).expect("the online line");
    let rest = std::thread::spawn(move || lines.map_while(Result::ok).collect::<Vec<_>>());
    let url = online.split("HUD online at ").nth(1).unwrap().split_whitespace().next().unwrap().to_string();
    let port: u16 = url.trim_start_matches("http://127.0.0.1:").split('/').next().unwrap().parse().unwrap();
    let token = session_link::open(port, url.split("/__session?t=").nth(1).expect("resume serve prints the one-time session link"));
    // A write through the API, so there is a WAL to checkpoint.
    let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    write!(s, "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nCookie: bm_session={token}\r\nConnection: close\r\n\r\n").unwrap();
    let mut body = String::new();
    s.read_to_string(&mut body).unwrap();
    assert!(body.starts_with("HTTP/1.1 200"), "{body}");

    let started = Instant::now();
    assert_eq!(unsafe { libc::kill(child.id() as i32, libc::SIGINT) }, 0);
    let status = loop {
        if let Some(st) = child.try_wait().unwrap() {
            break st;
        }
        if started.elapsed() > Duration::from_secs(5) {
            let _ = child.kill();
            panic!("resume serve did not exit within 5 s of Ctrl-C");
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let log = rest.join().unwrap().join("\n");
    assert!(status.success(), "exit {status:?}\n{log}");
    assert!(log.contains("Stopped"), "a closing line: {log}");
    assert_eq!(wal_len(&ws), 0, "the WAL is empty after Ctrl-C");
}

// ------------------------------------------------------------------ review fixes (M1, minor)

/// One plain HTTP/1.1 request with a JSON body (blocking, Connection: close); returns the status.
fn send_json(addr: SocketAddr, method: &str, path: &str, body: &str) -> u16 {
    let mut s = std::net::TcpStream::connect(addr).unwrap();
    write!(
        s,
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        addr.port(),
        body.len()
    )
    .unwrap();
    let mut raw = String::new();
    let _ = s.read_to_string(&mut raw);
    raw.split_whitespace().nth(1).and_then(|s| s.parse().ok()).unwrap_or(0)
}

/// The fictional account, then the fake Gmail connected (the in-memory secret store).
async fn connect_fake_gmail(addr: SocketAddr) {
    tokio::task::spawn_blocking(move || {
        assert_eq!(send_json(addr, "PUT", "/api/account", r#"{"name":"Jordan Sample","email":"jordan.sample@example.com"}"#), 200);
        let mail = r#"{"email":"jordan.sample@example.com","from_name":"Jordan Sample","app_password":"abcd efgh ijkl mnop"}"#;
        assert_eq!(send_json(addr, "PUT", "/api/mail/account", mail), 200);
    })
    .await
    .unwrap();
}

fn quiet_opts() -> StartOpts {
    // No background poller: only the checks a test starts itself.
    StartOpts { port: 0, session: false, background: false, poll_every: None, fakes: Fakes::all(), apply_factory: None }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_inbox_check_runs_on_its_own_handle_and_never_delays_shutdown() {
    let (_dir, data) = data_folder();
    let srv = app::start(Layout::standalone(&data).unwrap(), quiet_opts()).await.unwrap();
    connect_fake_gmail(srv.addr).await;
    let mailer = srv.fake_mailer().expect("fake mail is on");
    // The check itself works through the handle.
    assert!(srv.inbox_check().run().await.unwrap(), "connected: the check ran");
    // A slow IMAP fetch, still running when the app quits.
    mailer.set_fetch_delay_ms(8_000);
    let check = srv.inbox_check();
    let slow = tokio::spawn(async move { check.run().await });
    tokio::time::sleep(Duration::from_millis(200)).await;
    let started = Instant::now();
    let report = srv.shutdown().await;
    assert!(started.elapsed() < app::SHUTDOWN_LIMIT, "shutdown took {:?}", started.elapsed());
    assert!(report.wal_truncated, "{report:?}");
    slow.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_slow_server_stop_still_leaves_time_for_the_wal_checkpoint() {
    let (_dir, data) = data_folder();
    let srv = app::start(Layout::standalone(&data).unwrap(), quiet_opts()).await.unwrap();
    let addr = srv.addr;
    connect_fake_gmail(addr).await;
    srv.fake_mailer().unwrap().set_fetch_delay_ms(8_000);
    // An in-flight request the graceful stop has to wait for: a slow Check now.
    std::thread::spawn(move || send_json(addr, "POST", "/api/inbox/check", "{}"));
    tokio::time::sleep(Duration::from_millis(300)).await;
    for i in 0..5 {
        srv.store().with(|s| s.audit().record(resume::store::audit::AuditKind::Import, &format!("write {i}"), None)).unwrap();
    }
    assert!(wal_len(&data) > 0);
    let started = Instant::now();
    let report = srv.shutdown().await;
    let took = started.elapsed();
    assert!(took < app::SHUTDOWN_LIMIT + Duration::from_millis(250), "shutdown took {took:?}");
    assert!(report.timed_out, "the server was still serving the slow request: {report:?}");
    assert!(report.wal_truncated, "the checkpoint keeps its reserved time: {report:?}");
    assert_eq!(wal_len(&data), 0);
}

// ------------------------------------------------------------------ OWNER DATA compatibility
//
// The owner runs `./target/release/resume serve --port 7878` from a checkout that already holds
// `data/`. These tests pin that a release build keeps using that folder and the same Keychain
// names. They never start a real `resume serve` on the checkout (that would touch the real
// `data/` of whoever runs the tests): the resolution is checked statically for anything that
// differs between debug and release, and the serve layout is run on a temporary checkout.

#[test]
fn keychain_service_names_are_unchanged() {
    // Renaming either loses every saved Gmail app password or aggregator key. The account names
    // (`<provider>.<field>`, the Gmail address) are pinned in tests/aggregators.rs and tests/mail.rs.
    assert_eq!(resume::mail::KEYCHAIN_SERVICE, "resume-hud-gmail");
    assert_eq!(resume::jobs::aggregators::KEYCHAIN_SERVICE, "resume-hud-aggregators");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn serve_on_a_checkout_with_data_keeps_using_it() {
    // A temporary checkout as the owner has it: data/ with a profile and an existing database.
    let dir = tempfile::tempdir().unwrap();
    let checkout = dir.path().join("resume");
    let data = checkout.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::copy(root().join("tests/fixtures/apply/profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(root().join("tests/fixtures/lexicon.txt"), data.join("lexicon.txt")).unwrap();
    {
        let opened = resume::store::import::open_data_dir(&data).unwrap();
        let account = resume::account_api::Account { name: "Jordan Sample".into(), email: "jordan@example.com".into(), tour_done: true, setup_done: true };
        opened.store.with(|s| s.account().put(&account)).unwrap();
    }
    let paths = resume::engine::Paths {
        root: checkout.clone(),
        profile: data.join("profile.toml"),
        lexicon: data.join("lexicon.txt"),
        preamble: root().join("templates/preamble.tex"),
        out: checkout.join("output"),
        jobs: checkout.join("jobs"),
        overrides: None,
    };
    let before: Vec<_> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
    let srv = app::start(Layout::new(paths, data.clone()), opts(false)).await.unwrap();

    let account = get(srv.addr, "/api/account", None).await;
    assert_eq!(account.status, 200, "{}", account.body);
    assert!(account.body.contains("jordan@example.com"), "the saved account is read back: {}", account.body);
    let profile = get(srv.addr, "/api/profile/doc", None).await;
    assert_eq!(profile.status, 200, "{}", profile.body);
    assert!(profile.body.contains("Sample State University"), "the profile comes from data/: {}", profile.body);
    assert_eq!(srv.paths().profile, data.join("profile.toml"));
    srv.shutdown().await;

    // No second data folder: the database stays in data/ and nothing appears beside the checkout.
    assert!(data.join(resume::store::import::DB_FILE).is_file());
    let after: Vec<_> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(before, after);
    for e in std::fs::read_dir(&checkout).unwrap() {
        let name = e.unwrap().file_name().into_string().unwrap();
        assert!(["data", "output", "jobs"].contains(&name.as_str()), "unexpected {name} in the checkout");
    }
}
