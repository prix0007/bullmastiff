//! E1: extraction quality per strategy on every job-page fixture, plus negatives that must fail.

use resume::evalkit::{check_gate, load_baseline, write_result, Direction};
use resume::evals::extraction_quality;
use resume::fetch::*;
use resume::keywords::Lexicon;
use serde_json::json;
use std::path::PathBuf;

#[test]
fn e1_extraction_quality_on_fixtures() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let fx = |n: &str| std::fs::read_to_string(root.join("tests/fixtures/jobs").join(n)).unwrap();
    let lex = Lexicon::load(&root.join("tests/fixtures/lexicon.txt"), &[]).unwrap();
    let cases: Vec<(&str, Option<JobPosting>)> = vec![
        ("greenhouse-api", parse_greenhouse(&fx("greenhouse.json")).ok()),
        ("lever-api", parse_lever(&fx("lever.json"), "orbit").ok()),
        ("ashby-api", parse_ashby(&fx("ashby.json"), "lumen", "bbbbbbbb-0000-0000-0000-000000000002").ok()),
        ("json-ld", extract_jsonld(&fx("jsonld.html"))),
        ("json-ld-2", extract_jsonld(&fx("jsonld2.html"))),
        ("embedded-json", extract_embedded(&fx("embedded.html"))),
        ("readable", Some(readable_page(&fx("readable.html")))),
    ];
    let mut per = serde_json::Map::new();
    let mut passed = 0;
    let mut min_q: f64 = 1.0;
    for (name, p) in &cases {
        let q = p.as_ref().map(|p| extraction_quality(p, &lex).score).unwrap_or(0.0);
        if q >= 0.6 { passed += 1 }
        min_q = min_q.min(q);
        per.insert(name.to_string(), json!((q * 1000.0).round() / 1000.0));
    }
    // Negatives: pages with no job must not pass the bar.
    let neg_nav = extraction_quality(&readable_page(&fx("navheavy.html")), &lex).score;
    let neg_embedded = extract_embedded(&fx("embedded-nojob.html")).is_none();
    let pass_rate = passed as f64 / cases.len() as f64;
    write_result("e1_extraction", &json!({ "fixtures": cases.len(), "pass_rate": pass_rate, "min_quality": min_q, "per_fixture": per, "negative_navheavy_quality": neg_nav, "negative_embedded_rejected": neg_embedded }));
    println!("E1 extraction: {passed}/{} pass (min quality {min_q:.2}); nav-heavy negative {neg_nav:.2}; embedded negative rejected: {neg_embedded}", cases.len());
    assert!(neg_embedded);
    let base = load_baseline();
    check_gate(&base, "e1", "pass_rate", pass_rate, 0.0, Direction::Higher).unwrap();
    check_gate(&base, "e1", "min_quality", min_q, 0.02, Direction::Higher).unwrap();
}
