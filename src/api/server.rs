//! Local HUD web app: JSON API + the embedded UI (`ui`, frontend/dist). Binds to loopback only.

use crate::engine::{self, Output, Paths, Report, TailorOpts};
use crate::store::SharedStore;
use crate::tracker::{now_ms, valid_id, Application, BuildRecord, Status, Tracker};
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

/// Builds that run at the same time (each runs tectonic several times); the rest wait in the queue.
pub const PARALLEL_BUILDS: usize = 2;
/// Queued + running builds accepted at once; beyond this the API returns 429.
pub const MAX_IN_FLIGHT: usize = 20;
const MAX_BODY: usize = 256 * 1024;
const MAX_JOB_LEN: usize = 120;
const MAX_NOTES_LEN: usize = 10_000;
const MAX_RUNS_KEPT: usize = 50;

/// Builds a resume: (jd text, options, progress log) -> output files + report.
pub type Builder = Arc<dyn Fn(&str, &TailorOpts, &mut dyn FnMut(String)) -> anyhow::Result<Output> + Send + Sync>;
/// Keyword analysis of a JD without building.
pub type Analyzer = Arc<dyn Fn(&str) -> anyhow::Result<Report> + Send + Sync>;

/// Fetches a job link: (url, progress log) -> extracted posting + its extraction-quality eval.
pub type Fetcher =
    Arc<dyn Fn(&str, &mut dyn FnMut(String)) -> anyhow::Result<(crate::fetch::JobPosting, crate::evals::Quality)> + Send + Sync>;

pub struct AppConfig {
    /// The data directory's database (see `store::import::open_data_dir`).
    pub store: SharedStore,
    pub jobs_dir: PathBuf,
    pub out_dir: PathBuf,
    pub builder: Builder,
    pub analyzer: Analyzer,
    pub fetcher: Fetcher,
}

impl AppConfig {
    /// Production config: the real tailoring engine.
    pub fn with_engine(mut paths: Paths, store: SharedStore) -> Self {
        // Builds apply the per-resume overrides kept in this store.
        paths.overrides = Some(store.clone());
        let (pb, pa, pf) = (paths.clone(), paths.clone(), paths.clone());
        AppConfig {
            store,
            jobs_dir: paths.jobs.clone(),
            out_dir: paths.out.clone(),
            // The HUD always runs the best-of-N build with eval + re-eval loops.
            builder: Arc::new(move |jd: &str, opts: &TailorOpts, log: &mut dyn FnMut(String)| engine::tailor_best(&pb, jd, opts, log)),
            analyzer: Arc::new(move |jd: &str| engine::analyze(&pa, jd)),
            fetcher: Arc::new(move |url: &str, log: &mut dyn FnMut(String)| {
                let (_, lex) = pf.load()?;
                let quality = |p: &crate::fetch::JobPosting| crate::evals::extraction_quality(p, &lex);
                let posting = crate::fetch::fetch_job(url, &crate::fetch::HttpSources::from_env(), &quality, log)?;
                let q = quality(&posting);
                Ok((posting, q))
            }),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Run {
    pub id: String,
    pub job: String,
    pub status: &'static str,
    pub log: Vec<String>,
    pub app_id: Option<String>,
    pub error: Option<String>,
    pub started_ms: u64,
    /// When the run got a build slot (None while queued).
    pub running_ms: Option<u64>,
    pub finished_ms: Option<u64>,
    /// 1-based place in the queue while status is "queued".
    pub position: Option<usize>,
}

struct Inner {
    cfg: AppConfig,
    out_dir_canon: PathBuf,
    tracker: Mutex<Tracker>,
    runs: Mutex<HashMap<String, Run>>,
    /// Jobs currently queued/building: lowercase slug -> source URL ("" for pasted JDs).
    busy: Mutex<HashMap<String, String>>,
    /// Queued + running builds.
    active_builds: AtomicUsize,
    slots: Arc<tokio::sync::Semaphore>,
    outreach: std::sync::OnceLock<crate::outreach_api::OutreachState>,
    editor: std::sync::OnceLock<crate::editor_api::EditorState>,
    jobsearch: std::sync::OnceLock<crate::jobsearch_api::JobSearchState>,
    account: std::sync::OnceLock<crate::account_api::AccountState>,
    generate: std::sync::OnceLock<crate::generate_api::GenerateState>,
    counter: AtomicU64,
    /// One retrain at a time (`POST /api/learning/retrain` and the nightly retrain).
    retraining: Arc<tokio::sync::Semaphore>,
    scheduler: std::sync::OnceLock<Arc<crate::scheduler::Scheduler>>,
    privacy: std::sync::OnceLock<crate::privacy_api::PrivacyState>,
    sources: std::sync::OnceLock<crate::sources_api::SourcesState>,
    assistant: crate::assistant_api::AssistantState,
    apply: std::sync::OnceLock<Arc<crate::apply::session::ApplyState>>,
    browsers: std::sync::OnceLock<Arc<crate::apply::browser::BrowserPicker>>,
    companies: std::sync::OnceLock<crate::companies_api::CompaniesState>,
    /// The per-launch session token, when the gate is on (never logged or written to disk).
    session: std::sync::OnceLock<String>,
    /// The codes of links not opened yet, oldest first (session-link-hardening).
    links: Mutex<std::collections::VecDeque<String>>,
    /// `GET /api/system` (desktop-core-portable D7).
    system: std::sync::OnceLock<crate::core::system::SystemConfig>,
    /// The AI provider every stage uses (desktop-ai-provider D1).
    ai: crate::api::ai_api::AiState,
    /// First-run setup status probes (desktop-first-run D2); defaults when not enabled.
    setup: std::sync::OnceLock<crate::api::setup_api::SetupConfig>,
    /// Restore a backup and folder import (desktop-first-run D3).
    restore: std::sync::OnceLock<crate::privacy_api::RestoreConfig>,
}

#[derive(Clone)]
pub struct AppState(Arc<Inner>);

impl AppState {
    pub fn new(cfg: AppConfig) -> anyhow::Result<Self> {
        let mut tracker = Tracker::load(cfg.store.clone())?;
        // Every mission's company, derived once (gmail-match-company); never fatal.
        if let Err(e) = tracker.derive_companies() {
            eprintln!("could not derive the missions' companies: {e:#}");
        }
        // Every mission's role, derived once (jd-title-headline D1), never over the user's.
        if let Err(e) = tracker.derive_roles() {
            eprintln!("could not derive the missions' roles: {e:#}");
        }
        std::fs::create_dir_all(&cfg.out_dir)?;
        let out_dir_canon = cfg.out_dir.canonicalize()?;
        // The saved PDF text reader (desktop-core-portable D6).
        crate::api::tools_api::load_pdf_text_setting(&cfg.store);
        Ok(AppState(Arc::new(Inner {
            cfg,
            out_dir_canon,
            tracker: Mutex::new(tracker),
            runs: Mutex::new(HashMap::new()),
            busy: Mutex::new(HashMap::new()),
            active_builds: AtomicUsize::new(0),
            slots: Arc::new(tokio::sync::Semaphore::new(PARALLEL_BUILDS)),
            outreach: std::sync::OnceLock::new(),
            editor: std::sync::OnceLock::new(),
            jobsearch: std::sync::OnceLock::new(),
            account: std::sync::OnceLock::new(),
            generate: std::sync::OnceLock::new(),
            counter: AtomicU64::new(0),
            retraining: Arc::new(tokio::sync::Semaphore::new(1)),
            scheduler: std::sync::OnceLock::new(),
            privacy: std::sync::OnceLock::new(),
            sources: std::sync::OnceLock::new(),
            assistant: Default::default(),
            apply: std::sync::OnceLock::new(),
            browsers: std::sync::OnceLock::new(),
            companies: std::sync::OnceLock::new(),
            session: std::sync::OnceLock::new(),
            links: Mutex::default(),
            system: std::sync::OnceLock::new(),
            ai: Default::default(),
            setup: Default::default(),
            restore: Default::default(),
        })))
    }
}

pub use crate::editor_api::{ClaudeBin, EditorConfig};
pub use crate::api::ai_api::AiConfig;
pub use crate::account_api::AccountConfig;
pub use crate::jobsearch_api::JobSearchConfig;
pub use crate::outreach_api::OutreachConfig;
pub use crate::generate_api::GenerateConfig;
pub use crate::privacy_api::PrivacyConfig;
pub use crate::sources_api::SourcesConfig;
pub use crate::companies_api::CompaniesConfig;

impl AppState {
    /// The single-flight permit for retraining the learned model.
    pub(crate) fn retraining(&self) -> Arc<tokio::sync::Semaphore> {
        self.0.retraining.clone()
    }

    /// Configure the AI providers and pick the start-up one (desktop-ai-provider D1). Call it
    /// before `enable_editor`; without it, the editor's `assistant` and `claude_bin` seed the slot.
    pub fn enable_ai(&self, cfg: crate::api::ai_api::AiConfig) -> anyhow::Result<()> {
        self.0.ai.configure(cfg, &self.0.cfg.store)
    }

    /// The AI provider state.
    pub fn ai(&self) -> &crate::api::ai_api::AiState {
        &self.0.ai
    }

    /// The AI provider in use now (None: AI is off). Every AI feature takes it once per call.
    pub fn ai_provider(&self) -> Option<Arc<dyn crate::ai::Provider>> {
        self.0.ai.current()
    }

    /// Turn on the Editor stage (profile editing, per-resume overrides, resume chat).
    pub fn enable_editor(&self, mut cfg: EditorConfig) -> anyhow::Result<()> {
        // The editor reads and edits the per-resume overrides in this store.
        cfg.paths.overrides = Some(self.0.cfg.store.clone());
        self.0.ai.seed_from_editor(cfg.assistant.take(), cfg.claude_bin.clone(), &self.0.cfg.store)?;
        let state = crate::editor_api::EditorState::new(cfg, self.0.cfg.store.clone())?;
        self.0.editor.set(state).map_err(|_| anyhow::anyhow!("editor already enabled"))
    }

    pub(crate) fn editor(&self) -> Option<&crate::editor_api::EditorState> {
        self.0.editor.get()
    }

    /// Require a name and email before any change (first-run onboarding).
    pub fn enable_account(&self, cfg: AccountConfig) -> anyhow::Result<()> {
        let state = crate::account_api::AccountState::open(cfg, self.0.cfg.store.clone())?;
        self.0.account.set(state).map_err(|_| anyhow::anyhow!("account already enabled"))
    }

    pub(crate) fn account(&self) -> Option<&crate::account_api::AccountState> {
        self.0.account.get()
    }

    /// Turn on the Jobs stage (search, shortlist, watchlist).
    pub fn enable_jobsearch(&self, cfg: JobSearchConfig) -> anyhow::Result<()> {
        let state = crate::jobsearch_api::JobSearchState::new(cfg, self.0.cfg.store.clone());
        self.0.jobsearch.set(state).map_err(|_| anyhow::anyhow!("job search already enabled"))
    }

    pub(crate) fn jobsearch(&self) -> Option<&crate::jobsearch_api::JobSearchState> {
        self.0.jobsearch.get()
    }

    /// Turn on the company list and the job index (after the Jobs stage, whose sources it uses):
    /// merges the starter list and imports the watchlist as watched companies.
    pub fn enable_companies(&self, cfg: CompaniesConfig) -> anyhow::Result<()> {
        let js = self.jobsearch().ok_or_else(|| anyhow::anyhow!("the company list needs the Jobs stage: enable it first"))?;
        let (paths, sources, endpoints, _) = js.parts();
        let state = crate::companies_api::CompaniesState::new(cfg, self.0.cfg.store.clone(), sources, endpoints, Some(paths))?;
        self.0.companies.set(state).map_err(|_| anyhow::anyhow!("the company list is already enabled"))
    }

    /// Turn on the job aggregators (job-index phase E, after the company list) with the store
    /// their keys live in: the system keychain in the app, an in-memory one in tests.
    pub fn enable_aggregators(&self, secrets: Arc<dyn crate::mail::SecretStore>) -> anyhow::Result<()> {
        self.companies().ok_or_else(|| anyhow::anyhow!("the aggregators need the company list: enable it first"))?.enable_aggregators(secrets)
    }

    pub(crate) fn companies(&self) -> Option<&crate::companies_api::CompaniesState> {
        self.0.companies.get()
    }

    /// Turn on saved searches and the scheduler (after the Jobs stage, whose sources it uses).
    pub fn enable_scheduler(&self, clock: Arc<dyn crate::scheduler::clock::Clock>) -> anyhow::Result<()> {
        let js = self.jobsearch().ok_or_else(|| anyhow::anyhow!("saved searches need the Jobs stage: enable it first"))?;
        let runner = js.pipeline_runner(self.0.cfg.store.clone());
        self.enable_scheduler_with(clock, Arc::new(runner))
    }

    /// [`AppState::enable_scheduler`] with another runner (tests).
    pub fn enable_scheduler_with(&self, clock: Arc<dyn crate::scheduler::clock::Clock>, runner: Arc<dyn crate::scheduler::Runner>) -> anyhow::Result<()> {
        let s = crate::scheduler::Scheduler::new(self.0.cfg.store.clone(), clock, runner, self.retraining());
        self.0.scheduler.set(Arc::new(s)).map_err(|_| anyhow::anyhow!("scheduler already enabled"))
    }

    /// The scheduler, when enabled.
    pub fn scheduler(&self) -> Option<Arc<crate::scheduler::Scheduler>> {
        self.0.scheduler.get().cloned()
    }

    /// Turn on the Outreach + Inbox stages (contacts, email, replies).
    pub fn enable_outreach(&self, cfg: OutreachConfig) -> anyhow::Result<()> {
        let state = crate::outreach_api::OutreachState::open(cfg, self.0.cfg.store.clone())?;
        self.0.outreach.set(state).map_err(|_| anyhow::anyhow!("outreach already enabled"))
    }

    pub(crate) fn outreach(&self) -> Option<&crate::outreach_api::OutreachState> {
        self.0.outreach.get()
    }

    /// The recent mail log lines (raw Gmail errors, address and password redacted; newest last).
    pub fn mail_log(&self) -> Vec<String> {
        self.outreach().map(|o| o.mail_log()).unwrap_or_default()
    }

    /// The Gmail test connection's time budget (20 seconds; tests shorten it).
    pub fn set_mail_test_budget(&self, budget: std::time::Duration) {
        if let Some(o) = self.outreach() {
            o.set_test_budget(budget);
        }
    }

    /// Turn on the generators (cover letter, application answers, interview prep).
    pub fn enable_generate(&self, cfg: GenerateConfig) -> anyhow::Result<()> {
        let state = crate::generate_api::GenerateState::new(cfg);
        self.0.generate.set(state).map_err(|_| anyhow::anyhow!("generators already enabled"))
    }

    pub(crate) fn generate(&self) -> Option<&crate::generate_api::GenerateState> {
        self.0.generate.get()
    }

    /// Turn on export, delete everything and the backups they take (the audit log is always on).
    pub fn enable_privacy(&self, cfg: PrivacyConfig) -> anyhow::Result<()> {
        let state = crate::privacy_api::PrivacyState::new(cfg);
        self.0.privacy.set(state).map_err(|_| anyhow::anyhow!("privacy already enabled"))
    }

    pub(crate) fn privacy(&self) -> Option<&crate::privacy_api::PrivacyState> {
        self.0.privacy.get()
    }

    /// Turn on the user's links and resume import (`<data dir>/sources/`, made owner-only, with
    /// stale partial uploads swept).
    pub fn enable_sources(&self, cfg: SourcesConfig) -> anyhow::Result<()> {
        let state = crate::sources_api::SourcesState::open(cfg)?;
        self.0.sources.set(state).map_err(|_| anyhow::anyhow!("sources already enabled"))
    }

    pub(crate) fn sources(&self) -> Option<&crate::sources_api::SourcesState> {
        self.0.sources.get()
    }

    /// Turn on auto-apply (add-auto-apply): the browser factory is `ChromiumFactory` in production
    /// and `FakeFactory` in tests.
    pub fn enable_apply(&self, state: Arc<crate::apply::session::ApplyState>) -> anyhow::Result<()> {
        self.0.apply.set(state).map_err(|_| anyhow::anyhow!("auto-apply already enabled"))
    }

    pub(crate) fn apply(&self) -> Option<Arc<crate::apply::session::ApplyState>> {
        self.0.apply.get().cloned()
    }

    /// Turn on the auto-apply browser's detection and choice (desktop-first-run D6).
    pub fn enable_browsers(&self, picker: Arc<crate::apply::browser::BrowserPicker>) -> anyhow::Result<()> {
        self.0.browsers.set(picker).map_err(|_| anyhow::anyhow!("the browser picker is already enabled"))
    }

    pub(crate) fn browsers(&self) -> Option<Arc<crate::apply::browser::BrowserPicker>> {
        self.0.browsers.get().cloned()
    }

    /// Turn on `GET /api/system`, the diagnostics report for these folders.
    pub fn enable_system(&self, cfg: crate::core::system::SystemConfig) -> anyhow::Result<()> {
        self.0.system.set(cfg).map_err(|_| anyhow::anyhow!("the system report is already enabled"))
    }

    pub(crate) fn system(&self) -> Option<&crate::core::system::SystemConfig> {
        self.0.system.get()
    }

    /// Set the first-run setup status probes (browser detection, the PDF engine).
    pub fn enable_setup(&self, cfg: crate::api::setup_api::SetupConfig) -> anyhow::Result<()> {
        self.0.setup.set(cfg).map_err(|_| anyhow::anyhow!("the setup status is already configured"))
    }

    pub(crate) fn setup(&self) -> Option<&crate::api::setup_api::SetupConfig> {
        self.0.setup.get()
    }

    /// Turn on `POST /api/import` (restore a backup) and `POST /api/import/folder`.
    pub fn enable_restore(&self, cfg: crate::privacy_api::RestoreConfig) -> anyhow::Result<()> {
        self.0.restore.set(cfg).map_err(|_| anyhow::anyhow!("restore is already enabled"))
    }

    pub(crate) fn restore(&self) -> Option<&crate::privacy_api::RestoreConfig> {
        self.0.restore.get()
    }

    /// After a restore replaced the store's rows: reload what the server caches from them.
    pub(crate) fn reload_after_restore(&self) -> anyhow::Result<()> {
        *lock(&self.0.tracker) = Tracker::load(self.0.cfg.store.clone())?;
        if let Some(a) = self.account() {
            a.reload()?;
        }
        if let Some(o) = self.outreach() {
            o.reload()?;
        }
        if let Some(j) = self.jobsearch() {
            j.forget_last();
        }
        // The backup's AI choice, with the keys this computer has.
        self.0.ai.resolve(&self.0.cfg.store)
    }

    /// Require the session cookie for this token on every non-static route (before serving).
    pub fn require_session(&self, token: String) -> anyhow::Result<()> {
        anyhow::ensure!(token.len() >= 32, "the session token is too short");
        self.0.session.set(token).map_err(|_| anyhow::anyhow!("the session gate is already on"))
    }

    /// Let `code` open one session: the link carries it instead of the token, so a link seen in a
    /// terminal, a log, `ps` or the browser history is worth nothing once it was opened.
    pub(crate) fn add_link(&self, code: String) {
        let mut l = lock(&self.0.links);
        if l.len() >= MAX_LINKS {
            l.pop_front();
        }
        l.push_back(code);
    }

    /// Whether `code` is a link not opened yet; it is used up by this.
    fn take_link(&self, code: &str) -> bool {
        let mut l = lock(&self.0.links);
        let at = l.iter().position(|c| token_eq(code, c));
        at.is_some_and(|i| l.remove(i).is_some())
    }

    pub(crate) fn session_token(&self) -> Option<&str> {
        self.0.session.get().map(String::as_str)
    }

    /// Queued + running builds.
    pub(crate) fn builds_in_flight(&self) -> usize {
        self.0.active_builds.load(Ordering::SeqCst)
    }

    /// After the store was cleared: reload every stage's in-memory copy from it, so nothing
    /// deleted is still shown or written back, and the first-run gate applies again.
    pub(crate) fn reset_after_wipe(&self) -> anyhow::Result<()> {
        *lock(&self.0.tracker) = Tracker::load(self.0.cfg.store.clone())?;
        if let Some(a) = self.account() {
            a.forget();
        }
        if let Some(o) = self.outreach() {
            o.reload()?;
        }
        // The remembered provider and the stored API key go with everything else: pick again.
        self.0.ai.forget_after_wipe(&self.0.cfg.store)?;
        if let Some(j) = self.jobsearch() {
            j.forget_last();
        }
        Ok(())
    }

    /// The data directory's database.
    pub(crate) fn store(&self) -> &SharedStore {
        &self.0.cfg.store
    }

    /// The tracker, reloaded from the store first: another process on the same data directory
    /// (`resume mcp`) may have recorded or rebuilt applications. A failed reload keeps the
    /// cached list (and says so on stderr).
    pub(crate) fn tracker(&self) -> MutexGuard<'_, Tracker> {
        let mut t = lock(&self.0.tracker);
        if let Err(e) = t.refresh() {
            eprintln!("could not reload the applications from the store: {e:#}");
        }
        t
    }

    pub(crate) fn application(&self, id: &str) -> Option<Application> {
        self.tracker().get(id).cloned()
    }

    /// Where pasted and fetched JDs are kept (`jobs/`).
    pub(crate) fn out_dir(&self) -> &std::path::Path {
        &self.0.cfg.out_dir
    }

    pub(crate) fn jobs_dir(&self) -> &std::path::Path {
        &self.0.cfg.jobs_dir
    }

    pub(crate) fn pdf_path(&self, app_id: &str) -> ApiResult<PathBuf> {
        safe_pdf(self, app_id)
    }

    /// Every application's built PDF that is still on disk inside the output directory.
    pub(crate) fn built_pdfs(&self) -> Vec<(String, PathBuf)> {
        let ids: Vec<String> = lock(&self.0.tracker).list().iter().map(|a| a.id.clone()).collect();
        ids.into_iter().filter_map(|id| safe_pdf(self, &id).ok().map(|p| (id, p))).collect()
    }

    /// Move an application's status if `next(current)` says so (never errors the caller).
    pub(crate) fn advance_status(&self, app_id: &str, next: impl Fn(Status) -> Option<Status>) {
        let mut t = self.tracker();
        if let Some(cur) = t.get(app_id).map(|a| a.status) {
            if let Some(n) = next(cur) {
                let _ = t.set_status(app_id, n);
            }
        }
    }
}

/// Lock, recovering from poisoning: a panicked build must not take the whole app down.
pub(crate) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

// ------------------------------------------------------------------ errors

pub(crate) struct ApiError(pub(crate) StatusCode, pub(crate) String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(serde_json::json!({ "error": self.1 }))).into_response()
    }
}

pub(crate) fn bad(msg: impl Into<String>) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, msg.into())
}
pub(crate) fn not_found() -> ApiError {
    ApiError(StatusCode::NOT_FOUND, "not found".into())
}
pub(crate) fn internal(e: impl std::fmt::Display) -> ApiError {
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}

pub(crate) type ApiResult<T> = Result<T, ApiError>;

pub(crate) fn check_id(id: &str) -> ApiResult<()> {
    if valid_id(id) {
        Ok(())
    } else {
        Err(bad("invalid id"))
    }
}

// ------------------------------------------------------------------ router

/// missions-filter (D15): `POST /api/test/missions` is routed only when this is set (`main` sets it
/// for `RESUME_TEST_SEED=1`, like the fake inbox's `/api/test/inbox` with `RESUME_FAKE_MAIL=1`).
pub static TEST_SEED: AtomicBool = AtomicBool::new(false);

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/api/health", get(|| async { Json(serde_json::json!({ "ok": true })) }))
        .route("/api/analyze", post(analyze))
        .route("/api/runs", post(start_run).get(list_runs))
        .route("/api/batch", post(start_batch))
        .route("/api/batch/parse", post(parse_batch))
        .route("/api/runs/{id}", get(get_run))
        .route("/api/applications", get(list_apps))
        .route("/api/applications/{id}", get(get_app).patch(patch_app).delete(delete_app))
        .route("/api/applications/{id}/jd", get(get_app_jd))
        .route("/api/stats", get(stats))
        .route("/pdf/{id}", get(pdf_inline))
        .route("/download/{id}", get(download))
        .merge(crate::outreach_api::routes())
        .merge(crate::tracking_api::routes())
        .merge(crate::mission_mail_api::routes())
        .merge(crate::editor_api::routes())
        .merge(crate::api::ai_api::routes())
        // AI usage, models and the monthly cap (desktop-ai-provider 5-6).
        .merge(crate::api::ai_usage_api::routes())
        .merge(crate::build_options_api::routes())
        .merge(crate::jobsearch_api::routes())
        .merge(crate::jobfilters_api::routes())
        .merge(crate::jobsmore_api::routes())
        .merge(crate::feedback_api::routes())
        .merge(crate::scheduler_api::routes())
        .merge(crate::portals_api::routes())
        .merge(crate::api::fetch_fallback_api::routes())
        .merge(crate::companies_api::routes())
        .merge(crate::api::aggregators_api::routes())
        .merge(crate::preferences_api::routes())
        .merge(crate::account_api::routes())
        .merge(crate::generate_api::routes())
        .merge(crate::library_api::routes())
        .merge(crate::privacy_api::routes())
        .merge(crate::api::tools_api::routes())
        .merge(crate::api::system_api::routes())
        // First-run setup status (desktop-first-run D2).
        .merge(crate::api::setup_api::routes())
        // Pre-update backups, Diagnostics and the desktop bridge (desktop-shell-macos).
        .merge(crate::api::desktop_api::routes())
        // Third-party notices at /licenses and GET /api/about (desktop-oss-release 6.2).
        .merge(crate::api::licenses_api::routes())
        .merge(crate::tutorials_api::routes())
        .merge(crate::apply_api::routes())
        // Its upload route sets its own (larger) body limit; every other route keeps MAX_BODY.
        .merge(crate::sources_api::routes())
        .merge(crate::assistant_api::routes());
    let api = if TEST_SEED.load(Ordering::SeqCst) { api.route("/api/test/missions", post(seed_missions)) } else { api };
    let api = if state.session_token().is_some() { api.route("/__session", get(session_exchange)) } else { api };
    api
        // The HUD (frontend/dist) at `/`, last: its catch-all only sees paths no API route matched.
        .merge(crate::ui::routes())
        .layer(DefaultBodyLimit::max(MAX_BODY))
        .layer(middleware::from_fn_with_state(state.clone(), crate::account_api::gate))
        // Before the gate and every handler: a tutorial (sandbox) request never writes for real.
        .layer(middleware::from_fn(crate::tutorials_api::refuse_in_tutorial))
        // Outermost: the Host check, then the session cookie (when the gate is on), then the
        // cross-site checks, before every handler (desktop-security-hardening D1).
        .layer(middleware::from_fn_with_state(state.clone(), guard))
        .with_state(state)
}

#[derive(Deserialize)]
struct SeedMission {
    id: String,
    job: String,
    #[serde(default)]
    company: Option<String>,
    #[serde(default)]
    title: Option<String>,
    status: String,
    match_pct: f64,
    age_days: u64,
}

#[derive(Deserialize)]
struct SeedReq {
    from: String,
    missions: Vec<SeedMission>,
}

/// Test only (`RESUME_TEST_SEED=1`): copy one built mission into the given FICTIONAL ones, each
/// built and moved to its stage `age_days` ago, with the template's PDF. All or nothing.
async fn seed_missions(State(st): State<AppState>, Json(req): Json<SeedReq>) -> ApiResult<Json<serde_json::Value>> {
    if req.missions.len() > 500 {
        return Err(bad("at most 500 missions at a time"));
    }
    let tpl = st.application(&req.from).ok_or_else(|| bad("no such template mission"))?;
    let now = now_ms();
    let mut out = Vec::with_capacity(req.missions.len());
    for m in &req.missions {
        if !valid_id(&m.id) {
            return Err(bad(format!("invalid id {:?}", m.id)));
        }
        let status: Status = m.status.parse().map_err(|_| bad(format!("unknown status {:?}", m.status)))?;
        let at = now.saturating_sub(m.age_days.min(36_500) * 86_400_000);
        let mut a = tpl.clone();
        a.id.clone_from(&m.id);
        a.slug.clone_from(&m.id);
        a.job.clone_from(&m.job);
        a.status = status;
        a.notes = String::new();
        (a.created_ms, a.updated_ms, a.builds, a.downloads, a.last_download_ms) = (at, at, 1, 0, None);
        a.report.match_pct = m.match_pct;
        a.report.source = Some(engine::Source { url: String::new(), strategy: "test".into(), title: m.title.clone(), company: m.company.clone(), quality: 1.0, checks: vec![] });
        a.events = vec![crate::tracker::Event { at_ms: at, kind: "built".into(), detail: format!("{:.1}% match", m.match_pct) }];
        // Its own company is derived from its own listing and name, not the template's.
        (a.company, a.company_by, a.company_ai) = (None, None, false);
        if status != Status::Generated {
            a.events.push(crate::tracker::Event { at_ms: at, kind: "status".into(), detail: format!("generated -> {}", status.as_str()) });
        }
        out.push(a);
    }
    st.store()
        .with(|s| {
            for a in &out {
                s.applications().upsert(a)?;
            }
            Ok(())
        })
        .map_err(internal)?;
    Ok(Json(serde_json::json!({ "added": out.len() })))
}

/// After each index refresh, the saved searches run against the fresh index (job-index D9).
pub fn wire_index_refresh(state: &AppState, refresher: &Arc<crate::scheduler::index::IndexRefresher>) {
    let Some(sched) = state.scheduler() else { return };
    let Ok(handle) = tokio::runtime::Handle::try_current() else { return };
    refresher.set_after(Arc::new(move |_run| {
        let sched = sched.clone();
        // The refresh thread is not a runtime thread: wait for the runs here.
        handle.block_on(async move {
            sched.run_after_refresh().await;
        });
    }));
}

/// Bind to loopback and serve until the process exits. `on_bound` gets the bound address once the
/// socket is listening (port 0 picks a free port), so "online" is only announced when it is true.
pub async fn serve(state: AppState, port: u16, on_bound: impl FnOnce(std::net::SocketAddr)) -> anyhow::Result<()> {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    on_bound(listener.local_addr()?);
    let _background = spawn_background(&state, crate::scheduler::enabled_by_env());
    serve_on(listener, state, std::future::pending()).await
}

/// Serve on a bound listener until `shutdown` resolves, then stop accepting and let in-flight
/// requests finish (desktop-shell-macos D5). Long-lived streams (SSE) end with the runtime.
pub async fn serve_on(
    listener: tokio::net::TcpListener,
    state: AppState,
    shutdown: impl std::future::Future<Output = ()> + Send + 'static,
) -> anyhow::Result<()> {
    axum::serve(listener, router(state)).with_graceful_shutdown(shutdown).await?;
    Ok(())
}

/// The background pollers: the inbox and application-email checks while Gmail is connected, the
/// saved searches and nightly retrain, and the job index refresh. `scheduler` false is
/// `RESUME_SCHEDULER=off` (Check now / Run now only). Returns their handles so a shutdown can stop
/// them.
pub fn spawn_background(state: &AppState, scheduler: bool) -> Vec<tokio::task::JoinHandle<()>> {
    let mut handles = vec![];
    // Background inbox polling while Gmail is connected (unchanged: same interval, same check).
    if let Some(every) = state.outreach().and_then(|o| o.cfg.poll_every) {
        let st = state.clone();
        handles.push(crate::scheduler::inbox::spawn_poller(every, move || {
            let st = st.clone();
            async move {
                let _ = crate::outreach_api::check_inbox_if_connected(&st).await;
            }
        }));
        // Application emails (track-applications-from-gmail D1): a one-minute tick that runs a
        // check when the switch is on and its interval has passed (it shares the inbox lock).
        // Like the saved searches, RESUME_SCHEDULER=off leaves only Check now.
        if scheduler {
            let st = state.clone();
            handles.push(crate::scheduler::inbox::spawn_poller(crate::tracking_api::TICK, move || {
                let st = st.clone();
                async move { crate::tracking_api::tick(&st).await }
            }));
        } else {
            eprintln!("{}=off: application emails are checked only with Check now", crate::scheduler::ENV_SWITCH);
        }
    }
    // Saved searches and the nightly retrain: one background task, unless RESUME_SCHEDULER=off.
    if let Some(s) = state.scheduler() {
        if scheduler {
            handles.push(s.spawn(crate::scheduler::TICK));
        } else {
            eprintln!("{}=off: saved searches run only with Run now; no nightly retrain", crate::scheduler::ENV_SWITCH);
        }
    }
    // The job index's background refresh (job-index D6), under the same switch.
    if let Some(c) = state.companies() {
        wire_index_refresh(state, c.refresher());
        if scheduler {
            handles.push(c.refresher().clone().spawn(crate::scheduler::TICK));
        } else {
            eprintln!("{}=off: the job index refreshes only with Refresh now", crate::scheduler::ENV_SWITCH);
        }
    }
    handles
}

/// The session cookie's name (desktop-security-hardening D1).
pub const SESSION_COOKIE: &str = "bm_session";

/// Links that can wait to be opened at once; a newer one drops the oldest.
const MAX_LINKS: usize = 8;

/// "This window's session ended" page: a wrong or used `/__session` link.
const SESSION_ENDED: &str = "<!doctype html><html lang=en><meta charset=utf-8><title>Session ended</title>\
<main style=\"font:16px system-ui;margin:4rem auto;max-width:32rem\"><h1>This window's session ended</h1>\
<p>Reopen Bullmastiff to continue. Each link to it works once.</p></main>";

/// The session-ended page's own policy: its inline style only, nothing else.
const SESSION_ENDED_CSP: &str = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/// At most 10 `/__session` tries a second, across the process (design D1).
fn session_try_allowed() -> bool {
    static TRIES: Mutex<(u64, u32)> = Mutex::new((0, 0));
    let sec = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let mut t = TRIES.lock().unwrap_or_else(|e| e.into_inner());
    if t.0 != sec {
        *t = (sec, 0);
    }
    t.1 += 1;
    t.1 <= 10
}

/// `GET /__session?t=<code>`: an unopened link's code sets the HttpOnly session cookie, once, and
/// redirects to the HUD; anything else is a 401 with no cookie. A browser that already has the
/// cookie is only redirected (a reload, a bookmark) and uses nothing up. The token itself is
/// accepted too: whoever holds it could set the cookie anyway (the E2E harness picks its own).
async fn session_exchange(State(st): State<AppState>, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> Response {
    let Some(expected) = st.session_token() else { return StatusCode::NOT_FOUND.into_response() };
    if !session_try_allowed() {
        return ApiError(StatusCode::TOO_MANY_REQUESTS, "too many tries; wait a second".into()).into_response();
    }
    let given = q.get("t").map(String::as_str).unwrap_or("");
    let signed_in = session_cookie(&headers).is_some_and(|c| token_eq(c, expected));
    if !signed_in && !token_eq(given, expected) && !st.take_link(given) {
        let csp = (header::CONTENT_SECURITY_POLICY, SESSION_ENDED_CSP);
        return (StatusCode::UNAUTHORIZED, [(header::CONTENT_TYPE, "text/html; charset=utf-8"), csp], SESSION_ENDED).into_response();
    }
    let cookie = format!("{SESSION_COOKIE}={expected}; HttpOnly; SameSite=Strict; Path=/");
    let mut res = (StatusCode::SEE_OTHER, [(header::LOCATION, "/")]).into_response();
    if let Ok(v) = HeaderValue::from_str(&cookie) {
        res.headers_mut().insert(header::SET_COOKIE, v);
    }
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

/// Constant-time comparison of two tokens.
fn token_eq(given: &str, expected: &str) -> bool {
    use subtle::ConstantTimeEq;
    given.len() == expected.len() && bool::from(given.as_bytes().ct_eq(expected.as_bytes()))
}

/// The session cookie's value, if the request carries one.
fn session_cookie(h: &HeaderMap) -> Option<&str> {
    h.get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|c| c.trim().strip_prefix(SESSION_COOKIE)?.strip_prefix('='))
}

/// With the session gate on, every route except `/__session` and the embedded UI files needs the
/// cookie: the 401 when it is missing or wrong (`resume serve` and the desktop app always turn it on).
fn session_refused(st: &AppState, req: &Request) -> Option<Response> {
    let expected = st.session_token()?;
    let path = req.uri().path();
    let open = path == "/__session" || (matches!(*req.method(), Method::GET | Method::HEAD) && crate::ui::is_static(path));
    if open || session_cookie(req.headers()).is_some_and(|c| token_eq(c, expected)) {
        return None;
    }
    Some(ApiError(StatusCode::UNAUTHORIZED, "This window's session ended. Reopen Bullmastiff.".into()).into_response())
}

fn is_local_host(host: &str) -> bool {
    let name = if let Some(rest) = host.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else {
        host.split(':').next().unwrap_or("")
    };
    matches!(name, "127.0.0.1" | "localhost" | "::1")
}

/// The policy for every response that sets none itself (API, PDF, download, letters; D7). The HUD
/// page and the tutorial PDF frame keep their own from `ui.rs`.
pub const API_CSP: &str = "default-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";

/// DNS-rebinding and CSRF protection, plus baseline security headers.
async fn guard(st: State<AppState>, req: Request, next: Next) -> Response {
    let mut res = guarded(st, req, next).await;
    let hs = res.headers_mut();
    hs.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    hs.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    hs.insert("x-frame-options", HeaderValue::from_static("SAMEORIGIN"));
    if !hs.contains_key(header::CONTENT_SECURITY_POLICY) {
        hs.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(API_CSP));
    }
    res
}

/// Refusals in order: a foreign Host 403, then no session cookie 401, then cross-site 403.
async fn guarded(State(st): State<AppState>, req: Request, next: Next) -> Response {
    let h = req.headers();
    let host_ok = h.get(header::HOST).and_then(|v| v.to_str().ok()).is_some_and(is_local_host);
    if !host_ok {
        return ApiError(StatusCode::FORBIDDEN, "forbidden host".into()).into_response();
    }
    if let Some(refused) = session_refused(&st, &req) {
        return refused;
    }
    let unsafe_method = !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS);
    // GETs with side effects: a download is counted, a document PDF is rendered with LaTeX.
    let path = req.uri().path();
    let acting_get = path.starts_with("/download/") || path.starts_with("/pdf/doc/");
    if unsafe_method || acting_get {
        // Browsers send this on every request: only our own page (or direct navigation) may act.
        if let Some(site) = h.get("sec-fetch-site").and_then(|v| v.to_str().ok()) {
            if !matches!(site, "same-origin" | "none") {
                return ApiError(StatusCode::FORBIDDEN, "cross-site request".into()).into_response();
            }
        }
        if let Some(origin) = h.get(header::ORIGIN) {
            let host = h.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
            // Exact match, port included: a page on localhost:3000 is not us.
            if origin.to_str().ok() != Some(format!("http://{host}").as_str()) {
                return ApiError(StatusCode::FORBIDDEN, "cross-origin request".into()).into_response();
            }
        }
    }
    next.run(req).await
}

/// Run a tracker operation on the blocking pool (it writes to the database, which fsyncs).
async fn tracker_op<T: Send + 'static>(
    st: &AppState,
    f: impl FnOnce(&mut Tracker) -> ApiResult<T> + Send + 'static,
) -> ApiResult<T> {
    let st = st.clone();
    tokio::task::spawn_blocking(move || f(&mut st.tracker())).await.map_err(internal)?
}

// ------------------------------------------------------------------ analyze

#[derive(Deserialize)]
struct AnalyzeReq {
    jd: String,
}

async fn analyze(State(st): State<AppState>, Json(req): Json<AnalyzeReq>) -> ApiResult<Json<Report>> {
    if req.jd.trim().is_empty() {
        return Err(bad("job description is empty"));
    }
    let analyzer = st.0.cfg.analyzer.clone();
    let report = tokio::task::spawn_blocking(move || analyzer(&req.jd)).await.map_err(internal)?.map_err(internal)?;
    Ok(Json(report))
}

// ------------------------------------------------------------------ runs

#[derive(Deserialize)]
pub(crate) struct RunReq {
    /// Pasted job description (optional when `url` is given).
    #[serde(default)]
    pub(crate) jd: String,
    /// Job name for the file; derived from the listing when omitted for link runs.
    #[serde(default)]
    pub(crate) job: String,
    /// Job listing link to fetch.
    #[serde(default)]
    pub(crate) url: Option<String>,
    #[serde(default)]
    pub(crate) headline: Option<String>,
    #[serde(default)]
    pub(crate) max_pages: Option<u32>,
    /// Listing link for a pasted JD that came from the Jobs stage (recorded, not fetched).
    #[serde(default)]
    pub(crate) source_url: Option<String>,
    #[serde(default)]
    pub(crate) source_title: Option<String>,
    #[serde(default)]
    pub(crate) source_company: Option<String>,
    /// A description of the resume to build, used instead of a job description.
    #[serde(default)]
    pub(crate) brief: Option<String>,
    /// Rebuilds keep the listing source of the original build (internal only).
    #[serde(skip)]
    pub(crate) carry_source: Option<engine::Source>,
    /// This build's own options (add-resume-build-options), over the Resume defaults. Options
    /// given with a new build become that resume's own; a rebuild passes the resume's own.
    #[serde(default)]
    pub(crate) options: Option<crate::build_options::BuildOptions>,
    /// A rebuild of this mission (internal only, mission-rename D2): it builds under the mission's
    /// stable key, so a renamed mission keeps its id and files and its current name.
    #[serde(skip)]
    pub(crate) rebuild_of: Option<String>,
}

/// Holds one build slot, plus the per-job lock once the job name is known. Released however the run ends.
struct BusyGuard {
    st: AppState,
    slug: Option<String>,
}
impl Drop for BusyGuard {
    fn drop(&mut self) {
        if let Some(s) = &self.slug {
            lock(&self.st.0.busy).remove(s);
        }
        self.st.0.active_builds.fetch_sub(1, Ordering::SeqCst);
    }
}

fn job_slug(job: &str) -> Result<String, String> {
    if job.is_empty() || job.chars().count() > MAX_JOB_LEN {
        return Err(format!("job name must be 1-{MAX_JOB_LEN} characters"));
    }
    let slug = engine::slugify(job);
    if slug.is_empty() || !valid_id(&slug.to_ascii_lowercase()) {
        return Err("job name needs letters or digits".into());
    }
    Ok(slug)
}

async fn start_run(State(st): State<AppState>, Json(req): Json<RunReq>) -> ApiResult<(StatusCode, Json<serde_json::Value>)> {
    let id = enqueue_run(&st, req)?;
    Ok((StatusCode::ACCEPTED, Json(serde_json::json!({ "run_id": id }))))
}

#[derive(Deserialize)]
struct ParseReq {
    text: String,
}

async fn parse_batch(Json(req): Json<ParseReq>) -> Json<crate::batch::ParsedLinks> {
    Json(crate::batch::parse_links(&req.text))
}

#[derive(Deserialize)]
struct BatchReq {
    urls: Vec<String>,
    #[serde(default)]
    headline: Option<String>,
    #[serde(default)]
    max_pages: Option<u32>,
    #[serde(default)]
    options: Option<crate::build_options::BuildOptions>,
}

/// Queue many links at once. Each is validated and queued independently, so one bad link
/// (or a full queue) never sinks the rest; the response says what happened to every URL.
async fn start_batch(State(st): State<AppState>, Json(req): Json<BatchReq>) -> ApiResult<Json<serde_json::Value>> {
    if req.urls.is_empty() || req.urls.len() > crate::batch::MAX_BATCH_LINKS {
        return Err(bad(format!("send 1-{} links", crate::batch::MAX_BATCH_LINKS)));
    }
    let (mut queued, mut rejected) = (vec![], vec![]);
    for url in req.urls {
        let run = RunReq {
            jd: String::new(),
            job: String::new(),
            url: Some(url.clone()),
            headline: req.headline.clone(),
            max_pages: req.max_pages,
            brief: None,
            source_url: None,
            source_title: None,
            source_company: None,
            carry_source: None,
            options: req.options.clone(),
            rebuild_of: None,
        };
        match enqueue_run(&st, run) {
            Ok(id) => queued.push(serde_json::json!({ "url": url, "run_id": id })),
            Err(ApiError(_, msg)) => rejected.push(serde_json::json!({ "url": url, "error": msg })),
        }
    }
    Ok(Json(serde_json::json!({ "queued": queued, "rejected": rejected })))
}

/// Validate a run request and queue it. Returns the run id.
pub(crate) fn enqueue_run(st: &AppState, mut req: RunReq) -> ApiResult<String> {
    let url = req.url.as_deref().map(str::trim).filter(|u| !u.is_empty()).map(str::to_string);
    let from_brief = req.brief.is_some();
    if from_brief && req.source_url.as_deref().is_some_and(|u| !u.trim().is_empty()) {
        return Err(bad("a brief has no job listing; drop source_url"));
    }
    if let Some(brief) = req.brief.take() {
        if url.is_some() || !req.jd.trim().is_empty() {
            return Err(bad("give either a brief or a job description, not both"));
        }
        if req.job.trim().is_empty() {
            return Err(bad("name this resume (the job name goes into the file name)"));
        }
        let t = brief.trim();
        if t.is_empty() {
            return Err(bad("describe the resume you want (skills, technologies or the kind of role to emphasize)"));
        }
        if t.chars().count() > 5000 {
            return Err(bad("keep the brief under 5000 characters"));
        }
        let analysis = (st.0.cfg.analyzer)(t).map_err(internal)?;
        if analysis.total_terms == 0 {
            return Err(bad(engine::BRIEF_NO_KEYWORDS));
        }
        req.jd = t.to_string();
    }
    // jd-cleaning: a pasted JD (not a brief, not a rebuild's stored JD) is cleaned before it is
    // analysed and saved; unnamed, it is named "<Company> <Title>" from its metadata.
    let mut jd_intake: Option<crate::jobs::clean::Intake> = None;
    if url.is_none() && !from_brief && req.rebuild_of.is_none() && !req.jd.trim().is_empty() {
        let hints = [req.source_url.as_deref().unwrap_or(""), req.job.as_str()];
        let i = crate::jobs::clean::intake_hinted(&req.jd, req.source_title.as_deref(), req.source_company.as_deref(), &hints);
        req.jd = i.cleaned.text.clone();
        if req.job.trim().is_empty() {
            if let Some(n) = crate::jobs::clean::default_name(&i.meta) {
                req.job = n.chars().take(MAX_JOB_LEN).collect::<String>().trim().to_string();
            }
        }
        jd_intake = Some(i);
    }
    if url.is_none() && req.carry_source.is_none() {
        if let Some(su) = req.source_url.as_deref().map(str::trim).filter(|u| !u.is_empty()) {
            let ok = url::Url::parse(su).is_ok_and(|p| matches!(p.scheme(), "http" | "https")) && su.len() <= 2000;
            if !ok {
                return Err(bad("source_url must be an http(s) link"));
            }
            req.carry_source = Some(engine::Source {
                url: su.to_string(),
                strategy: "job-search".into(),
                title: req.source_title.as_deref().map(|t| t.trim().chars().take(200).collect::<String>()).filter(|t| !t.is_empty() && t != "Open roles"),
                company: req.source_company.as_deref().map(|t| t.trim().chars().take(120).collect::<String>()).filter(|t| !t.is_empty()),
                quality: 0.0,
                checks: vec![],
            });
            // Like link runs: a different listing that derives the same name gets its own resume.
            let base = req.job.trim().to_string();
            if !base.is_empty() {
                let busy = lock(&st.0.busy);
                let tracker = st.tracker();
                let owner = |name: &str| -> Option<Option<String>> {
                    let k = engine::slugify(name).to_ascii_lowercase();
                    if let Some(building) = busy.get(&k) {
                        return Some(Some(building.clone()));
                    }
                    tracker.get(&k).map(|a| a.report.source.as_ref().map(|s| s.url.clone()))
                };
                req.job = crate::batch::unique_name(&base, su, &owner);
            }
        }
    }
    if let Some(u) = &url {
        let parsed = url::Url::parse(u).map_err(|_| bad("not a valid link"))?;
        if u.len() > 2000 || !matches!(parsed.scheme(), "http" | "https") {
            return Err(bad("only http(s) job links are supported"));
        }
    } else if req.jd.trim().is_empty() {
        return Err(bad("paste a job description or a job link"));
    }
    let job = req.job.trim().to_string();
    // A rebuild keeps the mission's key (its first build's slug), whatever it is called now.
    let keep_slug = match req.rebuild_of.as_deref() {
        Some(id) => Some(st.application(id).ok_or_else(not_found)?.key().to_string()),
        None => None,
    };
    let known_slug = match &keep_slug {
        // The key is already a valid id; the (renamable) name only needs to be there.
        Some(k) => {
            if job.is_empty() {
                return Err(bad("this resume has no name; rename it first"));
            }
            Some(engine::slugify(k))
        }
        None if url.is_none() || !job.is_empty() => Some(job_slug(&job).map_err(bad)?),
        None => None,
    };
    let headline = req.headline.map(|h| h.trim().to_string()).filter(|h| !h.is_empty());
    if headline.as_ref().is_some_and(|h| h.chars().count() > 200) {
        return Err(bad("headline too long"));
    }
    if req.max_pages.is_some_and(|p| !(1..=3).contains(&p)) {
        return Err(bad("max_pages must be 1-3"));
    }
    // This build's own options: what was given, with an explicit page limit folded in. They are
    // checked against the profile now and become the resume's own once it is built.
    let mut own = crate::build_options_api::check(st, req.options.take().unwrap_or_default())?;
    if let Some(n) = req.max_pages {
        own.pages = Some(crate::build_options::Pages::Limit(n));
    }
    // Case-insensitive: "Acme" and "acme" share an id, and macOS shares their files.
    let key = known_slug.as_ref().map(|s| s.to_ascii_lowercase());
    // A build of a resume that already exists (a rebuild, an edit that rebuilds, the same job again)
    // names it from the start, so the HUD tells which resume is building by id, not by job title.
    let existing = key.as_ref().filter(|k| st.tracker().get(k).is_some()).cloned();
    // mission-rename: a new build never takes over a renamed mission whose files its name maps to,
    // and never makes a second mission with another one's name.
    if keep_slug.is_none() && !job.is_empty() {
        let t = st.tracker();
        if let Some(a) = existing.as_ref().and_then(|k| t.get(k)).filter(|a| a.job.trim().to_lowercase() != job.to_lowercase()) {
            return Err(ApiError(StatusCode::CONFLICT, format!("{job} is the old name of {:?}; rebuild that mission or pick another name", a.job)));
        }
        if t.name_taken(key.as_deref().unwrap_or_default(), &job) {
            return Err(ApiError(StatusCode::CONFLICT, format!("another mission is already called {job}; rebuild it or pick another name")));
        }
    }
    {
        let mut busy = lock(&st.0.busy);
        if key.as_ref().is_some_and(|k| busy.contains_key(k)) {
            return Err(ApiError(StatusCode::CONFLICT, format!("{job} is already building")));
        }
        if st.0.active_builds.load(Ordering::SeqCst) >= MAX_IN_FLIGHT {
            return Err(ApiError(StatusCode::TOO_MANY_REQUESTS, format!("the queue is full ({MAX_IN_FLIGHT} builds); try again shortly")));
        }
        if let Some(k) = &key {
            busy.insert(k.clone(), url.clone().or_else(|| req.carry_source.as_ref().map(|s| s.url.clone())).unwrap_or_default());
        }
        st.0.active_builds.fetch_add(1, Ordering::SeqCst);
    }
    let mut guard = BusyGuard { st: st.clone(), slug: key };

    let id = format!("run-{}-{}", now_ms(), st.0.counter.fetch_add(1, Ordering::SeqCst));
    let label = if job.is_empty() { url.clone().unwrap_or_default() } else { job.clone() };
    {
        let mut runs = lock(&st.0.runs);
        if runs.len() >= MAX_RUNS_KEPT {
            // Forget the oldest finished run.
            if let Some(old) =
                runs.values().filter(|r| matches!(r.status, "done" | "failed")).min_by_key(|r| r.started_ms).map(|r| r.id.clone())
            {
                runs.remove(&old);
            }
        }
        runs.insert(
            id.clone(),
            Run {
                id: id.clone(),
                job: label.clone(),
                status: "queued",
                log: vec![format!("Mission accepted: {label}"), "Queued; waiting for a build slot ...".into()],
                app_id: existing,
                error: None,
                started_ms: now_ms(),
                running_ms: None,
                finished_ms: None,
                position: None,
            },
        );
    }

    let st2 = st.clone();
    let run_id = id.clone();
    let pasted_jd = req.jd;
    let carry_source = req.carry_source;
    let rebuild_of = req.rebuild_of;
    let known_key = keep_slug.as_deref().map(engine::slugify);
    let slots = st.0.slots.clone();
    tokio::spawn(async move {
    // Wait for one of the PARALLEL_BUILDS slots; the permit is held until the build finishes.
    let Ok(permit) = slots.acquire_owned().await else { return };
    if let Some(r) = lock(&st2.0.runs).get_mut(&run_id) {
        r.status = "running";
        r.running_ms = Some(now_ms());
        r.log.push("Build slot acquired.".into());
    }
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let push = |line: String| {
            if let Some(r) = lock(&st2.0.runs).get_mut(&run_id) {
                r.log.push(line);
            }
        };
        let mut pending: Option<PathBuf> = None;
        let result = catch_unwind(AssertUnwindSafe(|| -> anyhow::Result<String> {
            // ---- Stage 1: get the JD (fetch + extraction eval for links).
            let (jd, job, source) = match &url {
                Some(u) => {
                    push(format!("Fetching job link: {u}"));
                    let fetcher = st2.0.cfg.fetcher.clone();
                    let (mut posting, q) = fetcher(u, &mut |l| push(l))?;
                    let i = crate::jobs::clean::polish_posting(&mut posting);
                    if i.changed() {
                        push(format!("Cleaned the JD: {} line{} removed (page chrome, repeats, location block)", i.cleaned.removed.len(), if i.cleaned.removed.len() == 1 { "" } else { "s" }));
                    }
                    jd_intake = Some(i);
                    push(format!(
                        "Extraction accepted: {} via {} (quality {:.2})",
                        posting.title.as_deref().unwrap_or("untitled"),
                        posting.strategy.as_str(),
                        q.score
                    ));
                    let job = if guard.slug.is_none() {
                        // Pick a name and reserve it atomically, so parallel links that derive the
                        // same name (or builds still in flight) never collide.
                        let mut busy = lock(&st2.0.busy);
                        let derived = if job.is_empty() {
                            // "<role> · <company>" when both are known (jd-title-headline D6).
                            crate::jobs::clean::role_company_name(posting.title.as_deref(), posting.company.as_deref())
                                .unwrap_or_else(|| crate::fetch::job_name(&posting))
                        } else {
                            job.clone()
                        };
                        let job = if job.is_empty() {
                            let tracker = st2.tracker();
                            let owner = |name: &str| -> Option<Option<String>> {
                                let k = engine::slugify(name).to_ascii_lowercase();
                                if let Some(building) = busy.get(&k) {
                                    return Some(Some(building.clone()));
                                }
                                tracker.get(&k).map(|a| a.report.source.as_ref().map(|s| s.url.clone()))
                            };
                            crate::batch::unique_name(&derived, u, &owner)
                        } else {
                            derived
                        };
                        let k = job_slug(&job).map_err(|e| anyhow::anyhow!(e))?.to_ascii_lowercase();
                        if busy.contains_key(&k) {
                            anyhow::bail!("{job} is already building");
                        }
                        busy.insert(k.clone(), u.clone());
                        guard.slug = Some(k);
                        job
                    } else {
                        job.clone()
                    };
                    job_slug(&job).map_err(|e| anyhow::anyhow!(e))?;
                    if let Some(r) = lock(&st2.0.runs).get_mut(&run_id) {
                        r.job = job.clone();
                    }
                    let source = engine::Source {
                        url: u.clone(),
                        strategy: posting.strategy.as_str().into(),
                        title: posting.title.clone(),
                        company: posting.company.clone(),
                        quality: q.score,
                        checks: q.checks.clone(),
                    };
                    (posting.text, job, Some(source))
                }
                None => (pasted_jd.clone(), job.clone(), carry_source.clone()),
            };
            let slug = known_key.clone().unwrap_or_else(|| engine::slugify(&job));

            // ---- Stage 2: build. The JD is promoted to jobs/<slug>.txt only on success.
            let jd_file = st2.0.cfg.jobs_dir.join(format!("{slug}.txt"));
            let jd_pending = st2.0.cfg.jobs_dir.join(format!(".{slug}.{run_id}.pending"));
            std::fs::create_dir_all(&st2.0.cfg.jobs_dir)?;
            std::fs::write(&jd_pending, &jd)?;
            pending = Some(jd_pending.clone());
            // The resume's own options over the Resume defaults as they are now; the inputs hash is
            // taken before the build reads the profile (a later edit leaves the resume stale).
            let build = own.over(&crate::build_options_api::defaults(&st2));
            let inputs_hash = crate::build_options_api::current_hash(&st2, &build);
            // The mission's role for the headline (jd-title-headline D1/D3): the user's or Claude's,
            // else the role of this listing and JD.
            let role = {
                let t = st2.tracker();
                let app = rebuild_of.as_deref().and_then(|id| t.get(id)).or_else(|| t.get(&slug.to_ascii_lowercase()));
                crate::tracker::build_role(app, &job, source.as_ref(), &jd, from_brief)
            };
            let mut opts = TailorOpts { job: job.clone(), headline: headline.clone(), max_pages: None, engine: Default::default(), build, key: known_key.clone(), role, summary_text: None };
            // Claude's guarded polish of the swapped summary (summary-follows-title D3), reused from
            // the mission's last report when its key matches; any failure leaves the swap.
            let cached = {
                let t = st2.tracker();
                let app = rebuild_of.as_deref().and_then(|id| t.get(id)).or_else(|| t.get(&slug.to_ascii_lowercase()));
                app.and_then(|a| a.report.summary_fit.clone())
            };
            let editor_paths = st2.editor().map(|e| e.paths().clone());
            let fit = crate::ai::summary_fit::for_build(st2.ai_provider(), editor_paths.as_ref(), &jd, &opts, cached.as_ref(), &mut |l| push(l));
            opts.summary_text = fit.cache.clone();
            let builder = st2.0.cfg.builder.clone();
            let mut out = builder(&jd, &opts, &mut |l| push(l))?;
            out.report.inputs_hash = inputs_hash;
            // The engine records the polish only when it printed it (its key still matched, it
            // passed the checks again and its summary won); a refusal is kept only when the
            // printed summary is the one the polish was for.
            if out.report.summary_polish_target {
                out.report.summary_fit_refused = fit.refused;
            }
            // The page limit this resume asked for itself (not the defaults'), as before.
            out.report.max_pages = match own.pages {
                Some(crate::build_options::Pages::Limit(n)) => Some(n),
                _ => None,
            };
            if source.is_some() || from_brief {
                out.report.source = source;
                out.report.from_brief = from_brief;
                let _ = std::fs::write(&out.report_txt, out.report.to_text());
            }
            std::fs::rename(&jd_pending, &jd_file)?;
            if let Some(i) = &jd_intake {
                // The original beside the cleaned JD; losing it never fails the build.
                if let Err(e) = crate::jobs::clean::save_original(&jd_file, i) {
                    push(format!("Could not keep the original JD: {e}"));
                }
            }
            let app_id = {
                let mut t = st2.tracker();
                // A rebuild keeps the name the mission has when it finishes (renamed meanwhile or not).
                let job = match &rebuild_of {
                    Some(id) => t.get(id).map(|a| a.job.clone()).unwrap_or(job),
                    None => job,
                };
                t.record_build(BuildRecord { job, slug, jd_file, pdf: out.pdf, tex: out.tex, report: out.report })?
            };
            if !own.is_empty() {
                crate::build_options_api::save_resume_options(&st2, &app_id, &own)?;
            }
            Ok(app_id)
        }))
        .unwrap_or_else(|_| Err(anyhow::anyhow!("build crashed")));
        if let Some(p) = pending {
            let _ = std::fs::remove_file(p);
        }
        // Free the job before reporting "done", so an immediate rebuild never sees a stale lock.
        drop(guard);
        let mut runs = lock(&st2.0.runs);
        if let Some(r) = runs.get_mut(&run_id) {
            r.finished_ms = Some(now_ms());
            match result {
                Ok(app_id) => {
                    r.status = "done";
                    r.log.push("Mission complete.".into());
                    r.app_id = Some(app_id);
                }
                Err(e) => {
                    r.status = "failed";
                    r.log.push(format!("FAILED: {e:#}"));
                    r.error = Some(format!("{e:#}"));
                }
            }
        }
    });
    });
    Ok(id)
}

/// Snapshot of all runs with queue positions filled in, newest first.
fn runs_snapshot(st: &AppState) -> Vec<Run> {
    let mut v: Vec<Run> = lock(&st.0.runs).values().cloned().collect();
    let mut queued: Vec<&mut Run> = v.iter_mut().filter(|r| r.status == "queued").collect();
    queued.sort_by(|a, b| a.started_ms.cmp(&b.started_ms).then(a.id.cmp(&b.id)));
    for (i, r) in queued.into_iter().enumerate() {
        r.position = Some(i + 1);
    }
    v.sort_by(|a, b| b.started_ms.cmp(&a.started_ms).then(b.id.cmp(&a.id)));
    v
}

async fn get_run(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Run>> {
    check_id(&id)?;
    runs_snapshot(&st).into_iter().find(|r| r.id == id).map(Json).ok_or_else(not_found)
}

async fn list_runs(State(st): State<AppState>) -> Json<Vec<Run>> {
    Json(runs_snapshot(&st))
}

// ------------------------------------------------------------------ applications

async fn list_apps(State(st): State<AppState>) -> Json<Vec<Application>> {
    Json(st.tracker().list().to_vec())
}

async fn get_app(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Application>> {
    check_id(&id)?;
    st.tracker().get(&id).cloned().map(Json).ok_or_else(not_found)
}

/// jd-cleaning: a mission's JD as saved (cleaned), its original when one was kept, the removed
/// lines, the sections and the metadata. Files are read only from inside `jobs/`.
async fn get_app_jd(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<serde_json::Value>> {
    use crate::jobs::clean;
    check_id(&id)?;
    let app = st.tracker().get(&id).cloned().ok_or_else(not_found)?;
    let root = st.jobs_dir().canonicalize().map_err(|_| not_found())?;
    let inside = |p: &std::path::Path| p.canonicalize().ok().filter(|c| c.starts_with(&root));
    let file = inside(&app.jd_file).ok_or_else(not_found)?;
    let text = std::fs::read_to_string(&file).map_err(|_| not_found())?;
    let original = clean::raw_path(&file).and_then(|p| inside(&p)).and_then(|p| std::fs::read_to_string(p).ok());
    let stored = clean::sidecar_path(&file).and_then(|p| inside(&p)).and_then(|_| clean::load_stored(&file));
    let src = app.report.source.as_ref();
    let (meta, removed) = match stored {
        Some(s) => (s.meta, s.removed),
        None => {
            let hints = [src.map(|s| s.url.as_str()).unwrap_or(""), app.job.as_str()];
            (clean::metadata_hinted(&text, src.and_then(|s| s.title.as_deref()), src.and_then(|s| s.company.as_deref()), &hints), vec![])
        }
    };
    let sections: Vec<serde_json::Value> =
        clean::sections(&text).into_iter().map(|s| serde_json::json!({ "kind": s.kind, "heading": s.heading })).collect();
    Ok(Json(serde_json::json!({ "text": text, "original": original, "removed": removed, "sections": sections, "meta": meta })))
}

#[derive(Deserialize)]
struct PatchReq {
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    /// A new display name (mission-rename): checked, then only the name changes.
    #[serde(default)]
    job: Option<String>,
    /// The name the user was looking at: a mission renamed since is refused with 409 (D5).
    #[serde(default)]
    expect_job: Option<String>,
    /// The hiring company (gmail-match-company): the user's own, "" clears it.
    #[serde(default)]
    company: Option<String>,
    /// The mission's role (jd-title-headline): the user's own, trimmed, "" clears it.
    #[serde(default)]
    role: Option<String>,
}

async fn patch_app(State(st): State<AppState>, Path(id): Path<String>, Json(req): Json<PatchReq>) -> ApiResult<Json<Application>> {
    check_id(&id)?;
    let status = req.status.as_deref().map(str::parse::<Status>).transpose().map_err(|e| bad(e.to_string()))?;
    if req.notes.as_ref().is_some_and(|n| n.len() > MAX_NOTES_LEN) {
        return Err(bad("notes too long"));
    }
    let job = req.job.as_deref().map(crate::tracker::check_job_name).transpose().map_err(bad)?;
    let company = req.company.as_deref().map(crate::mail::company::check_user).transpose().map_err(bad)?;
    let role = req.role.as_deref().map(crate::tracker::check_role).transpose().map_err(bad)?;
    let app = tracker_op(&st, move |t| {
        let Some(a) = t.get(&id) else { return Err(not_found()) };
        // Checked under the tracker's lock, before anything is written.
        if let Some(x) = req.expect_job.as_deref().filter(|_| job.is_some()) {
            if a.job.trim() != x.trim() {
                return Err(ApiError(StatusCode::CONFLICT, format!("This mission was renamed to {:?} since. Nothing was changed.", a.job)));
            }
        }
        if let Some(j) = &job {
            if t.name_taken(&id, j) {
                return Err(bad("another mission already has this name"));
            }
            t.rename(&id, j).map_err(internal)?;
        }
        if let Some(s) = status {
            t.set_status(&id, s).map_err(internal)?;
        }
        if let Some(n) = &req.notes {
            t.set_notes(&id, n).map_err(internal)?;
        }
        if let Some(c) = company {
            t.set_company(&id, c).map_err(internal)?;
        }
        if let Some(r) = role {
            t.set_role(&id, r).map_err(internal)?;
        }
        t.get(&id).cloned().ok_or_else(not_found)
    })
    .await?;
    Ok(Json(app))
}

async fn delete_app(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<crate::gate_versions::Expect>) -> ApiResult<StatusCode> {
    check_id(&id)?;
    let gone = id.clone();
    // The store deletes the application's conversation with it (foreign key cascade).
    tracker_op(&st, move |t| {
        let Some(a) = t.get(&id) else { return Err(not_found()) };
        // The version a user-gated card showed (final-lows 3), checked under the tracker's lock.
        crate::gate_versions::check(q.expect.as_deref(), &crate::gate_versions::application(a))?;
        t.delete(&id).map_err(internal)
    })
    .await?;
    crate::build_options_api::forget(&st, &gone);
    Ok(StatusCode::NO_CONTENT)
}

async fn stats(State(st): State<AppState>) -> Json<crate::tracker::Stats> {
    Json(st.tracker().stats())
}

// ------------------------------------------------------------------ files

/// Resolve an application's PDF, refusing anything outside the output directory.
fn safe_pdf(st: &AppState, id: &str) -> ApiResult<PathBuf> {
    check_id(id)?;
    let pdf = st.tracker().get(id).map(|a| a.pdf.clone()).ok_or_else(not_found)?;
    let canon = pdf.canonicalize().map_err(|_| not_found())?;
    let is_pdf = canon.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf"));
    if !is_pdf || !canon.starts_with(&st.0.out_dir_canon) {
        return Err(not_found());
    }
    Ok(canon)
}

/// The PDF's download name (mission-rename D6): the stored `<first>-<slug>-Resume.pdf` with the
/// slug of the mission's current name, so a download follows a rename; the stored file keeps its
/// name. Any other stored name is used as it is.
fn download_name(st: &AppState, id: &str, path: &std::path::Path) -> String {
    let stored = safe_filename(path);
    let Some(a) = st.application(id) else { return stored };
    let new = engine::slugify(&a.job);
    let suffix = format!("-{}-Resume.pdf", a.key());
    match stored.strip_suffix(&suffix) {
        Some(first) if !new.is_empty() && !first.is_empty() => safe_filename(std::path::Path::new(&format!("{first}-{new}-Resume.pdf"))),
        _ => stored,
    }
}

fn safe_filename(p: &std::path::Path) -> String {
    p.file_name()
        .map(|n| n.to_string_lossy().chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')).collect())
        .filter(|s: &String| !s.is_empty())
        .unwrap_or_else(|| "resume.pdf".into())
}

async fn pdf_response(path: PathBuf, disposition: String) -> ApiResult<Response> {
    let bytes = tokio::fs::read(&path).await.map_err(|_| not_found())?;
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/pdf"));
    headers.insert(header::CONTENT_DISPOSITION, HeaderValue::from_str(&disposition).map_err(internal)?);
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok((headers, Body::from(bytes)).into_response())
}

async fn pdf_inline(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Response> {
    let path = safe_pdf(&st, &id)?;
    let name = download_name(&st, &id, &path);
    pdf_response(path, format!("inline; filename=\"{name}\"")).await
}

async fn download(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Response> {
    let path = safe_pdf(&st, &id)?;
    let name = download_name(&st, &id, &path);
    let res = pdf_response(path, format!("attachment; filename=\"{name}\"")).await?;
    // Counting is best-effort: the file is already in hand, so never fail the download over it.
    if let Err(e) = tracker_op(&st, move |t| t.record_download(&id).map_err(internal)).await {
        eprintln!("warning: download not counted: {}", e.1);
    }
    Ok(res)
}

impl AppState {
    /// The assistant: sessions, the usage and threads locks and the test clock (add-assistant).
    pub fn assistant(&self) -> &crate::assistant_api::AssistantState {
        &self.0.assistant
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_hosts() {
        for h in ["127.0.0.1", "127.0.0.1:7878", "localhost:1", "[::1]:7878", "[::1]"] {
            assert!(is_local_host(h), "{h}");
        }
        for h in ["evil.com", "127.0.0.1.evil.com", "localhost.evil.com:80", "", "[::2]"] {
            assert!(!is_local_host(h), "{h}");
        }
    }
}
