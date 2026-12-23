//! Settings → Job sources → Aggregators (job-index phase E): Adzuna and Jooble keys (in the
//! system keychain only), a test search, and the place their searches name. No response ever carries a
//! key.
//!
//! - `GET /api/aggregators` providers (status, sign-up link, attribution), the place, countries
//! - `PUT /api/aggregators/config {location, country}`
//! - `PUT /api/aggregators/{id}/key {fields}` save (400 names the field)
//! - `DELETE /api/aggregators/{id}/key` remove: off, its listings closed
//! - `POST /api/aggregators/{id}/test` one search now (the words of the latest refresh query, or
//!   "software developer"); counts toward the day's budget

use crate::jobs::aggregators::{self, AggConfig, Provider, ADZUNA_COUNTRIES};
use crate::server::{internal, ApiError, AppState};
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde_json::{json, Value};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/aggregators", get(list))
        .route("/api/aggregators/config", put(set_config))
        .route("/api/aggregators/{id}/key", put(save_key).delete(remove_key))
        .route("/api/aggregators/{id}/test", post(test))
}

fn field_error(status: StatusCode, field: &str, message: impl Into<String>) -> Response {
    (status, Json(json!({ "error": message.into(), "field": field }))).into_response()
}

fn not_enabled() -> Response {
    ApiError(StatusCode::NOT_FOUND, "the job aggregators are not enabled".into()).into_response()
}

fn provider(id: &str) -> Result<Provider, Response> {
    Provider::parse(id).ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "There's no such aggregator (Adzuna and Jooble are supported).".into()).into_response())
}

/// The profile's location (the default place).
fn profile_location(st: &AppState) -> Option<String> {
    let c = st.companies()?;
    let (_, _, _, paths) = c.parts();
    paths?.load().ok().and_then(|(p, _)| p.basics.location)
}

fn place(st: &AppState) -> anyhow::Result<AggConfig> {
    let loc = profile_location(st);
    st.store().with(|db| aggregators::config(db, loc.as_deref()))
}

fn views(st: &AppState) -> anyhow::Result<Value> {
    let c = st.companies().ok_or_else(|| anyhow::anyhow!("not enabled"))?;
    let a = c.aggregators().ok_or_else(|| anyhow::anyhow!("not enabled"))?;
    let cfg = place(st)?;
    let providers = st.store().with(|db| Provider::ALL.into_iter().map(|p| a.view(db, p, &cfg.country)).collect::<anyhow::Result<Vec<_>>>())?;
    Ok(json!({ "providers": providers, "config": cfg, "countries": ADZUNA_COUNTRIES.iter().map(|(k, _)| *k).collect::<Vec<_>>() }))
}

async fn list(State(st): State<AppState>) -> Response {
    if st.companies().and_then(|c| c.aggregators()).is_none() {
        return not_enabled();
    }
    match tokio::task::spawn_blocking(move || views(&st)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => internal(e).into_response(),
        Err(e) => internal(e).into_response(),
    }
}

async fn set_config(State(st): State<AppState>, body: Bytes) -> Response {
    if st.companies().and_then(|c| c.aggregators()).is_none() {
        return not_enabled();
    }
    let Ok(c) = serde_json::from_slice::<AggConfig>(&body) else { return field_error(StatusCode::BAD_REQUEST, "location", "Send {\"location\": ..., \"country\": ...}.") };
    match st.store().with(|db| Ok(aggregators::set_config(db, &c))) {
        Ok(Ok(c)) => Json(json!({ "ok": true, "config": c })).into_response(),
        Ok(Err((field, msg))) => field_error(StatusCode::BAD_REQUEST, field, msg),
        Err(e) => internal(e).into_response(),
    }
}

async fn save_key(State(st): State<AppState>, Path(id): Path<String>, body: Bytes) -> Response {
    let Some(a) = st.companies().and_then(|c| c.aggregators()) else { return not_enabled() };
    let p = match provider(&id) {
        Ok(p) => p,
        Err(r) => return r,
    };
    if body.len() > 4096 {
        return field_error(StatusCode::BAD_REQUEST, "body", "That is too long for a key.");
    }
    let Ok(Value::Object(fields)) = serde_json::from_slice::<Value>(&body) else { return field_error(StatusCode::BAD_REQUEST, "body", "Send the key fields as a JSON object.") };
    let st2 = st.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<Result<Value, (String, String)>> {
        if let Err(e) = st2.store().with(|db| Ok(a.save_key(db, p, &fields)))? {
            return Ok(Err(e));
        }
        let cfg = place(&st2)?;
        let view = st2.store().with(|db| a.view(db, p, &cfg.country))?;
        Ok(Ok(json!({ "ok": true, "provider": view })))
    })
    .await;
    match res {
        Ok(Ok(Ok(v))) => Json(v).into_response(),
        Ok(Ok(Err((field, msg)))) => field_error(StatusCode::BAD_REQUEST, &field, msg),
        Ok(Err(e)) => internal(e).into_response(),
        Err(e) => internal(e).into_response(),
    }
}

async fn remove_key(State(st): State<AppState>, Path(id): Path<String>) -> Response {
    let Some(a) = st.companies().and_then(|c| c.aggregators()) else { return not_enabled() };
    let p = match provider(&id) {
        Ok(p) => p,
        Err(r) => return r,
    };
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let closed = st.store().with(|db| a.remove_key(db, p, crate::tracker::now_ms()))?;
        let cfg = place(&st)?;
        let view = st.store().with(|db| a.view(db, p, &cfg.country))?;
        Ok(json!({ "ok": true, "closed": closed, "provider": view }))
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => internal(e).into_response(),
        Err(e) => internal(e).into_response(),
    }
}

async fn test(State(st): State<AppState>, Path(id): Path<String>) -> Response {
    let Some(a) = st.companies().and_then(|c| c.aggregators()) else { return not_enabled() };
    let p = match provider(&id) {
        Ok(p) => p,
        Err(r) => return r,
    };
    if !a.configured(p) {
        return ApiError(StatusCode::CONFLICT, format!("Add your {} key first.", p.label())).into_response();
    }
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<Result<Value, String>> {
        let c = st.companies().expect("enabled");
        let (store, sources, ep, _) = c.parts();
        let cfg = place(&st)?;
        let q = store.with(crate::jobs::index::refresh_queries)?.into_iter().next().unwrap_or_else(|| "software developer".into());
        let found = a.search(&store, sources.as_ref(), &ep, p, &cfg, &q, crate::tracker::now_ms(), true);
        let view = store.with(|db| a.view(db, p, &cfg.country))?;
        Ok(match found {
            Ok(f) => {
                let f = f.unwrap_or(aggregators::Found { listings: 0, new: 0 });
                Ok(json!({ "ok": true, "query": q, "listings": f.listings, "new": f.new, "provider": view }))
            }
            Err(e) => Err(format!("{e:#}")),
        })
    })
    .await;
    match res {
        Ok(Ok(Ok(v))) => Json(v).into_response(),
        Ok(Ok(Err(msg))) => ApiError(StatusCode::BAD_GATEWAY, msg).into_response(),
        Ok(Err(e)) => internal(e).into_response(),
        Err(e) => internal(e).into_response(),
    }
}
