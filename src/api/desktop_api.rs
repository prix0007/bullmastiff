//! The HUD's desktop routes (desktop-shell-macos D2, D4, D7, D11).
//!
//! - `GET /api/backups/pre-update`, `POST /api/backups/pre-update/verify` and `.../restore`:
//!   Settings → Privacy & data → Restore from a pre-update backup. A restore is staged and runs
//!   when the server next opens the folder: the desktop app restarts its server by itself (through
//!   [`set_restart_hook`]); `resume serve` answers `restart: "manual"`.
//! - `GET /api/diagnostics/report`: Diagnostics → Copy report ([`crate::core::crash::report`]).
//! - `POST /api/desktop/pick-folder`, `/pick-file`, `/reveal-download`, `GET`/`PUT
//!   /api/desktop/autostart`, `GET`/`PUT /api/desktop/update` and its `/check` and `/install`: answered
//!   by the desktop shell through [`set_bridge`], so the HUD page never gets native IPC. Without
//!   the shell (a browser build) they are 404 and the HUD falls back to a path field or a file input.

use crate::server::{bad, internal, ApiError, ApiResult, AppState};
use crate::store::pre_update;
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, RwLock};

/// A native picker's answer: the chosen path, or None when cancelled.
pub type Pick = Pin<Box<dyn Future<Output = Option<PathBuf>> + Send>>;

/// The answer to "Restart to update": why not, in words for the user.
pub type Install = Pin<Box<dyn Future<Output = Result<(), String>> + Send>>;

/// What the desktop shell does for the HUD.
pub trait DesktopBridge: Send + Sync {
    fn pick_folder(&self, title: Option<String>) -> Pick;
    /// `extensions` without dots ("pdf"); empty for any file.
    fn pick_file(&self, title: Option<String>, extensions: Vec<String>) -> Pick;
    /// Open at login (the LaunchAgent) is on.
    fn autostart(&self) -> anyhow::Result<bool>;
    /// Turn Open at login on or off; answers the new state.
    fn set_autostart(&self, on: bool) -> anyhow::Result<bool>;
    /// Show the newest downloaded file in Finder. The page never names a path.
    fn reveal_download(&self) -> anyhow::Result<()>;
    /// `{state, current, version, percent, auto, error}`.
    fn update_status(&self) -> Value;
    /// Turn automatic updates on or off.
    fn set_auto_update(&self, on: bool) -> anyhow::Result<()>;
    /// Look for an update in the background.
    fn check_update(&self);
    /// Install the downloaded update and restart the app.
    fn install_update(&self) -> Install;
}

/// Restarts the server (the desktop app's; after a staged restore).
pub type RestartHook = Arc<dyn Fn() + Send + Sync>;

static BRIDGE: RwLock<Option<Arc<dyn DesktopBridge>>> = RwLock::new(None);
static RESTART: RwLock<Option<RestartHook>> = RwLock::new(None);

/// Installed by the desktop app; None in a browser build.
pub fn set_bridge(bridge: Option<Arc<dyn DesktopBridge>>) {
    *BRIDGE.write().unwrap_or_else(|e| e.into_inner()) = bridge;
}

fn bridge() -> ApiResult<Arc<dyn DesktopBridge>> {
    BRIDGE.read().unwrap_or_else(|e| e.into_inner()).clone().ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "only in the desktop app".into()))
}

/// Installed by the desktop app: restart the server (it applies a staged restore on the way up).
pub fn set_restart_hook(hook: Option<RestartHook>) {
    *RESTART.write().unwrap_or_else(|e| e.into_inner()) = hook;
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/backups/pre-update", get(list))
        .route("/api/backups/pre-update/verify", post(verify))
        .route("/api/backups/pre-update/restore", post(restore))
        .route("/api/diagnostics/report", get(report))
        .route("/api/desktop/pick-folder", post(pick_folder))
        .route("/api/desktop/pick-file", post(pick_file))
        .route("/api/desktop/autostart", get(autostart).put(set_autostart))
        .route("/api/desktop/reveal-download", post(reveal_download))
        .route("/api/desktop/update", get(update_status).put(set_auto_update))
        .route("/api/desktop/update/check", post(check_update))
        .route("/api/desktop/update/install", post(install_update))
}

fn data_dir(st: &AppState) -> ApiResult<PathBuf> {
    st.privacy().map(|p| p.data_dir().to_path_buf()).ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "backups are not enabled".into()))
}

async fn list(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let dir = data_dir(&st)?;
    let backups = tokio::task::spawn_blocking(move || pre_update::list(&dir)).await.map_err(internal)?.map_err(internal)?;
    Ok(Json(json!({ "backups": backups })))
}

#[derive(Deserialize)]
struct Named {
    name: String,
}

fn check_name(name: &str) -> ApiResult<()> {
    let ok = name.starts_with(pre_update::PREFIX) && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if ok {
        Ok(())
    } else {
        Err(bad("not a pre-update backup"))
    }
}

async fn verify(State(st): State<AppState>, Json(b): Json<Named>) -> ApiResult<Json<Value>> {
    check_name(&b.name)?;
    let dir = data_dir(&st)?;
    let v = tokio::task::spawn_blocking(move || pre_update::verify(&dir, &b.name))
        .await
        .map_err(internal)?
        .map_err(|e| bad(format!("This backup can't be used: {e:#}")))?;
    Ok(Json(json!({ "ok": true, "name": v.name, "schema_version": v.schema_version, "tables": v.tables, "rows": v.rows })))
}

async fn restore(State(st): State<AppState>, Json(b): Json<Named>) -> ApiResult<Json<Value>> {
    check_name(&b.name)?;
    let dir = data_dir(&st)?;
    let name = b.name.clone();
    tokio::task::spawn_blocking(move || pre_update::stage_restore(&dir, &name))
        .await
        .map_err(internal)?
        .map_err(|e| bad(format!("This backup can't be used: {e:#}")))?;
    eprintln!("A restore from the pre-update backup {} is staged", b.name);
    let hook = RESTART.read().unwrap_or_else(|e| e.into_inner()).clone();
    let restart = match hook {
        Some(h) => {
            // After this response is on its way: the restart stops this server.
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                h();
            });
            "automatic"
        }
        None => "manual",
    };
    Ok(Json(json!({ "staged": true, "name": b.name, "restart": restart })))
}

async fn report() -> ApiResult<Json<Value>> {
    let text = tokio::task::spawn_blocking(|| crate::core::crash::report(crate::core::crash::logs_dir().as_deref())).await.map_err(internal)?;
    Ok(Json(json!({ "text": text })))
}

#[derive(Deserialize)]
struct PickBody {
    title: Option<String>,
    #[serde(default)]
    extensions: Vec<String>,
}

fn path_json(p: Option<PathBuf>) -> Json<Value> {
    Json(json!({ "path": p.map(|p| p.to_string_lossy().into_owned()) }))
}

// A JSON body is required (not optional), so a CORS-simple POST can't open a picker.
async fn pick_folder(Json(body): Json<PickBody>) -> ApiResult<Json<Value>> {
    let b = bridge()?;
    let PickBody { title, .. } = body;
    Ok(path_json(b.pick_folder(title).await))
}

async fn pick_file(Json(body): Json<PickBody>) -> ApiResult<Json<Value>> {
    let b = bridge()?;
    let PickBody { title, extensions } = body;
    let extensions = extensions.into_iter().map(|e| e.trim_start_matches('.').to_string()).filter(|e| !e.is_empty() && e.chars().all(|c| c.is_ascii_alphanumeric())).collect();
    Ok(path_json(b.pick_file(title, extensions).await))
}

async fn autostart() -> ApiResult<Json<Value>> {
    let b = bridge()?;
    let on = tokio::task::spawn_blocking(move || b.autostart()).await.map_err(internal)?.map_err(internal)?;
    Ok(Json(json!({ "enabled": on })))
}

#[derive(Deserialize)]
struct Toggle {
    enabled: bool,
}

async fn set_autostart(Json(t): Json<Toggle>) -> ApiResult<Json<Value>> {
    let b = bridge()?;
    let on = tokio::task::spawn_blocking(move || b.set_autostart(t.enabled))
        .await
        .map_err(internal)?
        .map_err(|e| internal(format!("Couldn't change Open at login: {e:#}")))?;
    Ok(Json(json!({ "enabled": on })))
}

/// An empty JSON object: required, so a CORS-simple POST does nothing.
#[derive(Deserialize)]
struct Empty {}

async fn reveal_download(Json(_): Json<Empty>) -> ApiResult<Json<Value>> {
    let b = bridge()?;
    tokio::task::spawn_blocking(move || b.reveal_download()).await.map_err(internal)?.map_err(|e| ApiError(StatusCode::NOT_FOUND, format!("{e:#}")))?;
    Ok(Json(json!({ "ok": true })))
}

async fn update_status() -> ApiResult<Json<Value>> {
    Ok(Json(bridge()?.update_status()))
}

async fn set_auto_update(Json(t): Json<Toggle>) -> ApiResult<Json<Value>> {
    let b = bridge()?;
    b.set_auto_update(t.enabled).map_err(|e| internal(format!("Couldn't change automatic updates: {e:#}")))?;
    Ok(Json(b.update_status()))
}

async fn check_update(Json(_): Json<Empty>) -> ApiResult<Json<Value>> {
    let b = bridge()?;
    b.check_update();
    Ok(Json(b.update_status()))
}

async fn install_update(Json(_): Json<Empty>) -> ApiResult<Json<Value>> {
    let b = bridge()?;
    b.install_update().await.map_err(|m| ApiError(StatusCode::CONFLICT, m))?;
    Ok(Json(json!({ "ok": true })))
}
