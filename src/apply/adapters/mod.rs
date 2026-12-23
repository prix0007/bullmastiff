//! The ATS adapters (add-auto-apply D8): each one knows its listing URLs (D7), the markers that
//! confirm its form, success and errors, its submit button and its own field-name table (D10).
//! An adapter that sees none of its markers hands off; it never submits blind.

mod ashby;
pub mod generic;
mod greenhouse;
mod lever;
mod workable;

use super::fields::{FieldKey, ScannedField};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use url::Url;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Ats {
    Greenhouse,
    Lever,
    Ashby,
    Workable,
    /// Any other https application form (apply-agent A1): page markers decide.
    Generic,
}

impl Ats {
    /// Tried in this order: the four ATS adapters, then the generic fallback.
    pub const ALL: [Ats; 5] = [Ats::Greenhouse, Ats::Lever, Ats::Ashby, Ats::Workable, Ats::Generic];

    pub fn as_str(self) -> &'static str {
        match self {
            Ats::Greenhouse => "greenhouse",
            Ats::Lever => "lever",
            Ats::Ashby => "ashby",
            Ats::Workable => "workable",
            Ats::Generic => "generic",
        }
    }

    pub fn parse(s: &str) -> Option<Ats> {
        Ats::ALL.into_iter().find(|a| a.as_str() == s)
    }

    pub fn label(self) -> &'static str {
        adapter(self).label()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Marker {
    /// Matches when `document.querySelector(sel)` is a visible element.
    Selector(&'static str),
    /// A regex over the path, e.g. `/confirmation/?$`.
    UrlPath(&'static str),
    /// A case-insensitive regex over the page's text (its first 20,000 characters).
    Text(&'static str),
}

impl Marker {
    /// The form `probe.js` reads.
    pub fn to_json(&self) -> Value {
        match self {
            Marker::Selector(v) => json!({ "kind": "selector", "value": v }),
            Marker::UrlPath(v) => json!({ "kind": "url_path", "value": v }),
            Marker::Text(v) => json!({ "kind": "text", "value": v }),
        }
    }
}

pub fn markers_json(ms: &[Marker]) -> Value {
    Value::Array(ms.iter().map(Marker::to_json).collect())
}

/// A supported listing (D7).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Listing {
    pub ats: Ats,
    pub listing_url: Url,
    pub apply_url: Url,
    /// The only host data may be filled into (D22): `host[:port]` of the apply URL.
    pub target_host: String,
    pub employer: String,
}

pub trait AtsAdapter: Send + Sync {
    fn ats(&self) -> Ats;
    fn label(&self) -> &'static str;
    /// The listing hosts this ATS serves.
    fn hosts(&self) -> &'static [&'static str];
    /// A listing path on one of [`AtsAdapter::hosts`] -> (employer, the apply URL's path).
    fn match_path(&self, path: &str) -> Option<(String, String)>;
    /// D7: an https listing on one of the hosts, with no credentials or unusual port.
    fn match_url(&self, url: &Url) -> Option<Listing> {
        let host = url.host_str()?;
        if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.port().is_some() || !self.hosts().contains(&host) {
            return None;
        }
        let (employer, apply_path) = self.match_path(url.path())?;
        let apply_url = if apply_path == url.path() { url.clone() } else { Url::parse(&format!("https://{host}{apply_path}")).ok()? };
        Some(Listing { ats: self.ats(), listing_url: url.clone(), apply_url, target_host: host.to_string(), employer })
    }
    /// Any-of: this is our form.
    fn page_markers(&self) -> &'static [Marker];
    /// The root that scan.js reads.
    fn form_selector(&self) -> &'static str;
    fn submit_selector(&self) -> &'static str;
    /// Any-of: the application was received.
    fn confirmation_markers(&self) -> &'static [Marker];
    /// Any-of: the site shows validation errors.
    fn error_markers(&self) -> &'static [Marker];
    /// Per-field error elements (`data-for` names the field).
    fn field_error_selector(&self) -> &'static str;
    /// The adapter's own name/id table first (D10); `None` lets the shared heuristics decide.
    fn classify(&self, f: &ScannedField) -> Option<FieldKey>;
    /// Optional fields the adapter knows to leave alone (Lever's "Additional information").
    fn skip(&self, _f: &ScannedField) -> bool {
        false
    }
    /// Multi-step forms (apply-agent A6): (the Next button text pattern, the final submit text
    /// pattern). None: a one-page form whose submit is [`AtsAdapter::submit_selector`].
    fn steps(&self) -> Option<(&'static str, &'static str)> {
        None
    }
    /// scan.js picks the matching root with the most visible controls (A1), not the first.
    fn pick_largest_form(&self) -> bool {
        false
    }
}

static GREENHOUSE: greenhouse::Greenhouse = greenhouse::Greenhouse;
static LEVER: lever::Lever = lever::Lever;
static ASHBY: ashby::Ashby = ashby::Ashby;
static WORKABLE: workable::Workable = workable::Workable;
static GENERIC: generic::Generic = generic::Generic;

pub fn adapters() -> [&'static dyn AtsAdapter; 5] {
    [&GREENHOUSE, &LEVER, &ASHBY, &WORKABLE, &GENERIC]
}

/// Every host one of the four ATS adapters serves: never the generic adapter's (A1).
pub fn ats_hosts() -> impl Iterator<Item = &'static str> {
    [&GREENHOUSE as &dyn AtsAdapter, &LEVER, &ASHBY, &WORKABLE].into_iter().flat_map(|a| a.hosts().iter().copied())
}

pub fn adapter(ats: Ats) -> &'static dyn AtsAdapter {
    match ats {
        Ats::Greenhouse => &GREENHOUSE,
        Ats::Lever => &LEVER,
        Ats::Ashby => &ASHBY,
        Ats::Workable => &WORKABLE,
        Ats::Generic => &GENERIC,
    }
}

/// Path segments without the empty ones a leading or trailing `/` makes; None for `//`.
pub(crate) fn segments(path: &str) -> Option<Vec<&str>> {
    let trimmed = path.strip_prefix('/')?;
    let trimmed = trimmed.strip_suffix('/').unwrap_or(trimmed);
    let segs: Vec<&str> = trimmed.split('/').collect();
    if segs.iter().any(|s| s.is_empty()) {
        return None;
    }
    Some(segs)
}

/// An employer or board slug: letters, digits, `-`, `_` and `.`.
pub(crate) fn slug_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 100 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)) && s != "." && s != ".."
}

/// A posting segment: `[A-Za-z0-9-]`.
pub(crate) fn posting_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 100 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}
