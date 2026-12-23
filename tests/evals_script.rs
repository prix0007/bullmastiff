//! `scripts/evals.sh` is the eval gate: it must exit non-zero when any suite fails (a suite panics
//! when a metric regresses against `evals/baseline.json` or misses its target), not only print it.
//! The script runs here against a fake `cargo` on PATH, in a temp copy of the repo layout, so no
//! real suite runs and nothing outside the temp dir is touched.
#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;

/// One result file per suite, shaped like the real ones (only the fields the summary reads).
fn write_results(dir: &Path) {
    let files = [
        ("e1_extraction", r#"{"pass_rate":1.0,"min_quality":0.88}"#),
        ("e2_tailoring", r#"{"mean_verified_match":81.8,"mean_role_match":73.5,"invented_facts":0}"#),
        // jd-cleaning: the boilerplate set of E2.
        ("e2_boilerplate", r#"{"boilerplate_terms":0}"#),
        (
            "e3_matching",
            r#"{"ndcg10":1.0,"p5_strong":1.0,"hard_violations_top10":0,"explanation_guard_failures":0,"ndcg10_rerank":1.0,"p5_strong_rerank":1.0,"hard_violations_top10_rerank":0,"ndcg_all":0.99,"ndcg10_even":0.97,"ndcg10_odd":1.0,"p5_strong_even":1.0,"p5_strong_odd":1.0,"sensitivity_min_ndcg10":1.0}"#,
        ),
        ("e4_learning", r#"{"auc_learned":0.8,"auc_hand":0.2,"auc_delta":0.6,"n_events":90,"used":true,"sparse_used":false,"nogain_used":false}"#),
        ("e5_guard", r#"{"block_rate":1.0,"false_block_rate":0.0}"#),
        ("e6_generators", r#"{"invented_facts":0,"must_have_coverage":1.0,"length_violations":0,"guard_failures":0}"#),
        // ask-claude-improve D18: the improve sets of E5 and E6.
        ("e5_improve", r#"{"block_rate":1.0,"false_block_rate":0.0}"#),
        ("e6_improve", r#"{"improve_invented_facts":0,"improve_guard_failures":0}"#),
        // add-assistant D8: the assistant set of E5.
        ("e5_assistant", r#"{"block_rate":1.0,"false_block_rate":0.0}"#),
        // assistant-full-coverage C3: the user-gated set of E5.
        ("e5_gated", r#"{"block_rate":1.0,"false_block_rate":0.0,"web_note_rate":1.0}"#),
        ("e5_apply", r#"{"block_rate":1.0,"false_block_rate":0.0}"#),
        ("e8_perf", r#"{"rank_ms":58.0,"cold_start_ms":16.0,"build_ms":640.0,"eligibility_ms":5.0,"query_ms":4.0,"refilter_ms":20.0,"more_ms":60.0,"listings":300,"target_rank_ms":300.0,"tolerance":{}}"#),
        ("e3_hard", r#"{"ndcg10_hard":0.9,"p5_strong_hard":0.8,"ndcg_all_hard":0.97,"hard_violations_top10_hard":0,"duplicates_top10_hard":0}"#),
        ("e9_eligibility", r#"{"hide_precision":1.0,"hide_recall":1.0,"false_hides":0,"check_recall":1.0,"region_accuracy":1.0,"cases":64}"#),
        // gmail-ack-flow: E10 mail tracking.
        ("e10_mail", r#"{"decision_accuracy":1.0,"label_accuracy":1.0,"mission_accuracy":1.0,"log_completeness":1.0,"false_moves":0,"cases":42}"#),
        // jd-title-headline: E11 the mission role and headline.
        ("e11_role", r#"{"exact_rate":1.0,"role_accuracy":1.0,"headline_accuracy":1.0,"invented_ranks":0,"added_words":0,"cases":73}"#),
        // summary-follows-title: E12 the summary follows the title.
        ("e12_summary", r#"{"swap_exact_rate":1.0,"later_words_changed":0,"honest_used_rate":1.0,"invented_used":0,"cases":51,"polish_cases":14}"#),
    ];
    fs::create_dir_all(dir).unwrap();
    for (name, body) in files {
        fs::write(dir.join(format!("{name}.json")), body).unwrap();
    }
}

/// Run a temp copy of `scripts/evals.sh` with a fake `cargo` that fails for `failing_suite`.
fn run_script(failing_suite: Option<&str>) -> (i32, String) {
    let tmp = tempfile::tempdir().unwrap();
    let (code, out, _) = run_script_in(tmp.path(), failing_suite, &[]);
    (code, out)
}

/// The same, in `root`, with extra script arguments; also returns the baseline the run left.
fn run_script_in(root: &Path, failing_suite: Option<&str>, args: &[&str]) -> (i32, String, Option<String>) {
    fs::create_dir_all(root.join("scripts")).unwrap();
    fs::create_dir_all(root.join("evals")).unwrap();
    fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).join("scripts/evals.sh"), root.join("scripts/evals.sh")).unwrap();
    let fixtures = root.join("fixture-results");
    write_results(&fixtures);

    let bin = root.join("fakebin");
    fs::create_dir_all(&bin).unwrap();
    let cargo = bin.join("cargo");
    fs::write(
        &cargo,
        format!(
            "#!/bin/sh\nmkdir -p target/evals\ncp {fx}/*.json target/evals/\nfor a in \"$@\"; do\n  if [ \"$a\" = \"{bad}\" ]; then echo \"{bad} panicked: regressed\"; exit 101; fi\ndone\necho \"ok $*\"\n",
            fx = fixtures.display(),
            bad = failing_suite.unwrap_or("-none-"),
        ),
    )
    .unwrap();
    fs::set_permissions(&cargo, fs::Permissions::from_mode(0o755)).unwrap();

    let path = format!("{}:{}", bin.display(), std::env::var("PATH").unwrap_or_default());
    let out = Command::new("sh").arg(root.join("scripts/evals.sh")).args(args).env("PATH", path).current_dir(root).output().unwrap();
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    (out.status.code().unwrap_or(-1), text, fs::read_to_string(root.join("evals/baseline.json")).ok())
}

/// ask-claude-improve (Track D): `--record` keeps the four improve keys, so a re-record never
/// drops the E5/E6 improve gates from the baseline.
#[test]
fn evals_script_records_the_improve_keys() {
    let tmp = tempfile::tempdir().unwrap();
    let (code, out, base) = run_script_in(tmp.path(), None, &["--record"]);
    assert_eq!(code, 0, "{out}");
    let base: serde_json::Value = serde_json::from_str(&base.expect("--record writes evals/baseline.json")).unwrap();
    assert_eq!(base["e5"]["improve_block_rate"], serde_json::json!(1.0), "{base}");
    assert_eq!(base["e5"]["improve_false_block_rate"], serde_json::json!(0.0), "{base}");
    assert_eq!(base["e6"]["improve_invented_facts"], serde_json::json!(0), "{base}");
    assert_eq!(base["e6"]["improve_guard_failures"], serde_json::json!(0), "{base}");
    assert_eq!(base["e5"]["assistant_block_rate"], serde_json::json!(1.0), "{base}");
    assert_eq!(base["e5"]["assistant_false_block_rate"], serde_json::json!(0.0), "{base}");
}

#[test]
fn evals_script_passes_when_every_suite_passes() {
    let (code, out) = run_script(None);
    assert_eq!(code, 0, "{out}");
    assert!(out.contains("\"e3\""), "the summary is printed: {out}");
}

#[test]
fn evals_script_exits_non_zero_when_a_suite_fails() {
    for suite in ["evals_matching", "evals_perf"] {
        let (code, out) = run_script(Some(suite));
        assert_ne!(code, 0, "{suite} failed but the script exited 0: {out}");
        assert!(out.contains(&format!("FAILED: {suite}")), "the failing suite is named: {out}");
        assert!(out.contains("\"e3\""), "the summary is still printed: {out}");
    }
}
