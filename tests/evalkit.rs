//! Known-answer tests for the eval metrics.

use resume::evalkit::*;

#[test]
fn ndcg_matches_known_values() {
    // Perfect ranking.
    assert!((ndcg_at_k(&[2, 2, 1, 0], 4) - 1.0).abs() < 1e-9);
    // Reversed ranking of [2,1,0]: DCG = 0/1 + 1/log2(3) + 3/log2(4) = 0.6309 + 1.5 = 2.1309;
    // IDCG = 3/1 + 1/log2(3) = 3.6309 -> 0.5869.
    assert!((ndcg_at_k(&[0, 1, 2], 3) - 0.5869).abs() < 1e-3, "{}", ndcg_at_k(&[0, 1, 2], 3));
    // Nothing relevant: defined as 0.
    assert_eq!(ndcg_at_k(&[0, 0, 0], 3), 0.0);
    // k cuts the list.
    assert!(ndcg_at_k(&[0, 2], 1) == 0.0);
}

#[test]
fn precision_and_auc() {
    assert!((precision_at_k(&[2, 0, 1, 0, 0], 5, 1) - 0.4).abs() < 1e-9);
    assert!((precision_at_k(&[2, 0], 5, 1) - 0.2).abs() < 1e-9, "missing items count as misses");
    // AUC: positives scored above all negatives = 1; reversed = 0; ties count half.
    assert!((auc(&[(0.9, true), (0.8, true), (0.1, false)]) - 1.0).abs() < 1e-9);
    assert!((auc(&[(0.1, true), (0.9, false)]) - 0.0).abs() < 1e-9);
    assert!((auc(&[(0.5, true), (0.5, false)]) - 0.5).abs() < 1e-9);
}

#[test]
fn rates_and_baseline_gate() {
    assert!((rate(3, 4) - 0.75).abs() < 1e-9);
    assert_eq!(rate(0, 0), 0.0);
    let base = serde_json::json!({"e3": {"ndcg10": 0.60}});
    assert!(check_gate(&base, "e3", "ndcg10", 0.595, 0.01, Direction::Higher).is_ok());
    let err = check_gate(&base, "e3", "ndcg10", 0.55, 0.01, Direction::Higher).unwrap_err();
    assert!(err.contains("ndcg10") && err.contains("0.6") && err.contains("0.55"), "{err}");
    assert!(check_gate(&base, "e5", "false_block", 0.1, 0.0, Direction::Lower).is_ok(), "no baseline yet: passes and records");
}

#[test]
fn gate_compares_at_the_recorded_precision() {
    // scripts/evals.sh records baselines rounded to 4 decimal places: 32/34 = 0.941176... is stored as 0.9412.
    // Re-measuring the same 32/34 is not a regression, even with tolerance 0.
    let base = serde_json::json!({"e5": {"block_rate": 0.9412, "false_block_rate": 0.0}});
    assert!(check_gate(&base, "e5", "block_rate", rate(32, 34), 0.0, Direction::Higher).is_ok());
    // A real drop (31/34 = 0.9118) still fails.
    assert!(check_gate(&base, "e5", "block_rate", rate(31, 34), 0.0, Direction::Higher).is_err());
    // A value just under the 4-dp rounding boundary (0.94114 -> 0.9411) is a regression.
    assert!(check_gate(&base, "e5", "block_rate", 0.94114, 0.0, Direction::Higher).is_err());
    // The same rule holds for lower-is-better metrics.
    let base = serde_json::json!({"e5": {"false_block_rate": 0.0714}});
    assert!(check_gate(&base, "e5", "false_block_rate", rate(1, 14), 0.0, Direction::Lower).is_ok());
    assert!(check_gate(&base, "e5", "false_block_rate", rate(2, 14), 0.0, Direction::Lower).is_err());
}

#[test]
fn gate_slack_never_exceeds_the_baselines_written_precision() {
    // A baseline written with 5 decimals (unrounded) gets no more than half a unit of the 5th place.
    let base = serde_json::json!({"e1": {"min_quality": 0.87975}});
    assert!(check_gate(&base, "e1", "min_quality", 0.87975, 0.0, Direction::Higher).is_ok());
    assert!(check_gate(&base, "e1", "min_quality", 0.87971, 0.0, Direction::Higher).is_err());
    // The failure message states the threshold that was applied.
    let base = serde_json::json!({"e5": {"block_rate": 0.9412}});
    let err = check_gate(&base, "e5", "block_rate", 0.9411, 0.0, Direction::Higher).unwrap_err();
    assert!(err.contains("threshold 0.94115"), "{err}");
}

#[test]
fn gate_fails_a_measurement_that_is_not_a_number() {
    let base = serde_json::json!({"e2": {"mean_verified_match": 81.8}, "e5": {"false_block_rate": 0.0}});
    assert!(check_gate(&base, "e2", "mean_verified_match", f64::NAN, 1.0, Direction::Higher).is_err());
    assert!(check_gate(&base, "e5", "false_block_rate", f64::NAN, 0.0, Direction::Lower).is_err());
    let err = check_gate(&base, "e2", "mean_verified_match", f64::INFINITY, 1.0, Direction::Higher).unwrap_err();
    assert!(err.contains("not finite") && !err.contains("no cases"), "{err}");
    let err = check_gate(&base, "e2", "mean_verified_match", f64::NAN, 1.0, Direction::Higher).unwrap_err();
    assert!(err.contains("not a number"), "{err}");
}

#[test]
fn a_fixed_phase_target_names_the_metric_the_target_and_the_value() {
    // Phase targets (docs/plans/hud-v2.plan.md) are fixed numbers, not the moving baseline.
    assert!(check_target("e3", "p5_strong", 0.6, 0.6, Direction::Higher).is_ok(), "meeting the target passes");
    assert!(check_target("e3", "ndcg10", 0.80, 0.7678, Direction::Higher).is_ok());
    let err = check_target("e3", "p5_strong", 0.4, 0.6, Direction::Higher).unwrap_err();
    assert!(err.contains("e3.p5_strong") && err.contains("0.6") && err.contains("0.4"), "{err}");
    // Lower is better: violations must not exceed 0.
    assert!(check_target("e3", "hard_violations_top10", 0.0, 0.0, Direction::Lower).is_ok());
    let err = check_target("e3", "hard_violations_top10", 1.0, 0.0, Direction::Lower).unwrap_err();
    assert!(err.contains("hard_violations_top10") && err.contains('1'), "{err}");
    // No slack at all: a target is a hard line.
    assert!(check_target("e3", "ndcg10", 0.76779, 0.7678, Direction::Higher).is_err());
    // Not a number or not finite never passes.
    assert!(check_target("e3", "ndcg10", f64::NAN, 0.7678, Direction::Higher).is_err());
    assert!(check_target("e3", "hard_violations_top10", f64::NEG_INFINITY, 0.0, Direction::Lower).is_err());
}

#[test]
fn parity_halves_split_a_ranking_into_two_held_out_halves_in_order() {
    let ranked = vec![(7u64, 'a'), (2, 'b'), (4, 'c'), (1, 'd'), (3, 'e')];
    let (even, odd) = parity_halves(&ranked, |x| x.0);
    assert_eq!(even, vec![(2, 'b'), (4, 'c')], "even keys, in ranked order");
    assert_eq!(odd, vec![(7, 'a'), (1, 'd'), (3, 'e')], "odd keys, in ranked order");
    let (e, o) = parity_halves::<u64>(&[], |x| *x);
    assert!(e.is_empty() && o.is_empty());
}

#[test]
fn median_of_timings_ignores_order_and_handles_even_counts() {
    assert_eq!(median(&[5.0, 1.0, 3.0]), 3.0);
    assert_eq!(median(&[4.0, 1.0, 3.0, 2.0]), 2.5, "even count: mean of the middle two");
    assert_eq!(median(&[7.0]), 7.0);
    assert!(median(&[]).is_nan(), "no samples is not a number, so the gate fails");
}

#[test]
fn timing_gate_allows_recorded_noise_and_fails_a_real_slowdown() {
    // Timings are noisy: a baseline of 100 ms with 50% + 20 ms tolerance allows up to 170 ms.
    let base = serde_json::json!({"e8": {"cold_start_ms": 100.0}});
    assert!(check_timing(&base, "e8", "cold_start_ms", 90.0, 0.5, 20.0).is_ok(), "faster passes");
    assert!(check_timing(&base, "e8", "cold_start_ms", 170.0, 0.5, 20.0).is_ok(), "at the threshold passes");
    let err = check_timing(&base, "e8", "cold_start_ms", 171.0, 0.5, 20.0).unwrap_err();
    assert!(err.contains("e8.cold_start_ms") && err.contains("100") && err.contains("171") && err.contains("170"), "{err}");
    // No baseline yet: passes (being recorded for the first time).
    assert!(check_timing(&base, "e8", "build_ms", 9999.0, 0.5, 20.0).is_ok());
    // Not a number (no samples) or not finite never passes.
    assert!(check_timing(&base, "e8", "cold_start_ms", f64::NAN, 0.5, 20.0).is_err());
    assert!(check_timing(&base, "e8", "build_ms", f64::INFINITY, 0.5, 20.0).is_err());
    // A negative tolerance is a mistake, not a stricter gate.
    assert!(check_timing(&base, "e8", "cold_start_ms", 90.0, -0.1, 20.0).is_err());
}

/// final-lows 7: E8 on a busy machine. A timing that misses its budget or baseline fails on an idle
/// machine, and is skipped with "machine too busy" (and the numbers) when the load average is above
/// the CPU count or the measuring thread was off the CPU for more than a fifth of the time. The
/// budgets themselves are untouched: a passing run passes whatever the load.
#[test]
fn timing_gates_are_skipped_only_on_a_busy_machine() {
    let idle = MachineLoad { load1: 2.0, cpus: 10, off_cpu: 0.03 };
    let loaded = MachineLoad { load1: 14.5, cpus: 10, off_cpu: 0.05 };
    let starved = MachineLoad { load1: 4.0, cpus: 10, off_cpu: 0.4 };
    assert!(!idle.busy());
    assert!(loaded.busy(), "load above the CPU count");
    assert!(starved.busy(), "the timing thread waited for a CPU");
    let miss = vec!["e8.rank_ms is slower than the baseline: baseline 70 -> now 190.0".to_string()];
    // Nothing missed: passes, idle or busy.
    assert_eq!(timing_gate(&[], &idle), Ok(None));
    assert_eq!(timing_gate(&[], &loaded), Ok(None));
    // A miss on an idle machine fails with the miss.
    let err = timing_gate(&miss, &idle).unwrap_err();
    assert!(err.contains("e8.rank_ms"), "{err}");
    // On a busy machine it is skipped, saying so with the numbers and the misses.
    let note = timing_gate(&miss, &loaded).unwrap().expect("a skip note");
    assert!(note.starts_with("E8: machine too busy"), "{note}");
    assert!(note.contains("14.5") && note.contains("10 CPUs") && note.contains("e8.rank_ms"), "{note}");
    let note = timing_gate(&miss, &starved).unwrap().unwrap();
    assert!(note.contains("40%"), "{note}");
    // The share of wall time a single-threaded timing spent off the CPU.
    assert!((off_cpu_share(&[10.0, 10.0], &[10.0, 10.0]) - 0.0).abs() < 1e-9);
    assert!((off_cpu_share(&[10.0, 30.0], &[10.0, 10.0]) - 0.5).abs() < 1e-9);
    assert_eq!(off_cpu_share(&[], &[]), 0.0);
    assert_eq!(off_cpu_share(&[10.0], &[12.0]), 0.0, "never below zero");
}
