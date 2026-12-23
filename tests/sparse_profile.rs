//! A fresh profile (no experience, projects or education yet) still builds a resume (needs tectonic).
//! Fictional data only.

use resume::engine::{compile_tex, tailor, tailor_best, Paths, TailorOpts};
use resume::keywords::{JdAnalysis, Lexicon};
use resume::profile::Profile;
use resume::tailor::Ctx;
use std::path::{Path, PathBuf};

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

/// The basics every profile has; `top` holds extra top-level keys (they must precede any table).
fn basics(top: &str) -> String {
    format!(
        r#"
headlines = ["Frontend Engineer (React, TypeScript)"]
{top}

[basics]
name = "Jordan Sample"
first_name = "Jordan"
phone = "+1-555-0100"
email = "jordan@example.com"

[[summaries]]
text = "Frontend engineer who builds accessible web apps in React and TypeScript."
"#
    )
}

/// Only the basics, a summary and skills: what onboarding can leave a new user with.
fn sparse_toml() -> String {
    format!("{}\n[[skills]]\ncategory = \"Frontend\"\nitems = [\"React\", \"TypeScript\", \"CSS3\"]\n", basics("experience = []"))
}

/// Every list the template prints is present but has nothing to print.
fn hollow_toml() -> String {
    format!(
        "{}

[[skills]]
category = \"Frontend\"
items = []

[[experience]]
title = \"Frontend Engineer\"
company = \"Sample Labs\"
location = \"Remote\"
dates = \"2024 -- Present\"
bullets = []

[[projects]]
name = \"Sample App\"
stack = \"React\"
dates = \"2024\"
bullets = []

[[education]]
school = \"Sample University\"
location = \"Springfield\"
degree = \"B.Sc. Computer Science\"
dates = \"2020 -- 2024\"
",
        basics("certifications = \"\"")
    )
}

fn jd() -> String {
    std::fs::read_to_string(root().join("tests/fixtures/jd-frontend.txt")).unwrap()
}

fn render(toml: &str) -> String {
    let profile = Profile::parse(toml).unwrap();
    let lex = Lexicon::load(&root().join("tests/fixtures/lexicon.txt"), &profile.all_skill_items()).unwrap();
    let jda = JdAnalysis::new(&jd(), &lex);
    let ctx = Ctx { profile: &profile, lex: &lex, jd: &jda };
    let sel = ctx.initial(None);
    let preamble = std::fs::read_to_string(root().join("templates/preamble.tex")).unwrap();
    ctx.latex(&sel, &preamble, "Sample Co Frontend", &[])
}

/// An itemize (or a resume list macro pair) with no \item between start and end.
fn empty_lists(tex: &str) -> Vec<String> {
    let body = &tex[tex.find("\\begin{document}").expect("document body")..];
    let squashed: String = body.split_whitespace().collect();
    let mut found = vec![];
    for (start, end) in [
        ("\\resumeSubHeadingListStart", "\\resumeSubHeadingListEnd"),
        ("\\resumeItemListStart", "\\resumeItemListEnd"),
        ("\\begin{itemize}", "\\end{itemize}"),
    ] {
        let mut rest = squashed.as_str();
        while let Some(i) = rest.find(start) {
            let after = &rest[i + start.len()..];
            let Some(j) = after.find(end) else { break };
            let inner = &after[..j];
            let has_item = inner.contains("\\item") || inner.contains("\\resumeItem{") || inner.contains("\\resumeSubheading") || inner.contains("\\resumeProjectHeading");
            if !has_item {
                found.push(format!("{start}{inner}{end}"));
            }
            rest = after;
        }
    }
    found
}

fn compiles(tex: &str) -> Result<u32, String> {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Jordan-Sample-Resume.tex");
    std::fs::write(&path, tex).unwrap();
    compile_tex(&path, dir.path()).map_err(|e| format!("{e:#}"))
}

#[test]
fn no_experience_projects_or_education_leaves_those_sections_out_and_compiles() {
    let tex = render(&sparse_toml());
    assert_eq!(empty_lists(&tex), Vec::<String>::new(), "empty lists in:\n{tex}");
    assert!(!tex.contains("\\section{Experience}"), "{tex}");
    assert!(!tex.contains("\\section{Projects}"), "{tex}");
    assert!(!tex.contains("\\section{Education}"), "{tex}");
    assert!(tex.contains("\\section{Technical Skills}"), "{tex}");
    let pages = compiles(&tex).unwrap_or_else(|e| panic!("tectonic failed: {e}\n{tex}"));
    assert_eq!(pages, 1);
}

#[test]
fn every_section_with_nothing_to_print_is_left_out_and_compiles() {
    let tex = render(&hollow_toml());
    assert_eq!(empty_lists(&tex), Vec::<String>::new(), "empty lists in:\n{tex}");
    assert!(!tex.contains("\\section{Technical Skills}"), "empty skill groups print nothing: {tex}");
    assert!(!tex.contains("\\section{Certifications}"), "blank certifications: {tex}");
    // A role, project or school with only a heading still prints, without an empty bullet list.
    assert!(tex.contains("\\section{Projects}") && tex.contains("Sample App"), "{tex}");
    assert!(tex.contains("\\section{Experience}") && tex.contains("Sample Labs"), "{tex}");
    assert!(tex.contains("\\section{Education}") && tex.contains("Sample University"), "{tex}");
    compiles(&tex).unwrap_or_else(|e| panic!("tectonic failed: {e}\n{tex}"));
}

#[test]
fn a_profile_without_experience_builds_and_says_so() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path().join("profile.toml");
    std::fs::write(&profile, sparse_toml()).unwrap();
    let mut p = Paths::new(&profile, Path::new("tests/fixtures/lexicon.txt"));
    p.out = dir.path().join("out");
    let opts = TailorOpts { job: "Sample Co Frontend".into(), headline: None, max_pages: None, engine: Default::default(), build: Default::default(), key: None, role: None, summary_text: None };
    let mut log = vec![];
    let out = tailor(&p, &jd(), &opts, &mut |l| log.push(l)).unwrap_or_else(|e| panic!("{e:#}\n{log:#?}"));
    assert!(out.pdf.exists());
    let w = &out.report.warnings;
    assert_eq!(w.len(), 1, "{w:?}");
    assert!(w[0].contains("no work experience") && w[0].contains("Settings → Profile"), "{w:?}");
    assert!(log.iter().any(|l| l.starts_with("Note: Your profile has no work experience")), "{log:#?}");

    // The HUD builds best-of-N: its variants and re-eval rounds cope with no roles too.
    let best = tailor_best(&p, &jd(), &opts, &mut |_| {}).unwrap_or_else(|e| panic!("{e:#}"));
    assert!(best.pdf.exists());
    assert_eq!(best.report.warnings, out.report.warnings);
}

#[test]
fn a_full_profile_has_no_warnings() {
    let dir = tempfile::tempdir().unwrap();
    let mut p = Paths::new(Path::new("tests/fixtures/profile.toml"), Path::new("tests/fixtures/lexicon.txt"));
    p.out = dir.path().to_path_buf();
    let opts = TailorOpts { job: "Sample Co Frontend".into(), headline: None, max_pages: None, engine: Default::default(), build: Default::default(), key: None, role: None, summary_text: None };
    let out = tailor(&p, &jd(), &opts, &mut |_| {}).unwrap();
    assert!(out.report.warnings.is_empty(), "{:?}", out.report.warnings);
}

#[test]
fn a_latex_failure_names_the_first_error_line() {
    let tex = "\\documentclass{article}\n\\begin{document}\n\\begin{itemize}\n\\end{itemize}\n\\end{document}\n";
    let err = compiles(tex).unwrap_err();
    let first = err.lines().next().unwrap();
    assert!(first.starts_with("LaTeX compilation failed: ! "), "{err}");
    assert!(first.contains("Something's wrong--perhaps a missing \\item"), "{err}");
    assert!(err.len() < 400, "short enough for a toast, got {} chars: {err}", err.len());
}
