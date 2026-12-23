//! First-run setup status (desktop-first-run D2): one read that the Ready step and Settings →
//! Account → Setup render as a checklist.
//!
//! `GET /api/setup/status` answers
//! `{account: {done}, profile: {roles, schools, skills, empty}, ai: {provider, state},
//!   gmail: {state, last_check}, browser: {state, name}, tools: {latex: {state, bytes, total},
//!   pdf_reader}, network: {online}, setup_done}`.
//!
//! - `ai.state`: `ok`, `unchecked` (a stored key whose check could not run), `invalid` (the
//!   chosen provider cannot answer: Claude Code signed out or gone, the API with no key) or `off`.
//! - `gmail.state`: `connected`, `failing` (the last inbox check failed; the raw error is never
//!   part of this answer) or `not_set`.
//! - `browser.state`: `selected` (the browser auto-apply launches: the same
//!   [`BrowserPicker`] as `GET /api/apply/browser` and `ChromiumFactory`, so `RESUME_APPLY_BROWSER`,
//!   then a saved `apply.browser` still installed, then the first detected, Brave first) or
//!   `none_found`. `name`, `path` and `source` (`override`, `chosen`, `detected`) say which.
//! - `network.online` is `null` here: the HUD uses `navigator.onLine` (the offline banner, D10,
//!   owns any probe).
//!
//! - `tools.latex`: the PDF engine warm-up's state (`core::latex_warmup`, the one
//!   `POST /api/tools/latex/warmup` runs): `idle`, `downloading`, `ready`, `missing` or `error`.
//!
//! Reading the status writes nothing. The server's own picker is used when auto-apply is enabled;
//! otherwise (and in tests) the filesystem [`SetupConfig::fs`] and the PDF engine probe are
//! injected, so tests never look at this computer.

use crate::server::{internal, ApiResult, AppState};
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;
use serde_json::{json, Value};
use crate::apply::browser::{override_from_vars, BrowserPicker, Fs, RealFs};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// The saved auto-apply browser choice (`{id, path}`, design D6).
pub const BROWSER_SETTING: &str = crate::apply::browser::SETTING_KEY;

/// The PDF engine (LaTeX) state: `idle`, `ready`, `downloading`, `missing` or `error`; `files`
/// counted against `total` while downloading, `bytes` the cache's size.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct LatexStatus {
    pub state: String,
    pub files: u64,
    pub total: u64,
    pub bytes: u64,
    pub code: Option<String>,
}

pub type LatexProbe = Arc<dyn Fn() -> LatexStatus + Send + Sync>;

#[derive(Clone)]
pub struct SetupConfig {
    /// What browser detection reads when the server has no auto-apply picker of its own.
    pub fs: Arc<dyn Fs>,
    /// The PDF engine's state.
    pub latex: LatexProbe,
    /// `RESUME_APPLY_BROWSER` (wins over any choice), for that same fallback picker.
    pub browser_override: Option<PathBuf>,
}

/// The process's warm-up job (`latex_warmup::global`), as the status reports it.
fn warmup_latex() -> LatexStatus {
    let s = crate::core::latex_warmup::global().status();
    let state = serde_json::to_value(s.state).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_else(|| "error".into());
    LatexStatus { state, files: s.files, total: s.total, bytes: s.bytes, code: s.code }
}

impl Default for SetupConfig {
    fn default() -> Self {
        SetupConfig {
            fs: Arc::new(RealFs),
            latex: Arc::new(warmup_latex),
            browser_override: override_from_vars(|k| std::env::var(k).ok()),
        }
    }
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/setup/status", get(status))
}

/// The browser auto-apply launches: the server's picker (the one `ChromiumFactory` reads at each
/// launch), or one over the injected filesystem when auto-apply is not enabled. Reading saves nothing.
fn browser_status(st: &AppState, cfg: &SetupConfig) -> Value {
    let picker = st.browsers().unwrap_or_else(|| Arc::new(BrowserPicker::new(cfg.fs.clone(), st.store().clone(), cfg.browser_override.clone())));
    match picker.selected() {
        Some(s) => json!({ "state": "selected", "name": s.name, "path": s.path, "source": s.source }),
        None => json!({ "state": "none_found", "name": null, "path": null, "source": null }),
    }
}

/// Counts from profile.toml; a blank template or an unreadable file counts as empty.
fn profile_counts(path: Option<&Path>) -> Value {
    let p = path.and_then(|p| crate::profile::Profile::load(p).ok());
    let (roles, schools, skills) = p.map_or((0, 0, 0), |p| (p.experience.len(), p.education.len(), p.skills.iter().map(|g| g.items.len()).sum::<usize>()));
    json!({ "roles": roles, "schools": schools, "skills": skills, "empty": roles == 0 })
}

fn ai_status(st: &AppState) -> Value {
    let s = st.ai().status_json(st.store());
    let provider = s["provider"].as_str().unwrap_or("off").to_string();
    let state = match provider.as_str() {
        "off" => "off",
        "claude-code" => {
            let cli = st.ai().cli_json();
            if cli["found"] == true && cli["signed_in"] == true {
                "ok"
            } else {
                "invalid"
            }
        }
        _ if s["key"]["unchecked"] == true => "unchecked",
        // A key, or the keyless stand-in (tests): the provider answers.
        _ if s["key"]["present"] == true || st.ai_provider().is_some() => "ok",
        _ => "invalid",
    };
    json!({ "provider": provider, "state": state })
}

fn gmail_status(st: &AppState) -> Value {
    let saved = st.store().with(|s| s.settings().get_as::<crate::outreach_api::MailSettings>(crate::outreach_api::MAIL_SETTINGS_KEY)).ok().flatten();
    let Some(m) = saved.filter(|m| m.has_secret && m.email.is_some()) else {
        return json!({ "state": "not_set", "last_check": null });
    };
    json!({ "state": if m.last_error.is_some() { "failing" } else { "connected" }, "last_check": m.last_check_ms })
}

/// The whole status (blocking: it reads the profile, the store and runs probes).
pub fn status_json(st: &AppState) -> Value {
    let cfg = st.setup().cloned().unwrap_or_default();
    let account = st.account().and_then(|a| a.get());
    let profile = profile_counts(st.account().map(|a| a.profile_path()));
    let latex = (cfg.latex)();
    let pdf_reader = crate::core::pdf_text::status().active.unwrap_or("missing");
    json!({
        "account": { "done": account.is_some() },
        "profile": profile,
        "ai": ai_status(st),
        "gmail": gmail_status(st),
        "browser": browser_status(st, &cfg),
        "tools": { "latex": latex, "pdf_reader": pdf_reader },
        "network": { "online": null },
        "setup_done": account.is_some_and(|a| a.setup_done),
    })
}

async fn status(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let v = tokio::task::spawn_blocking(move || status_json(&st)).await.map_err(internal)?;
    Ok(Json(v))
}
