//! Privacy guard: no tracked file outside `data/` may name the real person behind this tool
//! (`jobs/` is scanned too: desktop-oss-release 3.1). Tests, evals, docs and goldens use the fictional Jordan Sample profile instead.
//! The guard's list is in the git-ignored `data/` folder, so neither the script nor this test holds
//! the personal data they guard, not even as hashes.
#![cfg(unix)]

use std::path::Path;
use std::process::Command;

use regex::Regex;

fn script() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("scripts/check-personal-data.py")
}

fn run(args: &[&str]) -> (bool, String) {
    let out = Command::new("python3").arg(script()).args(args).output().expect("python3 runs the guard script");
    (out.status.success(), format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)))
}

#[test]
fn tracked_files_outside_data_hold_no_real_identifiers() {
    // Only meaningful inside a git checkout (the script lists files with `git ls-files`).
    if !Path::new(env!("CARGO_MANIFEST_DIR")).join(".git").exists() {
        return;
    }
    let (ok, out) = run(&[]);
    assert!(ok, "real personal data in tracked files (replace it with the fictional profile):\n{out}");
}

/// The guard catches a token by its hash, a token split by punctuation, and an adjacent token pair,
/// and reports only path:line, never the matched text.
#[test]
fn the_guard_flags_a_hashed_token_without_printing_it() {
    // SHA-256 of "zqxplantedtoken", a made-up token standing in for a real identifier.
    let h = "e651a877098ad2e2e9b6d7e8ba4a2b8329b80298f096adc53efde0ace00eac6d";
    let dir = tempfile::tempdir().unwrap();
    let clean = dir.path().join("clean.md");
    std::fs::write(&clean, "Jordan Sample, jordan.sample@example.com, +1 555 0100\n").unwrap();
    let dirty = dir.path().join("dirty.md");
    std::fs::write(&dirty, "line one\nContact: ZQXPlantedToken@example.com\n").unwrap();
    let glued = dir.path().join("glued.md");
    std::fs::write(&glued, "see zqxplanted-token today\n").unwrap();

    let (ok, out) = run(&["--extra-hash", h, clean.to_str().unwrap()]);
    assert!(ok, "{out}");
    let (ok, out) = run(&["--extra-hash", h, dirty.to_str().unwrap()]);
    assert!(!ok, "{out}");
    assert!(out.contains("dirty.md:2"), "{out}");
    assert!(!out.to_lowercase().contains("zqxplantedtoken"), "the hit is reported without its text: {out}");
    let (ok, out) = run(&["--extra-hash", h, glued.to_str().unwrap()]);
    assert!(!ok, "a token split by punctuation is still caught: {out}");
}

/// SHA-256 of "marbleotter", a made-up word standing in for a real identifier.
const MARBLEOTTER: &str = "865949ed5444b69805e88a8a5526f7af87ed6234c6b911e5d92cf8c751208d02";

fn flags(body: &str) -> (bool, String) {
    let dir = tempfile::tempdir().unwrap();
    let f = dir.path().join("probe.rs");
    std::fs::write(&f, body).unwrap();
    let (ok, out) = run(&["--extra-hash", MARBLEOTTER, f.to_str().unwrap()]);
    (!ok, out)
}

/// A literal escape sequence in source text (`\n`, `\t`, `\r`, `\"`, `\\`, `\u{..}`, `\u2014`, `%20`)
/// must not glue its letter onto the next word: `"Title:\nMARBLEOTTER"` is the token `marbleotter`,
/// not `nmarbleotter`.
#[test]
fn the_guard_splits_tokens_at_literal_escape_sequences() {
    for body in [
        "let s = \"Title:\\nMARBLEOTTER\";\n",
        "let s = \"a\\tmarbleotter\";\n",
        "let s = \"a\\rMarbleotter\";\n",
        "let s = \"say \\\"marbleotter\\\"\";\n",
        "let s = \"C:\\\\marbleotter\";\n",
        "let s = \"\\\\nmarbleotter\";\n",
        "let s = \"dash\\u{2014}marbleotter\";\n",
        "let s = \"dash\\u2014marbleotter\";\n",
        "let s = \"dash\\x41marbleotter\";\n",
        "https://example.com/?q=hello%20marbleotter\n",
        "https://example.com/?q=a%2Cmarbleotter%2C\n",
    ] {
        let (hit, out) = flags(body);
        assert!(hit, "escape-glued token not flagged in {body:?}: {out}");
        assert!(!out.to_lowercase().contains("marbleotter"), "hit text never printed: {out}");
    }
}

/// camelCase and snake_case identifiers split into words, so `fetchMarbleotterData` is caught.
#[test]
fn the_guard_splits_tokens_at_camel_and_snake_case_boundaries() {
    for body in [
        "fn fetchMarbleotterData() {}\n",
        "const MarbleotterPanel = 1;\n",
        "let xMARBLEOTTER = 1;\n",
        "fn fetch_marbleotter_data() {}\n",
        "const MARBLEOTTER_URL: &str = \"\";\n",
        "class HUDMarbleotterView {}\n",
    ] {
        let (hit, out) = flags(body);
        assert!(hit, "case-glued token not flagged in {body:?}: {out}");
    }
}

/// The extra splitting adds no false positives on ordinary text and on near-miss words.
#[test]
fn the_guard_does_not_flag_near_misses() {
    for body in [
        "let s = \"Title:\\nMarble otters swim\";\n",
        "fn fetchMarbleData() { otter(); }\n",
        "https://example.com/?q=marble%20cat\n",
        "let s = \"\\nmarbleotters\";\n",
    ] {
        let (hit, out) = flags(body);
        assert!(!hit, "false positive in {body:?}: {out}");
    }
}

// ------------------------------------------------------------------ --history (finish-small-leftovers)

/// A temp git repository with one commit per (path, text) step; an empty text removes the file.
fn temp_repo(steps: &[(&str, &str)]) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let git = |args: &[&str]| {
        let out = Command::new("git")
            .args(["-c", "user.name=Sample Tester", "-c", "user.email=sample.tester@example.com", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"])
            .args(args)
            .current_dir(dir.path())
            .output()
            .expect("git runs");
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    };
    git(&["init", "-q"]);
    for (i, (path, text)) in steps.iter().enumerate() {
        let f = dir.path().join(path);
        if text.is_empty() {
            std::fs::remove_file(&f).unwrap();
        } else {
            std::fs::write(&f, text).unwrap();
        }
        git(&["add", "-A"]);
        git(&["commit", "-q", "-m", &format!("step {i}")]);
    }
    dir
}

/// The guard's `--history` reads every blob reachable from any ref: a fictional token a later
/// commit removed is still found (path:line, never the text), while the tracked-files check of the
/// same repository passes. A clean history passes and says how many blobs it read.
#[test]
fn history_mode_finds_a_token_a_later_commit_removed() {
    // SHA-256 of "zqxplantedtoken", a made-up token standing in for a real identifier.
    let h = "e651a877098ad2e2e9b6d7e8ba4a2b8329b80298f096adc53efde0ace00eac6d";
    let repo = temp_repo(&[
        ("notes.md", "Jordan Sample keeps sample notes.\n"),
        ("notes.md", "Jordan Sample keeps sample notes.\nContact: ZQXPlantedToken@example.com\n"),
        ("notes.md", "Jordan Sample keeps sample notes.\n"),
        ("other.md", "A fictional second file.\n"),
    ]);
    let r = repo.path().to_str().unwrap();
    let (ok, out) = run(&["--repo", r, "--extra-hash", h]);
    assert!(ok, "the tracked files are clean now: {out}");
    let (ok, out) = run(&["--history", "--repo", r, "--extra-hash", h]);
    assert!(!ok, "the history still holds it: {out}");
    assert!(out.contains("notes.md:2"), "{out}");
    assert!(!out.to_lowercase().contains("zqxplantedtoken"), "the hit is reported without its text: {out}");

    let clean = temp_repo(&[("a.md", "Jordan Sample\n"), ("a.md", "Jordan Sample, jordan.sample@example.com\n")]);
    let (ok, out) = run(&["--history", "--repo", clean.path().to_str().unwrap(), "--extra-hash", h]);
    assert!(ok, "{out}");
    assert!(out.contains("check-personal-data: ok") && out.contains("blobs"), "{out}");
}

// ------------------------------------------------------------------ phrases and jobs/ (desktop-oss-release 3.1)

/// SHA-256 of the fictional 3-token phrase "velvet harbor lantern", standing in for a guarded phrase.
const PHRASE3: &str = "a12c7c36c8d8ad6194717c61a578ffdea721b2a1000c94ef602e83758c32f2c3";
/// SHA-256 of the fictional 2-token phrase "velvet harbor".
const PHRASE2: &str = "edb6ce1aa3e8a55e7b2c8af58abcc8fa4271e569e2cda42257708a2600cf94b4";

fn phrase_flags(hash: &str, body: &str) -> (bool, String) {
    let dir = tempfile::tempdir().unwrap();
    let f = dir.path().join("probe.rs");
    std::fs::write(&f, body).unwrap();
    let (ok, out) = run(&["--extra-phrase-hash", hash, f.to_str().unwrap()]);
    (!ok, out)
}

/// A guarded phrase is caught as a 2- or 3-token window, also when escapes and camelCase glue its
/// words together, and the report is `path:line` plus a label, never the words.
#[test]
fn the_guard_flags_a_hashed_phrase_across_escapes_and_camel_case() {
    let report = Regex::new(r"probe\.rs:\d+: [a-z ]+ \(phrase \([a-z ]+\)\)$").unwrap();
    for body in [
        "Velvet Harbor Lantern\n",
        "line one\nlet s = \"intro\\nVelvetHarbor\\tlantern done\";\n",
        "const velvetHarborLantern = 1;\n",
        "see velvet_harbor_lantern%20today\n",
    ] {
        let (hit, out) = phrase_flags(PHRASE3, body);
        assert!(hit, "3-token phrase not flagged in {body:?}: {out}");
        let lower = out.to_lowercase();
        for word in ["velvet", "harbor", "lantern"] {
            assert!(!lower.contains(word), "the report never prints the phrase: {out}");
        }
        let line = out.lines().find(|l| l.contains("probe.rs:")).unwrap_or_else(|| panic!("a path:line report: {out}"));
        assert!(report.is_match(line), "path:line and a label only: {line}");
    }
    let (hit, out) = phrase_flags(PHRASE2, "fn openVelvetHarbor() {}\n");
    assert!(hit, "2-token phrase not flagged: {out}");
}

/// Words of a phrase that are not adjacent, or split over two lines, are not a hit.
#[test]
fn the_guard_does_not_flag_phrase_near_misses() {
    for body in ["velvet old harbor lantern\n", "velvet harbor\nlantern\n", "velvet harbors lantern\n", "Velvet is soft; harbor lights.\n"] {
        let (hit, out) = phrase_flags(PHRASE3, body);
        assert!(!hit, "false positive in {body:?}: {out}");
    }
}

/// `jobs/` is scanned like any other folder (a force-added JD with a guarded token fails); only
/// `data/` is excluded, in the tracked-files check and in `--history`.
#[test]
fn the_guard_scans_jobs_and_excludes_only_data() {
    let h = "e651a877098ad2e2e9b6d7e8ba4a2b8329b80298f096adc53efde0ace00eac6d"; // "zqxplantedtoken"
    let dir = temp_repo(&[("notes.md", "Jordan Sample\n")]);
    std::fs::create_dir_all(dir.path().join("jobs")).unwrap();
    std::fs::create_dir_all(dir.path().join("data")).unwrap();
    let repo = temp_repo_add(dir, &[("data/profile.toml", "name = \"ZQXPlantedToken\"\n")]);
    let r = repo.path().to_str().unwrap();
    let (ok, out) = run(&["--repo", r, "--extra-hash", h]);
    assert!(ok, "data/ stays excluded: {out}");
    let (ok, out) = run(&["--history", "--repo", r, "--extra-hash", h]);
    assert!(ok, "data/ stays excluded from --history: {out}");

    let repo = temp_repo_add(repo, &[("jobs/role.txt", "About the team\nContact ZQXPlantedToken today\n")]);
    let r = repo.path().to_str().unwrap();
    let (ok, out) = run(&["--repo", r, "--extra-hash", h]);
    assert!(!ok, "jobs/ is scanned: {out}");
    assert!(out.contains("jobs/role.txt:2"), "{out}");
    assert!(!out.to_lowercase().contains("zqxplantedtoken"), "{out}");
    let (ok, out) = run(&["--history", "--repo", r, "--extra-hash", h]);
    assert!(!ok, "jobs/ is scanned in --history: {out}");
    assert!(out.contains("jobs/role.txt:2"), "{out}");
}

/// Adds files to an existing temp repo (force-added, like a file under an ignored folder) and commits.
fn temp_repo_add(dir: tempfile::TempDir, files: &[(&str, &str)]) -> tempfile::TempDir {
    for (path, text) in files {
        let f = dir.path().join(path);
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(&f, text).unwrap();
        let out = Command::new("git")
            .args(["-c", "user.name=Sample Tester", "-c", "user.email=sample.tester@example.com", "-c", "commit.gpgsign=false"])
            .args(["add", "-f", path])
            .current_dir(dir.path())
            .output()
            .unwrap();
        assert!(out.status.success());
    }
    let out = Command::new("git")
        .args(["-c", "user.name=Sample Tester", "-c", "user.email=sample.tester@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "add"])
        .current_dir(dir.path())
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    dir
}

/// A hash of a phone number or a name can be reversed by trying them all, so the committed script
/// holds none.
#[test]
fn the_script_itself_holds_no_hashes() {
    let text = std::fs::read_to_string(script()).unwrap();
    assert!(!Regex::new(r"[0-9a-f]{64}").unwrap().is_match(&text), "the list belongs in data/personal-data-hashes.txt");
}
