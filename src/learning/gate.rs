//! The E4 gate: does a model learned from feedback rank better than the hand weights?
//!
//! The labelled events are split chronologically (oldest 70% to train, newest 30% held out); a
//! model is trained on the first part, and both it and the hand weights score the held-out
//! events. The learned model is used only when there are at least [`MIN_EVENTS`] labelled events,
//! both classes are in each part, and its held-out AUC beats the hand weights' by at least
//! [`MIN_GAIN`]. Every other outcome keeps the hand weights with a stated reason. The thresholds
//! are constants, not settings.

use crate::learning::auc::auc;
use crate::learning::feedback::Example;
use crate::learning::logreg::{train, Model, TrainConfig};
use crate::matching::features::Features;
use crate::matching::preferences::{Preferences, Weights};
use crate::matching::score::Scorer;
use serde::{Deserialize, Serialize};

/// Labelled events needed before a learned model is considered.
pub const MIN_EVENTS: usize = crate::learning::feedback::MIN_EVENTS;
/// The held-out AUC gain over the hand weights a learned model needs.
pub const MIN_GAIN: f64 = 0.03;
/// Share of events (oldest first) used for training, as a fraction: 7/10.
pub const TRAIN_SHARE: (usize, usize) = (7, 10);

/// Why the hand weights were kept.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Refusal {
    /// Fewer than [`MIN_EVENTS`] labelled events.
    TooFew,
    /// The training or the held-out events are all likes or all dislikes.
    OneClass,
    /// The learned AUC is less than [`MIN_GAIN`] above the hand weights'.
    NoGain,
    /// Training failed (e.g. the weights were not finite numbers).
    Error,
}

/// The outcome of one retrain.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Decision {
    /// True when the learned model ranks the next searches.
    pub used: bool,
    /// None when used.
    pub refusal: Option<Refusal>,
    /// Plain words for the HUD.
    pub reason: String,
    pub auc_learned: Option<f64>,
    pub auc_hand: Option<f64>,
    /// `auc_learned - auc_hand`.
    pub auc_delta: Option<f64>,
    /// Labelled events with a feature snapshot.
    pub n_events: usize,
    pub n_train: usize,
    pub n_held: usize,
    pub positives: usize,
    pub negatives: usize,
    /// The model trained on the oldest 70% (the one the AUC was measured for).
    pub model: Option<Model>,
    pub iterations: usize,
}

/// The canonical order: oldest first; events at the same time by label and feature values, so
/// the order equal-time events arrive in never changes the split.
pub fn canonical(examples: &[Example]) -> Vec<Example> {
    let mut out = examples.to_vec();
    out.sort_by(|a, b| {
        a.at_ms
            .cmp(&b.at_ms)
            .then_with(|| a.positive.cmp(&b.positive))
            .then_with(|| a.features.iter().map(|v| v.to_bits()).cmp(b.features.iter().map(|v| v.to_bits())))
    });
    out
}

/// The chronological split: (oldest 70%, newest 30%).
pub fn split(examples: &[Example]) -> (Vec<Example>, Vec<Example>) {
    let mut all = canonical(examples);
    let n_train = (all.len() * TRAIN_SHARE.0 + TRAIN_SHARE.1 / 2) / TRAIN_SHARE.1;
    let held = all.split_off(n_train);
    (all, held)
}

fn features_of(x: &[f64; 8]) -> Features {
    Features {
        skill_coverage: x[0],
        must_have_coverage: x[1],
        seniority_fit: x[2],
        title_similarity: x[3],
        location_fit: x[4],
        recency: x[5],
        company_preference: x[6],
        source_quality: x[7],
    }
}

fn empty(examples: &[Example]) -> Decision {
    let positives = examples.iter().filter(|e| e.positive).count();
    Decision {
        used: false,
        refusal: None,
        reason: String::new(),
        auc_learned: None,
        auc_hand: None,
        auc_delta: None,
        n_events: examples.len(),
        n_train: 0,
        n_held: 0,
        positives,
        negatives: examples.len() - positives,
        model: None,
        iterations: 0,
    }
}

/// [`evaluate_with`] and the default training settings.
pub fn evaluate(examples: &[Example], hand: &Weights) -> Decision {
    evaluate_with(examples, hand, &TrainConfig::default())
}

/// Train on the oldest 70%, compare held-out AUCs with the hand weights, and decide.
pub fn evaluate_with(examples: &[Example], hand: &Weights, cfg: &TrainConfig) -> Decision {
    let mut d = empty(examples);
    let n = examples.len();
    if n < MIN_EVENTS {
        d.refusal = Some(Refusal::TooFew);
        let need = MIN_EVENTS - n;
        d.reason = format!("Your weights kept: {n} of {MIN_EVENTS} labelled events; {need} more {} needed.", if need == 1 { "event" } else { "events" });
        return d;
    }
    let (train_part, held) = split(examples);
    d.n_train = train_part.len();
    d.n_held = held.len();
    let both = |v: &[Example]| v.iter().any(|e| e.positive) && v.iter().any(|e| !e.positive);
    if !both(&train_part) || !both(&held) {
        let which = if !both(&train_part) { "older (training)" } else { "newest (held-out)" };
        d.refusal = Some(Refusal::OneClass);
        d.reason = format!("Your weights kept: the {which} events are all likes or all dislikes; the model needs both likes and dislikes to learn from.");
        return d;
    }
    let trained = train(&train_part, cfg);
    d.iterations = trained.iterations;
    if !trained.model.is_finite() {
        d.refusal = Some(Refusal::Error);
        d.reason = "Your weights kept: retraining failed (the learned weights were not finite numbers).".into();
        return d;
    }
    let y: Vec<bool> = held.iter().map(|e| e.positive).collect();
    let learned: Vec<f64> = held.iter().map(|e| trained.model.probability(&e.features)).collect();
    let hand_scorer = Scorer::in_use(&Preferences { weights: hand.clone(), ..Preferences::default() }, None);
    let hand_scores: Vec<f64> = held.iter().map(|e| hand_scorer.score(&features_of(&e.features))).collect();
    let (Some(l), Some(h)) = (auc(&learned, &y), auc(&hand_scores, &y)) else {
        d.refusal = Some(Refusal::Error);
        d.reason = "Your weights kept: retraining failed (no AUC on the held-out events).".into();
        return d;
    };
    d.auc_learned = Some(l);
    d.auc_hand = Some(h);
    d.auc_delta = Some(l - h);
    d.model = Some(trained.model);
    if l - h >= MIN_GAIN {
        d.used = true;
        d.reason = format!("Learned ranking in use: AUC {l:.2} vs {h:.2} for your weights.");
    } else {
        d.refusal = Some(Refusal::NoGain);
        d.reason = format!("Your weights kept: the learned model did not beat them by {MIN_GAIN:.2} (AUC {l:.2} vs {h:.2} for your weights).");
    }
    d
}

/// A retrain that could not run (e.g. the store failed): the hand weights stay.
pub fn failed(error: &str) -> Decision {
    let mut d = empty(&[]);
    d.refusal = Some(Refusal::Error);
    let error: String = error.chars().take(200).collect();
    d.reason = format!("Your weights kept: retraining failed ({error}).");
    d
}
