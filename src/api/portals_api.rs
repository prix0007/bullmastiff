//! Settings → Job sources: the job portals catalogue with each portal's switch, access mode and
//! last fetch (`GET /api/portals`, `PUT /api/portals/:id`).

use crate::matching::preferences::Preferences;
use crate::portals::{self, CATEGORIES};
use crate::server::{bad, internal, ApiError, ApiResult, AppState};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::StatusCode;
use axum::routing::{get, put};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

const MAX_BODY: usize = 1024;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/portals", get(list))
        .route("/api/portals/{id}", put(switch).layer(DefaultBodyLimit::max(MAX_BODY)))
}

/// The preferences and profile text the defaults read.
fn context(st: &AppState) -> ApiResult<(Preferences, String)> {
    let (prefs, _) = crate::preferences_api::current(st).map_err(internal)?;
    let profile = st.jobsearch().map(|j| j.profile_text()).unwrap_or_default();
    Ok((prefs, profile))
}

fn view(st: &AppState, only: Option<&str>) -> ApiResult<Value> {
    let (prefs, profile) = context(st)?;
    let (overrides, statuses) = st.store().with(|db| Ok((portals::overrides(db)?, portals::statuses(db)?))).map_err(internal)?;
    let enabled = portals::enabled_ids(&overrides, &prefs, &profile);
    let items: Vec<Value> = portals::catalogue()
        .iter()
        .filter(|p| only.is_none_or(|id| p.id == id))
        .map(|p| {
            let mut v = serde_json::to_value(p).unwrap_or_else(|_| json!({}));
            v["enabled"] = json!(enabled.contains(&p.id));
            v["default_enabled"] = json!(portals::default_enabled(p, &prefs, &profile));
            v["status"] = statuses.get(&p.id).map(|s| json!(s)).unwrap_or(Value::Null);
            v
        })
        .collect();
    Ok(json!({ "categories": CATEGORIES, "enabled_count": enabled.len(), "portals": items }))
}

async fn list(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let st2 = st.clone();
    let v = tokio::task::spawn_blocking(move || view(&st2, None)).await.map_err(internal)??;
    Ok(Json(v))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SwitchReq {
    enabled: bool,
}

async fn switch(State(st): State<AppState>, Path(id): Path<String>, body: Bytes) -> ApiResult<Json<Value>> {
    if id.len() > 80 || portals::portal(&id).is_none() {
        return Err(ApiError(StatusCode::NOT_FOUND, "no such job portal".into()));
    }
    let req: SwitchReq = serde_json::from_slice(&body).map_err(|e| bad(format!("enabled: {}", e.to_string().chars().take(120).collect::<String>())))?;
    st.store().with(|db| portals::set_enabled(db, &id, req.enabled)).map_err(internal)?;
    let st2 = st.clone();
    let v = tokio::task::spawn_blocking(move || view(&st2, Some(&id))).await.map_err(internal)??;
    Ok(Json(json!({ "portal": v["portals"][0], "enabled_count": v["enabled_count"] })))
}
