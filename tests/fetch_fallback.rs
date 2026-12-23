//! desktop-security-hardening 6 (design D5): the fetch fallback never drives the user's everyday
//! browser. No AppleScript remains in `src/jobs/`, the fallback is off by default, and when it is on
//! it reads the page in the dedicated auto-apply profile over CDP with four methods only, closing
//! its target on every outcome. A fake CDP endpoint on 127.0.0.1 stands in for the browser.

use resume::apply::driver::{Driver, DriverError, DriverFactory};
use resume::apply::snapshot::{self, Endpoint};
use resume::evals::extraction_quality;
use resume::fetch::*;
use resume::keywords::Lexicon;
use serde_json::{json, Value};
use std::cell::Cell;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tungstenite::Message;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn fx(name: &str) -> String {
    std::fs::read_to_string(root().join("tests/fixtures/jobs").join(name)).unwrap()
}

fn lex() -> Lexicon {
    Lexicon::load(&root().join("tests/fixtures/lexicon.txt"), &[]).unwrap()
}

// ------------------------------------------------------------------ no AppleScript, off by default

#[test]
fn src_jobs_has_no_applescript() {
    let mut dirs = vec![root().join("src/jobs")];
    let mut seen = 0;
    while let Some(d) = dirs.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                dirs.push(p);
            } else if p.extension().is_some_and(|x| x == "rs") {
                seen += 1;
                let src = std::fs::read_to_string(&p).unwrap();
                for banned in ["osascript", "tell application", "Brave Browser\""] {
                    assert!(!src.contains(banned), "{} mentions {banned}", p.display());
                }
            }
        }
    }
    assert!(seen >= 5, "the scan sees src/jobs ({seen} files)");
}

#[test]
fn the_browser_fallback_is_off_by_default() {
    assert!(!HttpSources::default().use_browser);
    assert!(!HttpSources::from_env().use_browser, "nothing turned Read hard pages on in this process");
    assert!(!snapshot::enabled());
}

/// A link every non-browser strategy fails on.
struct Nothing;
impl Sources for Nothing {
    fn get(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("HTTP 403")
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        unreachable!("the fallback opens a tab")
    }
    fn open_tab(&self, url: &str) -> anyhow::Result<Box<dyn BrowserTab + '_>> {
        match HttpSources::default().open_tab(url) {
            Ok(_) => panic!("the fallback is off by default"),
            Err(e) => Err(e),
        }
    }
}

#[derive(Default)]
struct NoSleep(Cell<Duration>);
impl Clock for NoSleep {
    fn now(&self) -> Duration {
        self.0.get()
    }
    fn sleep(&self, d: Duration) {
        self.0.set(self.0.get() + d);
    }
}

#[test]
fn with_the_fallback_off_no_browser_opens_and_the_error_names_read_hard_pages() {
    let l = lex();
    let mut log = vec![];
    let err = fetch_job_with("https://careers.example/jobs/42", &Nothing, &|p: &JobPosting| extraction_quality(p, &l), &mut |s| log.push(s), &WaitPolicy::default(), &NoSleep::default())
        .unwrap_err()
        .to_string();
    assert!(err.contains("Paste the JD text instead") && err.contains("Read hard pages"), "{err}");
    assert!(!log.iter().any(|l| l.contains("Brave")), "{log:#?}");
}

// ------------------------------------------------------------------ the CDP snapshot path

/// What the fake endpoint saw: (connection path, method, params).
type Calls = Vec<(String, String, Value)>;
type Seen = Arc<Mutex<Calls>>;

#[derive(Clone, Copy, PartialEq)]
enum Page {
    /// DOM.getOuterHTML answers with this HTML.
    Html(&'static str),
    /// DOM.getOuterHTML answers with a CDP error.
    Error,
    /// DOM.getOuterHTML never answers.
    Hang,
}

/// A fake browser: `/devtools/browser/…` answers Target.*, `/devtools/page/TG1` answers DOM.*.
fn fake_browser(page: Page, html: String, doc_url: &'static str) -> (u16, Seen) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen: Seen = Arc::default();
    let log = seen.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { return };
            let log = log.clone();
            let html = html.clone();
            std::thread::spawn(move || {
                let path = Arc::new(Mutex::new(String::new()));
                let p2 = path.clone();
                let cb = move |req: &tungstenite::handshake::server::Request, resp| {
                    *p2.lock().unwrap() = req.uri().path().to_string();
                    Ok(resp)
                };
                let Ok(mut ws) = tungstenite::accept_hdr(stream, cb) else { return };
                let path = path.lock().unwrap().clone();
                loop {
                    let msg = match ws.read() {
                        Ok(Message::Text(t)) => t,
                        Ok(Message::Close(_)) | Err(_) => return,
                        Ok(_) => continue,
                    };
                    let v: Value = serde_json::from_str(msg.as_str()).unwrap();
                    let method = v["method"].as_str().unwrap_or("").to_string();
                    log.lock().unwrap().push((path.clone(), method.clone(), v["params"].clone()));
                    let id = v["id"].clone();
                    let result = match (path.starts_with("/devtools/page/"), method.as_str()) {
                        (false, "Target.createTarget") => json!({"targetId": "TG1"}),
                        (false, "Target.closeTarget") => json!({"success": true}),
                        (true, "DOM.getDocument") => json!({"root": {"nodeId": 1, "documentURL": doc_url}}),
                        (true, "DOM.getOuterHTML") => match page {
                            Page::Html(_) => json!({"outerHTML": html}),
                            Page::Hang => continue,
                            Page::Error => {
                                let _ = ws.send(Message::text(json!({"id": id, "error": {"code": -32000, "message": "Could not find node"}}).to_string()));
                                continue;
                            }
                        },
                        _ => {
                            let _ = ws.send(Message::text(json!({"id": id, "error": {"code": -32601, "message": "unknown"}}).to_string()));
                            continue;
                        }
                    };
                    if ws.send(Message::text(json!({"id": id, "result": result}).to_string())).is_err() {
                        return;
                    }
                }
            });
        }
    });
    (port, seen)
}

/// Hands out the fake endpoint and records the profile folder it was asked for.
struct TestFactory {
    port: u16,
    asked: Mutex<Vec<PathBuf>>,
}

impl DriverFactory for TestFactory {
    fn launch(&self, _: &Path, _: Arc<AtomicBool>) -> Result<Box<dyn Driver>, DriverError> {
        panic!("the fetch fallback never launches an auto-apply session")
    }
    fn available(&self) -> Result<(), String> {
        Ok(())
    }
    fn launch_endpoint(&self, profile_dir: &Path, _: Arc<AtomicBool>) -> Result<Endpoint, DriverError> {
        self.asked.lock().unwrap().push(profile_dir.to_path_buf());
        Ok(Endpoint { port: self.port, browser_path: "/devtools/browser/abc".into(), keep: None })
    }
}

/// A source that fails the direct fetch and reads the page through the CDP snapshot path.
struct ViaSnapshot<'a> {
    factory: &'a TestFactory,
    profile: PathBuf,
    timeout: Duration,
}

impl Sources for ViaSnapshot<'_> {
    fn get(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("HTTP 403")
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        unreachable!("the fallback opens a tab")
    }
    fn open_tab(&self, url: &str) -> anyhow::Result<Box<dyn BrowserTab + '_>> {
        Ok(Box::new(snapshot::open_tab(self.factory, &self.profile, url, true, self.timeout)?))
    }
}

const FOUR: [&str; 4] = ["Target.createTarget", "DOM.getDocument", "DOM.getOuterHTML", "Target.closeTarget"];

fn run(page: Page, doc_url: &'static str, timeout: Duration) -> (anyhow::Result<JobPosting>, Calls, Vec<PathBuf>) {
    let html = match page {
        Page::Html(name) => fx(name),
        _ => String::new(),
    };
    let (port, seen) = fake_browser(page, html, doc_url);
    let factory = TestFactory { port, asked: Mutex::default() };
    let profile = std::env::temp_dir().join("jordan-sample-data/apply-browser");
    let src = ViaSnapshot { factory: &factory, profile, timeout };
    let l = lex();
    let policy = WaitPolicy { budget: Duration::from_secs(6), first_delay: Duration::from_secs(1), max_delay: Duration::from_secs(2), stable_snapshots: 2, min_wait: Duration::from_secs(2) };
    let r = fetch_job_with("http://127.0.0.1:9/jobs/42", &src, &|p: &JobPosting| extraction_quality(p, &l), &mut |_| {}, &policy, &NoSleep::default());
    // The close is sent before open_tab's caller returns; give the server thread a moment to log it.
    std::thread::sleep(Duration::from_millis(100));
    let seen = seen.lock().unwrap().clone();
    let asked = factory.asked.lock().unwrap().clone();
    (r, seen, asked)
}

fn methods(seen: &[(String, String, Value)]) -> Vec<&str> {
    seen.iter().map(|(_, m, _)| m.as_str()).collect()
}

#[test]
fn the_fallback_reads_the_page_in_the_auto_apply_profile_with_four_cdp_methods() {
    let (r, seen, asked) = run(Page::Html("jsonld.html"), "http://127.0.0.1:9/jobs/42", Duration::from_secs(5));
    let p = r.unwrap_or_else(|e| panic!("{e}: {seen:?}"));
    assert_eq!(p.strategy, Strategy::Browser);
    assert_eq!(asked.len(), 1);
    assert!(asked[0].ends_with("apply-browser"), "the dedicated profile folder: {:?}", asked[0]);
    let ms = methods(&seen);
    assert!(ms.iter().all(|m| FOUR.contains(m)), "only the four allowed methods: {ms:?}");
    for m in FOUR {
        assert!(ms.contains(&m), "{m} was called: {ms:?}");
    }
    let create = seen.iter().find(|(_, m, _)| m == "Target.createTarget").unwrap();
    assert_eq!(create.2["url"], "http://127.0.0.1:9/jobs/42");
    assert!(create.0.starts_with("/devtools/browser/"), "targets are made on the browser connection");
    assert!(seen.iter().filter(|(_, m, _)| m.starts_with("DOM.")).all(|(p, _, _)| p == "/devtools/page/TG1"), "DOM calls go to the new target only");
    let close = seen.iter().filter(|(_, m, _)| m == "Target.closeTarget").collect::<Vec<_>>();
    assert_eq!(close.len(), 1, "closed once");
    assert_eq!(close[0].2, json!({"targetId": "TG1"}));
    assert!(!ms.contains(&"Runtime.evaluate"), "no page scripts of its own");
}

#[test]
fn the_target_is_closed_when_reading_fails() {
    let (r, seen, _) = run(Page::Error, "http://127.0.0.1:9/jobs/42", Duration::from_secs(5));
    assert!(r.is_err());
    assert_eq!(methods(&seen).iter().filter(|m| **m == "Target.closeTarget").count(), 1, "{seen:?}");
}

#[test]
fn the_target_is_closed_when_the_browser_times_out() {
    let (r, seen, _) = run(Page::Hang, "http://127.0.0.1:9/jobs/42", Duration::from_millis(300));
    assert!(r.is_err());
    assert_eq!(methods(&seen).iter().filter(|m| **m == "Target.closeTarget").count(), 1, "{seen:?}");
}

#[test]
fn the_target_is_closed_when_the_page_never_shows_a_jd() {
    let (r, seen, _) = run(Page::Html("embedded-nojob.html"), "http://127.0.0.1:9/jobs/42", Duration::from_secs(5));
    let err = r.unwrap_err().to_string();
    assert!(err.contains("Paste the JD text instead"), "{err}");
    let ms = methods(&seen);
    assert!(ms.iter().filter(|m| **m == "DOM.getOuterHTML").count() >= 2, "it waited and looked again: {ms:?}");
    assert_eq!(ms.iter().filter(|m| **m == "Target.closeTarget").count(), 1, "{ms:?}");
}

#[test]
fn a_snapshot_whose_page_left_for_a_non_public_address_is_refused() {
    let (port, seen) = fake_browser(Page::Html("jsonld.html"), fx("jsonld.html"), "http://10.0.0.7/admin");
    let factory = TestFactory { port, asked: Mutex::default() };
    // allow_private = false: the final URL is checked like any fetch.
    let mut tab = snapshot::open_tab(&factory, &std::env::temp_dir().join("apply-browser"), "https://93.184.215.14/jobs/42", false, Duration::from_secs(5)).unwrap();
    let err = tab.snapshot().unwrap_err().to_string();
    assert!(err.contains("private") || err.contains("redirected"), "{err}");
    tab.close();
    drop(tab);
    std::thread::sleep(Duration::from_millis(100));
    let seen = seen.lock().unwrap();
    assert!(!seen.iter().any(|(_, m, _)| m == "DOM.getOuterHTML"), "the page is never read: {seen:?}");
    assert_eq!(seen.iter().filter(|(_, m, _)| m == "Target.closeTarget").count(), 1);
}

#[test]
fn a_link_to_a_non_public_address_never_opens_a_target() {
    let (port, seen) = fake_browser(Page::Html("jsonld.html"), fx("jsonld.html"), "http://127.0.0.1/");
    let factory = TestFactory { port, asked: Mutex::default() };
    assert!(snapshot::open_tab(&factory, &std::env::temp_dir().join("apply-browser"), "http://127.0.0.1:9/jobs/42", false, Duration::from_secs(5)).is_err());
    std::thread::sleep(Duration::from_millis(50));
    assert!(seen.lock().unwrap().is_empty());
}

/// Records who held the profile when the browser was asked for.
struct LeaseSeen {
    port: u16,
    held: Mutex<Vec<Option<resume::apply::lease::Holder>>>,
}

impl DriverFactory for LeaseSeen {
    fn launch(&self, _: &Path, _: Arc<AtomicBool>) -> Result<Box<dyn Driver>, DriverError> {
        panic!("the fetch fallback never launches an auto-apply session")
    }
    fn available(&self) -> Result<(), String> {
        Ok(())
    }
    fn launch_endpoint(&self, profile_dir: &Path, _: Arc<AtomicBool>) -> Result<Endpoint, DriverError> {
        self.held.lock().unwrap().push(resume::apply::lease::held_by(profile_dir));
        Ok(Endpoint { port: self.port, browser_path: "/devtools/browser/abc".into(), keep: None })
    }
}

#[test]
fn the_snapshot_holds_the_profile_from_launch_until_it_closes() {
    use resume::apply::lease::{self, Holder};
    let (port, _seen) = fake_browser(Page::Html("jsonld.html"), fx("jsonld.html"), "http://127.0.0.1:9/jobs/42");
    let factory = LeaseSeen { port, held: Mutex::default() };
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path().join("apply-browser");
    let tab = snapshot::open_tab(&factory, &profile, "http://127.0.0.1:9/jobs/42", true, Duration::from_secs(5)).unwrap();
    assert_eq!(*factory.held.lock().unwrap(), vec![Some(Holder::Fetch)], "held before the browser starts");
    assert_eq!(lease::held_by(&profile), Some(Holder::Fetch), "held while the tab is open");
    drop(tab);
    assert_eq!(lease::held_by(&profile), None, "given back when the tab closes");
}
