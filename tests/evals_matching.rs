//! E3: ranking quality of the job search pipeline on a hand-labelled listing set (graded 0-2
//! against the fixture profile), plus hard-filter violations in the top 10. The pipeline runs
//! with the preferences in the fixture header, exactly as the Jobs stage does (stage 1 hard
//! filters, then the semantic stage and the 8-feature score). Every explanation is checked: the
//! skills it names come from the profile and the listing, and its text passes the fact guard.
//!
//! The Phase 2 gate (fixed targets, `docs/plans/hud-v2.plan.md`): NDCG@10 of at least 0.7678,
//! P@5 (strong) of at least 0.6 and 0 hard-filter violations in the top 10, with and without the
//! rerank. Against overfitting the 60 labelled listings (`docs/evals/e3-iterations.md`): the
//! default weights stay interpretable (each in (0, 0.5], summing to 1), the gate holds on each
//! held-out half of the set (even and odd ids), and it still holds when any single default weight
//! is halved or raised by half. NDCG over the whole ranking is also recorded, because NDCG@10
//! alone saturates on this set.

use resume::evalkit::{check_gate, check_target, load_baseline, ndcg_at_k, parity_halves, precision_at_k, write_result, Direction};
use resume::jobsearch::{rank, Listing};
use resume::compose::new_fact_problem;
use resume::keywords::{term_in, Lexicon};
use resume::matching::preferences::{Preferences, Weights};
use serde_json::{json, Value};
use std::collections::HashMap;
use resume::matching::rerank::{self, RerankConfig, RerankContext, RerankStatus};
use resume::store::SharedStore;
use std::path::PathBuf;
use std::sync::Arc;

/// Phase 2 targets for E3 (baseline 0.6678 + 0.1; P@5 (strong) not below its baseline 0.6).
const TARGET_NDCG10: f64 = 0.7678;
const TARGET_P5_STRONG: f64 = 0.6;
/// The largest NDCG@10 gap allowed between the two held-out halves.
const MAX_HALF_GAP: f64 = 0.1;
/// Baseline tolerance for `ndcg_all`, `ndcg10_even` and `ndcg10_odd` (see `gate_depth`): about the
/// recorded precision. The smallest regressions the depth test models move them by 0.003 or more.
const DEPTH_TOLERANCE: f64 = 0.001;

/// The E3 fixture: the profile, the lexicon, the fixture preferences, the listings and their
/// labels (url -> (grade, labelled hard violation)).
struct E3Fixture {
    p: resume::profile::Profile,
    lex: Lexicon,
    profile: String,
    prefs: Preferences,
    labels: HashMap<String, (u8, bool)>,
    listings: Vec<Listing>,
}

fn e3_fixture() -> E3Fixture {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let p = resume::profile::Profile::load(&root.join("tests/fixtures/profile.toml")).unwrap();
    let lex = Lexicon::load(&root.join("tests/fixtures/lexicon.txt"), &p.all_skill_items()).unwrap();
    let profile = p.full_plain_text();
    let raw = std::fs::read_to_string(root.join("evals/fixtures/listings.jsonl")).unwrap();
    let mut rows = raw.lines().map(|l| serde_json::from_str::<Value>(l).unwrap());
    let header = rows.next().unwrap();
    let prefs: Preferences = serde_json::from_value(header["preferences"].clone()).expect("fixture preferences parse");
    let prefs = prefs.validate().expect("fixture preferences are valid");
    let mut labels: HashMap<String, (u8, bool)> = HashMap::new();
    let listings: Vec<Listing> = rows
        .enumerate()
        .map(|(i, r)| {
            let url = format!("https://eval.test/{i}");
            labels.insert(url.clone(), (r["grade"].as_u64().unwrap() as u8, r["hard_violation"].as_bool().unwrap_or(false)));
            Listing {
                id: format!("{i}"),
                title: r["title"].as_str().unwrap().into(),
                company: r["company"].as_str().unwrap().into(),
                location: r["location"].as_str().unwrap().into(),
                remote: r["remote"].as_bool().unwrap(),
                description: r["description"].as_str().unwrap().into(),
                url,
                ..Default::default()
            }
        })
        .collect();
    E3Fixture { p, lex, profile, prefs, labels, listings }
}

/// The baseline gate for the metrics that look past the saturated NDCG@10 (`ndcg_all` and the
/// held-out halves' NDCG@10). The ranking is deterministic, so the tolerance only has to absorb
/// the 4-decimal rounding in `scripts/evals.sh`, not noise.
fn gate_depth(base: &Value, metric: &str, value: f64) -> Result<(), String> {
    check_gate(base, "e3", metric, value, DEPTH_TOLERANCE, Direction::Higher)
}

#[test]
fn e3_matching_ranks_relevant_roles_first() {
    let E3Fixture { p, lex, profile, prefs, labels, listings } = e3_fixture();
    let total = listings.len();
    let ranked = rank(listings.clone(), &lex, &profile, &prefs);

    // Stage 4 on, with the deterministic Fake provider (no network): same set, same preferences.
    let mut prefs_on = prefs.clone();
    prefs_on.rerank.enabled = true;
    let summary = rerank::profile_summary(&p);
    let ctx = RerankContext { profile_summary: &summary, prefs: &prefs_on, lex: &lex, today: "2026-12-05" };
    let mut reranked = ranked.results.clone();
    let db = SharedStore::in_memory().unwrap();
    let outcome = rerank::run(&mut reranked, Some(Arc::new(resume::ai::Fake)), &db, &RerankConfig::default(), &ctx);

    let label = |l: &Listing| labels[&l.url];
    let rel: Vec<u8> = ranked.results.iter().map(|l| if label(l).1 { 0 } else { label(l).0 }).collect();
    let ndcg10 = ndcg_at_k(&rel, 10);
    let p5 = precision_at_k(&rel, 5, 2);
    let violations_top10 = ranked.results.iter().take(10).filter(|l| label(l).1).count();
    let rel_rr: Vec<u8> = reranked.iter().map(|l| if label(l).1 { 0 } else { label(l).0 }).collect();
    let ndcg10_rr = ndcg_at_k(&rel_rr, 10);
    let p5_rr = precision_at_k(&rel_rr, 5, 2);
    let violations_top10_rr = reranked.iter().take(10).filter(|l| label(l).1).count();
    let ndcg_all = ndcg_at_k(&rel, rel.len());
    // Held-out halves: the same ranking seen through the even ids and through the odd ids.
    let half = |v: Vec<Listing>| {
        let r: Vec<u8> = v.iter().map(|l| if label(l).1 { 0 } else { label(l).0 }).collect();
        (ndcg_at_k(&r, 10), precision_at_k(&r, 5, 2), v.iter().take(10).filter(|l| label(l).1).count())
    };
    let id_num = |l: &Listing| l.id.parse::<u64>().expect("numeric eval id");
    let (even, odd) = parity_halves(&ranked.results, id_num);
    let (ndcg10_even, p5_even, violations_even) = half(even);
    let (ndcg10_odd, p5_odd, violations_odd) = half(odd);
    // Sensitivity: halve or raise by half one default weight at a time and re-rank.
    let defaults = Weights::default();
    let mut sensitivity: Vec<(String, f64, f64, usize)> = vec![];
    for (name, w) in defaults.as_array() {
        for factor in [0.5, 1.5] {
            let mut v = serde_json::to_value(&defaults).unwrap();
            v[name] = json!(w * factor);
            let mut p = prefs.clone();
            p.weights = serde_json::from_value(v).unwrap();
            let r = rank(listings.clone(), &lex, &profile, &p).results;
            let rr: Vec<u8> = r.iter().map(|l| if label(l).1 { 0 } else { label(l).0 }).collect();
            sensitivity.push((format!("{name} x{factor}"), ndcg_at_k(&rr, 10), precision_at_k(&rr, 5, 2), r.iter().take(10).filter(|l| label(l).1).count()));
        }
    }
    let sens_min_ndcg = sensitivity.iter().map(|s| s.1).fold(f64::INFINITY, f64::min);
    let sens_min_p5 = sensitivity.iter().map(|s| s.2).fold(f64::INFINITY, f64::min);
    let sens_max_violations = sensitivity.iter().map(|s| s.3).max().unwrap_or(0);
    let sorted_ids = |v: &[Listing]| {
        let mut ids: Vec<String> = v.iter().map(|l| l.id.clone()).collect();
        ids.sort();
        ids
    };
    let same_set = sorted_ids(&reranked) == sorted_ids(&ranked.results);
    let labelled_violations = labels.values().filter(|v| v.1).count();
    let violations_filtered = ranked.filtered.iter().filter(|f| label(&f.listing).1).count();
    let strong_filtered: Vec<String> = ranked.filtered.iter().filter(|f| label(&f.listing).0 == 2).map(|f| f.listing.title.clone()).collect();
    // The why: matched skills are in the profile and the listing, gaps only in the listing, and
    // every penalty or note passes the central fact guard.
    let mut guard_failures: Vec<String> = vec![];
    for l in &ranked.results {
        let Some(e) = &l.explanation else {
            guard_failures.push(format!("{}: no explanation", l.title));
            continue;
        };
        let jd = format!("{}\n{}", l.title, l.description);
        let term = |s: &str| lex.term_for_exact(s).map(|i| &lex.terms[i]);
        for m in &e.matched {
            if !term(m).is_some_and(|t| term_in(&profile, t) && term_in(&jd, t)) {
                guard_failures.push(format!("{}: matched {m} is not in both the profile and the listing", l.title));
            }
        }
        for g in e.gaps.iter().chain(&e.missing) {
            if !term(g).is_some_and(|t| term_in(&jd, t) && !term_in(&profile, t)) {
                guard_failures.push(format!("{}: gap {g} is not a listing skill missing from the profile", l.title));
            }
        }
        let source = format!("{}\n{}\n{}\n{}\n{profile}", l.title, l.company, l.location, l.description);
        for line in e.penalties.iter().chain(&e.notes) {
            if let Some(why) = new_fact_problem(&source, line) {
                guard_failures.push(format!("{}: {line:?} {why}", l.title));
            }
        }
    }
    let top: Vec<String> = ranked
        .results
        .iter()
        .take(10)
        .map(|l| {
            let why = l.explanation.as_ref().map(|e| e.top.join(", ")).unwrap_or_default();
            format!("{:.1} g{}{} {} [{why}]", l.fit, label(l).0, if label(l).1 { " VIOLATION" } else { "" }, l.title)
        })
        .collect();
    write_result(
        "e3_matching",
        &json!({
            "listings": total,
            "ranked": ranked.results.len(),
            "filtered": ranked.filtered.len(),
            "violations_filtered": violations_filtered,
            "labelled_violations": labelled_violations,
            "ndcg10": ndcg10,
            "p5_strong": p5,
            "hard_violations_top10": violations_top10,
            "explanation_guard_failures": guard_failures.len(),
            "top10": top,
            "rerank_status": outcome.status,
            "ndcg10_rerank": ndcg10_rr,
            "p5_strong_rerank": p5_rr,
            "hard_violations_top10_rerank": violations_top10_rr,
            "ndcg_all": ndcg_all,
            "ndcg10_even": ndcg10_even,
            "ndcg10_odd": ndcg10_odd,
            "p5_strong_even": p5_even,
            "p5_strong_odd": p5_odd,
            "hard_violations_top10_even": violations_even,
            "hard_violations_top10_odd": violations_odd,
            "sensitivity_min_ndcg10": sens_min_ndcg,
            "sensitivity_min_p5_strong": sens_min_p5,
            "sensitivity_max_violations": sens_max_violations,
            "weights": defaults,
        }),
    );
    println!(
        "E3 matching: NDCG@10 {ndcg10:.3}, P@5(strong) {p5:.2}, hard-filter violations in top 10: {violations_top10} (stage 1 removed {} of {total}; {violations_filtered}/{labelled_violations} labelled violations)",
        ranked.filtered.len()
    );
    for t in &top {
        println!("  {t}");
    }
    println!("E3 matching NDCG over the whole ranking {ndcg_all:.4}");
    println!("E3 held-out halves: even ids NDCG@10 {ndcg10_even:.4} P@5 {p5_even:.2} violations {violations_even}; odd ids NDCG@10 {ndcg10_odd:.4} P@5 {p5_odd:.2} violations {violations_odd}");
    println!("E3 weight sensitivity (each default weight x0.5 and x1.5): min NDCG@10 {sens_min_ndcg:.4}, min P@5 {sens_min_p5:.2}, max violations {sens_max_violations}");
    println!("E3 matching with rerank (Fake): NDCG@10 {ndcg10_rr:.3}, P@5(strong) {p5_rr:.2}, hard-filter violations in top 10: {violations_top10_rr} ({:?})", outcome.status);
    assert!(guard_failures.is_empty(), "explanations must only name facts: {guard_failures:#?}");
    assert!(total >= 55);
    assert_eq!(violations_top10, 0, "hard-filter violations in the top 10");
    assert_eq!(violations_filtered, labelled_violations, "stage 1 removes every labelled violation");
    assert!(strong_filtered.is_empty(), "stage 1 must not remove a strong fit: {strong_filtered:?}");
    // Stage 4 never adds, drops or brings back a listing, and must not hurt.
    assert_eq!(outcome.status, RerankStatus::Applied, "{}", outcome.message);
    assert!(same_set, "the rerank only reorders");
    assert_eq!(violations_top10_rr, 0, "hard-filter violations in the top 10 with the rerank on");
    assert!(ndcg10_rr >= ndcg10 - 1e-9, "rerank lowered NDCG@10: {ndcg10_rr} < {ndcg10}");
    assert!(p5_rr >= p5 - 1e-9, "rerank lowered P@5 (strong): {p5_rr} < {p5}");
    let base = load_baseline();
    check_gate(&base, "e3", "ndcg10", ndcg10, 0.01, Direction::Higher).unwrap();
    check_gate(&base, "e3", "p5_strong", p5, 0.0, Direction::Higher).unwrap();
    check_gate(&base, "e3", "hard_violations_top10", violations_top10 as f64, 0.0, Direction::Lower).unwrap();
    gate_depth(&base, "ndcg_all", ndcg_all).unwrap();
    check_gate(&base, "e3", "ndcg10_rerank", ndcg10_rr, 0.01, Direction::Higher).unwrap();
    check_gate(&base, "e3", "p5_strong_rerank", p5_rr, 0.0, Direction::Higher).unwrap();
    gate_depth(&base, "ndcg10_even", ndcg10_even).unwrap();
    gate_depth(&base, "ndcg10_odd", ndcg10_odd).unwrap();
    check_gate(&base, "e3", "p5_strong_even", p5_even, 0.0, Direction::Higher).unwrap();
    check_gate(&base, "e3", "p5_strong_odd", p5_odd, 0.0, Direction::Higher).unwrap();
    check_gate(&base, "e3", "sensitivity_min_ndcg10", sens_min_ndcg, 0.01, Direction::Higher).unwrap();

    // The Phase 2 gate: fixed targets, with and without the rerank.
    let gate = |suffix: &str, n: f64, p: f64, v: usize| {
        check_target("e3", &format!("ndcg10{suffix}"), n, TARGET_NDCG10, Direction::Higher).unwrap();
        check_target("e3", &format!("p5_strong{suffix}"), p, TARGET_P5_STRONG, Direction::Higher).unwrap();
        check_target("e3", &format!("hard_violations_top10{suffix}"), v as f64, 0.0, Direction::Lower).unwrap();
    };
    gate("", ndcg10, p5, violations_top10);
    gate("_rerank", ndcg10_rr, p5_rr, violations_top10_rr);
    // Overfitting guards: each held-out half passes on its own and the halves agree.
    gate("_even", ndcg10_even, p5_even, violations_even);
    gate("_odd", ndcg10_odd, p5_odd, violations_odd);
    assert!((ndcg10_even - ndcg10_odd).abs() <= MAX_HALF_GAP, "held-out halves disagree: even {ndcg10_even} vs odd {ndcg10_odd}");
    // No knife-edge weights: the gate survives every single-weight perturbation.
    for (what, n, p, v) in &sensitivity {
        assert!(*n >= TARGET_NDCG10 && *p >= TARGET_P5_STRONG && *v == 0, "gate fails with {what}: NDCG@10 {n}, P@5 {p}, violations {v}");
    }
    // Interpretable defaults: every feature counts, none dominates, and they read as shares.
    let w = defaults.as_array();
    assert!(w.iter().all(|(_, v)| *v > 0.0 && *v <= 0.5), "each default weight in (0, 0.5]: {w:?}");
    assert!((w.iter().map(|(_, v)| v).sum::<f64>() - 1.0).abs() < 1e-9, "default weights sum to 1: {w:?}");
}

/// Move the item at `from` to `to` in a relevance list, shifting the rest.
fn moved(rel: &[u8], from: usize, to: usize) -> Vec<u8> {
    let mut v = rel.to_vec();
    let x = v.remove(from);
    v.insert(to, x);
    v
}

/// The baseline gate on the lower-down metrics must catch a real regression, not absorb it as
/// slack: the ranking is deterministic, so a tolerance only has to cover rounding.
#[test]
fn e3_depth_gate_catches_a_regression_lower_down() {
    let E3Fixture { lex, profile, prefs, labels, listings, .. } = e3_fixture();
    let ranked = rank(listings, &lex, &profile, &prefs).results;
    let grade = |l: &Listing| if labels[&l.url].1 { 0 } else { labels[&l.url].0 };
    let base = load_baseline();

    // The known weak spot: the two lowest-ranked strong fits sink to the very bottom.
    let rel: Vec<u8> = ranked.iter().map(grade).collect();
    let strong: Vec<usize> = rel.iter().enumerate().filter(|(_, &g)| g == 2).map(|(i, _)| i).collect();
    assert!(strong.len() >= 2);
    let last = rel.len() - 1;
    let sunk = moved(&moved(&rel, strong[strong.len() - 1], last), strong[strong.len() - 2], last);
    let ndcg_all = ndcg_at_k(&sunk, sunk.len());
    println!("E3 depth gate: NDCG(all) {:.4} -> {ndcg_all:.4} with the two lowest strong fits at the bottom", ndcg_at_k(&rel, rel.len()));
    assert!(gate_depth(&base, "ndcg_all", ndcg_all).is_err(), "the ndcg_all gate let NDCG(all) {ndcg_all:.4} pass with the two lowest strong fits at the bottom");

    // On each held-out half, the smallest regression NDCG@10 can see: the lowest strong fit in the
    // top 10 that sits just above a weaker listing swaps places with it.
    let id_num = |l: &Listing| l.id.parse::<u64>().expect("numeric eval id");
    let (even, odd) = parity_halves(&ranked, id_num);
    for (name, half) in [("ndcg10_even", even), ("ndcg10_odd", odd)] {
        let rel: Vec<u8> = half.iter().map(grade).collect();
        let Some(fit) = (0..10.min(rel.len() - 1)).rev().find(|&i| rel[i] == 2 && rel[i + 1] < 2) else {
            panic!("{name}: no strong fit in the top 10 above a weaker listing")
        };
        let mut dropped = rel.clone();
        dropped.swap(fit, fit + 1);
        let ndcg10 = ndcg_at_k(&dropped, 10);
        println!("E3 depth gate: {name} {:.4} -> {ndcg10:.4} with one strong fit one place lower", ndcg_at_k(&rel, 10));
        assert!(gate_depth(&base, name, ndcg10).is_err(), "the {name} gate let NDCG@10 {ndcg10:.4} pass with a strong fit one place lower");
    }
}

// ------------------------------------------------------------------ the hard set (D13a)

/// `ndcg10_hard` measured on the pre-change pipeline (Track 0 tree: no eligibility, synonyms or
/// grouping), recorded in docs/evals/e3-hard.md. The change must add at least 0.05.
const NDCG10_HARD_BEFORE: f64 = 0.3301;
const HARD_GAIN: f64 = 0.05;

/// The hard set: listings with labels (url -> (grade, hard violation, url of the listing it
/// duplicates)), and the fixture preferences.
/// url -> (grade, hard violation, url of the listing it duplicates).
type HardLabels = HashMap<String, (u8, bool, Option<String>)>;

fn hard_fixture() -> (Lexicon, String, Preferences, Vec<Listing>, HardLabels) {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let p = resume::profile::Profile::load(&root.join("tests/fixtures/profile.toml")).unwrap();
    let lex = Lexicon::load(&root.join("tests/fixtures/lexicon.txt"), &p.all_skill_items()).unwrap();
    let raw = std::fs::read_to_string(root.join("evals/fixtures/listings-hard.jsonl")).unwrap();
    let mut rows = raw.lines().map(|l| serde_json::from_str::<Value>(l).unwrap());
    let header = rows.next().unwrap();
    let prefs: Preferences = serde_json::from_value(header["preferences"].clone()).expect("hard-set preferences parse");
    let prefs = prefs.validate().expect("hard-set preferences are valid");
    let url = |i: u64| format!("https://eval.test/hard/{i}");
    let mut labels = HashMap::new();
    let listings = rows
        .enumerate()
        .map(|(i, r)| {
            let dup = r["dup_of"].as_u64().map(url);
            labels.insert(url(i as u64), (r["grade"].as_u64().unwrap() as u8, r["hard_violation"].as_bool().unwrap_or(false), dup));
            Listing {
                id: format!("{i}"),
                title: r["title"].as_str().unwrap().into(),
                company: r["company"].as_str().unwrap().into(),
                location: r["location"].as_str().unwrap().into(),
                remote: r["remote"].as_bool().unwrap(),
                source: r["source"].as_str().unwrap_or("remotive").into(),
                description: r["description"].as_str().unwrap().into(),
                url: url(i as u64),
                ..Default::default()
            }
        })
        .collect();
    (lex, p.full_plain_text(), prefs, listings, labels)
}

#[test]
fn e3_hard_set_gains_over_the_pre_change_pipeline() {
    let (lex, profile, prefs, listings, labels) = hard_fixture();
    let total = listings.len();
    let strong = labels.values().filter(|l| l.0 == 2 && !l.1 && l.2.is_none()).count();
    assert!(total >= 80 && strong <= 10, "the hard set: {total} listings, {strong} strong fits");
    // The search pipeline after fetching: cross-portal grouping, then stages 1-3.
    let (grouped, folded) = resume::jobsearch::group(listings);
    let ranked = rank(grouped, &lex, &profile, &prefs).results;
    let label = |l: &Listing| &labels[&l.url];
    // A violation or another portal's copy adds nothing to the ranking.
    let rel: Vec<u8> = ranked.iter().map(|l| if label(l).1 || label(l).2.is_some() { 0 } else { label(l).0 }).collect();
    let ndcg10 = ndcg_at_k(&rel, 10);
    let p5 = precision_at_k(&rel, 5, 2);
    let ndcg_all = ndcg_at_k(&rel, rel.len());
    let violations = ranked.iter().take(10).filter(|l| label(l).1).count();
    let shown: std::collections::HashSet<&str> = ranked.iter().map(|l| l.url.as_str()).collect();
    let duplicates = ranked.iter().take(10).filter(|l| label(l).2.as_deref().is_some_and(|orig| shown.contains(orig))).count();
    write_result(
        "e3_hard",
        &json!({
            "listings": total,
            "grouped": folded,
            "ndcg10_hard": ndcg10,
            "p5_strong_hard": p5,
            "ndcg_all_hard": ndcg_all,
            "hard_violations_top10_hard": violations,
            "duplicates_top10_hard": duplicates,
            "ndcg10_hard_before": NDCG10_HARD_BEFORE,
            "top10": ranked.iter().take(10).map(|l| format!("{:.1} g{}{}{} {} @ {} ({})", l.fit, label(l).0, if label(l).1 { " VIOLATION" } else { "" }, if label(l).2.is_some() { " DUP" } else { "" }, l.title, l.company, l.location)).collect::<Vec<_>>(),
        }),
    );
    println!("E3 hard set: NDCG@10 {ndcg10:.4} (before {NDCG10_HARD_BEFORE:.4}), P@5(strong) {p5:.2}, NDCG(all) {ndcg_all:.4}, violations in top 10 {violations}, duplicates in top 10 {duplicates}, grouped {folded}");
    for l in ranked.iter().take(10) {
        println!("  {:.1} g{}{}{} {} @ {} ({})", l.fit, label(l).0, if label(l).1 { " VIOLATION" } else { "" }, if label(l).2.is_some() { " DUP" } else { "" }, l.title, l.company, l.location);
    }
    check_target("e3", "ndcg10_hard", ndcg10, NDCG10_HARD_BEFORE + HARD_GAIN, Direction::Higher).unwrap();
    check_target("e3", "hard_violations_top10_hard", violations as f64, 0.0, Direction::Lower).unwrap();
    check_target("e3", "duplicates_top10_hard", duplicates as f64, 0.0, Direction::Lower).unwrap();
    let base = load_baseline();
    check_gate(&base, "e3", "ndcg10_hard", ndcg10, 0.01, Direction::Higher).unwrap();
    check_gate(&base, "e3", "p5_strong_hard", p5, 0.0, Direction::Higher).unwrap();
    gate_depth(&base, "ndcg_all_hard", ndcg_all).unwrap();
}
