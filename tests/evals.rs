//! Eval functions: extraction quality, skill-evidence confidence, candidate scoring.

use resume::engine::Report;
use resume::evals::{candidate_score, extraction_quality, skill_confidence, Level};
use resume::fetch::{extract_jsonld, readable_page, JobPosting, Strategy};
use resume::keywords::{JdAnalysis, Lexicon};
use resume::profile::Profile;
use resume::tailor::Ctx;
use std::path::PathBuf;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}
fn fx(name: &str) -> String {
    std::fs::read_to_string(root().join("jobs").join(name)).unwrap()
}
fn load() -> (Profile, Lexicon) {
    let p = Profile::load(&root().join("profile.toml")).unwrap();
    let l = Lexicon::load(&root().join("lexicon.txt"), &p.all_skill_items()).unwrap();
    (p, l)
}

#[test]
fn good_extractions_pass_the_quality_bar() {
    let (_, lex) = load();
    for p in [extract_jsonld(&fx("jsonld.html")).unwrap(), readable_page(&fx("readable.html"))] {
        let q = extraction_quality(&p, &lex);
        assert!(q.score >= 0.6, "{:?} scored {} ({:?})", p.title, q.score, q.checks);
        assert!(q.pass);
    }
}

#[test]
fn junk_extractions_fail_the_quality_bar() {
    let (_, lex) = load();
    let nav = readable_page(&fx("navheavy.html"));
    let q = extraction_quality(&nav, &lex);
    assert!(q.score < 0.6 && !q.pass, "nav page scored {}", q.score);
    let empty = JobPosting { title: None, company: None, text: "Loading...".into(), url: "https://x".into(), strategy: Strategy::Readable };
    assert!(extraction_quality(&empty, &lex).score < 0.3);
    let names: Vec<&str> = q.checks.iter().map(|c| c.name.as_str()).collect();
    for n in ["length", "title", "sections", "keywords", "boilerplate"] {
        assert!(names.contains(&n), "missing check {n}");
    }
}

#[test]
fn skill_confidence_ranks_evidence_strength() {
    let (profile, lex) = load();
    let jd = std::fs::read_to_string(root().join("jd-frontend.txt")).unwrap();
    let jda = JdAnalysis::new(&jd, &lex);
    let ctx = Ctx { profile: &profile, lex: &lex, jd: &jda };
    let sel = ctx.initial(None);
    let (items, score) = skill_confidence(&ctx, &sel);
    assert!(score > 0.0 && score <= 1.0, "{score}");
    let level = |t: &str| items.iter().find(|i| i.term == t).map(|i| i.level);
    // GitHub Actions: in an experience bullet with a metric (240 checks).
    assert_eq!(level("GitHub Actions"), Some(Level::Strong));
    // Playwright: listed under skills only, never shown in use.
    assert_eq!(level("Playwright"), Some(Level::Weak));
    // Every item names where its evidence came from.
    assert!(items.iter().all(|i| !i.evidence.is_empty()));
    // Sorted strongest first.
    assert!(items.windows(2).all(|w| w[0].confidence >= w[1].confidence));
}

#[test]
fn candidate_score_rewards_verified_match_and_confidence_and_punishes_overflow() {
    let r = |v: f64, pages: u32| Report { match_pct: v, verified_pct: Some(v), pages, ..Default::default() };
    let base = candidate_score(&r(80.0, 2), 0.6, 2);
    assert!(candidate_score(&r(85.0, 2), 0.6, 2) > base);
    assert!(candidate_score(&r(80.0, 2), 0.8, 2) > base);
    assert!(candidate_score(&r(90.0, 3), 0.9, 2) < base, "over the page limit must lose");
    let mut lost = r(80.0, 2);
    lost.lost_in_pdf = vec!["React".into()];
    assert!(candidate_score(&lost, 0.6, 2) < base);
}
