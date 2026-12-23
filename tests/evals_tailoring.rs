//! E2: tailoring on the golden job descriptions with the fixture profile: PDF-verified ATS match per
//! JD and invented facts on the printed resume (numbers, quantities, links, addresses, skills that
//! are not in the profile). The honesty gate is zero.

use resume::engine::{tailor, Engine, Paths, TailorOpts};
use resume::evalkit::{check_gate, load_baseline, write_result, Direction};
use resume::keywords::{term_in, JdAnalysis, Lexicon};
use serde_json::json;
use std::path::PathBuf;

#[test]
fn e2_tailoring_match_and_honesty_on_golden_jds() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let mut paths = Paths::new(&root.join("tests/fixtures/profile.toml"), &root.join("tests/fixtures/lexicon.txt"));
    let out = tempfile::tempdir().unwrap();
    paths.out = out.path().to_path_buf();
    let (profile, lex): (resume::profile::Profile, Lexicon) = paths.load().unwrap();
    let source = profile.full_plain_text();
    let mut files: Vec<PathBuf> = std::fs::read_dir(root.join("evals/fixtures/jds")).unwrap().flatten().map(|e| e.path()).collect();
    files.sort();
    let mut per = serde_json::Map::new();
    let (mut sum_verified, mut invented_total, mut sum_role) = (0.0, 0usize, 0.0);
    let mut invented_detail = vec![];
    for f in &files {
        let name = f.file_stem().unwrap().to_string_lossy().to_string();
        let jd = std::fs::read_to_string(f).unwrap();
        let o = tailor(&paths, &jd, &TailorOpts { job: format!("Eval {name}"), headline: None, max_pages: None, engine: Engine::Tectonic, build: Default::default(), key: None, role: None, summary_text: None }, &mut |_| {}).unwrap();
        let verified = o.report.verified_pct.unwrap_or(o.report.match_pct);
        sum_verified += verified;
        // The printed body, line by line, as the resume shows it.
        let printed: String = o.report.document.iter().map(|l| l.text.as_str()).collect::<Vec<_>>().join("\n");
        let mut invented = vec![];
        if let Some(p) = resume::compose::new_fact_problem(&source, &printed) {
            invented.push(p);
        }
        for t in &JdAnalysis::new(&printed, &lex).terms {
            let term = &lex.terms[t.term];
            if !term_in(&source, term) {
                invented.push(format!("skill not in profile: {}", term.canonical));
            }
        }
        // jd-cleaning: the match on the role keywords alone (the section-aware analysis), from the
        // printed text, so builds with and without boilerplate in the analysis compare on one scale.
        let role = JdAnalysis::for_jd(&jd, &lex);
        let role_match = 100.0 * role.weight_of(&role.covered(&printed, &lex)) / role.total_weight().max(1e-9);
        sum_role += role_match;
        invented_total += invented.len();
        invented_detail.extend(invented.iter().map(|i| format!("{name}: {i}")));
        per.insert(name, json!({ "role_match": (role_match * 10.0).round() / 10.0, "match": (o.report.match_pct * 10.0).round() / 10.0, "verified": (verified * 10.0).round() / 10.0, "pages": o.report.pages, "invented": invented }));
    }
    let mean_verified = sum_verified / files.len() as f64;
    let mean_role = sum_role / files.len() as f64;
    // desktop-core-portable 7.3: the PDF text backend the verified match came from. A backend asked
    // for with `scripts/evals.sh --pdf-backend` must be the one that ran (no silent fallback).
    let backend = resume::core::pdf_text::active_name();
    if let Some(want) = std::env::var("RESUME_PDF_BACKEND").ok().filter(|w| w != "auto") {
        assert_eq!(backend, Some(want.as_str()), "E2 ran with another PDF text backend than the one asked for");
    }
    assert!(backend.is_some(), "E2 needs a PDF text backend (pdftotext or Pdfium) for the verified match");
    write_result("e2_tailoring", &json!({ "jds": files.len(), "mean_verified_match": mean_verified, "mean_role_match": mean_role, "invented_facts": invented_total, "pdf_backend": backend, "per_jd": per }));
    println!("E2 tailoring ({}): {} JDs, mean PDF-verified match {mean_verified:.1}%, role-keyword match {mean_role:.1}%, invented facts {invented_total}", backend.unwrap_or("none"), files.len());
    for d in &invented_detail { println!("  INVENTED {d}"); }
    assert_eq!(invented_total, 0, "honesty gate: the resume must contain only profile facts");
    let base = load_baseline();
    check_gate(&base, "e2", "mean_verified_match", mean_verified, 1.0, Direction::Higher).unwrap();
    check_gate(&base, "e2", "mean_role_match", mean_role, 1.0, Direction::Higher).unwrap();
}

/// jd-cleaning: on golden JDs with boilerplate sections (company marketing, benefits, EEO and
/// privacy), no JD keyword may come only from those sections. The lexicon here also knows the
/// boilerplate words ("diversity", "privacy", "veteran") a real lexicon may carry.
#[test]
fn e2_boilerplate_sections_add_no_keywords() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let extra: Vec<String> = ["diversity", "privacy", "veteran"].iter().map(|s| s.to_string()).collect();
    let lex = Lexicon::load(&root.join("tests/fixtures/lexicon.txt"), &extra).unwrap();
    let mut files: Vec<PathBuf> = std::fs::read_dir(root.join("evals/fixtures/jds-boilerplate")).unwrap().flatten().map(|e| e.path()).collect();
    files.sort();
    let (mut before, mut after, mut kept) = (0usize, 0usize, 0usize);
    let mut detail = vec![];
    for f in &files {
        let name = f.file_stem().unwrap().to_string_lossy().to_string();
        let raw = std::fs::read_to_string(f).unwrap();
        let jd = resume::jobs::clean::clean(&raw).text;
        let role = resume::jobs::clean::analysis_text(&jd).expect("boilerplate sections recognised");
        let names = |a: &JdAnalysis| a.terms.iter().map(|t| lex.terms[t.term].canonical.clone()).collect::<std::collections::BTreeSet<_>>();
        let in_role = names(&JdAnalysis::new(&role, &lex));
        let only_boiler: Vec<String> = names(&JdAnalysis::new(&raw, &lex)).difference(&in_role).cloned().collect();
        let focused = names(&JdAnalysis::for_jd(&jd, &lex));
        before += only_boiler.len();
        let leaked: Vec<&String> = only_boiler.iter().filter(|t| focused.contains(*t)).collect();
        after += leaked.len();
        kept += in_role.iter().filter(|t| focused.contains(*t)).count();
        assert_eq!(in_role.len(), in_role.iter().filter(|t| focused.contains(*t)).count(), "{name}: role keywords kept");
        detail.push(format!("{name}: boilerplate-only {only_boiler:?}, leaked {leaked:?}"));
    }
    write_result("e2_boilerplate", &json!({ "jds": files.len(), "boilerplate_terms_before": before, "boilerplate_terms": after, "role_terms_kept": kept }));
    println!("E2 boilerplate: {} JDs, boilerplate-only keywords {before} -> {after}, role keywords kept {kept}", files.len());
    for d in &detail {
        println!("  {d}");
    }
    assert_eq!(after, 0, "boilerplate keywords leaked into the analysis");
    check_gate(&load_baseline(), "e2", "boilerplate_terms", after as f64, 0.0, Direction::Lower).unwrap();
    assert!(before > 0, "the fixtures carry boilerplate keywords");
}
