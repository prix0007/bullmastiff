//! The location eligibility extractor and gazetteer (improve-job-search D1, D2).

use resume::matching::eligibility::{extract, gazetteer, Confidence, Eligibility};
use std::collections::BTreeSet;

fn ex(location: &str, description: &str) -> Eligibility {
    extract("Frontend Engineer", location, true, description)
}

fn regions(e: &Eligibility) -> Vec<&str> {
    let mut v: Vec<&str> = e.regions.iter().map(String::as_str).collect();
    v.sort();
    v
}

#[test]
fn location_field_place_lists_are_high() {
    for (loc, want) in [("Remote (US only)", vec!["US"]), ("USA", vec!["US"]), ("Remote - Canada", vec!["CA"]), ("US only", vec!["US"]), ("EU", vec!["EU"]), ("Remote (US or Canada)", vec!["CA", "US"]), ("United Kingdom", vec!["GB"])] {
        let e = ex(loc, "Build things.");
        assert_eq!(e.confidence, Confidence::High, "{loc}");
        assert_eq!(regions(&e), want, "{loc}");
        assert!(!e.evidence.is_empty() && e.evidence.iter().all(|s| s.chars().count() <= 80), "{loc}: {:?}", e.evidence);
    }
    // A worldwide or plain remote location says nothing.
    for loc in ["Remote", "Remote (Worldwide)", "Anywhere", "Worldwide", ""] {
        assert_eq!(ex(loc, "Build things.").confidence, Confidence::Low, "{loc}");
    }
    // An on-site listing's place is its office, not an eligibility rule.
    assert_eq!(extract("Frontend Engineer", "Berlin", false, "").confidence, Confidence::Low);
}

#[test]
fn phrase_families() {
    let cases = [
        ("You must be authorized to work in the United States.", vec!["US"], Confidence::High),
        ("Candidates must be authorised to work in the UK.", vec!["GB"], Confidence::High),
        ("Applicants must be legally able to work in Canada.", vec!["CA"], Confidence::High),
        ("You must be based in Spain.", vec!["ES"], Confidence::High),
        ("Netherlands residents only.", vec!["NL"], Confidence::High),
        ("Open to candidates in the EEA only.", vec!["EEA"], Confidence::High),
        ("We can only hire in Germany.", vec!["DE"], Confidence::High),
        ("US citizens only.", vec!["US"], Confidence::High),
        ("You must be based in the US, Canada or Mexico.", vec!["CA", "MX", "US"], Confidence::High),
        ("Preferably based in Europe.", vec!["EUROPE"], Confidence::Medium),
        ("Ideally based in London.", vec!["GB"], Confidence::Medium),
        ("Join our Canada-based team.", vec!["CA"], Confidence::Medium),
    ];
    for (text, want, conf) in cases {
        let e = ex("Remote", text);
        assert_eq!((regions(&e), e.confidence), (want, conf), "{text}");
        assert!(e.evidence.iter().any(|s| text.contains(s.as_str())), "{text}: evidence is verbatim: {:?}", e.evidence);
    }
}

#[test]
fn time_zones() {
    let e = ex("Remote", "You must work US time zones.");
    assert_eq!(e.confidence, Confidence::High);
    assert!(e.regions.is_empty());
    assert_eq!(e.timezones.iter().map(|t| t.label.as_str()).collect::<Vec<_>>(), vec!["US time zones"]);
    assert!(e.timezones[0].min_utc < e.timezones[0].max_utc && e.timezones[0].max_utc < 0);
    assert_eq!(ex("Remote", "European time zones only.").confidence, Confidence::High);
    assert_eq!(ex("Remote", "Must be available during EST hours.").timezones[0].label, "US Eastern time");
    let soft = ex("Remote", "Overlap with 4 hours of CET each day.");
    assert_eq!(soft.confidence, Confidence::Medium);
    assert_eq!(soft.timezones.len(), 1);
}

#[test]
fn false_friends_are_not_restrictions() {
    for text in [
        "Our office is in Indianapolis, Indiana; we hire remotely anywhere in the world.",
        "We're a New Mexico studio; this is a fully remote role.",
        "Founded in Atlanta, Georgia. A fully remote role.",
        "Salary paid in EUR.",
        "Our New Jersey team builds payment tools. Fully remote.",
        "We support customers in Ukraine and Poland.",
        "A US company hiring globally.",
    ] {
        let e = ex("Remote", text);
        assert_eq!(e.confidence, Confidence::Low, "{text}: {e:?}");
    }
    // Whole words: "Indiana" is not India, "Ukraine" is not the UK, "EUR" is not the EU.
    assert!(ex("Remote", "You must be based in Indiana.").regions == vec!["US"]);
    assert!(!ex("Remote", "Must be authorized to work in Ukraine.").regions.contains(&"GB".to_string()));
    assert!(!ex("Remote", "Paid in EUR only.").regions.contains(&"EU".to_string()));
    // Georgia next to a US city is the US state.
    assert_eq!(ex("Remote", "You must be based in Atlanta, Georgia.").regions, vec!["US"]);
    assert_eq!(ex("Remote", "You must be based in New Mexico.").regions, vec!["US"]);
}

#[test]
fn negations_and_openers_cancel_a_restriction() {
    for text in ["We are a US company and hire anywhere in the world.", "Based in Berlin or remote anywhere.", "US-based team; we hire globally, regardless of location.", "Remote, worldwide. We hire in 40 countries."] {
        assert_eq!(ex("Remote", text).confidence, Confidence::Low, "{text}");
    }
}

#[test]
fn ambiguous_two_letter_codes_are_medium() {
    for (loc, want) in [("Remote - CA", "CA"), ("Remote, IN", "IN"), ("Remote (CA)", "CA")] {
        let e = ex(loc, "Join us.");
        assert_eq!((e.confidence, e.regions.clone()), (Confidence::Medium, vec![want.to_string()]), "{loc}");
    }
    // Lower-case "us" and "in" are words, not places.
    assert_eq!(ex("Remote", "Join us in building tools.").confidence, Confidence::Low);
}

#[test]
fn long_descriptions_scan_the_head_and_the_tail() {
    let filler = "We build tools for teams. ".repeat(1200); // about 31 KB
    let e = ex("Remote", &format!("{filler} You must be authorized to work in the United States."));
    assert_eq!(regions(&e), vec!["US"]);
    let e = ex("Remote", &format!("You must be based in Spain. {filler}"));
    assert_eq!(regions(&e), vec!["ES"]);
}

#[test]
fn gazetteer_is_consistent() {
    let g = gazetteer();
    let mut aliases = BTreeSet::new();
    for a in g.all_aliases() {
        assert!(aliases.insert(a.clone()), "alias {a:?} is used twice");
    }
    let countries: BTreeSet<&str> = g.countries().map(|c| c.code.as_str()).collect();
    assert!(countries.len() >= 60, "{}", countries.len());
    for grp in g.groups() {
        for m in &grp.members {
            assert!(countries.contains(m.as_str()), "group {} member {m} is not a country", grp.code);
        }
    }
    for c in g.countries() {
        assert!(c.utc[0] <= c.utc[1] && c.utc[0] >= -720 && c.utc[1] <= 840, "{} offsets", c.code);
    }
    assert!(g.cities_count() >= 150, "{}", g.cities_count());
    assert_eq!(g.label("US"), Some("US"));
    assert_eq!(g.label("GB"), Some("UK"));
    assert_eq!(g.place_code("Bengaluru"), Some("IN".to_string()));
    assert_eq!(g.place_code("Bangalore, India"), Some("IN".to_string()));
    let ex: BTreeSet<String> = g.expand("IN");
    for c in ["IN", "APAC", "ASIA", "WORLDWIDE"] {
        assert!(g.groups_of("IN").contains(&c.to_string()) || c == "IN", "{c}");
    }
    assert!(ex.contains("IN"));
}

// Review round 1 (Track A 1.11): negations, benefit text and a worldwide user.

#[test]
fn negated_requirements_are_not_restrictions() {
    for text in ["You do not need to be located in the US.", "You don't need to be based in the UK.", "This role is not open to candidates in the US.", "No need to be authorized to work in the US."] {
        assert_ne!(ex("Remote", text).confidence, Confidence::High, "{text}");
    }
}

#[test]
fn place_only_in_benefit_text_is_not_high() {
    for text in ["401(k) match: US only.", "Equity grants: US only."] {
        assert_ne!(ex("Remote", text).confidence, Confidence::High, "{text}");
    }
    // In the location field it stays a high-confidence restriction.
    assert_eq!(ex("Remote (US only)", "").confidence, Confidence::High);
}

#[test]
fn a_worldwide_user_is_never_excluded() {
    use resume::matching::eligibility::{decide, UserRegions, Verdict};
    let user = UserRegions::new(&["WORLDWIDE".to_string()], &[]);
    for (loc, d) in [("Remote", "You must work US time zones."), ("Remote (US only)", ""), ("Remote", "You must be based in Spain.")] {
        assert_eq!(decide(&ex(loc, d), &user, true).0, Verdict::Ok, "{loc} {d}");
    }
}

// Review LOW (merge): "America" alone is the US, but not inside "Central America".

#[test]
fn central_america_is_not_the_us() {
    for text in ["You must be based in Central America.", "Open to candidates in Central America only."] {
        let e = ex("Remote", text);
        assert!(!e.regions.contains(&"US".to_string()), "{text}: {:?}", e.regions);
        assert_eq!(regions(&e), vec!["CENTRAL_AMERICA"], "{text}");
    }
    assert_eq!(regions(&ex("Remote (Central America)", "Build things.")), vec!["CENTRAL_AMERICA"]);
    let g = gazetteer();
    assert_eq!(g.label("CENTRAL_AMERICA"), Some("Central America"));
    for c in ["CR", "PA", "GT"] {
        assert!(g.expand("CENTRAL_AMERICA").contains(c), "{c}");
    }
    assert!(!g.expand("CENTRAL_AMERICA").contains("US"));
    // "America" alone is still the US.
    assert_eq!(regions(&ex("Remote", "You must be based in America.")), vec!["US"]);
}
