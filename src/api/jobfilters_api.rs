//! `GET /api/jobs/filter-options` (D8): what the Jobs filter bar and the Preferences fields can
//! offer: the gazetteer regions, the date windows, work modes, employment types, the feed sources
//! plus "watchlist", the currencies and the seniority levels. Static apart from the catalogue.

use crate::jobs::salary::CURRENCIES;
use crate::matching::preferences::{EmploymentType, Level, PostedWithin, WorkMode};
use crate::portals::{catalogue, Access};
use crate::server::{ApiResult, AppState};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Value};

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/jobs/filter-options", get(options))
}

async fn options() -> ApiResult<Json<Value>> {
    Ok(Json(filter_options()))
}

/// The filter options (see the module docs): every gazetteer country, then every region group
/// with its members (WORLDWIDE has none: it covers every country).
pub fn filter_options() -> Value {
    let g = crate::matching::eligibility::gazetteer();
    let mut regions: Vec<Value> = g.countries().map(|c| json!({ "code": c.code, "label": c.label, "kind": "country" })).collect();
    regions.extend(g.groups().map(|gr| {
        if gr.members.is_empty() {
            json!({ "code": gr.code, "label": gr.label, "kind": "group" })
        } else {
            json!({ "code": gr.code, "label": gr.label, "kind": "group", "members": gr.members })
        }
    }));
    let mut sources: Vec<Value> = catalogue().iter().filter(|p| p.access == Access::Feed).map(|p| json!({ "id": p.id, "label": p.name })).collect();
    sources.push(json!({ "id": "watchlist", "label": "Your company watchlist" }));
    let levels = [Level::Intern, Level::Junior, Level::Mid, Level::Senior, Level::Staff, Level::Principal];
    json!({
        "regions": regions,
        "posted_within": PostedWithin::ALL.iter().map(|p| p.id()).collect::<Vec<_>>(),
        "work_modes": WorkMode::ALL.iter().map(|m| m.id()).collect::<Vec<_>>(),
        "employment_types": EmploymentType::ALL.iter().map(|t| t.id()).collect::<Vec<_>>(),
        "sources": sources,
        "currencies": CURRENCIES,
        "levels": levels,
    })
}
