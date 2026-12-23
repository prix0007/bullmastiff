//! The local user's name and email (the store's `account` row). Required before any
//! state-changing action (first-run gate).

use crate::server::{bad, internal, lock, ApiError, ApiResult, AppState};
use crate::store::SharedStore;
use axum::extract::{Request, State};
use axum::http::{Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Mutex;

pub struct AccountConfig {
    /// profile.toml, for the suggested name and email.
    pub profile: PathBuf,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Account {
    pub name: String,
    pub email: String,
    /// The guided tour was finished or skipped.
    #[serde(default)]
    pub tour_done: bool,
    /// First-run setup is done (desktop-first-run D8). False only for an account saved by the
    /// first-run setup until its Ready step; an account from before this field is done.
    #[serde(default = "yes")]
    pub setup_done: bool,
}

fn yes() -> bool {
    true
}

pub struct AccountState {
    cfg: AccountConfig,
    store: SharedStore,
    current: Mutex<Option<Account>>,
}

impl AccountState {
    /// Load the saved account. One that no longer validates counts as not set (the gate asks again).
    pub fn open(cfg: AccountConfig, store: SharedStore) -> anyhow::Result<Self> {
        let current = store
            .with(|s| s.account().get())?
            .and_then(|saved| validate(&saved.name, &saved.email).ok().map(|v| Account { tour_done: saved.tour_done, setup_done: saved.setup_done, ..v }));
        Ok(AccountState { cfg, store, current: Mutex::new(current) })
    }

    pub fn get(&self) -> Option<Account> {
        lock(&self.current).clone()
    }

    /// profile.toml (the setup status counts its entries).
    pub(crate) fn profile_path(&self) -> &std::path::Path {
        &self.cfg.profile
    }

    /// Forget the account (after everything was deleted): the first-run gate applies again.
    pub(crate) fn forget(&self) {
        *lock(&self.current) = None;
    }

    /// Read the account again from the store (after a restore replaced it).
    pub(crate) fn reload(&self) -> anyhow::Result<()> {
        let saved = self.store.with(|s| s.account().get())?;
        *lock(&self.current) = saved.and_then(|saved| validate(&saved.name, &saved.email).ok().map(|v| Account { tour_done: saved.tour_done, setup_done: saved.setup_done, ..v }));
        Ok(())
    }
}

/// Trimmed, validated account (email lowercased).
pub fn validate(name: &str, email: &str) -> Result<Account, String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() || name.chars().count() > 100 || name.chars().any(char::is_control) {
        return Err("enter your name (up to 100 characters)".into());
    }
    let email = email.trim().to_lowercase();
    let ok = email.len() <= 254
        && !email.chars().any(|c| c.is_whitespace() || c.is_control() || "<>()[],;:\"\\".contains(c))
        && email.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty()
                && !domain.contains('@')
                && domain.contains('.')
                && !domain.starts_with('.')
                && !domain.ends_with('.')
                && !domain.contains("..")
                && domain.rsplit('.').next().is_some_and(|tld| tld.len() >= 2)
        });
    if !ok {
        return Err("enter a valid email address".into());
    }
    Ok(Account { name, email, tour_done: false, setup_done: false })
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/account", get(get_account).put(put_account)).route("/api/account/tour", axum::routing::post(put_tour))
}

fn acct(st: &AppState) -> ApiResult<&AccountState> {
    st.account().ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "accounts are not enabled".into()))
}

async fn get_account(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let a = acct(&st)?;
    Ok(Json(json!({ "account": a.get(), "suggested": suggested(&a.cfg.profile) })))
}

/// The first-run suggestion (desktop-core-portable D5): the name and email the user saved in the
/// profile on this install. Null while the profile is still the blank template, and a placeholder
/// from the template is never suggested, so a fresh install never offers someone else's identity.
fn suggested(profile: &std::path::Path) -> Value {
    let Ok(text) = std::fs::read_to_string(profile) else { return Value::Null };
    if crate::resources::is_blank_profile(&text) {
        return Value::Null;
    }
    let Ok(p) = crate::profile::Profile::load(profile) else { return Value::Null };
    let blank = crate::profile::Profile::parse(crate::resources::blank_profile()).ok();
    let keep = |v: &str, placeholder: Option<&str>| {
        let v = v.trim();
        (!v.is_empty() && Some(v) != placeholder).then(|| v.to_string())
    };
    let name = keep(&p.basics.name, blank.as_ref().map(|b| b.basics.name.as_str()));
    let email = keep(&p.basics.email, blank.as_ref().map(|b| b.basics.email.as_str()));
    if name.is_none() && email.is_none() {
        return Value::Null;
    }
    json!({ "name": name.unwrap_or_default(), "email": email.unwrap_or_default() })
}

/// `{name, email}` saves the account (a new one starts with setup not done), `{setup_done}` alone
/// changes only the flag (desktop-first-run D7), and both together do both.
#[derive(Deserialize)]
struct PutReq {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    setup_done: Option<bool>,
}

async fn put_account(State(st): State<AppState>, Json(req): Json<PutReq>) -> ApiResult<Json<Value>> {
    let a = acct(&st)?;
    let mut cur = lock(&a.current);
    let mut account = match (&req.name, &req.email) {
        (Some(name), Some(email)) => {
            let mut v = validate(name, email).map_err(bad)?;
            v.tour_done = cur.as_ref().is_some_and(|c| c.tour_done);
            v.setup_done = cur.as_ref().is_some_and(|c| c.setup_done);
            v
        }
        (None, None) if req.setup_done.is_some() => cur.clone().ok_or_else(|| ApiError(StatusCode::PRECONDITION_REQUIRED, "Enter your name and email first.".into()))?,
        _ => return Err(bad("send your name and email (or only setup_done)")),
    };
    if let Some(done) = req.setup_done {
        account.setup_done = done;
    }
    write_account(a, &account)?;
    *cur = Some(account.clone());
    Ok(Json(json!({ "ok": true, "account": account })))
}

fn write_account(a: &AccountState, account: &Account) -> ApiResult<()> {
    a.store.with(|s| s.account().put(account)).map_err(internal)
}

#[derive(Deserialize)]
struct TourReq {
    done: bool,
}

async fn put_tour(State(st): State<AppState>, Json(req): Json<TourReq>) -> ApiResult<Json<Value>> {
    let a = acct(&st)?;
    let mut cur = lock(&a.current);
    let mut account = cur.clone().ok_or_else(|| ApiError(StatusCode::PRECONDITION_REQUIRED, "Enter your name and email first.".into()))?;
    account.tour_done = req.done;
    write_account(a, &account)?;
    *cur = Some(account);
    Ok(Json(json!({ "ok": true, "tour_done": req.done })))
}

/// Routes the first-run gate lets through without an account: saving it, and restoring a backup
/// or another data folder (desktop-first-run D3; those routes refuse a data folder in use).
const UNGATED: &[&str] = &["/api/account", "/api/import", "/api/import/folder"];

/// First-run gate: until a name and email are saved, only reads, saving the account and restoring a
/// backup are allowed.
pub async fn gate(State(st): State<AppState>, req: Request, next: Next) -> Response {
    let mutating = !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS);
    if mutating && req.uri().path().starts_with("/api/") && !UNGATED.contains(&req.uri().path()) {
        if let Some(a) = st.account() {
            if a.get().is_none() {
                return ApiError(StatusCode::PRECONDITION_REQUIRED, "Enter your name and email first (the welcome screen or Settings → Account).".into())
                    .into_response();
            }
        }
    }
    next.run(req).await
}
