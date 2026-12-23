//! jd-title-headline D3: the headline is the job's own title, minus ranks the profile doesn't
//! support (`engine::headline_for`), with fixed > role > profile precedence and the origin
//! recorded in the report. Build tests need tectonic and a PDF text backend, like `tests/best.rs`.
//! Every profile here is fictional (Jordan Sample).

use resume::build_options::BuildOptions;
use resume::engine::{build_role, headline_for, tailor, tailor_best, Paths, Source, TailorOpts};
use resume::profile::Profile;
use std::path::PathBuf;

// ------------------------------------------------------------------ headline_for

/// A fictional profile with these headlines and experience titles.
fn profile(headlines: &[&str], titles: &[&str]) -> Profile {
    let mut s = format!("headlines = [{}]\n\n", headlines.iter().map(|h| format!("{h:?}")).collect::<Vec<_>>().join(", "));
    s += "[basics]\nname = \"Jordan Sample\"\nfirst_name = \"Jordan\"\nphone = \"555-0100\"\nemail = \"jordan@example.com\"\n\n";
    for t in titles {
        s += &format!("[[experience]]\ntitle = {t:?}\ncompany = \"Quillfeather Labs\"\nlocation = \"Springfield\"\ndates = \"2020 -- 2024\"\n\n");
    }
    toml::from_str(&s).unwrap()
}

/// The fixture-like profile: Senior is supported, no other rank is.
fn analyst() -> Profile {
    profile(&["Data Analyst (SQL, Python)", "Senior Data Analyst (SQL, dbt)"], &["Senior Data Analyst", "Data Analyst", "Analytics Intern"])
}

fn h(role: &str, p: &Profile) -> Option<(String, Vec<String>)> {
    headline_for(role, p)
}

fn some(s: &str, removed: &[&str]) -> Option<(String, Vec<String>)> {
    Some((s.to_string(), removed.iter().map(|r| r.to_string()).collect()))
}

#[test]
fn a_role_without_ranks_is_kept_word_for_word() {
    let p = analyst();
    assert_eq!(h("Frontend Web Development Senior Engineer", &p), some("Frontend Web Development Senior Engineer", &[]));
    assert_eq!(h("  Sr. Software Development Engineer  ", &p), some("Sr. Software Development Engineer", &[]));
    assert_eq!(h("Senior Frontend-Softwareentwickler", &p), some("Senior Frontend-Softwareentwickler", &[]));
    assert_eq!(h("SDE3 (Web Platform Developer)", &p), some("SDE3 (Web Platform Developer)", &[]));
    assert_eq!(h("Forward Deployed Engineer, GenAI", &p), some("Forward Deployed Engineer, GenAI", &[]));
}

#[test]
fn unsupported_ranks_are_removed_and_reported_as_written() {
    let p = analyst();
    assert_eq!(h("Staff Frontend Engineer", &p), some("Frontend Engineer", &["Staff"]));
    assert_eq!(h("Principal UI Engineer", &p), some("UI Engineer", &["Principal"]));
    assert_eq!(h("Senior Staff Software Engineer", &p), some("Senior Software Engineer", &["Staff"]));
    assert_eq!(h("Lead Software Engineer", &p), some("Software Engineer", &["Lead"]));
    assert_eq!(h("Distinguished Engineer", &p), some("Engineer", &["Distinguished"]));
    assert_eq!(h("STAFF data engineer", &p), some("data engineer", &["STAFF"]));
    assert_eq!(h("Principal/Staff Engineer", &p), some("Engineer", &["Principal", "Staff"]));
    assert_eq!(h("Frontend Engineer (Tech Lead)", &p), some("Frontend Engineer", &["Tech Lead"]));
}

#[test]
fn ranks_go_with_their_joining_words() {
    let p = analyst();
    assert_eq!(h("Senior UI Developer, Vice President", &p), some("Senior UI Developer", &["Vice President"]));
    assert_eq!(h("VP, Senior Frontend Engineer", &p), some("Senior Frontend Engineer", &["VP"]));
    assert_eq!(h("Senior Frontend Engineer - Staff", &p), some("Senior Frontend Engineer", &["Staff"]));
    assert_eq!(h("Director of Platform Engineering, Software Engineer", &p), some("Platform Engineering, Software Engineer", &["Director"]));
}

#[test]
fn nothing_or_no_role_noun_left_falls_back_to_the_profile() {
    let p = analyst();
    assert_eq!(h("Head of Frontend", &p), None);
    assert_eq!(h("Engineering Manager", &p), None);
    assert_eq!(h("Director of Engineering", &p), None);
    assert_eq!(h("VP, Frontend Engineering", &p), None);
    assert_eq!(h("Chief Technology Officer", &p), None);
    assert_eq!(h("Staff", &p), None);
    assert_eq!(h("", &p), None);
    assert_eq!(h("   ", &p), None);
}

#[test]
fn ranks_are_whole_words_only() {
    let p = analyst();
    assert_eq!(h("Staffing Data Analyst", &p), some("Staffing Data Analyst", &[]));
    assert_eq!(h("Leadership Programs Analyst", &p), some("Leadership Programs Analyst", &[]));
    assert_eq!(h("Headless CMS Developer", &p), some("Headless CMS Developer", &[]));
}

#[test]
fn a_rank_in_a_profile_headline_or_title_is_supported() {
    // In an experience title.
    let p = profile(&["Frontend Engineer (React)"], &["Staff Engineer", "Software Engineer"]);
    assert_eq!(h("Staff Frontend Engineer", &p), some("Staff Frontend Engineer", &[]));
    assert_eq!(h("Principal Frontend Engineer", &p), some("Frontend Engineer", &["Principal"]));
    // In a headline, any case.
    let p = profile(&["tech lead (React, TypeScript)"], &["Software Engineer"]);
    assert_eq!(h("Lead Frontend Engineer", &p), some("Lead Frontend Engineer", &[]));
    // A supported rank is a role noun on its own.
    let p = profile(&["Engineering Manager"], &["Engineering Manager"]);
    assert_eq!(h("Engineering Manager, Payments", &p), some("Engineering Manager, Payments", &[]));
    // Head of / Vice President need the profile to say them too.
    let p = profile(&["Head of Frontend"], &["Vice President, Engineering"]);
    assert_eq!(h("Head of Frontend Engineering, Vice President", &p), some("Head of Frontend Engineering, Vice President", &[]));
}

#[test]
fn headline_for_never_adds_a_word() {
    let p = analyst();
    for role in [
        "Staff Frontend Engineer",
        "Senior UI Developer, Vice President",
        "Principal/Staff Engineer",
        "Lead Software Engineer - Payments",
        "Frontend Engineer (Tech Lead)",
        "Senior Staff Software Engineer, Platform",
        "Distinguished Engineer & Chief Architect",
    ] {
        if let Some((out, removed)) = h(role, &p) {
            let words = |s: &str| s.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect::<Vec<_>>();
            let have = words(role);
            for w in words(&out) {
                assert!(have.contains(&w), "{role:?} -> {out:?} added {w:?}");
            }
            for r in &removed {
                assert!(!words(&out).contains(&r.to_lowercase()), "{role:?} -> {out:?} still has {r:?}");
            }
        }
    }
}

#[test]
fn non_english_role_nouns_count() {
    // E11 language rows: the JD's own words are the headline.
    let p = analyst();
    assert_eq!(h("Développeur Frontend", &p), some("Développeur Frontend", &[]));
    assert_eq!(h("Desarrollador Frontend", &p), some("Desarrollador Frontend", &[]));
    assert_eq!(h("Ingeniero de Software", &p), some("Ingeniero de Software", &[]));
    assert_eq!(h("Desenvolvedor Front-end", &p), some("Desenvolvedor Front-end", &[]));
    assert_eq!(h("Staff Développeur Frontend", &p), some("Développeur Frontend", &["Staff"]));
}

#[test]
fn a_rank_word_inside_a_trade_term_falls_back_instead_of_changing_the_role() {
    // "Lead Generation" is a trade, not a rank: removing "Lead" would print a role the job never
    // named ("Generation Specialist"), so the profile headline is used.
    let p = analyst();
    assert_eq!(h("Lead Generation Specialist", &p), None);
    assert_eq!(h("Senior Lead Gen Analyst", &p), None);
    // With the rank supported the role is kept as written.
    let p = profile(&["Growth Marketer"], &["Lead Generation Specialist"]);
    assert_eq!(h("Lead Generation Specialist", &p), some("Lead Generation Specialist", &[]));
    // A real Lead rank is still removed.
    assert_eq!(h("Lead Software Engineer", &analyst()), some("Software Engineer", &["Lead"]));
}

#[test]
fn ranks_glued_to_punctuation_are_removed_with_their_compound() {
    // A rank joined to other characters by '-', '+', '.', brackets or quotes is still a whole word:
    // the compound that holds it goes, so no unsupported rank reaches the PDF.
    let p = analyst();
    assert_eq!(h("Staff-Level Frontend Engineer", &p), some("Frontend Engineer", &["Staff-Level"]));
    assert_eq!(h("Staff-level Frontend Engineer", &p), some("Frontend Engineer", &["Staff-level"]));
    assert_eq!(h("Lead-Software Engineer", &p), some("Engineer", &["Lead-Software"]));
    assert_eq!(h("Staff+ Engineer", &p), some("Engineer", &["Staff+"]));
    assert_eq!(h("Staff+ Software Engineer", &p), some("Software Engineer", &["Staff+"]));
    assert_eq!(h("Tech-Lead Frontend Engineer", &p), some("Frontend Engineer", &["Tech-Lead"]));
    assert_eq!(h("Sr.Staff Engineer", &p), some("Engineer", &["Sr.Staff"]));
    assert_eq!(h("Engineer III-Lead", &p), some("Engineer", &["III-Lead"]));
    assert_eq!(h("Senior Engineer [Staff]", &p), some("Senior Engineer", &["[Staff]"]));
    assert_eq!(h("\"Staff\" Engineer", &p), some("Engineer", &["\"Staff\""]));
    assert_eq!(h("Staff's Engineer", &p), some("Engineer", &["Staff's"]));
    assert_eq!(h("Vice-President, Frontend Developer", &p), some("Frontend Developer", &["Vice-President"]));
    assert_eq!(h("Principal-Engineer", &p), None);
    assert_eq!(h("Staff.Engineer", &p), None);
    assert_eq!(h("VP-Engineering", &p), None);
    // A trade term written with a hyphen still falls back.
    assert_eq!(h("Lead-Generation Specialist", &p), None);
    // Supported ranks in compounds are kept, and a compound in the profile supports its rank.
    let p = profile(&["Staff Engineer"], &["Software Engineer"]);
    assert_eq!(h("Staff+ Engineer", &p), some("Staff+ Engineer", &[]));
    let p = profile(&["Tech-Lead (React)"], &["Software Engineer"]);
    assert_eq!(h("Lead Frontend Engineer", &p), some("Lead Frontend Engineer", &[]));
    // The report's note sees them too.
    assert_eq!(resume::core::headline::unsupported_ranks("Principal-Engineer", &analyst()), vec!["Principal-Engineer".to_string()]);
    assert_eq!(resume::core::headline::unsupported_ranks("Staff+ Engineer", &analyst()), vec!["Staff+".to_string()]);
}

#[test]
fn bare_head_and_abbreviated_ranks_are_removed() {
    let p = analyst();
    assert_eq!(h("Frontend Head", &p), None);
    assert_eq!(h("Head, Frontend Developer", &p), some("Frontend Developer", &["Head"]));
    assert_eq!(h("Head - Frontend Engineering", &p), None);
    assert_eq!(h("SVP Software Engineer", &p), some("Software Engineer", &["SVP"]));
    assert_eq!(h("AVP - Java Developer", &p), some("Java Developer", &["AVP"]));
    assert_eq!(h("EVP, Frontend Developer", &p), some("Frontend Developer", &["EVP"]));
    assert_eq!(h("V.P. Engineering Developer", &p), some("Engineering Developer", &["V.P."]));
    assert_eq!(h("Senior Dir. Engineer", &p), some("Senior Engineer", &["Dir."]));
    assert_eq!(h("Assistant Vice President, Java Developer", &p), some("Java Developer", &["Assistant Vice President"]));
    assert_eq!(h("Senior Vice President, Java Developer", &p), some("Java Developer", &["Senior Vice President"]));
    assert_eq!(h("Engineering Mgr", &p), None);
    // A lower vice-president rank does not support a higher one, and the other way round.
    let p = profile(&["Assistant Vice President, Engineering"], &["Software Engineer"]);
    assert_eq!(h("AVP - Java Developer", &p), some("AVP - Java Developer", &[]));
    assert_eq!(h("Senior UI Developer, Vice President", &p), some("Senior UI Developer", &["Vice President"]));
    let p = profile(&["Vice President, Engineering"], &["Software Engineer"]);
    assert_eq!(h("SVP Software Engineer", &p), some("Software Engineer", &["SVP"]));
    assert_eq!(h("VP Software Engineer", &p), some("VP Software Engineer", &[]));
    // Words that only start like a rank are not one.
    let p = analyst();
    assert_eq!(h("Headless CMS Developer", &p), some("Headless CMS Developer", &[]));
    assert_eq!(h("Directory Services Engineer", &p), some("Directory Services Engineer", &[]));
}

#[test]
fn invisible_lookalike_and_fullwidth_ranks_are_caught() {
    let p = analyst();
    assert_eq!(h("Sta\u{AD}ff Engineer", &p), some("Engineer", &["Staff"]));
    assert_eq!(h("Sta\u{200B}ff Frontend Engineer", &p), some("Frontend Engineer", &["Staff"]));
    assert_eq!(h("Prin\u{2060}cipal UI Engineer", &p), some("UI Engineer", &["Principal"]));
    assert_eq!(h("\u{FF33}\u{FF54}\u{FF41}\u{FF46}\u{FF46} Engineer", &p), some("Engineer", &["Staff"]));
    assert_eq!(h("PR\u{130}NCIPAL ENGINEER", &p), some("ENGINEER", &["PR\u{130}NCIPAL"]));
    // Mixed Latin and Cyrillic or Greek letters in one word: never printed, the profile is used.
    assert_eq!(h("\u{405}taff Engineer", &p), None);
    assert_eq!(h("St\u{3B1}ff Engineer", &p), None);
    // Invisible characters never reach the headline.
    assert_eq!(h("Front\u{AD}end Engin\u{FEFF}eer", &p), some("Frontend Engineer", &[]));
}

// ------------------------------------------------------------------ build_role

#[test]
fn build_role_uses_a_derived_or_user_role_and_else_cleans_the_listing_title() {
    let src = Source { url: "https://example.com/job/1".into(), strategy: "jsonld".into(), title: Some("Staff Frontend Engineer".into()), company: Some("Quillfeather Labs".into()), quality: 1.0, checks: vec![] };
    // A role the mission already has (derived or the user's) wins over the listing.
    assert_eq!(build_role(Some("Senior Frontend Engineer"), Some("user"), Some(&src)).as_deref(), Some("Senior Frontend Engineer"));
    // Derived as none, or cleared by the user: no role, never the listing title.
    assert_eq!(build_role(None, Some("none"), Some(&src)), None);
    assert_eq!(build_role(None, Some("user"), Some(&src)), None);
    // Never derived: the listing title, cleaned.
    assert_eq!(build_role(None, None, Some(&src)).as_deref(), Some("Staff Frontend Engineer"));
    // Nothing at all.
    assert_eq!(build_role(None, None, None), None);
}

// ------------------------------------------------------------------ builds

fn paths(out: &std::path::Path) -> Paths {
    let f = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let mut p = Paths::new(&f.join("profile.toml"), &f.join("lexicon.txt"));
    p.out = out.to_path_buf();
    p
}

fn jd() -> String {
    std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/jd-frontend.txt")).unwrap()
}

fn opts(role: Option<&str>) -> TailorOpts {
    TailorOpts { job: "Quillfeather Frontend".into(), headline: None, max_pages: None, engine: Default::default(), build: Default::default(), key: None, role: role.map(str::to_string), summary_text: None }
}

/// The PDF's text layer with whitespace collapsed.
fn pdf_text(pdf: &std::path::Path) -> String {
    let reader = resume::core::pdf_text::active().expect("a PDF text backend");
    let t = reader.extract(pdf, &resume::core::pdf_text::Limits::default()).unwrap();
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn has_word(text: &str, word: &str) -> bool {
    let re = regex::Regex::new(&format!(r"(?i)\b{}\b", regex::escape(word))).unwrap();
    re.is_match(text)
}

#[test]
fn a_role_is_printed_word_for_word() {
    let dir = tempfile::tempdir().unwrap();
    let role = "Frontend Web Development Senior Engineer";
    let o = tailor(&paths(dir.path()), &jd(), &opts(Some(role)), &mut |_| {}).unwrap();
    assert_eq!(o.report.headline, role);
    assert_eq!(o.report.headline_origin.as_deref(), Some("jd_title"));
    assert!(o.report.headline_removed.is_empty());
    assert!(pdf_text(&o.pdf).contains(role), "the PDF text has the role headline");
}

#[test]
fn an_unsupported_rank_never_reaches_the_pdf() {
    let dir = tempfile::tempdir().unwrap();
    let mut log = vec![];
    let o = tailor_best(&paths(dir.path()), &jd(), &opts(Some("Staff Frontend Engineer")), &mut |l| log.push(l)).unwrap();
    let r = &o.report;
    assert_eq!(r.headline, "Frontend Engineer");
    assert_eq!(r.headline_origin.as_deref(), Some("jd_title"));
    assert_eq!(r.headline_removed, vec!["Staff".to_string()]);
    let text = pdf_text(&o.pdf);
    assert!(text.contains("Frontend Engineer"));
    assert!(!has_word(&text, "Staff"), "Staff appears in the PDF text: {text}");
    // The headline came from the role, so round 1 varies the summary only.
    assert!(r.rounds.iter().filter(|x| x.round == 1).all(|x| x.label == "baseline" || x.label.starts_with("headline #1 ")), "{:?}", r.rounds);
    // The stored JSON carries the origin and the removed ranks.
    let json = serde_json::to_value(r).unwrap();
    assert_eq!(json["headline_origin"], "jd_title");
    assert_eq!(json["headline_removed"], serde_json::json!(["Staff"]));
    // Nothing removed: the field is left out (read as []), as is the origin of older builds.
    assert!(serde_json::to_value(resume::engine::Report::default()).unwrap().get("headline_removed").is_none());
    assert!(serde_json::to_value(resume::engine::Report::default()).unwrap().get("headline_origin").is_none());
}

#[test]
fn principal_appears_nowhere_in_the_resume() {
    let dir = tempfile::tempdir().unwrap();
    let o = tailor(&paths(dir.path()), &jd(), &opts(Some("Principal UI Engineer")), &mut |_| {}).unwrap();
    assert_eq!(o.report.headline, "UI Engineer");
    assert_eq!(o.report.headline_removed, vec!["Principal".to_string()]);
    let text = pdf_text(&o.pdf);
    assert!(text.contains("UI Engineer"));
    assert!(!has_word(&text, "Principal"));
    let tex = std::fs::read_to_string(&o.tex).unwrap();
    assert!(!has_word(&tex, "Principal"));
}

#[test]
fn a_glued_or_hidden_rank_never_reaches_the_pdf() {
    // The fixture profile's own bullets say "Lead analytics", so the Tech-Lead row checks the
    // compound as written.
    for (role, rank) in [("Staff+ Frontend Engineer", "Staff"), ("Tech-Lead Frontend Engineer", "Tech-Lead"), ("Sta\u{AD}ff Frontend Engineer", "Staff")] {
        let dir = tempfile::tempdir().unwrap();
        let o = tailor(&paths(dir.path()), &jd(), &opts(Some(role)), &mut |_| {}).unwrap();
        assert_eq!(o.report.headline, "Frontend Engineer", "{role:?}");
        let text = pdf_text(&o.pdf);
        assert!(text.contains("Frontend Engineer"), "{role:?}");
        assert!(!has_word(&text, rank), "{role:?}: {rank} appears in the PDF text: {text}");
        let tex = std::fs::read_to_string(&o.tex).unwrap();
        assert!(!has_word(&tex, rank) && !tex.contains('\u{AD}'), "{role:?}: {rank} in the TeX");
    }
}

#[test]
fn a_fixed_headline_wins_over_the_role() {
    let fixed = "Senior Data Analyst (SQL, Python, dbt, Statistics)";
    // Fixed in build options.
    let dir = tempfile::tempdir().unwrap();
    let mut o = opts(Some("Staff Frontend Engineer"));
    o.build = BuildOptions { headline: Some(fixed.into()), ..Default::default() };
    let out = tailor_best(&paths(dir.path()), &jd(), &o, &mut |_| {}).unwrap();
    assert_eq!(out.report.headline, fixed);
    assert_eq!(out.report.headline_origin.as_deref(), Some("fixed"));
    assert!(out.report.headline_removed.is_empty());
    // An explicit headline (the CLI's --headline) is fixed too.
    let dir = tempfile::tempdir().unwrap();
    let mut o = opts(Some("Staff Frontend Engineer"));
    o.headline = Some("Product Analyst".into());
    let out = tailor(&paths(dir.path()), &jd(), &o, &mut |_| {}).unwrap();
    assert_eq!(out.report.headline, "Product Analyst");
    assert_eq!(out.report.headline_origin.as_deref(), Some("fixed"));
}

#[test]
fn no_role_keeps_the_best_ranked_profile_headline() {
    let dir = tempfile::tempdir().unwrap();
    let p = paths(dir.path());
    let with_none = tailor(&p, &jd(), &opts(None), &mut |_| {}).unwrap();
    let (profile, _) = p.load().unwrap();
    assert!(profile.headlines.contains(&with_none.report.headline));
    assert_eq!(with_none.report.headline_origin.as_deref(), Some("profile"));
    assert!(with_none.report.headline_removed.is_empty());
    // A blank role is no role.
    let dir = tempfile::tempdir().unwrap();
    let blank = tailor(&paths(dir.path()), &jd(), &opts(Some("  ")), &mut |_| {}).unwrap();
    assert_eq!(blank.report.headline, with_none.report.headline);
    assert_eq!(blank.report.headline_origin.as_deref(), Some("profile"));
}

#[test]
fn a_role_with_no_noun_left_falls_back_and_says_why() {
    let dir = tempfile::tempdir().unwrap();
    let p = paths(dir.path());
    let o = tailor(&p, &jd(), &opts(Some("Engineering Manager")), &mut |_| {}).unwrap();
    let (profile, _) = p.load().unwrap();
    assert!(profile.headlines.contains(&o.report.headline));
    assert_eq!(o.report.headline_origin.as_deref(), Some("profile"));
    assert!(o.report.warnings.iter().any(|w| w.contains("Manager") && w.contains("profile")), "{:?}", o.report.warnings);
}
