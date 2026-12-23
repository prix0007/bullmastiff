//! Settings → Job sources → "Read hard pages" (desktop-security-hardening D5): whether the job-link
//! fetch fallback may open the separate auto-apply browser (`GET`/`PUT /api/fetch-fallback`,
//! `{"on": bool}`). Off by default; stored as `fetch.browser_fallback = "apply_profile"`.

use crate::apply::snapshot;
use crate::server::{bad, internal, ApiResult, AppState};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

const MAX_BODY: usize = 256;

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/fetch-fallback", get(read).put(write).layer(DefaultBodyLimit::max(MAX_BODY)))
}

async fn read(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let on = st.store().with(snapshot::read_setting).map_err(internal)?;
    Ok(Json(json!({ "on": on })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Req {
    on: bool,
}

async fn write(State(st): State<AppState>, body: Bytes) -> ApiResult<Json<Value>> {
    let req: Req = serde_json::from_slice(&body).map_err(|e| bad(format!("on: {}", e.to_string().chars().take(120).collect::<String>())))?;
    st.store().with(|s| snapshot::write_setting(s, req.on)).map_err(internal)?;
    snapshot::set_enabled(req.on);
    Ok(Json(json!({ "on": req.on })))
}
