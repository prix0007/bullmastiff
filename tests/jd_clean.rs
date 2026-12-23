//! jd-cleaning: the JD cleaner (normalise, page chrome, duplicates, tracking links), sections,
//! section-aware analysis text, the company rule (never an ATS host) and metadata. All fixtures are
//! fictional (Northwind, Contoso, Acme).

use resume::jobs::clean::{self, SectionKind};

fn cleaned(raw: &str) -> String {
    clean::clean(raw).text
}

// ------------------------------------------------------------------ normalise

#[test]
fn nbsp_and_unicode_spaces_become_plain_spaces() {
    let t = cleaned("Senior\u{a0}Frontend\u{2009}Engineer\u{200b}\nBuild\u{202f}UIs   fast\t now");
    assert_eq!(t, "Senior Frontend Engineer\nBuild UIs fast now");
}

#[test]
fn bullet_glyphs_become_dashes() {
    let t = cleaned("Requirements\n· React\n• TypeScript\n▪ GraphQL\n● Jest\n* Vite\n– Node.js\n- Git\n◦ CSS");
    assert_eq!(t, "Requirements\n- React\n- TypeScript\n- GraphQL\n- Jest\n- Vite\n- Node.js\n- Git\n- CSS");
}

#[test]
fn blank_runs_and_nbsp_only_lines_collapse() {
    let t = cleaned("About the role\n\n\n\u{a0}\n \nYou will build things.\n\n\n\nRequirements");
    assert_eq!(t, "About the role\n\nYou will build things.\n\nRequirements");
}

#[test]
fn a_word_broken_at_a_line_end_is_mended() {
    let t = cleaned("You will lead the develop-\nment of our design system.");
    assert_eq!(t, "You will lead the development of our design system.");
    // A real dash before a capitalised or bulleted line stays.
    let t = cleaned("Front-\n- React");
    assert_eq!(t, "Front-\n- React");
}

#[test]
fn repeated_lines_and_paragraphs_are_dropped_once() {
    let raw = "Build accessible components for the Northwind design system.\nShip features weekly with the product team.\n\nBuild accessible components for the Northwind design system.\nShip features weekly with the product team.\n\nRequirements\n- React";
    let c = clean::clean(raw);
    assert_eq!(c.text, "Build accessible components for the Northwind design system.\nShip features weekly with the product team.\n\nRequirements\n- React");
    assert_eq!(c.removed.iter().filter(|r| r.why == "duplicate").count(), 2);
}

#[test]
fn short_repeated_bullets_in_different_sections_are_kept() {
    let t = cleaned("Requirements\n- React\nNice to have\n- React");
    assert_eq!(t, "Requirements\n- React\nNice to have\n- React");
}

#[test]
fn tracking_parameters_are_stripped_from_links() {
    let t = cleaned("Read more at https://northwind.example/careers/42?utm_source=linkedin&utm_medium=social&gh_jid=42 and https://contoso.example/a?ref=board");
    assert_eq!(t, "Read more at https://northwind.example/careers/42?gh_jid=42 and https://contoso.example/a");
}

#[test]
fn cleaning_is_idempotent() {
    let raw = "Trending\nUI Developer\nAbout Northwind Labs\nAt Northwind Labs, we build tools.\n· React\n\n\nShare on:\nApply now";
    let once = cleaned(raw);
    assert_eq!(cleaned(&once), once);
}

// ------------------------------------------------------------------ page chrome

#[test]
fn page_chrome_lines_are_removed_and_reported() {
    let raw = "Trending\nUI Developer\nShare on:\nApply now\nSkip to main content\nWe use cookies to improve your experience. Accept all\nSimilar jobs\nBack to all jobs\nPosted 3 days ago\n\nAbout the role\nYou will build the Contoso checkout.\n© 2026 Contoso Ltd. All rights reserved.\nPowered by Greenhouse";
    let c = clean::clean(raw);
    assert_eq!(c.text, "UI Developer\n\nAbout the role\nYou will build the Contoso checkout.");
    let removed: Vec<&str> = c.removed.iter().map(|r| r.line.as_str()).collect();
    for l in ["Trending", "Share on:", "Apply now", "Similar jobs", "Powered by Greenhouse"] {
        assert!(removed.contains(&l), "{l} reported as removed: {removed:?}");
    }
    assert!(c.removed.iter().all(|r| !r.why.is_empty()));
}

#[test]
fn real_content_with_chrome_words_is_kept() {
    let raw = "Requirements\n- Share your designs and decisions with the wider team\n- Apply caching strategies to large lists\n- Experience with cookie consent banners and GDPR flows\n- Build a share dialog in React\n- Search and filtering across 1M records\nShare\nApply";
    let t = cleaned(raw);
    assert_eq!(
        t,
        "Requirements\n- Share your designs and decisions with the wider team\n- Apply caching strategies to large lists\n- Experience with cookie consent banners and GDPR flows\n- Build a share dialog in React\n- Search and filtering across 1M records"
    );
}

#[test]
fn a_trailing_location_and_meta_block_is_removed() {
    let raw = "Responsibilities\n- Build the Acme dashboard in React.\n- Own performance budgets.\nEnterprise Services\nPune, India\nHybrid (Pune, Maharashtra, IN)\nShare on:";
    let c = clean::clean(raw);
    assert_eq!(c.text, "Responsibilities\n- Build the Acme dashboard in React.\n- Own performance budgets.");
    assert!(c.removed.iter().any(|r| r.line == "Pune, India" && r.why == "meta"));
    let raw = "Requirements\n- TypeScript\nWork Schedule\nStandard (Mon-Fri)\nEnvironmental Conditions\nOffice";
    assert_eq!(cleaned(raw), "Requirements\n- TypeScript");
}

#[test]
fn a_trailing_skill_list_is_not_meta() {
    let raw = "Nice to have\nGraphQL\nStorybook\nPlaywright";
    assert_eq!(cleaned(raw), raw);
}

// ------------------------------------------------------------------ sections

const NORTHWIND: &str = "Senior Frontend Engineer\nAbout Northwind Labs\nAt Northwind Labs, we build developer tools on a blockchain ledger.\nWe are looking for a Senior Frontend Engineer to build our React design system.\nWhat you'll do\n- Build React and TypeScript components\n- Own web performance\nRequirements\n- 5+ years of experience with React\n- Strong TypeScript\nNice to have\n- GraphQL\nBenefits\n- Health insurance, wellness budget and mentorship stipends\nEqual Opportunity\nNorthwind Labs is an equal opportunity employer. We celebrate diversity and do not discriminate on the basis of race, religion, veteran status or disability.\nPrivacy Notice\nPlease see https://northwind.example/privacy for our privacy statement.";

#[test]
fn headings_are_recognised_as_sections() {
    let s = clean::sections(NORTHWIND);
    let kinds: Vec<SectionKind> = s.iter().map(|x| x.kind).collect();
    for k in [SectionKind::Company, SectionKind::Role, SectionKind::Responsibilities, SectionKind::Requirements, SectionKind::NiceToHave, SectionKind::Benefits, SectionKind::Legal] {
        assert!(kinds.contains(&k), "{k:?} in {kinds:?}");
    }
    let req = s.iter().find(|x| x.kind == SectionKind::Requirements).unwrap();
    assert_eq!(req.heading.as_deref(), Some("Requirements"));
    assert!(req.text.contains("Strong TypeScript"));
}

#[test]
fn more_heading_spellings() {
    for (h, k) in [
        ("Key Responsibilities", SectionKind::Responsibilities),
        ("What You'll Do:", SectionKind::Responsibilities),
        ("Required Skills & Experience", SectionKind::Requirements),
        ("What you bring", SectionKind::Requirements),
        ("Qualifications", SectionKind::Requirements),
        ("Preferred Qualifications", SectionKind::NiceToHave),
        ("Bonus points", SectionKind::NiceToHave),
        ("Perks & Benefits", SectionKind::Benefits),
        ("Who are we?", SectionKind::Company),
        ("About the role", SectionKind::Role),
        ("Job Description", SectionKind::Role),
        ("Compensation", SectionKind::Compensation),
        ("Salary Range", SectionKind::Compensation),
        ("Location", SectionKind::Location),
        ("EEO Statement", SectionKind::Legal),
        ("Diversity & Inclusion", SectionKind::Legal),
    ] {
        let s = clean::sections(&format!("Intro line.\n{h}\nA body line for this section."));
        assert_eq!(s.last().map(|x| x.kind), Some(k), "{h}");
    }
}

#[test]
fn an_eeo_paragraph_without_a_heading_is_legal() {
    let s = clean::sections("Requirements\n- React\nContoso is an equal opportunity employer and considers applicants without regard to race, color or veteran status.");
    assert_eq!(s.last().unwrap().kind, SectionKind::Legal);
    assert!(s.iter().find(|x| x.kind == SectionKind::Requirements).unwrap().text.contains("React"));
}

#[test]
fn analysis_text_keeps_the_role_and_drops_boilerplate() {
    let a = clean::analysis_text(NORTHWIND).expect("boilerplate found");
    for kept in ["React and TypeScript components", "Strong TypeScript", "GraphQL", "We are looking for a Senior Frontend Engineer", "blockchain ledger"] {
        assert!(a.contains(kept), "{kept} kept");
    }
    for gone in ["diversity", "veteran", "privacy", "wellness", "mentorship"] {
        assert!(!a.to_lowercase().contains(gone), "{gone} dropped from {a}");
    }
    // No recognised boilerplate: nothing to narrow.
    assert_eq!(clean::analysis_text("We need React and TypeScript."), None);
}

// ------------------------------------------------------------------ company

#[test]
fn ats_hosts_and_path_words_are_never_a_company() {
    for n in ["Rippling", "Greenhouse", "Lever", "Ashby", "AshbyHQ", "Workable", "SmartRecruiters", "Workday", "myworkdayjobs", "Rippling Recruiting", "Salesforce sites", "Careers", "Jobs", "LinkedIn Jobs", "iCIMS"] {
        assert!(clean::valid_company(n).is_none(), "{n} rejected");
    }
    assert_eq!(clean::valid_company(" Northwind Labs "), Some("Northwind Labs".into()));
    assert_eq!(clean::valid_company("Contoso | Careers"), Some("Contoso".into()));
}

#[test]
fn company_from_jd_cues() {
    assert_eq!(clean::company_from_jd("UI Developer\nAbout Northwind Labs\nWe build tools.").as_deref(), Some("Northwind Labs"));
    assert_eq!(clean::company_from_jd("At Contoso, we build payroll software.").as_deref(), Some("Contoso"));
    assert_eq!(clean::company_from_jd("Acme Robotics is hiring a Senior Engineer to join us.").as_deref(), Some("Acme Robotics"));
    assert_eq!(clean::company_from_jd("Questions? Write to talent@fabrikam.example.com").as_deref(), Some("Fabrikam"));
    assert_eq!(clean::company_from_jd("Learn more at www.tailspin.io").as_deref(), Some("Tailspin"));
    // Not a company: role words, "us", an ATS.
    assert_eq!(clean::company_from_jd("About the role\nAbout us\nAbout you"), None);
    assert_eq!(clean::company_from_jd("Apply at jobs@greenhouse.io or https://jobs.lever.co/x"), None);
    assert_eq!(clean::company_from_jd("Questions: jane@gmail.com"), None);
}

#[test]
fn the_most_repeated_cue_wins() {
    let jd = "Powered by Rippling\nAbout Northwind Labs\nAt Northwind Labs, we pioneer tools.\nJoin Contoso partners.\nNorthwind Labs is an equal opportunity employer.";
    assert_eq!(clean::company_from_jd(jd).as_deref(), Some("Northwind Labs"));
}

// ------------------------------------------------------------------ metadata

#[test]
fn metadata_inr_lpa_salary_years_workplace_and_type() {
    let raw = "Frontend Engineer\nLocation: Bengaluru, India\nCTC: ₹25-35 LPA\nFull-time · Hybrid\nRequirements\n- 4+ years of experience with React";
    let m = clean::metadata(raw, None, None);
    assert_eq!(m.title.as_deref(), Some("Frontend Engineer"));
    assert_eq!(m.location.as_deref(), Some("Bengaluru, India"));
    assert_eq!(m.workplace.as_deref(), Some("hybrid"));
    assert_eq!(m.employment_type.as_deref(), Some("full-time"));
    let s = m.salary.expect("salary");
    assert_eq!(s.currency, "INR");
    assert!(m.salary_text.as_deref().unwrap().contains("25-35 LPA"));
    assert_eq!(m.years.as_deref(), Some("4+ years"));
}

#[test]
fn metadata_usd_range_remote_contract_and_year_range() {
    let raw = "Staff Engineer\nThis is a fully remote, contract role.\nThe salary range is $150,000 - $180,000 USD per year.\nYou have 3-5 years of experience building web apps.";
    let m = clean::metadata(raw, Some("Staff Engineer | Contoso"), Some("Contoso"));
    assert_eq!(m.company.as_deref(), Some("Contoso"));
    assert_eq!(m.workplace.as_deref(), Some("remote"));
    assert_eq!(m.employment_type.as_deref(), Some("contract"));
    assert_eq!(m.salary.unwrap().currency, "USD");
    assert_eq!(m.years.as_deref(), Some("3-5 years"));
}

#[test]
fn the_company_falls_back_to_the_jd_when_the_source_is_an_ats() {
    let raw = "UI Developer\nAbout Northwind Labs\nAt Northwind Labs, we build tools.\nOn-site in Austin, TX";
    let m = clean::metadata(raw, Some("UI Developer"), Some("Rippling"));
    assert_eq!(m.company.as_deref(), Some("Northwind Labs"));
    assert_eq!(m.workplace.as_deref(), Some("onsite"));
    // jd-title-headline D6: "<role> · <company>" when both are known.
    assert_eq!(clean::default_name(&m).as_deref(), Some("UI Developer · Northwind Labs"));
}

#[test]
fn default_name_keeps_the_old_naming_without_a_company() {
    let m = clean::JdMeta { title: Some("UI Developer".into()), ..Default::default() };
    assert_eq!(clean::default_name(&m).as_deref(), Some("UI Developer"));
    assert_eq!(clean::default_name(&clean::JdMeta::default()), None);
}

#[test]
fn polish_posting_cleans_the_text_and_fixes_the_company() {
    let mut p = resume::fetch::JobPosting {
        title: Some("Job Application for UI Developer at Northwind Labs".into()),
        company: Some("Rippling".into()),
        text: "Trending\nUI Developer\nAbout Northwind Labs\nAt Northwind Labs, we build tools.\n· React\nShare on:".into(),
        url: "https://ats.rippling.com/northwind/jobs/1".into(),
        strategy: resume::fetch::Strategy::Readable,
    };
    let i = clean::polish_posting(&mut p);
    assert_eq!(p.company.as_deref(), Some("Northwind Labs"));
    assert_eq!(p.title.as_deref(), Some("UI Developer"));
    assert_eq!(p.text, "UI Developer\nAbout Northwind Labs\nAt Northwind Labs, we build tools.\n- React");
    assert!(i.raw.starts_with("Trending"));
    assert_eq!(resume::fetch::job_name(&p), "Northwind Labs UI Developer");
}

#[test]
fn save_original_keeps_the_raw_text_and_the_sidecar() {
    let dir = tempfile::tempdir().unwrap();
    let jd_file = dir.path().join("Northwind-UI-Developer.txt");
    let i = clean::intake("Trending\nUI Developer\nRequirements\n- React\nBenefits\n- Snacks\nShare on:", None, Some("Northwind"));
    std::fs::write(&jd_file, &i.cleaned.text).unwrap();
    clean::save_original(&jd_file, &i).unwrap();
    let raw = std::fs::read_to_string(dir.path().join(".raw/Northwind-UI-Developer.txt")).unwrap();
    assert!(raw.starts_with("Trending"));
    let stored = clean::load_stored(&jd_file).expect("sidecar");
    assert_eq!(stored.meta.company.as_deref(), Some("Northwind"));
    assert!(stored.sections.iter().any(|s| s.kind == SectionKind::Benefits));
    assert!(stored.removed.iter().any(|r| r.line == "Share on:"));
    // Unchanged text keeps no copy.
    let jd2 = dir.path().join("Plain.txt");
    let i2 = clean::intake("Requirements\n- React", None, None);
    clean::save_original(&jd2, &i2).unwrap();
    assert!(!dir.path().join(".raw/Plain.txt").exists());
}

#[test]
fn the_mission_company_never_takes_an_ats_source_either() {
    // One rule for both: the mission company (gmail-match-company) and the JD intake.
    let g = resume::mail::company::derive("UI Developer", Some("Rippling"), "About Northwind Labs\nAt Northwind Labs, we build tools.");
    assert_eq!(g.company.as_deref(), Some("Northwind Labs"));
    assert_eq!(resume::mail::company::clean_source("Greenhouse"), None);
    assert_eq!(clean::company_from_jd("About Northwind Labs\nPowered by Greenhouse").as_deref(), Some("Northwind Labs"));
}

// ------------------------------------------------------------------ follow-up: discount, company shapes

#[test]
fn the_company_preamble_and_intro_count_at_half_weight() {
    let parts = clean::analysis_parts(NORTHWIND).expect("sections");
    let w = |needle: &str| parts.iter().find(|(t, _)| t.contains(needle)).map(|(_, w)| *w);
    assert_eq!(w("blockchain ledger"), Some(0.5), "company preamble");
    assert_eq!(w("Senior Frontend Engineer\n").or(w("Senior Frontend Engineer")), Some(0.5), "intro");
    assert_eq!(w("Strong TypeScript"), Some(1.0));
    assert_eq!(w("We are looking for a Senior Frontend Engineer"), Some(1.0), "a role line in the preamble is role text");
    assert!(w("veteran").is_none() && w("Health insurance").is_none(), "legal and benefits are left out");
    // No role section: nothing to weigh, the whole text is read as before.
    assert_eq!(clean::analysis_parts("We need React and TypeScript."), None);
    // Only a preamble and boilerplate: the preamble is the description, read at full weight.
    let p = clean::analysis_parts("About Contoso\nContoso builds payroll tools.\nBenefits\n- Snacks").expect("benefits left out");
    assert!(p.iter().all(|(t, w)| *w == 1.0 && !t.contains("Snacks")), "{p:?}");
}

#[test]
fn a_slogan_first_line_names_no_company() {
    // "Secure Every Widget, from Edge to Cloud": a headline, not the employer.
    let jd = "Secure Every Widget, from Edge to Cloud\n\nWidget is the key to modern security. Contoso builds the platform teams trust.\nWe are looking for a Senior Engineer.";
    assert_ne!(clean::company_from_jd(jd).as_deref(), Some("Widget"));
    assert_eq!(clean::company_hinted(jd, &["https://contoso.example.com/careers/42"]).as_deref(), Some("Contoso"));
}

#[test]
fn a_product_suffix_is_trimmed_when_the_company_stands_alone() {
    let jd = "Client Group - Fabrikam X3\nFabrikam X3 is the platform our customers run on.\nYou will build Fabrikam X3 modules with the Fabrikam X3 partner team.\nFabrikam behaviours: trust and craft.";
    assert_eq!(clean::company_from_jd(jd).as_deref(), Some("Fabrikam"));
    // Never trimmed when the short form does not stand alone, or the tail is a word.
    assert_eq!(clean::company_from_jd("Litware X3 is hiring a Senior Engineer. Litware X3 builds ledgers.").as_deref(), Some("Litware X3"));
    assert_eq!(clean::company_from_jd("Northwind Labs is hiring. Northwind builds tools. Northwind Labs is remote.").as_deref(), Some("Northwind Labs"));
}

#[test]
fn a_partner_product_loses_to_the_listing_host_job_name_or_first_domain() {
    let jd = "Contoso.fi https://contoso.fi is one of the largest payments companies.\nYou can view public analytics on Tailspin https://tailspin.com/contoso and on Tailspin https://tailspin.com/cards.\nWe are looking for a Senior Frontend Engineer.";
    assert_eq!(clean::company_hinted(jd, &["Contoso-fi-Senior-Frontend-Engineer"]).as_deref(), Some("Contoso.fi"), "job name");
    assert_eq!(clean::company_hinted(jd, &["https://jobs.ashbyhq.com/contoso.fi/123"]).as_deref(), Some("Contoso.fi"), "listing URL");
    assert_eq!(clean::company_from_jd(jd).as_deref(), Some("Contoso.fi"), "its own domain comes first");
}

#[test]
fn polish_uses_the_listing_url_as_a_hint() {
    let mut p = resume::fetch::JobPosting {
        title: Some("Senior Frontend Engineer".into()),
        company: None,
        text: "Contoso.fi https://contoso.fi is one of the largest payments companies.\nTailspin https://tailspin.com/x and Tailspin https://tailspin.com/y show our analytics.\nRequirements\n- React".into(),
        url: "https://jobs.ashbyhq.com/contoso.fi/123".into(),
        strategy: resume::fetch::Strategy::Readable,
    };
    clean::polish_posting(&mut p);
    assert_eq!(p.company.as_deref(), Some("Contoso.fi"));
}

#[test]
fn a_linked_partner_never_beats_a_named_employer() {
    let jd = "About Northwind Labs\nAt Northwind Labs, we build payment tools.\nPayments settle through Tailspin (https://tailspin.com/docs).";
    assert_eq!(clean::company_from_jd(jd).as_deref(), Some("Northwind Labs"));
}

#[test]
fn the_hint_that_names_more_wins() {
    let jd = "Zephyr builds data tools. Zephyr Global is hiring a Senior Engineer. Zephyr Global serves banks.";
    assert_eq!(clean::company_hinted(jd, &["Zephyr-Global-Senior-Software-Engineer"]).as_deref(), Some("Zephyr Global"));
}

#[test]
fn a_role_paragraph_in_the_intro_counts_fully() {
    let parts = clean::analysis_parts("Senior Engineer - Contoso\n\nWe're looking for a Senior Engineer to own our React app.\nRequirements\n- TypeScript\nBenefits\n- Snacks").unwrap();
    assert!(parts.iter().any(|(t, w)| t.contains("own our React app") && *w == 1.0), "{parts:?}");
    assert!(parts.iter().any(|(t, w)| t.starts_with("Senior Engineer - Contoso") && *w == 0.5), "{parts:?}");
}
