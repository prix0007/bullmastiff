//! desktop-shell-macos 6.1 (design D2, D4, D5): the shell's decisions, tested without a window.
//! - the navigation policy keeps the window on the server origin and the boot page;
//! - no capability grants anything to the HUD's origin (`http://127.0.0.1:*`);
//! - the boot command answers with the session URL or the start error;
//! - quitting asks first only while an application is being filled;
//! - the tray items call the expected in-process actions (through a trait).
//!
//! Plus 8.2: `tauri.conf.json` pins the updater key and a github.com-only HTTPS endpoint, the
//! hardened runtime is on, and there is no App Sandbox.

use bullmastiff_desktop::boot::{self, BootState};
use bullmastiff_desktop::policy::{self, Nav};
use bullmastiff_desktop::tray::{self, ShellActions};
use bullmastiff_desktop::{dirs, quit};
use std::cell::RefCell;
use std::path::{Path, PathBuf};
use url::Url;

fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn json(path: &Path) -> serde_json::Value {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))).unwrap()
}

const ORIGIN: &str = "http://127.0.0.1:51234";

fn nav(u: &str) -> Nav {
    policy::navigation(&Url::parse(u).unwrap(), Some(ORIGIN))
}

// ------------------------------------------------------------------ navigation

#[test]
fn the_window_stays_on_the_server_origin_and_the_boot_page() {
    assert_eq!(nav("http://127.0.0.1:51234/__session?t=abc"), Nav::Allow);
    assert_eq!(nav("http://127.0.0.1:51234/"), Nav::Allow);
    assert_eq!(nav("http://127.0.0.1:51234/pdf/x#page=1"), Nav::Allow);
    assert_eq!(nav("tauri://localhost/index.html"), Nav::Allow);
    assert_eq!(nav("http://tauri.localhost/index.html"), Nav::Allow);
    assert_eq!(nav("about:blank"), Nav::Allow, "an empty iframe");
}

#[test]
fn other_sites_open_in_the_system_browser() {
    assert_eq!(nav("https://job-boards.greenhouse.io/demo-robotics/jobs/4001"), Nav::OpenExternally);
    assert_eq!(nav("http://example.com/"), Nav::OpenExternally);
    assert_eq!(nav("mailto:someone@example.com"), Nav::OpenExternally);
    // Another loopback port is another site, never the HUD.
    assert_eq!(nav("http://127.0.0.1:51235/"), Nav::OpenExternally);
    assert_eq!(nav("http://localhost:51234/"), Nav::OpenExternally, "same port, different host: not our origin");
}

#[test]
fn dangerous_schemes_are_blocked() {
    for u in ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "ftp://example.com/x", "tauri://evil/index.html"] {
        assert_eq!(nav(u), Nav::Block, "{u}");
    }
}

/// The opener plugin's click script is on by default. It cancels every `target=_blank` click and
/// calls the shell instead, which the HUD's origin has no permission for, so no link opened.
#[test]
fn the_opener_plugin_leaves_link_clicks_to_the_window_policy() {
    let src = std::fs::read_to_string(crate_dir().join("src/lib.rs")).unwrap();
    assert!(src.contains("tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build()"));
    assert!(!src.contains("tauri_plugin_opener::init()"), "init() turns the click script on");
    assert_eq!(policy::new_window(&Url::parse("https://jobs.example.com/1").unwrap(), Some(ORIGIN)), policy::NewWindow::OpenExternally);
}

/// Tauri's drag handler is on by default and swallows every drop on a Mac, so the pipeline board and
/// the resume drop area need it off. With it off, a file dropped elsewhere must not replace the app.
#[test]
fn the_page_gets_its_own_drags_and_a_stray_file_opens_nothing() {
    let src = std::fs::read_to_string(crate_dir().join("src/lib.rs")).unwrap();
    let guard = src.split("fn guard_webview").nth(1).expect("guard_webview");
    let body = guard.split("\n}\n").next().unwrap();
    assert!(body.contains(".disable_drag_drop_handler()"), "every app window turns Tauri's drag handler off");
    assert_eq!(nav("file:///Users/jordan/Desktop/resume.pdf"), Nav::Block);
}

#[test]
fn blob_downloads_from_our_origin_are_allowed() {
    // The HUD saves exports with <a download href="blob:..."> (frontend/src/lib/save-file.ts).
    assert_eq!(nav("blob:http://127.0.0.1:51234/0b1c2d3e-aaaa-bbbb-cccc-111122223333"), Nav::Allow);
    assert_eq!(nav("blob:http://127.0.0.1:9999/0b1c2d3e-aaaa-bbbb-cccc-111122223333"), Nav::Block, "another origin's blob");
    assert_eq!(nav("blob:https://example.com/0b1c2d3e"), Nav::Block);
    assert_eq!(nav("blob:null/0b1c2d3e"), Nav::Block);
}

#[test]
fn before_the_server_is_up_only_the_boot_page_is_allowed() {
    let none = |u: &str| policy::navigation(&Url::parse(u).unwrap(), None);
    assert_eq!(none("tauri://localhost/index.html"), Nav::Allow);
    assert_eq!(none("http://127.0.0.1:51234/"), Nav::OpenExternally);
}

#[test]
fn new_tabs_open_our_pages_in_a_viewer_window_and_other_sites_in_the_browser() {
    use policy::NewWindow;
    let nw = |u: &str| policy::new_window(&Url::parse(u).unwrap(), Some(ORIGIN));
    // A PDF or screenshot "in a new tab": our origin, so the cookie is there.
    assert_eq!(nw("http://127.0.0.1:51234/pdf/abc"), NewWindow::Viewer);
    assert_eq!(nw("https://jobs.lever.co/demo-robotics/0001"), NewWindow::OpenExternally);
    assert_eq!(nw("about:blank"), NewWindow::Block, "no empty popups");
    assert_eq!(nw("tauri://localhost/index.html"), NewWindow::Block, "the boot page is never a popup");
    assert_eq!(nw("javascript:alert(1)"), NewWindow::Block);
}

// ------------------------------------------------------------------ capabilities

#[test]
fn no_capability_reaches_the_hud_origin() {
    let dir = crate_dir().join("capabilities");
    let mut files = 0;
    for e in std::fs::read_dir(&dir).unwrap() {
        let p = e.unwrap().path();
        if p.extension().is_some_and(|x| x == "json") {
            files += 1;
            let raw = std::fs::read_to_string(&p).unwrap();
            let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
            assert!(v.get("remote").is_none(), "{} grants a remote origin", p.display());
            for host in ["127.0.0.1", "localhost", "http://", "https://"] {
                assert!(!raw.contains(host), "{} mentions {host}", p.display());
            }
        }
    }
    assert!(files >= 1, "the boot capability exists");
}

#[test]
fn the_boot_capability_is_narrow() {
    let v = json(&crate_dir().join("capabilities/boot.json"));
    assert_eq!(v["windows"], serde_json::json!(["main"]));
    let perms: Vec<String> = v["permissions"].as_array().unwrap().iter().map(|p| p.as_str().unwrap().to_string()).collect();
    let mut sorted = perms.clone();
    sorted.sort();
    assert_eq!(sorted, ["allow-get-server-url", "allow-open-logs", "allow-retry-start"], "only the boot page's three commands, no core:default");
}

// ------------------------------------------------------------------ boot command

#[test]
fn the_boot_command_answers_with_the_url_or_the_error() {
    assert_eq!(boot::reply(&BootState::Starting), None, "still starting: wait");
    let ready = BootState::Ready { url: format!("{ORIGIN}/__session?t=ff") };
    assert_eq!(boot::reply(&ready), Some(Ok(format!("{ORIGIN}/__session?t=ff"))));
    let failed = BootState::Failed { reason: "creating the data folder /x: permission denied".into() };
    assert_eq!(boot::reply(&failed), Some(Err("creating the data folder /x: permission denied".into())));
}

#[test]
fn start_errors_are_short_and_plain() {
    let e = anyhow::anyhow!("permission denied").context("creating the data folder /x");
    let msg = boot::reason(&e);
    assert!(msg.contains("creating the data folder /x") && msg.contains("permission denied"), "{msg}");
    let long = anyhow::anyhow!("{}", "x".repeat(2000));
    assert!(boot::reason(&long).chars().count() <= 400);
}

// ------------------------------------------------------------------ quit

#[test]
fn quit_asks_only_during_an_application() {
    assert!(quit::needs_confirm(true));
    assert!(!quit::needs_confirm(false));
    assert_eq!(quit::CONFIRM_MESSAGE, "An application is being filled. Quit anyway?");
    assert_eq!(quit::CONFIRM_OK, "Quit anyway");
    assert_eq!(quit::CONFIRM_CANCEL, "Keep filling");
}

// ------------------------------------------------------------------ tray

#[derive(Default)]
struct Recorder(RefCell<Vec<&'static str>>);

impl ShellActions for Recorder {
    fn open_window(&self) {
        self.0.borrow_mut().push("open_window");
    }
    fn check_inbox(&self) {
        self.0.borrow_mut().push("check_inbox");
    }
    fn quit(&self) {
        self.0.borrow_mut().push("quit");
    }
    fn toggle_pause(&self) {
        self.0.borrow_mut().push("toggle_pause");
    }
    fn open_in_browser(&self) {
        self.0.borrow_mut().push("open_in_browser");
    }
    fn reveal_data(&self) {
        self.0.borrow_mut().push("reveal_data");
    }
    fn check_updates(&self) {
        self.0.borrow_mut().push("check_updates");
    }
}

#[test]
fn tray_items_call_the_in_process_actions() {
    let ids: Vec<&str> = tray::ITEMS.iter().map(|(id, _)| *id).collect();
    assert_eq!(ids, ["open", "check-inbox", "pause", "open-browser", "reveal-data", "check-updates", "quit"]);
    let labels: Vec<&str> = tray::ITEMS.iter().map(|(_, l)| *l).collect();
    assert_eq!(
        labels,
        ["Open Bullmastiff", "Check Gmail now", "Pause background checks", "Open in browser", "Reveal data folder", "Check for updates…", "Quit Bullmastiff"]
    );
    let r = Recorder::default();
    for id in ids {
        assert!(tray::dispatch(id, &r), "{id}");
    }
    assert_eq!(*r.0.borrow(), ["open_window", "check_inbox", "toggle_pause", "open_in_browser", "reveal_data", "check_updates", "quit"]);
    assert!(!tray::dispatch("nope", &r));
    assert_eq!(r.0.borrow().len(), 7);
    assert_eq!(tray::pause_label(false), "Pause background checks");
    assert_eq!(tray::pause_label(true), "Resume background checks");
}

// ------------------------------------------------------------------ notifications, login, wake

#[test]
fn the_first_hide_notification_shows_once_per_data_folder() {
    use bullmastiff_desktop::notices;
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(notices::FIRST_HIDE_BODY, "Bullmastiff is still checking Gmail in the menu bar.");
    assert!(notices::take_first_hide(dir.path()));
    assert!(!notices::take_first_hide(dir.path()), "only the first hide notifies");
    assert_eq!(notices::download_notice(true, Some("resume (1).pdf")), ("Download finished", "Saved resume (1).pdf to Downloads".into()));
    assert_eq!(notices::download_notice(false, None).0, "Download failed");
}

/// macOS answers a finished download with no path: the file is known by its address.
#[test]
fn a_finished_download_is_named_though_macos_gives_no_path() {
    use bullmastiff_desktop::downloads::{event_script, Downloads, Ended, EVENT};
    let dir = tempfile::tempdir().unwrap();
    let (a, b) = (dir.path().join("resume.pdf"), dir.path().join("resume (1).pdf"));
    std::fs::write(&a, b"x").unwrap();
    std::fs::write(&b, b"x").unwrap();
    let d = Downloads::default();
    assert_eq!(d.last(), None);
    // The same file saved twice at once keeps both names, in order.
    d.started("http://127.0.0.1:1/download/x", a.clone());
    d.started("http://127.0.0.1:1/download/x", b.clone());
    assert_eq!(d.finished("http://127.0.0.1:1/download/x", None, true), Ended { ok: true, file: Some("resume.pdf".into()) });
    assert_eq!(d.last(), Some(a));
    // A failure is reported with its name and never becomes the file to show.
    assert_eq!(d.finished("http://127.0.0.1:1/download/x", None, false), Ended { ok: false, file: Some("resume (1).pdf".into()) });
    assert_eq!(d.last().unwrap().file_name().unwrap(), "resume.pdf");
    assert_eq!(d.finished("http://127.0.0.1:1/unknown", None, true), Ended { ok: true, file: None });
    std::fs::remove_file(d.last().unwrap()).unwrap();
    assert_eq!(d.last(), None, "a file moved away can't be shown");
    let js = event_script(EVENT, &serde_json::json!({ "ok": true, "file": "a\"); alert(1); (\".pdf" }));
    assert!(js.contains(r#"a\"); alert(1)"#), "the name stays inside its JSON string: {js}");
}

#[test]
fn updates_run_one_at_a_time_and_remember_the_choice() {
    use bullmastiff_desktop::updates::{replaceable_bundle, Phase, Updates};
    let dir = tempfile::tempdir().unwrap();
    let u = Updates::new(dir.path(), "0.1.0", true);
    assert!(u.auto(), "on unless turned off");
    u.set_auto(false).unwrap();
    assert!(!Updates::new(dir.path(), "0.1.0", true).auto(), "kept across launches");
    u.set_auto(true).unwrap();
    u.set_auto(true).unwrap();
    assert!(u.auto());
    assert!(!u.begin_install(), "nothing to install yet");
    assert!(u.begin_check());
    assert!(!u.begin_check(), "one check at a time");
    u.downloading("0.2.0");
    assert!(u.progress(50, Some(200)));
    assert!(!u.progress(51, Some(200)), "told once per percent");
    assert!(!u.progress(1, None));
    assert_eq!((u.view()["percent"].as_u64(), u.view()["state"].as_str()), (Some(25), Some("downloading")));
    u.set(Phase::Ready);
    assert_eq!(u.version().as_deref(), Some("0.2.0"));
    assert!(!u.begin_check(), "a waiting update is kept");
    assert!(u.begin_install());
    assert!(!u.begin_install(), "installed once");
    u.set(Phase::Failed("no".into()));
    assert_eq!(u.view()["error"], "no");
    assert!(u.begin_check(), "a failure can be retried");
    assert!(!Updates::new(dir.path(), "0.1.0", false).begin_check(), "no key, no checks");
    // Quit updates only an app this user can replace.
    let exe = dir.path().join("Bullmastiff.app/Contents/MacOS/bullmastiff");
    std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
    assert!(replaceable_bundle(&exe));
    assert!(!replaceable_bundle(Path::new("/usr/bin/true")));
}

#[test]
fn a_login_launch_starts_hidden_in_the_menu_bar() {
    use bullmastiff_desktop::autostart;
    assert!(autostart::launched_hidden(["bullmastiff", autostart::HIDDEN_ARG]));
    assert!(!autostart::launched_hidden(["bullmastiff"]));
    assert_eq!(autostart::SWITCH_LABEL, "Open at login (in the menu bar)");
}

#[test]
fn one_inbox_check_per_wake() {
    use bullmastiff_desktop::wake::WakeGate;
    use std::time::{Duration, Instant};
    let t0 = Instant::now();
    let mut g = WakeGate::new(Duration::from_secs(60));
    assert!(g.on_wake(t0), "the first wake checks");
    assert!(!g.on_wake(t0 + Duration::from_secs(5)), "a second wake notice moments later does not");
    assert!(g.on_wake(t0 + Duration::from_secs(61)), "a later wake checks again");
}

#[cfg(target_os = "macos")]
#[test]
fn the_wake_notification_runs_the_callback() {
    use bullmastiff_desktop::wake;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    let hits = Arc::new(AtomicUsize::new(0));
    let h = hits.clone();
    let observer = wake::observe(move || {
        h.fetch_add(1, Ordering::SeqCst);
    });
    wake::post_wake_for_test();
    assert_eq!(hits.load(Ordering::SeqCst), 1);
    drop(observer);
    wake::post_wake_for_test();
    assert_eq!(hits.load(Ordering::SeqCst), 1, "a dropped observer no longer runs");
}

#[cfg(target_os = "macos")]
#[test]
fn the_power_off_notification_runs_the_callback() {
    use bullmastiff_desktop::wake;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    let off = Arc::new(AtomicBool::new(false));
    let o = off.clone();
    let _observer = wake::observe_power_off(move || o.store(true, Ordering::SeqCst));
    wake::post_power_off_for_test();
    assert!(off.load(Ordering::SeqCst));
}

// ------------------------------------------------------------------ data folder

#[test]
fn the_data_folder_is_the_app_data_dir_unless_overridden() {
    let app_data = PathBuf::from("/Users/someone/Library/Application Support/app.bullmastiff.desktop");
    assert_eq!(dirs::data_dir(None, &app_data), app_data);
    assert_eq!(dirs::data_dir(Some("/tmp/bm-test".into()), &app_data), PathBuf::from("/tmp/bm-test"));
    assert_eq!(dirs::data_dir(Some("".into()), &app_data), app_data, "an empty override is ignored");
    assert_eq!(dirs::data_dir(Some("relative/dir".into()), &app_data), app_data, "only an absolute override");
    assert_eq!(dirs::logs_dir(None, &app_data, Path::new("/L")), PathBuf::from("/L"));
    assert_eq!(dirs::logs_dir(Some("/tmp/bm-test".into()), &app_data, Path::new("/L")), PathBuf::from("/tmp/bm-test/logs"));
}

// ------------------------------------------------------------------ bundle config (8.2)

#[test]
fn tauri_conf_pins_the_updater_and_the_bundle_rules() {
    let c = json(&crate_dir().join("tauri.conf.json"));
    let up = &c["plugins"]["updater"];
    let key = up["pubkey"].as_str().unwrap();
    assert!(!key.trim().is_empty(), "an updater public key (placeholder until the owner generates one)");
    let endpoints = up["endpoints"].as_array().unwrap();
    assert!(!endpoints.is_empty());
    for e in endpoints {
        let u = Url::parse(e.as_str().unwrap()).unwrap();
        assert_eq!(u.scheme(), "https", "{u}");
        assert_eq!(u.host_str(), Some("github.com"), "{u}: github.com only");
    }
    assert_ne!(up["dangerousInsecureTransportProtocol"], serde_json::json!(true));
    let mac = &c["bundle"]["macOS"];
    assert_eq!(mac["hardenedRuntime"], serde_json::json!(true));
    assert_eq!(mac["entitlements"], serde_json::json!("entitlements.plist"));
    assert!(mac["signingIdentity"].is_null(), "the identity comes from APPLE_SIGNING_IDENTITY, never the repo");
    assert_eq!(c["bundle"]["externalBin"], serde_json::json!(["binaries/tectonic"]));
    // The version is part of the signature: an old release can't be offered as a new one.
    assert_eq!(up["requireSignedVersion"], serde_json::json!(true));
    // The update archive is made after stapling and signed in a step of its own: the updater key is
    // in the environment of scripts/sign-update.sh only, never of a build.
    assert_ne!(c["bundle"]["createUpdaterArtifacts"], serde_json::json!(true));
    let wf = std::fs::read_to_string(crate_dir().join("../.github/workflows/release.yml")).unwrap();
    let with_key: Vec<&str> = wf.split("\n      - name: ").filter(|s| s.contains("secrets.TAURI_SIGNING_PRIVATE_KEY")).collect();
    assert_eq!(with_key.len(), 1);
    assert!(with_key[0].contains("run: scripts/sign-update.sh ") && !with_key[0].contains("cargo"), "{}", with_key[0]);
    // The boot page runs under a strict CSP.
    let csp = c["app"]["security"]["csp"].as_str().unwrap();
    assert!(csp.contains("default-src 'self'") && !csp.contains("unsafe-eval"), "{csp}");
    assert_eq!(c["app"]["withGlobalTauri"], serde_json::json!(false));
}

#[test]
fn entitlements_are_minimal_and_never_sandboxed() {
    let raw = std::fs::read_to_string(crate_dir().join("entitlements.plist")).unwrap();
    // The keys, not the comment that explains why each one is absent.
    let plist = match (raw.find("<!--"), raw.find("-->")) {
        (Some(a), Some(b)) if a < b => format!("{}{}", &raw[..a], &raw[b + 3..]),
        _ => raw.clone(),
    };
    assert!(plist.contains("<dict>"), "a plist");
    assert!(!plist.contains("com.apple.security.app-sandbox"), "no App Sandbox: the app spawns tectonic, browsers and claude");
    for risky in ["disable-library-validation", "allow-unsigned-executable-memory", "allow-dyld-environment-variables", "get-task-allow", "disable-executable-page-protection"] {
        assert!(!plist.contains(risky), "{risky} is not needed");
    }
}

#[test]
fn no_signing_identity_or_team_is_committed() {
    for f in ["tauri.conf.json", "entitlements.plist"] {
        let s = std::fs::read_to_string(crate_dir().join(f)).unwrap();
        assert!(!s.contains("Developer ID Application:"), "{f}");
        assert!(!s.contains("Apple Development:"), "{f}");
    }
}

// ------------------------------------------------------------------ review M2: tauri-cli pinned

/// The one tauri-cli version every build path installs or requires.
const TAURI_CLI: &str = "2.13.0";

#[test]
fn every_build_path_pins_the_exact_tauri_cli() {
    let root = crate_dir().join("..");
    let install = format!("cargo install tauri-cli --version \"={TAURI_CLI}\" --locked");
    for wf in [".github/workflows/release.yml", ".github/workflows/desktop-ci.yml", ".github/workflows/dmg.yml"] {
        let s = std::fs::read_to_string(root.join(wf)).unwrap();
        assert!(s.contains(&install), "{wf} installs exactly tauri-cli {TAURI_CLI} with --locked");
        assert!(!s.contains("\"^2\""), "{wf}: no version range for a tool that runs next to the signing secrets");
    }
    let script = std::fs::read_to_string(root.join("scripts/build-desktop.sh")).unwrap();
    assert!(script.contains(&format!("TAURI_CLI_VERSION={TAURI_CLI}")), "build-desktop.sh requires exactly {TAURI_CLI}");
    assert!(!script.contains("'^2'"), "no range in the install hint");
    // The library crates follow the same release line.
    let lock = std::fs::read_to_string(root.join("Cargo.lock")).unwrap();
    let tauri = lock.split("[[package]]").find(|p| p.contains("\nname = \"tauri\"\n")).unwrap();
    assert!(tauri.contains("version = \"2.13."), "the tauri crate is on 2.13.x like the CLI");
}

// ------------------------------------------------------------------ review M1: quit during a slow check

fn send_json(addr: std::net::SocketAddr, method: &str, path: &str, body: &str) -> u16 {
    use std::io::{Read, Write};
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

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_slow_inbox_check_never_holds_the_server_slot() {
    use resume::app::{self, Fakes, Layout, StartOpts};
    use std::time::{Duration, Instant};
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("Bullmastiff");
    std::fs::create_dir_all(&data).unwrap();
    let fixtures = crate_dir().join("../tests/fixtures");
    std::fs::copy(fixtures.join("apply/profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(fixtures.join("lexicon.txt"), data.join("lexicon.txt")).unwrap();
    let opts = StartOpts { port: 0, session: false, background: false, poll_every: None, fakes: Fakes::all(), apply_factory: None };
    let srv = app::start(Layout::standalone(&data).unwrap(), opts).await.unwrap();
    let addr = srv.addr;
    tokio::task::spawn_blocking(move || {
        assert_eq!(send_json(addr, "PUT", "/api/account", r#"{"name":"Jordan Sample","email":"jordan.sample@example.com"}"#), 200);
        let mail = r#"{"email":"jordan.sample@example.com","from_name":"Jordan Sample","app_password":"abcd efgh ijkl mnop"}"#;
        assert_eq!(send_json(addr, "PUT", "/api/mail/account", mail), 200);
    })
    .await
    .unwrap();
    srv.fake_mailer().unwrap().set_fetch_delay_ms(8_000);

    // The shell's slot, as the tray's "Check Gmail now" sees it.
    let slot = tokio::sync::Mutex::new(Some(srv));
    let check = bullmastiff_desktop::inbox_check_handle(&slot).await.expect("the server is up");
    let slow = tokio::spawn(async move { check.run().await });
    tokio::time::sleep(Duration::from_millis(200)).await;

    // Quit while the fetch is still running: the slot is free at once, and shutdown stays in budget.
    let started = Instant::now();
    let srv = tokio::time::timeout(Duration::from_millis(100), slot.lock()).await.expect("the slot is not held across the check").take().unwrap();
    let report = srv.shutdown().await;
    assert!(started.elapsed() < app::SHUTDOWN_LIMIT, "quit took {:?}", started.elapsed());
    assert!(report.wal_truncated, "{report:?}");
    slow.abort();
}

// ------------------------------------------------------------------ shipped (8.2)

/// The test hooks (`RESUME_ALLOW_PRIVATE_FETCH`, `RESUME_SESSION_TOKEN`, the fixture ATS origin) are
/// off in the app: `run()` marks the process shipped before anything else, and the bundle
/// (`cargo tauri build`, which turns on `custom-protocol`) also compiles `resume/shipped` in. The
/// dependency line itself must not turn `shipped` on: `cargo test --workspace` would unify it into
/// the resume crate's own tests, whose E2E-style servers need the hooks.
#[test]
fn the_app_is_shipped_without_leaking_the_feature_into_workspace_tests() {
    let manifest = std::fs::read_to_string(crate_dir().join("Cargo.toml")).unwrap();
    let dep = manifest.lines().find(|l| l.trim_start().starts_with("resume = ")).expect("the resume dependency");
    assert!(!dep.contains("\"shipped\""), "{dep}");
    let cp = manifest.lines().find(|l| l.trim_start().starts_with("custom-protocol = ")).expect("custom-protocol feature");
    assert!(cp.contains("\"resume/shipped\""), "{cp}");
    let lib = std::fs::read_to_string(crate_dir().join("src/lib.rs")).unwrap();
    let run = lib.split("pub fn run() {").nth(1).expect("run()");
    let first = run.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with("//")).unwrap();
    assert_eq!(first, "resume::core::release::mark_shipped();", "run() marks the process first");
}
