//! The server bootstrap shared by `resume serve` and the desktop app (desktop-shell-macos D1, D5).
//!
//! [`start`] opens the data folder, wires every stage exactly as `resume serve` always did, binds a
//! loopback port (0 picks a free one), spawns the background pollers and serves. The returned
//! [`RunningServer`] shuts down gracefully: stop accepting, stop the pollers, close the auto-apply
//! browser, checkpoint the WAL, all within [`SHUTDOWN_LIMIT`].
//!
//! The session gate ([`StartOpts::session`]) is the per-launch cookie of desktop-security-hardening
//! D1. The desktop app and `resume serve` always turn it on; only in-process tests start without it.
//! A launcher (the E2E harness) may hand the token in through [`SESSION_TOKEN_ENV`] (64 hex digits;
//! ignored by a shipped build, and removed from the environment once read); otherwise it is 32
//! random bytes. Either way it is never logged or written to disk.

use crate::engine::Paths;
use crate::server::{self, AppConfig, AppState};
use crate::store::SharedStore;
use anyhow::{Context, Result};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The whole shutdown sequence gives up after this long and reports `timed_out`.
pub const SHUTDOWN_LIMIT: Duration = Duration::from_secs(5);

/// The part of [`SHUTDOWN_LIMIT`] kept for the WAL checkpoint: the earlier steps stop waiting
/// this long before the limit, so a server slow to stop never costs the checkpoint.
pub const CHECKPOINT_RESERVE: Duration = Duration::from_millis(500);

/// The blank starting profile and the default lexicon, embedded so a desktop data folder never
/// reads anything from the source checkout.
const BLANK_PROFILE: &str = include_str!("../resources/blank-profile.toml");
const LEXICON: &str = include_str!("../resources/lexicon.txt");
const PREAMBLE: &str = include_str!("../templates/preamble.tex");

/// Where the server keeps its files.
#[derive(Clone, Debug)]
pub struct Layout {
    pub paths: Paths,
    pub data_dir: PathBuf,
    /// Who the data lock names (D3): `Serve` for the CLI's layout, `Desktop` for a standalone one.
    pub kind: crate::store::lock::LockKind,
}

impl Layout {
    /// The CLI's layout: the paths it parsed, and `data/` or a workspace.
    pub fn new(paths: Paths, data_dir: PathBuf) -> Layout {
        Layout { paths, data_dir, kind: crate::store::lock::LockKind::Serve }
    }

    /// The same layout, locked as `kind`.
    pub fn with_kind(mut self, kind: crate::store::lock::LockKind) -> Layout {
        self.kind = kind;
        self
    }

    /// A self-contained data folder (the desktop app): the profile, lexicon, LaTeX preamble,
    /// `output/` and `jobs/` all live inside it. A missing profile starts blank and a missing
    /// lexicon from the default; a file the user already has is never overwritten. The preamble
    /// follows the binary (it is not user data). Nothing is read from or written to the checkout.
    // TODO(desktop-core-portable): replace with AppDirs (data, cache, logs) once that lands.
    pub fn standalone(data_dir: &Path) -> Result<Layout> {
        crate::store::perms::create_private_dir_all(data_dir).with_context(|| format!("creating the data folder {}", data_dir.display()))?;
        anyhow::ensure!(data_dir.is_dir(), "the data folder {} is not a folder", data_dir.display());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(data_dir, std::fs::Permissions::from_mode(0o700));
        }
        let profile = data_dir.join("profile.toml");
        let lexicon = data_dir.join("lexicon.txt");
        let preamble = data_dir.join("templates").join("preamble.tex");
        for (path, body) in [(&profile, BLANK_PROFILE), (&lexicon, LEXICON)] {
            if !path.exists() {
                std::fs::write(path, body).with_context(|| format!("writing {}", path.display()))?;
                crate::store::perms::make_private(path)?;
            }
        }
        std::fs::create_dir_all(preamble.parent().unwrap_or(data_dir))?;
        if std::fs::read_to_string(&preamble).ok().as_deref() != Some(PREAMBLE) {
            std::fs::write(&preamble, PREAMBLE).with_context(|| format!("writing {}", preamble.display()))?;
        }
        let paths = Paths {
            root: data_dir.to_path_buf(),
            profile,
            lexicon,
            preamble,
            out: data_dir.join("output"),
            jobs: data_dir.join("jobs"),
            overrides: None,
        };
        Ok(Layout { paths, data_dir: data_dir.to_path_buf(), kind: crate::store::lock::LockKind::Desktop })
    }
}

/// Test doubles that replace real services. All off in a real launch.
#[derive(Clone, Copy, Debug, Default)]
pub struct Fakes {
    /// In-memory mail and secrets (`RESUME_FAKE_MAIL=1`): nothing is sent.
    pub mail: bool,
    /// The canned resume-chat assistant (`RESUME_FAKE_ASSISTANT=1`).
    pub assistant: bool,
    /// Secrets in the keyring mock (memory), never the system keychain (`RESUME_FAKE_KEYCHAIN=1`).
    pub keychain: bool,
}

impl Fakes {
    pub fn all() -> Fakes {
        Fakes { mail: true, assistant: true, keychain: true }
    }

    /// The switches as `resume serve` has always read them; all off in a shipped app.
    pub fn from_env() -> Fakes {
        let on = crate::core::release::test_switch;
        Fakes { mail: on("RESUME_FAKE_MAIL"), assistant: on("RESUME_FAKE_ASSISTANT"), keychain: on("RESUME_FAKE_KEYCHAIN") }
    }
}

/// How to start the server.
#[derive(Clone)]
pub struct StartOpts {
    /// Loopback port; 0 picks a free one.
    pub port: u16,
    /// Require the per-launch session cookie on every non-static route.
    pub session: bool,
    /// Spawn the saved-search scheduler and the index refresh (`RESUME_SCHEDULER` semantics).
    pub background: bool,
    /// The inbox poll interval (None: Check now only).
    pub poll_every: Option<Duration>,
    pub fakes: Fakes,
    /// The auto-apply browser; None is the detected or chosen one (`ChromiumFactory` over
    /// `BrowserPicker::from_env`).
    pub apply_factory: Option<Arc<dyn crate::apply::driver::DriverFactory>>,
}

impl StartOpts {
    /// `resume serve`'s defaults: the given port, the session gate on, the env switches.
    pub fn from_env(port: u16) -> StartOpts {
        StartOpts {
            port,
            session: true,
            background: crate::scheduler::enabled_by_env(),
            poll_every: Some(Duration::from_secs(300)),
            fakes: Fakes::from_env(),
            apply_factory: None,
        }
    }
}

/// What the shutdown did.
#[derive(Clone, Debug, Default)]
pub struct ShutdownReport {
    pub pollers_stopped: usize,
    pub pollers_finished: bool,
    pub apply_closed: bool,
    pub wal_truncated: bool,
    pub timed_out: bool,
    pub elapsed: Duration,
}

/// A started server. Dropping it without [`RunningServer::shutdown`] leaves the server running
/// until the runtime ends.
pub struct RunningServer {
    pub addr: SocketAddr,
    token: Option<String>,
    state: AppState,
    store: SharedStore,
    paths: Paths,
    data_dir: PathBuf,
    apply: Option<Arc<crate::apply::session::ApplyState>>,
    background: Vec<tokio::task::JoinHandle<()>>,
    fake_mailer: Option<Arc<crate::mail::FakeMailer>>,
    stop: tokio::sync::oneshot::Sender<()>,
    done: tokio::task::JoinHandle<Result<()>>,
    /// The data lock (D3), released last in the shutdown (D5 step 6).
    lock: Option<crate::store::lock::DataLock>,
    /// `StartOpts::background`, for resuming after a pause.
    scheduler: bool,
    /// The tray's Pause background checks is on.
    paused: bool,
}

impl RunningServer {
    /// The per-launch token, when the session gate is on. Never logged or written to disk.
    pub fn token(&self) -> Option<&str> {
        self.token.as_deref()
    }

    /// Where to open the HUD: with the gate on, a new link `/__session?t=<code>` that works once
    /// (never the token itself), else `/`.
    pub fn session_url(&self) -> String {
        match self.token.as_ref().and_then(|_| new_token().ok()) {
            Some(code) => {
                let url = format!("http://127.0.0.1:{}/__session?t={code}", self.addr.port());
                self.state.add_link(code);
                url
            }
            None => format!("http://127.0.0.1:{}/", self.addr.port()),
        }
    }

    /// The origin the window may stay on (`http://127.0.0.1:<port>`).
    pub fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.addr.port())
    }

    pub fn store(&self) -> SharedStore {
        self.store.clone()
    }

    pub fn paths(&self) -> &Paths {
        &self.paths
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn state(&self) -> &AppState {
        &self.state
    }

    pub fn apply(&self) -> Option<Arc<crate::apply::session::ApplyState>> {
        self.apply.clone()
    }

    /// An application is being filled (the quit confirm, D5 step 1).
    pub fn apply_active(&self) -> bool {
        self.apply.as_ref().is_some_and(|a| a.active_id().is_some())
    }

    /// How many background tasks are running.
    pub fn background_tasks(&self) -> usize {
        self.background.len()
    }

    /// The tray's Pause background checks: stop the pollers and the scheduler until resumed.
    pub fn pause_background(&mut self) {
        for h in self.background.drain(..) {
            h.abort();
        }
        self.paused = true;
    }

    /// Start the background tasks again after [`RunningServer::pause_background`].
    pub fn resume_background(&mut self) {
        if self.paused {
            self.background = server::spawn_background(&self.state, self.scheduler);
            self.paused = false;
        }
    }

    pub fn background_paused(&self) -> bool {
        self.paused
    }

    /// Check the inbox now (the tray's "Check Gmail now"). Ok(false) when Gmail isn't connected.
    pub async fn check_inbox_now(&self) -> Result<bool> {
        self.inbox_check().run().await
    }

    /// A handle that runs inbox checks without borrowing the server, so a caller can drop its
    /// lock on the server before a slow IMAP fetch (and a quit never waits for one).
    pub fn inbox_check(&self) -> InboxCheck {
        InboxCheck(self.state.clone())
    }

    /// The in-memory mailer when `Fakes::mail` is on (tests: delays, injected mail).
    pub fn fake_mailer(&self) -> Option<Arc<crate::mail::FakeMailer>> {
        self.fake_mailer.clone()
    }

    /// D5: stop accepting, stop the pollers, close the auto-apply browser, checkpoint the WAL and
    /// wait for the server task, all within [`SHUTDOWN_LIMIT`].
    pub async fn shutdown(self) -> ShutdownReport {
        let started = Instant::now();
        let deadline = started + SHUTDOWN_LIMIT;
        // Every step before the checkpoint ends by here.
        let steps_deadline = deadline - CHECKPOINT_RESERVE;
        let mut report = ShutdownReport::default();
        let _ = self.stop.send(());
        report.pollers_stopped = self.background.len();
        for h in &self.background {
            h.abort();
        }
        let mut finished = true;
        for h in self.background {
            let left = steps_deadline.saturating_duration_since(Instant::now());
            finished &= tokio::time::timeout(left, h).await.is_ok();
        }
        report.pollers_finished = finished;
        if let Some(a) = self.apply.clone() {
            let left = steps_deadline.saturating_duration_since(Instant::now());
            report.apply_closed = tokio::time::timeout(left, tokio::task::spawn_blocking(move || a.shut_down())).await.is_ok_and(|r| r.is_ok());
        } else {
            report.apply_closed = true;
        }
        let left = steps_deadline.saturating_duration_since(Instant::now());
        let served = tokio::time::timeout(left, self.done).await;
        if let Ok(Ok(Err(e))) = &served {
            eprintln!("the server stopped with an error: {e:#}");
        }
        let store = self.store.clone();
        let left = deadline.saturating_duration_since(Instant::now());
        report.wal_truncated = tokio::time::timeout(left, tokio::task::spawn_blocking(move || checkpoint(&store)))
            .await
            .is_ok_and(|r| r.is_ok_and(|r| r.is_ok()));
        drop(self.lock);
        report.elapsed = started.elapsed();
        report.timed_out = served.is_err() || !report.pollers_finished || report.elapsed >= SHUTDOWN_LIMIT;
        report
    }
}

/// One inbox check on its own handle ([`RunningServer::inbox_check`]). It keeps the server's state
/// alive, not the server: shutting down while a check runs is not delayed by it.
#[derive(Clone)]
pub struct InboxCheck(AppState);

impl InboxCheck {
    /// Ok(false) when Gmail isn't connected (nothing was fetched).
    pub async fn run(&self) -> Result<bool> {
        crate::outreach_api::check_inbox_if_connected(&self.0).await
    }
}

/// `PRAGMA wal_checkpoint(TRUNCATE)`: every frame written back and the WAL file emptied.
fn checkpoint(store: &SharedStore) -> Result<()> {
    store.with(|s| {
        let (busy, _, _): (i64, i64, i64) = s.conn().query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        anyhow::ensure!(busy == 0, "the WAL checkpoint was blocked by another connection");
        Ok(())
    })
}

/// A launcher-chosen per-launch token (the E2E harness): exactly 64 hex digits, or the start fails.
pub const SESSION_TOKEN_ENV: &str = "RESUME_SESSION_TOKEN";

/// The session token: the launcher's ([`launcher_token_from_env`]) when one is set, else 32 fresh random bytes.
fn session_token() -> Result<String> {
    launcher_token_from_env(crate::core::release::shipped())?.map_or_else(new_token, Ok)
}

/// The launcher's token from [`SESSION_TOKEN_ENV`], checked by [`launcher_token`]. The variable is
/// removed from the process environment as it is read, so no child process (pdflatex, tectonic,
/// Brave, the Claude CLI) inherits it. It runs once per start, before the pollers are spawned.
pub fn launcher_token_from_env(shipped: bool) -> Result<Option<String>> {
    let value = std::env::var(SESSION_TOKEN_ENV).ok();
    std::env::remove_var(SESSION_TOKEN_ENV);
    launcher_token(value.as_deref(), shipped)
}

/// The verdict on a [`SESSION_TOKEN_ENV`] value: Some(token) for exactly 64 hex digits, an error
/// for anything else, None when unset. A shipped build ignores it (design D7b), so the desktop app
/// mints a fresh token at every launch whatever the environment holds.
pub fn launcher_token(value: Option<&str>, shipped: bool) -> Result<Option<String>> {
    match value.filter(|_| !shipped) {
        Some(t) if t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit()) => Ok(Some(t.to_string())),
        Some(_) => anyhow::bail!("{SESSION_TOKEN_ENV} must be 64 hex digits (32 random bytes); unset it to get a fresh token"),
        None => Ok(None),
    }
}

/// 32 random bytes, hex-encoded.
fn new_token() -> Result<String> {
    let mut b = [0u8; 32];
    getrandom::getrandom(&mut b).map_err(|e| anyhow::anyhow!("no randomness for the session token: {e}"))?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

/// The Claude Code CLI for the subscription chat provider: RESUME_CLAUDE_BIN, else the install
/// folders, else `claude` on PATH, always a vetted absolute path (tools.rs).
pub fn find_claude_cli() -> Option<PathBuf> {
    crate::core::tools::path(crate::core::tools::Tool::Claude).ok()
}

/// Open the data folder, wire every stage, bind and serve (D1).
pub async fn start(layout: Layout, opts: StartOpts) -> Result<RunningServer> {
    let Layout { paths, data_dir, kind } = layout;
    // The desktop app's own PDF engine cache (`resume serve` installs its rule from AppDirs first).
    if kind == crate::store::lock::LockKind::Desktop {
        crate::core::latex_warmup::install_default(data_dir.join("cache"));
    }
    let (state, store, apply, fake_mailer, lock) = tokio::task::spawn_blocking({
        let paths = paths.clone();
        let data_dir = data_dir.clone();
        let opts = opts.clone();
        move || build_state(paths, &data_dir, kind, &opts)
    })
    .await
    .context("starting the server")??;
    let token = if opts.session { Some(session_token()?) } else { None };
    if let Some(t) = &token {
        state.require_session(t.clone())?;
    }
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", opts.port)).await.with_context(|| format!("binding 127.0.0.1:{}", opts.port))?;
    let addr = listener.local_addr()?;
    let background = server::spawn_background(&state, opts.background);
    let (stop, rx) = tokio::sync::oneshot::channel::<()>();
    let done = tokio::spawn(server::serve_on(listener, state.clone(), async move {
        let _ = rx.await;
    }));
    Ok(RunningServer { addr, token, state, store, paths, data_dir, apply, background, fake_mailer, stop, done, lock, scheduler: opts.background, paused: false })
}

type Built = (
    AppState,
    SharedStore,
    Option<Arc<crate::apply::session::ApplyState>>,
    Option<Arc<crate::mail::FakeMailer>>,
    Option<crate::store::lock::DataLock>,
);

/// D2: new files are private from here on (umask 077), the data and output folders exist at 0700,
/// and an older install's wider modes are tightened, logged as a count only.
fn private_files(data_dir: &Path, out: &Path) -> Result<()> {
    use crate::store::perms;
    perms::set_private_umask();
    perms::create_private_dir_all(data_dir).with_context(|| format!("creating the data folder {}", data_dir.display()))?;
    perms::create_private_dir_all(out).with_context(|| format!("creating {}", out.display()))?;
    perms::harden_and_report(data_dir, out);
    Ok(())
}

/// The AI providers as `resume serve` and `resume mcp` configure them.
pub fn ai_config(opts: &StartOpts) -> crate::api::ai_api::AiConfig {
    ai_config_for(opts.fakes.assistant, opts.fakes.keychain)
}

/// [`ai_config`] from the two test switches: the canned assistant (no key is read, nothing is
/// sent) and the keyring mock.
pub fn ai_config_for(fake_assistant: bool, fake_keychain: bool) -> crate::api::ai_api::AiConfig {
    let secrets: Arc<dyn crate::core::secrets::SecretStore> = Arc::new(crate::core::secrets::anthropic_store(fake_keychain));
    if fake_assistant {
        eprintln!("RESUME_FAKE_ASSISTANT=1: AI uses a canned test assistant (nothing is sent to Anthropic)");
        return crate::api::ai_api::AiConfig {
            secrets,
            env_key: None,
            api: Some(Arc::new(crate::ai::Fake)),
            keyless_api: true,
            claude_bin: Some(server::ClaudeBin::Lookup),
            api_base: test_api_base(),
            ..Default::default()
        };
    }
    crate::api::ai_api::AiConfig {
        secrets,
        env_key: crate::ai::claude_api::env_key(),
        claude_bin: Some(server::ClaudeBin::Lookup),
        api_base: test_api_base(),
        ..Default::default()
    }
}

/// The Anthropic base URL: `RESUME_ANTHROPIC_BASE` (tests: a loopback mock of the Models API) when
/// it is a loopback `http://127.0.0.1:` URL and this is not a shipped build; else the real API.
fn test_api_base() -> String {
    test_api_base_from(std::env::var("RESUME_ANTHROPIC_BASE").ok().as_deref(), crate::core::release::shipped())
}

/// [`test_api_base`]'s rule, pure.
pub fn test_api_base_from(value: Option<&str>, shipped: bool) -> String {
    match value.map(str::trim) {
        Some(v) if !shipped && v.starts_with("http://127.0.0.1:") && !v.contains('@') => {
            eprintln!("RESUME_ANTHROPIC_BASE: AI calls go to {v} (tests only)");
            v.trim_end_matches('/').to_string()
        }
        _ => crate::ai::claude_api::API_BASE.into(),
    }
}

/// Every stage, as `resume serve` wires it (`main.rs` before this module).
fn build_state(paths: Paths, data_dir: &Path, kind: crate::store::lock::LockKind, opts: &StartOpts) -> Result<Built> {
    paths.load()?; // fail fast on a broken profile/lexicon
    private_files(data_dir, &paths.out)?;
    // D3: the data lock first (another server on this folder fails with AlreadyRunning), then the
    // first start on an existing data dir imports the JSON files (verified) or refuses to start.
    let mut opened = crate::store::import::open_data_dir_locked(data_dir, kind)?;
    let lock = opened.lock.take();
    if let Some(r) = &opened.imported {
        eprintln!(
            "Imported the JSON data in {} into {}: {}. Details: {}. The JSON files were left as they were.",
            data_dir.display(),
            crate::store::import::DB_FILE,
            r.summary(),
            data_dir.join(crate::store::import::REPORT_FILE).display()
        );
    }
    let store = opened.store;
    let state = AppState::new(AppConfig::with_engine(paths.clone(), store.clone()))?;
    // Test only (missions-filter D15): POST /api/test/missions seeds fictional missions.
    if crate::core::release::test_switch("RESUME_TEST_SEED") {
        server::TEST_SEED.store(true, std::sync::atomic::Ordering::SeqCst);
        eprintln!("RESUME_TEST_SEED=1: POST /api/test/missions is on (tests only)");
    }
    // Outreach + Inbox: real Gmail + Keychain, or an in-memory fake for tests (RESUME_FAKE_MAIL=1).
    let mut fake_mailer = None;
    let (mailer, secrets): (Arc<dyn crate::mail::Mailer>, Arc<dyn crate::mail::SecretStore>) = if opts.fakes.mail {
        let fake = Arc::new(crate::mail::FakeMailer::default());
        let _ = crate::outreach_api::FAKE_INBOX.set(fake.clone());
        fake_mailer = Some(fake.clone());
        eprintln!("RESUME_FAKE_MAIL=1: email is simulated (nothing is sent)");
        (fake, Arc::new(crate::core::secrets::gmail_store(true)))
    } else {
        // The system keychain (keyring), service `resume-hud-gmail` as before; the keyring mock
        // under RESUME_FAKE_KEYCHAIN=1.
        (Arc::new(crate::mail::GmailMailer), Arc::new(crate::core::secrets::gmail_store(opts.fakes.keychain)))
    };
    // AI (desktop-ai-provider D1): one provider slot for every stage, picked from the remembered
    // choice, ANTHROPIC_API_KEY, the key in the keychain (service `resume-hud-anthropic`), else off.
    // RESUME_FAKE_ASSISTANT=1: the canned assistant stands in for the API and no key is read.
    state.enable_ai(ai_config(opts))?;
    state.enable_editor(server::EditorConfig { paths: paths.clone(), backups: data_dir.join("profile.backups"), assistant: None, claude_bin: None })?;
    state.enable_account(server::AccountConfig { profile: paths.profile.clone() })?;
    // Export, delete everything (backups under <data dir>/backups/) and the audit log API.
    state.enable_privacy(server::PrivacyConfig { data_dir: data_dir.to_path_buf(), profile: paths.profile.clone() })?;
    // First-run setup (desktop-first-run): the setup status, and restoring a backup or another
    // data folder into a NEW data folder only (a folder in use is refused, never overwritten).
    state.enable_setup(crate::api::setup_api::SetupConfig::default())?;
    state.enable_restore(crate::privacy_api::RestoreConfig::new(data_dir.to_path_buf(), paths.profile.clone()))?;
    // Diagnostics (desktop-core-portable D7): GET /api/system, the report `resume doctor` prints.
    state.enable_system(crate::core::system::SystemConfig {
        data_dir: data_dir.to_path_buf(),
        out_dir: paths.out.clone(),
        jobs_dir: paths.jobs.clone(),
        fake_keychain: opts.fakes.keychain,
        fake_assistant: opts.fakes.assistant,
    })?;
    // The user's links and resume import: uploads stay in <data dir>/sources/, offline.
    state.enable_sources(server::SourcesConfig {
        data_dir: data_dir.to_path_buf(),
        profile: paths.profile.clone(),
        backups: data_dir.join("profile.backups"),
        lexicon: paths.lexicon.clone(),
        search_path: None,
    })?;
    // Test-only: RESUME_JOBSEARCH_BASE points every job source at one fixture server.
    let endpoints = match std::env::var("RESUME_JOBSEARCH_BASE") {
        Ok(b) if !b.is_empty() => crate::jobsearch::Endpoints::with_base(&b),
        _ => crate::jobsearch::Endpoints::real(),
    };
    let mut search_sources = crate::fetch::HttpSources::from_env();
    search_sources.use_browser = false;
    let fixture_feeds = endpoints.base().is_some();
    state.enable_jobsearch(server::JobSearchConfig { paths: paths.clone(), sources: Arc::new(search_sources), endpoints })?;
    // The company list and the job index (job-index phase A). Test-only:
    // RESUME_COMPANY_SEED replaces the starter list with a file of fixture boards.
    let seed = match std::env::var("RESUME_COMPANY_SEED") {
        Ok(p) if !p.is_empty() => crate::jobs::companies::parse_seed(&std::fs::read_to_string(&p).with_context(|| format!("reading RESUME_COMPANY_SEED {p}"))?)?,
        _ => crate::jobs::companies::seed()?,
    };
    // One request per ATS host per second (Lever's crawl delay, for all); the loopback
    // fixture server needs no pause.
    let gap = if fixture_feeds { Duration::from_millis(20) } else { Duration::from_secs(1) };
    state.enable_companies(server::CompaniesConfig { seed, gap })?;
    // Job aggregators (job-index phase E): their keys live only in the system keychain
    // (service `resume-hud-aggregators`). Test-only: RESUME_FAKE_KEYCHAIN=1 uses the keyring
    // mock, in memory (E2E; never a real key).
    if opts.fakes.keychain {
        eprintln!("RESUME_FAKE_KEYCHAIN=1: secrets are kept in memory (tests only)");
    }
    let agg_secrets: Arc<dyn crate::mail::SecretStore> = Arc::new(crate::core::secrets::aggregator_store(opts.fakes.keychain));
    state.enable_aggregators(agg_secrets)?;
    // Saved searches, notifications and the nightly retrain (RESUME_SCHEDULER=off: Run now only).
    state.enable_scheduler(Arc::new(crate::scheduler::clock::SystemClock))?;
    // Generators: the polish uses the connected Claude provider (Settings), if any.
    state.enable_generate(server::GenerateConfig { paths: paths.clone(), provider: None, polish_timeout: crate::ai::Purpose::Generate.timeout() })?;
    // Auto-apply (add-auto-apply, desktop-first-run D6): a visible window of the detected or chosen
    // Chromium-family browser on <data dir>/apply-browser, over CDP.
    // RESUME_NO_APPLY_BROWSER=1 turns it off; the fixture origin hook needs both test switches.
    let apply = {
        let cover_paths = paths.clone();
        let cover_store = store.clone();
        let picker = Arc::new(crate::apply::browser::BrowserPicker::from_env(store.clone()));
        state.enable_browsers(picker.clone())?;
        let factory = opts.apply_factory.clone().unwrap_or_else(|| {
            let f: Arc<dyn crate::apply::driver::DriverFactory> = Arc::new(crate::apply::browser::ChromiumFactory::with_picker(crate::apply::browser::ChromiumConfig::from_env(), picker));
            f
        });
        let apply = Arc::new(crate::apply::session::ApplyState::new(
            crate::apply::session::ApplyConfig {
                data_dir: data_dir.to_path_buf(),
                out_dir: paths.out.clone(),
                paths: paths.clone(),
                timeouts: crate::apply::Timeouts::default(),
                detect: crate::apply::detect::DetectEnv::from_env(),
                cover_pdf: Arc::new(move |id: &str| crate::apply::fields::approved_cover_pdf(&cover_paths, &cover_store, id)),
            },
            factory.clone(),
            store.clone(),
        ));
        state.enable_apply(apply.clone())?;
        // Read hard pages (desktop-security-hardening D5): the fetch fallback uses this same
        // factory and the same dedicated profile, only when the user turned it on.
        let hard_pages = store.with(crate::apply::snapshot::read_setting).unwrap_or(false);
        crate::apply::snapshot::install(factory, data_dir.join(crate::apply::session::BROWSER_DIR), hard_pages);
        apply
    };
    state.enable_outreach(server::OutreachConfig { paths, mailer, secrets, polisher: None, poll_every: opts.poll_every })?;
    Ok((state, store, Some(apply), fake_mailer, lock))
}
