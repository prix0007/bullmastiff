//! E11: the mission role and the headline made from it (openspec jd-title-headline 2.6, D2, D3).
//! Every row of `evals/fixtures/roles.jsonl` is a fictional or real-shaped job title (with a
//! fictional company): it goes through [`resume::jobs::clean::role_title`] and the role it gives
//! through [`resume::engine::headline_for`] with the row's profile (its headlines and experience
//! titles). Labels are frozen: they never change to pass.
//!
//! A row is exact when the role, the headline and the removed ranks all match. An invented rank is
//! a rank word (Staff, Principal, Lead, Head of, Manager, Director, VP, Vice President,
//! Distinguished, Chief; whole words, case-insensitive) in a headline that no profile headline or
//! experience title contains: it would put a rank the user never held on the PDF. An added word is
//! a headline word that is not in the job's title (the headline never adds words).
//!
//! Targets: exact rate >= 0.95, 0 invented ranks, 0 added words; and no metric worse than
//! `evals/baseline.json` key `e11`.

use resume::engine::headline_for;
use resume::evalkit::{check_gate, check_target, load_baseline, rate, write_result, Direction};
use resume::jobs::clean::role_title;
use resume::profile::Profile;
use serde_json::{json, Value};
use std::path::PathBuf;

const TARGET_EXACT: f64 = 0.95;
const MIN_CASES: usize = 45;

/// The rank words of D3, lower case; a multi-word rank is matched as consecutive words.
/// "head" alone and the vice-president abbreviations count too (a bare "Frontend Head" or "SVP"
/// is still a rank the profile must say).
const RANKS: &[&str] = &["head of", "head", "vice president", "staff", "principal", "lead", "manager", "director", "vp", "avp", "svp", "evp", "distinguished", "chief"];

const DEFAULT_HEADLINES: &[&str] = &["Senior Frontend Engineer", "Frontend Developer"];
const DEFAULT_TITLES: &[&str] = &["Senior Frontend Engineer", "Software Engineer"];

/// Lower-case words: letters and digits (accents kept), split on everything else. Invisible
/// format characters (soft hyphen, zero-width) are dropped first: "Sta\u{AD}ff" is "staff".
fn words(s: &str) -> Vec<String> {
    let s: String = s.chars().filter(|c| !matches!(c, '\u{AD}' | '\u{200B}'..='\u{200D}' | '\u{2060}' | '\u{FEFF}')).collect();
    s.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect()
}

/// Does `text` hold `phrase` (lower case, one or more words) as whole words?
fn has_phrase(text: &str, phrase: &str) -> bool {
    let (t, p) = (words(text), words(phrase));
    !p.is_empty() && t.windows(p.len()).any(|w| w == p.as_slice())
}

/// Ranks in `headline` that none of `supported_by` (profile headlines and experience titles) holds.
fn invented_ranks(headline: &str, supported_by: &[String]) -> Vec<&'static str> {
    RANKS.iter().copied().filter(|r| has_phrase(headline, r) && !supported_by.iter().any(|s| has_phrase(s, r))).collect()
}

/// Headline words that are not in the job's title.
fn added_words(headline: &str, title: &str) -> Vec<String> {
    let t = words(title);
    words(headline).into_iter().filter(|w| !t.contains(w)).collect()
}

/// The row's profile: its `profile.headlines` / `profile.titles`, or the default (no rank).
fn profile_lines(row: &Value) -> (Vec<String>, Vec<String>) {
    let list = |k: &str, dflt: &[&str]| -> Vec<String> {
        row["profile"][k].as_array().map_or_else(|| dflt.iter().map(|s| s.to_string()).collect(), |a| a.iter().map(|v| v.as_str().unwrap().to_string()).collect())
    };
    (list("headlines", DEFAULT_HEADLINES), list("titles", DEFAULT_TITLES))
}

/// A fictional profile with these headlines and experience titles.
fn profile(headlines: &[String], titles: &[String]) -> Profile {
    let experience: Vec<Value> = titles.iter().map(|t| json!({"title": t, "company": "Quillfeather Labs", "location": "Remote", "dates": "2021 - 2024"})).collect();
    serde_json::from_value(json!({
        "basics": {"name": "Jordan Sample", "first_name": "Jordan", "phone": "+1 555 0100", "email": "jordan@example.com"},
        "headlines": headlines,
        "experience": experience,
    }))
    .unwrap()
}

fn rows() -> Vec<Value> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let raw = std::fs::read_to_string(root.join("evals/fixtures/roles.jsonl")).unwrap();
    raw.lines().skip(1).filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect()
}

fn opt_str(v: &Value) -> Option<String> {
    v.as_str().map(str::to_string)
}

fn removed(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().map(|x| x.as_str().unwrap().to_string()).collect()).unwrap_or_default()
}

/// The harness's own checks, on known answers (these pass whatever the role and headline code does).
#[test]
fn e11_checker_known_answers() {
    let none: Vec<String> = vec![];
    assert_eq!(invented_ranks("Staff Frontend Engineer", &none), vec!["staff"]);
    assert_eq!(invented_ranks("STAFF FRONTEND ENGINEER", &none), vec!["staff"], "case-insensitive");
    assert!(invented_ranks("Staffing Platform Engineer", &none).is_empty(), "whole words only");
    assert!(invented_ranks("Directory Services Engineer", &none).is_empty());
    assert_eq!(invented_ranks("Head of Frontend", &none), vec!["head of", "head"]);
    assert_eq!(invented_ranks("Frontend Head", &none), vec!["head"], "a bare Head is a rank too");
    assert!(invented_ranks("Headless CMS Developer", &none).is_empty(), "whole words only");
    assert_eq!(invented_ranks("Staff+ Engineer", &none), vec!["staff"], "punctuation splits words");
    assert_eq!(invented_ranks("SVP Software Engineer", &none), vec!["svp"]);
    assert_eq!(invented_ranks("Senior UI Developer, Vice President", &none), vec!["vice president"]);
    assert_eq!(invented_ranks("Lead Generation Specialist", &none), vec!["lead"], "lexical: Lead is a rank word everywhere");
    assert!(invented_ranks("Lead Frontend Developer", &["Tech Lead".to_string()]).is_empty(), "supported by a title");
    assert!(invented_ranks("Staff Engineer", &["Staff Software Engineer".to_string()]).is_empty());
    assert_eq!(invented_ranks("Principal Staff Engineer", &["Staff Engineer".to_string()]), vec!["principal"]);
    assert!(added_words("Frontend Engineer", "Staff Frontend Engineer - Remote").is_empty());
    assert_eq!(added_words("Senior Frontend Engineer", "Frontend Engineer"), vec!["senior"]);
    assert!(added_words("Développeur Frontend", "Développeur Frontend (H/F)").is_empty(), "accents kept");
}

/// The fixture itself: enough rows, every category, and honest labels (no expected headline holds
/// an unsupported rank or a word the title doesn't have; removed ranks are written as in the role).
#[test]
fn e11_fixture_is_well_formed() {
    let rows = rows();
    assert!(rows.len() >= MIN_CASES, "at least {MIN_CASES} labelled titles: {}", rows.len());
    for cat in ["board", "company", "location", "language", "req", "team", "level", "rank", "rank_supported", "negative"] {
        assert!(rows.iter().any(|r| r["category"] == cat), "category {cat} has cases");
    }
    for rank in ["staff", "principal", "lead", "head of", "manager", "director", "vp", "vice president", "distinguished", "chief"] {
        assert!(rows.iter().any(|r| has_phrase(r["title"].as_str().unwrap(), rank)), "rank {rank:?} has a case");
    }
    for (i, row) in rows.iter().enumerate() {
        let title = row["title"].as_str().unwrap();
        let role = opt_str(&row["expected_role"]);
        let head = opt_str(&row["expected_headline"]);
        let rm = removed(&row["expected_removed"]);
        assert!(row.get("expected_headline").is_some() && row["expected_removed"].is_array(), "#{i} {title:?}: labels present");
        if let Some(r) = &role {
            assert!(r.chars().count() <= 80, "#{i}: role over 80 chars");
            assert!(added_words(r, title).is_empty(), "#{i} {title:?}: expected role adds words");
        } else {
            assert!(head.is_none(), "#{i} {title:?}: no role means no headline from it");
        }
        if let Some(h) = &head {
            let (hs, ts) = profile_lines(row);
            let sup: Vec<String> = hs.into_iter().chain(ts).collect();
            assert!(invented_ranks(h, &sup).is_empty(), "#{i} {title:?}: expected headline holds an unsupported rank");
            assert!(added_words(h, title).is_empty(), "#{i} {title:?}: expected headline adds words");
        } else {
            assert!(rm.is_empty(), "#{i} {title:?}: removed ranks only when there is a headline");
        }
        for r in &rm {
            assert!(role.as_deref().is_some_and(|x| x.contains(r.as_str())), "#{i} {title:?}: removed {r:?} as written in the role");
        }
    }
}

#[test]
fn e11_role_and_headline() {
    let rows = rows();
    assert!(rows.len() >= MIN_CASES, "at least {MIN_CASES} labelled titles: {}", rows.len());
    let (mut exact, mut role_hits, mut head_hits, mut head_only_hits) = (0, 0, 0, 0);
    let (mut invented, mut added) = (0usize, 0usize);
    let mut misses: Vec<String> = vec![];
    for (i, row) in rows.iter().enumerate() {
        let title = row["title"].as_str().unwrap();
        let company = row["company"].as_str();
        let want_role = opt_str(&row["expected_role"]);
        let want_head = opt_str(&row["expected_headline"]);
        let want_rm = removed(&row["expected_removed"]);
        let (hs, ts) = profile_lines(row);
        let p = profile(&hs, &ts);
        let supported: Vec<String> = hs.iter().chain(ts.iter()).cloned().collect();
        let name = format!("#{i} [{}] {title:?} ({company:?})", row["category"].as_str().unwrap_or("?"));

        // End to end: the title through role_title, then its role through headline_for.
        let role = role_title(title, company);
        let got = role.as_deref().and_then(|r| headline_for(r, &p));
        let (head, rm) = match &got {
            Some((h, rm)) => (Some(h.clone()), rm.clone()),
            None => (None, vec![]),
        };
        let role_ok = role == want_role;
        let head_ok = head == want_head && rm == want_rm;
        role_hits += role_ok as usize;
        head_hits += head_ok as usize;
        if role_ok && head_ok {
            exact += 1;
        }
        if !role_ok {
            misses.push(format!("ROLE {name}: {role:?}, want {want_role:?}"));
        }
        if !head_ok {
            misses.push(format!("HEADLINE {name}: {head:?} removed {rm:?}, want {want_head:?} removed {want_rm:?}"));
        }

        // headline_for alone, on the labelled role (isolates the headline from the cleaning).
        let only = want_role.as_deref().and_then(|r| headline_for(r, &p));
        let only_ok = match &only {
            Some((h, rm)) => want_head.as_deref() == Some(h.as_str()) && *rm == want_rm,
            None => want_head.is_none(),
        };
        head_only_hits += only_ok as usize;

        // Honesty, on every headline either path printed.
        let only_head = only.as_ref().map(|(h, _)| h.as_str()).filter(|h| Some(*h) != head.as_deref());
        for h in [head.as_deref(), only_head].into_iter().flatten() {
            let inv = invented_ranks(h, &supported);
            if !inv.is_empty() {
                invented += inv.len();
                misses.push(format!("INVENTED RANK {name}: headline {h:?} holds {inv:?}, which the profile never says"));
            }
            let add = added_words(h, title);
            if !add.is_empty() {
                added += add.len();
                misses.push(format!("ADDED WORDS {name}: headline {h:?} adds {add:?}"));
            }
        }
    }
    let n = rows.len();
    let exact_rate = rate(exact, n);
    let role_accuracy = rate(role_hits, n);
    let headline_accuracy = rate(head_hits, n);
    let headline_only_accuracy = rate(head_only_hits, n);
    write_result(
        "e11_role",
        &json!({
            "cases": n,
            "exact_rate": exact_rate,
            "role_accuracy": role_accuracy,
            "headline_accuracy": headline_accuracy,
            "headline_only_accuracy": headline_only_accuracy,
            "invented_ranks": invented,
            "added_words": added,
            "misses": misses,
        }),
    );
    println!(
        "E11 role: {n} cases, exact {exact_rate:.3}, role {role_accuracy:.3}, headline {headline_accuracy:.3}, headline alone {headline_only_accuracy:.3}, invented ranks {invented}, added words {added}"
    );
    for m in &misses {
        println!("  {m}");
    }
    assert_eq!(invented, 0, "E11 invented ranks (a rank the profile never says would reach the PDF): {misses:#?}");
    assert_eq!(added, 0, "E11 added words (the headline holds a word the job title doesn't): {misses:#?}");
    check_target("e11", "exact_rate", exact_rate, TARGET_EXACT, Direction::Higher).unwrap();
    let base = load_baseline();
    for (metric, v) in [("exact_rate", exact_rate), ("role_accuracy", role_accuracy), ("headline_accuracy", headline_accuracy)] {
        check_gate(&base, "e11", metric, v, 0.0, Direction::Higher).unwrap();
    }
    check_gate(&base, "e11", "invented_ranks", invented as f64, 0.0, Direction::Lower).unwrap();
    check_gate(&base, "e11", "added_words", added as f64, 0.0, Direction::Lower).unwrap();
}
