//! The 0-100 score: the weighted mean of the 8 features ([`combine`]), and the ranking of the
//! listings that passed stage 1 ([`score_listings`]: stage 2 semantic similarity, stage 3
//! features and score, an explanation for each, best first).

use crate::jobsearch::Listing;
use crate::learning::logreg::Model;
use crate::matching::explain::{contributions, explain_with, label, Contribution, Ranking};
use crate::matching::features::{extract_with, Context, Features};
use crate::matching::preferences::{Preferences, Weights};
use crate::matching::semantic::{similarities, Tfidf};
use std::cmp::Ordering;

/// Why weights or features cannot be combined.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScoreError {
    /// Every weight is 0.
    ZeroWeights,
    /// A weight is outside [0, 1] or not a number.
    Weight(&'static str),
    /// A feature is outside [0, 1] or not a number.
    Feature(&'static str),
}

impl std::fmt::Display for ScoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ScoreError::ZeroWeights => write!(f, "at least one weight must be above 0"),
            ScoreError::Weight(n) => write!(f, "weight {n} must be between 0 and 1"),
            ScoreError::Feature(n) => write!(f, "feature {n} must be between 0 and 1"),
        }
    }
}

impl std::error::Error for ScoreError {}

fn unit(v: f64) -> bool {
    v.is_finite() && (0.0..=1.0).contains(&v)
}

/// Weights are each in [0, 1] and not all 0.
pub fn validate_weights(w: &Weights) -> Result<(), ScoreError> {
    let all = w.as_array();
    if let Some((name, _)) = all.iter().find(|(_, v)| !unit(*v)) {
        return Err(ScoreError::Weight(name));
    }
    if all.iter().all(|(_, v)| *v == 0.0) {
        return Err(ScoreError::ZeroWeights);
    }
    Ok(())
}

/// `100 * sum(w_i * f_i) / sum(w_i)`, rounded to one decimal.
pub fn combine(f: &Features, w: &Weights) -> Result<f64, ScoreError> {
    validate_weights(w)?;
    if let Some((name, _)) = f.as_array().iter().find(|(_, v)| !unit(*v)) {
        return Err(ScoreError::Feature(name));
    }
    let total: f64 = w.as_array().iter().map(|(_, v)| v).sum();
    let sum: f64 = f.as_array().iter().zip(w.as_array()).map(|((_, v), (_, wt))| v * wt).sum();
    Ok(((1000.0 * sum / total).round() / 10.0).clamp(0.0, 100.0))
}

/// The weights in use for a ranking: the user's hand weights, or a learned model that passed the
/// E4 gate. Every score and explanation goes through it.
#[derive(Clone, Debug, PartialEq)]
pub enum Scorer {
    Hand(Weights),
    Learned(Model),
}

impl Scorer {
    /// The one place that picks the weights: the learned model when one is given (the caller
    /// passes it only when the gate passed and the switch is on), otherwise the preference
    /// weights (the defaults when they are invalid).
    pub fn in_use(prefs: &Preferences, learned: Option<&Model>) -> Scorer {
        match learned {
            Some(m) => Scorer::Learned(m.clone()),
            None if validate_weights(&prefs.weights).is_ok() => Scorer::Hand(prefs.weights.clone()),
            None => Scorer::Hand(Weights::default()),
        }
    }

    pub fn ranking(&self) -> Ranking {
        match self {
            Scorer::Hand(_) => Ranking::Hand,
            Scorer::Learned(_) => Ranking::Learned,
        }
    }

    /// The 0-100 score of one listing's features.
    pub fn score(&self, f: &Features) -> f64 {
        match self {
            Scorer::Hand(w) => combine(f, w).unwrap_or(0.0),
            Scorer::Learned(m) => m.score(&values(f)),
        }
    }

    /// Each feature's share, most first. For a learned model: the learned weight and weight x
    /// value (log-odds points, negative when the feature pulls the listing down).
    pub fn contributions(&self, f: &Features) -> Vec<Contribution> {
        match self {
            Scorer::Hand(w) => contributions(f, w),
            Scorer::Learned(m) => {
                let mut out: Vec<Contribution> = f
                    .as_array()
                    .iter()
                    .zip(m.weights)
                    .map(|((name, value), weight)| Contribution {
                        name: name.to_string(),
                        label: label(name).to_string(),
                        value: round2(*value),
                        weight,
                        points: round2(weight * value),
                    })
                    .collect();
                out.sort_by(|a, b| b.points.partial_cmp(&a.points).unwrap_or(Ordering::Equal));
                out
            }
        }
    }
}

fn values(f: &Features) -> [f64; 8] {
    f.as_array().map(|(_, v)| v)
}

fn round2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

/// [`score_listings`] with the given weights in use. Ties go to the more similar text, then the
/// newer listing, then the id, so the input order never matters.
pub fn score_listings_with(listings: Vec<Listing>, ctx: &Context, scorer: &Scorer) -> Vec<Listing> {
    let texts: Vec<String> = listings.iter().map(|l| format!("{}\n{}", l.title, l.description)).collect();
    let refs: Vec<&str> = texts.iter().map(String::as_str).collect();
    let semantic = similarities(&ctx.profile.text, &refs);
    let titles: Vec<&str> = ctx.profile.titles.iter().map(String::as_str).collect();
    let title_idf = Tfidf::fit(&titles);
    // Where the user can work, worked out once per ranking (the location_fit feature).
    let user = crate::matching::eligibility::UserRegions::resolve(ctx.prefs);
    let mut scored: Vec<(f64, Listing)> = listings
        .into_iter()
        .zip(semantic)
        .map(|(mut l, sim)| {
            let x = extract_with(&l, ctx, &title_idf, &user);
            let mut score = scorer.score(&x.features);
            if l.visa_unclear {
                // fix-job-search-visa D3: a move without a visa word ranks a little lower.
                score = ((score - crate::matching::filter::VISA_UNCLEAR_POINTS).max(0.0) * 10.0).round() / 10.0;
            }
            l.fit = score;
            l.matched = x.matched.clone();
            l.signals = x.signals;
            l.explanation = Some(explain_with(&l, &x, scorer, score, sim, ctx.prefs, ctx.profile.level));
            (sim, l)
        })
        .collect();
    scored.sort_by(|(sa, a), (sb, b)| {
        b.fit
            .partial_cmp(&a.fit)
            .unwrap_or(Ordering::Equal)
            .then_with(|| sb.partial_cmp(sa).unwrap_or(Ordering::Equal))
            .then_with(|| b.posted.cmp(&a.posted))
            .then_with(|| a.id.cmp(&b.id))
            .then_with(|| a.url.cmp(&b.url))
    });
    scored.into_iter().map(|(_, l)| l).collect()
}

/// Score every listing (stages 2 and 3) with the preference weights, attach its explanation,
/// and order best first. Invalid preference weights (rejected when saved) fall back to the
/// defaults.
pub fn score_listings(listings: Vec<Listing>, ctx: &Context) -> Vec<Listing> {
    score_listings_with(listings, ctx, &Scorer::in_use(ctx.prefs, None))
}
