//! The documentation is checked against the code (P6 T4).
//!
//! `README.md`, `CONTRIBUTING.md`, `docs/architecture.md` and `docs/user-guide.md` must
//! only name endpoints the router serves, CLI commands and flags the binary accepts, environment
//! variables the code reads and migrations that exist; they must cover every migration, every MCP
//! tool, every HUD stage, and every OpenSpec spec and change.

use regex::Regex;
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const DOCS: &[&str] = &["README.md", "CONTRIBUTING.md", "docs/architecture.md", "docs/user-guide.md"];

fn root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

fn read(rel: &str) -> String {
    fs::read_to_string(root().join(rel)).unwrap_or_else(|e| panic!("{rel} must exist: {e}"))
}

fn all_docs() -> Vec<(&'static str, String)> {
    DOCS.iter().map(|d| (*d, read(d))).collect()
}

fn rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for e in fs::read_dir(dir).unwrap().flatten() {
        let p = e.path();
        if p.is_dir() {
            rs_files(&p, out);
        } else if p.extension().is_some_and(|x| x == "rs") {
            out.push(p);
        }
    }
}

fn source() -> String {
    let mut files = Vec::new();
    rs_files(&root().join("src"), &mut files);
    files.iter().map(|f| fs::read_to_string(f).unwrap()).collect::<Vec<_>>().join("\n")
}

/// Every path the axum routers register, split into segments.
fn routes() -> Vec<Vec<String>> {
    let mut files = Vec::new();
    rs_files(&root().join("src/api"), &mut files);
    let re = Regex::new(r#"\.route\(\s*"([^"]+)""#).unwrap();
    let mut out = Vec::new();
    for f in files {
        let text = fs::read_to_string(&f).unwrap();
        for c in re.captures_iter(&text) {
            out.push(c[1].trim_matches('/').split('/').map(str::to_string).collect());
        }
    }
    assert!(out.len() > 50, "found the router's routes ({})", out.len());
    out
}

fn is_param(seg: &str) -> bool {
    seg.starts_with(':') || (seg.starts_with('{') && seg.ends_with('}'))
}

fn route_matches(doc: &[&str], route: &[String]) -> bool {
    if route.last().is_some_and(|s| s.starts_with("{*")) {
        return false; // the asset fallback is not an endpoint a doc may name
    }
    doc.len() == route.len()
        && doc.iter().zip(route).all(|(d, r)| {
            if r.starts_with('{') {
                // A placeholder or a concrete value (`cover-letter`, `{cover-letter,answers}`).
                is_param(d) || !d.is_empty()
            } else {
                *d == r
            }
        })
}

#[test]
fn every_documented_endpoint_is_served() {
    let routes = routes();
    let re = Regex::new(r"(?:^|[\s`(|>])((?:/api|/pdf|/download|/letters)/[A-Za-z0-9_\-{}:,*/.]*[A-Za-z0-9_}])").unwrap();
    let mut missing = BTreeSet::new();
    let mut seen = 0;
    for (name, text) in all_docs() {
        for c in re.captures_iter(&text) {
            let path = c[1].split('?').next().unwrap().trim_end_matches(['.', ',']);
            if path.contains("/test/") {
                continue; // test-only routes are behind RESUME_FAKE_MAIL
            }
            seen += 1;
            let segs: Vec<&str> = path.trim_matches('/').split('/').collect();
            if !routes.iter().any(|r| route_matches(&segs, r)) {
                missing.insert(format!("{name}: {path}"));
            }
        }
    }
    assert!(seen > 30, "the docs name the API ({seen} paths found)");
    assert!(missing.is_empty(), "documented endpoints the router does not serve:\n{}", missing.into_iter().collect::<Vec<_>>().join("\n"));
}

fn help(args: &[&str]) -> String {
    let out = Command::new(env!("CARGO_BIN_EXE_resume")).args(args).arg("--help").output().expect("resume runs");
    assert!(out.status.success(), "resume {args:?} --help");
    String::from_utf8(out.stdout).unwrap()
}

fn subcommands() -> BTreeSet<String> {
    let top = help(&[]);
    let list = top.split("Commands:").nth(1).unwrap().split("Options:").next().unwrap();
    list.lines().filter_map(|l| l.split_whitespace().next()).filter(|w| *w != "help").map(str::to_string).collect()
}

#[test]
fn every_documented_cli_command_and_flag_exists() {
    let cmds = subcommands();
    assert!(cmds.contains("serve") && cmds.contains("mcp"), "{cmds:?}");
    // A command line in a shell block or in backticks: `resume <cmd> ...` or `.../release/resume <cmd> ...`.
    let line_re = Regex::new(r"(?m)(?:^\s*(?:\$ )?|`|release/)resume ([a-z][a-z-]*)([^`\n]*)").unwrap();
    let flag_re = Regex::new(r"(?:^|\s|\[)(--[a-z][a-z-]*)").unwrap();
    let mut problems = BTreeSet::new();
    let mut checked = 0;
    for (name, text) in all_docs() {
        for c in line_re.captures_iter(&text) {
            let cmd = &c[1];
            if !cmds.contains(cmd) {
                problems.insert(format!("{name}: unknown command `resume {cmd}`"));
                continue;
            }
            checked += 1;
            let h = help(&[cmd]);
            for f in flag_re.captures_iter(&c[2]) {
                let flag = &f[1];
                if !h.contains(&format!("{flag} ")) && !h.contains(&format!("{flag}\n")) {
                    problems.insert(format!("{name}: `resume {cmd}` has no flag {flag}"));
                }
            }
        }
    }
    assert!(checked >= 10, "the docs show the CLI ({checked} command lines)");
    for c in &cmds {
        let documented = all_docs().iter().any(|(_, t)| t.contains(&format!("resume {c}")));
        if !documented {
            problems.insert(format!("command `resume {c}` is not documented"));
        }
    }
    assert!(problems.is_empty(), "{}", problems.into_iter().collect::<Vec<_>>().join("\n"));
}

#[test]
fn every_documented_env_var_is_read_by_the_code() {
    let src = source();
    let re = Regex::new(r"\bRESUME_[A-Z_]*[A-Z]\b").unwrap();
    let mut missing = BTreeSet::new();
    for (name, text) in all_docs() {
        for m in re.find_iter(&text) {
            if !src.contains(&format!("\"{}\"", m.as_str())) {
                missing.insert(format!("{name}: {}", m.as_str()));
            }
        }
    }
    assert!(missing.is_empty(), "documented env vars the code never reads:\n{}", missing.into_iter().collect::<Vec<_>>().join("\n"));
}

#[test]
fn architecture_covers_every_migration_and_v2_area() {
    let arch = read("docs/architecture.md");
    let mut migrations: Vec<String> = fs::read_dir(root().join("migrations"))
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".sql"))
        .collect();
    migrations.sort();
    assert!(migrations.len() >= 7);
    for m in &migrations {
        assert!(arch.contains(m.as_str()), "docs/architecture.md names migration {m}");
    }
    let named = Regex::new(r"V\d+__[a-z_]+\.sql").unwrap();
    for (name, text) in all_docs() {
        for m in named.find_iter(&text) {
            assert!(migrations.iter().any(|x| x == m.as_str()), "{name} names {} but migrations/ has no such file", m.as_str());
        }
    }
    let headings: Vec<String> = arch.lines().filter(|l| l.starts_with("## ")).map(|l| l.to_lowercase()).collect();
    for area in ["modules", "store", "matching", "learning", "scheduler", "portals", "providers", "generators", "mcp", "frontend", "security", "privacy"] {
        assert!(headings.iter().any(|h| h.contains(area)), "docs/architecture.md has a section on {area}: {headings:?}");
    }
    let diagrams = arch.matches("```mermaid").count();
    assert!(diagrams >= 8, "docs/architecture.md uses mermaid diagrams ({diagrams})");
    assert!(!arch.contains("on this branch"), "architecture describes main, not a branch");
}

#[test]
fn docs_name_every_mcp_tool() {
    let tools_src = fs::read_to_string(root().join("src/agent/tools.rs")).unwrap();
    let re = Regex::new(r#""name":\s*"([a-z_]+)""#).unwrap();
    let tools: Vec<String> = re.captures_iter(&tools_src).map(|c| c[1].to_string()).collect();
    assert_eq!(tools.len(), 5, "{tools:?}");
    for doc in ["CONTRIBUTING.md", "docs/architecture.md", "docs/user-guide.md"] {
        let text = read(doc);
        for t in &tools {
            assert!(text.contains(&format!("`{t}`")), "{doc} documents the MCP tool {t}");
        }
        assert!(text.contains("claude mcp add resume"), "{doc} shows how to register the MCP server");
    }
}

#[test]
fn user_guide_covers_every_stage_and_settings_tab() {
    let guide = read("docs/user-guide.md");
    let headings: Vec<String> = guide.lines().filter(|l| l.starts_with('#')).map(|l| l.to_lowercase()).collect();
    let stage_re = Regex::new(r"label: '([^']+)'").unwrap();
    let mut labels = Vec::new();
    for e in fs::read_dir(root().join("frontend/src/stages")).unwrap().flatten() {
        let f = e.path().join("stage.ts");
        if let Ok(t) = fs::read_to_string(&f) {
            labels.extend(stage_re.captures_iter(&t).map(|c| c[1].to_string()));
        }
    }
    assert!(labels.len() >= 7, "{labels:?}");
    let tabs = fs::read_to_string(root().join("frontend/src/stages/settings/tabs.ts")).unwrap();
    let tab_re = Regex::new(r"label: '([^']+)'").unwrap();
    labels.extend(tab_re.captures_iter(&tabs).map(|c| c[1].to_string()));
    for l in &labels {
        let l = l.to_lowercase();
        assert!(headings.iter().any(|h| h.contains(&l)), "docs/user-guide.md has a section for {l}");
    }
    for topic in ["first run", "keyboard", "mcp", "command palette", "notifications", "privacy"] {
        assert!(headings.iter().any(|h| h.contains(topic)), "docs/user-guide.md covers {topic}");
    }
}

/// desktop-oss-release 7.1: the README is written for a stranger who downloads the app, and the
/// developer content (build, test, MCP, OpenSpec) lives in CONTRIBUTING.md.
#[test]
fn readme_is_for_strangers() {
    let readme = read("README.md");
    let headings: Vec<String> = readme.lines().filter(|l| l.starts_with("## ")).map(|l| l.to_lowercase()).collect();
    for section in ["install", "first run", "your keys", "privacy", "platforms", "limitations", "responsible use", "security", "license"] {
        assert!(headings.iter().any(|h| h.contains(section)), "README.md has a section on {section}: {headings:?}");
    }
    for needle in ["DMG", "Gatekeeper", "Anthropic API key", "Claude Code", "app password", "no telemetry", "FileVault", "audit log", "SECURITY.md", "CONTRIBUTING.md", "LICENSE", "THIRD_PARTY_NOTICES.md", "Submit"] {
        assert!(readme.to_lowercase().contains(&needle.to_lowercase()), "README.md mentions {needle}");
    }
    for dev in ["cargo build --release", "npm ci", "cargo test"] {
        assert!(!readme.contains(dev), "developer step {dev} belongs in CONTRIBUTING.md");
    }
    assert!(!readme.contains("being rebuilt"), "README describes the shipped HUD, not the port");
    assert!(readme.contains("alt=\""), "every image has alt text");
}

#[test]
fn contributing_covers_build_test_mcp_and_sign_off() {
    let c = read("CONTRIBUTING.md");
    for needle in [
        "brew install",
        "npm ci",
        "npm run build",
        "cargo build --release",
        "cargo test",
        "resume serve",
        "claude mcp add resume",
        "scripts/check-frontend-dist.sh",
        "RESUME_FAKE_MAIL",
        "frontend/dist",
        "cargo install --git",
        "Signed-off-by",
        "Developer Certificate of Origin",
        "scripts/check-personal-data.py",
        "scripts/notices.sh",
        "docs/user-guide.md",
        "docs/architecture.md",
    ] {
        assert!(c.contains(needle), "CONTRIBUTING.md mentions {needle}");
    }
}

fn no_email(name: &str, text: &str) {
    let re = Regex::new(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}").unwrap();
    assert!(re.find(text).is_none(), "{name} names no email address: {:?}", re.find(text).map(|m| m.as_str()));
}

#[test]
fn security_policy_uses_private_reporting_and_no_email() {
    let s = read("SECURITY.md");
    for needle in ["private vulnerability reporting", "Supported versions", "7 days", "30 days", "session", "SSRF", "LaTeX", "prompt injection", "auto-apply", "updater"] {
        assert!(s.contains(needle), "SECURITY.md covers {needle}");
    }
    no_email("SECURITY.md", &s);
    let c = read("CODE_OF_CONDUCT.md");
    assert!(c.contains("Contributor Covenant") && c.contains("version 2.1"), "Contributor Covenant 2.1");
    no_email("CODE_OF_CONDUCT.md", &c);
}

/// Every issue template opens with the privacy warning and uses short labels; the PR template asks
/// for the sign-off and the guard.
#[test]
fn issue_and_pr_templates_warn_about_private_data() {
    const WARNING: &str = "Never paste emails, resumes, API keys or app passwords.";
    for t in ["bug", "feature", "crash"] {
        let rel = format!(".github/ISSUE_TEMPLATE/{t}.yml");
        let text = read(&rel);
        let body = text.split("body:").nth(1).unwrap_or_else(|| panic!("{rel} has a body"));
        let first_item = body.split("\n  - type:").nth(1).unwrap_or_else(|| panic!("{rel} has body items"));
        assert!(first_item.trim_start().starts_with("markdown") && first_item.contains(WARNING), "{rel} opens with the privacy warning");
        for line in text.lines().map(str::trim).filter(|l| l.starts_with("label:")) {
            let label = line.trim_start_matches("label:").trim().trim_matches('"');
            assert!(label.len() <= 40, "{rel}: short label, got {label:?}");
        }
        no_email(&rel, &text);
    }
    let config = read(".github/ISSUE_TEMPLATE/config.yml");
    assert!(config.contains("blank_issues_enabled: false") && config.contains("security/advisories/new"), "{config}");
    let pr = read(".github/PULL_REQUEST_TEMPLATE.md");
    for needle in ["Signed-off-by", "scripts/check-personal-data.py", "cargo test", WARNING] {
        assert!(pr.contains(needle), "the PR template mentions {needle}");
    }
}

/// CI runs the personal-data guard and the notices check on every push and pull request, and the
/// guard over the whole history on a schedule once the repository is public.
#[test]
fn ci_runs_the_guard_and_the_notices_check() {
    let ci = read(".github/workflows/ci.yml");
    for needle in ["pull_request", "push", "schedule", "python3 scripts/check-personal-data.py", "scripts/check-personal-data.py --history", "scripts/notices.sh --check", "cargo-about"] {
        assert!(ci.contains(needle), "ci.yml has {needle}");
    }
    assert!(ci.contains("permissions: {}") || ci.contains("contents: read"), "least privilege");
}

/// desktop-oss-release 7.3: the publish checklist, and an export script that runs the guard first
/// and never publishes anything itself.
#[test]
fn publishing_checklist_and_export_script() {
    // The checklist stays in the private repository; the public copy has only the script.
    let p = if root().join("docs/desktop/PUBLISHING.md").exists() { read("docs/desktop/PUBLISHING.md") } else { String::new() };
    for needle in ["git archive", "git init -b main", "noreply", "Initial public release", "--history", "gitleaks", "scripts/export-public.sh", "never", "filter-repo", "LICENSE-template.md", "2.1"] {
        assert!(p.is_empty() || p.contains(needle), "PUBLISHING.md covers {needle}");
    }
    let script = read("scripts/export-public.sh");
    assert!(script.contains("check-personal-data.py"), "the export runs the guard");
    for banned in ["git push", "gh repo", "remote add", "git commit"] {
        assert!(!script.contains(banned), "the export script never runs {banned}");
    }
}

fn dirs(rel: &str) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(root().join(rel))
        .unwrap()
        .flatten()
        .filter(|e| e.path().is_dir())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n != "archive")
        .collect();
    v.sort();
    v
}

#[test]
fn openspec_index_maps_every_spec_and_change() {
    if !root().join("docs/openspec-index.md").exists() {
        return; // the public copy leaves the planning files out
    }
    let index = read("docs/openspec-index.md");
    for s in dirs("openspec/specs") {
        assert!(index.contains(&format!("openspec/specs/{s}/spec.md")), "the index links the {s} spec");
    }
    for c in dirs("openspec/changes") {
        assert!(index.contains(&format!("openspec/changes/{c}")), "the index names the open change {c}");
    }
    for c in dirs("openspec/changes/archive") {
        assert!(index.contains(&format!("openspec/changes/archive/{c}")), "the index names the archived change {c}");
    }
    // Every path the index names exists.
    let re = Regex::new(r"openspec/[A-Za-z0-9_./-]+").unwrap();
    for m in re.find_iter(&index) {
        let p = m.as_str().trim_end_matches(['.', ')']);
        assert!(root().join(p).exists(), "docs/openspec-index.md names {p}, which does not exist");
    }
}
