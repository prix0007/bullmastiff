//! AI provider API (desktop-ai-provider D1-D3): the one [`ProviderSlot`] every AI feature reads,
//! the start-up choice, and the routes that switch it live.
//!
//! - `GET /api/ai/status`: the provider, the model, the key (its last 4 characters and source
//!   only) and the Claude Code CLI.
//! - `PUT /api/ai/provider {provider}`: `api | claude-code | off`, with no restart. A call that
//!   already started finishes on the provider it took ([`crate::ai::current`]).
//! - `PUT /api/ai/key {key}`: check it (`GET /v1/models`), keep it in the keyring and select `api`.
//!   An invalid key saves nothing; one that couldn't be checked (offline) is saved, flagged unchecked.
//! - `DELETE /api/ai/key`: forget it and select `off`.
//! - `POST /api/ai/key/validate {key?}`: check a pasted key, or the one in use. Saves nothing.
//!
//! The key is never written to the store, a file, a log or a response: only its last 4 characters
//! are shown.
//!
//! The choice is persisted in the store setting `chat_provider` (an older build wrote only
//! `claude-code` there, so its folders keep working; see [`crate::ai::choice::startup`]).

use crate::ai::choice::{self, ProviderKind};
use crate::ai::{ProviderSlot, Provider};
use crate::core::secrets::SecretStore;
use crate::editor_api::ClaudeBin;
use crate::server::{bad, internal, lock, ApiResult, AppState};
use crate::store::SharedStore;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, put};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};

/// The store setting that remembers the chosen provider.
pub const CHAT_PROVIDER: &str = "chat_provider";
/// The keyring account of the Anthropic API key (service `resume-hud-anthropic`).
pub const KEY_ACCOUNT: &str = "api-key";
/// The store setting that flags a key saved without a check (offline). Never the key itself.
pub const KEY_UNCHECKED: &str = "ai.key_unchecked";
/// The longest key accepted.
const MAX_KEY: usize = 512;
pub const KEY_INVALID_COPY: &str = "Anthropic rejected this key. Check you copied all of it.";

/// How the AI providers are built.
pub struct AiConfig {
    /// Where the API key is kept: the keyring (service `resume-hud-anthropic`) or its mock.
    pub secrets: Arc<dyn SecretStore>,
    /// ANTHROPIC_API_KEY: a developer override that wins over the stored key.
    pub env_key: Option<String>,
    /// A stand-in for the API provider (RESUME_FAKE_ASSISTANT, tests). None: [`crate::ai::ClaudeApi`].
    pub api: Option<Arc<dyn Provider>>,
    /// The stand-in runs with no key (RESUME_FAKE_ASSISTANT; tests that seed the editor).
    pub keyless_api: bool,
    /// Where Claude Code is found (None: never offered).
    pub claude_bin: Option<ClaudeBin>,
    /// The Anthropic API's base URL (a loopback mock in tests).
    pub api_base: String,
    /// How long a key check may take.
    pub check_timeout: std::time::Duration,
}

impl Default for AiConfig {
    fn default() -> Self {
        AiConfig {
            secrets: Arc::new(crate::core::secrets::MemorySecrets::default()),
            env_key: None,
            api: None,
            keyless_api: false,
            claude_bin: None,
            api_base: crate::ai::claude_api::API_BASE.into(),
            check_timeout: crate::ai::models::CHECK_TIMEOUT,
        }
    }
}

/// Where the key in use comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeySource {
    Env,
    Keychain,
}

impl KeySource {
    fn as_str(self) -> &'static str {
        match self {
            KeySource::Env => "env",
            KeySource::Keychain => "keychain",
        }
    }
}

/// Why a provider can't be chosen: a code the HUD maps, and plain copy.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refusal {
    pub code: &'static str,
    pub copy: &'static str,
}

pub const NO_KEY: Refusal = Refusal { code: "no_key", copy: "Add an API key first." };
pub const CLI_MISSING: Refusal = Refusal { code: "cli_missing", copy: "Claude Code wasn't found. Install it, then check again." };
pub const CLI_OUTDATED: Refusal = Refusal { code: "cli_outdated", copy: "Update Claude Code, then check again." };
/// How Settings names the subscription provider (D3, security review M4).
pub const CLI_LABEL: &str = "Claude Code (your own install)";
pub const CLI_SIGNED_OUT: Refusal = Refusal { code: "cli_signed_out", copy: "Claude Code isn't signed in. Sign in to Claude Code, then check again." };

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        (StatusCode::CONFLICT, Json(json!({ "error": self.copy, "code": self.code }))).into_response()
    }
}

struct Inner {
    cfg: AiConfig,
    /// `enable_ai` ran (an editor seed no longer applies).
    configured: bool,
    kind: ProviderKind,
    plan: Option<String>,
    /// Where each call's usage is recorded and the model and monthly cap are read (D4-D6). Set by
    /// the first [`AiState::resolve`] or [`AiState::switch`]; until then nothing is installed.
    store: Option<SharedStore>,
}

/// The AI provider state shared by every stage.
pub struct AiState {
    slot: ProviderSlot,
    inner: RwLock<Inner>,
    /// One switch at a time.
    switching: Mutex<()>,
}

impl Default for AiState {
    fn default() -> Self {
        AiState {
            slot: Default::default(),
            inner: RwLock::new(Inner { cfg: AiConfig::default(), configured: false, kind: ProviderKind::Off, plan: None, store: None }),
            switching: Mutex::new(()),
        }
    }
}

impl AiState {
    /// The slot itself (for consumers that keep it, such as the MCP tools).
    pub fn slot(&self) -> ProviderSlot {
        self.slot.clone()
    }

    /// The provider in use now (None: AI is off).
    pub fn current(&self) -> Option<Arc<dyn Provider>> {
        crate::ai::current(&self.slot)
    }

    pub fn kind(&self) -> ProviderKind {
        self.read().kind
    }

    pub fn plan(&self) -> Option<String> {
        self.read().plan.clone()
    }

    fn read(&self) -> std::sync::RwLockReadGuard<'_, Inner> {
        self.inner.read().unwrap_or_else(|p| p.into_inner())
    }

    fn write(&self) -> std::sync::RwLockWriteGuard<'_, Inner> {
        self.inner.write().unwrap_or_else(|p| p.into_inner())
    }

    /// Configure the providers and pick the start-up one (`enable_ai`).
    pub fn configure(&self, cfg: AiConfig, store: &SharedStore) -> anyhow::Result<()> {
        {
            let mut i = self.write();
            i.cfg = cfg;
            i.configured = true;
        }
        self.resolve(store)
    }

    /// Before `enable_ai` existed, tests (and `resume serve`) gave the editor its API provider and
    /// CLI. Without `enable_ai`, those seed the slot the same way.
    pub fn seed_from_editor(&self, assistant: Option<Arc<dyn Provider>>, claude_bin: Option<ClaudeBin>, store: &SharedStore) -> anyhow::Result<()> {
        {
            let mut i = self.write();
            if i.configured {
                return Ok(());
            }
            i.cfg.keyless_api = assistant.is_some();
            i.cfg.api = assistant;
            i.cfg.claude_bin = claude_bin;
        }
        self.resolve(store)
    }

    /// Pick the provider from the persisted choice and what is available
    /// ([`choice::startup`]). Writes nothing to the store.
    pub fn resolve(&self, store: &SharedStore) -> anyhow::Result<()> {
        let _s = lock(&self.switching);
        self.write().store = Some(store.clone());
        let persisted = store.with(|s| s.settings().get(CHAT_PROVIDER))?.and_then(|v| v.as_str().map(str::to_string));
        self.resolve_with(persisted.as_deref());
        Ok(())
    }

    /// [`resolve`](Self::resolve) for a given persisted value. The CLI and the keychain are only
    /// asked when the order reaches them.
    fn resolve_with(&self, persisted: Option<&str>) {
        let (env_key, keyless, bin) = {
            let i = self.read();
            let wants_cli = persisted == Some(ProviderKind::ClaudeCode.as_str());
            (i.cfg.env_key.is_some(), i.cfg.keyless_api && i.cfg.api.is_some(), if wants_cli { configured_bin(&i.cfg) } else { None })
        };
        let decided_early = persisted == Some("off") || bin.is_some() || env_key;
        let stored_key = !decided_early && self.stored_key().is_some();
        let kind = choice::startup(&choice::Inputs { persisted, env_key, stored_key, keyless_api: keyless, cli: bin.is_some() });
        let built = match kind {
            ProviderKind::ClaudeCode => bin.map(|bin| Arc::new(crate::ai::ClaudeCode { bin }) as Arc<dyn Provider>),
            ProviderKind::Api => self.build_api().ok(),
            ProviderKind::Off => None,
        };
        let kind = if built.is_some() { kind } else { ProviderKind::Off };
        self.install(kind, built, None);
    }

    /// Put `provider` in the slot, metered (desktop-ai-provider D4-D6): whichever provider is
    /// chosen, each call gets its model from the settings, is held by the monthly cap and has its
    /// usage recorded under `kind` (`api` or `claude-code`).
    fn install(&self, kind: ProviderKind, provider: Option<Arc<dyn Provider>>, plan: Option<String>) {
        let store = self.read().store.clone();
        let provider = match (provider, store) {
            (Some(p), Some(store)) if kind != ProviderKind::Off => Some(crate::ai::usage::Metered::wrap(p, kind.as_str(), store)),
            (p, _) => p,
        };
        *self.slot.write().unwrap_or_else(|p| p.into_inner()) = provider;
        let mut i = self.write();
        i.kind = kind;
        i.plan = plan;
    }

    /// The key in the keychain, trimmed, if any. A keyring failure reads as none.
    pub(crate) fn stored_key(&self) -> Option<String> {
        let secrets = self.read().cfg.secrets.clone();
        match secrets.get(KEY_ACCOUNT) {
            Ok(k) => k.map(|k| k.trim().to_string()).filter(|k| !k.is_empty()),
            Err(e) => {
                eprintln!("ai: the API key couldn't be read from the keychain ({})", crate::core::secrets::plain(&e).unwrap_or_else(|| "unavailable".into()));
                None
            }
        }
    }

    /// The key the API provider uses and where it comes from: ANTHROPIC_API_KEY wins.
    pub(crate) fn key(&self) -> Option<(String, KeySource)> {
        if let Some(k) = self.read().cfg.env_key.clone() {
            return Some((k, KeySource::Env));
        }
        self.stored_key().map(|k| (k, KeySource::Keychain))
    }

    /// The API provider: the stand-in, or the Messages API with the key.
    fn build_api(&self) -> Result<Arc<dyn Provider>, Refusal> {
        let (stand_in, keyless, base) = {
            let i = self.read();
            (i.cfg.api.clone(), i.cfg.keyless_api, i.cfg.api_base.clone())
        };
        let key = self.key();
        match (stand_in, key) {
            (Some(p), Some(_)) => Ok(p),
            (Some(p), None) if keyless => Ok(p),
            (None, Some((k, _))) => Ok(Arc::new(crate::ai::ClaudeApi::new(k, base))),
            _ => Err(NO_KEY),
        }
    }

    /// The CLI the subscription provider would run now, if found.
    pub(crate) fn claude_bin(&self) -> Option<PathBuf> {
        claude_bin(&self.read().cfg)
    }

    /// Switch to `kind` and persist it. Blocking (the CLI sign-in check runs a process).
    pub fn switch(&self, kind: ProviderKind, store: &SharedStore) -> Result<(), SwitchError> {
        let _s = lock(&self.switching);
        self.write().store = Some(store.clone());
        let (provider, plan) = match kind {
            ProviderKind::Off => (None, None),
            ProviderKind::Api => (Some(self.build_api().map_err(SwitchError::Refused)?), None),
            ProviderKind::ClaudeCode => {
                let bin = self.claude_bin().ok_or(SwitchError::Refused(CLI_MISSING))?;
                let version = crate::core::tools::version_of(crate::core::tools::Tool::Claude, &bin);
                if crate::ai::claude_code::version_status(version.as_deref()) == crate::ai::claude_code::CliVersion::Outdated {
                    return Err(SwitchError::Refused(CLI_OUTDATED));
                }
                let st = crate::ai::claude_code::status(&bin).map_err(|e| SwitchError::Check(format!("{e:#}")))?;
                if !st.logged_in {
                    return Err(SwitchError::Refused(CLI_SIGNED_OUT));
                }
                (Some(Arc::new(crate::ai::ClaudeCode { bin }) as Arc<dyn Provider>), st.plan)
            }
        };
        store.with(|s| s.settings().set(CHAT_PROVIDER, &json!(kind.as_str()))).map_err(|e| SwitchError::Check(format!("{e:#}")))?;
        self.install(kind, provider, plan);
        Ok(())
    }

    /// Forget the persisted choice and pick again (the legacy Disconnect; after Delete everything).
    pub fn forget_choice(&self, store: &SharedStore) -> anyhow::Result<()> {
        store.with(|s| s.settings().remove(CHAT_PROVIDER))?;
        self.resolve(store)
    }

    /// After Delete everything: the keychain key goes with the data (D2), then pick again, so a
    /// wipe never turns AI back on with a key the user stored before. When the keyring refuses
    /// the delete, `off` is persisted instead and the error is returned for a warning.
    pub fn forget_after_wipe(&self, store: &SharedStore) -> anyhow::Result<()> {
        let secrets = self.read().cfg.secrets.clone();
        store.with(|s| s.settings().remove(KEY_UNCHECKED).map(drop))?;
        if let Err(e) = secrets.delete(KEY_ACCOUNT) {
            store.with(|s| s.settings().set(CHAT_PROVIDER, &json!(ProviderKind::Off.as_str())))?;
            self.resolve(store)?;
            let why = crate::core::secrets::plain(&e).unwrap_or_else(|| "the keychain was unavailable".into());
            anyhow::bail!("the Anthropic API key couldn't be removed from the keychain ({why}), so AI was turned off; remove it in Settings");
        }
        self.resolve(store)
    }

    /// After Settings → Rescan: a connected Claude Code runs what the lookup finds now; when it is
    /// gone, the start-up order picks again (the persisted choice is kept for the next start).
    pub fn refresh_claude(&self) {
        let _s = lock(&self.switching);
        if self.kind() != ProviderKind::ClaudeCode {
            return;
        }
        match self.claude_bin() {
            Some(bin) => {
                let plan = self.plan();
                self.install(ProviderKind::ClaudeCode, Some(Arc::new(crate::ai::ClaudeCode { bin })), plan);
            }
            None => self.resolve_with(None),
        }
    }

    /// Check `key`, or the key in use when None. Saves nothing.
    pub fn check(&self, key: Option<&str>) -> crate::ai::models::KeyCheck {
        let key = match key {
            Some(k) => Some(k.to_string()),
            None => self.key().map(|(k, _)| k),
        };
        let Some(key) = key else { return crate::ai::models::KeyCheck { code: "no_key", models: vec![] } };
        let (base, timeout) = {
            let i = self.read();
            (i.cfg.api_base.clone(), i.cfg.check_timeout)
        };
        crate::ai::models::check_key(&base, &key, timeout)
    }

    /// Check `key`, then keep it in the keyring and select `api` (D2). An invalid key saves nothing.
    pub fn save_key(&self, key: &str, store: &SharedStore) -> Result<KeySaved, KeyError> {
        let check = self.check(Some(key));
        if check.code == "invalid_key" {
            return Err(KeyError::Invalid);
        }
        let secrets = self.read().cfg.secrets.clone();
        secrets.set(KEY_ACCOUNT, key).map_err(|e| KeyError::Keychain(crate::core::secrets::plain(&e).unwrap_or_else(|| crate::core::secrets::DENIED_COPY.into())))?;
        let unchecked = check.unchecked();
        store.with(|s| if unchecked { s.settings().set(KEY_UNCHECKED, &json!(true)) } else { s.settings().remove(KEY_UNCHECKED).map(drop) }).map_err(|e| KeyError::Other(format!("{e:#}")))?;
        self.switch(ProviderKind::Api, store).map_err(|e| match e {
            SwitchError::Refused(r) => KeyError::Other(r.copy.into()),
            SwitchError::Check(m) => KeyError::Other(m),
        })?;
        Ok(KeySaved { check, unchecked })
    }

    /// Forget the stored key and select `off`.
    pub fn forget_key(&self, store: &SharedStore) -> Result<(), KeyError> {
        let secrets = self.read().cfg.secrets.clone();
        secrets.delete(KEY_ACCOUNT).map_err(|e| KeyError::Keychain(crate::core::secrets::plain(&e).unwrap_or_else(|| crate::core::secrets::DENIED_COPY.into())))?;
        store.with(|s| s.settings().remove(KEY_UNCHECKED)).map_err(|e| KeyError::Other(format!("{e:#}")))?;
        self.switch(ProviderKind::Off, store).map_err(|e| match e {
            SwitchError::Refused(r) => KeyError::Other(r.copy.into()),
            SwitchError::Check(m) => KeyError::Other(m),
        })
    }

    /// The Claude Code part of the status: found, its version, signed in and the plan. Runs the
    /// CLI (`--version`, `auth status`), so call it off the async workers.
    pub fn cli_json(&self) -> Value {
        use crate::ai::claude_code::{version_status, CliVersion};
        let configured = self.read().cfg.claude_bin.is_some();
        let source = match self.read().cfg.claude_bin.as_ref() {
            Some(ClaudeBin::Lookup) => crate::core::tools::resolve(crate::core::tools::Tool::Claude).ok().map(|r| r.source),
            Some(ClaudeBin::At(_)) => Some(crate::core::tools::Source::Override),
            None => None,
        };
        let Some(bin) = self.claude_bin() else {
            return json!({ "offered": configured, "label": CLI_LABEL, "found": false, "version": null, "outdated": false, "signed_in": null, "plan": null, "source": null });
        };
        let version = crate::core::tools::version_of(crate::core::tools::Tool::Claude, &bin);
        let outdated = version_status(version.as_deref()) == CliVersion::Outdated;
        let auth = crate::ai::claude_code::status(&bin).ok();
        json!({
            "offered": configured,
            "label": CLI_LABEL,
            "found": true,
            "version": version,
            "outdated": outdated,
            "signed_in": auth.as_ref().map(|a| a.logged_in),
            "plan": auth.and_then(|a| a.plan),
            "source": source,
        })
    }

    /// The full status: `status_json` plus the CLI part. Runs the CLI for its version and sign-in,
    /// so call it off the async workers. Every route that answers a status answers this one.
    pub fn full_status_json(&self, store: &SharedStore) -> Value {
        let mut v = self.status_json(store);
        v["cli"] = self.cli_json();
        v
    }

    /// The status (`GET /api/ai/status`) without the CLI part.
    pub fn status_json(&self, store: &SharedStore) -> Value {
        let key = self.key();
        let stored = self.stored_key().is_some();
        let unchecked = stored && store.with(|s| s.settings().get(KEY_UNCHECKED)).ok().flatten().and_then(|v| v.as_bool()).unwrap_or(false);
        let i = self.read();
        json!({
            "provider": i.kind.as_str(),
            "plan": i.plan,
            "model": crate::ai::claude_api::MODEL,
            "key": {
                "present": key.is_some(),
                "stored": stored,
                "source": key.as_ref().map(|(_, s)| s.as_str()),
                "last4": key.as_ref().map(|(k, _)| last4(k)),
                "unchecked": unchecked && key.as_ref().is_some_and(|(_, s)| *s == KeySource::Keychain),
            },
            "env_override": i.cfg.env_key.is_some(),
            // The API can be switched to without pasting a key: a stored or env key, or the stand-in.
            "api_ready": key.is_some() || i.cfg.keyless_api,
        })
    }
}

/// A saved key and its check.
pub struct KeySaved {
    pub check: crate::ai::models::KeyCheck,
    pub unchecked: bool,
}

/// Why a key wasn't saved or forgotten.
#[derive(Debug)]
pub enum KeyError {
    /// Anthropic rejected it.
    Invalid,
    /// The keyring refused (plain copy).
    Keychain(String),
    Other(String),
}

/// Why a switch failed.
#[derive(Debug)]
pub enum SwitchError {
    Refused(Refusal),
    /// The check itself failed (the CLI didn't answer, the store can't be written).
    Check(String),
}

/// The last four characters of a key, the only part ever shown.
pub fn last4(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    chars[chars.len().saturating_sub(4)..].iter().collect()
}

/// The Claude Code CLI to run, if found: a fixed path (tests) only when it exists.
fn claude_bin(cfg: &AiConfig) -> Option<PathBuf> {
    configured_bin(cfg).filter(|p| p.is_file())
}

/// The CLI as configured, for the start-up choice: a fixed path is taken as it is, as before this
/// change (the run itself reports a missing program), so a remembered choice is kept.
fn configured_bin(cfg: &AiConfig) -> Option<PathBuf> {
    match cfg.claude_bin.as_ref()? {
        ClaudeBin::At(p) => Some(p.clone()),
        ClaudeBin::Lookup => crate::core::tools::path(crate::core::tools::Tool::Claude).ok(),
    }
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/ai/status", get(status))
        .route("/api/ai/provider", put(set_provider))
        .route("/api/ai/key", put(put_key).delete(delete_key))
        .route("/api/ai/key/validate", axum::routing::post(validate_key))
}

async fn status(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let st2 = st.clone();
    tokio::task::spawn_blocking(move || {
        Json(st2.ai().full_status_json(st2.store()))
    })
    .await
    .map_err(internal)
}

#[derive(Deserialize, Default)]
struct KeyReq {
    #[serde(default)]
    key: Option<String>,
}

/// A pasted key, trimmed (D2: trimming happens on both sides), or the copy for why it isn't one.
fn clean_key(raw: &str) -> Result<String, &'static str> {
    let k = raw.trim();
    if k.is_empty() {
        return Err("Paste your API key.");
    }
    if k.len() > MAX_KEY || k.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("That doesn't look like an API key.");
    }
    Ok(k.to_string())
}

async fn validate_key(State(st): State<AppState>, body: axum::body::Bytes) -> ApiResult<Json<Value>> {
    let req: KeyReq = if body.is_empty() { KeyReq::default() } else { serde_json::from_slice(&body).map_err(|_| bad("send {key?} as JSON"))? };
    let key = match req.key.as_deref() {
        Some(raw) => Some(clean_key(raw).map_err(bad)?),
        None => None,
    };
    let st2 = st.clone();
    let check = tokio::task::spawn_blocking(move || st2.ai().check(key.as_deref())).await.map_err(internal)?;
    Ok(Json(json!({ "code": check.code, "models": check.models })))
}

async fn put_key(State(st): State<AppState>, Json(req): Json<KeyReq>) -> Result<Json<Value>, Response> {
    let key = clean_key(req.key.as_deref().unwrap_or("")).map_err(|c| bad(c).into_response())?;
    let st2 = st.clone();
    let res = tokio::task::spawn_blocking(move || st2.ai().save_key(&key, st2.store()).map(|saved| (saved, st2.ai().full_status_json(st2.store()))))
        .await
        .map_err(|e| internal(e).into_response())?;
    match res {
        Ok((saved, status)) => Ok(Json(json!({ "code": saved.check.code, "models": saved.check.models, "saved": true, "unchecked": saved.unchecked, "status": status }))),
        Err(KeyError::Invalid) => Err((StatusCode::UNPROCESSABLE_ENTITY, Json(json!({ "error": KEY_INVALID_COPY, "code": "invalid_key", "saved": false }))).into_response()),
        Err(KeyError::Keychain(copy)) => Err((StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "error": copy, "code": "keychain", "saved": false }))).into_response()),
        Err(KeyError::Other(e)) => Err(internal(e).into_response()),
    }
}

async fn delete_key(State(st): State<AppState>) -> Result<Json<Value>, Response> {
    let st2 = st.clone();
    let res = tokio::task::spawn_blocking(move || st2.ai().forget_key(st2.store()).map(|()| st2.ai().full_status_json(st2.store())))
        .await
        .map_err(|e| internal(e).into_response())?;
    match res {
        Ok(status) => Ok(Json(status)),
        Err(KeyError::Keychain(copy)) => Err((StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "error": copy, "code": "keychain" }))).into_response()),
        Err(e) => Err(internal(format!("{e:?}")).into_response()),
    }
}

#[derive(Deserialize)]
struct ProviderReq {
    provider: String,
}

async fn set_provider(State(st): State<AppState>, Json(req): Json<ProviderReq>) -> Result<Json<Value>, Response> {
    let kind = ProviderKind::parse(req.provider.trim()).ok_or_else(|| bad("provider must be api, claude-code or off").into_response())?;
    let st2 = st.clone();
    let res = tokio::task::spawn_blocking(move || st2.ai().switch(kind, st2.store()).map(|()| st2.ai().full_status_json(st2.store())))
        .await
        .map_err(|e| internal(e).into_response())?;
    match res {
        Ok(status) => Ok(Json(status)),
        Err(SwitchError::Refused(r)) => Err(r.into_response()),
        Err(SwitchError::Check(e)) => Err(crate::server::ApiError(StatusCode::BAD_GATEWAY, format!("Couldn't switch the AI provider: {}", e.chars().take(200).collect::<String>())).into_response()),
    }
}
