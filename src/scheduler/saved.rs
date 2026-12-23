//! Saved-search bodies (`POST` and `PUT /api/saved-searches`), validated field by field.

use crate::store::scheduler::{NewSavedSearch, SavedQuery, SavedSearch};

/// At most this many saved searches.
pub const MAX_SAVED: usize = 20;
pub const MIN_INTERVAL_HOURS: u32 = 1;
/// 7 days.
pub const MAX_INTERVAL_HOURS: u32 = 168;
pub const DEFAULT_INTERVAL_HOURS: u32 = 24;
pub const DEFAULT_MIN_SCORE: u32 = 60;
/// A saved-search body is a few short fields.
pub const MAX_BODY: usize = 4 * 1024;
pub const MAX_QUERY_CHARS: usize = 200;
pub const MAX_LOCATION_CHARS: usize = 100;

/// A rejected body: which field, and why.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FieldError {
    pub field: String,
    pub message: String,
}

/// The fields a body set (`None`: not sent).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SavedPatch {
    pub q: Option<String>,
    pub location: Option<Option<String>>,
    pub remote_only: Option<bool>,
    pub interval_hours: Option<u32>,
    pub min_score: Option<u32>,
    pub enabled: Option<bool>,
}

const FIELDS: [&str; 6] = ["q", "location", "remote_only", "interval_hours", "min_score", "enabled"];

fn err(field: &str, message: impl Into<String>) -> FieldError {
    FieldError { field: field.into(), message: message.into() }
}

/// Collapse runs of whitespace and trim.
fn squeeze(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn whole(v: &serde_json::Value, field: &str, min: u32, max: u32, what: &str) -> Result<u32, FieldError> {
    let msg = || err(field, format!("{field} must be a whole number from {min} to {max} ({what})"));
    let n = v.as_u64().ok_or_else(msg)?;
    u32::try_from(n).ok().filter(|n| (min..=max).contains(n)).ok_or_else(msg)
}

/// Parse and validate a body. `create` requires `q`; an update needs at least one field.
pub fn parse(body: &[u8], create: bool) -> Result<SavedPatch, FieldError> {
    use serde_json::Value;
    if body.iter().all(u8::is_ascii_whitespace) {
        return Err(err("body", "empty body: send {\"q\": ..., \"interval_hours\": ..., \"min_score\": ...}"));
    }
    let v: Value = serde_json::from_slice(body).map_err(|_| err("body", "the body must be JSON"))?;
    let obj = v.as_object().ok_or_else(|| err("body", "the body must be a JSON object"))?;
    if let Some(k) = obj.keys().find(|k| !FIELDS.contains(&k.as_str())) {
        let k: String = k.chars().take(80).collect();
        return Err(err(&k, format!("{k}: not a saved-search field (send {})", FIELDS.join(", "))));
    }
    if !create && obj.is_empty() {
        return Err(err("body", "nothing to change: send at least one of interval_hours, min_score, enabled, q, location, remote_only"));
    }
    let mut p = SavedPatch::default();
    match obj.get("q") {
        None if create => return Err(err("q", "q is required: what to search for, e.g. \"senior frontend react\"")),
        None => {}
        Some(Value::String(q)) => {
            let q = squeeze(q);
            if q.is_empty() {
                return Err(err("q", "q is empty: type what to search for"));
            }
            if q.chars().count() > MAX_QUERY_CHARS {
                return Err(err("q", format!("q is too long (at most {MAX_QUERY_CHARS} characters)")));
            }
            p.q = Some(q);
        }
        Some(_) => return Err(err("q", "q must be text")),
    }
    match obj.get("location") {
        None => {}
        Some(Value::Null) => p.location = Some(None),
        Some(Value::String(l)) => {
            let l = squeeze(l);
            if l.chars().count() > MAX_LOCATION_CHARS {
                return Err(err("location", format!("location is too long (at most {MAX_LOCATION_CHARS} characters)")));
            }
            p.location = Some(Some(l).filter(|l| !l.is_empty()));
        }
        Some(_) => return Err(err("location", "location must be text or null")),
    }
    for (field, slot) in [("remote_only", &mut p.remote_only), ("enabled", &mut p.enabled)] {
        if let Some(x) = obj.get(field) {
            *slot = Some(x.as_bool().ok_or_else(|| err(field, format!("{field} must be true or false")))?);
        }
    }
    if let Some(x) = obj.get("interval_hours") {
        p.interval_hours = Some(whole(x, "interval_hours", MIN_INTERVAL_HOURS, MAX_INTERVAL_HOURS, "1 hour to 7 days")?);
    }
    if let Some(x) = obj.get("min_score") {
        p.min_score = Some(whole(x, "min_score", 0, 100, "the match score a new listing needs to notify you")?);
    }
    Ok(p)
}

impl SavedPatch {
    /// A new saved search: the defaults for what the body left out.
    pub fn into_new(self) -> NewSavedSearch {
        NewSavedSearch {
            query: SavedQuery { q: self.q.unwrap_or_default(), location: self.location.flatten(), remote_only: self.remote_only.unwrap_or(false) },
            interval_hours: self.interval_hours.unwrap_or(DEFAULT_INTERVAL_HOURS),
            min_score: self.min_score.unwrap_or(DEFAULT_MIN_SCORE),
            enabled: self.enabled.unwrap_or(true),
        }
    }

    /// `s` with this patch applied.
    pub fn apply(self, s: &SavedSearch) -> NewSavedSearch {
        NewSavedSearch {
            query: SavedQuery {
                q: self.q.unwrap_or_else(|| s.query.q.clone()),
                location: self.location.unwrap_or_else(|| s.query.location.clone()),
                remote_only: self.remote_only.unwrap_or(s.query.remote_only),
            },
            interval_hours: self.interval_hours.unwrap_or(s.interval_hours),
            min_score: self.min_score.unwrap_or(s.min_score),
            enabled: self.enabled.unwrap_or(s.enabled),
        }
    }
}
