//! Feedback events: what the user did with a listing, recorded with the listing's 8 feature values
//! as they were scored, so training never depends on a later re-score.
//!
//! An event stores only the job id, the application id (when there is one), the kind, the
//! feature snapshot and a time: no listing text and no personal data.

pub use crate::store::jobs::{FeedbackEvent, FeedbackKind};
use crate::store::Store;
use crate::tracker::Status;
use crate::store::jobs::NewFeedback;
use anyhow::{bail, Result};
use serde::Serialize;
use serde_json::{Map, Value};

/// Labelled events needed before a learned model may be considered (the E4 gate's floor).
pub const MIN_EVENTS: usize = 30;

/// Every kind as the API names it.
pub const KINDS: [&str; 7] = ["save", "dismiss", "build", "apply", "interview", "offer", "reject"];

/// The 8 feature names in training order (the order of `matching::features::Features::as_array`).
pub const FEATURES: [&str; 8] = [
    "skill_coverage",
    "must_have_coverage",
    "seniority_fit",
    "title_similarity",
    "location_fit",
    "recency",
    "company_preference",
    "source_quality",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Label {
    Positive,
    Negative,
}

/// The training label of a kind; None for Reject (the employer's decision, not the user's taste).
pub fn label(kind: FeedbackKind) -> Option<Label> {
    use FeedbackKind::*;
    match kind {
        Save | Build | Apply | Interview | Offer => Some(Label::Positive),
        Dismiss => Some(Label::Negative),
        Reject => None,
    }
}

/// The kind a tracker status change records, if any.
pub fn kind_for_status(status: Status) -> Option<FeedbackKind> {
    match status {
        Status::Applied => Some(FeedbackKind::Apply),
        Status::Interview => Some(FeedbackKind::Interview),
        Status::Offer => Some(FeedbackKind::Offer),
        Status::Rejected => Some(FeedbackKind::Reject),
        Status::Generated | Status::Archived => None,
    }
}

/// Parse a kind as the API names it.
pub fn parse_kind(s: &str) -> Option<FeedbackKind> {
    if !KINDS.contains(&s) {
        return None;
    }
    serde_json::from_value(Value::String(s.to_string())).ok()
}

/// The 8 feature values of a snapshot, in [`FEATURES`] order; None when any is missing or not a
/// finite number in [0, 1] (such events are kept but never trained on).
pub fn feature_vector(snapshot: &Value) -> Option<[f64; 8]> {
    let obj = snapshot.as_object()?;
    let mut out = [0.0; 8];
    for (slot, name) in out.iter_mut().zip(FEATURES) {
        let v = obj.get(name)?.as_f64()?;
        if !v.is_finite() || !(0.0..=1.0).contains(&v) {
            return None;
        }
        *slot = v;
    }
    Some(out)
}

/// A snapshot holding exactly the 8 named values.
fn snapshot_from(v: &[f64; 8]) -> Value {
    Value::Object(FEATURES.iter().zip(v).map(|(n, x)| ((*n).to_string(), Value::from(*x))).collect::<Map<_, _>>())
}

/// One labelled example for the trainer.
#[derive(Clone, Debug, PartialEq)]
pub struct Example {
    pub event_id: i64,
    pub at_ms: u64,
    pub features: [f64; 8],
    pub positive: bool,
}

/// The events a trainer may use, oldest first: labelled kinds with a full feature snapshot.
pub fn training_examples(events: &[FeedbackEvent]) -> Vec<Example> {
    let mut out: Vec<Example> = events
        .iter()
        .filter_map(|e| {
            let positive = label(e.kind)? == Label::Positive;
            Some(Example { event_id: e.id, at_ms: e.at_ms, features: feature_vector(&e.features)?, positive })
        })
        .collect();
    out.sort_by(|a, b| a.at_ms.cmp(&b.at_ms).then(a.event_id.cmp(&b.event_id)));
    out
}

/// An event a newer, opposite choice replaced (a Save replaced by a Dismiss, or back).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Removed {
    pub id: i64,
    pub kind: FeedbackKind,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Recorded {
    pub id: i64,
    /// False when the same job (or, without a job, the same application) already had this kind.
    pub created: bool,
    pub has_features: bool,
    /// The job's events of the opposite kind this one replaced (Save and Dismiss exclude each
    /// other, so one snapshot never carries both labels).
    pub removed: Vec<Removed>,
}

/// The kind a Save or Dismiss replaces on the same job.
pub fn opposite(kind: FeedbackKind) -> Option<FeedbackKind> {
    match kind {
        FeedbackKind::Save => Some(FeedbackKind::Dismiss),
        FeedbackKind::Dismiss => Some(FeedbackKind::Save),
        _ => None,
    }
}

/// Record an event once per (job, kind), or per (application, kind) when there is no job. The
/// snapshot is the job's latest match's features (empty without a job or a match). A Save and a
/// Dismiss on one job exclude each other: recording one deletes the other, so the latest choice
/// stands.
pub fn record(store: &Store, job_id: Option<&str>, app_id: Option<&str>, kind: FeedbackKind, at_ms: u64) -> Result<Recorded> {
    if job_id.is_none() && app_id.is_none() {
        bail!("feedback needs a job or an application");
    }
    store.transaction(|s| {
        let jobs = s.jobs();
        let features = match job_id {
            Some(j) => {
                if jobs.get(j)?.is_none() {
                    bail!("no job {j:?}");
                }
                jobs.latest_match(j)?.and_then(|m| feature_vector(&m.features)).map(|v| snapshot_from(&v))
            }
            None => None,
        }
        .unwrap_or_else(|| Value::Object(Map::new()));
        let mut removed = Vec::new();
        if let (Some(j), Some(other)) = (job_id, opposite(kind)) {
            while let Some(e) = jobs.find_feedback(Some(j), None, other)? {
                jobs.delete_feedback(e.id)?;
                removed.push(Removed { id: e.id, kind: other });
            }
        }
        if let Some(e) = jobs.find_feedback(job_id, app_id, kind)? {
            return Ok(Recorded { id: e.id, created: false, has_features: feature_vector(&e.features).is_some(), removed });
        }
        let has_features = feature_vector(&features).is_some();
        let id = jobs.record_feedback(&NewFeedback { job_id: job_id.map(str::to_string), app_id: app_id.map(str::to_string), kind, features, at_ms })?;
        Ok(Recorded { id, created: true, has_features, removed })
    })
}

/// Undo: delete an event. Returns it, or None when there was none.
pub fn undo(store: &Store, id: i64) -> Result<Option<FeedbackEvent>> {
    store.transaction(|s| {
        let Some(e) = s.jobs().feedback_by_id(id)? else { return Ok(None) };
        s.jobs().delete_feedback(id)?;
        Ok(Some(e))
    })
}

/// Counts for the Learning status.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct LearningStatus {
    /// Every stored event.
    pub total: usize,
    /// Events the trainer can use.
    pub labelled: usize,
    pub positives: usize,
    pub negatives: usize,
    /// Labelled events still needed to reach [`MIN_EVENTS`].
    pub needed: usize,
    pub min_events: usize,
    /// Reject events (stored, never trained on).
    pub rejects: usize,
    /// Events with a positive or negative kind but no feature snapshot (e.g. a pasted JD).
    pub without_features: usize,
}

pub fn status(store: &Store) -> Result<LearningStatus> {
    let events = store.jobs().feedback()?;
    let mut st = LearningStatus { total: events.len(), min_events: MIN_EVENTS, ..Default::default() };
    for e in &events {
        match (label(e.kind), feature_vector(&e.features).is_some()) {
            (None, _) => st.rejects += 1,
            (Some(_), false) => st.without_features += 1,
            (Some(Label::Positive), true) => st.positives += 1,
            (Some(Label::Negative), true) => st.negatives += 1,
        }
    }
    st.labelled = st.positives + st.negatives;
    st.needed = MIN_EVENTS.saturating_sub(st.labelled);
    Ok(st)
}

/// A match's feature snapshot as stored in `job_matches.features_json`: name -> value.
pub fn snapshot_of(contributions: &[crate::matching::explain::Contribution]) -> Value {
    Value::Object(
        contributions
            .iter()
            .filter(|c| FEATURES.contains(&c.name.as_str()))
            .map(|c| (c.name.clone(), Value::from(c.value)))
            .collect::<Map<_, _>>(),
    )
}
