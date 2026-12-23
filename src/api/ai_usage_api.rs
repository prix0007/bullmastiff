//! AI usage, models and the monthly cap (desktop-ai-provider D4, D6):
//!
//! - `GET /api/ai/usage[?range=today|month]`: the estimate for today and this month, the prices'
//!   date, the cap and whether it is reached. With `range`, only that window (flat).
//! - `GET /api/ai/settings`: `{model, background_model, offered, monthly_cap_usd}`.
//! - `PUT /api/ai/settings`: any of those three fields; `null` clears the background model or the
//!   cap. A rejected save changes nothing.

use crate::ai::models::{self, AiModels, OFFERED};
use crate::ai::usage;
use crate::server::{bad, internal, ApiResult, AppState};
use axum::extract::{DefaultBodyLimit, Query, State};
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Map, Value};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/ai/usage", get(get_usage))
        .route("/api/ai/settings", get(get_settings).put(put_settings).layer(DefaultBodyLimit::max(4 * 1024)))
}

#[derive(Deserialize)]
struct UsageQuery {
    range: Option<String>,
}

async fn get_usage(State(st): State<AppState>, Query(q): Query<UsageQuery>) -> ApiResult<Json<Value>> {
    let mut v = usage::summary(st.store(), crate::tracker::now_ms()).map_err(internal)?;
    let Some(range) = q.range else { return Ok(Json(v)) };
    if range != "today" && range != "month" {
        return Err(bad("range must be today or month"));
    }
    let mut flat = v[range.as_str()].as_object().cloned().unwrap_or_default();
    for k in ["as_of", "source", "cap", "unknown_models", "notes"] {
        flat.insert(k.into(), v[k].take());
    }
    Ok(Json(Value::Object(flat)))
}

fn settings_json(st: &AppState) -> ApiResult<Value> {
    let m = models::load(st.store()).map_err(internal)?;
    let cap = usage::cap(st.store()).map_err(internal)?;
    Ok(json!({ "model": m.model, "background_model": m.background_model, "offered": OFFERED, "monthly_cap_usd": cap }))
}

async fn get_settings(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    settings_json(&st).map(Json)
}

async fn put_settings(State(st): State<AppState>, Json(body): Json<Map<String, Value>>) -> ApiResult<Json<Value>> {
    if let Some(k) = body.keys().find(|k| !["model", "background_model", "monthly_cap_usd"].contains(&k.as_str())) {
        return Err(bad(format!("unknown setting {k}")));
    }
    let mut m = models::load(st.store()).map_err(internal)?;
    if let Some(v) = body.get("model") {
        m.model = v.as_str().ok_or_else(|| bad("model must be one of the offered models"))?.to_string();
    }
    if let Some(v) = body.get("background_model") {
        m.background_model = match v {
            Value::Null => None,
            Value::String(s) if s == "none" => None,
            Value::String(s) => Some(s.clone()),
            _ => return Err(bad("background_model must be one of the offered models or null")),
        };
    }
    let cap = match body.get("monthly_cap_usd") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(v) => Some(Some(v.as_f64().ok_or_else(|| bad("monthly_cap_usd must be a number of dollars or null"))?)),
    };
    // Check everything before writing anything.
    let valid = AiModels { ..m.clone() };
    if let Some(bad_model) = std::iter::once(&valid.model).chain(valid.background_model.as_ref()).find(|x| !OFFERED.contains(&x.as_str())) {
        return Err(bad(format!("{bad_model} is not one of the offered models ({})", OFFERED.join(", "))));
    }
    if let Some(Some(c)) = cap {
        if !(c.is_finite() && c > 0.0 && c <= usage::MAX_CAP_USD) {
            return Err(bad(format!("the monthly limit must be between $0.01 and ${:.0}", usage::MAX_CAP_USD)));
        }
    }
    models::save(st.store(), &m).map_err(|e| bad(e.to_string()))?;
    if let Some(c) = cap {
        usage::set_cap(st.store(), c).map_err(|e| bad(e.to_string()))?;
    }
    settings_json(&st).map(Json)
}
