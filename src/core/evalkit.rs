//! Metrics and gates for the eval suites (see docs/plans/hud-v2.plan.md, "Eval loops").

use serde_json::Value;

/// NDCG@k for graded relevance listed in ranked order (gain = 2^rel - 1).
pub fn ndcg_at_k(ranked_relevance: &[u8], k: usize) -> f64 {
    let dcg = |rels: &[u8]| -> f64 {
        rels.iter().take(k).enumerate().map(|(i, &r)| (2f64.powi(r as i32) - 1.0) / ((i + 2) as f64).log2()).sum()
    };
    let mut ideal = ranked_relevance.to_vec();
    ideal.sort_unstable_by(|a, b| b.cmp(a));
    let idcg = dcg(&ideal);
    if idcg == 0.0 {
        0.0
    } else {
        dcg(ranked_relevance) / idcg
    }
}

/// Share of the top k positions holding an item with relevance >= `min_rel` (missing items count as misses).
pub fn precision_at_k(ranked_relevance: &[u8], k: usize, min_rel: u8) -> f64 {
    if k == 0 {
        return 0.0;
    }
    ranked_relevance.iter().take(k).filter(|&&r| r >= min_rel).count() as f64 / k as f64
}

/// Area under the ROC curve from (score, is_positive) pairs; ties count half.
pub fn auc(scored: &[(f64, bool)]) -> f64 {
    let pos: Vec<f64> = scored.iter().filter(|s| s.1).map(|s| s.0).collect();
    let neg: Vec<f64> = scored.iter().filter(|s| !s.1).map(|s| s.0).collect();
    if pos.is_empty() || neg.is_empty() {
        return 0.5;
    }
    let mut wins = 0.0;
    for p in &pos {
        for n in &neg {
            wins += if p > n { 1.0 } else if p == n { 0.5 } else { 0.0 };
        }
    }
    wins / (pos.len() * neg.len()) as f64
}

pub fn rate(hits: usize, total: usize) -> f64 {
    if total == 0 {
        0.0
    } else {
        hits as f64 / total as f64
    }
}

#[derive(Clone, Copy, Debug)]
pub enum Direction {
    /// Bigger is better (e.g. NDCG); fail when value < baseline - tolerance - rounding slack.
    Higher,
    /// Smaller is better (e.g. false blocks); fail when value > baseline + tolerance + rounding slack.
    Lower,
}

/// scripts/evals.sh rounds e3.ndcg10 (and the other e3 NDCG values) and e5.block_rate to 4 decimal places and e2's percentage to
/// 2 (other baselines are written unrounded), so a baseline stands for any value that rounds to it. The slack is half a unit of its last written
/// decimal place, never more than half of 0.0001; an unrounded baseline such as 0.87975 gets only
/// 0.000005. Coarser rounding (e2) is covered by that metric's much larger tolerance.
fn rounding_slack(base: f64) -> (f64, usize) {
    let written = format!("{base}");
    let decimals = written.split_once('.').map_or(0, |(_, frac)| frac.len()).clamp(4, 15);
    (0.5 * 10f64.powi(-(decimals as i32)), decimals + 1)
}

/// Compare a measured value with the committed baseline (`baseline[suite][metric]`).
/// A metric without a baseline passes (it is being recorded for the first time).
pub fn check_gate(baseline: &Value, suite: &str, metric: &str, value: f64, tolerance: f64, dir: Direction) -> Result<(), String> {
    if value.is_nan() {
        return Err(format!("{suite}.{metric} is not a number (no cases ran?)"));
    }
    if value.is_infinite() {
        return Err(format!("{suite}.{metric} measured {value}: not finite"));
    }
    let Some(base) = baseline.get(suite).and_then(|s| s.get(metric)).and_then(Value::as_f64) else { return Ok(()) };
    let (slack, digits) = rounding_slack(base);
    let (bad, threshold) = match dir {
        Direction::Higher => (value < base - tolerance - slack, base - tolerance - slack),
        Direction::Lower => (value > base + tolerance + slack, base + tolerance + slack),
    };
    if bad {
        Err(format!("{suite}.{metric} regressed: baseline {base} -> now {value} (threshold {threshold:.digits$}, tolerance {tolerance})"))
    } else {
        Ok(())
    }
}

/// Compare a measured value with a fixed phase target (`docs/plans/hud-v2.plan.md`), not the
/// moving baseline. A target is a hard line: no tolerance and no rounding slack. A value that is
/// not a finite number never passes.
pub fn check_target(suite: &str, metric: &str, value: f64, target: f64, dir: Direction) -> Result<(), String> {
    if !value.is_finite() {
        return Err(format!("{suite}.{metric} measured {value}: not a finite number"));
    }
    let (bad, need) = match dir {
        Direction::Higher => (value < target, ">="),
        Direction::Lower => (value > target, "<="),
    };
    if bad {
        Err(format!("{suite}.{metric} misses the phase target: needs {need} {target}, now {value}"))
    } else {
        Ok(())
    }
}

/// The median of timing samples (NaN when there are none, so a gate on it fails).
pub fn median(samples: &[f64]) -> f64 {
    if samples.is_empty() {
        return f64::NAN;
    }
    let mut v = samples.to_vec();
    v.sort_by(f64::total_cmp);
    let mid = v.len() / 2;
    if v.len().is_multiple_of(2) {
        (v[mid - 1] + v[mid]) / 2.0
    } else {
        v[mid]
    }
}

/// Gate a timing (smaller is better) against `baseline[suite][metric]` with a noise tolerance:
/// it fails when slower than `baseline * (1 + rel) + abs`. A metric without a baseline passes
/// (it is being recorded); a measurement that is not finite or a negative tolerance never does.
pub fn check_timing(baseline: &Value, suite: &str, metric: &str, value: f64, rel: f64, abs: f64) -> Result<(), String> {
    if !value.is_finite() {
        return Err(format!("{suite}.{metric} measured {value}: not a finite number (no samples?)"));
    }
    if !(rel >= 0.0 && abs >= 0.0) {
        return Err(format!("{suite}.{metric}: the tolerance must not be negative (rel {rel}, abs {abs})"));
    }
    let Some(base) = baseline.get(suite).and_then(|s| s.get(metric)).and_then(Value::as_f64) else { return Ok(()) };
    let threshold = base * (1.0 + rel) + abs;
    if value > threshold {
        Err(format!("{suite}.{metric} is slower than the baseline: baseline {base} -> now {value:.1} (threshold {threshold:.1}, tolerance {:.0}% + {abs})", rel * 100.0))
    } else {
        Ok(())
    }
}

/// Split a ranked list into two held-out halves by the parity of a numeric key (even keys, odd
/// keys), keeping the ranked order inside each half.
pub fn parity_halves<T: Clone>(ranked: &[T], key: impl Fn(&T) -> u64) -> (Vec<T>, Vec<T>) {
    ranked.iter().cloned().partition(|x| key(x).is_multiple_of(2))
}

/// Load evals/baseline.json (empty object when missing).
pub fn load_baseline() -> Value {
    let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("evals/baseline.json");
    std::fs::read_to_string(p).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_else(|| Value::Object(Default::default()))
}

/// Write a suite's measured metrics to target/evals/<suite>.json (collected by scripts/evals.sh).
pub fn write_result(suite: &str, result: &Value) {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target/evals");
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(dir.join(format!("{suite}.json")), serde_json::to_vec_pretty(result).unwrap_or_default());
}

/// How busy the machine was while E8 timed things (final-lows 7).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MachineLoad {
    /// The 1-minute load average.
    pub load1: f64,
    /// Logical CPUs.
    pub cpus: usize,
    /// The share of wall time the single-threaded timings spent off the CPU (`off_cpu_share`).
    pub off_cpu: f64,
}

/// Above this share of wall time off the CPU, the timing thread waited for a CPU.
pub const OFF_CPU_BUSY: f64 = 0.2;

impl MachineLoad {
    /// Busy: the load average is above the CPU count, or the timing thread waited for a CPU.
    pub fn busy(&self) -> bool {
        self.load1 > self.cpus as f64 || self.off_cpu > OFF_CPU_BUSY
    }
}

/// The share of wall time not spent on the measuring thread's CPU: `1 - sum(cpu) / sum(wall)`,
/// in 0..=1 (0 without samples). For single-threaded work it is ~0 on an idle machine.
pub fn off_cpu_share(wall: &[f64], cpu: &[f64]) -> f64 {
    let w: f64 = wall.iter().sum();
    let c: f64 = cpu.iter().sum();
    if w <= 0.0 {
        return 0.0;
    }
    (1.0 - c / w).clamp(0.0, 1.0)
}

/// Gate E8's timing checks (`misses`: the errors of `check_target` / `check_timing`). Nothing
/// missed: `Ok(None)`. Missed on an idle machine: `Err` (the gate fails). Missed on a busy machine:
/// `Ok(Some(note))`, the timing gates are skipped and the note says why. Budgets are unchanged.
pub fn timing_gate(misses: &[String], load: &MachineLoad) -> Result<Option<String>, String> {
    if misses.is_empty() {
        return Ok(None);
    }
    if !load.busy() {
        return Err(misses.join("\n"));
    }
    Ok(Some(format!(
        "E8: machine too busy (load {:.1} on {} CPUs; the timing thread was off the CPU {:.0}% of the time): the timing gates were not checked. Run scripts/evals.sh again on an idle machine. Missed: {}",
        load.load1,
        load.cpus,
        load.off_cpu * 100.0,
        misses.join("; ")
    )))
}
