//! What belongs to a Pipeline card (pipeline-card-details), read-only:
//!
//! - `GET /api/pipeline/mail`: per application, how many emails it has (Gmail, sent from Outreach,
//!   replies), how many are unread, and the dates its newest emails name.
//! - `GET /api/applications/{id}/related`: that application's emails, replies, contacts and dates.
//!
//! Without outreach (no mail state) both answer with what the store has, so the board never fails.

use crate::mail::dates::{DateKind, MailDate};
use crate::outreach::EmailStatus;
use crate::server::{check_id, internal, lock, not_found, ApiResult, AppState};
use crate::store::app_mail::AppMailRow;
use crate::tracker::Status;
use crate::tracking_api::{apps_by_id, dates_of, item_view, mail_email};
use axum::extract::{Path, State};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/pipeline/mail", get(summary)).route("/api/applications/{id}/related", get(related))
}

/// A contact's reply the Gmail check also read is one email, shown once (its Gmail row).
fn same_mail(rows: &[&AppMailRow], message_id: &str) -> bool {
    let bare = |s: &str| s.trim().trim_matches(|c| c == '<' || c == '>').to_string();
    let id = bare(message_id);
    rows.iter().any(|r| bare(&r.message_id) == id)
}

/// The dates that stand for one mission, from its emails newest first (design D3): for interviews
/// (settled or proposed) and for deadlines, the newest email that names one wins. A rejection ends
/// the search: what came before it no longer stands.
fn standing(rows: &[&AppMailRow]) -> Vec<MailDate> {
    let (mut interview, mut deadline): (Vec<MailDate>, Vec<MailDate>) = (vec![], vec![]);
    for r in rows.iter().filter(|r| !matches!(r.state.as_str(), "undone" | "dismissed")) {
        if r.kind == "rejection" {
            break;
        }
        let (d, i): (Vec<_>, Vec<_>) = dates_of(r).into_iter().partition(|d| d.kind == DateKind::Deadline);
        if interview.is_empty() {
            interview = i;
        }
        if deadline.is_empty() {
            deadline = d;
        }
    }
    interview.extend(deadline);
    interview.sort_by(|a, b| (&a.day, &a.time).cmp(&(&b.day, &b.time)));
    interview
}

fn closed(s: Status) -> bool {
    matches!(s, Status::Rejected | Status::Archived)
}

async fn summary(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let rows = st.store().with(|s| s.app_mail().linked()).map_err(internal)?;
    let apps = apps_by_id(&st);
    let mut by_app: BTreeMap<String, (Vec<&AppMailRow>, usize, usize)> = BTreeMap::new();
    for r in &rows {
        let Some(id) = r.app_id.as_ref().filter(|id| apps.contains_key(*id)) else { continue };
        let e = by_app.entry(id.clone()).or_default();
        e.0.push(r);
        e.1 += 1;
        e.2 += usize::from(r.read_ms.is_none());
    }
    if let Some(o) = st.outreach() {
        let store = lock(&o.store);
        for m in store.emails().iter().filter(|m| m.status == EmailStatus::Sent && apps.contains_key(&m.app_id)) {
            by_app.entry(m.app_id.clone()).or_default().1 += 1;
        }
        for r in store.replies().into_iter().filter(|r| apps.contains_key(&r.app_id)) {
            let e = by_app.entry(r.app_id.clone()).or_default();
            if same_mail(&e.0, &r.message_id) {
                continue;
            }
            e.1 += 1;
            e.2 += usize::from(!r.seen);
        }
    }
    let missions: serde_json::Map<String, Value> = by_app
        .into_iter()
        .map(|(id, (rows, emails, unread))| {
            let dates = if closed(apps[&id].status) { vec![] } else { standing(&rows) };
            (id, json!({ "emails": emails, "unread": unread, "dates": dates }))
        })
        .collect();
    Ok(Json(json!({ "missions": missions })))
}

async fn related(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    check_id(&id)?;
    let apps = apps_by_id(&st);
    let app = apps.get(&id).ok_or_else(not_found)?;
    let rows: Vec<AppMailRow> = st.store().with(|s| s.app_mail().for_app(&id)).map_err(internal)?.into_iter().filter(|r| !matches!(r.state.as_str(), "skipped" | "waiting")).collect();
    let email = mail_email(&st);
    let dates = if closed(app.status) { vec![] } else { standing(&rows.iter().collect::<Vec<_>>()) };
    let (mut contacts, mut emails, mut replies) = (vec![], vec![], vec![]);
    if let Some(o) = st.outreach() {
        let store = lock(&o.store);
        contacts = store.contacts().iter().filter(|c| c.app_id == id).cloned().collect();
        emails = store.emails().iter().filter(|m| m.app_id == id).cloned().collect();
        replies = store.replies().into_iter().filter(|r| r.app_id == id && !same_mail(&rows.iter().collect::<Vec<_>>(), &r.message_id)).cloned().collect();
    }
    Ok(Json(json!({
        "gmail": rows.iter().map(|r| item_view(r, &apps, email.as_deref())).collect::<Vec<_>>(),
        "emails": emails,
        "replies": replies,
        "contacts": contacts,
        "dates": dates,
    })))
}
