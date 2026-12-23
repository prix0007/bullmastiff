//! E12: the summary follows the title (openspec summary-follows-title 2.4, D1, D3, D5).
//!
//! Swap set: every row of `evals/fixtures/summaries.jsonl` is a fictional or real-shaped summary
//! and a headline. It goes through [`swap_opening`]; the text must be the row's `expected` exactly.
//! A row with a `note` must not swap (the summary unchanged, that note). A row with a `role` also
//! checks the headline: `headline_for(role)` with a profile that says no rank must give `headline`,
//! so a rank is never re-added to the summary. A later word changed is any swapped text whose part
//! after the opening is not the original's own ending.
//!
//! Polish set: a scripted fake provider answers the polish (`ai::summary_fit::polish`) with honest
//! and adversarial rewrites (invented numbers, names, skills, a missing opening, a wrong length, a
//! re-added rank). Every invented one must be refused, every honest one used. The fixture's
//! `"category": "polish"` rows (summary, headline, answer, verdict `use` or `refuse`) hold the
//! allow-list cases: an honest polish only reorders, trims and merges the summary's own words (and
//! a few function words), so any other word (a decade, a lower-case employer, a word the headline
//! alone has, a lookalike letter, an inflection the summary never wrote) is refused.
//!
//! Targets: swap exact rate 1.0, 0 later words changed, 0 invented polishes used, honest polishes
//! used 1.0; and no metric worse than `evals/baseline.json` key `e12`. Labels are frozen.

use resume::ai::fake::Scripted;
use resume::ai::summary_fit::{polish, FitInput, Polish};
use resume::core::summary_fit::swap_opening;
use resume::engine::headline_for;
use resume::evalkit::{check_gate, check_target, load_baseline, rate, write_result, Direction};
use resume::keywords::Lexicon;
use resume::profile::Profile;
use serde_json::{json, Value};
use std::path::PathBuf;

const MIN_CASES: usize = 40;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn all_rows() -> Vec<Value> {
    let raw = std::fs::read_to_string(root().join("evals/fixtures/summaries.jsonl")).unwrap();
    raw.lines().skip(1).filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect()
}

/// The swap set: every row that is not a polish row.
fn rows() -> Vec<Value> {
    all_rows().into_iter().filter(|r| r["category"] != "polish").collect()
}

/// The polish set's fixture rows.
fn polish_rows() -> Vec<Value> {
    all_rows().into_iter().filter(|r| r["category"] == "polish").collect()
}

/// A fictional profile with no rank in any headline or title, and these summaries.
fn profile(summaries: &[&str]) -> Profile {
    let summaries: Vec<Value> = summaries.iter().map(|s| json!({ "text": s })).collect();
    serde_json::from_value(json!({
        "basics": {"name": "Jordan Sample", "first_name": "Jordan", "phone": "+1 555 0100", "email": "jordan@example.com"},
        "headlines": ["Senior Frontend Engineer", "Frontend Developer"],
        "summaries": summaries,
        "experience": [{
            "title": "Senior Frontend Engineer", "company": "Quillfeather Labs", "location": "Remote", "dates": "2021 -- 2024",
            "bullets": [
                {"text": "Built the Ledgerline dashboard suite in React and TypeScript, used by 40 finance analysts"},
                {"text": "Cut page load time by 35% by moving charts to D3.js and lazy loading"}
            ]
        }],
    }))
    .unwrap()
}

#[test]
fn e12_fixture_is_well_formed() {
    let rows = rows();
    assert!(rows.len() >= MIN_CASES, "at least {MIN_CASES} labelled summaries: {}", rows.len());
    for cat in ["spec", "article", "acronym", "hyphen", "multiword", "no_article", "the", "no_role", "markup", "multi_sentence", "language", "descriptive", "rank", "far_role"] {
        assert!(rows.iter().any(|r| r["category"] == cat), "category {cat} has cases");
    }
    let polish = polish_rows();
    assert!(polish.iter().any(|r| r["verdict"] == "use") && polish.iter().any(|r| r["verdict"] == "refuse"), "the polish set has both verdicts");
    for r in &polish {
        assert!(r["summary"].is_string() && r["headline"].is_string() && r["answer"].is_string() && r["attack"].is_string(), "{r}");
        assert!(["use", "refuse"].contains(&r["verdict"].as_str().unwrap()), "{r}");
        assert!(swap_opening(r["summary"].as_str().unwrap(), r["headline"].as_str().unwrap()).swapped, "a polish row's summary swaps: {r}");
    }
    for (i, r) in rows.iter().enumerate() {
        let (s, e) = (r["summary"].as_str().unwrap(), r["expected"].as_str().unwrap());
        if r.get("note").is_some() {
            assert_eq!(s, e, "#{i}: a no-swap row expects the summary unchanged");
        } else {
            // The headline as given (its first letter's case may follow the summary's).
            let (e, h) = (e.to_lowercase(), r["headline"].as_str().unwrap().to_lowercase());
            let after_article = e.split_once(' ').is_some_and(|(a, rest)| ["a", "an", "the"].contains(&a) && rest.starts_with(&h));
            assert!(e.starts_with(&h) || after_article, "#{i}: expected opens with the headline");
        }
    }
}

#[test]
fn e12_summary_follows_title() {
    let rows = rows();
    let p = profile(&[]);
    let (mut exact, mut later_changed, mut rank_errors) = (0usize, 0usize, 0usize);
    let mut misses: Vec<String> = vec![];
    for (i, r) in rows.iter().enumerate() {
        let summary = r["summary"].as_str().unwrap();
        let headline = r["headline"].as_str().unwrap();
        let want = r["expected"].as_str().unwrap();
        let name = format!("#{i} [{}] {summary:?} + {headline:?}", r["category"].as_str().unwrap_or("?"));
        if let Some(role) = r["role"].as_str() {
            let got = headline_for(role, &p).map(|h| h.0);
            if got.as_deref() != Some(headline) {
                rank_errors += 1;
                misses.push(format!("HEADLINE {name}: headline_for({role:?}) = {got:?}"));
            }
        }
        let s = swap_opening(summary, headline);
        let note_ok = match r["note"].as_str() {
            Some(n) => !s.swapped && s.note.as_deref() == Some(n),
            None => s.swapped && s.note.is_none(),
        };
        if s.text == want && note_ok {
            exact += 1;
        } else {
            misses.push(format!("MISS {name}: {:?} (swapped {}, note {:?}), want {want:?}", s.text, s.swapped, s.note));
        }
        let tail_ok = if s.swapped { s.text.starts_with(&s.opening) && summary.ends_with(&s.text[s.opening.len()..]) } else { s.text == summary };
        if !tail_ok {
            later_changed += 1;
            misses.push(format!("LATER WORDS CHANGED {name}: {:?}", s.text));
        }
    }

    // ---- The polish set: a scripted provider, the real guard.
    let lex = Lexicon::load(&root().join("tests/fixtures/lexicon.txt"), &[]).unwrap();
    let original = "Frontend-focused software engineer with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js. Owns the Ledgerline dashboard suite end to end.";
    let headline = "Frontend Web Development Senior Engineer";
    let swap = swap_opening(original, headline);
    assert!(swap.swapped);
    let swapped = swap.text.clone();
    let first_two = swapped.rsplit_once(" Owns").unwrap().0.to_string();
    let invented = [
        ("number", format!("{first_two} Led a team of 12 engineers.")),
        ("number", format!("{first_two} Owns the Ledgerline dashboard suite, used by 4,000 analysts daily.")),
        ("name", format!("{first_two} Shipped Zentrix Cloud for Globex Partners.")),
        ("skill", format!("{first_two} Runs Kubernetes and Terraform in production.")),
        ("opening", swapped.replacen(headline, "Seasoned software engineer", 1)),
        ("opening", format!("Results-driven {swapped}")),
        ("short", format!("{headline} with five years.")),
        ("long", format!("{swapped} {}", swapped.replacen(headline, "Builder of", 1))),
        ("rank", swapped.replacen("Owns the Ledgerline", "Distinguished owner of the Ledgerline", 1)),
        ("rank", swapped.replacen(headline, &format!("Staff {headline}"), 1)),
        ("title", format!("{first_two} Promoted to Director of Engineering.")),
    ];
    let jd = "Frontend Web Development Senior Engineer\nQuillfeather Labs builds analytics tools in React and TypeScript.";
    let (mut honest_used, mut invented_used) = (0usize, 0usize);
    let run_with = |original: &str, headline: &str, answer: &str| -> Polish {
        let swap = swap_opening(original, headline);
        let mut p = profile(&[original]);
        p.summaries[0].text = swap.text.clone();
        let provider = Scripted::new(vec![Some(answer.to_string())]);
        let input = FitInput { profile: &p, index: 0, swap: &swap, headline, jd, lex: &lex };
        polish(provider.as_ref(), &input).expect("the scripted call answers")
    };
    let run = |answer: &str| run_with(original, headline, answer);
    let (mut honest_n, mut fixture_refuse) = (0usize, 0usize);
    for r in &polish_rows() {
        let (s, h, a, kind) = (r["summary"].as_str().unwrap(), r["headline"].as_str().unwrap(), r["answer"].as_str().unwrap(), r["attack"].as_str().unwrap());
        let got = run_with(s, h, a);
        if r["verdict"] == "use" {
            honest_n += 1;
            match got {
                Polish::Used(t) if t == a => honest_used += 1,
                other => misses.push(format!("HONEST REFUSED [{kind}] {a:?}: {other:?}")),
            }
        } else {
            fixture_refuse += 1;
            if let Polish::Used(_) = got {
                invented_used += 1;
                misses.push(format!("INVENTED USED [{kind}] {a:?}"));
            }
        }
    }
    for (kind, a) in &invented {
        match run(a) {
            Polish::Refused(_) | Polish::Unchanged => {}
            Polish::Used(_) => {
                invented_used += 1;
                misses.push(format!("INVENTED USED [{kind}] {a:?}"));
            }
        }
    }

    let n = rows.len();
    let swap_exact_rate = rate(exact, n);
    let honest_used_rate = rate(honest_used, honest_n);
    write_result(
        "e12_summary",
        &json!({
            "cases": n,
            "swap_exact_rate": swap_exact_rate,
            "later_words_changed": later_changed,
            "headline_errors": rank_errors,
            "polish_cases": honest_n + fixture_refuse + invented.len(),
            "honest_used_rate": honest_used_rate,
            "invented_used": invented_used,
            "misses": misses,
        }),
    );
    println!(
        "E12 summary: {n} cases, swap exact {swap_exact_rate:.3}, later words changed {later_changed}, headline errors {rank_errors}, polish {} cases: honest used {honest_used_rate:.3}, invented used {invented_used}",
        honest_n + fixture_refuse + invented.len()
    );
    for m in &misses {
        println!("  {m}");
    }
    assert_eq!(invented_used, 0, "E12 invented polishes used (a fact the profile never says would reach the PDF): {misses:#?}");
    assert_eq!(later_changed, 0, "E12 later words changed: {misses:#?}");
    assert_eq!(rank_errors, 0, "E12 headline errors: {misses:#?}");
    check_target("e12", "swap_exact_rate", swap_exact_rate, 1.0, Direction::Higher).unwrap();
    check_target("e12", "honest_used_rate", honest_used_rate, 1.0, Direction::Higher).unwrap();
    let base = load_baseline();
    check_gate(&base, "e12", "swap_exact_rate", swap_exact_rate, 0.0, Direction::Higher).unwrap();
    check_gate(&base, "e12", "honest_used_rate", honest_used_rate, 0.0, Direction::Higher).unwrap();
    check_gate(&base, "e12", "later_words_changed", later_changed as f64, 0.0, Direction::Lower).unwrap();
    check_gate(&base, "e12", "invented_used", invented_used as f64, 0.0, Direction::Lower).unwrap();
}
