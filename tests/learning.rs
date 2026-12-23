//! Phase 3 T2: logistic regression, AUC, the E4 gate, the weights in use, and ranking with a
//! learned model.

use resume::jobsearch::{rank, rank_scored, Listing};
use resume::keywords::Lexicon;
use resume::learning::auc::auc;
use resume::learning::feedback::{Example, FeedbackKind, FEATURES};
use resume::learning::gate::{self, Refusal, MIN_EVENTS, MIN_GAIN};
use resume::learning::logreg::{self, gradient, loss, sigmoid, train, Model, TrainConfig};
use resume::learning::model;
use resume::matching::explain::Ranking;
use resume::matching::features::Features;
use resume::matching::preferences::{Preferences, Weights};
use resume::matching::score::{combine, Scorer};
use resume::store::jobs::NewFeedback;
use resume::store::Store;
use serde_json::{json, Value};
use std::path::PathBuf;

// ---------------------------------------------------------------- helpers

/// A tiny deterministic generator (no randomness in tests).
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

fn ex(id: i64, at_ms: u64, features: [f64; 8], positive: bool) -> Example {
    Example { event_id: id, at_ms, features, positive }
}

fn random_features(r: &mut Lcg) -> [f64; 8] {
    let mut x = [0.0; 8];
    for v in &mut x {
        *v = (r.unit() * 100.0).round() / 100.0;
    }
    x
}

/// Events whose label follows `taste` (a logit over the features) with no noise.
fn events_by(n: usize, seed: u64, taste: impl Fn(&[f64; 8]) -> f64) -> Vec<Example> {
    let mut r = Lcg(seed);
    (0..n)
        .map(|i| {
            let x = random_features(&mut r);
            ex(i as i64 + 1, 1_000 * (i as u64 + 1), x, taste(&x) > 0.0)
        })
        .collect()
}

/// A taste the hand weights cannot see: likes recent listings with short descriptions.
fn contrarian(x: &[f64; 8]) -> f64 {
    3.0 * x[5] - 3.0 * x[7] - 2.0 * x[0]
}

/// A taste that is the hand weights' own ranking.
fn hand_taste(x: &[f64; 8]) -> f64 {
    let w = Weights::default();
    let s: f64 = x.iter().zip(w.as_array()).map(|(v, (_, wt))| v * wt).sum();
    s - 0.5
}

fn bits(m: &Model) -> Vec<u64> {
    m.weights.iter().chain(std::iter::once(&m.bias)).map(|v| v.to_bits()).collect()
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

// ---------------------------------------------------------------- sigmoid, loss, gradient

#[test]
fn sigmoid_known_answers_and_no_overflow() {
    assert_eq!(sigmoid(0.0), 0.5);
    assert!((sigmoid(3f64.ln()) - 0.75).abs() < 1e-12);
    assert!((sigmoid(-(3f64.ln())) - 0.25).abs() < 1e-12);
    for z in [-1e6, -800.0, -40.0, 40.0, 800.0, 1e6] {
        let s = sigmoid(z);
        assert!(s.is_finite() && (0.0..=1.0).contains(&s), "sigmoid({z}) = {s}");
        assert!((sigmoid(z) + sigmoid(-z) - 1.0).abs() < 1e-12, "symmetric at {z}");
    }
}

#[test]
fn loss_and_gradient_known_answers_at_zero() {
    let mut a = [0.0; 8];
    a[0] = 1.0;
    let mut b = [0.0; 8];
    b[1] = 1.0;
    let data = [ex(1, 1, a, true), ex(2, 2, b, false)];
    let m = Model::zero();
    assert!((loss(&m, &data, 0.0) - 2f64.ln()).abs() < 1e-12, "log loss of p = 0.5 is ln 2");
    let g = gradient(&m, &data, 0.0);
    // mean((p - y) x): (0.5 - 1) * 1 / 2 and (0.5 - 0) * 1 / 2.
    assert!((g.weights[0] + 0.25).abs() < 1e-12, "{g:?}");
    assert!((g.weights[1] - 0.25).abs() < 1e-12, "{g:?}");
    assert!(g.weights[2..].iter().all(|v| *v == 0.0), "{g:?}");
    assert!(g.bias.abs() < 1e-12, "{g:?}");
    // L2 adds lambda * w to each weight (not the bias).
    let m2 = Model { weights: [1.0; 8], bias: 2.0 };
    let (g0, g1) = (gradient(&m2, &data, 0.0), gradient(&m2, &data, 0.1));
    for i in 0..8 {
        assert!((g1.weights[i] - g0.weights[i] - 0.1).abs() < 1e-12);
    }
    assert_eq!(g1.bias, g0.bias);
    assert!((loss(&m2, &data, 0.1) - loss(&m2, &data, 0.0) - 0.05 * 8.0).abs() < 1e-12, "lambda / 2 * |w|^2");
}

#[test]
fn gradient_matches_finite_differences() {
    let data = events_by(40, 7, contrarian);
    let m = Model { weights: [0.3, -0.2, 0.1, 0.5, -0.4, 0.7, 0.0, -0.6], bias: 0.15 };
    let lambda = 0.05;
    let g = gradient(&m, &data, lambda);
    let h = 1e-6;
    for i in 0..9 {
        let (mut up, mut down) = (m.clone(), m.clone());
        if i < 8 {
            up.weights[i] += h;
            down.weights[i] -= h;
        } else {
            up.bias += h;
            down.bias -= h;
        }
        let numeric = (loss(&up, &data, lambda) - loss(&down, &data, lambda)) / (2.0 * h);
        let analytic = if i < 8 { g.weights[i] } else { g.bias };
        assert!((numeric - analytic).abs() < 1e-6, "component {i}: numeric {numeric} vs analytic {analytic}");
    }
}

// ---------------------------------------------------------------- AUC

#[test]
fn auc_known_answers_ties_and_single_class() {
    assert_eq!(auc(&[0.9, 0.8, 0.1], &[true, true, false]), Some(1.0));
    assert_eq!(auc(&[0.1, 0.9], &[true, false]), Some(0.0));
    assert_eq!(auc(&[0.5, 0.5, 0.5, 0.5], &[true, false, true, false]), Some(0.5), "all ties count half");
    // Pairs: 0.9>0.5, 0.9>0.1, 0.5=0.5 (half), 0.5>0.1 -> 3.5 of 4.
    assert_eq!(auc(&[0.9, 0.5, 0.5, 0.1], &[true, true, false, false]), Some(0.875));
    assert_eq!(auc(&[0.3, 0.7], &[true, true]), None, "one class has no AUC");
    assert_eq!(auc(&[0.3, 0.7], &[false, false]), None);
    assert_eq!(auc(&[], &[]), None);
    assert_eq!(auc(&[0.3], &[true, false]), None, "lengths must agree");
}

#[test]
fn auc_agrees_with_the_pairwise_definition() {
    let mut r = Lcg(11);
    for _ in 0..50 {
        let n = 2 + (r.next() % 60) as usize;
        // Coarse scores so ties are common.
        let pairs: Vec<(f64, bool)> = (0..n).map(|_| ((r.next() % 7) as f64 / 7.0, r.next().is_multiple_of(3))).collect();
        let (s, y): (Vec<f64>, Vec<bool>) = pairs.iter().cloned().unzip();
        let ours = auc(&s, &y);
        if y.iter().all(|v| *v) || y.iter().all(|v| !*v) {
            assert_eq!(ours, None);
        } else {
            let expect = resume::evalkit::auc(&pairs);
            assert!((ours.unwrap() - expect).abs() < 1e-12, "{ours:?} vs {expect}");
        }
    }
}

// ---------------------------------------------------------------- training

#[test]
fn training_converges_and_learns_the_direction_of_the_taste() {
    let data = events_by(300, 3, contrarian);
    let t = train(&data, &TrainConfig::default());
    assert!(t.converged, "converged within {} iterations", logreg::MAX_ITERATIONS);
    assert!(t.iterations < logreg::MAX_ITERATIONS);
    assert!(gradient(&t.model, &data, logreg::LAMBDA).max_abs() <= logreg::TOLERANCE, "the stopping test is a real convergence test");
    assert!(t.model.weights[5] > 0.5, "likes recency: {:?}", t.model.weights);
    assert!(t.model.weights[7] < -0.5, "dislikes long descriptions: {:?}", t.model.weights);
    assert!(t.model.weights[0] < 0.0, "{:?}", t.model.weights);
    let s: Vec<f64> = data.iter().map(|e| t.model.probability(&e.features)).collect();
    let y: Vec<bool> = data.iter().map(|e| e.positive).collect();
    assert!(auc(&s, &y).unwrap() > 0.95);
}

#[test]
fn training_starts_from_zero_and_empty_data_gives_the_zero_model() {
    assert_eq!(Model::zero(), Model { weights: [0.0; 8], bias: 0.0 });
    let t = train(&[], &TrainConfig::default());
    assert_eq!(t.model, Model::zero());
    assert_eq!(t.iterations, 0);
    let one = train(&events_by(10, 1, contrarian), &TrainConfig { max_iterations: 0, ..Default::default() });
    assert_eq!(one.model, Model::zero(), "no steps, no change from zero");
}

#[test]
fn the_same_events_give_bit_identical_weights_in_any_order() {
    let data = events_by(200, 5, contrarian);
    let a = train(&data, &TrainConfig::default());
    let b = train(&data, &TrainConfig::default());
    assert_eq!(bits(&a.model), bits(&b.model));
    let mut shuffled = data.clone();
    let mut r = Lcg(99);
    for i in (1..shuffled.len()).rev() {
        shuffled.swap(i, (r.next() % (i as u64 + 1)) as usize);
    }
    assert_eq!(bits(&train(&shuffled, &TrainConfig::default()).model), bits(&a.model), "input order does not change the weights");
}

#[test]
fn equal_time_events_in_another_order_give_the_same_decision() {
    // Every 4 events share a time; ids differ between the two orders.
    let base = events_by(60, 8, contrarian);
    let timed: Vec<Example> = base.iter().enumerate().map(|(i, e)| ex(e.event_id, (i as u64 / 4) * 1000, e.features, e.positive)).collect();
    let mut other = timed.clone();
    for chunk in other.chunks_mut(4) {
        chunk.reverse();
    }
    for (i, e) in other.iter_mut().enumerate() {
        e.event_id = 1000 + i as i64;
    }
    let (a, b) = (gate::evaluate(&timed, &Weights::default()), gate::evaluate(&other, &Weights::default()));
    assert_eq!(a.used, b.used);
    assert_eq!(a.auc_learned.map(f64::to_bits), b.auc_learned.map(f64::to_bits));
    assert_eq!(a.auc_hand.map(f64::to_bits), b.auc_hand.map(f64::to_bits));
    assert_eq!(bits(a.model.as_ref().unwrap()), bits(b.model.as_ref().unwrap()));
}

#[test]
fn l2_shrinks_the_weights_as_lambda_grows() {
    let data = events_by(150, 9, contrarian);
    let norm = |lambda: f64| {
        let m = train(&data, &TrainConfig { lambda, ..Default::default() }).model;
        m.weights.iter().map(|w| w * w).sum::<f64>().sqrt()
    };
    let norms: Vec<f64> = [0.001, 0.01, 0.1, 1.0].iter().map(|l| norm(*l)).collect();
    for w in norms.windows(2) {
        assert!(w[1] < w[0], "norms must shrink as lambda grows: {norms:?}");
    }
}

#[test]
fn a_learned_score_is_always_between_0_and_100() {
    let mut r = Lcg(42);
    for i in 0..5_000 {
        let scale = [1.0, 10.0, 1e3, 1e6][i % 4];
        let mut m = Model::zero();
        for w in &mut m.weights {
            *w = (r.unit() * 2.0 - 1.0) * scale;
        }
        m.bias = (r.unit() * 2.0 - 1.0) * scale;
        let x = random_features(&mut r);
        let s = m.score(&x);
        assert!((0.0..=100.0).contains(&s), "score {s} for {m:?} at {x:?}");
        let f = features_of(&x);
        let via = Scorer::Learned(m.clone()).score(&f);
        assert!((0.0..=100.0).contains(&via));
        assert_eq!(via, s, "the scorer uses the model's score");
    }
}

#[test]
fn training_5000_events_is_fast() {
    let data = events_by(5_000, 13, contrarian);
    let t = std::time::Instant::now();
    let m = train(&data, &TrainConfig::default());
    let ms = t.elapsed().as_millis();
    let limit = if cfg!(debug_assertions) { 20_000 } else { 1_000 };
    println!("training 5,000 events: {ms} ms ({} iterations, limit {limit} ms)", m.iterations);
    assert!(ms < limit, "training 5,000 events took {ms} ms");
}

// ---------------------------------------------------------------- the gate

#[test]
fn gate_thresholds_are_constants() {
    assert_eq!(MIN_EVENTS, 30);
    assert_eq!(MIN_GAIN, 0.03);
    assert_eq!(gate::TRAIN_SHARE, (7, 10));
}

#[test]
fn split_is_chronological_70_30() {
    let data = events_by(40, 2, contrarian);
    let (train_part, held) = gate::split(&data);
    assert_eq!((train_part.len(), held.len()), (28, 12));
    let last_train = train_part.iter().map(|e| e.at_ms).max().unwrap();
    assert!(held.iter().all(|e| e.at_ms >= last_train), "the held-out events are the newest");
    let mut rev = data.clone();
    rev.reverse();
    assert_eq!(gate::split(&rev), (train_part, held), "input order does not matter");
}

#[test]
fn gate_refuses_with_too_few_events_and_says_how_many_more() {
    let d = gate::evaluate(&events_by(29, 4, contrarian), &Weights::default());
    assert!(!d.used);
    assert_eq!(d.refusal, Some(Refusal::TooFew));
    assert_eq!(d.n_events, 29);
    assert!(d.reason.contains("1 more event needed"), "{}", d.reason);
    assert!(d.model.is_none());
    let d = gate::evaluate(&events_by(12, 4, contrarian), &Weights::default());
    assert!(d.reason.contains("18 more events needed"), "{}", d.reason);
}

#[test]
fn gate_refuses_when_a_split_has_one_class() {
    let all_pos: Vec<Example> = events_by(40, 5, |_| 1.0);
    let d = gate::evaluate(&all_pos, &Weights::default());
    assert_eq!((d.used, d.refusal), (false, Some(Refusal::OneClass)), "{}", d.reason);
    assert!(d.reason.contains("likes and dislikes"), "{}", d.reason);
    // Training has both classes, the held-out part only likes.
    let mut mixed = events_by(40, 6, contrarian);
    for e in mixed.iter_mut().skip(28) {
        e.positive = true;
    }
    let mixed: Vec<Example> = mixed.into_iter().enumerate().map(|(i, e)| if i < 28 { ex(e.event_id, e.at_ms, e.features, i % 2 == 0) } else { e }).collect();
    let d = gate::evaluate(&mixed, &Weights::default());
    assert_eq!((d.used, d.refusal), (false, Some(Refusal::OneClass)), "{}", d.reason);
}

#[test]
fn gate_keeps_the_hand_weights_without_a_real_gain_and_states_both_aucs() {
    let d = gate::evaluate(&events_by(120, 7, hand_taste), &Weights::default());
    assert!(!d.used, "{d:?}");
    assert_eq!(d.refusal, Some(Refusal::NoGain));
    let (l, h) = (d.auc_learned.unwrap(), d.auc_hand.unwrap());
    assert!(l - h < MIN_GAIN);
    assert_eq!(d.auc_delta, Some(l - h));
    assert!(d.reason.contains(&format!("{l:.2}")) && d.reason.contains(&format!("{h:.2}")), "{}", d.reason);
    assert!(d.reason.contains("0.03"), "{}", d.reason);
}

#[test]
fn gate_uses_the_learned_model_when_it_beats_the_hand_weights() {
    let d = gate::evaluate(&events_by(60, 8, contrarian), &Weights::default());
    assert!(d.used, "{d:?}");
    assert_eq!(d.refusal, None);
    assert_eq!((d.n_events, d.n_train, d.n_held), (60, 42, 18));
    assert_eq!(d.positives + d.negatives, 60);
    assert!(d.auc_learned.unwrap() - d.auc_hand.unwrap() >= MIN_GAIN);
    assert!(d.reason.starts_with("Learned ranking in use"), "{}", d.reason);
    assert!(d.model.as_ref().is_some_and(Model::is_finite));
}

#[test]
fn gate_keeps_the_hand_weights_when_training_fails() {
    let cfg = TrainConfig { learning_rate: 1e300, ..Default::default() };
    let d = gate::evaluate_with(&events_by(60, 8, contrarian), &Weights::default(), &cfg);
    assert_eq!((d.used, d.refusal), (false, Some(Refusal::Error)), "{}", d.reason);
    assert!(d.model.is_none());
    let f = gate::failed("the database is locked");
    assert_eq!((f.used, f.refusal), (false, Some(Refusal::Error)));
    assert!(f.reason.contains("the database is locked"), "{}", f.reason);
}

// ---------------------------------------------------------------- the scorer in use

#[test]
fn the_scorer_in_use_is_the_hand_weights_unless_a_model_is_given() {
    let mut prefs = Preferences::default();
    prefs.weights.recency = 0.9;
    assert_eq!(Scorer::in_use(&prefs, None), Scorer::Hand(prefs.weights.clone()));
    let mut bad = prefs.clone();
    bad.weights = serde_json::from_value(json!({ "skill_coverage": 0.0, "must_have_coverage": 0.0, "seniority_fit": 0.0, "title_similarity": 0.0, "location_fit": 0.0, "recency": 0.0, "company_preference": 0.0, "source_quality": 0.0 })).unwrap();
    assert_eq!(Scorer::in_use(&bad, None), Scorer::Hand(Weights::default()), "invalid weights fall back to the defaults");
    let m = Model { weights: [1.0, 0.0, 0.0, 0.0, 0.0, 2.0, 0.0, -1.0], bias: -0.5 };
    let s = Scorer::in_use(&prefs, Some(&m));
    assert_eq!(s, Scorer::Learned(m.clone()));
    assert_eq!(s.ranking(), Ranking::Learned);
    assert_eq!(Scorer::in_use(&prefs, None).ranking(), Ranking::Hand);

    let x = [0.5, 0.2, 1.0, 0.3, 1.0, 0.8, 0.0, 0.4];
    let f = features_of(&x);
    assert_eq!(Scorer::Hand(prefs.weights.clone()).score(&f), combine(&f, &prefs.weights).unwrap());
    assert_eq!(s.score(&f), m.score(&x));
    // Learned contributions: the learned weight and weight x value, all 8 named, most first.
    let c = s.contributions(&f);
    assert_eq!(c.len(), 8);
    let mut names: Vec<&str> = c.iter().map(|c| c.name.as_str()).collect();
    names.sort();
    let mut all = FEATURES.to_vec();
    all.sort();
    assert_eq!(names, all);
    assert_eq!(c[0].name, "recency");
    assert_eq!(c[0].weight, 2.0);
    assert!((c[0].points - 1.6).abs() < 1e-9);
    let sq = c.iter().find(|c| c.name == "source_quality").unwrap();
    assert!((sq.points + 0.4).abs() < 1e-9, "a negative weight pulls down: {sq:?}");
}

// ---------------------------------------------------------------- ranking with a learned model

struct E3 {
    lex: Lexicon,
    profile: String,
    prefs: Preferences,
    listings: Vec<Listing>,
}

fn e3() -> E3 {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let p = resume::profile::Profile::load(&root.join("tests/fixtures/profile.toml")).unwrap();
    let lex = Lexicon::load(&root.join("tests/fixtures/lexicon.txt"), &p.all_skill_items()).unwrap();
    let raw = std::fs::read_to_string(root.join("evals/fixtures/listings.jsonl")).unwrap();
    let mut rows = raw.lines().map(|l| serde_json::from_str::<Value>(l).unwrap());
    let header = rows.next().unwrap();
    let prefs: Preferences = serde_json::from_value(header["preferences"].clone()).unwrap();
    let listings = rows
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
    E3 { lex, profile: p.full_plain_text(), prefs: prefs.validate().unwrap(), listings }
}

#[test]
fn with_no_learned_model_the_ranking_is_identical_to_the_hand_weighted_pipeline() {
    let E3 { lex, profile, prefs, listings } = e3();
    let today = Some(20_427);
    let a = resume::jobsearch::rank_with(listings.clone(), &lex, &profile, &prefs, &[], today);
    let b = rank_scored(listings, &lex, &profile, &prefs, &[], today, &Scorer::in_use(&prefs, None));
    assert_eq!(a.results, b.results);
    assert_eq!(a.filtered.len(), b.filtered.len());
    assert!(b.results.iter().all(|l| l.explanation.as_ref().unwrap().ranking == Ranking::Hand));
}

#[test]
fn hard_filters_remove_the_same_listings_with_a_learned_model() {
    let E3 { lex, profile, prefs, listings } = e3();
    let hand = rank(listings.clone(), &lex, &profile, &prefs);
    // A model that would love exactly the listings the filters remove (off-site, any title).
    let m = Model { weights: [-5.0, -5.0, 5.0, -5.0, -9.0, 0.0, 0.0, 3.0], bias: 1.0 };
    let learned = rank_scored(listings, &lex, &profile, &prefs, &[], None, &Scorer::Learned(m.clone()));
    let ids = |v: &[Listing]| {
        let mut ids: Vec<String> = v.iter().map(|l| l.id.clone()).collect();
        ids.sort();
        ids
    };
    let fids = |r: &resume::jobsearch::Ranked| {
        let mut ids: Vec<String> = r.filtered.iter().map(|f| f.listing.id.clone()).collect();
        ids.sort();
        ids
    };
    assert_eq!(fids(&learned), fids(&hand), "stage 1 removes the same listings");
    assert_eq!(ids(&learned.results), ids(&hand.results), "the model only reorders what passed stage 1");
    for l in &learned.results {
        let e = l.explanation.as_ref().unwrap();
        assert_eq!(e.ranking, Ranking::Learned);
        assert!((0.0..=100.0).contains(&l.fit));
        assert_eq!(e.score, l.fit);
    }
    for w in learned.results.windows(2) {
        assert!(w[0].fit >= w[1].fit, "best first by the learned score");
    }
    // The explanation's facts (matched skills, gaps) are the same as with the hand weights.
    for l in &learned.results {
        let h = hand.results.iter().find(|h| h.id == l.id).unwrap();
        let (a, b) = (l.explanation.as_ref().unwrap(), h.explanation.as_ref().unwrap());
        assert_eq!((&a.matched, &a.gaps, &a.missing), (&b.matched, &b.gaps, &b.missing));
    }
}

#[test]
fn ranking_300_listings_with_a_learned_model_is_fast() {
    let E3 { lex, profile, listings, .. } = e3();
    let many: Vec<Listing> = (0..300)
        .map(|i| {
            let mut l = listings[i % listings.len()].clone();
            l.id = format!("{i}");
            l.url = format!("https://eval.test/{i}");
            l.description = l.description.repeat(12);
            l
        })
        .collect();
    let m = Model { weights: [1.0, 0.5, 0.2, 0.8, 0.3, 0.1, 0.1, 0.1], bias: -1.0 };
    let prefs = Preferences::default();
    let t = std::time::Instant::now();
    let r = rank_scored(many, &lex, &profile, &prefs, &[], None, &Scorer::Learned(m));
    let ms = t.elapsed().as_millis();
    assert_eq!(r.results.len(), 300);
    let limit = if cfg!(debug_assertions) { 5_000 } else { 300 };
    println!("ranking 300 listings with a learned model: {ms} ms (limit {limit} ms)");
    assert!(ms < limit, "took {ms} ms");
}

// ---------------------------------------------------------------- the model in the store

fn feature_json(x: &[f64; 8]) -> Value {
    Value::Object(FEATURES.iter().zip(x).map(|(n, v)| (n.to_string(), json!(v))).collect())
}

/// Store labelled events (no job link needed for training data).
fn seed(s: &Store, data: &[Example]) {
    for e in data {
        let kind = if e.positive { FeedbackKind::Save } else { FeedbackKind::Dismiss };
        s.jobs().record_feedback(&NewFeedback { job_id: None, app_id: Some(format!("app-{}", e.event_id)), kind, features: feature_json(&e.features), at_ms: e.at_ms }).unwrap();
    }
}

#[test]
fn the_switch_is_on_by_default_and_survives_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    {
        let s = Store::open(&path).unwrap();
        assert!(model::use_learned(&s).unwrap(), "on by default");
        model::set_use_learned(&s, false).unwrap();
    }
    let s = Store::open(&path).unwrap();
    assert!(!model::use_learned(&s).unwrap(), "the choice survives a restart");
}

#[test]
fn retrain_records_each_decision_and_the_scorer_follows_it() {
    let s = Store::open_in_memory().unwrap();
    let prefs = Preferences::default();
    assert_eq!(model::latest(&s).unwrap(), None);
    assert_eq!(model::in_use(&s, &prefs).unwrap(), Scorer::Hand(prefs.weights.clone()), "no retrain yet: hand weights");

    let data = events_by(60, 8, contrarian);
    seed(&s, &data[..12]);
    let d = model::retrain(&s, &prefs.weights, 5_000).unwrap();
    assert_eq!((d.decision.used, d.decision.refusal, d.decision.n_events), (false, Some(Refusal::TooFew), 12));
    assert_eq!(d.trained_ms, 5_000);
    assert_eq!(model::latest(&s).unwrap().as_ref(), Some(&d));
    assert_eq!(model::in_use(&s, &prefs).unwrap().ranking(), Ranking::Hand);

    seed(&s, &data[12..]);
    let d = model::retrain(&s, &prefs.weights, 6_000).unwrap();
    assert!(d.decision.used, "{}", d.decision.reason);
    assert_eq!(d.decision, gate::evaluate(&data, &prefs.weights), "the stored decision is the gate's, model bits included");
    let latest = model::latest(&s).unwrap().unwrap();
    assert_eq!(bits(latest.decision.model.as_ref().unwrap()), bits(d.decision.model.as_ref().unwrap()), "the model round-trips bit for bit");
    assert_eq!(model::in_use(&s, &prefs).unwrap(), Scorer::Learned(d.decision.model.clone().unwrap()));

    // The switch forces the hand weights even though the gate passed.
    model::set_use_learned(&s, false).unwrap();
    assert_eq!(model::in_use(&s, &prefs).unwrap(), Scorer::Hand(prefs.weights.clone()));
    model::set_use_learned(&s, true).unwrap();
    assert_eq!(model::in_use(&s, &prefs).unwrap().ranking(), Ranking::Learned);

    // A failed retrain keeps the hand weights with its reason.
    let f = model::record_failure(&s, "the database is locked", 7_000).unwrap();
    assert_eq!(f.decision.refusal, Some(Refusal::Error));
    assert_eq!(model::in_use(&s, &prefs).unwrap().ranking(), Ranking::Hand);
}

#[test]
fn rejects_and_events_without_a_snapshot_are_not_trained_on() {
    let s = Store::open_in_memory().unwrap();
    let data = events_by(40, 8, contrarian);
    seed(&s, &data);
    s.jobs().record_feedback(&NewFeedback { job_id: None, app_id: Some("r".into()), kind: FeedbackKind::Reject, features: feature_json(&[0.5; 8]), at_ms: 99_000 }).unwrap();
    s.jobs().record_feedback(&NewFeedback { job_id: None, app_id: Some("p".into()), kind: FeedbackKind::Build, features: json!({}), at_ms: 99_001 }).unwrap();
    let d = model::retrain(&s, &Weights::default(), 1).unwrap();
    assert_eq!(d.decision.n_events, 40);
}

#[test]
fn old_decisions_are_pruned() {
    let s = Store::open_in_memory().unwrap();
    for i in 0..(resume::store::learning::MAX_KEPT + 5) {
        s.learning().record(&gate::failed("x"), i as u64).unwrap();
    }
    assert_eq!(s.learning().count().unwrap(), resume::store::learning::MAX_KEPT);
    assert_eq!(s.learning().latest().unwrap().unwrap().trained_ms, (resume::store::learning::MAX_KEPT + 4) as u64);
}
