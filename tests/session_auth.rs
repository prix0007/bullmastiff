//! desktop-security-hardening 2.1 and 8.1 (design D1, D7): `resume serve` requires a per-launch
//! session cookie on every non-static route by default, exchanges the printed one-time token for an
//! HttpOnly cookie, never logs the token, and sets a Content Security Policy on every response.
//!
//! Each test runs the real binary on its own temp workspace (fictional fixtures, fake mail and
//! assistant) on a fixed loopback port in 9160-9179, and stops it before returning.

mod session_link;

use std::io::{BufRead, Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// A running `resume serve`: its port, the token from its "online" line, and every stderr line.
struct Server {
    child: Child,
    port: u16,
    online: String,
    /// The code in the printed link.
    code: String,
    token: String,
    lines: Arc<Mutex<Vec<String>>>,
    _ws: tempfile::TempDir,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Server {
    fn start(port: u16, env: &[(&str, &str)]) -> Result<Server, String> {
        let ws = tempfile::tempdir().unwrap();
        for f in ["profile.toml", "lexicon.txt"] {
            std::fs::copy(fixtures().join(f), ws.path().join(f)).unwrap();
        }
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_resume"));
        cmd.arg("--profile")
            .arg(fixtures().join("profile.toml"))
            .arg("--lexicon")
            .arg(fixtures().join("lexicon.txt"))
            .args(["serve", "--port", &port.to_string(), "--workspace"])
            .arg(ws.path())
            .env_remove("RESUME_SESSION_TOKEN")
            .env("RESUME_SCHEDULER", "off")
            .env("RESUME_FAKE_MAIL", "1")
            .env("RESUME_FAKE_ASSISTANT", "1")
            .env("RESUME_FAKE_KEYCHAIN", "1")
            .env("RESUME_NO_APPLY_BROWSER", "1")
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        for (k, v) in env {
            cmd.env(k, v);
        }
        let mut child = cmd.spawn().unwrap();
        let stderr = std::io::BufReader::new(child.stderr.take().unwrap());
        let lines = Arc::new(Mutex::new(Vec::<String>::new()));
        let (tx, rx) = std::sync::mpsc::channel::<String>();
        {
            let lines = lines.clone();
            std::thread::spawn(move || {
                for l in stderr.lines().map_while(Result::ok) {
                    if l.contains("HUD online at") {
                        let _ = tx.send(l.clone());
                    }
                    lines.lock().unwrap().push(l);
                }
            });
        }
        let Ok(online) = rx.recv_timeout(Duration::from_secs(30)) else {
            let _ = child.kill();
            let _ = child.wait();
            return Err(lines.lock().unwrap().join("\n"));
        };
        let url = online.split("HUD online at ").nth(1).unwrap().split_whitespace().next().unwrap().to_string();
        let code = url.split("/__session?t=").nth(1).unwrap_or("").to_string();
        Ok(Server { child, port, online, token: String::new(), code, lines, _ws: ws })
    }

    /// Opens the printed link, which keeps its session token.
    fn sign_in(&mut self) -> String {
        self.token = session_link::open(self.port, &self.code);
        self.cookie()
    }

    fn cookie(&self) -> String {
        format!("bm_session={}", self.token)
    }

    /// One plain HTTP/1.1 request (no client library, Connection: close).
    fn req(&self, method: &str, path: &str, headers: &[(&str, &str)], body: Option<&str>) -> Http {
        let mut s = std::net::TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let mut head = format!("{method} {path} HTTP/1.1\r\nConnection: close\r\n");
        if !headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("host")) {
            head.push_str(&format!("Host: 127.0.0.1:{}\r\n", self.port));
        }
        for (k, v) in headers {
            head.push_str(&format!("{k}: {v}\r\n"));
        }
        let body = body.unwrap_or("");
        if !body.is_empty() || method == "POST" {
            head.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n", body.len()));
        }
        write!(s, "{head}\r\n{body}").unwrap();
        // An event stream never ends: read what arrives within the timeout.
        let mut raw = Vec::new();
        let mut buf = [0u8; 4096];
        loop {
            match s.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    raw.extend_from_slice(&buf[..n]);
                    if raw.windows(4).any(|w| w == b"\r\n\r\n") && method == "GET" && path.ends_with("/events") {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        let raw = String::from_utf8_lossy(&raw).into_owned();
        let (head, body) = raw.split_once("\r\n\r\n").unwrap_or((raw.as_str(), ""));
        let status = head.split_whitespace().nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
        Http { status, head: head.to_string(), body: body.to_string() }
    }

    fn get(&self, path: &str, cookie: Option<&str>) -> Http {
        match cookie {
            Some(c) => self.req("GET", path, &[("Cookie", c)], None),
            None => self.req("GET", path, &[], None),
        }
    }

    /// Stop with Ctrl-C and return every stderr line.
    fn stop(mut self) -> Vec<String> {
        unsafe { libc::kill(self.child.id() as i32, libc::SIGINT) };
        let started = Instant::now();
        while self.child.try_wait().unwrap().is_none() && started.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(20));
        }
        std::thread::sleep(Duration::from_millis(100));
        self.lines.lock().unwrap().clone()
    }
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

/// Every non-static route family: API reads and writes, PDFs, downloads, letters and the event stream.
const GUARDED: &[(&str, &str)] = &[
    ("GET", "/api/health"),
    ("GET", "/api/outreach"),
    ("POST", "/api/analyze"),
    ("GET", "/pdf/x"),
    ("GET", "/download/x"),
    ("GET", "/letters/x/pdf"),
    ("GET", "/api/apply/sessions/x/events"),
];

#[test]
fn serve_prints_a_tokenised_url_and_requires_the_cookie_by_default() {
    let mut srv = Server::start(9160, &[]).expect("the server starts");
    assert!(srv.online.contains("/__session?t="), "the online line names the one-time link: {}", srv.online);
    assert_eq!(srv.code.len(), 64, "32 random bytes, hex: {}", srv.online);
    assert!(srv.code.chars().all(|c| c.is_ascii_hexdigit()));

    // No cookie, or a wrong one: 401 on every route family, before any handler runs.
    let wrong = format!("bm_session={}", "0".repeat(64));
    for (method, path) in GUARDED {
        let body = (*method == "POST").then_some(r#"{"jd":"Rust"}"#);
        let none = srv.req(method, path, &[], body);
        assert_eq!(none.status, 401, "{method} {path} without a cookie: {}", none.body);
        let bad = srv.req(method, path, &[("Cookie", &wrong)], body);
        assert_eq!(bad.status, 401, "{method} {path} with a wrong cookie: {}", bad.body);
    }

    // A wrong token: 401 and no cookie.
    let bad = srv.get("/__session?t=deadbeef", None);
    assert_eq!(bad.status, 401);
    assert!(bad.header("set-cookie").is_none(), "{}", bad.head);
    assert!(bad.body.contains("session ended"), "{}", bad.body);

    // The printed link: 303 to / with an HttpOnly, SameSite=Strict cookie that is not the link's code.
    let ok = srv.get(&format!("/__session?t={}", srv.code), None);
    assert_eq!(ok.status, 303, "{}", ok.head);
    assert_eq!(ok.header("location").as_deref(), Some("/"));
    let cookie = ok.header("set-cookie").expect("a session cookie");
    srv.token = cookie.trim_start_matches("bm_session=").split(';').next().unwrap().to_string();
    assert_eq!(srv.token.len(), 64, "{cookie}");
    assert_ne!(srv.token, srv.code, "the link never carries the token");
    // It works once.
    let again = srv.get(&format!("/__session?t={}", srv.code), None);
    assert_eq!((again.status, again.header("set-cookie")), (401, None));
    for attr in ["HttpOnly", "SameSite=Strict", "Path=/"] {
        assert!(cookie.contains(attr), "{attr} missing: {cookie}");
    }

    // With the cookie every route behaves as before (no 401).
    let c = srv.cookie();
    let health = srv.get("/api/health", Some(&c));
    assert_eq!(health.status, 200, "{}", health.body);
    assert!(health.body.contains(r#""ok":true"#));
    for (method, path) in GUARDED.iter().filter(|(_, p)| !p.ends_with("/events")) {
        let body = (*method == "POST").then_some(r#"{"jd":"Rust"}"#);
        let r = srv.req(method, path, &[("Cookie", &c)], body);
        assert_ne!(r.status, 401, "{method} {path} with the cookie: {}", r.body);
    }
    assert_eq!(srv.get("/pdf/x", Some(&c)).status, 404);

    // The embedded UI files are served without a cookie, so the page can say the session ended.
    assert_eq!(srv.get("/", None).status, 200);
    assert_eq!(srv.get("/index.html", None).status, 200);
    assert_eq!(srv.get("/favicon.svg", None).status, 200);
}

#[test]
fn refusals_come_in_order_host_then_cookie_then_cross_site() {
    let mut srv = Server::start(9161, &[]).expect("the server starts");
    let c = srv.sign_in();
    // A foreign Host is refused first, cookie or not.
    let host = srv.req("GET", "/api/health", &[("Host", "evil.example")], None);
    assert_eq!(host.status, 403, "{}", host.body);
    let host = srv.req("GET", "/api/health", &[("Host", "evil.example"), ("Cookie", &c)], None);
    assert_eq!(host.status, 403, "{}", host.body);
    // Then the cookie: a cross-site write without it is a 401, not a 403.
    let xs = [("Sec-Fetch-Site", "cross-site"), ("Origin", "http://evil.example")];
    let no_cookie = srv.req("POST", "/api/analyze", &xs, Some(r#"{"jd":"Rust"}"#));
    assert_eq!(no_cookie.status, 401, "{}", no_cookie.body);
    // Then the cross-site checks, with the cookie.
    let with_cookie = srv.req("POST", "/api/analyze", &[xs[0], xs[1], ("Cookie", &c)], Some(r#"{"jd":"Rust"}"#));
    assert_eq!(with_cookie.status, 403, "{}", with_cookie.body);
}

#[test]
fn the_token_never_appears_in_a_log_line() {
    let mut srv = Server::start(9162, &[]).expect("the server starts");
    let c = srv.sign_in();
    let token = srv.token.clone();
    srv.get(&format!("/__session?t={token}"), None);
    srv.get(&format!("/__session?t={}", &token[..32]), None);
    srv.get("/api/health", Some(&c));
    srv.get("/api/health", Some("bm_session=nope"));
    srv.req("POST", "/api/analyze", &[("Cookie", &c)], Some(r#"{"jd":"Rust"}"#));
    srv.get("/pdf/missing", Some(&c));
    let lines = srv.stop();
    let leaks: Vec<&String> = lines.iter().filter(|l| l.contains(&token) || l.contains(&token[..32])).collect();
    assert!(leaks.is_empty(), "no line names the token: {leaks:#?}");
}

#[cfg(unix)]
#[test]
fn usr1_prints_a_new_link_that_works_once() {
    let srv = Server::start(9166, &[]).expect("the server starts");
    session_link::open(srv.port, &srv.code);
    assert_eq!(unsafe { libc::kill(srv.child.id() as i32, libc::SIGUSR1) }, 0);
    let started = std::time::Instant::now();
    let code = loop {
        let line = srv.lines.lock().unwrap().iter().find(|l| l.starts_with("New link")).cloned();
        if let Some(l) = line {
            break l.split("/__session?t=").nth(1).expect("a link").trim().to_string();
        }
        assert!(started.elapsed() < Duration::from_secs(10), "no new link was printed");
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_ne!(code, srv.code);
    let token = session_link::open(srv.port, &code);
    assert_eq!(srv.get("/api/health", Some(&format!("bm_session={token}"))).status, 200);
    assert_eq!(srv.get(&format!("/__session?t={code}"), None).status, 401);
}

#[test]
fn a_launcher_can_hand_the_server_its_token() {
    // The E2E harness (and any launcher) may pick the per-launch token itself; it must be 64 hex.
    let chosen = "ab".repeat(32);
    let srv = Server::start(9163, &[("RESUME_SESSION_TOKEN", &chosen)]).expect("the server starts");
    assert_ne!(srv.code, chosen, "its link still carries a code of its own");
    assert_eq!(srv.get("/api/health", None).status, 401);
    assert_eq!(srv.get("/api/health", Some(&format!("bm_session={chosen}"))).status, 200);
    drop(srv);
    // A weak token is refused at start, never used.
    let weak = Server::start(9164, &[("RESUME_SESSION_TOKEN", "1234")]);
    let err = weak.err().expect("a weak token stops the server");
    assert!(err.contains("RESUME_SESSION_TOKEN"), "{err}");
}

#[test]
fn every_response_carries_a_content_security_policy() {
    // desktop-security-hardening 8.1 (D7): API, PDF and download responses get the locked policy;
    // the HUD page and the tutorial PDF frame keep their own.
    let srv = Server::start(9165, &[]).expect("the server starts");
    let c = srv.cookie();
    for path in ["/api/health", "/pdf/x", "/download/x", "/letters/x/pdf"] {
        let r = srv.get(path, Some(&c));
        let csp = r.header("content-security-policy").unwrap_or_else(|| panic!("{path} has no CSP: {}", r.head));
        for part in ["default-src 'none'", "frame-ancestors 'self'", "base-uri 'none'", "form-action 'none'"] {
            assert!(csp.contains(part), "{path}: {part} missing from {csp}");
        }
    }
    // A refusal carries it too.
    let refused = srv.get("/api/health", None);
    assert!(refused.header("content-security-policy").is_some_and(|v| v.contains("default-src 'none'")), "{}", refused.head);
    let hud = srv.get("/", None).header("content-security-policy").expect("the HUD policy");
    assert!(hud.contains("script-src 'self'") && !hud.contains("default-src 'none'"), "{hud}");
    let tut = srv.get("/tutorial/demo-resume.pdf", None).header("content-security-policy").expect("the tutorial PDF policy");
    assert_eq!(tut, resume::ui::TUTORIAL_PDF_CSP);
}
