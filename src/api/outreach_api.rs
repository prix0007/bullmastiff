//! Outreach + Inbox HTTP API: contacts, drafts, Claude polish, sending via Gmail, inbox checks,
//! follow-ups and pipeline sentiment. Mounted by `server::router` behind the same Host/Origin guard.

use crate::ai::Provider;
use crate::compose::{self, EmailFacts};
use crate::engine::Paths;
use crate::keywords::JdAnalysis;
use crate::mail::{classify_mail_error, redact_mail_error, Account, FakeMailer, MailErrorCode, MailStep, Mailer, Outgoing, SecretStore};
use crate::outreach::{EmailKind, EmailStatus, NewContact, Outreach};
use crate::sentiment::{classify, pipeline_summary, Label, ReplyFact};
use crate::server::{bad, check_id, internal, lock, not_found, ApiError, ApiResult, AppState};
use crate::store::audit::{AuditKind, AuditOutcome};
use crate::tailor::Ctx;
use crate::tracker::{now_ms, Application, Status};
use crate::gate_versions;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

const DEFAULT_CAP: usize = 20;
const DEFAULT_FOLLOW_UP_DAYS: u64 = 5;
const FIRST_CHECK_LOOKBACK_MS: u64 = 14 * 24 * 60 * 60 * 1000;
/// The store setting that holds [`MailSettings`].
pub const MAIL_SETTINGS_KEY: &str = "mail";

pub struct OutreachConfig {
    /// Profile + lexicon used to compose drafts.
    pub paths: Paths,
    pub mailer: Arc<dyn Mailer>,
    pub secrets: Arc<dyn SecretStore>,
    /// Tests: a fixed polish provider. None: the AI provider in use (Settings), taken per call.
    pub polisher: Option<Arc<dyn Provider>>,
    /// Background inbox polling interval (None = only on demand).
    pub poll_every: Option<Duration>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MailSettings {
    pub email: Option<String>,
    pub from_name: String,
    pub daily_cap: usize,
    pub follow_up_days: u64,
    /// The system keychain holds a password for `email` (cached so polling never touches it).
    pub has_secret: bool,
    pub last_check_ms: Option<u64>,
    pub last_error: Option<String>,
    /// The saved account's last Test connection (desktop-first-run D5). Absent in settings saved
    /// before it existed, which load as never tested; never written while absent, so mail
    /// settings saved by this build stay in the older shape until a test runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_test: Option<MailTestRecord>,
}

/// One Test connection result, as Settings shows it again ("Last test passed 2 min ago").
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MailTestRecord {
    pub ok: bool,
    pub code: Option<MailErrorCode>,
    pub at_ms: u64,
}

impl Default for MailSettings {
    fn default() -> Self {
        MailSettings {
            email: None,
            from_name: String::new(),
            daily_cap: DEFAULT_CAP,
            follow_up_days: DEFAULT_FOLLOW_UP_DAYS,
            has_secret: false,
            last_check_ms: None,
            last_error: None,
            last_test: None,
        }
    }
}

pub struct OutreachState {
    pub cfg: OutreachConfig,
    /// The HUD's store (mail settings are saved here).
    db: crate::store::SharedStore,
    pub store: Mutex<Outreach>,
    pub settings: Mutex<MailSettings>,
    /// Serializes inbox checks (background poll vs. button) and application-email checks
    /// (track-applications-from-gmail D1): never two IMAP sessions at once.
    pub(crate) checking: tokio::sync::Mutex<()>,
    /// An application-email check is running (Settings shows it).
    pub(crate) tracking_running: std::sync::atomic::AtomicBool,
    /// One application-email check at a time (it holds `checking` only while it reads Gmail).
    pub(crate) tracking_run: tokio::sync::Mutex<()>,
    /// One change to the application emails at a time: a check's write, Undo, a move, Assign.
    pub(crate) tracking_items: tokio::sync::Mutex<()>,
    /// Serializes sends so the daily cap and "already sent" checks can't race.
    pub(crate) sending: tokio::sync::Mutex<()>,
    /// Letters of recommendation.
    pub(crate) lor: Mutex<crate::lor::Lor>,
    /// One LaTeX render at a time (renders share build directories and output files).
    pub(crate) render_lock: Mutex<()>,
    /// In-memory copy of the app password so polling doesn't touch the system keychain each time.
    pw_cache: Mutex<Option<(String, String)>>,
    /// Recent raw mail errors, redacted (the log; newest last, at most [`MAIL_LOG_KEEP`]).
    mail_log: Mutex<std::collections::VecDeque<String>>,
    /// The Gmail test connection's budget in milliseconds ([`MAIL_TEST_BUDGET`]; tests shorten it).
    test_budget_ms: std::sync::atomic::AtomicU64,
}

/// A Gmail test connection gives up after this long (design D5) and answers `timeout`.
pub const MAIL_TEST_BUDGET: Duration = Duration::from_secs(20);
const MAIL_LOG_KEEP: usize = 50;

/// Why a Gmail check failed: the step, the code, and the raw text (for the log only).
pub(crate) struct MailCheckFailure {
    pub step: MailStep,
    pub code: MailErrorCode,
    pub raw: String,
}

impl MailCheckFailure {
    /// The response fields: the code, its short copy and help. Never the raw text.
    fn view(&self) -> Value {
        json!({ "code": self.code, "step": self.step, "message": self.code.message(), "help": self.code.help() })
    }
}

impl OutreachState {
    pub fn open(cfg: OutreachConfig, db: crate::store::SharedStore) -> anyhow::Result<Self> {
        let store = Outreach::load(db.clone())?;
        let settings = db.with(|s| s.settings().get_as::<MailSettings>(MAIL_SETTINGS_KEY))?.unwrap_or_default();
        let lor = crate::lor::Lor::load(db.clone())?;
        Ok(OutreachState {
            lor: Mutex::new(lor),
            render_lock: Mutex::new(()),
            cfg,
            db,
            store: Mutex::new(store),
            settings: Mutex::new(settings),
            checking: tokio::sync::Mutex::new(()),
            tracking_running: std::sync::atomic::AtomicBool::new(false),
            tracking_run: tokio::sync::Mutex::new(()),
            tracking_items: tokio::sync::Mutex::new(()),
            sending: tokio::sync::Mutex::new(()),
            pw_cache: Mutex::new(None),
            mail_log: Mutex::new(std::collections::VecDeque::new()),
            test_budget_ms: std::sync::atomic::AtomicU64::new(MAIL_TEST_BUDGET.as_millis() as u64),
        })
    }

    /// Reload contacts, emails, letters and mail settings from the store (after everything was
    /// deleted), and forget the cached app password.
    pub(crate) fn reload(&self) -> anyhow::Result<()> {
        let store = Outreach::load(self.db.clone())?;
        let settings = self.db.with(|s| s.settings().get_as::<MailSettings>(MAIL_SETTINGS_KEY))?.unwrap_or_default();
        let lor = crate::lor::Lor::load(self.db.clone())?;
        *lock(&self.store) = store;
        *lock(&self.settings) = settings;
        *lock(&self.lor) = lor;
        *lock(&self.pw_cache) = None;
        Ok(())
    }

    /// Log a raw mail error with the address and password redacted (stderr, and the recent lines).
    fn log_mail_error(&self, what: &str, account: &Account, f: &MailCheckFailure) {
        let line = format!("mail {what}: {} at {}: {}", f.code.as_str(), f.step.as_str(), redact_mail_error(&f.raw, &account.email, &account.app_password).replace('\n', " "));
        eprintln!("{line}");
        let mut log = lock(&self.mail_log);
        log.push_back(line);
        while log.len() > MAIL_LOG_KEEP {
            log.pop_front();
        }
    }

    pub(crate) fn mail_log(&self) -> Vec<String> {
        lock(&self.mail_log).iter().cloned().collect()
    }

    pub(crate) fn set_test_budget(&self, d: Duration) {
        self.test_budget_ms.store(d.as_millis() as u64, std::sync::atomic::Ordering::SeqCst);
    }

    /// Sign in over IMAP, then check SMTP `AUTH`, within the budget; `on_step` hears each step as
    /// it starts. Nothing is sent or saved. A failure is classified and logged (redacted).
    pub(crate) async fn check_mail(&self, what: &str, account: Account, on_step: impl Fn(MailStep) + Send + 'static) -> Result<(), MailCheckFailure> {
        let budget = Duration::from_millis(self.test_budget_ms.load(std::sync::atomic::Ordering::SeqCst));
        let mailer = self.cfg.mailer.clone();
        let current = Arc::new(Mutex::new(MailStep::SigningIn));
        let seen = current.clone();
        let acct = account.clone();
        let job = tokio::task::spawn_blocking(move || -> Result<(), (MailStep, String)> {
            for step in [MailStep::SigningIn, MailStep::CheckingSend] {
                *lock(&seen) = step;
                on_step(step);
                let r = match step {
                    MailStep::SigningIn => mailer.check_imap(&acct),
                    MailStep::CheckingSend => mailer.check_smtp(&acct),
                };
                r.map_err(|e| (step, format!("{e:#}")))?;
            }
            Ok(())
        });
        let failure = match tokio::time::timeout(budget, job).await {
            Ok(Ok(Ok(()))) => return Ok(()),
            Ok(Ok(Err((step, raw)))) => MailCheckFailure { step, code: classify_mail_error(&raw), raw },
            Ok(Err(join)) => MailCheckFailure { step: *lock(&current), code: MailErrorCode::Unknown, raw: format!("the check stopped: {join}") },
            // The blocking check keeps its own socket limits and ends on its own; its answer is dropped.
            Err(_) => MailCheckFailure { step: *lock(&current), code: MailErrorCode::Timeout, raw: format!("no answer within {} ms", budget.as_millis()) },
        };
        self.log_mail_error(what, &account, &failure);
        Err(failure)
    }

    fn save_settings(&self, s: &MailSettings) -> ApiResult<()> {
        self.db.with(|d| d.settings().set_as(MAIL_SETTINGS_KEY, s)).map_err(internal)
    }

    pub(crate) fn account(&self) -> ApiResult<Account> {
        let s = lock(&self.settings).clone();
        let email = s.email.filter(|_| s.has_secret).ok_or_else(|| ApiError(StatusCode::CONFLICT, "Connect Gmail first (Settings in Outreach).".into()))?;
        let cached = lock(&self.pw_cache).as_ref().filter(|(e, _)| *e == email).map(|(_, p)| p.clone());
        let pw = match cached {
            Some(p) => p,
            None => {
                let p = self
                    .cfg
                    .secrets
                    .get(&email)
                    .map_err(internal)?
                    .ok_or_else(|| ApiError(StatusCode::CONFLICT, "The Gmail app password is missing from your system keychain; reconnect Gmail.".into()))?;
                *lock(&self.pw_cache) = Some((email.clone(), p.clone()));
                p
            }
        };
        Ok(Account { email, from_name: s.from_name, app_password: pw })
    }
}

/// Test-only inbox injection target (set by `main` when RESUME_FAKE_MAIL=1).
pub static FAKE_INBOX: OnceLock<Arc<FakeMailer>> = OnceLock::new();

pub fn routes() -> Router<AppState> {
    let r = Router::new()
        .route("/api/outreach", get(overview))
        .route("/api/mail/account", put(set_account).delete(remove_account))
        .route("/api/mail/test", post(test_mail))
        .route("/api/mail/settings", patch(update_settings))
        .route("/api/contacts", post(add_contact))
        .route("/api/contacts/{id}", delete(remove_contact))
        .route("/api/emails/draft", post(create_draft))
        .route("/api/emails/{id}", patch(edit_email).delete(delete_email))
        .route("/api/emails/{id}/polish", post(polish_email))
        .route("/api/emails/{id}/send", post(send_email))
        .route("/api/inbox/check", post(check_inbox_handler))
        .route("/api/replies/{id}/seen", post(mark_seen))
        .route("/api/sentiment", get(sentiment))
        .merge(crate::lor_api::routes());
    if FAKE_INBOX.get().is_some() {
        r.route("/api/test/inbox", post(test_inbox)).route("/api/test/mail-check", post(test_mail_check))
    } else {
        r
    }
}

pub(crate) fn os(st: &AppState) -> ApiResult<&OutreachState> {
    st.outreach().ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "outreach is not enabled".into()))
}

fn settings_view(st: &AppState, o: &OutreachState) -> Value {
    let s = lock(&o.settings).clone();
    json!({
        "email": s.email,
        "from_name": s.from_name,
        "daily_cap": s.daily_cap,
        "follow_up_days": s.follow_up_days,
        "configured": s.has_secret && s.email.is_some(),
        "polish_available": o.cfg.polisher.is_some() || st.ai_provider().is_some(),
        "last_check_ms": s.last_check_ms,
        "last_error": s.last_error,
        "last_test": s.last_test.as_ref().map(test_view),
    })
}

fn test_view(t: &MailTestRecord) -> Value {
    match t.code {
        Some(c) => json!({ "ok": t.ok, "code": c, "message": c.message(), "help": c.help(), "at_ms": t.at_ms }),
        None => json!({ "ok": t.ok, "at_ms": t.at_ms }),
    }
}

async fn overview(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    let now = now_ms();
    let days = lock(&o.settings).follow_up_days;
    let store = lock(&o.store);
    let mut emails: Vec<_> = store.emails().to_vec();
    emails.sort_by_key(|m| std::cmp::Reverse(m.created_ms));
    let replies: Vec<_> = store.replies().into_iter().cloned().collect();
    let unseen = replies.iter().filter(|r| !r.seen).count();
    let due: Vec<String> = store.due_follow_ups(now, days).into_iter().map(|e| e.id.clone()).collect();
    Ok(Json(json!({
        "contacts": store.contacts(),
        "emails": emails,
        "replies": replies,
        "due_follow_ups": due,
        "sent_today": store.sent_in_last_day(now),
        "unseen_replies": unseen,
        "settings": settings_view(&st, o),
    })))
}

// ------------------------------------------------------------------ account + settings

#[derive(Deserialize)]
struct AccountReq {
    email: String,
    #[serde(default)]
    from_name: String,
    app_password: String,
}

async fn set_account(State(st): State<AppState>, Json(req): Json<AccountReq>) -> Result<Json<Value>, axum::response::Response> {
    let o = os(&st).map_err(IntoResponse::into_response)?;
    let email = req.email.trim().to_ascii_lowercase();
    if !crate::outreach::valid_email(&email) {
        return Err(bad("enter the Gmail address you send from").into_response());
    }
    let password: String = req.app_password.chars().filter(|c| !c.is_whitespace()).collect();
    if password.is_empty() || password.len() > 64 {
        return Err(bad("paste the 16-character Google app password").into_response());
    }
    let from_name = req.from_name.trim().chars().filter(|c| !c.is_control()).take(80).collect::<String>();
    let from_name = if from_name.is_empty() { email.clone() } else { from_name };
    let account = Account { email: email.clone(), from_name: from_name.clone(), app_password: password.clone() };
    if let Err(f) = o.check_mail("connect", account, |_| {}).await {
        let mut body = f.view();
        body["error"] = json!(f.code.message());
        return Err((StatusCode::BAD_REQUEST, Json(body)).into_response());
    }
    o.cfg.secrets.set(&email, &password).map_err(|e| internal(e).into_response())?;
    *lock(&o.pw_cache) = Some((email.clone(), password.clone()));
    let mut s = lock(&o.settings).clone();
    if let Some(old) = s.email.as_ref().filter(|old| **old != email) {
        let _ = o.cfg.secrets.delete(old);
    }
    s.email = Some(email);
    s.from_name = from_name;
    s.has_secret = true;
    s.last_error = None;
    s.last_test = Some(MailTestRecord { ok: true, code: None, at_ms: now_ms() });
    o.save_settings(&s).map_err(IntoResponse::into_response)?;
    *lock(&o.settings) = s;
    Ok(Json(settings_view(&st, o)))
}

#[derive(Deserialize, Default)]
struct MailTestReq {
    email: Option<String>,
    app_password: Option<String>,
}

/// `POST /api/mail/test {email?, app_password?}` (desktop-first-run D5): sign in over IMAP and
/// check SMTP `AUTH` without sending or saving anything. An empty body tests the saved account
/// (and keeps its result for Settings). The answer is `application/x-ndjson`: one
/// `{"step": "signing_in" | "checking_send"}` line as each step starts, then
/// `{"done": true, "ok": true, "at_ms"}` or `{"done": true, "ok": false, "code", "step",
/// "message", "help", "at_ms"}`. Bad input (400) and no saved account (409) answer plain JSON first.
async fn test_mail(State(st): State<AppState>, body: Option<Json<MailTestReq>>) -> Result<axum::response::Response, ApiError> {
    let o = os(&st)?;
    let req = body.map(|Json(b)| b).unwrap_or_default();
    let given = req.email.is_some() || req.app_password.is_some();
    let account = if given {
        let email = req.email.unwrap_or_default().trim().to_ascii_lowercase();
        if !crate::outreach::valid_email(&email) {
            return Err(bad("enter the Gmail address you send from"));
        }
        let password: String = req.app_password.unwrap_or_default().chars().filter(|c| !c.is_whitespace()).collect();
        if password.is_empty() || password.len() > 64 {
            return Err(bad("paste the 16-character Google app password"));
        }
        Account { email: email.clone(), from_name: email, app_password: password }
    } else {
        o.account()?
    };
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let st2 = st.clone();
    tokio::spawn(async move {
        let Some(o) = st2.outreach() else { return };
        // The step sender is dropped with the answer: a check still running past the budget must
        // not hold the response open.
        let steps = Arc::new(Mutex::new(Some(tx.clone())));
        let steps_in = steps.clone();
        let result = o
            .check_mail("test", account, move |step| {
                if let Some(t) = lock(&steps_in).as_ref() {
                    let _ = t.send(format!("{}\n", json!({ "step": step })));
                }
            })
            .await;
        lock(&steps).take();
        let at_ms = now_ms();
        let line = match &result {
            Ok(()) => json!({ "done": true, "ok": true, "at_ms": at_ms }),
            Err(f) => {
                let mut v = f.view();
                v["done"] = json!(true);
                v["ok"] = json!(false);
                v["at_ms"] = json!(at_ms);
                v
            }
        };
        if !given {
            let mut s = lock(&o.settings).clone();
            s.last_test = Some(MailTestRecord { ok: result.is_ok(), code: result.as_ref().err().map(|f| f.code), at_ms });
            if o.save_settings(&s).is_ok() {
                *lock(&o.settings) = s;
            }
        }
        let _ = tx.send(format!("{line}\n"));
    });
    let stream = tokio_stream::StreamExt::map(tokio_stream::wrappers::UnboundedReceiverStream::new(rx), Ok::<_, std::convert::Infallible>);
    axum::response::Response::builder()
        .header(axum::http::header::CONTENT_TYPE, "application/x-ndjson")
        .header(axum::http::header::CACHE_CONTROL, "no-store")
        .body(axum::body::Body::from_stream(stream))
        .map_err(internal)
}

async fn remove_account(State(st): State<AppState>) -> ApiResult<StatusCode> {
    let o = os(&st)?;
    let mut s = lock(&o.settings).clone();
    if let Some(email) = &s.email {
        o.cfg.secrets.delete(email).map_err(internal)?;
    }
    *lock(&o.pw_cache) = None;
    s.email = None;
    s.has_secret = false;
    o.save_settings(&s)?;
    *lock(&o.settings) = s;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct SettingsReq {
    daily_cap: Option<usize>,
    follow_up_days: Option<u64>,
    from_name: Option<String>,
}

async fn update_settings(State(st): State<AppState>, Json(req): Json<SettingsReq>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    let mut s = lock(&o.settings).clone();
    if let Some(c) = req.daily_cap {
        if !(1..=100).contains(&c) {
            return Err(bad("daily cap must be 1-100"));
        }
        s.daily_cap = c;
    }
    if let Some(d) = req.follow_up_days {
        if d > 30 {
            return Err(bad("follow-up delay must be 0-30 days"));
        }
        s.follow_up_days = d;
    }
    if let Some(n) = req.from_name {
        s.from_name = n.trim().chars().filter(|c| !c.is_control()).take(80).collect();
    }
    o.save_settings(&s)?;
    *lock(&o.settings) = s;
    Ok(Json(settings_view(&st, o)))
}

// ------------------------------------------------------------------ contacts

#[derive(Deserialize)]
struct ContactReq {
    app_id: String,
    name: String,
    email: String,
    #[serde(default)]
    role: String,
}

async fn add_contact(State(st): State<AppState>, Json(req): Json<ContactReq>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    check_id(&req.app_id)?;
    if st.application(&req.app_id).is_none() {
        return Err(not_found());
    }
    let c = lock(&o.store)
        .add_contact(&req.app_id, NewContact { name: req.name, email: req.email, role: req.role })
        .map_err(|e| bad(e.to_string()))?;
    Ok(Json(serde_json::to_value(c).map_err(internal)?))
}

async fn remove_contact(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<gate_versions::Expect>) -> ApiResult<StatusCode> {
    let o = os(&st)?;
    check_id(&id)?;
    let mut store = lock(&o.store);
    // The version a user-gated card showed (final-lows 3), checked under the same lock.
    if q.expect.is_some() {
        let c = store.contact(&id).ok_or_else(not_found)?;
        gate_versions::check(q.expect.as_deref(), &gate_versions::contact(c))?;
    }
    store.remove_contact(&id).map_err(|_| not_found())?;
    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------------------------ drafts

/// Everything a draft may claim, derived from the profile, the application's JD and its report.
pub(crate) fn email_facts(paths: &Paths, app: &Application, contact_name: &str, attach_pdf: bool) -> anyhow::Result<EmailFacts> {
    let (profile, lex) = paths.load()?;
    let jd = std::fs::read_to_string(&app.jd_file).unwrap_or_default();
    let jda = JdAnalysis::for_jd(&jd, &lex);
    let ctx = Ctx { profile: &profile, lex: &lex, jd: &jda };
    let pitch = compose::pitch_points(&ctx, 2);
    let r = &app.report;
    let mut top: Vec<String> = r
        .confidence
        .iter()
        .filter(|c| c.level == crate::evals::Level::Strong)
        .map(|c| c.surface.clone())
        .collect();
    if top.is_empty() {
        top = r.matched.iter().map(|k| k.surface.clone()).collect();
    }
    top.truncate(2);
    let (role, company) = crate::store::missions::draft_role_company(Some(app), None, None);
    let current = profile.experience.first();
    Ok(EmailFacts {
        sender_name: profile.basics.name.clone(),
        sender_title: current.map(|r| r.title.clone()).unwrap_or_default(),
        sender_company: current.map(|r| r.company.clone()).unwrap_or_default(),
        sender_links: profile.basics.links.iter().map(|l| l.url.clone()).collect(),
        contact_name: contact_name.to_string(),
        role: role.unwrap_or_default(),
        company,
        top_skills: top,
        pitch,
        attach_pdf,
    })
}

#[derive(Deserialize)]
struct DraftReq {
    app_id: String,
    contact_id: String,
    #[serde(default = "initial_kind")]
    kind: EmailKind,
}
fn initial_kind() -> EmailKind {
    EmailKind::Initial
}

async fn create_draft(State(st): State<AppState>, Json(req): Json<DraftReq>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    check_id(&req.app_id)?;
    check_id(&req.contact_id)?;
    let app = st.application(&req.app_id).ok_or_else(not_found)?;
    let contact = lock(&o.store).contact(&req.contact_id).cloned().ok_or_else(not_found)?;
    if contact.app_id != app.id {
        return Err(bad("that contact belongs to a different application"));
    }
    let attach = req.kind == EmailKind::Initial;
    let paths = o.cfg.paths.clone();
    let (app2, name) = (app.clone(), contact.name.clone());
    let facts = tokio::task::spawn_blocking(move || email_facts(&paths, &app2, &name, attach)).await.map_err(internal)?.map_err(internal)?;
    let (subject, body) = match req.kind {
        EmailKind::Initial => compose::draft_initial(&facts),
        EmailKind::FollowUp => {
            let store = lock(&o.store);
            let original = store
                .emails()
                .iter()
                .filter(|e| e.contact_id == contact.id && e.status == EmailStatus::Sent)
                .max_by_key(|e| e.sent_ms)
                .map(|e| e.subject.clone())
                .unwrap_or_else(|| compose::subject_lead(&facts));
            compose::draft_follow_up(&facts, &original)
        }
    };
    let e = lock(&o.store).create_draft(&app.id, &contact.id, req.kind, &subject, &body, attach).map_err(|e| bad(e.to_string()))?;
    Ok(Json(serde_json::to_value(e).map_err(internal)?))
}

#[derive(Deserialize)]
struct EditReq {
    subject: Option<String>,
    body: Option<String>,
    attach_pdf: Option<bool>,
}

async fn edit_email(State(st): State<AppState>, Path(id): Path<String>, Json(req): Json<EditReq>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    check_id(&id)?;
    let mut store = lock(&o.store);
    let e = store.email(&id).cloned().ok_or_else(not_found)?;
    if req.subject.is_some() || req.body.is_some() {
        let s = req.subject.unwrap_or(e.subject.clone());
        let b = req.body.unwrap_or(e.body.clone());
        store.update_draft_with(&id, &s, &b, Some(false)).map_err(|e| bad(e.to_string()))?;
    }
    if let Some(a) = req.attach_pdf {
        store.set_attach_pdf(&id, a).map_err(|e| bad(e.to_string()))?;
    }
    Ok(Json(serde_json::to_value(store.email(&id).cloned().ok_or_else(not_found)?).map_err(internal)?))
}

async fn delete_email(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<gate_versions::Expect>) -> ApiResult<StatusCode> {
    let o = os(&st)?;
    check_id(&id)?;
    let mut store = lock(&o.store);
    if q.expect.is_some() {
        let e = store.email(&id).ok_or_else(not_found)?;
        gate_versions::check(q.expect.as_deref(), &gate_versions::draft(e))?;
    }
    store.delete_draft(&id).map_err(|e| bad(e.to_string()))?;
    Ok(StatusCode::NO_CONTENT)
}

async fn polish_email(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    check_id(&id)?;
    // Polish runs on the chosen provider like every other feature (desktop-ai-provider D1), so
    // the only refusal left is AI off.
    let polisher = o.cfg.polisher.clone().or_else(|| st.ai_provider()).ok_or_else(|| {
        ApiError(StatusCode::CONFLICT, crate::ai::copy::AI_OFF.into())
    })?;
    let e = lock(&o.store).email(&id).cloned().ok_or_else(not_found)?;
    if e.status == EmailStatus::Sent {
        return Err(bad("sent emails can't be edited"));
    }
    let app = st.application(&e.app_id).ok_or_else(not_found)?;
    let contact = lock(&o.store).contact(&e.contact_id).cloned().ok_or_else(not_found)?;
    let paths = o.cfg.paths.clone();
    let e2 = e.clone();
    let result = tokio::task::spawn_blocking(move || -> anyhow::Result<(String, String)> {
        let facts = email_facts(&paths, &app, &contact.name, e2.attach_pdf)?;
        let (profile, lex) = paths.load()?;
        let guard = crate::ai::ProfileGuard { profile_text: &profile.full_plain_text(), lex: &lex };
        crate::ai::polish(&*polisher, &e2.subject, &e2.body, &facts, &guard)
    })
    .await
    .map_err(internal)?;
    let (s, b) = result.map_err(|err| ApiError(StatusCode::UNPROCESSABLE_ENTITY, err.to_string()))?;
    let updated = lock(&o.store).update_draft_with(&id, &s, &b, Some(true)).map_err(|e| bad(e.to_string()))?;
    Ok(Json(serde_json::to_value(updated).map_err(internal)?))
}

#[derive(Deserialize)]
struct SendReq {
    #[serde(default)]
    confirm: bool,
    /// The digest of the email the user reviewed (`outreach::send_digest`): an assistant's
    /// user-gated card sends it, and a draft changed since is refused (assistant-full-coverage C3).
    #[serde(default)]
    expect: Option<String>,
}

async fn send_email(State(st): State<AppState>, Path(id): Path<String>, Json(req): Json<SendReq>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    check_id(&id)?;
    if !req.confirm {
        return Err(bad("sending needs an explicit confirmation"));
    }
    let account = o.account()?;
    // One send at a time: cap and "already sent" are re-checked inside the lock and the email is
    // marked sent before the lock is released, so concurrent requests can't exceed the cap or
    // send the same draft twice.
    let _one_send = o.sending.lock().await;
    let now = now_ms();
    let cap = lock(&o.settings).daily_cap;
    // The attachment is read first (the send lock keeps other sends out meanwhile): the digest
    // covers its content (final-lows), so a resume rebuilt since the card was made is refused.
    // Already sent and the daily cap first (review round 1): they answer as before, PDF or not.
    let attach = {
        let store = lock(&o.store);
        let e = store.email(&id).ok_or_else(not_found)?;
        if e.status == EmailStatus::Sent {
            return Err(bad("this email was already sent"));
        }
        store.check_cap(now, cap).map_err(|e| ApiError(StatusCode::TOO_MANY_REQUESTS, e.to_string()))?;
        Some((e.attach_pdf, e.app_id.clone()))
    };
    let attachment = match attach {
        Some((true, app_id)) => {
            let pdf = st.pdf_path(&app_id)?;
            let name = pdf.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "resume.pdf".into());
            Some((name, tokio::fs::read(&pdf).await.map_err(internal)?))
        }
        _ => None,
    };
    let (email, contact) = {
        let store = lock(&o.store);
        let e = store.email(&id).cloned().ok_or_else(not_found)?;
        if e.status == EmailStatus::Sent {
            return Err(bad("this email was already sent"));
        }
        store.check_cap(now, cap).map_err(|e| ApiError(StatusCode::TOO_MANY_REQUESTS, e.to_string()))?;
        let c = store.contact(&e.contact_id).cloned().ok_or_else(not_found)?;
        // The attachment switch moved while the PDF was read: review it again.
        if e.attach_pdf != attachment.is_some() {
            return Err(ApiError(StatusCode::CONFLICT, "this email changed while it was being sent; nothing was sent. Review it again, then send".into()));
        }
        if req.expect.as_deref().is_some_and(|x| x != crate::outreach::send_digest(&e, &c, attachment.as_ref().map(|a| a.1.as_slice()))) {
            return Err(ApiError(StatusCode::CONFLICT, "this email changed since you reviewed it; nothing was sent. Review it again, then send".into()));
        }
        (e, c)
    };
    let out = Outgoing {
        to_name: contact.name.clone(),
        to_email: contact.email.clone(),
        subject: email.subject.clone(),
        body: email.body.clone(),
        attachment,
        in_reply_to: email.in_reply_to.clone(),
    };
    // Recorded before the send: if the audit log can't be written, nothing is sent.
    let audit_id = crate::privacy_api::audit_begin(&st, AuditKind::Send, &format!("Email sent for application {}", email.app_id), Some(&id))?;
    let mailer = o.cfg.mailer.clone();
    let sent = tokio::task::spawn_blocking(move || mailer.send(&account, &out)).await.map_err(internal);
    let outcome = if matches!(sent, Ok(Ok(_))) { AuditOutcome::Ok } else { AuditOutcome::Failed };
    crate::privacy_api::audit_finish(&st, audit_id, outcome);
    match sent? {
        Ok(message_id) => {
            lock(&o.store).mark_sent(&id, &message_id, now_ms()).map_err(|e| {
                ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("The email WAS sent but could not be recorded ({e}); do not resend."))
            })?;
            st.advance_status(&email.app_id, |s| (s == Status::Generated).then_some(Status::Applied));
        }
        Err(err) => {
            let _ = lock(&o.store).mark_failed(&id, &err.to_string());
            return Err(ApiError(StatusCode::BAD_GATEWAY, err.to_string()));
        }
    }
    let e = lock(&o.store).email(&id).cloned().ok_or_else(not_found)?;
    Ok(Json(serde_json::to_value(e).map_err(internal)?))
}

// ------------------------------------------------------------------ inbox

/// Fetch new mail, record replies from contacts (with sentiment), and move application status.
pub(crate) async fn check_inbox(st: &AppState) -> ApiResult<Value> {
    let o = os(st)?;
    let _one_at_a_time = o.checking.lock().await;
    let account = o.account()?;
    let now = now_ms();
    let cursor = lock(&o.store).inbox_cursor_ms();
    let since = if cursor == 0 { now.saturating_sub(FIRST_CHECK_LOOKBACK_MS) } else { cursor.saturating_sub(3_600_000) };
    // Only contacts' replies (or replies on threads we started) are downloaded in full.
    let (contacts, our_ids): (std::collections::HashSet<String>, std::collections::HashSet<String>) = {
        let store = lock(&o.store);
        (
            store.contacts().iter().map(|c| c.email.clone()).collect(),
            store.emails().iter().filter_map(|e| e.message_id.clone()).collect(),
        )
    };
    let mailer = o.cfg.mailer.clone();
    let fetched = tokio::task::spawn_blocking(move || {
        let wanted = |from: &str, irt: Option<&str>| {
            contacts.contains(&crate::outreach::bare_address(from)) || irt.is_some_and(|i| our_ids.contains(i))
        };
        mailer.fetch_since(&account, since, &wanted)
    })
    .await
    .map_err(internal)?;
    // Update only the check fields, under the lock, so a concurrent disconnect isn't overwritten.
    let record_check = |err: Option<String>| {
        let mut s = lock(&o.settings);
        s.last_check_ms = Some(now);
        s.last_error = err;
        let snapshot = s.clone();
        drop(s);
        let _ = o.save_settings(&snapshot);
    };
    let incoming = match fetched {
        Ok(v) => v,
        Err(e) => {
            record_check(Some(e.to_string()));
            return Err(ApiError(StatusCode::BAD_GATEWAY, e.to_string()));
        }
    };
    let checked = incoming.len();
    let mut new = 0;
    for mut m in incoming {
        // Date headers are sender-controlled: never trust a future date (it would stall polling).
        m.received_ms = m.received_ms.min(now);
        let sentiment = classify(&m.body);
        let label = sentiment.label;
        let recorded = lock(&o.store).record_reply(m, sentiment).map_err(internal)?;
        if let Some(r) = recorded {
            new += 1;
            let before = st.tracker().get(&r.app_id).map(|a| (a.status, a.job.clone()));
            // Interviews move the pipeline forward; rejections are only flagged (a spoofed or
            // misread email must never close an application on its own).
            st.advance_status(&r.app_id, |s| match label {
                Label::Interview if matches!(s, Status::Generated | Status::Applied) => Some(Status::Interview),
                _ if s == Status::Generated => Some(Status::Applied),
                _ => None,
            });
            // The desktop app's notifications (D4): the mission's name only, never the email.
            if let Some((was, mission)) = before {
                use crate::scheduler::notify;
                notify::native(notify::reply_notice(&mission, &r.app_id));
                if let Some(now_status) = st.tracker().get(&r.app_id).map(|a| a.status).filter(|s| *s != was && *s == Status::Interview) {
                    notify::native(notify::status_notice(&format!("{now_status:?}"), &mission, &r.app_id));
                }
            }
        }
    }
    let _ = lock(&o.store).set_inbox_cursor(now.saturating_sub(3_600_000));
    record_check(None);
    Ok(json!({ "new": new, "checked": checked }))
}

/// One inbox check when Gmail is connected (the background poll and the desktop tray's "Check
/// Gmail now"). Ok(false): not connected, nothing was done.
pub async fn check_inbox_if_connected(st: &AppState) -> anyhow::Result<bool> {
    let configured = st.outreach().is_some_and(|o| lock(&o.settings).has_secret);
    if configured {
        check_inbox(st).await.map_err(|e| anyhow::anyhow!("{}", e.1))?;
    }
    Ok(configured)
}

async fn check_inbox_handler(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    Ok(Json(check_inbox(&st).await?))
}

async fn mark_seen(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<StatusCode> {
    let o = os(&st)?;
    check_id(&id)?;
    lock(&o.store).mark_seen(&id).map_err(internal)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn sentiment(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    let store = lock(&o.store);
    let mut facts = vec![];
    let mut apps = vec![];
    let mut app_ids: Vec<String> = store
        .emails()
        .iter()
        .filter(|e| e.kind == EmailKind::Initial && e.status == EmailStatus::Sent)
        .map(|e| e.app_id.clone())
        .collect();
    app_ids.sort();
    app_ids.dedup();
    for app_id in app_ids {
        let sent_ms = store
            .emails()
            .iter()
            .filter(|e| e.app_id == app_id && e.kind == EmailKind::Initial)
            .filter_map(|e| e.sent_ms)
            .min()
            .unwrap_or(0);
        let mut replies: Vec<_> = store.replies().into_iter().filter(|r| r.app_id == app_id && r.received_ms >= sent_ms).collect();
        replies.sort_by_key(|r| r.received_ms);
        let first = replies.first();
        facts.push(ReplyFact { app_id: app_id.clone(), sent_ms, reply_ms: first.map(|r| r.received_ms), label: first.map(|r| r.sentiment.label) });
        let latest = replies.last();
        apps.push(json!({
            "app_id": app_id,
            "job": st.application(&app_id).map(|a| a.job).unwrap_or_default(),
            "sent_ms": sent_ms,
            "label": latest.map(|r| r.sentiment.label.as_str()),
            "score": latest.map(|r| r.sentiment.score),
            "snippet": latest.map(|r| clip_snippet(&r.snippet, 160)),
            "replies": replies.len(),
        }));
    }
    Ok(Json(json!({ "summary": pipeline_summary(&facts), "apps": apps })))
}

#[derive(Deserialize)]
struct TestInboxReq {
    from: String,
    subject: String,
    body: String,
    #[serde(default)]
    in_reply_to: Option<String>,
}

/// RESUME_FAKE_MAIL=1 only: drop a message into the fake inbox (used by E2E tests).
async fn test_inbox(Json(req): Json<TestInboxReq>) -> ApiResult<StatusCode> {
    let fake = FAKE_INBOX.get().ok_or_else(not_found)?;
    let in_reply_to = match req.in_reply_to.as_deref() {
        Some("last") => fake.sent_ids().last().cloned(),
        other => other.map(str::to_string),
    };
    fake.push_inbox(crate::outreach::Incoming {
        from: req.from,
        subject: req.subject,
        body: req.body,
        message_id: format!("<fake-in-{}@test>", now_ms()),
        in_reply_to,
        received_ms: now_ms(),
    });
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct TestMailCheckReq {
    step: MailStep,
    /// The raw server reply to fail that step with; null makes the step pass again.
    raw: Option<String>,
}

/// RESUME_FAKE_MAIL=1 only (E2E): make a Gmail test-connection step fail with a raw server reply.
async fn test_mail_check(Json(req): Json<TestMailCheckReq>) -> ApiResult<StatusCode> {
    let fake = FAKE_INBOX.get().ok_or_else(not_found)?;
    fake.fail_check(req.step, req.raw.as_deref());
    Ok(StatusCode::NO_CONTENT)
}

/// A reply snippet for the per-application list: at most `max` characters, cut at the last word
/// boundary with an ellipsis, never mid-word (polish G4, p3-14).
fn clip_snippet(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        return text.to_string();
    }
    // Room for the ellipsis, then back to the last space inside that room.
    let room: String = text.chars().take(max.saturating_sub(1)).collect();
    let cut = match room.rfind(char::is_whitespace) {
        Some(i) if i > 0 => &room[..i],
        _ => room.as_str(),
    };
    let cut = cut.trim_end_matches(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | ':' | '-' | '–' | '—'));
    format!("{cut}…")
}

#[cfg(test)]
mod tests {
    use super::clip_snippet;

    #[test]
    fn a_short_snippet_is_unchanged() {
        assert_eq!(clip_snippet("Thanks, talk soon.", 160), "Thanks, talk soon.");
        assert_eq!(clip_snippet("  padded  ", 160), "padded");
    }

    #[test]
    fn a_long_snippet_is_cut_at_a_word_boundary_with_an_ellipsis() {
        let text = "Thanks for reaching out, I have forwarded your resume to the hiring team and will get back to you soon. Really appreciate the detail you put into the performance work section, it stood out.";
        let out = clip_snippet(text, 160);
        assert!(out.ends_with('…'), "{out}");
        assert!(out.chars().count() <= 160, "{out}");
        let body = out.trim_end_matches('…');
        assert!(text.starts_with(body), "{out}");
        // The cut falls between words: the next character of the original is a space.
        assert_eq!(text[body.len()..].chars().next(), Some(' '), "{out}");
        assert!(!body.ends_with(' ') && !body.ends_with(','), "{out}");
    }

    #[test]
    fn one_long_word_is_cut_hard() {
        let out = clip_snippet(&"a".repeat(300), 10);
        assert_eq!(out, format!("{}…", "a".repeat(9)));
    }

    #[test]
    fn multibyte_text_never_panics() {
        let out = clip_snippet("héllo wörld ünïcode tëxt again and again", 14);
        assert!(out.ends_with('…'));
        assert!(out.chars().count() <= 14);
    }
}
