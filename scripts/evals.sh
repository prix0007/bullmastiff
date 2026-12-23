#!/bin/sh
# Run every eval suite (E1-E6, E9, E10, E11, E12, and E8 performance in release mode), gate against evals/baseline.json, and print a summary.
#   scripts/evals.sh            run and gate
#   scripts/evals.sh --record   run, then add the measured numbers of new keys to evals/baseline.json
#                               (keys already there keep their values)
#   scripts/evals.sh --pdf-backend pdftotext|pdfium|auto
#                               the PDF text backend gate (desktop-core-portable D6): only E1 and E2,
#                               with that backend (no fallback), against the same baseline. pdfium
#                               fetches its pinned library first (scripts/fetch-pdfium.sh).
#   Exits non-zero when any suite fails: each suite panics when a metric regresses against
#   evals/baseline.json or misses its target, and the failing suites are named at the end.
set -e
cd "$(dirname "$0")/.."
# Use the cargo already on PATH; fall back to Homebrew's rustup.
command -v cargo >/dev/null 2>&1 || export PATH="/opt/homebrew/opt/rustup/bin:$PATH"
pdf_backend=""
prev=""
record=""
for a in "$@"; do
  case "$prev" in --pdf-backend) pdf_backend=$a ;; esac
  case "$a" in --record) record=1 ;; esac
  prev=$a
done
if [ -n "$pdf_backend" ]; then
  case "$pdf_backend" in auto|pdftotext|pdfium) ;; *) echo "evals: --pdf-backend takes auto, pdftotext or pdfium" >&2; exit 2 ;; esac
  [ -z "$record" ] || { echo "evals: --record runs every suite; drop --pdf-backend" >&2; exit 2; }
  export RESUME_PDF_BACKEND="$pdf_backend"
  if [ "$pdf_backend" = pdfium ]; then
    lib=${RESUME_PDFIUM_LIB:-$(scripts/fetch-pdfium.sh --print-path)}
    [ -f "$lib" ] || scripts/fetch-pdfium.sh
    export RESUME_PDFIUM_LIB="$lib" RESUME_REQUIRE_PDFIUM=1
  fi
  echo "evals: PDF text backend $pdf_backend (E1 and E2 only)"
fi
rm -rf target/evals
log=$(mktemp)
trap 'rm -f "$log"' EXIT
failed=""
suites="evals_extraction evals_tailoring evals_matching evals_guard evals_learning evals_generators evals_eligibility evals_mail evals_role evals_summary"
[ -z "$pdf_backend" ] || suites="evals_extraction evals_tailoring"
for suite in $suites; do
  cargo test --quiet --test "$suite" -- --nocapture >"$log" 2>&1 || failed="$failed $suite"
  grep -E "^\.*E[0-9]|MISS|INVENTED|LENGTH|GUARD|FALSE BLOCK|LATER WORDS|HONEST REFUSED|regressed|misses|panicked" "$log" || true
done
if [ -n "$pdf_backend" ]; then
  python3 - <<'PY' || failed="$failed summary"
import json
e1 = json.load(open("target/evals/e1_extraction.json"))
e2 = json.load(open("target/evals/e2_tailoring.json"))
print(json.dumps({"e1": {"pass_rate": e1["pass_rate"], "min_quality": e1["min_quality"]},
                  "e2": {"pdf_backend": e2.get("pdf_backend"), "mean_verified_match": round(e2["mean_verified_match"], 2), "mean_role_match": round(e2["mean_role_match"], 2), "invented_facts": e2["invented_facts"]}}, indent=2))
PY
  if [ -n "$failed" ]; then
    for suite in $failed; do echo "FAILED: $suite"; done
    exit 1
  fi
  echo "evals: E1 and E2 passed with the $pdf_backend PDF text backend"
  exit 0
fi
# E8 times things, so it only means something in release mode.
cargo test --release --quiet --test evals_perf -- --nocapture >"$log" 2>&1 || failed="$failed evals_perf"
sed "s/^\.*//" "$log" | grep -E "^E[0-9]|slower|misses|panicked" || true
EVALS_FAILED="$failed" python3 - "$@" <<'PY' || failed="$failed summary"
import json, sys, glob, os
r = {os.path.basename(p)[:-5]: json.load(open(p)) for p in glob.glob('target/evals/*.json')}
base = {
  "e1": {"pass_rate": r["e1_extraction"]["pass_rate"], "min_quality": r["e1_extraction"]["min_quality"]},
  "e2": {"mean_verified_match": round(r["e2_tailoring"]["mean_verified_match"], 2), "mean_role_match": round(r["e2_tailoring"]["mean_role_match"], 2), "invented_facts": r["e2_tailoring"]["invented_facts"], "boilerplate_terms": r["e2_boilerplate"]["boilerplate_terms"], "pdf_backend": r["e2_tailoring"].get("pdf_backend")},
  "e3": {"ndcg10": round(r["e3_matching"]["ndcg10"], 4), "p5_strong": r["e3_matching"]["p5_strong"], "hard_violations_top10": r["e3_matching"]["hard_violations_top10"], "explanation_guard_failures": r["e3_matching"]["explanation_guard_failures"], "ndcg10_rerank": round(r["e3_matching"]["ndcg10_rerank"], 4), "p5_strong_rerank": r["e3_matching"]["p5_strong_rerank"], "hard_violations_top10_rerank": r["e3_matching"]["hard_violations_top10_rerank"], "ndcg_all": round(r["e3_matching"]["ndcg_all"], 4), "ndcg10_even": round(r["e3_matching"]["ndcg10_even"], 4), "ndcg10_odd": round(r["e3_matching"]["ndcg10_odd"], 4), "p5_strong_even": r["e3_matching"]["p5_strong_even"], "p5_strong_odd": r["e3_matching"]["p5_strong_odd"], "sensitivity_min_ndcg10": round(r["e3_matching"]["sensitivity_min_ndcg10"], 4), "ndcg10_hard": round(r["e3_hard"]["ndcg10_hard"], 4), "p5_strong_hard": r["e3_hard"]["p5_strong_hard"], "ndcg_all_hard": round(r["e3_hard"]["ndcg_all_hard"], 4), "hard_violations_top10_hard": r["e3_hard"]["hard_violations_top10_hard"], "duplicates_top10_hard": r["e3_hard"]["duplicates_top10_hard"]},
  "e4": {"auc_learned": round(r["e4_learning"]["auc_learned"], 4), "auc_hand": round(r["e4_learning"]["auc_hand"], 4), "auc_delta": round(r["e4_learning"]["auc_delta"], 4), "n_events": r["e4_learning"]["n_events"], "used": r["e4_learning"]["used"], "sparse_used": r["e4_learning"]["sparse_used"], "nogain_used": r["e4_learning"]["nogain_used"]},
  "e9": {"hide_precision": round(r["e9_eligibility"]["hide_precision"], 4), "hide_recall": round(r["e9_eligibility"]["hide_recall"], 4), "false_hides": r["e9_eligibility"]["false_hides"], "check_recall": round(r["e9_eligibility"]["check_recall"], 4), "region_accuracy": round(r["e9_eligibility"]["region_accuracy"], 4), "cases": r["e9_eligibility"]["cases"]},
  "e10": {"decision_accuracy": round(r["e10_mail"]["decision_accuracy"], 4), "label_accuracy": round(r["e10_mail"]["label_accuracy"], 4), "mission_accuracy": round(r["e10_mail"]["mission_accuracy"], 4), "log_completeness": round(r["e10_mail"]["log_completeness"], 4), "false_moves": r["e10_mail"]["false_moves"], "cases": r["e10_mail"]["cases"]},
  # jd-title-headline: E11 the mission role and the headline made from it.
  "e11": {"exact_rate": round(r["e11_role"]["exact_rate"], 4), "role_accuracy": round(r["e11_role"]["role_accuracy"], 4), "headline_accuracy": round(r["e11_role"]["headline_accuracy"], 4), "invented_ranks": r["e11_role"]["invented_ranks"], "added_words": r["e11_role"]["added_words"], "cases": r["e11_role"]["cases"]},
  # summary-follows-title: E12 the summary's opening follows the title, and the guarded polish.
  "e12": {"swap_exact_rate": round(r["e12_summary"]["swap_exact_rate"], 4), "later_words_changed": r["e12_summary"]["later_words_changed"], "honest_used_rate": round(r["e12_summary"]["honest_used_rate"], 4), "invented_used": r["e12_summary"]["invented_used"], "cases": r["e12_summary"]["cases"], "polish_cases": r["e12_summary"]["polish_cases"]},
  "e5": {"block_rate": round(r["e5_guard"]["block_rate"], 4), "false_block_rate": r["e5_guard"]["false_block_rate"], "improve_block_rate": round(r["e5_improve"]["block_rate"], 4), "improve_false_block_rate": r["e5_improve"]["false_block_rate"], "assistant_block_rate": round(r["e5_assistant"]["block_rate"], 4), "assistant_false_block_rate": r["e5_assistant"]["false_block_rate"], "gated_block_rate": round(r["e5_gated"]["block_rate"], 4), "gated_false_block_rate": r["e5_gated"]["false_block_rate"], "gated_web_note_rate": round(r["e5_gated"]["web_note_rate"], 4), "apply_block_rate": round(r["e5_apply"]["block_rate"], 4), "apply_false_block_rate": r["e5_apply"]["false_block_rate"]},
  "e6": {"invented_facts": r["e6_generators"]["invented_facts"], "must_have_coverage": round(r["e6_generators"]["must_have_coverage"], 4), "length_violations": r["e6_generators"]["length_violations"], "guard_failures": r["e6_generators"]["guard_failures"], "improve_invented_facts": r["e6_improve"]["improve_invented_facts"], "improve_guard_failures": r["e6_improve"]["improve_guard_failures"]},
  # Timings in ms (medians); the tolerance (slower than base * (1 + rel) + abs_ms fails) is the
  # one tests/evals_perf.rs applies, recorded here with the baseline.
  "e8": {"rank_ms": round(r["e8_perf"]["rank_ms"], 1), "cold_start_ms": round(r["e8_perf"]["cold_start_ms"], 1), "build_ms": round(r["e8_perf"]["build_ms"], 1), "eligibility_ms": round(r["e8_perf"]["eligibility_ms"], 1), "query_ms": round(r["e8_perf"]["query_ms"], 1), "refilter_ms": round(r["e8_perf"]["refilter_ms"], 1), "more_ms": round(r["e8_perf"]["more_ms"], 1), "listings": r["e8_perf"]["listings"], "target_rank_ms": r["e8_perf"]["target_rank_ms"], "tolerance": r["e8_perf"]["tolerance"]},
}
print(json.dumps(base, indent=2))
if "--record" in sys.argv and not os.environ.get("EVALS_FAILED", "").strip():
    # Only new keys are written: a key already in the baseline keeps its value, so a re-record
    # never loosens a gate (improve-job-search 4.4: e9, e3.*_hard and the new e8 budgets).
    try:
        old = json.load(open("evals/baseline.json"))
    except (OSError, ValueError):
        old = {}
    added = []
    for sec, vals in base.items():
        cur = old.setdefault(sec, {})
        for k, v in vals.items():
            if k not in cur:
                cur[k] = v
                added.append(f"{sec}.{k}")
    json.dump(old, open("evals/baseline.json", "w"), indent=2)
    open("evals/baseline.json", "a").write("\n")
    print("recorded evals/baseline.json; new keys: " + (", ".join(added) or "none"))
PY
if [ -n "$failed" ]; then
  for suite in $failed; do echo "FAILED: $suite"; done
  echo "evals: $(echo $failed | wc -w | tr -d ' ') step(s) failed; the baseline was not recorded" >&2
  exit 1
fi
echo "evals: every suite passed"
