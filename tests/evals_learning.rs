//! E4: does a model learned from feedback rank better than the hand weights, and only then get
//! used? (`docs/plans/hud-v2.plan.md`, Phase 3.)
//!
//! Scripted users (`evals/fixtures/feedback-sim.jsonl`) give simulated feedback over the E3
//! listings that pass the fixture preferences' hard filters: each event picks a listing and
//! saves it with probability `sigmoid(bias + taste . features)`, else dismisses it. A fixed seed
//! and no network, so every run reports the same numbers. The gate (`learning::gate`) splits the
//! events chronologically (70/30) and compares held-out AUCs.
//!
//! Targets (fixed, not the moving baseline):
//! - the user whose taste differs from the hand weights: at least 30 events, learned AUC at least
//!   0.03 above the hand AUC, model used;
//! - the sparse user (under 30 events) and the user whose taste is the hand weights: not used.

use resume::evalkit::{check_gate, check_target, load_baseline, write_result, Direction};
use resume::jobsearch::{rank_with, Listing};
use resume::keywords::Lexicon;
use resume::learning::feedback::{feature_vector, snapshot_of, Example, FEATURES};
use resume::learning::gate::{self, Decision, Refusal, MIN_EVENTS, MIN_GAIN};
use resume::learning::logreg::sigmoid;
use resume::matching::preferences::{Preferences, Weights};
use serde_json::{json, Value};
use std::path::PathBuf;

struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        self.0 >> 11
    }
    fn unit(&mut self) -> f64 {
        self.next() as f64 / (1u64 << 53) as f64
    }
}

/// The 8 feature values of every E3 listing that passes the fixture's hard filters, and the
/// fixture's hand weights.
fn listing_features() -> (Vec<[f64; 8]>, Weights) {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let p = resume::profile::Profile::load(&root.join("tests/fixtures/profile.toml")).unwrap();
    let lex = Lexicon::load(&root.join("tests/fixtures/lexicon.txt"), &p.all_skill_items()).unwrap();
    let raw = std::fs::read_to_string(root.join("evals/fixtures/listings.jsonl")).unwrap();
    let mut rows = raw.lines().map(|l| serde_json::from_str::<Value>(l).unwrap());
    let header = rows.next().unwrap();
    let prefs: Preferences = serde_json::from_value(header["preferences"].clone()).unwrap();
    let prefs = prefs.validate().unwrap();
    let listings: Vec<Listing> = rows
        .enumerate()
        .map(|(i, r)| Listing {
            id: format!("{i}"),
            title: r["title"].as_str().unwrap().into(),
            company: r["company"].as_str().unwrap().into(),
            location: r["location"].as_str().unwrap().into(),
            remote: r["remote"].as_bool().unwrap(),
            description: r["description"].as_str().unwrap().into(),
            url: format!("https://eval.test/{i}"),
            ..Default::default()
        })
        .collect();
    // No date: recency is neutral, so the numbers never depend on the day the eval runs.
    let ranked = rank_with(listings, &lex, &p.full_plain_text(), &prefs, &[], None);
    let mut out: Vec<(String, [f64; 8])> = ranked
        .results
        .iter()
        .map(|l| (l.id.clone(), feature_vector(&snapshot_of(&l.explanation.as_ref().unwrap().features)).expect("8 features")))
        .collect();
    // Fixture order, not rank order, so a ranking change does not reshuffle the simulation.
    out.sort_by_key(|(id, _)| id.parse::<u64>().unwrap());
    (out.into_iter().map(|(_, x)| x).collect(), prefs.weights)
}

/// One scripted user's simulated events.
fn simulate(user: &Value, seed: u64, listings: &[[f64; 8]], hand: &Weights) -> Vec<Example> {
    let hand_w: Vec<f64> = hand.as_array().iter().map(|(_, v)| *v).collect();
    let taste: Vec<f64> = match &user["taste"] {
        Value::String(s) if s == "hand" => {
            let scale = user["scale"].as_f64().unwrap();
            let total: f64 = hand_w.iter().sum();
            hand_w.iter().map(|w| scale * w / total).collect()
        }
        Value::Object(o) => FEATURES.iter().map(|f| o[*f].as_f64().unwrap_or_else(|| panic!("taste.{f}"))).collect(),
        other => panic!("taste must be \"hand\" or an object: {other}"),
    };
    let logit = |x: &[f64; 8]| x.iter().zip(&taste).map(|(a, b)| a * b).sum::<f64>();
    let bias = match &user["bias"] {
        // Centre on the listings, so about half the events are saves.
        Value::String(s) if s == "centre" => -listings.iter().map(logit).sum::<f64>() / listings.len() as f64,
        v => v.as_f64().unwrap(),
    };
    let n = user["events"].as_u64().unwrap() as usize;
    let mut r = Lcg(seed);
    (0..n)
        .map(|i| {
            let x = listings[(r.next() % listings.len() as u64) as usize];
            let positive = r.unit() < sigmoid(bias + logit(&x));
            Example { event_id: i as i64 + 1, at_ms: 60_000 * (i as u64 + 1), features: x, positive }
        })
        .collect()
}

struct Run {
    user: String,
    expect_used: bool,
    decision: Decision,
}

fn run_all() -> Vec<Run> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let raw = std::fs::read_to_string(root.join("evals/fixtures/feedback-sim.jsonl")).unwrap();
    let mut rows = raw.lines().filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str::<Value>(l).unwrap());
    let header = rows.next().unwrap();
    let seed = header["seed"].as_u64().unwrap();
    let (listings, hand) = listing_features();
    assert!(listings.len() >= 30, "enough distinct listings to simulate: {}", listings.len());
    rows.enumerate()
        .map(|(i, u)| {
            let events = simulate(&u, seed.wrapping_add(i as u64 * 7919), &listings, &hand);
            Run { user: u["user"].as_str().unwrap().to_string(), expect_used: u["expect_used"].as_bool().unwrap(), decision: gate::evaluate(&events, &hand) }
        })
        .collect()
}

#[test]
fn e4_learning_is_used_only_when_it_beats_the_hand_weights() {
    let runs = run_all();
    let by = |name: &str| runs.iter().find(|r| r.user == name).unwrap_or_else(|| panic!("no scripted user {name:?}"));
    let (differs, sparse, matches) = (by("differs"), by("sparse"), by("matches"));
    let d = &differs.decision;
    let (auc_learned, auc_hand) = (d.auc_learned.unwrap_or(f64::NAN), d.auc_hand.unwrap_or(f64::NAN));
    let auc_delta = auc_learned - auc_hand;
    let users: Vec<Value> = runs
        .iter()
        .map(|r| {
            json!({
                "user": r.user, "expect_used": r.expect_used, "used": r.decision.used, "refusal": r.decision.refusal,
                "reason": r.decision.reason, "auc_learned": r.decision.auc_learned, "auc_hand": r.decision.auc_hand,
                "n_events": r.decision.n_events, "positives": r.decision.positives, "negatives": r.decision.negatives,
                "weights": r.decision.model.as_ref().map(|m| m.weights), "iterations": r.decision.iterations,
            })
        })
        .collect();
    write_result(
        "e4_learning",
        &json!({
            "auc_learned": auc_learned,
            "auc_hand": auc_hand,
            "auc_delta": auc_delta,
            "n_events": d.n_events,
            "used": d.used,
            "sparse_used": sparse.decision.used,
            "sparse_reason": sparse.decision.reason,
            "nogain_used": matches.decision.used,
            "nogain_reason": matches.decision.reason,
            "min_events": MIN_EVENTS,
            "min_gain": MIN_GAIN,
            "users": users,
        }),
    );
    println!("E4 learning: learned AUC {auc_learned:.4} vs hand {auc_hand:.4} (delta {auc_delta:+.4}) on {} events: {}", d.n_events, if d.used { "used" } else { "not used" });
    for r in &runs {
        println!("  {}: {} ({})", r.user, if r.decision.used { "used" } else { "not used" }, r.decision.reason);
    }

    // Fixed targets.
    for r in &runs {
        assert_eq!(r.decision.used, r.expect_used, "{}: {}", r.user, r.decision.reason);
    }
    assert!(d.n_events >= MIN_EVENTS);
    check_target("e4", "auc_delta", auc_delta, MIN_GAIN, Direction::Higher).unwrap();
    assert_eq!(sparse.decision.refusal, Some(Refusal::TooFew), "{}", sparse.decision.reason);
    assert!(sparse.decision.n_events < MIN_EVENTS);
    assert!(!matches.decision.used && matches.decision.n_events >= MIN_EVENTS, "the no-gain user has enough events: {}", matches.decision.reason);

    // The baseline: the simulation is deterministic, so only the recorded rounding is slack.
    let base = load_baseline();
    check_gate(&base, "e4", "auc_learned", auc_learned, 0.0, Direction::Higher).unwrap();
    check_gate(&base, "e4", "auc_delta", auc_delta, 0.0, Direction::Higher).unwrap();
}

#[test]
fn e4_is_deterministic() {
    let (a, b) = (run_all(), run_all());
    for (x, y) in a.iter().zip(&b) {
        assert_eq!(x.decision, y.decision, "{}", x.user);
        let bits = |d: &Decision| d.model.as_ref().map(|m| m.weights.map(f64::to_bits));
        assert_eq!(bits(&x.decision), bits(&y.decision));
    }
}
