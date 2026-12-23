//! The auto-apply browser (add-auto-apply D3, desktop-first-run D6): which Chromium-family
//! browser is used, and launching it. A visible window on a dedicated profile
//! (`<data dir>/apply-browser/`, 0700), the exact arguments below and nothing that hides
//! automation. The DevTools port is bound to 127.0.0.1 and chosen by the browser (port 0); the
//! child is killed when its guard drops (cancel, a terminal state, shutdown or a panic).
//!
//! The browser: `RESUME_APPLY_BROWSER` wins, then the user's choice (`apply.browser`), then the
//! first one [`detect_browsers`] finds (Brave, Chrome, Chromium, Edge). Nothing is saved until
//! the user chooses, so a data folder from before this change keeps using Brave when it is
//! installed.

use super::cdp::{Cdp, CdpPage};
use super::driver::{Driver, DriverError, DriverFactory};
use super::snapshot::Endpoint;
use crate::store::SharedStore;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The reason shown when no browser can be used.
pub const NOT_INSTALLED: &str = "No supported browser found. Install Brave, Chrome or Edge, then Check again.";
/// The reason shown when another browser holds the dedicated profile.
pub const PROFILE_IN_USE: &str = "Close the other auto-apply window, then try again.";
/// The dedicated profile's folder under the data directory.
pub const PROFILE_DIR: &str = "apply-browser";
/// The user's choice in the settings table: `{id, path}`.
pub const SETTING_KEY: &str = "apply.browser";
/// Flags that would hide automation, weaken the browser or reroute it. Never passed (a test checks).
pub const FORBIDDEN_FLAGS: &[&str] = &[
    "--disable-blink-features=AutomationControlled",
    "--user-agent=",
    "--disable-web-security",
    "--load-extension",
    "--proxy-server",
    "--disable-extensions-except",
    "--remote-allow-origins",
];

const PORT_FILE: &str = "DevToolsActivePort";
const LOCK_FILE: &str = "SingletonLock";
/// Where Chromium keeps the tabs it restores on the next launch.
const SESSIONS_DIR: &str = "Default/Sessions";
/// Spotlight's absolute path (desktop-security-hardening D6: never a bare name).
const MDFIND: &str = "/usr/bin/mdfind";
/// A cold Spotlight index can be slow; it is asked only when the fixed paths find nothing.
const SPOTLIGHT_TIMEOUT: Duration = Duration::from_secs(3);

// ------------------------------------------------------------------ detection (D6)

/// A supported browser: its id, the `.app` name, the short name the copy uses, and its bundle id.
#[derive(Clone, Copy, Debug)]
pub struct KnownBrowser {
    pub id: &'static str,
    pub app: &'static str,
    pub name: &'static str,
    pub bundle_id: &'static str,
}

/// The supported browsers, in the order they are offered and the first found is used.
pub const KNOWN_BROWSERS: [KnownBrowser; 4] = [
    KnownBrowser { id: "brave", app: "Brave Browser", name: "Brave", bundle_id: "com.brave.Browser" },
    KnownBrowser { id: "chrome", app: "Google Chrome", name: "Chrome", bundle_id: "com.google.Chrome" },
    KnownBrowser { id: "chromium", app: "Chromium", name: "Chromium", bundle_id: "org.chromium.Chromium" },
    KnownBrowser { id: "edge", app: "Microsoft Edge", name: "Edge", bundle_id: "com.microsoft.edgemac" },
];

/// A browser found on this computer. `path` is the program inside the `.app`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct BrowserCandidate {
    pub id: String,
    pub name: String,
    pub path: PathBuf,
    pub version: Option<String>,
}

/// What detection and the choice read from the computer; tests pass a fake.
pub trait Fs: Send + Sync {
    fn home(&self) -> Option<PathBuf>;
    fn is_file(&self, p: &Path) -> bool;
    fn read(&self, p: &Path) -> Option<Vec<u8>>;
    /// The `.app` bundles Spotlight knows for a bundle id.
    fn spotlight(&self, bundle_id: &str) -> Vec<PathBuf>;
    /// The external-tool vetting for a program the user picked (Choose…).
    fn vet(&self, p: &Path) -> Result<(), &'static str>;
}

/// The real computer.
pub struct RealFs;

impl Fs for RealFs {
    fn home(&self) -> Option<PathBuf> {
        std::env::var_os("HOME").filter(|h| !h.is_empty()).map(PathBuf::from)
    }

    fn is_file(&self, p: &Path) -> bool {
        p.is_file()
    }

    fn read(&self, p: &Path) -> Option<Vec<u8>> {
        // An Info.plist is small; anything large is not one.
        let meta = std::fs::metadata(p).ok()?;
        (meta.len() < 1 << 20).then(|| std::fs::read(p).ok()).flatten()
    }

    fn spotlight(&self, bundle_id: &str) -> Vec<PathBuf> {
        if !cfg!(target_os = "macos") || crate::core::tools::vet_path(Path::new(MDFIND), crate::core::tools::current_uid()).is_err() {
            return vec![];
        }
        let Ok(mut child) = Command::new(MDFIND)
            .arg(format!("kMDItemCFBundleIdentifier == '{bundle_id}'"))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
        else {
            return vec![];
        };
        let until = Instant::now() + SPOTLIGHT_TIMEOUT;
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(25)),
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return vec![];
                }
            }
        }
        let mut out = String::new();
        if let Some(mut so) = child.stdout.take() {
            use std::io::Read;
            let _ = so.read_to_string(&mut out);
        }
        out.lines().map(str::trim).filter(|l| l.starts_with('/') && l.ends_with(".app")).map(PathBuf::from).collect()
    }

    fn vet(&self, p: &Path) -> Result<(), &'static str> {
        let meta = std::fs::metadata(p).map_err(|_| "it doesn't exist")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if !meta.is_file() || meta.permissions().mode() & 0o111 == 0 {
                return Err("it isn't a program");
            }
        }
        #[cfg(not(unix))]
        if !meta.is_file() {
            return Err("it isn't a program");
        }
        crate::core::tools::vet_path(p, crate::core::tools::current_uid())
    }
}

/// `CFBundleShortVersionString` from an Info.plist (XML or binary).
pub fn plist_version(bytes: &[u8]) -> Option<String> {
    let v: plist::Value = plist::from_bytes(bytes).ok()?;
    let s = v.as_dictionary()?.get("CFBundleShortVersionString")?.as_string()?.trim();
    (!s.is_empty() && s.len() < 64).then(|| s.to_string())
}

/// The `.app` bundle a program sits in (`<bundle>.app/Contents/MacOS/<program>`).
fn bundle_of(program: &Path) -> Option<&Path> {
    let macos = program.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    let is_app = bundle.extension().is_some_and(|e| e == "app");
    (macos.file_name()? == "MacOS" && contents.file_name()? == "Contents" && is_app).then_some(bundle)
}

/// A candidate for the program at `path`: a known browser by its app name, else `custom` named by
/// its app (or its file).
fn candidate_at(fs: &dyn Fs, path: &Path) -> BrowserCandidate {
    let bundle = bundle_of(path);
    let stem = bundle.and_then(|b| b.file_stem()).or_else(|| path.file_name()).map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let known = KNOWN_BROWSERS.iter().find(|k| k.app == stem);
    let version = bundle.and_then(|b| fs.read(&b.join("Contents/Info.plist"))).and_then(|b| plist_version(&b));
    BrowserCandidate {
        id: known.map_or("custom", |k| k.id).to_string(),
        name: known.map_or(stem, |k| k.name.to_string()),
        path: path.to_path_buf(),
        version,
    }
}

/// The supported browsers installed in `/Applications` and `~/Applications`, in
/// [`KNOWN_BROWSERS`] order (`/Applications` first for each). Spotlight is asked only when
/// neither folder has any.
pub fn detect_browsers(fs: &dyn Fs) -> Vec<BrowserCandidate> {
    let mut dirs = vec![PathBuf::from("/Applications")];
    if let Some(h) = fs.home() {
        dirs.push(h.join("Applications"));
    }
    let program = |bundle: &Path, k: &KnownBrowser| bundle.join("Contents/MacOS").join(k.app);
    let mut found: Vec<BrowserCandidate> = vec![];
    for k in KNOWN_BROWSERS.iter() {
        for d in &dirs {
            let p = program(&d.join(format!("{}.app", k.app)), k);
            if fs.is_file(&p) {
                found.push(candidate_at(fs, &p));
            }
        }
    }
    if found.is_empty() {
        for k in KNOWN_BROWSERS.iter() {
            for bundle in fs.spotlight(k.bundle_id) {
                let p = program(&bundle, k);
                if fs.is_file(&p) && !found.iter().any(|c| c.path == p) {
                    found.push(candidate_at(fs, &p));
                }
            }
        }
    }
    found
}

// ------------------------------------------------------------------ the choice

/// Where the browser in use comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// `RESUME_APPLY_BROWSER`.
    Override,
    /// The user's choice.
    Chosen,
    /// The first one found.
    Detected,
}

/// The browser auto-apply uses.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Selected {
    pub id: String,
    pub name: String,
    pub path: PathBuf,
    pub version: Option<String>,
    pub source: Source,
}

impl Selected {
    fn of(c: BrowserCandidate, source: Source) -> Self {
        Selected { id: c.id, name: c.name, path: c.path, version: c.version, source }
    }
}

/// The saved choice.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Saved {
    id: String,
    path: PathBuf,
}

/// Why a choice was refused.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PickError {
    pub code: &'static str,
    pub message: String,
}

impl PickError {
    fn refused(why: &str) -> Self {
        PickError { code: "browser_refused", message: format!("That browser can't be used: {why}.") }
    }
}

/// `RESUME_APPLY_BROWSER`, when set.
pub fn override_from_vars(get: impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    get("RESUME_APPLY_BROWSER").filter(|v| !v.trim().is_empty()).map(PathBuf::from)
}

/// Detection, cached until [`BrowserPicker::rescan`], and the choice.
pub struct BrowserPicker {
    fs: Arc<dyn Fs>,
    store: SharedStore,
    override_path: Option<PathBuf>,
    found: Mutex<Option<Vec<BrowserCandidate>>>,
}

impl BrowserPicker {
    pub fn new(fs: Arc<dyn Fs>, store: SharedStore, override_path: Option<PathBuf>) -> Self {
        BrowserPicker { fs, store, override_path, found: Mutex::new(None) }
    }

    /// The real computer and `RESUME_APPLY_BROWSER`.
    pub fn from_env(store: SharedStore) -> Self {
        Self::new(Arc::new(RealFs), store, override_from_vars(|k| std::env::var(k).ok()))
    }

    fn cache(&self) -> std::sync::MutexGuard<'_, Option<Vec<BrowserCandidate>>> {
        self.found.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The browsers found (detected once, then cached).
    pub fn found(&self) -> Vec<BrowserCandidate> {
        if let Some(f) = self.cache().as_ref() {
            return f.clone();
        }
        self.rescan()
    }

    /// Detect again (Check again).
    pub fn rescan(&self) -> Vec<BrowserCandidate> {
        let f = detect_browsers(self.fs.as_ref());
        *self.cache() = Some(f.clone());
        f
    }

    pub fn is_overridden(&self) -> bool {
        self.override_path.is_some()
    }

    fn saved(&self) -> Option<Saved> {
        self.store.with(|s| s.settings().get_as::<Saved>(SETTING_KEY)).ok().flatten()
    }

    /// The browser in use: the override, the saved choice while it is still installed, or the
    /// first found. Reading it never saves anything.
    pub fn selected(&self) -> Option<Selected> {
        if let Some(p) = &self.override_path {
            return Some(Selected::of(candidate_at(self.fs.as_ref(), p), Source::Override));
        }
        if let Some(s) = self.saved().filter(|s| s.path.is_absolute() && self.fs.is_file(&s.path)) {
            return Some(Selected::of(candidate_at(self.fs.as_ref(), &s.path), Source::Chosen));
        }
        self.found().into_iter().next().map(|c| Selected::of(c, Source::Detected))
    }

    /// Choose the program at `path`: one of [`Self::found`], or (Choose…) a program inside an
    /// `.app` that passes the external-tool vetting. Saved as `apply.browser`.
    pub fn choose(&self, path: &Path) -> Result<Selected, PickError> {
        let c = match self.found().into_iter().find(|c| c.path == path) {
            Some(c) => c,
            None => {
                if !path.is_absolute() {
                    return Err(PickError::refused("give the full path to the browser"));
                }
                if bundle_of(path).is_none() {
                    return Err(PickError::refused("pick the browser's app in Applications"));
                }
                if !self.fs.is_file(path) {
                    return Err(PickError::refused("it isn't installed there"));
                }
                self.fs.vet(path).map_err(PickError::refused)?;
                candidate_at(self.fs.as_ref(), path)
            }
        };
        let saved = Saved { id: c.id.clone(), path: c.path.clone() };
        self.store.with(|s| s.settings().set_as(SETTING_KEY, &saved)).map_err(|e| PickError { code: "internal", message: format!("The choice couldn't be saved: {e}") })?;
        Ok(Selected::of(c, Source::Chosen))
    }

    /// The program to launch, if any.
    pub fn program(&self) -> Option<PathBuf> {
        self.selected().map(|s| s.path)
    }
}

// ------------------------------------------------------------------ launching

#[derive(Clone, Debug)]
pub struct ChromiumConfig {
    /// `RESUME_NO_APPLY_BROWSER=1`: auto-apply is off.
    pub disabled: bool,
    /// Tests only: `RESUME_APPLY_HEADLESS=1` together with `RESUME_ALLOW_PRIVATE_FETCH=1`.
    pub headless: bool,
    pub launch_timeout: Duration,
}

impl ChromiumConfig {
    pub fn from_env() -> Self {
        Self::from_vars(|k| std::env::var(k).ok())
    }

    /// From environment-like lookups (tests pass their own).
    pub fn from_vars(get: impl Fn(&str) -> Option<String>) -> Self {
        let on = |k: &str| get(k).is_some_and(|v| v == "1");
        ChromiumConfig {
            disabled: on("RESUME_NO_APPLY_BROWSER"),
            headless: on("RESUME_APPLY_HEADLESS") && crate::core::release::private_fetch_allowed(get("RESUME_ALLOW_PRIVATE_FETCH").as_deref(), crate::core::release::shipped()),
            launch_timeout: super::Timeouts::default().launch,
        }
    }
}

/// The exact arguments (D3), in order; `--headless=new` only for the tests.
pub fn launch_args(profile_dir: &Path, headless: bool) -> Vec<String> {
    let mut a = vec![
        format!("--user-data-dir={}", profile_dir.display()),
        "--remote-debugging-address=127.0.0.1".into(),
        "--remote-debugging-port=0".into(),
        "--no-first-run".into(),
        "--no-default-browser-check".into(),
        "--disable-sync".into(),
        "--disable-background-networking".into(),
        "--disable-component-update".into(),
        "--disable-features=BraveRewards,BraveWallet,BraveNews,BraveVPN,AIChat".into(),
        "--new-window".into(),
    ];
    if headless {
        a.push("--headless=new".into());
    }
    a.push("about:blank".into());
    a
}

/// `<port>\n<browser websocket path>` as Chromium writes it.
pub fn parse_devtools_active_port(text: &str) -> Option<(u16, String)> {
    let mut lines = text.lines();
    let port: u16 = lines.next()?.trim().parse().ok().filter(|p| *p > 0)?;
    let path = lines.next()?.trim();
    let ok = path.starts_with("/devtools/browser/") && path.len() < 200 && path.bytes().all(|b| b.is_ascii_alphanumeric() || b"/-_".contains(&b));
    ok.then(|| (port, path.to_string()))
}

/// Create the profile folder (0700), remove a stale port file, and forget the last session's tabs:
/// the browser would reopen them next to the listing (an old ATS page loading beside the new one, and
/// taking the window's place). Cookies and sign-ins stay.
pub fn prepare_profile(profile_dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(profile_dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(profile_dir, std::fs::Permissions::from_mode(0o700))?;
    }
    match std::fs::remove_dir_all(profile_dir.join(SESSIONS_DIR)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    match std::fs::remove_file(profile_dir.join(PORT_FILE)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Whether a live process holds the profile (`SingletonLock` -> "<host>-<pid>").
pub fn profile_in_use(profile_dir: &Path) -> bool {
    let Ok(target) = std::fs::read_link(profile_dir.join(LOCK_FILE)) else { return false };
    let Some(pid) = target.to_string_lossy().rsplit('-').next().and_then(|p| p.parse::<u32>().ok()) else { return false };
    pid_alive(pid)
}

/// Whether `pid` is a live process: signal 0 asks the kernel without sending anything or spawning a
/// process. `EPERM` means it exists but belongs to someone else.
pub fn pid_alive(pid: u32) -> bool {
    if pid == std::process::id() {
        return true;
    }
    #[cfg(unix)]
    {
        let Ok(p) = libc::pid_t::try_from(pid) else { return false };
        if p <= 0 {
            return false;
        }
        // SAFETY: kill with signal 0 only checks that the process exists; it sends nothing.
        let r = unsafe { libc::kill(p, 0) };
        r == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
    #[cfg(not(unix))]
    {
        false
    }
}

/// Stops (and reaps) the browser when dropped: it first waits briefly for the browser's own clean exit
/// (after `Browser.close`, which also ends its helper processes), then kills it.
pub struct ChildGuard(Child);

/// How long a closing browser gets to exit with its helpers before it is killed.
const EXIT_GRACE: Duration = Duration::from_secs(2);

impl Drop for ChildGuard {
    fn drop(&mut self) {
        let until = Instant::now() + EXIT_GRACE;
        while Instant::now() < until {
            if matches!(self.0.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Which program a [`ChromiumFactory`] launches.
enum Program {
    Fixed(PathBuf),
    Picked(Arc<BrowserPicker>),
}

/// Launches the chosen Chromium-family browser (Brave, Chrome, Chromium or Edge): the same
/// arguments and checks for each.
pub struct ChromiumFactory {
    cfg: ChromiumConfig,
    program: Program,
}

impl ChromiumFactory {
    /// Always this program (tests, and a fixed override).
    pub fn with_path(cfg: ChromiumConfig, path: PathBuf) -> Self {
        ChromiumFactory { cfg, program: Program::Fixed(path) }
    }

    /// The picker's browser at each launch, so a new choice applies to the next session.
    pub fn with_picker(cfg: ChromiumConfig, picker: Arc<BrowserPicker>) -> Self {
        ChromiumFactory { cfg, program: Program::Picked(picker) }
    }

    fn binary(&self) -> Option<PathBuf> {
        match &self.program {
            Program::Fixed(p) => Some(p.clone()),
            Program::Picked(p) => p.program(),
        }
    }

    fn wait_for_port(&self, profile_dir: &Path, child: &mut Child, cancel: &AtomicBool, deadline: Instant) -> Result<(u16, String), DriverError> {
        loop {
            if cancel.load(Ordering::SeqCst) {
                return Err(DriverError::Cancelled);
            }
            if let Some(p) = std::fs::read_to_string(profile_dir.join(PORT_FILE)).ok().as_deref().and_then(parse_devtools_active_port) {
                return Ok(p);
            }
            if matches!(child.try_wait(), Ok(Some(_))) {
                return Err(DriverError::Unavailable("The browser closed while starting. Try again.".into()));
            }
            if Instant::now() >= deadline {
                return Err(DriverError::Timeout("browser launch"));
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

impl DriverFactory for ChromiumFactory {
    fn available(&self) -> Result<(), String> {
        if self.cfg.disabled || !cfg!(target_os = "macos") || !self.binary().is_some_and(|b| b.is_file()) {
            return Err(NOT_INSTALLED.to_string());
        }
        Ok(())
    }

    fn launch(&self, profile_dir: &Path, cancel: Arc<AtomicBool>) -> Result<Box<dyn Driver>, DriverError> {
        let deadline = Instant::now() + self.cfg.launch_timeout;
        let ep = self.launch_endpoint(profile_dir, cancel.clone())?;
        let cdp = Cdp::connect(&format!("ws://127.0.0.1:{}{}", ep.port, ep.browser_path), cancel.clone(), deadline)?;
        let page = CdpPage::attach(cdp, cancel, deadline)?;
        Ok(match ep.keep {
            Some(k) => Box::new(page.keep(k)),
            None => Box::new(page),
        })
    }

    fn launch_endpoint(&self, profile_dir: &Path, cancel: Arc<AtomicBool>) -> Result<Endpoint, DriverError> {
        self.available().map_err(DriverError::Unavailable)?;
        let binary = self.binary().ok_or_else(|| DriverError::Unavailable(NOT_INSTALLED.into()))?;
        if profile_in_use(profile_dir) {
            return Err(DriverError::Unavailable(PROFILE_IN_USE.into()));
        }
        prepare_profile(profile_dir).map_err(|_| DriverError::Unavailable("The auto-apply browser profile folder can't be written.".into()))?;
        let deadline = Instant::now() + self.cfg.launch_timeout;
        let child = Command::new(&binary)
            .args(launch_args(profile_dir, self.cfg.headless))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| DriverError::Unavailable(NOT_INSTALLED.into()))?;
        let mut guard = ChildGuard(child);
        let (port, path) = self.wait_for_port(profile_dir, &mut guard.0, &cancel, deadline)?;
        Ok(Endpoint { port, browser_path: path, keep: Some(Box::new(guard)) })
    }
}
