//! The version a user-gated delete card shows (assistant-full-coverage C3) and the check its DELETE
//! route makes (final-lows 3).
//!
//! Each user-gated DELETE route takes an optional `?expect=<version>`: the card's version, built
//! here from the stored item. The route compares it with the item as it is now, under the same lock
//! (or transaction) as the delete: a different version is refused with 409 and nothing is deleted.
//! Without `expect` (the stage's own Delete) the route works as before.

use crate::lor::{Letter, Recommender};
use crate::outreach::{digest, Contact, Email};
use crate::server::{ApiError, ApiResult};
use crate::store::scheduler::SavedSearch;
use crate::tracker::Application;
use axum::http::StatusCode;
use serde::Deserialize;

/// `?expect=<version>` on a DELETE route.
#[derive(Debug, Default, Deserialize)]
pub struct Expect {
    #[serde(default)]
    pub expect: Option<String>,
}

/// Refuse with 409 when `expect` is given and is not `now`.
pub(crate) fn check(expect: Option<&str>, now: &str) -> ApiResult<()> {
    match expect {
        Some(x) if x != now => Err(ApiError(StatusCode::CONFLICT, "This changed since you reviewed it; nothing was deleted. Look at it again, then delete it.".into())),
        _ => Ok(()),
    }
}

/// A resume (mission): its job, status and last change.
pub(crate) fn application(a: &Application) -> String {
    digest(&[&a.job, a.status.as_str(), &a.updated_ms.to_string()])
}

pub(crate) fn contact(c: &Contact) -> String {
    digest(&[&c.name, &c.email, &c.role, &c.company])
}

/// A recommender and how many letters go with them.
pub(crate) fn recommender(r: &Recommender, letters: usize) -> String {
    digest(&[&r.name, &r.email, &r.title, &r.org, &letters.to_string()])
}

/// A letter: its `updated_ms` (the card carries it as a number).
pub(crate) fn letter(l: &Letter) -> String {
    l.updated_ms.to_string()
}

/// An Outreach draft: its subject, body and contact.
pub(crate) fn draft(e: &Email) -> String {
    digest(&[&e.subject, &e.body, &e.contact_id])
}

pub(crate) fn saved_search(s: &SavedSearch) -> String {
    digest(&[&s.query.key(), &s.interval_hours.to_string(), &s.min_score.to_string()])
}
