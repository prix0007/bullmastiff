//! P6 T1: `resume import --dry-run <data dir>` and `store::import::dry_run`: report what the
//! first-start import would do (per source: found, imported, skipped, failed) and write nothing.
//! Fixtures under tests/fixtures/import/ are synthetic; every test copies them into its own
//! temporary directory (never data/).

use resume::store::import::{dry_run, open_data_dir, DB_FILE, REPORT_FILE};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/import")
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let dst = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &dst);
        } else {
            std::fs::copy(e.path(), dst).unwrap();
        }
    }
}

fn data_dir() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("data");
    copy_dir(&fixtures(), &dir);
    (tmp, dir)
}

/// Every file and directory under `dir` with its bytes and modification time.
fn snapshot(dir: &Path) -> BTreeMap<String, (Vec<u8>, std::time::SystemTime)> {
    fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<String, (Vec<u8>, std::time::SystemTime)>) {
        for e in std::fs::read_dir(dir).unwrap() {
            let p = e.unwrap().path();
            let rel = p.strip_prefix(root).unwrap().to_string_lossy().into_owned();
            let modified = std::fs::metadata(&p).unwrap().modified().unwrap();
            if p.is_dir() {
                out.insert(format!("{rel}/"), (vec![], modified));
                walk(root, &p, out);
            } else {
                out.insert(rel, (std::fs::read(&p).unwrap(), modified));
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, dir, &mut out);
    out
}

fn resume() -> Command {
    Command::new(env!("CARGO_BIN_EXE_resume"))
}

#[test]
fn a_dry_run_reports_every_source_and_writes_nothing() {
    let (_t, dir) = data_dir();
    let before = snapshot(&dir);
    let run = dry_run(&dir).unwrap();
    assert!(run.would_import, "{run:?}");
    assert!(run.failures.is_empty(), "{:?}", run.failures);
    let report = run.report.as_ref().expect("a report of what would be imported");
    assert!(report.types["applications"].imported > 0, "{report:?}");
    assert!(report.types["contacts"].imported > 0);
    assert_eq!(report.types["applications"].source, "tracker.json");
    assert_eq!(snapshot(&dir), before, "no file was written, changed or touched");
    assert!(!dir.join(DB_FILE).exists() && !dir.join(REPORT_FILE).exists());
}

#[test]
fn a_real_import_after_a_dry_run_imports_exactly_what_it_reported() {
    let (_t, dir) = data_dir();
    let dry = dry_run(&dir).unwrap().report.unwrap();
    let real = open_data_dir(&dir).unwrap().imported.unwrap();
    assert_eq!(dry.types, real.types);
}

#[test]
fn a_dry_run_on_an_imported_directory_says_nothing_would_be_imported() {
    let (_t, dir) = data_dir();
    drop(open_data_dir(&dir).unwrap());
    let before = snapshot(&dir);
    let run = dry_run(&dir).unwrap();
    assert!(!run.would_import);
    assert!(run.report.is_none());
    assert!(run.note.contains(DB_FILE), "{}", run.note);
    assert_eq!(snapshot(&dir), before);
}

#[test]
fn a_dry_run_on_a_directory_without_json_has_nothing_to_import() {
    let tmp = tempfile::tempdir().unwrap();
    let run = dry_run(tmp.path()).unwrap();
    assert!(!run.would_import);
    assert!(run.note.to_lowercase().contains("no json"), "{}", run.note);
    assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 0, "nothing created");
    assert!(dry_run(&tmp.path().join("missing")).is_err(), "a missing directory is an error");
}

#[test]
fn a_dry_run_reports_failures_per_file_and_still_counts_the_rest() {
    let (_t, dir) = data_dir();
    std::fs::write(dir.join("lor.json"), "{ not json").unwrap();
    let before = snapshot(&dir);
    let run = dry_run(&dir).unwrap();
    assert!(!run.would_import, "the real import would refuse to start");
    assert_eq!(run.failures.len(), 1, "{:?}", run.failures);
    assert_eq!(run.failures[0].source, "lor.json");
    assert!(run.failures[0].error.contains("lor.json"), "{}", run.failures[0].error);
    let report = run.report.unwrap();
    assert!(report.types["applications"].imported > 0, "the other sources are still counted");
    assert!(!report.types.contains_key("letters"), "the failed source has no counts");
    assert_eq!(snapshot(&dir), before);
}

#[test]
fn cli_import_dry_run_prints_the_plan_and_changes_nothing() {
    let (_t, dir) = data_dir();
    let before = snapshot(&dir);
    let out = resume().args(["import", "--dry-run"]).arg(&dir).output().unwrap();
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(out.status.success(), "{stdout}\n{}", String::from_utf8_lossy(&out.stderr));
    assert!(stdout.contains("Dry run") && stdout.contains("nothing was written"), "{stdout}");
    assert!(stdout.contains("applications") && stdout.contains("tracker.json"), "{stdout}");
    assert_eq!(snapshot(&dir), before);

    let out = resume().args(["import", "--dry-run", "--json"]).arg(&dir).output().unwrap();
    assert!(out.status.success());
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(v["would_import"], true);
    assert!(v["report"]["types"]["applications"]["imported"].as_u64().unwrap() > 0);
    assert_eq!(snapshot(&dir), before);
}

#[test]
fn cli_import_dry_run_fails_when_the_import_would() {
    let (_t, dir) = data_dir();
    std::fs::write(dir.join("tracker.json"), "[").unwrap();
    let out = resume().args(["import", "--dry-run"]).arg(&dir).output().unwrap();
    assert_eq!(out.status.code(), Some(1));
    let all = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    assert!(all.contains("tracker.json") && all.contains("nothing was written"), "{all}");
    assert!(!dir.join(DB_FILE).exists());
}

#[test]
fn cli_import_without_dry_run_imports() {
    let (_t, dir) = data_dir();
    let out = resume().arg("import").arg(&dir).output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    assert!(dir.join(DB_FILE).exists() && dir.join(REPORT_FILE).exists());
}
