//! Local tools (desktop-security-hardening D6): which external programs the app will run, from where.
//!
//! - `GET /api/tools/status`: `{tools: [{tool, label, status, path, source, version, detail}], latex}`,
//!   one row per tool (`status`: found, missing or unsafe; `source`: override, bundled, known or path),
//!   and the PDF engine's warm-up (`latex`: `{state: idle|downloading|ready|missing|error, files,
//!   total, bytes, code, message}`; desktop-first-run D7). The HUD polls it every second while
//!   `latex.state` is `downloading`.
//! - `POST /api/tools/latex/warmup`: start the warm-up, or join the running one (202 with `latex`).
//! - `DELETE /api/tools/latex/warmup`: cancel it (the partial cache is kept); answers `latex`.
//! - `POST /api/tools/rescan`: forget the process's cached lookups (after installing a tool) and
//!   answer the fresh status. The resume chat follows the new `claude` lookup too.
//! - `GET /api/tools/pdf-text`: the PDF text reader (desktop-core-portable D6): `{setting, active,
//!   message, backends: [{name, label, status, path, detail}]}`. `active` is null and `message`
//!   says so when no reader works.
//! - `PUT /api/tools/pdf-text {backend: auto|pdftotext|pdfium}`: save the choice (setting
//!   `pdf_text.backend`) and answer the fresh status.

use crate::core::{latex_warmup, pdf_text, tools};
use crate::server::{bad, internal, ApiResult, AppState};
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/tools/status", get(status))
        .route("/api/tools/rescan", post(rescan))
        .route("/api/tools/latex/warmup", post(warmup_start).delete(warmup_cancel))
        .route("/api/tools/pdf-text", get(pdf_text_status).put(pdf_text_save))
}

/// The PDF text reader saved in `store`, if any (an unknown value counts as none).
fn saved_pdf_text(store: &crate::store::SharedStore) -> Option<pdf_text::Backend> {
    let saved = store.with(|s| s.settings().get(pdf_text::SETTING_KEY)).ok().flatten();
    saved.as_ref().and_then(Value::as_str).and_then(pdf_text::Backend::parse)
}

/// The saved PDF text reader becomes this process's (at startup). Nothing saved keeps `auto`.
pub fn load_pdf_text_setting(store: &crate::store::SharedStore) {
    if let Some(b) = saved_pdf_text(store) {
        pdf_text::set_preference(b);
    }
}

/// Loading Pdfium and resolving pdftotext touch the disk: off the async workers. `setting` is
/// this data folder's saved choice.
async fn pdf_text_current(st: &AppState) -> ApiResult<Json<Value>> {
    let mut s = tokio::task::spawn_blocking(pdf_text::status).await.map_err(internal)?;
    s.setting = saved_pdf_text(st.store()).unwrap_or_default();
    Ok(Json(serde_json::to_value(s).map_err(internal)?))
}

async fn pdf_text_status(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    pdf_text_current(&st).await
}

#[derive(Deserialize)]
struct PdfTextReq {
    backend: String,
}

async fn pdf_text_save(State(st): State<AppState>, Json(req): Json<PdfTextReq>) -> ApiResult<Json<Value>> {
    let b = pdf_text::Backend::parse(&req.backend).ok_or_else(|| bad("Choose Automatic, pdftotext or Pdfium."))?;
    st.store().with(|s| s.settings().set(pdf_text::SETTING_KEY, &json!(b.as_str()))).map_err(internal)?;
    pdf_text::set_preference(b);
    pdf_text_current(&st).await
}

/// The lookups and `--version` runs touch the disk and spawn programs: off the async workers.
async fn current() -> ApiResult<Json<Value>> {
    let (rows, latex) = tokio::task::spawn_blocking(|| (tools::status(), latex_warmup::global().status())).await.map_err(internal)?;
    Ok(Json(json!({ "tools": rows, "latex": latex })))
}

/// The warm-up's status after starting (or joining) it. Its run is on its own thread.
async fn warmup_start() -> ApiResult<(StatusCode, Json<Value>)> {
    let s = tokio::task::spawn_blocking(|| latex_warmup::global().start()).await.map_err(internal)?;
    Ok((StatusCode::ACCEPTED, Json(serde_json::to_value(s).map_err(internal)?)))
}

async fn warmup_cancel() -> ApiResult<Json<Value>> {
    let s = tokio::task::spawn_blocking(|| {
        let w = latex_warmup::global();
        w.cancel();
        w.status()
    })
    .await
    .map_err(internal)?;
    Ok(Json(serde_json::to_value(s).map_err(internal)?))
}

async fn status() -> ApiResult<Json<Value>> {
    current().await
}

async fn rescan(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    tools::rescan();
    let fresh = current().await?;
    // The status run filled the cache, so this lookup is in memory.
    st.ai().refresh_claude();
    Ok(fresh)
}
