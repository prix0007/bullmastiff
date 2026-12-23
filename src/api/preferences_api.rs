//! Job preferences (Settings → Preferences): `GET/PUT /api/preferences`. Validated on the server;
//! a rejected save names the field and leaves the stored preferences unchanged.

use crate::jobs::salary::CURRENCIES;
use crate::matching::eligibility::{ProfilePlaces, UserRegions};
use crate::matching::preferences::{Level, PrefError, Preferences};
use crate::server::{internal, ApiResult, AppState};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Value};

/// Far above the largest valid preferences (every list full, every entry at its length limit).
pub const MAX_PREFERENCES_BODY: usize = 32 * 1024;

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/preferences", get(get_prefs).put(put_prefs).layer(DefaultBodyLimit::max(MAX_PREFERENCES_BODY)))
}

/// The saved preferences, or the effective defaults when none are saved (D15: Claude ranking on
/// when Claude is connected, unless `RESUME_RERANK_DEFAULT=off`).
///
/// The profile's places come along (never saved): with no saved work regions or locations, where
/// the user can work falls back to them (fix-d, [`UserRegions::resolve`]).
pub fn current(st: &AppState) -> anyhow::Result<(Preferences, bool)> {
    // Saved fields over the effective defaults: a field never saved (the first assistant change
    // saves only what it changes, harden-assistant H7) keeps its default, the rerank's included.
    let defaults = Preferences::default_for(connected(st));
    let (mut p, saved) = match st.store().with(|s| s.preferences().get_over(&defaults))? {
        Some(p) => (p, true),
        None => (defaults, false),
    };
    p.profile_places = profile_places(st);
    Ok((p, saved))
}

/// The profile's location and most recent role's location; none when the profile can't be read.
fn profile_places(st: &AppState) -> ProfilePlaces {
    st.jobsearch().and_then(|j| crate::profile::Profile::load(j.profile_path()).ok()).map(|p| ProfilePlaces::of(&p)).unwrap_or_default()
}

/// Where the user can work as the filter and the score see it, and where that came from:
/// `{ "codes": ["IN"], "basis": "profile_location", "place": "Bengaluru" }` (GET /api/preferences,
/// a search and a refilter).
pub fn regions_in_use(p: &Preferences) -> Value {
    let u = UserRegions::resolve(p);
    json!({ "codes": u.codes, "basis": u.basis, "place": u.place })
}

/// `RESUME_RERANK_DEFAULT=off` (the shared E2E server): new users get the ranking off and the
/// one-time offer is never shown.
pub fn rerank_default_off() -> bool {
    std::env::var("RESUME_RERANK_DEFAULT").is_ok_and(|v| v.trim() == "off")
}

/// The work regions the eligibility filter infers when `work_regions` is empty: from `locations`
/// (Bengaluru -> IN), else from the profile (shown with where they came from, `regions_in_use`).
fn inferred_regions(p: &Preferences) -> Vec<String> {
    UserRegions::resolve(p).codes
}

fn rejected(field: &str, message: String) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": message, "field": field }))).into_response()
}

impl IntoResponse for PrefError {
    fn into_response(self) -> Response {
        rejected(&self.field, self.to_string())
    }
}

/// serde's "unknown field `x`, expected one of ..." names the field; other errors don't.
fn parse_error(e: &serde_json::Error) -> Response {
    let text = e.to_string();
    if let Some(rest) = text.split_once("unknown field `").map(|(_, r)| r) {
        let field = rest.split('`').next().unwrap_or_default().chars().take(80).collect::<String>();
        return rejected(&field, format!("{field}: not a preference this version knows"));
    }
    let detail = text.split(" at line ").next().unwrap_or(&text).chars().take(200).collect::<String>();
    (StatusCode::BAD_REQUEST, Json(json!({ "error": format!("preferences must be a JSON object of known fields ({detail})") }))).into_response()
}

/// Whether a Claude provider is connected (for the rerank).
pub(crate) fn connected(st: &AppState) -> bool {
    st.ai_provider().is_some()
}

async fn get_prefs(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let (p, saved) = current(&st).map_err(internal)?;
    let used = st.store().with(|s| s.rerank().used(&crate::matching::rerank::today_utc())).map_err(internal)?;
    let levels = [Level::Intern, Level::Junior, Level::Mid, Level::Senior, Level::Staff, Level::Principal];
    let c = connected(&st);
    let mut out = json!({
        "preferences": p,
        "saved": saved,
        "defaults": Preferences::default_for(c),
        "currencies": CURRENCIES,
        "levels": levels,
        "rerank_usage": { "used": used, "cap": p.rerank.daily_cap, "connected": c },
    });
    if p.work_regions.is_empty() {
        out["work_regions_inferred"] = json!(inferred_regions(&p));
    }
    out["regions_in_use"] = regions_in_use(&p);
    Ok(Json(out))
}

async fn put_prefs(State(st): State<AppState>, body: Bytes) -> Response {
    if body.iter().all(u8::is_ascii_whitespace) {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "send the preferences as a JSON object" }))).into_response();
    }
    let p: Preferences = match serde_json::from_slice(&body) {
        Ok(p) => p,
        Err(e) => return parse_error(&e),
    };
    let p = match p.validate() {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };
    match st.store().with(|s| s.preferences().set(&p)) {
        Ok(()) => Json(json!({ "ok": true, "preferences": p, "saved": true })).into_response(),
        Err(e) => internal(e).into_response(),
    }
}
