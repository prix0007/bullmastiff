//! Repository hygiene: nothing machine-local may be committed.
//!
//! A worktree shares `e2e/node_modules` through a local symlink. That symlink
//! must stay untracked (a committed one dangles on every other clone, leaks a
//! home-directory path, and collides with the real directory in the primary
//! checkout on merge), and the ignore rule must cover a symlink, not only a
//! directory.

use std::path::Path;
use std::process::Command;

fn repo_root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

fn git(args: &[&str]) -> std::process::Output {
    Command::new("git")
        .args(args)
        .current_dir(repo_root())
        .output()
        .expect("git runs")
}

fn in_git_checkout() -> bool {
    git(&["rev-parse", "--is-inside-work-tree"]).status.success()
}

#[test]
fn no_tracked_symlink_points_to_an_absolute_path() {
    if !in_git_checkout() {
        return; // packaged source without .git: nothing to check
    }
    let out = git(&["ls-files", "-s", "-z"]);
    assert!(out.status.success());
    let mut offenders = Vec::new();
    for entry in out.stdout.split(|b| *b == 0).filter(|e| !e.is_empty()) {
        let entry = String::from_utf8_lossy(entry);
        let (meta, path) = entry.split_once('\t').expect("ls-files -s format");
        let mut fields = meta.split_whitespace();
        let (mode, blob) = (fields.next().unwrap(), fields.next().unwrap());
        if mode != "120000" {
            continue;
        }
        let target = git(&["cat-file", "-p", blob]);
        let target = String::from_utf8_lossy(&target.stdout).to_string();
        if target.starts_with('/') || target.starts_with('~') {
            offenders.push(format!("{path} -> {target}"));
        }
    }
    assert!(
        offenders.is_empty(),
        "tracked symlinks to machine-local absolute paths: {offenders:?}"
    );
}

#[test]
fn e2e_node_modules_is_not_tracked() {
    if !in_git_checkout() {
        return;
    }
    let out = git(&["ls-files", "--", "e2e/node_modules"]);
    assert!(out.status.success());
    assert!(
        out.stdout.is_empty(),
        "e2e/node_modules is tracked: {}",
        String::from_utf8_lossy(&out.stdout)
    );
}

#[test]
fn gitignore_covers_e2e_node_modules_as_a_symlink() {
    if !in_git_checkout() {
        return;
    }
    // --no-index checks the rules alone. A path with no trailing slash is
    // matched as a non-directory, which is how git sees a symlink.
    for path in ["e2e/node_modules", "node_modules"] {
        let out = git(&["check-ignore", "-q", "--no-index", path]);
        assert!(
            out.status.success(),
            "{path} (as a symlink) is not ignored by .gitignore"
        );
    }
}
