//! "Why this ranks": the explanation every ranked listing carries.
//!
//! It holds only facts: the 8 feature values with fixed labels and their weighted points, the
//! profile skills the listing names, the listing's skills the profile cannot claim (reported as
//! gaps, never added anywhere), short fixed penalty phrases, and the hard-filter notes. No text is
//! generated, and every penalty passes the central fact guard before it is kept.

use crate::compose::new_fact_problem;
use crate::jobsearch::Listing;
use crate::matching::features::{Extracted, Features};
use crate::matching::filter::seniority_of;
use crate::matching::preferences::{Level, Preferences, Weights};
use crate::matching::score::Scorer;
use serde::{Deserialize, Serialize};

/// One feature's share of the score.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Contribution {
    /// Field name, e.g. "skill_coverage".
    pub name: String,
    /// Fixed label, e.g. "Skill coverage".
    pub label: String,
    /// The feature value in [0, 1].
    pub value: f64,
    /// The weight used.
    pub weight: f64,
    /// Points it adds to the 0-100 score.
    pub points: f64,
}

/// Which weights produced a score.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Ranking {
    /// The user's Preferences weights (the weighted mean of the features).
    #[default]
    Hand,
    /// The model learned from feedback (probability x 100), used only when it passed the E4 gate.
    Learned,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Explanation {
    /// The 0-100 score.
    pub score: f64,
    /// Which weights produced it. For a learned score, each feature's `weight` is the learned
    /// weight and its `points` the weight times the value (log-odds, may be negative).
    #[serde(default)]
    pub ranking: Ranking,
    /// Stage 2: TF-IDF cosine between the listing and the profile, in [0, 1].
    pub semantic: f64,
    /// All 8 features, most points first.
    pub features: Vec<Contribution>,
    /// The names of the 3 features that added the most points.
    pub top: Vec<String>,
    /// Profile skills the listing names.
    pub matched: Vec<String>,
    /// Must-haves the profile cannot claim (not added to any resume).
    pub gaps: Vec<String>,
    /// Other skills the listing names that the profile cannot claim.
    pub missing: Vec<String>,
    /// Soft penalties (fixed phrases built from the listing and the preferences).
    pub penalties: Vec<String>,
    /// What the hard filters could not check (from stage 1).
    pub notes: Vec<String>,
}

/// The fixed label of a feature.
pub fn label(name: &str) -> &'static str {
    match name {
        "skill_coverage" => "Skill coverage",
        "must_have_coverage" => "Must-have coverage",
        "seniority_fit" => "Seniority fit",
        "title_similarity" => "Title similarity",
        "location_fit" => "Location / remote fit",
        "recency" => "Recency",
        "company_preference" => "Watchlist / company",
        "source_quality" => "Source quality",
        _ => "Other",
    }
}

fn round2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

/// Each feature's points (weight share times value, on the 0-100 scale), most first.
pub fn contributions(f: &Features, w: &Weights) -> Vec<Contribution> {
    let total: f64 = w.as_array().iter().map(|(_, v)| v).sum();
    let mut out: Vec<Contribution> = f
        .as_array()
        .iter()
        .zip(w.as_array())
        .map(|((name, value), (_, weight))| Contribution {
            name: name.to_string(),
            label: label(name).to_string(),
            value: round2(*value),
            weight,
            points: if total > 0.0 { round2(100.0 * weight * value / total) } else { 0.0 },
        })
        .collect();
    // Stable: ties keep the fixed feature order.
    out.sort_by(|a, b| b.points.partial_cmp(&a.points).unwrap_or(std::cmp::Ordering::Equal));
    out
}

/// Soft penalties: what pulled the listing down that the user may care about. Fixed phrases
/// built only from the listing, the preferences and the profile's level.
fn penalties(l: &Listing, f: &Features, prefs: &Preferences, profile_level: Option<Level>) -> Vec<String> {
    let mut out = vec![];
    if f.seniority_fit < 0.7 {
        if let Some(level) = seniority_of(&l.title) {
            match (prefs.seniority_min, prefs.seniority_max, profile_level) {
                (None, None, Some(p)) => out.push(format!("{} role; your profile's titles are {}", level.label(), p.label())),
                (None, None, None) => {}
                _ => out.push(format!("{} is outside your seniority range", level.label())),
            }
        }
    }
    if f.location_fit == 0.0 {
        let place = l.location.trim();
        out.push(if place.is_empty() { "remote role; you chose on-site".to_string() } else { format!("{place} is not one of your places") });
    }
    if l.visa_unclear {
        out.push("may need a visa; sponsorship not mentioned".into());
    }
    if f.recency < 0.5 {
        out.push("older listing".into());
    }
    if f.source_quality < 0.5 && !l.description.trim().is_empty() {
        out.push("short listing description".into());
    }
    out
}

/// The explanation for one listing scored with the hand weights `w`.
pub fn explain(l: &Listing, x: &Extracted, w: &Weights, score: f64, semantic: f64, prefs: &Preferences, profile_level: Option<Level>) -> Explanation {
    explain_with(l, x, &Scorer::Hand(w.clone()), score, semantic, prefs, profile_level)
}

/// The explanation for one scored listing, naming the weights in use (hand or learned). Only the
/// feature shares depend on them: the matched skills, gaps, penalties and notes are the same
/// facts either way. Penalties that fail the fact guard are dropped.
pub fn explain_with(l: &Listing, x: &Extracted, scorer: &Scorer, score: f64, semantic: f64, prefs: &Preferences, profile_level: Option<Level>) -> Explanation {
    let features = scorer.contributions(&x.features);
    let top = features.iter().take(3).map(|c| c.name.clone()).collect();
    let source = format!("{}\n{}\n{}\n{}\n{}", l.title, l.company, l.location, l.description, prefs.locations.join("\n"));
    let penalties = penalties(l, &x.features, prefs, profile_level).into_iter().filter(|p| new_fact_problem(&source, p).is_none()).collect();
    Explanation {
        score,
        ranking: scorer.ranking(),
        semantic: round2(semantic.clamp(0.0, 1.0)),
        features,
        top,
        matched: x.matched.clone(),
        gaps: x.gaps.clone(),
        missing: x.missing.clone(),
        penalties,
        notes: l.notes.clone(),
    }
}
