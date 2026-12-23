//! desktop-oss-release section 6: the license, NOTICE, one version across the manifests, the
//! changelog, the third-party notices (current, complete, and served at `/licenses`) and the
//! About details the Settings card shows.
//!
//! To change the license, change
//! `LICENSE_SPDX`, the LICENSE and NOTICE files and the manifests together.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::server::{router, AppConfig, AppState};
use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::Arc;
use tower::ServiceExt;

const LICENSE_SPDX: &str = "Apache-2.0";

fn root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

fn read(rel: &str) -> String {
    fs::read_to_string(root().join(rel)).unwrap_or_else(|e| panic!("{rel} must exist: {e}"))
}

fn cargo_field(rel: &str, key: &str) -> String {
    let doc: toml::Value = toml::from_str(&read(rel)).unwrap();
    doc["package"][key].as_str().unwrap_or_else(|| panic!("{rel} has package.{key}")).to_string()
}

fn json_field(rel: &str, key: &str) -> String {
    let doc: serde_json::Value = serde_json::from_str(&read(rel)).unwrap();
    doc[key].as_str().unwrap_or_else(|| panic!("{rel} has {key}")).to_string()
}

#[test]
fn license_and_notice_exist_and_every_manifest_names_the_license() {
    let license = read("LICENSE");
    assert!(license.contains("Apache License") && license.contains("Version 2.0, January 2004"), "LICENSE is the Apache-2.0 text");
    assert!(license.contains("END OF TERMS AND CONDITIONS"), "the full text, not a stub");
    let notice = read("NOTICE");
    assert!(notice.contains("Bullmastiff") && notice.contains("The Bullmastiff contributors"), "{notice}");
    assert_eq!(cargo_field("Cargo.toml", "license"), LICENSE_SPDX);
    assert_eq!(cargo_field("desktop/Cargo.toml", "license"), LICENSE_SPDX);
    assert_eq!(json_field("frontend/package.json", "license"), LICENSE_SPDX);
}

#[test]
fn cargo_toml_is_the_one_version_and_the_others_match() {
    let v = cargo_field("Cargo.toml", "version");
    assert_eq!(cargo_field("desktop/Cargo.toml", "version"), v, "desktop/Cargo.toml");
    assert_eq!(json_field("frontend/package.json", "version"), v, "frontend/package.json");
    assert_eq!(json_field("desktop/tauri.conf.json", "version"), v, "desktop/tauri.conf.json");
    assert_eq!(v, env!("CARGO_PKG_VERSION"));
}

#[test]
fn the_changelog_has_an_entry_for_the_current_version() {
    let log = read("CHANGELOG.md");
    assert!(log.contains("Keep a Changelog"), "Keep a Changelog form");
    assert!(log.contains(&format!("## [{}]", env!("CARGO_PKG_VERSION"))), "an entry for {}", env!("CARGO_PKG_VERSION"));
    for section in ["### Added", "### Security", "### Known limitations"] {
        assert!(log.contains(section), "CHANGELOG.md has {section}");
    }
}

/// The notices cover the Rust crates (from `cargo about`), the shipped frontend packages with full
/// texts, the bundled tectonic, the TeX bundle's licenses, the PDF text tool and the MIT notice of
/// the resume template that `templates/preamble.tex` (compiled into the binary) derives from.
#[test]
fn the_notices_cover_rust_frontend_and_bundled_tools() {
    let n = read("THIRD_PARTY_NOTICES.md");
    for needle in [
        "axum",
        "rusqlite",
        "serde_json",
        "lit-html",
        "@shoelace-style/shoelace",
        "Motion",
        "Tectonic",
        "LaTeX Project Public License",
        "GUST Font License",
        "pdftotext",
        "Jake Gutierrez",
        "sb2nov",
        "Permission is hereby granted, free of charge",
        "Redistribution and use in source and binary forms",
    ] {
        assert!(n.contains(needle), "THIRD_PARTY_NOTICES.md covers {needle}");
    }
    assert!(headings_outside_fences(&n, "## ") >= 4, "one heading per part");
    assert!(headings_outside_fences(&n, "### ") >= 10, "one heading per license text");
    let frontend = read("frontend/LICENSES.md");
    assert!(frontend.contains("Permission is hereby granted, free of charge"), "frontend/LICENSES.md has full texts");
}

/// Lines starting with `prefix` that are headings, not text inside a fenced license block.
fn headings_outside_fences(md: &str, prefix: &str) -> usize {
    let mut fenced = false;
    let mut n = 0;
    for line in md.lines() {
        if line.starts_with("```") || line.starts_with("~~~~") {
            fenced = !fenced;
        } else if !fenced && line.starts_with(prefix) {
            n += 1;
        }
    }
    n
}

fn notices(args: &[&str]) -> (bool, String) {
    let out = Command::new("bash").arg(root().join("scripts/notices.sh")).args(args).current_dir(root()).output().expect("bash runs");
    (out.status.success(), format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)))
}

/// `scripts/notices.sh --check` (the CI job) fails when the file differs from a fresh run. The Rust
/// part is given as a file here, so the test needs no `cargo about`.
#[test]
fn the_notices_check_fails_when_the_file_is_stale() {
    let dir = tempfile::tempdir().unwrap();
    let rust = dir.path().join("rust.md");
    fs::write(&rust, "## MIT License\n\n- sample-crate 1.0.0\n\n```\nMIT text\n```\n").unwrap();
    let out = dir.path().join("NOTICES.md");
    let (ok, log) = notices(&["--rust-part", rust.to_str().unwrap(), "--out", out.to_str().unwrap()]);
    assert!(ok, "{log}");
    let fresh = fs::read_to_string(&out).unwrap();
    assert!(fresh.contains("sample-crate 1.0.0") && fresh.contains("Tectonic"), "{fresh}");
    assert!(fresh.contains("## Resume template") && fresh.contains("Jake Gutierrez"), "the template's MIT notice ships: {fresh}");
    let (ok, log) = notices(&["--check", "--rust-part", rust.to_str().unwrap(), "--out", out.to_str().unwrap()]);
    assert!(ok, "a fresh file passes: {log}");
    fs::write(&out, fresh.replace("sample-crate 1.0.0", "sample-crate 0.9.0")).unwrap();
    let (ok, log) = notices(&["--check", "--rust-part", rust.to_str().unwrap(), "--out", out.to_str().unwrap()]);
    assert!(!ok, "a stale file fails: {log}");
    assert!(log.contains("stale"), "{log}");
}

// ------------------------------------------------------------------ /licenses and /api/about

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
}

fn workspace() -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let builder: resume::server::Builder = Arc::new(|_: &str, _: &resume::engine::TailorOpts, _: &mut dyn FnMut(String)| anyhow::bail!("no builds here"));
    let analyzer: resume::server::Analyzer = Arc::new(|_: &str| anyhow::bail!("no analysis here"));
    let fetcher: resume::server::Fetcher = Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("no fetches here"));
    let cfg = AppConfig {
        store: resume::store::import::open_data_dir(&root.join("data")).unwrap().store,
        jobs_dir: root.join("jobs"),
        out_dir: root.join("output"),
        builder,
        analyzer,
        fetcher,
    };
    Ws { _dir: dir, app: router(AppState::new(cfg).unwrap()) }
}

async fn get(app: &Router, uri: &str) -> (StatusCode, axum::http::HeaderMap, String) {
    let req = Request::builder().method(Method::GET).uri(uri).header(header::HOST, "127.0.0.1:9240").body(Body::empty()).unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let bytes = res.into_body().collect().await.unwrap().to_bytes().to_vec();
    (status, headers, String::from_utf8(bytes).unwrap())
}

/// `/licenses` is the notices file as a readable page: a skip link, the notices in `<main>`, one
/// heading per license group, license texts in `<pre>`, a local stylesheet and the strict CSP.
#[tokio::test]
async fn licenses_serves_the_third_party_notices() {
    let ws = workspace();
    let (s, h, body) = get(&ws.app, "/licenses").await;
    assert_eq!(s, StatusCode::OK);
    assert!(h[header::CONTENT_TYPE].to_str().unwrap().starts_with("text/html"));
    let csp = h[header::CONTENT_SECURITY_POLICY].to_str().unwrap();
    assert!(csp.contains("script-src 'none'") || csp.contains("default-src 'self'"), "{csp}");
    assert!(!csp.contains("unsafe-inline"), "{csp}");
    assert!(body.contains("<html lang=\"en\">") && body.contains("<title>"), "a complete page");
    assert!(body.contains("href=\"#notices\"") && body.contains("Skip to the notices"), "a skip link");
    assert!(body.contains("<main id=\"notices\""), "the skip link's target");
    assert!(body.contains("<link rel=\"stylesheet\" href=\"/licenses.css\">"), "a local stylesheet, no inline style");
    let notices = read("THIRD_PARTY_NOTICES.md");
    let groups = headings_outside_fences(&notices, "## ");
    assert_eq!(body.matches("<h2").count(), groups, "one heading per license group");
    assert_eq!(body.matches("<h3").count(), headings_outside_fences(&notices, "### "), "one heading per license text");
    assert!(body.contains("<pre>"), "license texts are preformatted");
    assert!(!body.contains("<pre tabindex") && !body.contains("aria-label=\"License text\""), "no tab stop per license block");
    for needle in ["axum", "Tectonic", "GUST Font License"] {
        assert!(body.contains(needle), "/licenses shows {needle}");
    }
    assert!(!body.contains("<script"), "no script on the page");

    let (s, h, css) = get(&ws.app, "/licenses.css").await;
    assert_eq!(s, StatusCode::OK);
    assert!(h[header::CONTENT_TYPE].to_str().unwrap().starts_with("text/css"));
    assert!(css.contains("white-space: pre-wrap"), "monospace license text wraps");
    assert!(css.contains("prefers-color-scheme: dark"), "follows the system theme");

    let (s, h, md) = get(&ws.app, "/licenses.md").await;
    assert_eq!(s, StatusCode::OK);
    assert!(h[header::CONTENT_TYPE].to_str().unwrap().starts_with("text/markdown"));
    assert_eq!(md, notices, "the raw file, byte for byte");
}

/// The notices carry no user data, so the session gate lets them through like the HUD's own files.
#[test]
fn the_licenses_pages_are_static_for_the_session_gate() {
    for p in ["/licenses", "/licenses.css", "/licenses.md"] {
        assert!(resume::ui::is_static(p), "{p}");
    }
    assert!(!resume::ui::is_static("/licenses/x"));
}

#[tokio::test]
async fn about_reports_version_license_and_where_to_look() {
    let ws = workspace();
    let (s, _, body) = get(&ws.app, "/api/about").await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(v["license"], LICENSE_SPDX);
    assert_eq!(v["notices"], "/licenses");
    assert!(v["source"].is_string(), "the source link, empty until the public repo exists: {v}");
    let security = v["security"].as_str().unwrap();
    assert!(security.contains("private vulnerability reporting"), "{security}");
    assert!(!security.contains('@'), "never a personal email: {security}");
}

// ------------------------------------------------------------------ scripts/export-public.sh (7.3)

fn git_repo(files: &[(&str, &str)]) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let git = |args: &[&str]| {
        let out = Command::new("git")
            .args(["-c", "user.name=Sample Tester", "-c", "user.email=sample.tester@example.com", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"])
            .args(args)
            .current_dir(dir.path())
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    };
    git(&["init", "-q"]);
    for (path, text) in files {
        let f = dir.path().join(path);
        fs::create_dir_all(f.parent().unwrap()).unwrap();
        fs::write(f, text).unwrap();
    }
    // The guard script travels with the repository, as in the real one.
    fs::create_dir_all(dir.path().join("scripts")).unwrap();
    fs::copy(root().join("scripts/check-personal-data.py"), dir.path().join("scripts/check-personal-data.py")).unwrap();
    git(&["add", "-A"]);
    git(&["commit", "-q", "-m", "snapshot"]);
    dir
}

fn export(args: &[&str]) -> (bool, String) {
    let out = Command::new("bash").arg(root().join("scripts/export-public.sh")).args(args).output().expect("bash runs");
    (out.status.success(), format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)))
}

/// The export copies only tracked files of a clean tree into a new folder with a fresh, empty git
/// repository (no remote, no commit); a guard hit stops it before anything is written.
#[test]
fn export_public_runs_the_guard_first_and_publishes_nothing() {
    let h = "e651a877098ad2e2e9b6d7e8ba4a2b8329b80298f096adc53efde0ace00eac6d"; // "zqxplantedtoken"
    let clean = git_repo(&[("README.md", "Jordan Sample\n"), ("src/a.txt", "fictional\n")]);
    fs::write(clean.path().join("untracked.txt"), "never exported\n").unwrap();
    let out_root = tempfile::tempdir().unwrap();
    let dest = out_root.path().join("public");
    let (ok, log) = export(&["--repo", clean.path().to_str().unwrap(), "--dest", dest.to_str().unwrap(), "--", "--extra-hash", h]);
    assert!(ok, "{log}");
    assert!(dest.join("README.md").exists() && dest.join("src/a.txt").exists(), "{log}");
    assert!(!dest.join("untracked.txt").exists(), "only tracked files leave");
    assert!(dest.join(".git").exists(), "a fresh repository");
    let remotes = Command::new("git").args(["remote"]).current_dir(&dest).output().unwrap();
    assert!(String::from_utf8_lossy(&remotes.stdout).trim().is_empty(), "no remote");
    let head = Command::new("git").args(["rev-parse", "--verify", "HEAD"]).current_dir(&dest).output().unwrap();
    assert!(!head.status.success(), "no commit: the owner commits under the public identity");
    assert!(log.contains("git push") || log.contains("PUBLISHING.md"), "it points to the next manual steps: {log}");

    let (ok, log) = export(&["--repo", clean.path().to_str().unwrap(), "--dest", dest.to_str().unwrap()]);
    assert!(!ok, "an existing destination is refused: {log}");

    let dirty = git_repo(&[("README.md", "Contact ZQXPlantedToken\n")]);
    let dest2 = out_root.path().join("public2");
    let (ok, log) = export(&["--repo", dirty.path().to_str().unwrap(), "--dest", dest2.to_str().unwrap(), "--", "--extra-hash", h]);
    assert!(!ok, "a guard hit stops the export: {log}");
    assert!(!dest2.exists(), "nothing written");
    assert!(!log.to_lowercase().contains("zqxplantedtoken"), "{log}");
}
