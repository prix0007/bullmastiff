//! The weights in use: the user's hand weights, or the learned model when the last retrain
//! passed the E4 gate and "Use learned ranking" is on (the default).
//!
//! Nothing learned is ever written into the profile or a resume: the model is 8 numbers and a
//! bias that only reorder listings that passed the stage 1 hard filters.

use crate::learning::feedback::training_examples;
use crate::learning::gate::{self, Decision};
use crate::learning::logreg::Model;
use crate::matching::preferences::{Preferences, Weights};
use crate::matching::score::Scorer;
pub use crate::store::learning::StoredDecision;
use crate::store::Store;
use anyhow::Result;

/// The settings key of the "Use learned ranking" switch.
pub const USE_LEARNED_KEY: &str = "learning.use_learned";

/// The "Use learned ranking" switch (on when never set).
pub fn use_learned(s: &Store) -> Result<bool> {
    Ok(s.settings().get(USE_LEARNED_KEY)?.and_then(|v| v.as_bool()).unwrap_or(true))
}

pub fn set_use_learned(s: &Store, on: bool) -> Result<()> {
    s.settings().set(USE_LEARNED_KEY, &serde_json::Value::Bool(on))
}

/// The newest retrain decision.
pub fn latest(s: &Store) -> Result<Option<StoredDecision>> {
    s.learning().latest()
}

fn stored(s: &Store, decision: Decision, at_ms: u64) -> Result<StoredDecision> {
    let id = s.learning().record(&decision, at_ms)?;
    Ok(StoredDecision { id, trained_ms: at_ms, decision })
}

/// Retrain on every labelled event with a snapshot, run the gate against `hand`, and record the
/// decision (also when the hand weights are kept).
pub fn retrain(s: &Store, hand: &Weights, at_ms: u64) -> Result<StoredDecision> {
    let examples = training_examples(&s.jobs().feedback()?);
    stored(s, gate::evaluate(&examples, hand), at_ms)
}

/// Record a retrain that failed before the gate could run.
pub fn record_failure(s: &Store, error: &str, at_ms: u64) -> Result<StoredDecision> {
    stored(s, gate::failed(error), at_ms)
}

/// The scorer for the next ranking: the learned model when the switch is on and the newest
/// decision used it, otherwise the hand weights from `prefs`.
pub fn in_use(s: &Store, prefs: &Preferences) -> Result<Scorer> {
    let model = if use_learned(s)? { latest(s)?.and_then(|d| usable(&d.decision).cloned()) } else { None };
    Ok(Scorer::in_use(prefs, model.as_ref()))
}

/// The model a decision allows, if any.
pub fn usable(d: &Decision) -> Option<&Model> {
    d.model.as_ref().filter(|m| d.used && m.is_finite())
}
