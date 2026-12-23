//! desktop-first-run 3.1 (design D6): the auto-apply browser is detected and chosen.
//!
//! - `detect_browsers` with a fake file system: Brave, Chrome, Chromium and Edge in `/Applications`
//!   and `~/Applications`, with their versions, in a fixed order; Spotlight only when nothing is
//!   found.
//! - The choice: `RESUME_APPLY_BROWSER` wins, then the saved `apply.browser`, then the first found.
//! - The routes: `GET|PUT /api/apply/browser`, `POST /api/apply/browser/test` and
//!   `DELETE /api/apply/browser/profile`.
//! - The launch arguments are the same for every candidate, and `pid_alive` spawns no process.
//! - Owner compatibility: a data folder saved before this change keeps its account and settings,
//!   writes nothing new, and keeps Brave as its browser.
//!
//! Only fictional data (Jordan Sample) in temporary folders. No real browser is launched: the fake
//! factory stands in, and the launch-argument test runs small shell scripts named like the browsers.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::apply::browser::{self, detect_browsers, BrowserCandidate, BrowserPicker, Fs, Source as Pick, KNOWN_BROWSERS, SETTING_KEY};
use resume::apply::fake::{self, FakeControl, FakeFactory};
use resume::apply::session::{ApplyConfig, ApplyState};
use resume::apply::state::St;
use resume::apply::Timeouts;
use resume::engine::{Paths, Report, Source};
use resume::server::{router, AccountConfig, AppConfig, AppState, PrivacyConfig};
use resume::store::SharedStore;
use resume::tracker::{BuildRecord, Tracker};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tower::ServiceExt;

const HOME: &str = "/Users/jordan";

// ------------------------------------------------------------------ the fake file system

#[derive(Default)]
struct FakeFs {
    files: Mutex<HashMap<PathBuf, Vec<u8>>>,
    spotlight: HashMap<String, Vec<PathBuf>>,
    spotlight_calls: Mutex<Vec<String>>,
    /// Paths the external-tool vetting refuses.
    unsafe_paths: HashSet<PathBuf>,
}

impl FakeFs {
    fn new() -> Self {
        FakeFs::default()
    }

    /// `<dir>/<app>.app` with its binary and an Info.plist naming `version`.
    fn install(&self, dir: &str, app: &str, version: &str) -> PathBuf {
        let bundle = Path::new(dir).join(format!("{app}.app"));
        let bin = bundle.join("Contents/MacOS").join(app);
        let mut f = self.files.lock().unwrap();
        f.insert(bin.clone(), b"#!/bin/sh\n".to_vec());
        f.insert(bundle.join("Contents/Info.plist"), plist(version).into_bytes());
        bin
    }

    fn remove(&self, p: &Path) {
        self.files.lock().unwrap().remove(p);
    }

    fn spotlight_calls(&self) -> Vec<String> {
        self.spotlight_calls.lock().unwrap().clone()
    }
}

impl Fs for FakeFs {
    fn home(&self) -> Option<PathBuf> {
        Some(PathBuf::from(HOME))
    }
    fn is_file(&self, p: &Path) -> bool {
        self.files.lock().unwrap().contains_key(p)
    }
    fn read(&self, p: &Path) -> Option<Vec<u8>> {
        self.files.lock().unwrap().get(p).cloned()
    }
    fn spotlight(&self, bundle_id: &str) -> Vec<PathBuf> {
        self.spotlight_calls.lock().unwrap().push(bundle_id.to_string());
        self.spotlight.get(bundle_id).cloned().unwrap_or_default()
    }
    fn vet(&self, p: &Path) -> Result<(), &'static str> {
        if self.unsafe_paths.contains(p) {
            Err("the program is writable by other users")
        } else {
            Ok(())
        }
    }
}

fn plist(version: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleExecutable</key>
	<string>demo</string>
	<key>CFBundleShortVersionString</key>
	<string>{version}</string>
</dict>
</plist>
"#
    )
}

fn home_apps() -> String {
    format!("{HOME}/Applications")
}

fn ids(found: &[BrowserCandidate]) -> Vec<&str> {
    found.iter().map(|c| c.id.as_str()).collect()
}

// ------------------------------------------------------------------ detection

#[test]
fn the_four_browsers_are_known_in_order_with_their_bundle_ids() {
    let got: Vec<(&str, &str, &str, &str)> = KNOWN_BROWSERS.iter().map(|b| (b.id, b.app, b.name, b.bundle_id)).collect();
    assert_eq!(
        got,
        vec![
            ("brave", "Brave Browser", "Brave", "com.brave.Browser"),
            ("chrome", "Google Chrome", "Chrome", "com.google.Chrome"),
            ("chromium", "Chromium", "Chromium", "org.chromium.Chromium"),
            ("edge", "Microsoft Edge", "Edge", "com.microsoft.edgemac"),
        ]
    );
}

#[test]
fn each_browser_is_found_in_either_applications_folder_with_its_version() {
    for known in KNOWN_BROWSERS.iter() {
        for dir in ["/Applications".to_string(), home_apps()] {
            let fs = FakeFs::new();
            let bin = fs.install(&dir, known.app, "121.0.6167.85");
            let found = detect_browsers(&fs);
            assert_eq!(
                found,
                vec![BrowserCandidate { id: known.id.into(), name: known.name.into(), path: bin, version: Some("121.0.6167.85".into()) }],
                "{} in {dir}",
                known.app
            );
            assert!(fs.spotlight_calls().is_empty(), "no Spotlight when a fixed path finds one");
        }
    }
}

#[test]
fn the_order_is_brave_chrome_chromium_edge_and_applications_before_the_home_folder() {
    let fs = FakeFs::new();
    let edge = fs.install("/Applications", "Microsoft Edge", "120.0.2210.91");
    let chrome_home = fs.install(&home_apps(), "Google Chrome", "121.0.1");
    let brave_home = fs.install(&home_apps(), "Brave Browser", "1.62.153");
    let chrome = fs.install("/Applications", "Google Chrome", "121.0.2");
    let found = detect_browsers(&fs);
    assert_eq!(ids(&found), vec!["brave", "chrome", "chrome", "edge"]);
    assert_eq!(found.iter().map(|c| c.path.clone()).collect::<Vec<_>>(), vec![brave_home, chrome, chrome_home, edge]);
}

#[test]
fn a_missing_or_unreadable_info_plist_leaves_the_version_empty() {
    let fs = FakeFs::new();
    let bin = fs.install("/Applications", "Chromium", "1");
    fs.remove(&PathBuf::from("/Applications/Chromium.app/Contents/Info.plist"));
    assert_eq!(detect_browsers(&fs)[0].version, None);
    fs.files.lock().unwrap().insert(PathBuf::from("/Applications/Chromium.app/Contents/Info.plist"), b"not a plist".to_vec());
    let found = detect_browsers(&fs);
    assert_eq!((found[0].path.clone(), found[0].version.clone()), (bin, None));
}

#[test]
fn spotlight_is_asked_only_when_no_fixed_path_finds_a_browser() {
    let mut fs = FakeFs::new();
    fs.spotlight.insert("com.google.Chrome".into(), vec![PathBuf::from("/Volumes/Work/Apps/Google Chrome.app")]);
    // The binary Spotlight's bundle points at.
    fs.install("/Volumes/Work/Apps", "Google Chrome", "122.0.1");
    let found = detect_browsers(&fs);
    assert_eq!(fs.spotlight_calls(), vec!["com.brave.Browser", "com.google.Chrome", "org.chromium.Chromium", "com.microsoft.edgemac"]);
    assert_eq!(ids(&found), vec!["chrome"]);
    assert_eq!(found[0].path, PathBuf::from("/Volumes/Work/Apps/Google Chrome.app/Contents/MacOS/Google Chrome"));
    assert_eq!(found[0].version.as_deref(), Some("122.0.1"));
}

#[test]
fn nothing_installed_finds_nothing() {
    let fs = FakeFs::new();
    assert!(detect_browsers(&fs).is_empty());
    assert_eq!(fs.spotlight_calls().len(), 4);
}

#[test]
fn the_no_browser_copy_names_no_single_brand_and_the_profile_lock_copy_none() {
    assert_eq!(browser::NOT_INSTALLED, "No supported browser found. Install Brave, Chrome or Edge, then Check again.");
    assert_eq!(browser::PROFILE_IN_USE, "Close the other auto-apply window, then try again.");
}

// ------------------------------------------------------------------ the choice

fn store_in(dir: &Path) -> SharedStore {
    let data = dir.join("data");
    std::fs::create_dir_all(&data).unwrap();
    resume::store::import::open_data_dir(&data).unwrap().store
}

#[test]
fn with_nothing_saved_the_first_found_is_used_and_nothing_is_written() {
    let dir = tempfile::tempdir().unwrap();
    let store = store_in(dir.path());
    let fs = FakeFs::new();
    fs.install("/Applications", "Google Chrome", "121");
    let brave = fs.install("/Applications", "Brave Browser", "1.62");
    let picker = BrowserPicker::new(Arc::new(fs), store.clone(), None);
    let sel = picker.selected().unwrap();
    assert_eq!((sel.id.as_str(), sel.name.as_str(), sel.path.clone(), sel.source), ("brave", "Brave", brave, Pick::Detected));
    assert_eq!(store.with(|s| s.settings().get(SETTING_KEY)).unwrap(), None, "reading the choice saves nothing");
}

#[test]
fn a_saved_choice_wins_over_the_first_found_until_it_is_uninstalled() {
    let dir = tempfile::tempdir().unwrap();
    let store = store_in(dir.path());
    let fs = Arc::new(FakeFs::new());
    let brave = fs.install("/Applications", "Brave Browser", "1.62");
    let edge = fs.install("/Applications", "Microsoft Edge", "120");
    let picker = BrowserPicker::new(fs.clone(), store.clone(), None);
    let sel = picker.choose(&edge).unwrap();
    assert_eq!((sel.id.as_str(), sel.name.as_str(), sel.source), ("edge", "Edge", Pick::Chosen));
    assert_eq!(store.with(|s| s.settings().get(SETTING_KEY)).unwrap(), Some(json!({"id": "edge", "path": edge})));
    assert_eq!(picker.selected().unwrap().path, edge);
    // Edge is removed: the first found again, and the saved choice is kept for when it returns.
    fs.remove(&edge);
    picker.rescan();
    let sel = picker.selected().unwrap();
    assert_eq!((sel.path.clone(), sel.source), (brave, Pick::Detected));
    assert!(store.with(|s| s.settings().get(SETTING_KEY)).unwrap().is_some());
}

#[test]
fn resume_apply_browser_wins_over_a_saved_choice() {
    let dir = tempfile::tempdir().unwrap();
    let store = store_in(dir.path());
    let fs = Arc::new(FakeFs::new());
    let brave = fs.install("/Applications", "Brave Browser", "1.62");
    store.with(|s| s.settings().set(SETTING_KEY, &json!({"id": "brave", "path": brave}))).unwrap();
    let over = PathBuf::from("/opt/demo/Google Chrome.app/Contents/MacOS/Google Chrome");
    let picker = BrowserPicker::new(fs, store, Some(over.clone()));
    let sel = picker.selected().unwrap();
    assert_eq!((sel.path.clone(), sel.source, sel.name.as_str(), sel.id.as_str()), (over, Pick::Override, "Chrome", "chrome"));
    // An override outside a known app is named by its file.
    let dir2 = tempfile::tempdir().unwrap();
    let picker = BrowserPicker::new(Arc::new(FakeFs::new()), store_in(dir2.path()), Some(PathBuf::from("/opt/demo/headless-shell")));
    let sel = picker.selected().unwrap();
    assert_eq!((sel.name.as_str(), sel.id.as_str(), sel.source), ("headless-shell", "custom", Pick::Override));
}

#[test]
fn choose_takes_a_found_path_or_a_vetted_program_inside_an_app_and_refuses_the_rest() {
    let dir = tempfile::tempdir().unwrap();
    let store = store_in(dir.path());
    let mut fs = FakeFs::new();
    fs.install("/Applications", "Brave Browser", "1.62");
    let planted = fs.install("/tmp/x", "Vivaldi", "6.5");
    let custom = fs.install("/Users/jordan/Tools", "Thorium", "121");
    fs.unsafe_paths.insert(planted.clone());
    let fs = Arc::new(fs);
    let picker = BrowserPicker::new(fs.clone(), store.clone(), None);
    // Outside `found` and refused by the vetting.
    let e = picker.choose(&planted).unwrap_err();
    assert_eq!(e.code, "browser_refused");
    assert!(e.message.contains("writable by other users"), "{}", e.message);
    // Not a program inside an .app bundle.
    fs.files.lock().unwrap().insert(PathBuf::from("/usr/local/bin/chrome"), vec![]);
    assert_eq!(picker.choose(Path::new("/usr/local/bin/chrome")).unwrap_err().code, "browser_refused");
    // Relative, or missing.
    assert_eq!(picker.choose(Path::new("Brave Browser.app/Contents/MacOS/Brave Browser")).unwrap_err().code, "browser_refused");
    assert_eq!(picker.choose(Path::new("/Applications/Arc.app/Contents/MacOS/Arc")).unwrap_err().code, "browser_refused");
    assert_eq!(store.with(|s| s.settings().get(SETTING_KEY)).unwrap(), None, "nothing saved after a refusal");
    // A vetted program inside an app passes (Choose…).
    let sel = picker.choose(&custom).unwrap();
    assert_eq!((sel.id.as_str(), sel.name.as_str(), sel.source), ("custom", "Thorium", Pick::Chosen));
}

// ------------------------------------------------------------------ launch arguments, every candidate

/// Every candidate gets the same arguments as Brave (auto-apply D3), checked by launching a script
/// named like each browser that records its arguments and writes the DevTools port file.
#[cfg(target_os = "macos")]
#[test]
fn the_launch_passes_the_same_arguments_for_every_browser() {
    use browser::{ChromiumConfig, ChromiumFactory, FORBIDDEN_FLAGS};
    use resume::apply::driver::DriverFactory;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::atomic::AtomicBool;
    let dir = tempfile::tempdir().unwrap();
    let mut seen: Vec<(String, Vec<String>)> = vec![];
    for known in KNOWN_BROWSERS.iter() {
        let bin = dir.path().join(format!("{}.app/Contents/MacOS/{}", known.app, known.app));
        std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
        let args_file = dir.path().join(format!("{}.args", known.id));
        let script = format!(
            "#!/bin/sh\nfor a in \"$@\"; do printf '%s\\n' \"$a\"; done > '{}'\nfor a in \"$@\"; do case \"$a\" in --user-data-dir=*) d=\"${{a#--user-data-dir=}}\";; esac; done\nprintf '9333\\n/devtools/browser/abc-123\\n' > \"$d/DevToolsActivePort\"\n",
            args_file.display()
        );
        std::fs::write(&bin, script).unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let profile = dir.path().join(format!("profile-{}", known.id));
        let cfg = ChromiumConfig { disabled: false, headless: false, launch_timeout: Duration::from_secs(5) };
        let f = ChromiumFactory::with_path(cfg, bin.clone());
        assert_eq!(f.available(), Ok(()), "{}", known.app);
        let ep = f.launch_endpoint(&profile, Arc::new(AtomicBool::new(false))).unwrap();
        assert_eq!((ep.port, ep.browser_path.as_str()), (9333, "/devtools/browser/abc-123"));
        drop(ep);
        let args: Vec<String> = std::fs::read_to_string(&args_file).unwrap().lines().map(String::from).collect();
        assert!(args.contains(&format!("--user-data-dir={}", profile.display())), "{args:?}");
        assert!(args.contains(&"--remote-debugging-address=127.0.0.1".to_string()));
        assert!(args.contains(&"--remote-debugging-port=0".to_string()));
        for bad in FORBIDDEN_FLAGS.iter().chain(&["--headless"]) {
            assert!(!args.iter().any(|a| a.starts_with(bad)), "{} got {bad}", known.app);
        }
        // The profile path differs per run; the rest must match Brave's exactly.
        let rest: Vec<String> = args.into_iter().filter(|a| !a.starts_with("--user-data-dir=")).collect();
        seen.push((known.id.to_string(), rest));
    }
    let brave = seen[0].1.clone();
    for (id, rest) in &seen {
        assert_eq!(rest, &brave, "{id} gets Brave's arguments");
    }
}

// ------------------------------------------------------------------ pid_alive spawns nothing

#[test]
fn pid_alive_asks_the_kernel_and_spawns_no_process() {
    assert!(browser::pid_alive(std::process::id()));
    // launchd: alive, though signalling it is not permitted (EPERM).
    #[cfg(unix)]
    assert!(browser::pid_alive(1));
    // Above any pid the kernel hands out.
    assert!(!browser::pid_alive(99_999_999));
    let src = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/apply/browser.rs")).unwrap();
    let code: String = src.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
    assert!(!code.contains("/bin/kill"), "pid_alive must not spawn /bin/kill");
}

// ------------------------------------------------------------------ the routes

fn fast() -> Timeouts {
    Timeouts {
        launch: Duration::from_secs(2),
        navigation: Duration::from_millis(300),
        markers: Duration::from_millis(150),
        field_fill: Duration::from_millis(300),
        whole_fill: Duration::from_secs(5),
        drafts: Duration::from_secs(5),
        command: Duration::from_secs(3),
        confirmation: Duration::from_millis(400),
        idle: Duration::from_secs(30),
        session: Duration::from_secs(60),
        submit_gap: Duration::from_millis(300),
        rescan_gap: Duration::from_millis(200),
        watch_every: Duration::from_millis(10),
        close_after_confirm: Duration::from_millis(10),
        keep_finished: Duration::from_secs(60),
        failed_window: Duration::from_secs(60),
    }
}

struct H {
    dir: tempfile::TempDir,
    data: PathBuf,
    out: PathBuf,
    store: SharedStore,
    apply: Arc<ApplyState>,
    ctl: FakeControl,
    app: Router,
}

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

/// A temp data dir with the fictional profile, the fake browser, and `fs` for detection.
fn harness(fs: Arc<FakeFs>, seed: impl FnOnce(&SharedStore)) -> H {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let out = dir.path().join("output");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::create_dir_all(out.join("documents")).unwrap();
    std::fs::create_dir_all(dir.path().join("jobs")).unwrap();
    std::fs::copy(root().join("tests/fixtures/apply/profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(root().join("tests/fixtures/lexicon.txt"), data.join("lexicon.txt")).unwrap();
    let store = resume::store::import::open_data_dir(&data).unwrap().store;
    seed(&store);
    let mut paths = Paths::new(&data.join("profile.toml"), &data.join("lexicon.txt"));
    paths.out = out.clone();
    paths.jobs = dir.path().join("jobs");
    let factory = FakeFactory::new(fake::all_pages());
    let ctl = factory.control();
    let cfg = ApplyConfig {
        data_dir: data.clone(),
        out_dir: out.clone(),
        paths,
        timeouts: fast(),
        detect: resume::apply::detect::DetectEnv::none(),
        cover_pdf: Arc::new(|_: &str| anyhow::bail!("none")),
    };
    let apply = Arc::new(ApplyState::new(cfg, Arc::new(factory), store.clone()));
    let state = AppState::new(AppConfig {
        store: store.clone(),
        jobs_dir: dir.path().join("jobs"),
        out_dir: out.clone(),
        builder: Arc::new(|_: &str, _: &resume::engine::TailorOpts, _: &mut dyn FnMut(String)| anyhow::bail!("no builds here")),
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("no fetch in tests")),
    })
    .unwrap();
    state.enable_account(AccountConfig { profile: data.join("profile.toml") }).unwrap();
    state.enable_privacy(PrivacyConfig { data_dir: data.clone(), profile: data.join("profile.toml") }).unwrap();
    state.enable_apply(apply.clone()).unwrap();
    state.enable_browsers(Arc::new(BrowserPicker::new(fs, store.clone(), None))).unwrap();
    H { dir, data, out, store, apply, ctl, app: router(state) }
}

fn req(method: Method, uri: &str, body: Option<Value>) -> Request<Body> {
    let b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:8180");
    match body {
        Some(v) => b.header(header::CONTENT_TYPE, "application/json").body(Body::from(v.to_string())).unwrap(),
        None => b.body(Body::empty()).unwrap(),
    }
}

async fn call(app: &Router, r: Request<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn sign_in(app: &Router) {
    let (s, v) = call(app, req(Method::PUT, "/api/account", Some(json!({"name": "Jordan Sample", "email": "jordan.sample@example.com"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

fn mission(h: &H, slug: &str, url: &str) -> String {
    let jd = h.dir.path().join("jobs").join(format!("{slug}.txt"));
    std::fs::write(&jd, "Demo Robotics is hiring a Data Analyst to build SQL and Python dashboards and weekly reports for regional teams.").unwrap();
    let pdf = h.out.join(format!("Jordan-{slug}-Resume.pdf"));
    std::fs::write(&pdf, b"%PDF-1.4 fake").unwrap();
    let source = Source { url: url.into(), strategy: "jsonld".into(), title: Some("Frontend Engineer".into()), company: Some("Demo Robotics".into()), quality: 1.0, checks: vec![] };
    let report = Report { match_pct: 80.0, source: Some(source), ..Default::default() };
    Tracker::load(h.store.clone()).unwrap().record_build(BuildRecord { job: slug.replace('-', " "), slug: slug.into(), jd_file: jd, pdf: pdf.clone(), tex: pdf.with_extension("tex"), report }).unwrap()
}

fn wait_state(h: &H, sid: &str, st: St) {
    let until = Instant::now() + Duration::from_secs(10);
    while h.apply.get(sid).unwrap().state != st {
        assert!(Instant::now() < until, "never reached {st:?}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn get_lists_found_and_selected_and_put_selects_one() {
    let fs = Arc::new(FakeFs::new());
    let brave = fs.install("/Applications", "Brave Browser", "1.62.153");
    let edge = fs.install(&home_apps(), "Microsoft Edge", "120.0");
    let h = harness(fs, |_| {});
    sign_in(&h.app).await;
    let (s, v) = call(&h.app, req(Method::GET, "/api/apply/browser", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["state"], "selected");
    assert_eq!(v["found"], json!([
        {"id": "brave", "name": "Brave", "path": brave, "version": "1.62.153"},
        {"id": "edge", "name": "Edge", "path": edge, "version": "120.0"},
    ]));
    assert_eq!((v["selected"]["id"].clone(), v["selected"]["source"].clone()), (json!("brave"), json!("detected")));
    let (s, v) = call(&h.app, req(Method::PUT, "/api/apply/browser", Some(json!({"path": edge})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((v["selected"]["name"].clone(), v["selected"]["source"].clone()), (json!("Edge"), json!("chosen")));
    // The apply listing names the chosen browser for the copy.
    let (_, v) = call(&h.app, req(Method::GET, "/api/apply/missions", None)).await;
    assert_eq!(v["browser"]["name"], "Edge", "{v}");
}

#[tokio::test(flavor = "multi_thread")]
async fn put_refuses_a_path_outside_found_that_fails_vetting() {
    let mut fs = FakeFs::new();
    fs.install("/Applications", "Brave Browser", "1.62");
    let planted = fs.install("/tmp/x", "Chromium", "1");
    fs.unsafe_paths.insert(planted.clone());
    let h = harness(Arc::new(fs), |_| {});
    sign_in(&h.app).await;
    let (s, v) = call(&h.app, req(Method::PUT, "/api/apply/browser", Some(json!({"path": planted})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["code"], "browser_refused");
    assert_eq!(h.store.with(|s| s.settings().get(SETTING_KEY)).unwrap(), None);
    let (s, v) = call(&h.app, req(Method::PUT, "/api/apply/browser", Some(json!({})))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
}

#[tokio::test(flavor = "multi_thread")]
async fn none_found_says_so_with_the_install_copy() {
    let h = harness(Arc::new(FakeFs::new()), |_| {});
    sign_in(&h.app).await;
    let (s, v) = call(&h.app, req(Method::GET, "/api/apply/browser?refresh=1", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!((v["state"].clone(), v["found"].clone(), v["selected"].clone()), (json!("none_found"), json!([]), Value::Null));
    assert_eq!(v["message"], browser::NOT_INSTALLED);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_test_launch_opens_and_closes_the_browser_and_waits_for_a_running_session() {
    let fs = Arc::new(FakeFs::new());
    fs.install("/Applications", "Brave Browser", "1.62");
    let h = harness(fs, |_| {});
    sign_in(&h.app).await;
    let before = h.ctl.launches();
    let (s, v) = call(&h.app, req(Method::POST, "/api/apply/browser/test", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["ok"], true);
    assert_eq!(h.ctl.launches(), before + 1);
    // A session holds the browser: the test is refused, nothing launched.
    let app_id = mission(&h, "Demo-Robotics-Handoff", fake::GREENHOUSE_4002);
    let a = Tracker::load(h.store.clone()).unwrap().get(&app_id).cloned().unwrap();
    let sid = h.apply.start(&a).unwrap().session_id;
    wait_state(&h, &sid, St::Handoff);
    let launches = h.ctl.launches();
    let (s, v) = call(&h.app, req(Method::POST, "/api/apply/browser/test", None)).await;
    assert_eq!((s, v["code"].clone()), (StatusCode::CONFLICT, json!("apply_busy")), "{v}");
    assert_eq!(h.ctl.launches(), launches);
    h.apply.cancel(&sid).unwrap();
    wait_state(&h, &sid, St::Cancelled);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_profile_reset_is_refused_during_a_session_and_removes_the_folder_after() {
    let fs = Arc::new(FakeFs::new());
    fs.install("/Applications", "Brave Browser", "1.62");
    let h = harness(fs, |_| {});
    sign_in(&h.app).await;
    let profile = h.data.join("apply-browser");
    std::fs::create_dir_all(profile.join("Default")).unwrap();
    std::fs::write(profile.join("Default/Cookies"), b"demo").unwrap();
    let app_id = mission(&h, "Demo-Robotics-Handoff", fake::GREENHOUSE_4002);
    let a = Tracker::load(h.store.clone()).unwrap().get(&app_id).cloned().unwrap();
    let sid = h.apply.start(&a).unwrap().session_id;
    wait_state(&h, &sid, St::Handoff);
    let (s, v) = call(&h.app, req(Method::DELETE, "/api/apply/browser/profile", None)).await;
    assert_eq!((s, v["code"].clone()), (StatusCode::CONFLICT, json!("apply_busy")), "{v}");
    assert!(profile.join("Default/Cookies").is_file(), "kept during the session");
    h.apply.cancel(&sid).unwrap();
    wait_state(&h, &sid, St::Cancelled);
    let (s, v) = call(&h.app, req(Method::DELETE, "/api/apply/browser/profile", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(!profile.exists(), "the dedicated profile is gone");
    // Again: nothing to remove is fine.
    let (s, _) = call(&h.app, req(Method::DELETE, "/api/apply/browser/profile", None)).await;
    assert_eq!(s, StatusCode::OK);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_routes_are_refused_under_the_tutorial_header() {
    let fs = Arc::new(FakeFs::new());
    let brave = fs.install("/Applications", "Brave Browser", "1.62");
    let h = harness(fs, |_| {});
    sign_in(&h.app).await;
    let mut r = req(Method::PUT, "/api/apply/browser", Some(json!({"path": brave})));
    r.headers_mut().insert("x-resume-tutorial", "1".parse().unwrap());
    let (s, _) = call(&h.app, r).await;
    assert!(s.is_client_error(), "{s}");
    assert_eq!(h.store.with(|s| s.settings().get(SETTING_KEY)).unwrap(), None);
}

// ------------------------------------------------------------------ owner compatibility

/// A data folder saved before this change: an account, a filled profile, applications and
/// settings, and no `apply.browser`. It opens as before: the account answers, every setting is
/// unchanged, nothing is written by reading the browser state, and Brave (installed with Chrome)
/// stays the auto-apply browser.
#[tokio::test(flavor = "multi_thread")]
async fn a_data_folder_from_before_this_change_keeps_brave_and_every_setting() {
    let fs = Arc::new(FakeFs::new());
    fs.install("/Applications", "Google Chrome", "121.0");
    let brave = fs.install("/Applications", "Brave Browser", "1.62.153");
    let h = harness(fs, |store| {
        store
            .with(|s| {
                // Built from JSON so a field added to the account later still loads with its default.
                let a: resume::account_api::Account = serde_json::from_value(json!({"name": "Jordan Sample", "email": "jordan.sample@example.com", "tour_done": true}))?;
                s.account().put(&a)?;
                s.settings().set("apply.fill_all", &json!({"on": true}))?;
                s.settings().set("fetch.hard_pages", &json!("on"))?;
                s.settings().set("compat.marker", &json!("pre-first-run"))
            })
            .unwrap();
    });
    let app_id = mission(&h, "Demo-Robotics-Analyst", fake::GREENHOUSE_4001);
    let before = h.store.with(|s| s.settings().all()).unwrap();
    // No sign-in: the saved account opens the app.
    let (s, v) = call(&h.app, req(Method::GET, "/api/account", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((v["account"]["name"].clone(), v["account"]["tour_done"].clone()), (json!("Jordan Sample"), json!(true)));
    let (s, v) = call(&h.app, req(Method::GET, "/api/apply/browser", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((v["selected"]["id"].clone(), v["selected"]["path"].clone()), (json!("brave"), json!(brave)));
    let (s, v) = call(&h.app, req(Method::GET, "/api/apply/missions", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["browser"]["name"], "Brave");
    assert!(v["missions"].as_array().unwrap().iter().any(|m| m["app_id"] == json!(app_id)));
    assert_eq!(h.store.with(|s| s.settings().all()).unwrap(), before, "no setting added, changed or reset");
    assert_eq!(h.store.with(|s| s.settings().get(SETTING_KEY)).unwrap(), None);
}

/// Mark as Applied entries written before this change ("Sent in Brave by you: …") still count as
/// the user's own send: the next start asks first, as before.
#[tokio::test(flavor = "multi_thread")]
async fn a_mark_as_applied_saved_before_this_change_still_counts() {
    let fs = Arc::new(FakeFs::new());
    fs.install("/Applications", "Brave Browser", "1.62.153");
    let h = harness(fs, |_| {});
    sign_in(&h.app).await;
    let app_id = mission(&h, "Demo-Robotics-Analyst", fake::GREENHOUSE_4001);
    h.store.with(|s| s.audit().record(resume::store::audit::AuditKind::Apply, "Sent in Brave by you: Data Analyst at Demo Robotics", Some(&app_id))).unwrap();
    let (_, v) = call(&h.app, req(Method::GET, "/api/apply/missions", None)).await;
    let m = v["missions"].as_array().unwrap().iter().find(|m| m["app_id"] == json!(app_id)).cloned().unwrap();
    assert_eq!(m["maybe_applied"]["by"], "you_in_brave", "{m}");
}

/// The macOS help opens one fixed settings page, and never anything from the request.
#[test]
fn the_permission_help_opens_app_management_only() {
    assert_eq!(resume::api::apply_api::APP_MANAGEMENT_URL, "x-apple.systempreferences:com.apple.preference.security?Privacy_AppBundles");
}
