//! The build-and-re-evaluate loop (needs tectonic).

use resume::engine::{tailor, tailor_best, Paths, TailorOpts};
use resume::evals::candidate_score;
use std::path::PathBuf;

fn paths(out: &std::path::Path) -> Paths {
    let f = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let mut p = Paths::new(&f.join("profile.toml"), &f.join("lexicon.txt"));
    p.out = out.to_path_buf();
    p
}

fn jd() -> String {
    std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/jd-frontend.txt")).unwrap()
}

#[test]
fn best_of_n_with_re_eval_rounds_never_loses_to_the_baseline() {
    let dir = tempfile::tempdir().unwrap();
    let p = paths(dir.path());
    let opts = TailorOpts { job: "Loop Co Frontend".into(), headline: None, max_pages: None, engine: Default::default(), build: Default::default(), key: None, role: None, summary_text: None };
    let mut log = vec![];
    let best = tailor_best(&p, &jd(), &opts, &mut |l| log.push(l)).unwrap();
    let r = &best.report;

    // Round 1 evaluated several variants; re-eval rounds were attempted.
    let round1: Vec<_> = r.rounds.iter().filter(|x| x.round == 1).collect();
    assert!(round1.len() >= 2, "{:?}", r.rounds);
    assert!(log.iter().any(|l| l.starts_with("Round 1")), "{log:?}");
    assert!(log.iter().any(|l| l.contains("Re-eval")), "{log:?}");

    // Exactly one winner, and it scores at least as well as every variant tried.
    let winners: Vec<_> = r.rounds.iter().filter(|x| x.best).collect();
    assert_eq!(winners.len(), 1);
    assert!(r.rounds.iter().all(|x| winners[0].score >= x.score - 1e-9));

    // The baseline variant is exactly what plain `tailor` builds, so best-of-N can't be worse.
    assert_eq!(r.rounds[0].label, "baseline");
    let plain = tailor(&paths(tempfile::tempdir().unwrap().path()), &jd(), &opts, &mut |_| {}).unwrap();
    assert!((r.rounds[0].match_pct - plain.report.match_pct).abs() < 1e-9);

    // Confidence is reported per skill with provenance, and drives the score.
    assert!(!r.confidence.is_empty());
    assert!(r.confidence_score > 0.0 && r.confidence_score <= 1.0);
    let expected = candidate_score(r, r.confidence_score, 2);
    assert!((winners[0].score - expected).abs() < 1e-6, "winner score {} vs recomputed {expected}", winners[0].score);

    // The winning PDF is the one in output/, within the page limit, verified from its text layer.
    assert!(best.pdf.exists());
    assert!(r.pages <= 2);
    assert!(r.verified_pct.is_some());
}
