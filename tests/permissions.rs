//! desktop-security-hardening 3.1 (design D2): the data folder and every file the app writes there
//! are private to the user. A fresh data folder is 0700 and its database files 0600; an older
//! install with 0755/0644 modes is tightened on start, with one log line that has a count and no
//! paths; a built PDF in `output/` is 0600.
//!
//! Every test runs on its own temporary folder with the fictional profile (Jordan Sample).
#![cfg(unix)]

use resume::app::{self, Fakes, Layout, StartOpts};
use resume::store::perms;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn mode(p: &Path) -> u32 {
    std::fs::metadata(p).unwrap_or_else(|e| panic!("{}: {e}", p.display())).permissions().mode() & 0o777
}

fn chmod(p: &Path, m: u32) {
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap();
}

fn opts() -> StartOpts {
    StartOpts { port: 0, session: false, background: false, poll_every: None, fakes: Fakes::all(), apply_factory: None }
}

const DB: &str = resume::store::import::DB_FILE;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_fresh_data_folder_is_private() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("Bullmastiff");
    let srv = app::start(Layout::standalone(&data).unwrap(), opts()).await.unwrap();
    // A write, so the WAL and SHM files exist.
    srv.store().with(|s| s.settings().set("perms.test", &serde_json::json!(1))).unwrap();
    assert_eq!(mode(&data), 0o700, "the data folder");
    for f in [DB.to_string(), format!("{DB}-wal"), format!("{DB}-shm"), "profile.toml".into()] {
        let p = data.join(&f);
        assert!(p.exists(), "{f} exists");
        assert_eq!(mode(&p), 0o600, "{f}");
    }
    assert_eq!(mode(&data.join("output")), 0o700, "output/");
    srv.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_older_install_is_tightened_on_start_and_nothing_is_deleted() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("Bullmastiff");
    // First start makes the database; then the tree is loosened as an older install had it.
    let srv = app::start(Layout::standalone(&data).unwrap(), opts()).await.unwrap();
    srv.shutdown().await;
    std::fs::create_dir_all(data.join("profile.backups")).unwrap();
    std::fs::create_dir_all(data.join("backups")).unwrap();
    std::fs::write(data.join("profile.backups/profile-1.toml"), "# Jordan Sample\n").unwrap();
    std::fs::write(data.join("backups/export-1.zip"), "zip").unwrap();
    std::fs::write(data.join("output/Jordan-Old-Resume.pdf"), "%PDF-1.5").unwrap();
    std::fs::write(data.join("account.json"), "{}").unwrap();
    for d in [&data, &data.join("profile.backups"), &data.join("backups"), &data.join("output")] {
        chmod(d, 0o755);
    }
    let files = [
        data.join(DB),
        data.join("profile.toml"),
        data.join("account.json"),
        data.join("profile.backups/profile-1.toml"),
        data.join("backups/export-1.zip"),
        data.join("output/Jordan-Old-Resume.pdf"),
    ];
    for f in &files {
        chmod(f, 0o644);
    }

    let srv = app::start(Layout::standalone(&data).unwrap(), opts()).await.unwrap();
    for d in [&data, &data.join("profile.backups"), &data.join("backups"), &data.join("output")] {
        assert_eq!(mode(d), 0o700, "{}", d.display());
    }
    for f in &files {
        assert!(f.exists(), "{} was kept", f.display());
        assert_eq!(mode(f), 0o600, "{}", f.display());
    }
    srv.shutdown().await;
}

#[test]
fn harden_counts_what_it_changed_and_logs_no_paths() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let out = data.join("output");
    std::fs::create_dir_all(&out).unwrap();
    std::fs::write(data.join(DB), "").unwrap();
    std::fs::write(data.join("profile.toml"), "").unwrap();
    std::fs::write(out.join("a.pdf"), "").unwrap();
    chmod(&data, 0o755);
    chmod(&out, 0o755);
    chmod(&data.join(DB), 0o644);
    chmod(&data.join("profile.toml"), 0o600); // already private: not counted
    chmod(&out.join("a.pdf"), 0o644);
    let n = perms::harden_permissions(&data, &out).unwrap();
    assert_eq!(n, 4, "two folders and two files were tightened");
    assert_eq!(mode(&data), 0o700);
    assert_eq!(mode(&out.join("a.pdf")), 0o600);
    // A second run has nothing to do.
    assert_eq!(perms::harden_permissions(&data, &out).unwrap(), 0);

    let line = perms::hardened_message(n);
    assert!(line.contains('4'), "{line}");
    assert!(!line.contains('/') && !line.contains(dir.path().to_str().unwrap()), "no paths: {line}");
    assert_eq!(line.lines().count(), 1);
}

#[test]
fn harden_never_follows_a_symlink_out_of_the_data_folder() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    let outside = dir.path().join("outside.txt");
    std::fs::write(&outside, "").unwrap();
    chmod(&outside, 0o644);
    std::os::unix::fs::symlink(&outside, data.join("profile.toml")).unwrap();
    perms::harden_permissions(&data, &data.join("output")).unwrap();
    assert_eq!(mode(&outside), 0o644, "a symlink's target outside the data folder is left alone");
}

#[test]
fn private_dirs_are_created_0700() {
    let dir = tempfile::tempdir().unwrap();
    let nested = dir.path().join("a/b/c");
    perms::create_private_dir_all(&nested).unwrap();
    for d in [dir.path().join("a"), dir.path().join("a/b"), nested] {
        assert_eq!(mode(&d), 0o700, "{}", d.display());
    }
}

#[test]
fn a_built_pdf_in_output_is_private() {
    let dir = tempfile::tempdir().unwrap();
    let out_dir = dir.path().join("out");
    let f = root().join("tests/fixtures");
    let out = Command::new(env!("CARGO_BIN_EXE_resume"))
        .arg("--profile")
        .arg(f.join("profile.toml"))
        .arg("--lexicon")
        .arg(f.join("lexicon.txt"))
        .args(["tailor", "--job", "Perms Co Frontend", "--jd"])
        .arg(f.join("jd-frontend.txt"))
        .arg("--out")
        .arg(&out_dir)
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    assert_eq!(mode(&out_dir), 0o700, "a new output folder");
    for ext in ["pdf", "tex", "ats.txt"] {
        let p = out_dir.join(format!("Jordan-Perms-Co-Frontend-Resume.{ext}"));
        assert_eq!(mode(&p), 0o600, "{}", p.display());
    }
}

/// Run the `resume` binary with the usual 022 umask (this test process may already have 077 from
/// an in-process start), stdin closed, the fixture profile and no network.
fn run_cli(args: &[&std::ffi::OsStr]) -> std::process::Output {
    let f = root().join("tests/fixtures");
    Command::new("/bin/sh")
        .arg("-c")
        .arg("umask 022; exec \"$0\" \"$@\"")
        .arg(env!("CARGO_BIN_EXE_resume"))
        .arg("--profile")
        .arg(f.join("profile.toml"))
        .arg("--lexicon")
        .arg(f.join("lexicon.txt"))
        .args(args)
        .env_remove("ANTHROPIC_API_KEY")
        .env("RESUME_FAKE_ASSISTANT", "1")
        .env("RESUME_FAKE_MAIL", "1")
        .env("RESUME_NO_BROWSER_FETCH", "1")
        .stdin(std::process::Stdio::null())
        .output()
        .unwrap()
}

/// An older 0755 folder with a 0644 file in it, as an install from before D2 had it.
fn loose_folder(dir: &Path) {
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(dir.join("notes.txt"), "Jordan Sample\n").unwrap();
    chmod(dir, 0o755);
    chmod(&dir.join("notes.txt"), 0o644);
}

fn assert_private_db(dir: &Path) {
    assert_eq!(mode(dir), 0o700, "the data folder");
    assert_eq!(mode(&dir.join("notes.txt")), 0o600, "an older file in the data folder");
    assert!(dir.join(DB).exists(), "{DB} was created");
    for f in [DB.to_string(), format!("{DB}-wal"), format!("{DB}-shm")] {
        let p = dir.join(&f);
        if p.exists() {
            assert_eq!(mode(&p), 0o600, "{f}");
        }
    }
}

#[test]
fn resume_import_creates_a_private_database_and_tightens_the_folder() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    loose_folder(&data);
    let out = run_cli(&["import".as_ref(), data.as_os_str()]);
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    assert_private_db(&data);
}

#[test]
fn resume_mcp_creates_a_private_database_and_private_workspace_copies() {
    let dir = tempfile::tempdir().unwrap();
    let ws = dir.path().join("ws");
    loose_folder(&ws);
    // stdin is closed, so the server sets up its store and exits.
    let out = run_cli(&["mcp".as_ref(), "--workspace".as_ref(), ws.as_os_str()]);
    assert!(ws.join(DB).exists(), "mcp opened its store: {}", String::from_utf8_lossy(&out.stderr));
    assert_private_db(&ws);
    for f in ["profile.toml", "lexicon.txt"] {
        assert_eq!(mode(&ws.join(f)), 0o600, "the workspace copy of {f}");
    }
    assert_eq!(mode(&ws.join("output")), 0o700, "output/");
}
