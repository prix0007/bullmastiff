//! add-auto-apply A2 (design D2, D4): the in-house CDP client on `tungstenite`, the `Driver`
//! over CDP, and the fake driver the session tests use. A fake WebSocket CDP server on
//! 127.0.0.1 stands in for Brave: no browser is launched and nothing leaves the machine.

use resume::apply::cdp::{Cdp, CdpPage};
use resume::apply::driver::{Driver, DriverError, DriverFactory};
use resume::apply::fake::{self, FakeFactory};
use serde_json::{json, Value};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tungstenite::Message;

/// What the fake server saw: (method, sessionId).
type Seen = Arc<Mutex<Vec<(String, Option<String>, Value)>>>;

/// A one-connection fake CDP endpoint. `hang` lists methods it never answers.
fn fake_server(hang: &'static [&'static str]) -> (String, Seen) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen: Seen = Arc::default();
    let log = seen.clone();
    std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut ws = tungstenite::accept(stream).unwrap();
        let mut url = "about:blank".to_string();
        loop {
            let msg = match ws.read() {
                Ok(Message::Text(t)) => t,
                Ok(Message::Close(_)) | Err(_) => return,
                Ok(_) => continue,
            };
            let v: Value = serde_json::from_str(msg.as_str()).unwrap();
            let method = v["method"].as_str().unwrap_or("").to_string();
            let session = v["sessionId"].as_str().map(String::from);
            log.lock().unwrap().push((method.clone(), session.clone(), v["params"].clone()));
            if hang.contains(&method.as_str()) {
                continue;
            }
            let id = v["id"].clone();
            let result = match method.as_str() {
                "Target.getTargets" => json!({"targetInfos": [
                    {"targetId": "W1", "type": "service_worker", "url": "chrome://x"},
                    {"targetId": "T0", "type": "page", "url": "http://127.0.0.1/ats/restored"},
                    {"targetId": "T1", "type": "page", "url": "about:blank"}
                ]}),
                "Target.attachToTarget" => json!({"sessionId": "S1"}),
                "Page.navigate" => {
                    url = v["params"]["url"].as_str().unwrap().to_string();
                    json!({"frameId": "F1"})
                }
                "Runtime.evaluate" => {
                    let expr = v["params"]["expression"].as_str().unwrap();
                    if expr.contains("__navigating") {
                        // Chrome's answer while one document replaces another (apply-agent-context, Task C).
                        ws.send(Message::text(json!({"id": id, "error": {"code": -32000, "message": "Execution context was destroyed."}, "sessionId": session}).to_string())).unwrap();
                        continue;
                    }
                    if expr.contains("location.href") && !expr.contains("__arg") {
                        json!({"result": {"type": "object", "value": {"url": url, "title": "Demo Robotics", "ready": true}}})
                    } else if expr.contains("throw") {
                        json!({"result": {"type": "object"}, "exceptionDetails": {"text": "Uncaught"}})
                    } else {
                        json!({"result": {"type": "object", "value": {"echo": expr.len()}}})
                    }
                }
                "DOM.getDocument" => json!({"root": {"nodeId": 1}}),
                "DOM.querySelector" => json!({"nodeId": if v["params"]["selector"] == "#missing" { 0 } else { 7 }}),
                "DOM.setFileInputFiles" => json!({}),
                "Page.captureScreenshot" => json!({"data": "iVBORw0KGgo="}),
                "Page.bringToFront" | "Page.enable" | "Runtime.enable" | "Browser.close" => json!({}),
                _ => {
                    ws.send(Message::text(json!({"id": id, "error": {"code": -32601, "message": "unknown"}}).to_string())).unwrap();
                    continue;
                }
            };
            ws.send(Message::text(json!({"id": id, "result": result, "sessionId": session}).to_string())).unwrap();
            if method == "Page.navigate" {
                // Unrelated noise first, then the load event for this session.
                ws.send(Message::text(json!({"method": "Page.frameNavigated", "params": {}, "sessionId": "S1"}).to_string())).unwrap();
                ws.send(Message::text(json!({"method": "Page.loadEventFired", "params": {"timestamp": 1}, "sessionId": "S1"}).to_string())).unwrap();
            }
        }
    });
    (format!("ws://127.0.0.1:{port}/devtools/browser/abc"), seen)
}

fn soon() -> Instant {
    Instant::now() + Duration::from_secs(5)
}

#[test]
fn the_client_attaches_navigates_evaluates_uploads_and_screenshots() {
    let (url, seen) = fake_server(&[]);
    let cancel = Arc::new(AtomicBool::new(false));
    let cdp = Cdp::connect(&url, cancel.clone(), soon()).unwrap();
    let mut page = CdpPage::attach(cdp, cancel, soon()).unwrap();
    let info = page.open(&url::Url::parse("https://job-boards.greenhouse.io/demo-robotics/jobs/4001").unwrap(), soon()).unwrap();
    assert_eq!(info.url.as_str(), "https://job-boards.greenhouse.io/demo-robotics/jobs/4001");
    assert!(info.ready);
    let v = page.eval("function (__arg) { return __arg; }", &json!({"a": 1}), soon()).unwrap();
    assert!(v["echo"].as_u64().unwrap() > 10);
    assert!(matches!(page.eval("function () { throw new Error('x') }", &json!({}), soon()), Err(DriverError::Protocol(_))));
    page.set_files("#resume", &[PathBuf::from("/tmp/output/Jordan-Resume.pdf")]).unwrap();
    assert!(matches!(page.set_files("#missing", &[PathBuf::from("/tmp/x.pdf")]), Err(DriverError::Protocol(_))));
    let png = page.screenshot().unwrap();
    assert_eq!(&png[..4], b"\x89PNG");
    page.bring_to_front().unwrap();
    page.close();
    let seen = seen.lock().unwrap();
    let methods: Vec<&str> = seen.iter().map(|(m, _, _)| m.as_str()).collect();
    for m in ["Target.getTargets", "Target.attachToTarget", "Page.enable", "Runtime.enable", "Page.navigate", "Runtime.evaluate", "DOM.getDocument", "DOM.querySelector", "DOM.setFileInputFiles", "Page.captureScreenshot", "Page.bringToFront"] {
        assert!(methods.contains(&m), "{m} was called: {methods:?}");
    }
    let attach = seen.iter().find(|(m, _, _)| m == "Target.attachToTarget").unwrap();
    assert_eq!(attach.2, json!({"targetId": "T1", "flatten": true}), "the about:blank page it was launched with (never a restored tab), flattened");
    let eval = seen.iter().find(|(m, _, p)| m == "Runtime.evaluate" && p["expression"].as_str().unwrap().contains("__arg")).unwrap();
    assert_eq!(eval.1.as_deref(), Some("S1"), "page calls go to the attached session");
    assert_eq!((eval.2["returnByValue"].clone(), eval.2["awaitPromise"].clone(), eval.2["userGesture"].clone()), (json!(true), json!(true), json!(false)));
    let files = seen.iter().find(|(m, _, _)| m == "DOM.setFileInputFiles").unwrap();
    assert_eq!(files.2, json!({"files": ["/tmp/output/Jordan-Resume.pdf"], "nodeId": 7}));
}

/// apply-agent-context (Task C): the two `internal` failures. A page script that runs while the page
/// navigates gets Chrome's "Execution context was destroyed." — the driver reports it as a
/// navigation (retried by the runner), not an unexplained protocol error.
#[test]
fn a_destroyed_execution_context_is_reported_as_a_navigation() {
    let (url, _) = fake_server(&[]);
    let cancel = Arc::new(AtomicBool::new(false));
    let cdp = Cdp::connect(&url, cancel.clone(), soon()).unwrap();
    let mut page = CdpPage::attach(cdp, cancel, soon()).unwrap();
    let e = page.eval("function (__navigating) { return 1; }", &json!({}), soon()).unwrap_err();
    assert!(e.navigating(), "{e:?}");
    assert!(!page.eval("function () { throw new Error('x') }", &json!({}), soon()).unwrap_err().navigating());
}

/// "Quickly" on a busy CI machine: far under the seconds a missed cancel would take.
const QUICK: Duration = Duration::from_secs(1);

#[test]
fn a_call_past_its_deadline_times_out_quickly() {
    let (url, _) = fake_server(&["Page.navigate"]);
    let cancel = Arc::new(AtomicBool::new(false));
    let mut cdp = Cdp::connect(&url, cancel, soon()).unwrap();
    let t = Instant::now();
    let r = cdp.call("Page.navigate", json!({"url": "about:blank"}), None, Instant::now() + Duration::from_millis(50));
    assert!(matches!(r, Err(DriverError::Timeout(_))), "{r:?}");
    assert!(t.elapsed() < QUICK, "{:?}", t.elapsed());
}

#[test]
fn cancel_interrupts_a_waiting_call_quickly() {
    let (url, _) = fake_server(&["Runtime.evaluate"]);
    let cancel = Arc::new(AtomicBool::new(false));
    let mut cdp = Cdp::connect(&url, cancel.clone(), soon()).unwrap();
    let flag = cancel.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(30));
        flag.store(true, Ordering::SeqCst);
    });
    let t = Instant::now();
    let r = cdp.call("Runtime.evaluate", json!({"expression": "1"}), None, Instant::now() + Duration::from_secs(10));
    assert!(matches!(r, Err(DriverError::Cancelled)), "{r:?}");
    assert!(t.elapsed() < QUICK, "{:?}", t.elapsed());
    // Once cancelled, every call fails at once.
    assert!(matches!(cdp.call("Page.enable", json!({}), None, soon()), Err(DriverError::Cancelled)));
}

#[test]
fn only_loopback_websockets_are_accepted() {
    let cancel = Arc::new(AtomicBool::new(false));
    for url in ["ws://example.com:9222/devtools/browser/x", "wss://127.0.0.1:9222/x", "http://127.0.0.1:9222/x", "ws://localhost.example.com:1/x", "ws://10.0.0.1:9222/x"] {
        let r = Cdp::connect(url, cancel.clone(), soon());
        assert!(matches!(r, Err(DriverError::Unavailable(_))), "{url}: {:?}", r.err());
    }
}

#[test]
fn a_closed_socket_is_closed() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut ws = tungstenite::accept(stream).unwrap();
        let _ = ws.read();
        let _ = ws.close(None);
        let _ = ws.flush();
    });
    let mut cdp = Cdp::connect(&format!("ws://127.0.0.1:{port}/x"), Arc::new(AtomicBool::new(false)), soon()).unwrap();
    let r = cdp.call("Page.enable", json!({}), None, soon());
    assert!(matches!(r, Err(DriverError::Closed)), "{r:?}");
}

// ------------------------------------------------------------------ the method allowlist (D4)

const ALLOWED_METHODS: &[&str] = &[
    "Target.getTargets",
    "Target.attachToTarget",
    "Page.enable",
    "Page.navigate",
    "Page.bringToFront",
    "Page.captureScreenshot",
    "Page.loadEventFired",
    "Page.frameNavigated",
    "Runtime.enable",
    "Runtime.evaluate",
    "DOM.getDocument",
    "DOM.querySelector",
    "DOM.setFileInputFiles",
    "Browser.close",
    // desktop-security-hardening D5: the fetch fallback's snapshot (a new target, its document's
    // HTML, then close). No Runtime.evaluate there.
    "Target.createTarget",
    "Target.closeTarget",
    "DOM.getOuterHTML",
];

fn apply_sources() -> Vec<(PathBuf, String)> {
    let mut out = vec![];
    let mut dirs = vec![PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/apply")];
    while let Some(d) = dirs.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                dirs.push(p);
            } else if p.extension().is_some_and(|x| x == "rs" || x == "js") {
                out.push((p.clone(), std::fs::read_to_string(&p).unwrap()));
            }
        }
    }
    out
}

#[test]
fn src_apply_names_only_the_allowed_cdp_methods() {
    let re = regex::Regex::new(r#""([A-Z][a-zA-Z]+\.[a-z][a-zA-Z]+)""#).unwrap();
    let mut found = std::collections::BTreeSet::new();
    let sources = apply_sources();
    assert!(sources.len() >= 7, "the scan sees src/apply ({} files)", sources.len());
    for (path, src) in &sources {
        for c in re.captures_iter(src) {
            let m = c[1].to_string();
            assert!(ALLOWED_METHODS.contains(&m.as_str()), "{} names the CDP method {m}, which D4 doesn't allow", path.display());
            found.insert(m);
        }
    }
    for m in ["Page.navigate", "Runtime.evaluate", "DOM.setFileInputFiles", "Browser.close", "Target.createTarget", "Target.closeTarget", "DOM.getOuterHTML"] {
        assert!(found.contains(m), "the scan finds {m} (it is used)");
    }
    // No synthetic input, no other domains.
    for (path, src) in &sources {
        for banned in ["Input.dispatch", "Network.", "Emulation.", "Fetch.", "Storage.", "Page.addScriptToEvaluateOnNewDocument"] {
            assert!(!src.contains(banned), "{} mentions {banned}", path.display());
        }
    }
}

// ------------------------------------------------------------------ the fake driver

#[test]
fn the_fake_driver_records_every_eval_upload_and_submit_click() {
    let factory = FakeFactory::new(vec![fake::greenhouse_4001()]);
    let ctl = factory.control();
    let cancel = Arc::new(AtomicBool::new(false));
    let dir = tempfile::tempdir().unwrap();
    assert!(factory.available().is_ok());
    let mut d = factory.launch(dir.path(), cancel).unwrap();
    let info = d.open(&url::Url::parse(fake::GREENHOUSE_4001).unwrap(), soon()).unwrap();
    assert_eq!(info.url.as_str(), fake::GREENHOUSE_4001);
    let scan = d.eval(resume::apply::js::SCAN, &json!({"form_selector": "form#application_form"}), soon()).unwrap();
    assert_eq!(scan["found"], true);
    assert!(scan["fields"].as_array().unwrap().len() >= 15);
    let r = d.eval(resume::apply::js::FILL, &json!({"selector": "#first_name", "control": "text", "value": "Jordan"}), soon()).unwrap();
    assert_eq!(r, json!({"ok": true, "value": "Jordan"}));
    d.set_files("#resume", &[PathBuf::from("/x/output/Jordan-Resume.pdf")]).unwrap();
    assert_eq!(ctl.value("#resume").as_deref(), Some("Jordan-Resume.pdf"));
    assert_eq!(ctl.submit_clicks(), 0);
    d.eval(resume::apply::js::SUBMIT, &json!({"submit_selector": "#submit_app", "form_selector": "form#application_form"}), soon()).unwrap();
    assert_eq!(ctl.submit_clicks(), 1);
    let probe = d.eval(resume::apply::js::PROBE, &json!({}), soon()).unwrap();
    assert_eq!(probe["confirmation"], true);
    assert_eq!(ctl.evals(), vec!["scan", "fill", "submit", "probe"]);
    assert_eq!(ctl.uploads().len(), 1);
    assert_eq!(ctl.launches(), 1);
    d.close();
    assert!(ctl.closed());
}

#[test]
fn the_fake_driver_honours_cancel_and_deadlines() {
    let mut page = fake::greenhouse_4001();
    page.hang_on_load = true;
    let factory = FakeFactory::new(vec![page]);
    let cancel = Arc::new(AtomicBool::new(false));
    let dir = tempfile::tempdir().unwrap();
    let mut d = factory.launch(dir.path(), cancel.clone()).unwrap();
    let t = Instant::now();
    let r = d.open(&url::Url::parse(fake::GREENHOUSE_4001).unwrap(), Instant::now() + Duration::from_millis(40));
    assert!(matches!(r, Err(DriverError::Timeout(_))), "{r:?}");
    assert!(t.elapsed() < QUICK, "{:?}", t.elapsed());
    let flag = cancel.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(20));
        flag.store(true, Ordering::SeqCst);
    });
    let t = Instant::now();
    let r = d.open(&url::Url::parse(fake::GREENHOUSE_4001).unwrap(), Instant::now() + Duration::from_secs(10));
    assert!(matches!(r, Err(DriverError::Cancelled)), "{r:?}");
    assert!(t.elapsed() < QUICK, "{:?}", t.elapsed());
}

#[test]
fn an_unavailable_fake_factory_says_why() {
    let factory = FakeFactory::unavailable(resume::apply::browser::NOT_INSTALLED);
    assert_eq!(factory.available(), Err(resume::apply::browser::NOT_INSTALLED.to_string()));
    let dir = tempfile::tempdir().unwrap();
    assert!(matches!(factory.launch(dir.path(), Arc::new(AtomicBool::new(false))), Err(DriverError::Unavailable(_))));
}

// ------------------------------------------------------------------ the browser launcher (A3, D3; first-run D6)

mod launcher {
    use resume::apply::browser::{self, ChromiumConfig, ChromiumFactory, FORBIDDEN_FLAGS, NOT_INSTALLED, PROFILE_DIR, PROFILE_IN_USE};
    use resume::apply::driver::{DriverError, DriverFactory};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::AtomicBool;
    use std::sync::Arc;
    use std::time::Duration;

    const D3: &[&str] = &[
        "--remote-debugging-address=127.0.0.1",
        "--remote-debugging-port=0",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-sync",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-features=BraveRewards,BraveWallet,BraveNews,BraveVPN,AIChat",
        "--new-window",
    ];

    fn vars(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        move |k| pairs.iter().find(|(n, _)| *n == k).map(|(_, v)| v.to_string())
    }

    #[test]
    fn the_argument_list_is_exactly_d3() {
        let data = Path::new("/tmp/demo-data");
        let profile = data.join(PROFILE_DIR);
        let args = browser::launch_args(&profile, false);
        let mut want = vec![format!("--user-data-dir={}", profile.display())];
        want.extend(D3.iter().map(|s| s.to_string()));
        want.push("about:blank".into());
        assert_eq!(args, want);
        let headless = browser::launch_args(&profile, true);
        let mut want_h = want.clone();
        want_h.insert(want.len() - 1, "--headless=new".into());
        assert_eq!(headless, want_h, "--headless=new goes right before about:blank");
        for a in [&args, &headless] {
            let dirs: Vec<&String> = a.iter().filter(|x| x.starts_with("--user-data-dir=")).collect();
            assert_eq!(dirs.len(), 1, "exactly one profile directory");
            assert!(PathBuf::from(dirs[0].trim_start_matches("--user-data-dir=")).starts_with(data), "the profile is under the data directory");
            assert!(!a.iter().any(|x| x.contains("BraveSoftware")), "never the main Brave profile");
        }
    }

    #[test]
    fn no_forbidden_flag_is_ever_passed() {
        for f in ["--disable-blink-features=AutomationControlled", "--user-agent=", "--disable-web-security", "--load-extension", "--proxy-server"] {
            assert!(FORBIDDEN_FLAGS.contains(&f), "{f} is on the forbidden list");
        }
        for headless in [false, true] {
            for a in browser::launch_args(Path::new("/tmp/d/apply-browser"), headless) {
                assert!(!FORBIDDEN_FLAGS.iter().any(|f| a.starts_with(f)), "{a} is forbidden");
                assert!(!a.contains("AutomationControlled") && !a.contains("stealth"), "{a}");
            }
        }
    }

    #[test]
    fn headless_needs_both_test_switches() {
        assert!(!ChromiumConfig::from_vars(vars(&[("RESUME_APPLY_HEADLESS", "1")])).headless, "headless alone is ignored");
        assert!(!ChromiumConfig::from_vars(vars(&[("RESUME_ALLOW_PRIVATE_FETCH", "1")])).headless);
        assert!(ChromiumConfig::from_vars(vars(&[("RESUME_APPLY_HEADLESS", "1"), ("RESUME_ALLOW_PRIVATE_FETCH", "1")])).headless);
        assert!(!ChromiumConfig::from_vars(vars(&[])).headless);
    }

    #[test]
    fn the_override_comes_from_the_env() {
        // With no override the browser is detected or chosen (tests/browser_detect.rs).
        assert_eq!(browser::override_from_vars(vars(&[])), None);
        assert_eq!(browser::override_from_vars(vars(&[("RESUME_APPLY_BROWSER", "  ")])), None);
        assert_eq!(browser::override_from_vars(vars(&[("RESUME_APPLY_BROWSER", "/opt/demo/brave")])), Some(PathBuf::from("/opt/demo/brave")));
    }

    #[test]
    fn a_missing_binary_or_the_off_switch_is_unavailable_with_the_d3_message() {
        assert_eq!(NOT_INSTALLED, "No supported browser found. Install Brave, Chrome or Edge, then Check again.");
        let missing = ChromiumFactory::with_path(ChromiumConfig { disabled: false, headless: false, launch_timeout: Duration::from_secs(1) }, PathBuf::from("/nonexistent/brave"));
        assert_eq!(missing.available(), Err(NOT_INSTALLED.to_string()));
        let dir = tempfile::tempdir().unwrap();
        let r = missing.launch(&dir.path().join(PROFILE_DIR), Arc::new(AtomicBool::new(false)));
        assert!(matches!(r, Err(DriverError::Unavailable(ref m)) if m == NOT_INSTALLED));
        assert!(!dir.path().join(PROFILE_DIR).exists(), "nothing is created when the browser is missing");
        // RESUME_NO_APPLY_BROWSER=1 switches it off even when the file exists.
        let cfg = ChromiumConfig::from_vars(vars(&[("RESUME_NO_APPLY_BROWSER", "1"), ("RESUME_APPLY_BROWSER", "/bin/sh")]));
        assert!(cfg.disabled);
        assert_eq!(ChromiumFactory::with_path(cfg, PathBuf::from("/bin/sh")).available(), Err(NOT_INSTALLED.to_string()));
    }

    #[test]
    fn devtools_active_port_is_parsed_strictly() {
        assert_eq!(browser::parse_devtools_active_port("53127\n/devtools/browser/0b1c-22\n"), Some((53127, "/devtools/browser/0b1c-22".to_string())));
        for bad in ["", "53127\n", "x\n/devtools/browser/a", "0\n/devtools/browser/a", "53127\nhttp://evil/devtools", "53127\n/devtools/browser/a b"] {
            assert_eq!(browser::parse_devtools_active_port(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn the_last_session_is_never_restored_but_sign_ins_stay() {
        // A relaunch must not reopen the previous run's tabs: a restored ATS page would load next
        // to the listing (and could take the page's place). Cookies (sign-ins) stay.
        let dir = tempfile::tempdir().unwrap();
        let profile = dir.path().join(PROFILE_DIR);
        let default = profile.join("Default");
        std::fs::create_dir_all(default.join("Sessions")).unwrap();
        std::fs::write(default.join("Sessions/Session_1"), "http://127.0.0.1/ats/old").unwrap();
        std::fs::write(default.join("Sessions/Tabs_1"), "http://127.0.0.1/ats/old").unwrap();
        std::fs::write(default.join("Cookies"), "kept").unwrap();
        browser::prepare_profile(&profile).unwrap();
        assert!(!default.join("Sessions").exists(), "the saved session is gone");
        assert_eq!(std::fs::read_to_string(default.join("Cookies")).unwrap(), "kept");
        // A first launch (no Default folder yet) is fine too.
        let fresh = dir.path().join("fresh");
        browser::prepare_profile(&fresh).unwrap();
    }

    #[test]
    fn a_stale_port_file_is_removed_and_a_live_lock_means_in_use() {
        let dir = tempfile::tempdir().unwrap();
        let profile = dir.path().join(PROFILE_DIR);
        std::fs::create_dir_all(&profile).unwrap();
        std::fs::write(profile.join("DevToolsActivePort"), "1\n/devtools/browser/old").unwrap();
        browser::prepare_profile(&profile).unwrap();
        assert!(!profile.join("DevToolsActivePort").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&profile).unwrap().permissions().mode() & 0o777, 0o700);
            assert!(!browser::profile_in_use(&profile), "no lock");
            std::os::unix::fs::symlink(format!("demo-host-{}", std::process::id()), profile.join("SingletonLock")).unwrap();
            assert!(browser::profile_in_use(&profile), "our own (live) pid holds it");
            std::fs::remove_file(profile.join("SingletonLock")).unwrap();
            std::os::unix::fs::symlink("demo-host-999999", profile.join("SingletonLock")).unwrap();
            assert!(!browser::profile_in_use(&profile), "a dead pid's lock is stale");
            let _ = PROFILE_IN_USE;
        }
    }
}

// ------------------------------------------------------------------ A8: the client stays bounded

#[test]
fn a_flood_of_events_and_an_oversized_message_stay_bounded() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut ws = tungstenite::accept(stream).unwrap();
        loop {
            let Ok(Message::Text(t)) = ws.read() else { return };
            let v: Value = serde_json::from_str(t.as_str()).unwrap();
            if v["method"] == "Page.enable" {
                // Console noise and other events the client never needs.
                for i in 0..2000 {
                    let _ = ws.send(Message::text(json!({"method": "Runtime.consoleAPICalled", "params": {"args": [{"value": "x".repeat(1000)}], "i": i}}).to_string()));
                }
                let _ = ws.send(Message::text(json!({"id": v["id"], "result": {}}).to_string()));
            } else {
                // A 20 MiB answer: refused, never buffered.
                let _ = ws.send(Message::text(json!({"id": v["id"], "result": {"data": "y".repeat(20 * 1024 * 1024)}}).to_string()));
            }
        }
    });
    let mut cdp = Cdp::connect(&format!("ws://127.0.0.1:{port}/x"), Arc::new(AtomicBool::new(false)), soon()).unwrap();
    cdp.call("Page.enable", json!({}), None, soon()).unwrap();
    assert_eq!(cdp.queued_events(), 0, "only the load and navigation events are kept");
    let r = cdp.call("Page.captureScreenshot", json!({"format": "png"}), None, soon());
    assert!(r.is_err(), "an oversized message is an error");
}
