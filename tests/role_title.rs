//! jd-title-headline task 2.1: `clean::role_title` (design D2, application-tracker "Role cleaning").
//! Cleaning only strips: the role words keep their casing and order, levels included.

use resume::jobs::clean::role_title;

/// (title, company, expected role)
const CASES: &[(&str, Option<&str>, Option<&str>)] = &[
    // The task 2.1 table.
    ("Software Engineer (India)", None, Some("Software Engineer")),
    ("Technical Support Engineer - APAC/EMEA", None, Some("Technical Support Engineer")),
    ("Forward Deployed Engineer, GenAI, YouTube", None, Some("Forward Deployed Engineer, GenAI")),
    ("Sr. Software Development Engineer (backend)", None, Some("Sr. Software Development Engineer")),
    ("Tallowbrook Recruiting SDE3 (Web Platform Developer)", Some("Tallowbrook"), Some("SDE3 (Web Platform Developer)")),
    ("Tallowbrook Recruiting SDE3 (Web Platform Developer)", None, Some("SDE3 (Web Platform Developer)")),
    ("Senior Frontend-Softwareentwickler (m/w/d)", None, Some("Senior Frontend-Softwareentwickler")),
    // The spec scenarios.
    ("LinkedIn Jobs Senior Frontend Engineer at Q7 Labs", Some("Q7 Labs"), Some("Senior Frontend Engineer")),
    ("Northwind Technologies India Pvt Ltd - UI Developer Role in Bengaluru", Some("Northwind Technologies"), Some("UI Developer")),
    ("Northwind Technologies India Pvt Ltd - UI Developer Role in Bengaluru", None, Some("UI Developer")),
    ("Northwind Technologies India Pvt Ltd - UI Developer Role in Bengaluru", Some("Northwind Technologies India Pvt Ltd"), Some("UI Developer")),
    ("Engineer II-Software Development", None, Some("Engineer II-Software Development")),
    ("Frontend Web Development Senior Engineer", Some("Ember Forge"), Some("Frontend Web Development Senior Engineer")),
    // Real-data regressions (deploy check): a place parenthetical with a dash inside, and a tagline that names no role.
    ("Senior Frontend Engineer (React) (Remote - India)", Some("Redwood Mesh"), Some("Senior Frontend Engineer")),
    ("Senior Frontend Engineer (Remote - India)", None, Some("Senior Frontend Engineer")),
    ("The world’s first AI-native EOS", Some("Cobalt Freight"), None),
    ("Building the future of payments", None, None),
    // Negatives: real role words stay.
    ("Remote Sensing Engineer", None, Some("Remote Sensing Engineer")),
    ("Software Engineer II", None, Some("Software Engineer II")),
    ("Software Engineer (III)", None, Some("Software Engineer (III)")),
    ("Lead Engineer (L5)", None, Some("Lead Engineer (L5)")),
    ("SDE3", None, Some("SDE3")),
    ("Software Engineer in Test", None, Some("Software Engineer in Test")),
    ("Head of Frontend", None, Some("Head of Frontend")),
    ("Senior UI Developer, Vice President", None, Some("Senior UI Developer, Vice President")),
    ("Recruiting Coordinator", None, Some("Recruiting Coordinator")),
    ("Senior Recruiting Coordinator", None, Some("Senior Recruiting Coordinator")),
    ("Senior   Frontend    Engineer", None, Some("Senior Frontend Engineer")),
    // Locations and regions.
    ("Senior Product Designer - Remote", None, Some("Senior Product Designer")),
    ("Frontend Developer (Remote, US)", None, Some("Frontend Developer")),
    ("Full Stack Developer - Hybrid - London", None, Some("Full Stack Developer")),
    ("Senior Engineer \u{2014} EMEA", None, Some("Senior Engineer")),
    ("Data Analyst, Bengaluru, India", None, Some("Data Analyst")),
    ("Customer Success Manager - North America", None, Some("Customer Success Manager")),
    ("Software Engineer Remote", None, Some("Software Engineer")),
    ("Indeed Staff Data Scientist - Bengaluru, India", None, Some("Staff Data Scientist")),
    ("Product Designer (all genders)", None, Some("Product Designer")),
    ("Backend Entwickler (w/m/d)", None, Some("Backend Entwickler")),
    // Req ids.
    ("Staff Engineer #4521", None, Some("Staff Engineer")),
    ("Backend Engineer (R-12345)", None, Some("Backend Engineer")),
    ("Data Engineer - JR104233", None, Some("Data Engineer")),
    ("Machine Learning Engineer (Req ID: 88231)", None, Some("Machine Learning Engineer")),
    // Team and product tails.
    ("Software Engineer, Payments", None, Some("Software Engineer")),
    ("Engineering Manager, Platform", None, Some("Engineering Manager")),
    ("Engineering Manager (Payments Team) - Remote (EU)", None, Some("Engineering Manager")),
    // Company and boards around the role.
    ("Quillfeather Labs | Senior Backend Engineer", Some("Quillfeather Labs"), Some("Senior Backend Engineer")),
    ("Senior Backend Engineer | Quillfeather Labs Inc.", Some("Quillfeather Labs"), Some("Senior Backend Engineer")),
    ("Quillfeather Labs GmbH: Mobile Developer", None, Some("Mobile Developer")),
    ("Platform Engineer at Quillfeather Labs", Some("Quillfeather Labs"), Some("Platform Engineer")),
    ("Quillfeather Labs Platform Engineer", Some("Quillfeather Labs"), Some("Platform Engineer")),
    ("Himalayas: Frontend Web Development Senior Engineer", Some("Ember Forge"), Some("Frontend Web Development Senior Engineer")),
    ("Wellfound - Founding Engineer at Quillfeather Labs", None, Some("Founding Engineer")),
    ("We're hiring: Frontend Engineer", None, Some("Frontend Engineer")),
    // Invisible format characters are dropped, so a rank is never hidden from the headline.
    ("Sta\u{AD}ff Engineer", None, Some("Staff Engineer")),
    ("Senior\u{200B} Front\u{200D}end Engineer\u{FEFF}", None, Some("Senior Frontend Engineer")),
    // Not cleaned.
    ("", None, None),
    ("   ", None, None),
    ("(Remote)", None, None),
    ("Senior Quillfeather Engineer", Some("Quillfeather"), None),
];

#[test]
fn role_title_table() {
    let mut failed = vec![];
    for (title, company, want) in CASES {
        let got = role_title(title, *company);
        if got.as_deref() != *want {
            failed.push(format!("{title:?} ({company:?}): want {want:?}, got {got:?}"));
        }
    }
    assert!(failed.is_empty(), "{} of {} cases failed:\n{}", failed.len(), CASES.len(), failed.join("\n"));
}

#[test]
fn levels_stay_in_order() {
    let got = role_title("Engineer II-Software Development", None).expect("cleaned");
    let a = got.find("Engineer II").expect("keeps Engineer II");
    let b = got.find("Software Development").expect("keeps Software Development");
    assert!(a < b, "{got}");
}

#[test]
fn length_limit_is_80_characters() {
    let eighty = format!("{} Engineer", "A".repeat(71));
    assert_eq!(eighty.chars().count(), 80);
    assert_eq!(role_title(&eighty, None).as_deref(), Some(eighty.as_str()));
    let long = format!("{} Engineer", "A".repeat(72));
    assert_eq!(long.chars().count(), 81);
    assert_eq!(role_title(&long, None), None);
}

#[test]
fn never_contains_the_company() {
    for (title, company, _) in CASES {
        if let (Some(c), Some(got)) = (company, role_title(title, *company)) {
            assert!(!got.to_lowercase().contains(&c.to_lowercase()), "{title:?} -> {got:?} still names {c}");
        }
    }
}

/// Only strips: every output word appears in the title, in the same order, with the same casing.
#[test]
fn only_strips_never_reorders_or_rephrases() {
    for (title, company, _) in CASES {
        let Some(got) = role_title(title, *company) else { continue };
        // Invisible format characters are dropped by design; compare against the visible title.
        let visible: String = title.chars().filter(|c| !matches!(c, '\u{AD}' | '\u{200B}'..='\u{200D}' | '\u{2060}' | '\u{FEFF}')).collect();
        let src: Vec<&str> = visible.split_whitespace().collect();
        let mut at = 0;
        for w in got.split_whitespace() {
            let core = w.trim_matches(|c: char| ",()".contains(c));
            let pos = src[at..].iter().position(|s| s.contains(core));
            assert!(pos.is_some(), "{title:?} -> {got:?}: {w:?} is not in order in the title");
            at += pos.unwrap_or(0) + 1;
        }
    }
}

/// Cleaning a cleaned role changes nothing, except a kept ", <tail>": only one team or product
/// tail is stripped per title ("Forward Deployed Engineer, GenAI, YouTube" keeps ", GenAI").
#[test]
fn idempotent() {
    for (title, company, _) in CASES {
        if let Some(once) = role_title(title, *company).filter(|r| !r.contains(", ") || title.matches(", ").count() < 2) {
            assert_eq!(role_title(&once, *company).as_deref(), Some(once.as_str()), "{title:?}");
        }
    }
}
