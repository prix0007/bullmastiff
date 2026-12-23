//! desktop-shell-macos 7.1 (design D6): the bundled tectonic is looked up first, and
//! `scripts/fetch-sidecars.sh` refuses a download whose SHA-256 is not the pinned one. Plus 8.2's
//! script check: `scripts/desktop-sums.sh` writes a `SHA256SUMS` that covers every artifact.
//!
//! The script tests feed local `file://` archives (no network); the lookup tests use temp dirs.

use resume::core::tools::{self, Tool};
use std::path::{Path, PathBuf};
use std::process::Command;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn executable(path: &Path, body: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, body).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
}

#[test]
fn tectonic_prefers_the_sidecar_beside_the_app() {
    let dir = tempfile::tempdir().unwrap();
    let macos = dir.path().join("Bullmastiff.app/Contents/MacOS");
    let path_dir = dir.path().join("bin");
    executable(&macos.join("tectonic"), "#!/bin/sh\n");
    executable(&path_dir.join("tectonic"), "#!/bin/sh\n");
    let path = std::env::join_paths([&path_dir]).unwrap();
    assert_eq!(tools::resolve_in(Tool::Tectonic, Some(&macos), Some(&path), &[]), Some(macos.join("tectonic")));
    // No sidecar: the PATH one.
    std::fs::remove_file(macos.join("tectonic")).unwrap();
    assert_eq!(tools::resolve_in(Tool::Tectonic, Some(&macos), Some(&path), &[]), Some(path_dir.join("tectonic")));
}

#[test]
fn a_non_executable_file_is_not_a_tool() {
    let dir = tempfile::tempdir().unwrap();
    let macos = dir.path().join("MacOS");
    std::fs::create_dir_all(&macos).unwrap();
    std::fs::write(macos.join("tectonic"), "not a program").unwrap();
    let empty = std::env::join_paths([dir.path().join("nowhere")]).unwrap();
    assert_eq!(tools::resolve_in(Tool::Tectonic, Some(&macos), Some(&empty), &[]), None);
}

#[test]
fn pdftotext_is_never_taken_from_the_bundle_but_found_in_well_known_dirs() {
    // poppler is GPL and is not bundled (TODO(desktop-core-portable): the PdfText backend).
    let dir = tempfile::tempdir().unwrap();
    let macos = dir.path().join("MacOS");
    let brew = dir.path().join("homebrew/bin");
    executable(&macos.join("pdftotext"), "#!/bin/sh\n");
    let empty = std::env::join_paths([dir.path().join("nowhere")]).unwrap();
    assert_eq!(tools::resolve_in(Tool::Pdftotext, Some(&macos), Some(&empty), &[]), None);
    // An app launched from Finder has a bare PATH: Homebrew's folder is still searched.
    executable(&brew.join("pdftotext"), "#!/bin/sh\n");
    assert_eq!(tools::resolve_in(Tool::Pdftotext, Some(&macos), Some(&empty), std::slice::from_ref(&brew)), Some(brew.join("pdftotext")));
}

#[test]
fn a_missing_pdftotext_gets_a_friendly_message() {
    let msg = resume::engine::PDFTOTEXT_MISSING;
    // desktop-core-portable D6: no install command; the import offers DOCX or TXT.
    assert!(msg.contains("PDF reading isn't available") && !msg.contains("brew"), "{msg}");
    assert!(msg.contains("The PDF was built but not checked"), "{msg}");
}

#[test]
fn bundled_tools_are_tectonic_only() {
    assert!(Tool::Tectonic.bundled());
    assert!(!Tool::Pdftotext.bundled(), "poppler (GPL) is never bundled");
}

// ------------------------------------------------------------------ fetch-sidecars.sh

struct Fixture {
    dir: tempfile::TempDir,
    archive: PathBuf,
    sha: String,
}

/// A tar.gz holding one `tectonic` script, and its SHA-256.
fn archive() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("src");
    executable(&src.join("tectonic"), "#!/bin/sh\necho 'Tectonic 0.0.0-test'\n");
    let archive = dir.path().join("tectonic-test.tar.gz");
    let st = Command::new("tar").arg("-czf").arg(&archive).arg("-C").arg(&src).arg("tectonic").status().unwrap();
    assert!(st.success());
    let out = Command::new("shasum").args(["-a", "256"]).arg(&archive).output().unwrap();
    let sha = String::from_utf8_lossy(&out.stdout).split_whitespace().next().unwrap().to_string();
    Fixture { dir, archive, sha }
}

fn lock_file(f: &Fixture, sha: &str) -> PathBuf {
    let lock = f.dir.path().join("sidecars.lock");
    std::fs::write(
        &lock,
        format!("# name version target url sha256\ntectonic 0.0.0 aarch64-apple-darwin file://{} {sha}\n", f.archive.display()),
    )
    .unwrap();
    lock
}

fn fetch(lock: &Path, out: &Path) -> std::process::Output {
    Command::new("sh")
        .arg(root().join("scripts/fetch-sidecars.sh"))
        .arg("--lock")
        .arg(lock)
        .arg("--out")
        .arg(out)
        .args(["--target", "aarch64-apple-darwin"])
        .env("SIDECARS_ALLOW_FILE_URLS", "1")
        .output()
        .unwrap()
}

#[test]
fn fetch_sidecars_installs_a_verified_binary() {
    let f = archive();
    let out = f.dir.path().join("binaries");
    let lock = lock_file(&f, &f.sha);
    let o = fetch(&lock, &out);
    assert!(o.status.success(), "{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));
    let bin = out.join("tectonic-aarch64-apple-darwin");
    assert!(bin.is_file(), "the sidecar is named for Tauri's externalBin");
    let run = Command::new(&bin).output().unwrap();
    assert!(String::from_utf8_lossy(&run.stdout).contains("Tectonic 0.0.0-test"));
}

#[test]
fn fetch_sidecars_refuses_a_tampered_download() {
    let f = archive();
    let out = f.dir.path().join("binaries");
    let lock = lock_file(&f, &f.sha);
    // The archive changes after its checksum was pinned.
    let mut bytes = std::fs::read(&f.archive).unwrap();
    bytes.extend_from_slice(b"tampered");
    std::fs::write(&f.archive, bytes).unwrap();
    let o = fetch(&lock, &out);
    let err = String::from_utf8_lossy(&o.stderr);
    assert!(!o.status.success(), "a tampered archive must fail");
    assert!(err.contains("checksum mismatch"), "{err}");
    assert!(!out.join("tectonic-aarch64-apple-darwin").exists(), "nothing is installed");
}

#[test]
fn fetch_sidecars_refuses_plain_http_and_file_urls_by_default() {
    let f = archive();
    let lock = lock_file(&f, &f.sha);
    let o = Command::new("sh")
        .arg(root().join("scripts/fetch-sidecars.sh"))
        .arg("--lock")
        .arg(&lock)
        .arg("--out")
        .arg(f.dir.path().join("binaries"))
        .args(["--target", "aarch64-apple-darwin"])
        .env_remove("SIDECARS_ALLOW_FILE_URLS")
        .output()
        .unwrap();
    assert!(!o.status.success());
    assert!(String::from_utf8_lossy(&o.stderr).contains("https"), "{}", String::from_utf8_lossy(&o.stderr));
}

#[test]
fn the_real_lock_pins_both_macos_architectures_over_https() {
    let lock = std::fs::read_to_string(root().join("desktop/sidecars.lock")).unwrap();
    for target in ["aarch64-apple-darwin", "x86_64-apple-darwin"] {
        let line = lock.lines().find(|l| !l.starts_with('#') && l.contains(target)).unwrap_or_else(|| panic!("no {target} line"));
        let cols: Vec<&str> = line.split_whitespace().collect();
        assert_eq!(cols.len(), 5, "{line}");
        assert_eq!(cols[0], "tectonic");
        assert!(cols[3].starts_with("https://github.com/tectonic-typesetting/"), "{line}");
        assert!(cols[4].len() == 64 && cols[4].chars().all(|c| c.is_ascii_hexdigit()), "{line}");
    }
    let entries: String = lock.lines().filter(|l| !l.starts_with('#')).collect::<Vec<_>>().join("\n").to_lowercase();
    assert!(!entries.contains("poppler") && !entries.contains("pdftotext"), "poppler (GPL) is never bundled");
}

// ------------------------------------------------------------------ fetch-pdfium.sh (desktop-core-portable D6)

/// A .tgz laid out like pdfium-binaries' (`lib/libpdfium.dylib`, `LICENSE`), and its SHA-256.
fn pdfium_archive() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("src");
    std::fs::create_dir_all(src.join("lib")).unwrap();
    std::fs::write(src.join("lib/libpdfium.dylib"), b"not really a library").unwrap();
    std::fs::write(src.join("LICENSE"), b"BSD-3-Clause test notice").unwrap();
    let archive = dir.path().join("pdfium-test.tgz");
    let st = Command::new("tar").arg("-czf").arg(&archive).arg("-C").arg(&src).args(["lib", "LICENSE"]).status().unwrap();
    assert!(st.success());
    let out = Command::new("shasum").args(["-a", "256"]).arg(&archive).output().unwrap();
    let sha = String::from_utf8_lossy(&out.stdout).split_whitespace().next().unwrap().to_string();
    Fixture { dir, archive, sha }
}

fn fetch_pdfium(f: &Fixture, sha: &str) -> (std::process::Output, PathBuf) {
    let lock = f.dir.path().join("pdfium.lock");
    std::fs::write(&lock, format!("# name version target url sha256\nlibpdfium test aarch64-apple-darwin file://{} {sha}\n", f.archive.display())).unwrap();
    let out = f.dir.path().join("pdfium");
    let o = Command::new("sh")
        .arg(root().join("scripts/fetch-pdfium.sh"))
        .arg("--lock")
        .arg(&lock)
        .arg("--out")
        .arg(&out)
        .args(["--target", "aarch64-apple-darwin"])
        .env("SIDECARS_ALLOW_FILE_URLS", "1")
        .output()
        .unwrap();
    (o, out)
}

#[test]
fn fetch_pdfium_installs_a_verified_library_with_its_license() {
    let f = pdfium_archive();
    let (o, out) = fetch_pdfium(&f, &f.sha);
    assert!(o.status.success(), "{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));
    let dir = out.join("aarch64-apple-darwin");
    assert_eq!(std::fs::read(dir.join("libpdfium.dylib")).unwrap(), b"not really a library");
    assert!(dir.join("LICENSE").is_file(), "the notice travels with the library");
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(std::fs::metadata(dir.join("libpdfium.dylib")).unwrap().permissions().mode() & 0o022, 0, "only the owner can replace it");
}

#[test]
fn fetch_pdfium_refuses_a_tampered_download() {
    let f = pdfium_archive();
    let wrong = "0".repeat(64);
    let (o, out) = fetch_pdfium(&f, &wrong);
    assert!(!o.status.success());
    assert!(String::from_utf8_lossy(&o.stderr).contains("checksum mismatch"), "{}", String::from_utf8_lossy(&o.stderr));
    assert!(!out.join("aarch64-apple-darwin").exists(), "nothing is installed");
}

#[test]
fn the_pdfium_lock_pins_each_target_over_https_and_matches_the_crate_feature() {
    let lock = std::fs::read_to_string(root().join("desktop/pdfium.lock")).unwrap();
    let cargo = std::fs::read_to_string(root().join("Cargo.toml")).unwrap();
    for target in ["aarch64-apple-darwin", "x86_64-apple-darwin"] {
        let line = lock.lines().find(|l| !l.starts_with('#') && l.contains(target)).unwrap_or_else(|| panic!("no {target} line"));
        let cols: Vec<&str> = line.split_whitespace().collect();
        assert_eq!(cols.len(), 5, "{line}");
        assert_eq!(cols[0], "libpdfium");
        assert!(cols[3].starts_with("https://github.com/bblanchon/pdfium-binaries/releases/download/"), "{line}");
        assert!(cols[4].len() == 64 && cols[4].chars().all(|c| c.is_ascii_hexdigit()), "{line}");
        let build = cols[1].strip_prefix("chromium/").unwrap_or_else(|| panic!("{line}"));
        assert!(cargo.contains(&format!("pdfium_{build}")), "pdfium-render's API feature matches the pinned library ({build})");
    }
    // The library is fetched, never committed.
    let ignored = std::fs::read_to_string(root().join(".gitignore")).unwrap();
    assert!(ignored.lines().any(|l| l.trim() == "/desktop/binaries/"), "desktop/binaries/ is git-ignored");
}

// ------------------------------------------------------------------ desktop-sums.sh (8.2)

#[test]
fn sha256sums_covers_every_artifact() {
    let dir = tempfile::tempdir().unwrap();
    let dist = dir.path();
    for (name, body) in [("Bullmastiff_0.1.0_aarch64.dmg", "dmg"), ("Bullmastiff.app.tar.gz", "tgz"), ("Bullmastiff.app.tar.gz.sig", "sig"), ("latest.json", "{}")] {
        std::fs::write(dist.join(name), body).unwrap();
    }
    let o = Command::new("sh").arg(root().join("scripts/desktop-sums.sh")).arg(dist).output().unwrap();
    assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
    let sums = std::fs::read_to_string(dist.join("SHA256SUMS")).unwrap();
    let listed: Vec<&str> = sums.lines().map(|l| l.split_whitespace().nth(1).unwrap().trim_start_matches('*')).collect();
    let mut files: Vec<String> = std::fs::read_dir(dist).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).filter(|n| n != "SHA256SUMS").collect();
    files.sort();
    let mut listed_sorted: Vec<String> = listed.iter().map(|s| s.to_string()).collect();
    listed_sorted.sort();
    assert_eq!(listed_sorted, files, "every artifact, and only artifacts");
    // And it verifies.
    let check = Command::new("shasum").args(["-a", "256", "-c", "SHA256SUMS"]).current_dir(dist).output().unwrap();
    assert!(check.status.success(), "{}", String::from_utf8_lossy(&check.stdout));
}
