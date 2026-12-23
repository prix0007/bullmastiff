//! E9: location eligibility (openspec improve-job-search D4). The extractor
//! ([`resume::matching::eligibility::extract`]) and the stage-1 eligibility filter run over the
//! fictional, labelled listings in `evals/fixtures/eligibility.jsonl`, each with its own user
//! regions and hiding on (the default). Every row is labelled hide (hidden with "Only <place>"),
//! keep (shown with no chip) or check (shown with a "Check eligibility" chip), with the exact
//! region codes the extractor should find. Labels are frozen: they never change to pass.
//!
//! Rows with `user_profile_location` / `user_recent_role` and no `user_regions` check the profile
//! fallback (fix-d); rows with `"remote": false` check on-site listings in another country.
//!
//! Targets: hide precision >= 0.97, hide recall >= 0.85, 0 false hides, check recall >= 0.70,
//! region accuracy >= 0.85; and no metric below `evals/baseline.json` key `e9`.

use resume::evalkit::{check_gate, check_target, load_baseline, rate, write_result, Direction};
use resume::jobsearch::Listing;
use resume::matching::eligibility::{extract, Confidence, ProfilePlaces, Verdict};
use resume::matching::filter::{self, FilterKind};
use resume::matching::preferences::Preferences;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::PathBuf;

const TARGET_HIDE_PRECISION: f64 = 0.97;
const TARGET_HIDE_RECALL: f64 = 0.85;
const TARGET_CHECK_RECALL: f64 = 0.70;
const TARGET_REGION_ACCURACY: f64 = 0.85;
/// Hidden rows whose reason is exactly the labelled "Only <place>".
const TARGET_LABEL_ACCURACY: f64 = 0.9;

struct Outcome {
    hidden: bool,
    chip: bool,
    regions: BTreeSet<String>,
    label: Option<String>,
    evidence: Vec<String>,
}

fn run(row: &Value) -> Outcome {
    let s = |k: &str| row[k].as_str().unwrap_or_default().to_string();
    let mut l = Listing {
        id: "e9".into(),
        title: s("title"),
        company: s("company"),
        location: s("location"),
        remote: row["remote"].as_bool().unwrap_or(false),
        description: s("description"),
        url: "https://eval.test/e9".into(),
        ..Default::default()
    };
    let e = extract(&l.title, &l.location, l.remote, &l.description);
    let regions: BTreeSet<String> = if e.confidence >= Confidence::Medium { e.regions.iter().cloned().collect() } else { BTreeSet::new() };
    if e.confidence >= Confidence::Medium {
        l.eligibility = Some(e);
    }
    // fix-d: with no saved regions, where the user can work comes from the profile (its location,
    // then the most recent role's), as `preferences_api::current` fills it in.
    let place = |k: &str| row[k].as_str().map(str::to_string);
    let prefs = Preferences {
        work_regions: row["user_regions"].as_array().unwrap().iter().map(|r| r.as_str().unwrap().to_string()).collect(),
        hide_ineligible: true,
        profile_places: ProfilePlaces { location: place("user_profile_location"), recent_role: place("user_recent_role") },
        ..Default::default()
    };
    let split = filter::apply(vec![l], &prefs);
    if let Some(f) = split.filtered.first() {
        let reason = f.reasons.iter().find(|r| r.filter == FilterKind::Eligibility);
        let evidence = f.listing.eligibility.as_ref().map(|e| e.evidence.clone()).unwrap_or_default();
        return Outcome { hidden: reason.is_some(), chip: false, regions, label: reason.map(|r| r.message.clone()), evidence };
    }
    let kept = &split.kept[0];
    let chip = kept.eligibility.as_ref().is_some_and(|e| e.verdict == Verdict::Check);
    let evidence = kept.eligibility.as_ref().map(|e| e.evidence.clone()).unwrap_or_default();
    Outcome { hidden: false, chip, regions, label: None, evidence }
}

#[test]
fn e9_location_eligibility() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let raw = std::fs::read_to_string(root.join("evals/fixtures/eligibility.jsonl")).unwrap();
    let rows: Vec<Value> = raw.lines().skip(1).map(|l| serde_json::from_str(l).unwrap()).collect();
    assert!(rows.len() >= 60, "at least 60 labelled listings: {}", rows.len());

    let (mut hidden, mut hidden_ok, mut expect_hide, mut false_hides) = (0, 0, 0, 0);
    let (mut expect_check, mut check_hits, mut region_rows, mut region_hits) = (0, 0, 0, 0);
    let (mut label_rows, mut label_hits) = (0, 0);
    let mut misses: Vec<String> = vec![];
    for (i, row) in rows.iter().enumerate() {
        let o = run(row);
        let expect = row["expect"].as_str().unwrap();
        let name = format!("#{i} {:?} / {:?} / {:?} (user {} {} {})", row["title"].as_str().unwrap(), row["location"].as_str().unwrap(), row["description"].as_str().unwrap(), row["user_regions"], row["user_profile_location"], row["user_recent_role"]);
        if o.hidden {
            hidden += 1;
        }
        match expect {
            "hide" => {
                expect_hide += 1;
                if o.hidden {
                    hidden_ok += 1;
                } else {
                    misses.push(format!("MISSED HIDE {name}: chip {}, regions {:?}, evidence {:?}", o.chip, o.regions, o.evidence));
                }
                if let (true, Some(want)) = (o.hidden, row["expect_label"].as_str()) {
                    label_rows += 1;
                    if o.label.as_deref() == Some(want) {
                        label_hits += 1;
                    } else {
                        misses.push(format!("LABEL {name}: {:?}, want {want:?}", o.label));
                    }
                }
            }
            "keep" if o.hidden => {
                false_hides += 1;
                misses.push(format!("FALSE HIDE {name}: would show {:?}, evidence {:?}", o.label, o.evidence));
            }
            "check" => {
                expect_check += 1;
                if o.chip {
                    check_hits += 1;
                } else {
                    misses.push(format!("MISSED CHECK {name}: hidden {}, regions {:?}", o.hidden, o.regions));
                }
            }
            "keep" if o.chip => misses.push(format!("CHIP ON KEEP {name}: regions {:?}, evidence {:?}", o.regions, o.evidence)),
            _ => {}
        }
        if let Some(want) = row["expect_regions"].as_array() {
            region_rows += 1;
            let want: BTreeSet<String> = want.iter().map(|r| r.as_str().unwrap().to_string()).collect();
            if want == o.regions {
                region_hits += 1;
            } else {
                misses.push(format!("REGIONS {name}: {:?}, want {want:?}", o.regions));
            }
        }
    }
    let hide_precision = if hidden == 0 { 0.0 } else { rate(hidden_ok, hidden) };
    let hide_recall = rate(hidden_ok, expect_hide);
    let check_recall = rate(check_hits, expect_check);
    let region_accuracy = rate(region_hits, region_rows);
    let label_accuracy = if label_rows == 0 { 0.0 } else { rate(label_hits, label_rows) };
    write_result(
        "e9_eligibility",
        &json!({
            "cases": rows.len(),
            "hide_precision": hide_precision,
            "hide_recall": hide_recall,
            "false_hides": false_hides,
            "check_recall": check_recall,
            "region_accuracy": region_accuracy,
            "label_accuracy": label_accuracy,
            "misses": misses,
        }),
    );
    println!(
        "E9 eligibility: {} cases, hide precision {hide_precision:.3}, hide recall {hide_recall:.3}, false hides {false_hides}, check recall {check_recall:.3}, region accuracy {region_accuracy:.3}, label accuracy {label_accuracy:.3}",
        rows.len()
    );
    for m in &misses {
        println!("  {m}");
    }
    assert_eq!(false_hides, 0, "E9 false hides (a listing the user can apply to was hidden): {misses:#?}");
    check_target("e9", "hide_precision", hide_precision, TARGET_HIDE_PRECISION, Direction::Higher).unwrap();
    check_target("e9", "hide_recall", hide_recall, TARGET_HIDE_RECALL, Direction::Higher).unwrap();
    check_target("e9", "check_recall", check_recall, TARGET_CHECK_RECALL, Direction::Higher).unwrap();
    check_target("e9", "region_accuracy", region_accuracy, TARGET_REGION_ACCURACY, Direction::Higher).unwrap();
    check_target("e9", "label_accuracy", label_accuracy, TARGET_LABEL_ACCURACY, Direction::Higher).unwrap();
    let base = load_baseline();
    for (metric, v) in [("hide_precision", hide_precision), ("hide_recall", hide_recall), ("check_recall", check_recall), ("region_accuracy", region_accuracy)] {
        check_gate(&base, "e9", metric, v, 0.0, Direction::Higher).unwrap();
    }
    check_gate(&base, "e9", "false_hides", false_hides as f64, 0.0, Direction::Lower).unwrap();
}
