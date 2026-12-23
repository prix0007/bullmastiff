//! summary-follows-title D1/D2: the summary's opening role becomes the job-title headline.
//!
//! `swap_opening` is pure: the first sentence's opening phrase (through its first role-noun run,
//! within 8 words) becomes the headline, a leading article is kept with a/an fixed, and every later
//! word stays as written. The build tests (tectonic and a PDF text backend, like `tests/best.rs`)
//! check the precedence: a job-title headline swaps the chosen summary, a user's per-resume
//! override is never touched, a fixed summary is swapped, a fixed or profile headline leaves the
//! summary as written. Every profile here is fictional (Jordan Sample).

use resume::core::summary_fit::{cache_key, swap_opening, Swap, FORMATTED, NOT_FROM_JOB, NO_OPENING, OWN_TEXT};
use resume::engine::{preview_summary, tailor, tailor_best, Paths, SummaryFit, TailorOpts};
use resume::overrides::Overrides;
use resume::store::SharedStore;
use std::path::{Path, PathBuf};

// ------------------------------------------------------------------ swap_opening (D1)

fn swap(summary: &str, headline: &str) -> Swap {
    swap_opening(summary, headline)
}

/// The swap happened and gave `want`; every word after the opening is the original's own tail.
fn swapped(summary: &str, headline: &str, want: &str) {
    let s = swap(summary, headline);
    assert!(s.swapped, "{summary:?} + {headline:?}: not swapped ({:?})", s.note);
    assert_eq!(s.text, want, "{summary:?} + {headline:?}");
    assert!(s.note.is_none(), "{:?}", s.note);
    assert!(s.text.starts_with(&s.opening), "the opening {:?} starts {:?}", s.opening, s.text);
    let tail = &s.text[s.opening.len()..];
    assert!(summary.ends_with(tail), "later words changed: {tail:?} is not the end of {summary:?}");
}

/// No swap: the text is exactly the summary, with this note.
fn kept(summary: &str, headline: &str, note: &str) {
    let s = swap(summary, headline);
    assert!(!s.swapped, "{summary:?} + {headline:?} swapped to {:?}", s.text);
    assert_eq!(s.text, summary);
    assert_eq!(s.note.as_deref(), Some(note), "{summary:?}");
}

#[test]
fn the_opening_role_becomes_the_headline() {
    swapped(
        "Frontend-focused software engineer with five years of delivering customer websites. Builds dashboards in React.",
        "Frontend Web Development Senior Engineer",
        "Frontend Web Development Senior Engineer with five years of delivering customer websites. Builds dashboards in React.",
    );
    let s = swap("Frontend-focused software engineer with five years of delivering customer websites.", "Frontend Web Development Senior Engineer");
    assert_eq!(s.opening, "Frontend Web Development Senior Engineer");
}

#[test]
fn a_leading_article_is_kept_and_a_an_fixed() {
    swapped("A frontend engineer who ships accessible UIs.", "UI Developer", "A UI Developer who ships accessible UIs.");
    assert_eq!(swap("A frontend engineer who ships accessible UIs.", "UI Developer").opening, "A UI Developer");
    swapped("A data analyst who turns SQL into answers.", "Engineering Analyst", "An Engineering Analyst who turns SQL into answers.");
    swapped("An analyst who turns SQL into answers.", "Frontend Engineer", "A Frontend Engineer who turns SQL into answers.");
    swapped("An engineer who ships.", "iOS Developer", "An iOS Developer who ships.");
    swapped("A designer who codes.", "Unity Developer", "A Unity Developer who codes.");
    swapped("A designer who codes.", "Optimization Engineer", "An Optimization Engineer who codes.");
    // The article's case is kept.
    swapped("an analyst who codes.", "Frontend Engineer", "a Frontend Engineer who codes.");
}

#[test]
fn an_is_chosen_by_the_sound_of_an_acronym() {
    swapped("A software developer who ships.", "SDE II", "An SDE II who ships.");
    swapped("A software developer who ships.", "ML Engineer", "An ML Engineer who ships.");
    swapped("A software developer who ships.", "SRE", "An SRE who ships.");
    swapped("A software developer who ships.", "UI Engineer", "A UI Engineer who ships.");
    swapped("A software developer who ships.", "QA Engineer", "A QA Engineer who ships.");
    swapped("A software developer who ships.", "UX Designer", "A UX Designer who ships.");
}

#[test]
fn an_acronym_opening_is_a_role() {
    swapped("SRE with six years running Kubernetes clusters.", "Platform Engineer", "Platform Engineer with six years running Kubernetes clusters.");
    swapped("Senior SWE focused on web performance.", "Frontend Engineer", "Frontend Engineer focused on web performance.");
}

#[test]
fn with_no_article_none_is_added_and_the_first_letters_case_is_kept() {
    swapped("Data Analyst with 5 years of SQL and dbt.", "Technical Support Engineer", "Technical Support Engineer with 5 years of SQL and dbt.");
    swapped("Frontend developer with 4 years of React.", "data engineer", "Data engineer with 4 years of React.");
}

#[test]
fn a_modifier_with_a_digit_is_not_a_fact() {
    // Web3, L2 and 10x describe the role; they are not facts like "5 years".
    swapped("Web3 frontend engineer building dApps.", "Frontend Engineer", "Frontend Engineer building dApps.");
    swapped("L2 support engineer who resolves escalations.", "Technical Support Engineer", "Technical Support Engineer who resolves escalations.");
    swapped("10x engineer with a taste for tooling.", "Platform Engineer", "Platform Engineer with a taste for tooling.");
    // A number, a number word or a count of time is a fact: never dropped.
    kept("5 frontend engineers led by example.", "Platform Engineer", NO_OPENING);
    kept("12-year frontend engineer with React.", "Platform Engineer", NO_OPENING);
    kept("Five-year frontend engineer with React.", "Platform Engineer", NO_OPENING);
    kept("Ten frontend engineers trained on React.", "Platform Engineer", NO_OPENING);
    kept("10 years frontend engineer with React.", "Platform Engineer", NO_OPENING);
}

#[test]
fn an_acronym_with_punctuation_takes_an_by_its_letters() {
    swapped("A software developer who ships.", "R&D Engineer", "An R&D Engineer who ships.");
    swapped("A software developer who ships.", "M.L. Engineer", "An M.L. Engineer who ships.");
    swapped("A software developer who ships.", "Q/A Engineer", "A Q/A Engineer who ships.");
}

#[test]
fn the_is_kept_as_written() {
    swapped("The backend engineer your team calls at 2am.", "Site Reliability Engineer", "The Site Reliability Engineer your team calls at 2am.");
}

#[test]
fn no_role_noun_in_the_first_8_words_keeps_the_summary() {
    kept("Five years of shipping production React apps for fintech teams. Data engineer by training.", "Frontend Engineer", NO_OPENING);
    kept("Builds fast, accessible and beautiful web interfaces for small teams as a frontend engineer.", "Frontend Engineer", NO_OPENING);
    // A verb that looks like a rank is not a role at the start ("Leads ...").
    kept("Leads frontend teams at Quillfeather Labs, a software engineer by trade.", "Frontend Engineer", NO_OPENING);
    // Facts before the role ("Five years as") are never dropped.
    kept("Five years as a data engineer, shipping pipelines.", "Frontend Engineer", NO_OPENING);
    kept("", "Frontend Engineer", NO_OPENING);
}

#[test]
fn markup_in_the_opening_keeps_the_summary_and_markup_after_it_is_kept() {
    kept("**Frontend engineer** with five years of React.", "Platform Engineer", FORMATTED);
    kept("[Frontend engineer](https://example.com/jordan) with five years.", "Platform Engineer", FORMATTED);
    swapped("Frontend engineer with **five years** of React.", "Platform Engineer", "Platform Engineer with **five years** of React.");
}

#[test]
fn only_the_first_sentence_changes() {
    swapped("Data analyst with 5 years of SQL. Data engineer at heart.", "BI Developer", "BI Developer with 5 years of SQL. Data engineer at heart.");
    swapped("Software engineer! Ships React daily.", "Frontend Engineer", "Frontend Engineer! Ships React daily.");
}

#[test]
fn non_english_role_nouns() {
    swapped("Softwareentwickler mit fünf Jahren Erfahrung in React.", "Frontend-Entwickler", "Frontend-Entwickler mit fünf Jahren Erfahrung in React.");
    swapped("Desarrolladora con cinco años de experiencia en React.", "Ingeniera Frontend", "Ingeniera Frontend con cinco años de experiencia en React.");
    swapped("Développeur web avec cinq ans d'expérience.", "Ingénieur Frontend", "Ingénieur Frontend web avec cinq ans d'expérience.");
}

#[test]
fn a_role_noun_inside_a_descriptive_phrase_takes_the_whole_run() {
    swapped("Engineer-minded designer who prototypes in code.", "Product Designer", "Product Designer who prototypes in code.");
    swapped("Software engineer and designer with five years.", "Frontend Engineer", "Frontend Engineer and designer with five years.");
}

#[test]
fn a_swap_is_idempotent() {
    let once = swap("Frontend-focused software engineer with five years.", "Frontend Web Development Senior Engineer");
    let twice = swap(&once.text, "Frontend Web Development Senior Engineer");
    assert_eq!(twice.text, once.text);
    assert!(twice.swapped);
}

// ------------------------------------------------------------------ builds (D2)

/// The real-shaped summary, in a fictional profile.
const REAL_SHAPED: &str = "Frontend-focused software engineer with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js on top of SQL and dbt models.";
const ROLE: &str = "Frontend Web Development Senior Engineer";

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// The fixture profile (Jordan Sample) with its summaries replaced by `summaries`, in `dir`.
fn profile_with(dir: &Path, summaries: &[&str]) -> PathBuf {
    let raw = std::fs::read_to_string(fixtures().join("profile.toml")).unwrap();
    let start = raw.find("[[summaries]]").unwrap();
    let end = raw.find("[[skills]]").unwrap();
    let block: String = summaries.iter().map(|s| format!("[[summaries]]\ntext = {s:?}\n\n")).collect();
    let out = dir.join("profile.toml");
    std::fs::write(&out, format!("{}{block}{}", &raw[..start], &raw[end..])).unwrap();
    out
}

fn paths(dir: &Path, summaries: &[&str]) -> (Paths, SharedStore) {
    let store = SharedStore::open(&dir.join("resume.db")).unwrap();
    let mut p = Paths::new(&profile_with(dir, summaries), &fixtures().join("lexicon.txt"));
    p.out = dir.join("output");
    p.overrides = Some(store.clone());
    (p, store)
}

fn jd() -> String {
    std::fs::read_to_string(fixtures().join("jd-frontend.txt")).unwrap()
}

fn opts(role: Option<&str>) -> TailorOpts {
    TailorOpts {
        job: "Quillfeather Summary".into(),
        headline: None,
        max_pages: None,
        engine: Default::default(),
        build: Default::default(),
        key: None,
        role: role.map(str::to_string),
        summary_text: None,
    }
}

/// A polish of `original` (as written) toward [`ROLE`] for [`jd`], keyed as the HUD keys it.
fn fit(original: &str, text: &str) -> SummaryFit {
    SummaryFit { key: cache_key(original, ROLE, &jd()), text: text.to_string() }
}

fn pdf_text(pdf: &Path) -> String {
    let reader = resume::core::pdf_text::active().expect("a PDF text backend");
    let t = reader.extract(pdf, &resume::core::pdf_text::Limits::default()).unwrap();
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The printed summary line (its plain text) and its id.
fn summary_line(r: &resume::engine::Report) -> (String, String) {
    let l = r.document.iter().find(|l| l.id.starts_with("summary/")).expect("a summary line");
    (l.id.clone(), l.text.clone())
}

#[test]
fn the_pdf_opens_with_the_job_title_and_every_later_word_is_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let (p, _s) = paths(dir.path(), &[REAL_SHAPED]);
    let o = tailor(&p, &jd(), &opts(Some(ROLE)), &mut |_| {}).unwrap();
    let want = "Frontend Web Development Senior Engineer with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js on top of SQL and dbt models.";
    assert_eq!(summary_line(&o.report).1, want);
    assert_eq!(o.report.summary_origin.as_deref(), Some("role_swap"));
    assert!(o.report.summary_note.is_none());
    assert!(pdf_text(&o.pdf).contains("Frontend Web Development Senior Engineer with five years of delivering"), "the PDF text has the swapped opening");
    // The stored JSON carries the origin; the polish fields are left out while unset.
    let v = serde_json::to_value(&o.report).unwrap();
    assert_eq!(v["summary_origin"], "role_swap");
    assert!(v.get("summary_fit").is_none() && v.get("summary_fit_refused").is_none(), "{v}");
}

#[test]
fn a_headline_not_from_the_job_leaves_the_summary_as_written() {
    let dir = tempfile::tempdir().unwrap();
    let (p, _s) = paths(dir.path(), &[REAL_SHAPED]);
    let o = tailor(&p, &jd(), &opts(None), &mut |_| {}).unwrap();
    assert_eq!(summary_line(&o.report).1, REAL_SHAPED);
    assert_eq!(o.report.summary_origin.as_deref(), Some("profile"));
    assert_eq!(o.report.summary_note.as_deref(), Some(NOT_FROM_JOB));

    // A fixed headline wins over the role: the summary stays as written too.
    let mut fixed = opts(Some(ROLE));
    fixed.headline = Some("Data Analyst (SQL, Python, dbt, Looker)".into());
    let o = tailor(&p, &jd(), &fixed, &mut |_| {}).unwrap();
    assert_eq!(o.report.headline_origin.as_deref(), Some("fixed"));
    assert_eq!(summary_line(&o.report).1, REAL_SHAPED);
    assert_eq!(o.report.summary_origin.as_deref(), Some("profile"));
    assert_eq!(o.report.summary_note.as_deref(), Some(NOT_FROM_JOB));
}

#[test]
fn a_far_role_is_still_mirrored_and_the_facts_are_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let (p, _s) = paths(dir.path(), &[REAL_SHAPED]);
    let o = tailor(&p, &jd(), &opts(Some("Technical Support Engineer")), &mut |_| {}).unwrap();
    let (_, text) = summary_line(&o.report);
    assert!(text.starts_with("Technical Support Engineer with five years of delivering customer websites."), "{text}");
    assert!(text.ends_with("Builds dashboards in React, TypeScript and D3.js on top of SQL and dbt models."));
    assert_eq!(o.report.summary_origin.as_deref(), Some("role_swap"));
}

#[test]
fn an_unsupported_rank_is_in_neither_the_headline_nor_the_summary() {
    let dir = tempfile::tempdir().unwrap();
    let (p, _s) = paths(dir.path(), &[REAL_SHAPED]);
    let o = tailor(&p, &jd(), &opts(Some("Principal UI Engineer")), &mut |_| {}).unwrap();
    assert_eq!(o.report.headline, "UI Engineer");
    assert!(summary_line(&o.report).1.starts_with("UI Engineer with five years"));
    assert!(!pdf_text(&o.pdf).to_lowercase().contains("principal"), "Principal appears nowhere");
}

#[test]
fn no_opening_role_keeps_the_summary_and_says_so() {
    let dir = tempfile::tempdir().unwrap();
    let s = "Five years of shipping production React apps for fintech teams, with SQL and dbt underneath.";
    let (p, _s) = paths(dir.path(), &[s]);
    let o = tailor(&p, &jd(), &opts(Some(ROLE)), &mut |_| {}).unwrap();
    assert_eq!(summary_line(&o.report).1, s);
    assert_eq!(o.report.summary_origin.as_deref(), Some("profile"));
    assert_eq!(o.report.summary_note.as_deref(), Some(NO_OPENING));
}

#[test]
fn the_users_own_override_is_never_swapped() {
    let dir = tempfile::tempdir().unwrap();
    let (p, store) = paths(dir.path(), &[REAL_SHAPED]);
    let mine = "Frontend engineer who writes my own summary for this one resume.";
    let mut o = Overrides::default();
    o.set_text("summary/0", mine).unwrap();
    store.with(|s| s.overrides().put("Quillfeather Summary", &o)).unwrap();
    let out = tailor(&p, &jd(), &opts(Some(ROLE)), &mut |_| {}).unwrap();
    assert_eq!(summary_line(&out.report).1, mine);
    assert_eq!(out.report.summary_origin.as_deref(), Some("profile"));
    assert_eq!(out.report.summary_note.as_deref(), Some(OWN_TEXT));
    // And a polish handed in is ignored for it.
    let mut with_text = opts(Some(ROLE));
    with_text.summary_text = Some(fit(mine, &format!("{ROLE} who writes a polished summary.")));
    let out = tailor(&p, &jd(), &with_text, &mut |_| {}).unwrap();
    assert_eq!(summary_line(&out.report).1, mine);
    assert!(resume::engine::preview_summary(&p, &jd(), &opts(Some(ROLE))).unwrap().is_none(), "no polish for the user's own text");
}

#[test]
fn a_fixed_summary_is_swapped_but_never_polished() {
    let dir = tempfile::tempdir().unwrap();
    let other = "Data analyst with 5 years of SQL, dbt and Looker dashboards for finance teams.";
    let (p, _s) = paths(dir.path(), &[other, REAL_SHAPED]);
    let mut o = opts(Some(ROLE));
    o.build.summary = Some(REAL_SHAPED.into());
    o.summary_text = Some(fit(REAL_SHAPED, &format!("{ROLE} with five years of delivering customer websites.")));
    let out = tailor_best(&p, &jd(), &o, &mut |_| {}).unwrap();
    let (id, text) = summary_line(&out.report);
    assert_eq!(id, "summary/1");
    assert!(text.starts_with("Frontend Web Development Senior Engineer with five years of delivering customer websites. Builds dashboards"), "{text}");
    assert_eq!(out.report.summary_origin.as_deref(), Some("role_swap"));
    assert!(preview_summary(&p, &jd(), &o).unwrap().is_none(), "a fixed summary is never polished");
}

#[test]
fn tailor_best_compares_the_variants_after_the_swap() {
    let dir = tempfile::tempdir().unwrap();
    let other = "Data analyst with 5 years of SQL, dbt and Looker dashboards for finance teams.";
    let (p, _s) = paths(dir.path(), &[other, REAL_SHAPED]);
    let out = tailor_best(&p, &jd(), &opts(Some(ROLE)), &mut |_| {}).unwrap();
    let (_, text) = summary_line(&out.report);
    assert!(text.starts_with(ROLE), "whichever variant won, its summary opens with the title: {text}");
    assert_eq!(out.report.summary_origin.as_deref(), Some("role_swap"));
}

#[test]
fn a_polish_handed_in_is_printed_only_when_it_starts_with_the_opening() {
    let dir = tempfile::tempdir().unwrap();
    let (p, _s) = paths(dir.path(), &[REAL_SHAPED]);
    let preview = preview_summary(&p, &jd(), &opts(Some(ROLE))).unwrap().expect("a jd_title headline and a swapped summary");
    assert_eq!(preview.index, 0);
    assert_eq!(preview.headline, ROLE);
    assert_eq!(preview.original, REAL_SHAPED);
    assert!(preview.swap.swapped && preview.swap.text.starts_with(ROLE));
    assert_eq!(preview.profile.summaries[0].text, preview.swap.text, "the preview's profile has the swapped summary");

    let polished = format!("{ROLE} with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js.");
    let mut o = opts(Some(ROLE));
    o.summary_text = Some(fit(REAL_SHAPED, &polished));
    let out = tailor(&p, &jd(), &o, &mut |_| {}).unwrap();
    assert_eq!(summary_line(&out.report).1, polished);
    assert_eq!(out.report.summary_origin.as_deref(), Some("claude"));

    // One that doesn't open with the title is ignored: the swap is printed.
    o.summary_text = Some(fit(REAL_SHAPED, "Seasoned engineer with five years of delivering customer websites."));
    let out = tailor(&p, &jd(), &o, &mut |_| {}).unwrap();
    assert!(summary_line(&out.report).1.starts_with(ROLE));
    assert_eq!(out.report.summary_origin.as_deref(), Some("role_swap"));

    // No role: no preview.
    assert!(preview_summary(&p, &jd(), &opts(None)).unwrap().is_none());
}

#[test]
fn reports_from_before_read_with_no_summary_origin() {
    let r: resume::engine::Report = serde_json::from_value(serde_json::json!({
        "match_pct": 1.0, "claim_pct": 1.0, "verified_pct": null, "headline": "x", "total_terms": 0, "matched": [], "cut": [], "gaps": [],
        "unknown": [], "trimmed": [], "lost_in_pdf": [], "pages": 1
    }))
    .unwrap();
    assert!(r.summary_origin.is_none() && r.summary_note.is_none() && r.summary_fit.is_none() && r.summary_fit_refused.is_none());
    let fit = resume::engine::SummaryFit { key: "0123456789abcdef".into(), text: "x".into() }; // gitleaks:allow (a fake cache key)
    let v = serde_json::to_value(resume::engine::Report { summary_fit: Some(fit), ..Default::default() }).unwrap();
    assert_eq!(v["summary_fit"], serde_json::json!({"key": "0123456789abcdef", "text": "x"})); // gitleaks:allow (a fake cache key)
}

// ------------------------------------------------------------------ the polish in a build (D3)

#[test]
fn a_polish_is_printed_only_for_the_summary_and_job_it_was_made_for() {
    let dir = tempfile::tempdir().unwrap();
    let (p, store) = paths(dir.path(), &[REAL_SHAPED]);
    let polished = format!("{ROLE} with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js.");
    let mut o = opts(Some(ROLE));
    o.summary_text = Some(fit(REAL_SHAPED, &polished));
    let out = tailor(&p, &jd(), &o, &mut |_| {}).unwrap();
    assert_eq!(summary_line(&out.report).1, polished);
    assert_eq!(out.report.summary_origin.as_deref(), Some("claude"));
    assert_eq!(out.report.summary_fit, o.summary_text, "the engine records the polish it printed");
    assert!(out.report.summary_polish_target, "the printed summary is the one the polish was for");

    // The summary changed after the polish was made (a key for other text): the swap is printed.
    o.summary_text = Some(fit("Frontend-focused software engineer with six years of delivering customer websites.", &polished));
    let out = tailor(&p, &jd(), &o, &mut |_| {}).unwrap();
    assert!(summary_line(&out.report).1.starts_with(&format!("{ROLE} with five years")));
    assert_eq!(out.report.summary_origin.as_deref(), Some("role_swap"));
    assert!(out.report.summary_fit.is_none());

    // Another job description: another key.
    o.summary_text = Some(SummaryFit { key: cache_key(REAL_SHAPED, ROLE, "Another job entirely. React."), text: polished.clone() });
    let out = tailor(&p, &jd(), &o, &mut |_| {}).unwrap();
    assert_eq!(out.report.summary_origin.as_deref(), Some("role_swap"));

    // The user edited this resume's summary while Claude was answering: their text, untouched.
    let mine = "Frontend engineer who writes my own summary for this one resume.";
    let mut ov = Overrides::default();
    ov.set_text("summary/0", mine).unwrap();
    store.with(|s| s.overrides().put("Quillfeather Summary", &ov)).unwrap();
    o.summary_text = Some(fit(REAL_SHAPED, &polished));
    let out = tailor(&p, &jd(), &o, &mut |_| {}).unwrap();
    assert_eq!(summary_line(&out.report).1, mine);
    assert!(out.report.summary_fit.is_none());
}

#[test]
fn the_engine_rechecks_a_polish_before_printing_it() {
    let dir = tempfile::tempdir().unwrap();
    let (p, _s) = paths(dir.path(), &[REAL_SHAPED]);
    let swapped_text = swap(REAL_SHAPED, ROLE).text;
    let mut o = opts(Some(ROLE));
    // An invented number, with the right key and opening: refused.
    o.summary_text = Some(fit(REAL_SHAPED, &format!("{swapped_text} Led a team of 37 engineers.")));
    let out = tailor(&p, &jd(), &o, &mut |_| {}).unwrap();
    assert_eq!(summary_line(&out.report).1, swapped_text);
    assert_eq!(out.report.summary_origin.as_deref(), Some("role_swap"));
    assert!(out.report.summary_fit.is_none());

    // The opening must end at a word boundary: "...Senior Engineering" is not "...Senior Engineer".
    o.summary_text = Some(fit(REAL_SHAPED, &format!("{ROLE}ing lead with five years of delivering customer websites, building React and TypeScript dashboards.")));
    let out = tailor(&p, &jd(), &o, &mut |_| {}).unwrap();
    assert_eq!(summary_line(&out.report).1, swapped_text);
    assert_eq!(out.report.summary_origin.as_deref(), Some("role_swap"));
}

#[test]
fn tailor_best_chooses_on_the_swapped_text_and_prints_the_polish_only_for_its_summary() {
    let dir = tempfile::tempdir().unwrap();
    let other = "Data analyst with 5 years of SQL, dbt and Looker dashboards for finance teams.";
    let (p, _s) = paths(dir.path(), &[other, REAL_SHAPED]);
    let preview = preview_summary(&p, &jd(), &opts(Some(ROLE))).unwrap().expect("a polish target");
    let plain = tailor_best(&p, &jd(), &opts(Some(ROLE)), &mut |_| {}).unwrap();
    assert!(plain.report.summary_fit.is_none());

    // An honest polish that leaves out JD skills: it must not change how the variants score.
    let polished = if preview.index == 1 {
        format!("{ROLE} with five years of delivering customer websites. Builds dashboards on top of SQL and dbt models.")
    } else {
        format!("{ROLE} with 5 years of SQL and dbt for finance teams.")
    };
    let mut o = opts(Some(ROLE));
    o.summary_text = Some(SummaryFit { key: cache_key(&preview.original, ROLE, &jd()), text: polished.clone() });
    assert!(resume::ai::summary_fit::check(&preview.fit_input(&jd()), &polished).is_none(), "the test polish is honest");
    let out = tailor_best(&p, &jd(), &o, &mut |_| {}).unwrap();
    let scores = |r: &resume::engine::Report| r.rounds.iter().map(|x| (x.label.clone(), format!("{:.4}", x.score), x.best)).collect::<Vec<_>>();
    assert_eq!(scores(&out.report), scores(&plain.report), "the variants are compared on the swapped text alone");
    let (id, text) = summary_line(&out.report);
    assert_eq!(id, summary_line(&plain.report).0, "the same variant wins");
    if id == format!("summary/{}", preview.index) {
        assert_eq!(text, polished);
        assert_eq!(out.report.summary_origin.as_deref(), Some("claude"));
        assert_eq!(out.report.summary_fit, o.summary_text);
        assert!(out.report.summary_polish_target);
    } else {
        assert!(text.starts_with(ROLE));
        assert_eq!(out.report.summary_origin.as_deref(), Some("role_swap"));
        assert!(out.report.summary_fit.is_none(), "a polish for another summary is never recorded");
        assert!(!out.report.summary_polish_target);
    }
}

// ------------------------------------------------------------------ the polish allow-list (D3)
//
// The polish is printed without review, so it may only reorder, trim and merge the summary's own
// words (after the swapped opening) and a few function words. Every attack a review reproduced is
// refused here with its reason; honest rewrites are used.

use resume::core::summary_fit::{polish_problem, FUNCTION_WORDS};

const BASE: &str = "Frontend-focused software engineer with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js. Owns the Ledgerline dashboard suite end to end.";
const H: &str = "Frontend Web Development Senior Engineer";

/// A fictional profile (Jordan Sample) whose headlines and titles say no rank.
fn rankless_profile() -> resume::profile::Profile {
    serde_json::from_value(serde_json::json!({
        "basics": {"name": "Jordan Sample", "first_name": "Jordan", "phone": "+1 555 0100", "email": "jordan@example.com"},
        "headlines": ["Senior Frontend Engineer"],
        "summaries": [{"text": BASE}],
        "experience": [{"title": "Senior Frontend Engineer", "company": "Quillfeather Labs", "location": "Remote", "dates": "2021 -- 2024",
            "bullets": [{"text": "Built the Ledgerline dashboard suite in React, used by 40 finance analysts"}]}],
    }))
    .unwrap()
}

fn problem(summary: &str, headline: &str, answer: &str) -> Option<String> {
    let s = swap_opening(summary, headline);
    assert!(s.swapped, "{summary:?}");
    polish_problem(answer, &s, &rankless_profile())
}

fn refused_with(summary: &str, headline: &str, answer: &str, why: &str) {
    let got = problem(summary, headline, answer);
    let reason = got.unwrap_or_else(|| panic!("{answer:?} was accepted"));
    assert!(reason.contains(why), "{answer:?}: {reason:?} should say {why:?}");
}

#[test]
fn an_honest_polish_reorders_trims_and_merges_the_summarys_own_words() {
    for a in [
        format!("{H} with five years of delivering customer websites. Owns the Ledgerline dashboard suite end to end. Builds dashboards in React, TypeScript and D3.js."),
        format!("{H} with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js."),
        format!("{H} with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js and owns the Ledgerline dashboard suite end to end."),
        format!("{H} who builds dashboards in React, TypeScript and D3.js, with five years of delivering customer websites, and owns the Ledgerline dashboard suite end to end."),
    ] {
        assert_eq!(problem(BASE, H, &a), None, "{a:?}");
    }
    // A rank word the summary uses as a verb stays where it was.
    let led = "Frontend-focused software engineer with five years of delivering customer websites. Builds dashboards in React. I lead the design system work at Quillfeather Labs.";
    assert_eq!(problem(led, H, &format!("{H} with five years of delivering customer websites. I lead the design system work at Quillfeather Labs. Builds dashboards in React.")), None);
}

#[test]
fn a_word_the_summary_never_wrote_is_refused_and_named() {
    let a = format!("{H} with five years of delivering customer websites. Builds dashboards and temporal workflows in React, TypeScript and D3.js at stripe. Owns the Ledgerline dashboard suite.");
    assert_eq!(problem(BASE, H, &a).as_deref(), Some("adds words not in your summary: temporal, workflows, stripe"));
    for (bad, word) in [
        (format!("{H} with a decade of shipping production software. Builds dashboards in React, TypeScript and D3.js. Owns the Ledgerline dashboard suite end to end."), "decade"),
        (format!("{H} with five years of delivering customer websites. Builds a fivefold faster UI in React, TypeScript and D3.js. Owns the Ledgerline dashboard suite end to end."), "fivefold"),
        (format!("{H} with five years of delivering customer websites. Google-trained, builds dashboards in React, TypeScript and D3.js. Owns the Ledgerline dashboard suite end to end."), "google"),
        (format!("{H} and data scientist with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js. Owns the Ledgerline suite end to end."), "scientist"),
        (format!("{H} with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js. Led a team of engineers."), "led"),
        (format!("{H} with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js. Owns the Ledgerline dashboard suite, used by 40 finance analysts."), "used"),
        (format!("{H} with five years of delivering customer websites, building dashboards in React, TypeScript and D3.js and owning the Ledgerline dashboard suite end to end."), "building"),
        (format!("{H} with over five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js. Owns the Ledgerline dashboard suite end to end."), "over"),
    ] {
        refused_with(BASE, H, &bad, word);
    }
}

#[test]
fn the_headlines_words_are_not_the_summarys() {
    let h = "Frontend Engineer, Kubernetes & AWS";
    let a = format!("{h} with five years of delivering customer websites. Builds dashboards in React, TypeScript, Kubernetes and AWS. Owns the Ledgerline dashboard suite end to end.");
    refused_with(BASE, h, &a, "kubernetes, aws");
}

#[test]
fn a_number_must_be_written_as_the_summary_writes_it() {
    let s = "Frontend-focused software engineer with 1.5 years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js for 40 analysts.";
    refused_with(s, H, &format!("{H} with 5 years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js for 40 analysts."), "5");
    assert_eq!(problem(s, H, &format!("{H} with 1.5 years of delivering customer websites. Builds dashboards for 40 analysts in React, TypeScript and D3.js.")), None);
}

#[test]
fn lookalike_and_hidden_characters_are_refused() {
    refused_with(BASE, H, &format!("{H} with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js. Owns the Ledgerline dashboard suite end to end as a \u{0455}taff-level owner."), "letters from another script");
    refused_with(BASE, H, &format!("{H} with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js. Owns the Ledgerline dashboard suite end\u{200B} to end."), "hidden characters");
}

#[test]
fn an_unsupported_rank_the_summary_uses_in_another_sense_stays_in_that_sense() {
    let led = "Frontend-focused software engineer with five years of delivering customer websites. Builds dashboards in React and TypeScript. I lead the design system team at Quillfeather Labs.";
    // Moved next to "team": a team lead now.
    refused_with(led, H, &format!("{H} and design system team lead with five years of delivering customer websites. Builds dashboards in React and TypeScript at Quillfeather Labs."), "adds a rank");
    // Said twice.
    refused_with(led, H, &format!("{H} with five years of delivering customer websites. I lead dashboards in React and TypeScript. I lead the design system team at Quillfeather Labs."), "adds a rank");
    // Next to a role noun.
    let staff = "Frontend-focused software engineer with five years of delivering customer websites. Builds dashboards in React and TypeScript with staff designers and engineer peers.";
    refused_with(staff, H, &format!("{H} and staff engineer with five years of delivering customer websites. Builds dashboards in React and TypeScript with designers and peers."), "adds a rank");
    let head = "Frontend-focused software engineer with five years of delivering customer websites. Builds dashboards in React and TypeScript. Keeps a cool head on the design system.";
    refused_with(head, H, &format!("{H}, head of the design system, with five years of delivering customer websites. Builds dashboards in React and TypeScript. Keeps a cool system."), "adds a rank");
}

#[test]
fn the_opening_ends_at_a_word_boundary() {
    let a = format!("{H}ing Manager with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js. Owns the Ledgerline dashboard suite end to end.");
    refused_with(BASE, H, &a, "doesn't start with");
    let short = swap_opening("Software engineer with five years of delivering customer websites and React dashboards.", "Frontend Engineer");
    let a = "Frontend Engineering Manager with five years of delivering customer websites and React dashboards.";
    assert!(polish_problem(a, &short, &rankless_profile()).is_some_and(|r| r.starts_with("doesn't start with")), "Engineer is not Engineering");
}

#[test]
fn the_function_words_are_few_and_name_no_fact() {
    assert!(FUNCTION_WORDS.len() <= 40, "{FUNCTION_WORDS:?}");
    // "at" may stay: alone it names nothing, the place after it must still be the summary's word.
    for w in ["not", "no", "never", "over", "led", "lead", "team", "senior", "staff", "head", "years", "decade"] {
        assert!(!FUNCTION_WORDS.contains(&w), "{w} is not a function word");
    }
}

#[test]
fn no_preview_when_the_summary_is_off_or_the_jd_has_no_known_keywords() {
    let dir = tempfile::tempdir().unwrap();
    let (p, _s) = paths(dir.path(), &[REAL_SHAPED]);
    assert!(preview_summary(&p, &jd(), &opts(Some(ROLE))).unwrap().is_some());
    let mut off = opts(Some(ROLE));
    off.build.sections = Some(resume::build_options::Sections { summary: false, ..Default::default() });
    assert!(preview_summary(&p, &jd(), &off).unwrap().is_none(), "no summary printed: no polish to pay for");
    assert!(preview_summary(&p, "We bake bread and sell cakes.", &opts(Some(ROLE))).unwrap().is_none(), "the build would fail: no polish to pay for");
}

#[test]
fn the_polish_input_does_not_add_the_headline_to_the_facts() {
    let lex = resume::keywords::Lexicon::load(&fixtures().join("lexicon.txt"), &[]).unwrap();
    let h = "Frontend Engineer, Kubernetes & AWS";
    let s = swap_opening(BASE, h);
    let mut p = rankless_profile();
    p.summaries[0].text = s.text.clone();
    let f = resume::ai::summary_fit::FitInput { profile: &p, index: 0, swap: &s, headline: h, jd: "Frontend Engineer, Kubernetes & AWS\nWe use Kubernetes.", lex: &lex };
    let inp = resume::ai::summary_fit::input(&f).unwrap();
    assert!(!inp.facts[0].names.contains("Kubernetes"), "the headline is not a fact source: {:?}", inp.facts[0].names);
}

#[test]
fn a_leading_level_word_is_part_of_the_opening_not_its_end() {
    for (summary, want) in [
        ("Senior frontend engineer with five years of React.", "Frontend Web Development Senior Engineer with five years of React."),
        ("Senior software engineer who ships accessible UIs.", "Frontend Web Development Senior Engineer who ships accessible UIs."),
        ("Lead frontend developer with a taste for tooling.", "Frontend Web Development Senior Engineer with a taste for tooling."),
        ("Senior 3D graphics engineer with five years of WebGL.", "Frontend Web Development Senior Engineer with five years of WebGL."),
    ] {
        assert_eq!(swap_opening(summary, ROLE).text, want, "{summary}");
    }
}

// ------------------------------------------------------------------ the rewrite brings in the profile (summary-aligns-with-jd)
//
// Each sentence after the opening comes from one place: the summary, one bullet, or the listed
// skills. Two true lines are never spliced into one claim.

fn aligned_profile() -> resume::profile::Profile {
    serde_json::from_value(serde_json::json!({
        "basics": {"name": "Jordan Sample", "first_name": "Jordan", "phone": "+1 555 0100", "email": "jordan@example.com"},
        "headlines": ["Senior Frontend Engineer"],
        "summaries": [{"text": BASE}],
        "skills": [{"category": "Tools", "items": ["GraphQL", "Docker", "Core Web Vitals", "Go"]}],
        "experience": [{"title": "Senior Frontend Engineer", "company": "Quillfeather Labs", "location": "Remote", "dates": "2021 -- 2024",
            "bullets": [
                {"text": "Led the accessibility audit of the checkout page, fixing 120 issues in 3 months"},
                {"text": "Cut page load time by 35% by moving charts to lazy loading"},
                {"text": "Migrated billing to Stripe", "hidden": true}
            ]}],
    }))
    .unwrap()
}

fn aligned(rest: &str) -> Option<String> {
    let s = swap_opening(BASE, H);
    polish_problem(&format!("{H} with five years of delivering customer websites. {rest}"), &s, &aligned_profile())
}

#[test]
fn a_sentence_may_come_from_one_bullet_or_the_listed_skills() {
    for rest in [
        "Led the accessibility audit of the checkout page, fixing 120 issues in 3 months.",
        "Builds dashboards in React, TypeScript and D3.js. Cut page load time by 35%.",
        "Builds dashboards in React, TypeScript and D3.js. Also works with GraphQL, Docker and Core Web Vitals.",
    ] {
        assert_eq!(aligned(rest), None, "{rest}");
    }
}

#[test]
fn two_true_lines_are_never_spliced_into_one_claim() {
    for (rest, word) in [
        // A bullet's verb on the summary's object, and a bullet's result on the summary's work.
        ("Led the Ledgerline dashboard suite end to end. Builds dashboards in React.", "led"),
        ("Builds dashboards in React, TypeScript and D3.js, fixing 120 issues in 3 months.", "fixing"),
        // Two bullets in one sentence.
        ("Led the accessibility audit of the checkout page and cut page load time by 35%.", "audit"),
        // A listed skill inside a claim it was never part of.
        ("Builds dashboards in React, TypeScript, D3.js and GraphQL. Owns the Ledgerline suite.", "graphql"),
        // A bullet hidden for this resume.
        ("Builds dashboards in React, TypeScript and D3.js. Migrated billing to Stripe.", "stripe"),
        // Not a listed skill; and "Go" is not a word inside another.
        ("Builds dashboards in React, TypeScript and D3.js. Also works with Kubernetes and Docker.", "kubernetes"),
        ("Builds dashboards in React, TypeScript and D3.js. Also works with Google.", "google"),
    ] {
        let got = aligned(rest).unwrap_or_else(|| panic!("{rest:?} was accepted"));
        assert!(got.starts_with("adds words not in your summary") && got.contains(word), "{rest:?}: {got:?}");
    }
}

#[test]
fn a_bullets_number_keeps_its_place() {
    // 3 and 120 are both the bullet's, swapped.
    let got = aligned("Led the accessibility audit of the checkout page, fixing 3 issues in 120 months.");
    assert!(got.is_some(), "a figure moved to another claim was accepted");
}

#[test]
fn the_request_carries_the_bullets_and_skills_that_fit_the_whole_jd() {
    let lex = resume::keywords::Lexicon::load(&fixtures().join("lexicon.txt"), &["GraphQL".into(), "Docker".into(), "Stripe".into()]).unwrap();
    let s = swap_opening(BASE, H);
    let mut p = aligned_profile();
    p.summaries[0].text = s.text.clone();
    p.experience[0].bullets[0].text = "Moved the checkout page to GraphQL".into();
    // The skill is named only past the excerpt's 2,000 characters.
    let jd = format!("{H}\n{}\nYou know GraphQL and Stripe.", "We care about people. ".repeat(150));
    let f = resume::ai::summary_fit::FitInput { profile: &p, index: 0, swap: &s, headline: H, jd: &jd, lex: &lex };
    let e = resume::ai::summary_fit::input(&f).unwrap().evidence;
    assert!(e.contains("Listed skills this job asks for: GraphQL\n"), "{e}");
    assert!(e.contains("- Moved the checkout page to GraphQL"), "{e}");
    assert!(!e.contains("Docker") && !e.contains("Stripe"), "only what fits, never a hidden bullet: {e}");
}
