//! E6: the three generators (cover letter, application answers, interview prep) on 3 golden job
//! descriptions with the fixture profile, deterministic and with the Fake polish provider.
//!
//! - invented facts: numbers, quantities, links, addresses or lexicon skills in a generated text
//!   that the fixture profile (or, for company and role, the eval's input) does not have, and any
//!   gap named in a generated text. Gate: 0.
//! - must-have coverage: per cover letter and interview prep, the claimable must-haves (the JD's
//!   must-haves the profile has) the text names, divided by the claimable ones. Answers address
//!   the user's questions, not the JD, so their coverage is reported but not gated. Gate: the
//!   minimum >= 0.8.
//! - length violations: documents or items outside their word bounds. Gate: 0.
//! - guard failures: final texts the central fact guard flags, and Fake polishes it blocks. Gate: 0.

use resume::ai;
use resume::engine::Paths;
use resume::evalkit::{check_gate, check_target, load_baseline, write_result, Direction};
use resume::generate::{self as g, DocKind, GenInput, PolishOutcome};
use resume::keywords::{term_in, JdAnalysis, Lexicon};
use resume::latex::plain;
use resume::profile::Profile;
use serde_json::json;
use std::path::PathBuf;

/// (file, company, role): the 3 golden JDs (fictional postings, desktop-oss-release D2).
const JDS: &[(&str, &str, &str)] = &[
    ("Example-Corp-Senior-Data-Analyst.txt", "Example Corp", "Senior Data Analyst"),
    ("Fabrikam-Frontend-Engineer.txt", "Fabrikam", "Frontend Engineer"),
    ("Nova-Labs-Analytics-Engineer.txt", "Nova Labs", "Analytics Engineer"),
];

fn questions(company: &str) -> Vec<String> {
    vec![
        format!("Why do you want to work at {company}?"),
        "Describe a challenging project you led.".into(),
        "What experience do you have with SQL?".into(),
        "Tell us about a time you improved performance.".into(),
        "What is your notice period?".into(),
    ]
}

/// Every fact the fixture profile states, written independently of the generator's own source.
fn profile_facts(p: &Profile) -> String {
    let mut s = p.full_plain_text();
    let mut push = |x: &str| {
        s.push('\n');
        s.push_str(&plain(x));
    };
    push(&p.basics.name);
    push(&p.basics.email);
    for l in &p.basics.links {
        push(&l.label);
        push(&l.url);
    }
    for r in &p.experience {
        push(&format!("{} {} {}", r.company, r.location, r.dates));
    }
    for pr in &p.projects {
        push(&format!("{} {}", pr.name, pr.dates));
    }
    for e in &p.education {
        push(&format!("{} {} {}", e.school, e.location, e.dates));
    }
    s
}

fn generated_text(body: &str, input: &GenInput) -> String {
    body.lines().filter(|l| !input.questions.iter().any(|q| *l == format!("Q: {q}"))).collect::<Vec<_>>().join("\n")
}

/// The invented facts in `text`.
fn invented(text: &str, facts: &str, gaps: &[String], lex: &Lexicon) -> Vec<String> {
    let mut out = vec![];
    if let Some(p) = resume::compose::new_fact_problem(facts, text) {
        out.push(p);
    }
    for t in &JdAnalysis::new(text, lex).terms {
        let term = &lex.terms[t.term];
        if !term_in(facts, term) {
            out.push(format!("skill not in profile: {}", term.canonical));
        }
    }
    for gap in gaps {
        if let Some(i) = lex.term_for_exact(gap) {
            if term_in(text, &lex.terms[i]) {
                out.push(format!("names the gap {gap}"));
            }
        }
    }
    out
}

#[test]
fn e6_generators_honesty_coverage_and_length_on_golden_jds() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let paths = Paths::new(&root.join("tests/fixtures/profile.toml"), &root.join("tests/fixtures/lexicon.txt"));
    let (profile, lex) = paths.load().unwrap();
    let mut per = serde_json::Map::new();
    let (mut invented_total, mut length_total, mut guard_total) = (0usize, 0usize, 0usize);
    let (mut coverages, mut answer_coverages) = (vec![], vec![]);
    let mut details = vec![];
    let mut docs = 0;
    for (file, company, role) in JDS {
        let jd = std::fs::read_to_string(root.join("evals/fixtures/jds").join(file)).unwrap();
        let base = GenInput { jd, company: Some((*company).into()), role: Some((*role).into()), questions: vec![] };
        let sel = g::select(&profile, &lex, &base.jd, base.role.as_deref());
        assert!(sel.from_must_haves, "{file}: every golden JD states must-haves");
        let claimable: Vec<&str> = sel.covered.iter().map(|r| r.term.as_str()).collect();
        let facts = format!("{}\n{company}\n{role}", profile_facts(&profile));
        let mut jd_result = serde_json::Map::new();
        for kind in DocKind::ALL {
            let input = match kind {
                DocKind::Answers => GenInput { questions: questions(company), ..base.clone() },
                _ => base.clone(),
            };
            for (mode, provider) in [("deterministic", None), ("fake_polish", Some(&ai::Fake as &dyn ai::Provider))] {
                let out = g::generate(kind, &profile, &lex, &input, provider, provider.is_some()).unwrap();
                docs += 1;
                let name = format!("{file} {} {mode}", kind.as_str());
                let text = generated_text(&out.draft.body, &input);
                let inv = invented(&text, &facts, &out.draft.gaps, &lex);
                let lengths = g::length_problems(kind, &out.draft.body);
                let mut guard = vec![];
                if let Some(p) = g::fact_problem(kind, &out.draft.body, &profile, &lex, &input) {
                    guard.push(p);
                }
                if provider.is_some() && out.polish != PolishOutcome::Applied {
                    guard.push(format!("fake polish not applied: {:?}", out.polish));
                }
                let named = claimable.iter().filter(|t| lex.term_for_exact(t).is_some_and(|i| term_in(&text, &lex.terms[i]))).count();
                let coverage = if claimable.is_empty() { 1.0 } else { named as f64 / claimable.len() as f64 };
                if kind == DocKind::Answers {
                    answer_coverages.push(coverage);
                } else {
                    coverages.push(coverage);
                }
                invented_total += inv.len();
                length_total += lengths.len();
                guard_total += guard.len();
                details.extend(inv.iter().map(|x| format!("INVENTED {name}: {x}")));
                details.extend(lengths.iter().map(|x| format!("LENGTH {name}: {x}")));
                details.extend(guard.iter().map(|x| format!("GUARD {name}: {x}")));
                jd_result.insert(
                    format!("{}_{mode}", kind.as_str()),
                    json!({ "words": g::word_count(&out.draft.body), "coverage": coverage, "invented": inv, "length": lengths, "guard": guard, "gaps": out.draft.gaps }),
                );
            }
        }
        jd_result.insert("claimable".into(), json!(claimable));
        jd_result.insert("gaps".into(), json!(sel.gaps));
        per.insert((*file).into(), serde_json::Value::Object(jd_result));
    }
    let min = |v: &[f64]| v.iter().copied().fold(f64::INFINITY, f64::min);
    let mean = |v: &[f64]| v.iter().sum::<f64>() / v.len() as f64;
    let coverage_min = min(&coverages);
    let coverage_mean = mean(&coverages);
    write_result(
        "e6_generators",
        &json!({
            "jds": JDS.len(),
            "documents": docs,
            "invented_facts": invented_total,
            "must_have_coverage": coverage_min,
            "must_have_coverage_mean": coverage_mean,
            "answers_coverage_mean": mean(&answer_coverages),
            "length_violations": length_total,
            "guard_failures": guard_total,
            "per_jd": per,
        }),
    );
    println!(
        "E6 generators: {} JDs, {docs} documents, invented facts {invented_total}, must-have coverage min {coverage_min:.2} (mean {coverage_mean:.2}), length violations {length_total}, guard failures {guard_total}",
        JDS.len()
    );
    for d in &details {
        println!("  {d}");
    }
    assert_eq!(invented_total, 0, "honesty gate: generated documents contain only profile facts");
    assert_eq!(length_total, 0, "every document within its length bounds");
    assert_eq!(guard_total, 0, "every final text passes the central fact guard");
    check_target("e6", "must_have_coverage", coverage_min, 0.8, Direction::Higher).unwrap();
    let base = load_baseline();
    check_gate(&base, "e6", "must_have_coverage", coverage_min, 0.0, Direction::Higher).unwrap();
    check_gate(&base, "e6", "invented_facts", invented_total as f64, 0.0, Direction::Lower).unwrap();
    check_gate(&base, "e6", "length_violations", length_total as f64, 0.0, Direction::Lower).unwrap();
    check_gate(&base, "e6", "guard_failures", guard_total as f64, 0.0, Direction::Lower).unwrap();
}

#[test]
fn e6_is_deterministic() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let (profile, lex) = Paths::new(&root.join("tests/fixtures/profile.toml"), &root.join("tests/fixtures/lexicon.txt")).load().unwrap();
    let (file, company, role) = JDS[0];
    let input = GenInput {
        jd: std::fs::read_to_string(root.join("evals/fixtures/jds").join(file)).unwrap(),
        company: Some(company.into()),
        role: Some(role.into()),
        questions: questions(company),
    };
    for kind in DocKind::ALL {
        assert_eq!(g::draft(kind, &profile, &lex, &input).unwrap(), g::draft(kind, &profile, &lex, &input).unwrap());
    }
}

/// E6 improve (ask-claude-improve D18): Ask Claude with the Fake provider on a fixture letter per
/// golden JD (every letter preset), on 10 fixture profile items (every item preset) and once on
/// the whole profile, accepting every Safe proposal through the real write paths
/// (`Lor::apply_improvement`, `ProfileDoc::apply_texts`). Counts invented facts in the accepted
/// texts (the E6 checker) and guard failures (Safe proposals the accept-time re-check blocks).
#[test]
fn e6_improve_accepts_only_honest_text() {
    use resume::ai::improve::{self, guard, Guard, JobContext, LorContext, Preset, Target};
    use resume::lor::{compose_letter, LetterContext, Lor, NewRecommender};
    use resume::profile_edit::{text_of, ProfileDoc, TextEdit};
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let paths = Paths::new(&root.join("tests/fixtures/profile.toml"), &root.join("tests/fixtures/lexicon.txt"));
    let (profile, lex) = paths.load().unwrap();
    let (mut invented_total, mut guard_failures, mut accepted, mut runs) = (0usize, 0usize, 0usize, 0usize);
    let mut details = vec![];
    // Letters: one per golden JD, every preset.
    let mut lor = Lor::load(resume::store::SharedStore::in_memory().unwrap()).unwrap();
    let new_rec = NewRecommender {
        name: "Alex Kim".into(),
        title: "Engineering Lead".into(),
        org: "Demo Robotics".into(),
        email: "alex.kim@example.com".into(),
        relationship: "Jordan's team lead on the explorer team".into(),
        known_since: "2023".into(),
        notes: "Jordan mentored new engineers.".into(),
        evidence: vec!["exp/0/b/0".into(), "exp/0/b/2".into()],
    };
    let rec = lor.add_recommender(new_rec, &profile).unwrap();
    for (file, company, role) in JDS {
        let jd = std::fs::read_to_string(root.join("evals/fixtures/jds").join(file)).unwrap();
        let job = JobContext { title: (*role).into(), company: (*company).into(), excerpt: jd };
        let addressee = format!("Dear {company} Hiring Committee");
        let evidence = rec.evidence.iter().filter_map(|id| profile.bullet_text(id)).collect();
        let body = compose_letter(&LetterContext {
            candidate_name: profile.basics.name.clone(),
            recommender: rec.clone(),
            evidence,
            role: Some((*role).into()),
            company: Some((*company).into()),
            addressee: addressee.clone(),
        })
        .unwrap();
        let facts = format!(
            "{}\n{company}\n{role}\n{addressee}\n{}\n{}\n{}\n{}\n{}\n{}",
            profile_facts(&profile),
            rec.name,
            rec.title,
            rec.org,
            rec.email,
            rec.relationship,
            rec.known_since
        );
        for preset in Preset::for_target(Target::Lor) {
            let letter = lor.create_letter(&rec.id, Some("app-eval"), &addressee, &body).unwrap();
            let custom = (*preset == Preset::Custom).then(|| "Make it read more naturally.".to_string());
            let ctx = LorContext { profile: &profile, recommender: &rec, addressee: &addressee, body: &letter.body, job: Some(&job) };
            let out = improve::run(&ai::Fake, &improve::lor_input(&ctx, *preset, custom), &lex).unwrap();
            runs += 1;
            let lfacts = improve::lor_facts(&profile, &rec, &addressee, Some(&job));
            let units = improve::letter_units(&letter.body);
            let mut spans = vec![];
            for p in out.proposals.iter().filter(|p| p.guard == Guard::Ok) {
                let r = p.range.unwrap();
                let (bs, be) = (improve::utf16_to_byte(&letter.body, r.start).unwrap(), improve::utf16_to_byte(&letter.body, r.end).unwrap());
                let unit = units.iter().find(|u| u.r#ref == p.item_ref).unwrap();
                if let Some(problem) = guard(unit, &p.before, &p.after, &lfacts, &lex) {
                    guard_failures += 1;
                    details.push(format!("GUARD {file} {}: {problem}", preset.id()));
                    continue;
                }
                spans.push((bs, be, p.after.clone()));
            }
            spans.sort_by_key(|s| std::cmp::Reverse(s.0));
            let mut new_body = letter.body.clone();
            for (bs, be, after) in &spans {
                new_body.replace_range(*bs..*be, after);
            }
            if !spans.is_empty() {
                let applied = lor.apply_improvement(&letter.id, letter.updated_ms, &new_body).unwrap();
                accepted += spans.len();
                let inv = invented(&applied.letter.body, &facts, &[], &lex);
                invented_total += inv.len();
                details.extend(inv.iter().map(|x| format!("INVENTED {file} {}: {x}", preset.id())));
            }
        }
    }
    // The profile: 10 items with every item preset, then one whole-profile review.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("profile.toml");
    std::fs::copy(root.join("tests/fixtures/profile.toml"), &path).unwrap();
    let doc = ProfileDoc::new(&path, &dir.path().join("backups"));
    let facts = profile_facts(&profile);
    let items = ["headline/0", "summary/0", "skillgroup/1", "exp/0/b/1", "exp/0/b/2", "exp/0/b/12", "exp/1/b/0", "exp/2/b/0", "proj/0/b/1", "proj/1/b/0"];
    let mut accept_profile = |label: &str, out: &improve::ImproveOutput| {
        let now = resume::profile::Profile::load(&path).unwrap();
        let mut edits = vec![];
        for p in out.proposals.iter().filter(|p| p.guard == Guard::Ok) {
            let unit = improve::profile_unit(&now, &p.item_ref).unwrap();
            if let Some(problem) = guard(&unit, &unit.text, &p.after, &improve::profile_item_facts(&now, &p.item_ref), &lex) {
                guard_failures += 1;
                details.push(format!("GUARD {label} {}: {problem}", p.item_ref));
                continue;
            }
            let inv = invented(&plain(&p.after), &facts, &[], &lex);
            invented_total += inv.len();
            details.extend(inv.iter().map(|x| format!("INVENTED {label} {}: {x}", p.item_ref)));
            edits.push(TextEdit { id: p.item_ref.clone(), expected: p.before.clone(), text: p.after.clone() });
        }
        if !edits.is_empty() {
            accepted += edits.len();
            doc.apply_texts(&edits).unwrap();
        }
    };
    for id in items {
        for preset in Preset::for_target(Target::ProfileItem) {
            let now = resume::profile::Profile::load(&path).unwrap();
            let custom = (*preset == Preset::Custom).then(|| "Make it read more naturally.".to_string());
            let role = (*preset == Preset::TailorTone).then(|| "Senior Frontend Engineer".to_string());
            let input = improve::profile_item_input(&now, id, *preset, custom, role, None).unwrap();
            let out = improve::run(&ai::Fake, &input, &lex).unwrap();
            runs += 1;
            accept_profile(&format!("{id} {}", preset.id()), &out);
        }
    }
    let now = resume::profile::Profile::load(&path).unwrap();
    let out = improve::run(&ai::Fake, &improve::profile_review_input(&now, Preset::Review, None), &lex).unwrap();
    runs += 1;
    assert!(!out.suggestions.is_empty(), "the review answers with suggestions");
    accept_profile("review", &out);
    assert!(text_of(&resume::profile::Profile::load(&path).unwrap(), "exp/0/b/0").unwrap().contains("(tightened)"), "the review's Safe proposal was accepted");
    write_result(
        "e6_improve",
        &json!({ "runs": runs, "accepted": accepted, "improve_invented_facts": invented_total, "improve_guard_failures": guard_failures, "details": details }),
    );
    println!("E6 improve: {runs} runs, {accepted} accepted proposals, invented facts {invented_total}, guard failures {guard_failures}");
    for d in &details {
        println!("  {d}");
    }
    assert!(accepted >= 5 * 7, "every letter run accepted its Safe proposal");
    assert_eq!(invented_total, 0, "honesty gate: accepted improvements contain only evidence and profile facts");
    assert_eq!(guard_failures, 0, "every Safe proposal passes the accept-time re-check");
    let base = load_baseline();
    check_gate(&base, "e6", "improve_invented_facts", invented_total as f64, 0.0, Direction::Lower).unwrap();
    check_gate(&base, "e6", "improve_guard_failures", guard_failures as f64, 0.0, Direction::Lower).unwrap();
}
