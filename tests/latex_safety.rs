//! desktop-security-hardening 8.1 (design D8 and the LOW items): only web and email links become
//! `\href` in a PDF, a refused link prints as plain text with a build warning, dates are escaped at
//! render time, pdflatex/xelatex run without shell escape and with `openin_any=p`, and
//! `RESUME_ALLOW_PRIVATE_FETCH` and `RESUME_SESSION_TOKEN` are ignored by a shipped build. Fictional data only.

use resume::engine::{latex_command, profile_warnings, Engine};
use resume::keywords::{JdAnalysis, Lexicon};
use resume::latex::{render, safe_href};
use resume::profile::Profile;
use resume::tailor::Ctx;
use std::ffi::OsStr;
use std::path::PathBuf;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

#[test]
fn safe_href_accepts_web_and_email_links_only() {
    for ok in ["https://example.com/a", "http://example.com", "mailto:jordan@example.com", "HTTPS://Example.com/x"] {
        assert!(safe_href(ok).is_some(), "{ok} is a web or email link");
    }
    assert_eq!(safe_href("https://example.com/a%20b#top").as_deref(), Some(r"https://example.com/a\%20b\#top"));
    for bad in ["file:///etc/passwd", "run:calc.exe", "javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,x", "example.com/page", "", "//example.com"] {
        assert!(safe_href(bad).is_none(), "{bad} must not become a link");
    }
}

#[test]
fn a_refused_markup_link_renders_as_plain_text() {
    let tex = render("See [Notes](file:///Users/x/notes.txt) and [Site](https://example.com).");
    assert!(!tex.contains("file:"), "{tex}");
    assert!(tex.contains("Notes"), "{tex}");
    assert!(tex.contains(r"\href{https://example.com}"), "{tex}");
    assert_eq!(tex.matches(r"\href").count(), 1, "{tex}");
}

fn profile(link: &str, dates: &str) -> Profile {
    Profile::parse(&format!(
        r#"
headlines = ["Frontend Engineer (React, TypeScript)"]

[basics]
name = "Jordan Sample"
first_name = "Jordan"
phone = "+1-555-0100"
email = "jordan@example.com"
links = [{{ label = "Notes", url = "{link}" }}, {{ label = "GitHub", url = "https://github.com/jordan-sample" }}]

[[summaries]]
text = "Frontend engineer who builds accessible web apps in React and TypeScript."

[[skills]]
category = "Frontend"
items = ["React", "TypeScript"]

[[experience]]
title = "Frontend Engineer"
company = "Sample Labs"
location = "Remote"
dates = "{dates}"
bullets = [{{ text = "Built accessible React components used across the product." }}]

[[projects]]
name = "Sample App"
stack = "React"
dates = "{dates}"
bullets = ["Shipped a TypeScript dashboard."]

[[education]]
school = "Sample University"
location = "Springfield"
degree = "B.Sc. Computer Science"
dates = "{dates}"
"#
    ))
    .unwrap()
}

fn latex(p: &Profile) -> String {
    let lex = Lexicon::load(&root().join("tests/fixtures/lexicon.txt"), &p.all_skill_items()).unwrap();
    let jd = std::fs::read_to_string(root().join("tests/fixtures/jd-frontend.txt")).unwrap();
    let jda = JdAnalysis::new(&jd, &lex);
    let ctx = Ctx { profile: p, lex: &lex, jd: &jda };
    let sel = ctx.initial(None);
    let preamble = std::fs::read_to_string(root().join("templates/preamble.tex")).unwrap();
    ctx.latex(&sel, &preamble, "Sample Co Frontend", &[])
}

#[test]
fn a_profile_link_with_another_scheme_is_plain_text_with_a_warning() {
    let p = profile("file:///Users/jordan/notes.txt", "2024 -- Present");
    let tex = latex(&p);
    assert!(!tex.contains("file:"), "no file: link in the LaTeX");
    assert!(tex.contains(r"\href{https://github.com/jordan-sample}"), "a web link stays a link");
    let body = &tex[tex.find(r"\begin{document}").unwrap()..];
    assert!(body.contains("Notes"), "the label prints as text");
    let w = profile_warnings(&p);
    assert!(w.iter().any(|w| w == "Link for Notes skipped: only web and email links are allowed."), "{w:?}");
    // A clean profile has no such warning.
    let ok = profile("https://jordan.example.com", "2024 -- Present");
    assert!(profile_warnings(&ok).iter().all(|w| !w.starts_with("Link for")), "{:?}", profile_warnings(&ok));
}

#[test]
fn dates_are_escaped_at_render_time() {
    let p = profile("https://jordan.example.com", "Q1 & Q2 2024 (50% time) #1");
    let tex = latex(&p);
    let escaped = r"Q1 \& Q2 2024 (50\% time) \#1";
    assert_eq!(tex.matches(escaped).count(), 3, "experience, project and education dates are escaped:\n{tex}");
    assert!(!tex.contains("Q1 & Q2"), "no raw & from a date");
}

#[test]
fn pdflatex_and_xelatex_run_without_shell_escape_and_with_paranoid_reads() {
    for engine in [Engine::Pdflatex, Engine::Xelatex] {
        let cmd = latex_command(engine, OsStr::new("resume.tex"));
        let args: Vec<&OsStr> = cmd.get_args().collect();
        assert!(args.contains(&OsStr::new("-no-shell-escape")), "{engine:?}: {args:?}");
        assert_eq!(args.last(), Some(&OsStr::new("resume.tex")), "the file is the last argument");
        let env: Vec<(&OsStr, Option<&OsStr>)> = cmd.get_envs().collect();
        assert!(env.contains(&(OsStr::new("openin_any"), Some(OsStr::new("p")))), "{engine:?}: {env:?}");
        assert!(env.contains(&(OsStr::new("openout_any"), Some(OsStr::new("p")))), "{engine:?}: {env:?}");
    }
}

#[test]
fn private_fetch_is_a_test_hook_a_shipped_build_ignores() {
    use resume::core::release::private_fetch_allowed;
    assert!(private_fetch_allowed(Some("1"), false), "development and E2E builds honour it");
    assert!(!private_fetch_allowed(Some("0"), false));
    assert!(!private_fetch_allowed(None, false));
    assert!(!private_fetch_allowed(Some("1"), true), "a shipped build ignores it");
}

#[test]
fn the_launcher_session_token_is_a_test_hook_a_shipped_build_ignores() {
    use resume::app::launcher_token;
    let t = "5e55".repeat(16);
    assert_eq!(launcher_token(Some(&t), false).unwrap(), Some(t.clone()), "development and E2E builds honour it");
    assert!(launcher_token(Some("1234"), false).is_err(), "a weak token stops a development start");
    assert_eq!(launcher_token(None, false).unwrap(), None);
    assert_eq!(launcher_token(Some(&t), true).unwrap(), None, "a shipped build mints its own token every launch");
    assert_eq!(launcher_token(Some("1234"), true).unwrap(), None, "a shipped build ignores the variable entirely");
}

#[test]
fn the_launcher_session_token_is_taken_out_of_the_environment() {
    use resume::app::{launcher_token_from_env, SESSION_TOKEN_ENV};
    let t = "5e55".repeat(16);
    std::env::set_var(SESSION_TOKEN_ENV, &t);
    assert_eq!(launcher_token_from_env(false).unwrap(), Some(t), "read once");
    assert!(std::env::var_os(SESSION_TOKEN_ENV).is_none(), "child processes (pdflatex, Brave, claude) must not inherit it");
    std::env::set_var(SESSION_TOKEN_ENV, "5e55".repeat(16));
    assert_eq!(launcher_token_from_env(true).unwrap(), None);
    assert!(std::env::var_os(SESSION_TOKEN_ENV).is_none(), "a shipped build clears it too");
}
