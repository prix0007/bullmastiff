//! desktop-security-hardening 4.1 and 4.3 (design D3): the dependency floor and its CI gates.
//!
//! - 100,000-deep JSON-LD on a job page is an error, never an abort. It runs in a child process, so a
//!   stack overflow fails this test instead of killing the test runner.
//! - The lock file carries serde_json >= 1.0.157, lettre >= 0.11.26 and quick-xml >= 0.41; e2e pins
//!   a current Playwright.
//! - `deny.toml` and `.github/workflows/ci.yml` (jobs `deny` and `npm-audit`, actions pinned by
//!   commit SHA, least-privilege `permissions:`) exist and say what the spec says.

use std::path::PathBuf;
use std::process::Command;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

const CHILD: &str = "BM_DEEP_JSON_CHILD";
const DEPTH: usize = 100_000;

fn deep_json() -> String {
    format!("{}{}", "[".repeat(DEPTH), "]".repeat(DEPTH))
}

/// The child's half: parse, print the outcome, exit normally. Does nothing in a normal run.
#[test]
fn deep_json_child() {
    if std::env::var_os(CHILD).is_none() {
        return;
    }
    let deep = deep_json();
    let page = format!(r#"<html><head><script type="application/ld+json">{deep}</script></head><body><p>Jordan Sample</p></body></html>"#);
    // The job-page path (fetch.rs extract_jsonld), and the parse it does, directly.
    assert!(resume::fetch::extract_jsonld(&page).is_none(), "no posting from a hostile page");
    assert!(resume::fetch::extract_embedded(&page).is_none());
    let direct = serde_json::from_str::<serde_json::Value>(&deep);
    assert!(direct.is_err(), "serde_json refuses the nesting");
    let wrapped = format!(r#"{{"@type":"JobPosting","title":"x","description":{deep}}}"#);
    assert!(serde_json::from_str::<serde_json::Value>(&wrapped).is_err());
    println!("DEEP_JSON_OK");
}

#[test]
fn deeply_nested_json_ld_is_an_error_not_an_abort() {
    let exe = std::env::current_exe().unwrap();
    let out = Command::new(exe).args(["--exact", "deep_json_child", "--nocapture", "--test-threads=1"]).env(CHILD, "1").output().unwrap();
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(out.status.success(), "the child aborted or failed: {:?}\n{stdout}\n{}", out.status, String::from_utf8_lossy(&out.stderr));
    assert!(stdout.contains("DEEP_JSON_OK"), "{stdout}");
}

// ------------------------------------------------------------------ the dependency floor

fn version(v: &str) -> Vec<u64> {
    v.split(['.', '-', '+']).take(3).map(|p| p.parse().unwrap_or(0)).collect()
}

/// Every version of `name` in Cargo.lock.
fn locked(name: &str) -> Vec<String> {
    let lock = std::fs::read_to_string(root().join("Cargo.lock")).unwrap();
    let mut out = vec![];
    let mut lines = lock.lines();
    while let Some(l) = lines.next() {
        if l == format!("name = \"{name}\"") {
            let v = lines.next().unwrap().trim_start_matches("version = \"").trim_end_matches('"');
            out.push(v.to_string());
        }
    }
    out
}

#[test]
fn the_lock_file_meets_the_advisory_floor() {
    for (name, floor) in [("serde_json", "1.0.157"), ("lettre", "0.11.26"), ("quick-xml", "0.41.0")] {
        let got = locked(name);
        assert!(!got.is_empty(), "{name} is not in Cargo.lock");
        for v in &got {
            assert!(version(v) >= version(floor), "{name} {v} is below the floor {floor}");
        }
    }
    let toml = std::fs::read_to_string(root().join("Cargo.toml")).unwrap();
    let qx = toml.lines().find(|l| l.starts_with("quick-xml")).expect("quick-xml in Cargo.toml");
    assert!(!qx.contains("\"0.38") && !qx.contains("\"0.39") && !qx.contains("\"0.40"), "{qx}");
}

#[test]
fn e2e_pins_a_current_playwright() {
    let pkg: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(root().join("e2e/package.json")).unwrap()).unwrap();
    let v = pkg["devDependencies"]["@playwright/test"].as_str().unwrap();
    assert!(v.chars().all(|c| c.is_ascii_digit() || c == '.'), "pinned exactly, no range: {v}");
    assert!(version(v) >= version("1.65.0"), "{v}");
    let lock: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(root().join("e2e/package-lock.json")).unwrap()).unwrap();
    assert_eq!(lock["packages"]["node_modules/@playwright/test"]["version"].as_str(), Some(v), "the lock file matches");
}

// ------------------------------------------------------------------ deny.toml and CI

#[test]
fn deny_toml_says_what_d3_says() {
    let raw = std::fs::read_to_string(root().join("deny.toml")).expect("deny.toml at the root");
    let t: toml::Value = toml::from_str(&raw).unwrap();
    assert_eq!(t["advisories"]["yanked"].as_str(), Some("deny"));
    // Every ignored advisory carries a written, dated reason.
    for i in t["advisories"].get("ignore").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
        let reason = i.get("reason").and_then(|r| r.as_str()).unwrap_or_else(|| panic!("{i} has no reason"));
        assert!(reason.chars().filter(|c| c.is_ascii_digit()).count() >= 8, "a dated reason (YYYY-MM-DD): {reason}");
    }
    let allow: Vec<&str> = t["licenses"]["allow"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
    for l in ["MIT", "Apache-2.0", "BSD-3-Clause", "ISC", "Unicode-3.0"] {
        assert!(allow.contains(&l), "{l} is allowed");
    }
    assert!(!allow.iter().any(|l| l.starts_with("GPL") || l.starts_with("AGPL")), "no copyleft in the binary: {allow:?}");
    assert_eq!(t["bans"]["multiple-versions"].as_str(), Some("warn"));
    assert_eq!(t["sources"]["unknown-registry"].as_str(), Some("deny"));
    assert_eq!(t["sources"]["unknown-git"].as_str(), Some("deny"));
}

#[test]
fn ci_runs_deny_and_npm_audit_with_pinned_actions_and_least_privilege() {
    let ci = std::fs::read_to_string(root().join(".github/workflows/ci.yml")).expect(".github/workflows/ci.yml");
    assert!(ci.contains("\npermissions: {}") || ci.contains("\npermissions:\n  contents: read"), "top-level least privilege");
    for job in ["\n  deny:", "\n  npm-audit:"] {
        assert!(ci.contains(job), "job {job:?}");
    }
    assert!(ci.lines().any(|l| l.contains("cargo deny") && l.trim_end().ends_with("check advisories licenses bans sources")), "the deny job's command");
    assert!(ci.contains("npm audit --omit=dev"), "the npm-audit job's command");
    assert!(ci.contains("working-directory: frontend"), "npm audit runs in frontend/");
    let mut uses = 0;
    for l in ci.lines().map(str::trim).filter(|l| l.starts_with("uses:") || l.starts_with("- uses:")) {
        uses += 1;
        let spec = l.trim_start_matches("- ").trim_start_matches("uses:").trim();
        let (_, rev) = spec.split_once('@').unwrap_or_else(|| panic!("unpinned: {l}"));
        let sha = rev.split_whitespace().next().unwrap();
        assert!(sha.len() == 40 && sha.chars().all(|c| c.is_ascii_hexdigit()), "pinned by commit SHA: {l}");
    }
    assert!(uses > 0);
    // No job asks for more than reading the repository.
    assert!(!ci.contains("write"), "no write permission anywhere");
    assert!(!ci.contains("secrets."), "no secrets");
}
