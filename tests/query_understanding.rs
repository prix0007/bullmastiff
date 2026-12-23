//! Query understanding (improve-job-search D9): phrases, exclusions, OR, limits and matching.

use resume::jobsearch::Listing;
use resume::matching::query::parse;

fn l(title: &str, description: &str) -> Listing {
    Listing { title: title.into(), description: description.into(), url: "https://x.test/1".into(), ..Default::default() }
}

fn texts(q: &str) -> Vec<Vec<String>> {
    parse(q).unwrap().groups.iter().map(|g| g.any.iter().map(|t| t.text.clone()).collect()).collect()
}

#[test]
fn phrase_or_and_exclusion() {
    let q = parse(r#""design system" react OR vue -angular"#).unwrap();
    assert_eq!(texts(r#""design system" react OR vue -angular"#), vec![vec!["design system".to_string()], vec!["react".into(), "vue".into()]]);
    assert!(q.groups[0].any[0].phrase);
    assert_eq!(q.excluded, vec!["angular"]);
    let listings = [
        l("React design system engineer", ""),
        l("Vue design system engineer", ""),
        l("Angular design system engineer", "Also React."),
        l("React engineer, design tools", "We build a system."),
    ];
    let hits: Vec<&str> = listings.iter().filter(|x| q.matches(x)).map(|x| x.title.as_str()).collect();
    assert_eq!(hits, vec!["React design system engineer", "Vue design system engineer"]);
    assert_eq!(texts("react | vue"), vec![vec!["react".to_string(), "vue".to_string()]]);
    let ex = parse(r#"frontend -"on call""#).unwrap();
    assert_eq!(ex.excluded, vec!["on call"]);
    assert!(!ex.matches(&l("Frontend Engineer", "Some on call duty.")));
    assert!(ex.matches(&l("Frontend Engineer", "No pager, ever: we call it calm.")));
}

#[test]
fn unbalanced_quote_and_limits() {
    let q = parse(r#""design system react"#).unwrap();
    assert_eq!(q.groups[0].any[0].text, "design system react");
    assert!(q.notes.contains(&"closing quote added".to_string()));
    let many = (0..20).map(|i| format!("w{i}x")).collect::<Vec<_>>().join(" ");
    assert_eq!(parse(&many).unwrap().groups.len(), 12);
    let ors = (0..12).map(|i| format!("w{i}x")).collect::<Vec<_>>().join(" OR ");
    assert_eq!(parse(&ors).unwrap().groups[0].any.len(), 8);
    let ex = (0..12).map(|i| format!("-w{i}x")).collect::<Vec<_>>().join(" ");
    assert_eq!(parse(&format!("react {ex}")).unwrap().excluded.len(), 8);
    // "remote" is a location word: the remote switch is its control.
    assert_eq!(texts("remote react"), vec![vec!["react".to_string()]]);
    // A lower-case "or" is a word.
    assert_eq!(texts("react or vue").len(), 3);
}

#[test]
fn only_exclusions_are_rejected() {
    assert_eq!(parse("-php -wordpress").unwrap_err().to_string(), "add at least one word to search for");
    assert!(parse("   ").is_err());
    assert!(parse("remote").is_err());
}

#[test]
fn words_match_whole_or_by_prefix() {
    assert!(parse("react").unwrap().matches(&l("Engineer", "We use ReactJS daily.")));
    assert!(!parse("rea").unwrap().matches(&l("Engineer", "We use ReactJS daily.")));
    assert!(!parse("java").unwrap().matches(&l("Engineer", "JavaScript only.")) || parse("java").unwrap().matches(&l("Java Engineer", "")));
    assert!(parse("go").unwrap().matches(&l("Go Engineer", "")));
    assert!(!parse("go").unwrap().matches(&l("Engineer", "Good tooling.")), "short words match whole");
    assert!(parse("node.js").unwrap().matches(&l("Engineer", "Node.js services.")));
    assert!(parse("c++").unwrap().matches(&l("Engineer", "Modern C++ code.")));
    // Company and tags count.
    let mut x = l("Engineer", "");
    x.company = "Acme".into();
    x.tags = vec!["typescript".into()];
    assert!(parse("acme typescript").unwrap().matches(&x));
}

#[test]
fn sr_is_read_as_senior_and_source_queries_drop_or_and_exclusions() {
    let q = parse(r#""design system" react OR vue sr frontend -angular"#).unwrap();
    assert_eq!(q.groups[2].any[0].text, "senior");
    assert!(q.notes.contains(&"sr read as senior".to_string()));
    assert_eq!(q.source_queries[0], "design system senior frontend");
    assert!(q.source_queries.len() <= 3);
}

#[test]
fn exclusions_match_whole_words_only() {
    let q = parse("frontend -java -lead").unwrap();
    assert!(q.matches(&l("Frontend Engineer", "JavaScript and leadership skills.")), "-java does not exclude JavaScript");
    assert!(!q.matches(&l("Frontend Engineer", "Some Java services.")));
}

// ------------------------------------------------------------------ role nouns and title abbreviations (fix-job-search-visa)

#[test]
fn a_role_noun_also_matches_its_equivalents() {
    let q = parse("Senior Frontend Developer").unwrap();
    let dev = q.groups.iter().flat_map(|g| &g.any).find(|t| t.text == "developer").expect("developer is a term");
    assert!(dev.expanded.contains(&"engineer".to_string()), "{:?}", dev.expanded);
    assert!(q.matches(&l("Senior Frontend Engineer", "Ship React interfaces.")));
    assert!(q.matches(&l("Senior UI Engineer", "Ship React interfaces.")));
    assert!(!q.matches(&l("Senior Backend Engineer", "Ship APIs.")), "the family still has to match");
    assert_eq!(q.source_queries, vec!["senior frontend developer".to_string()], "no extra portal query");
}

#[test]
fn abbreviations_in_a_listing_title_are_read() {
    let q = parse("Senior Frontend Developer").unwrap();
    assert!(q.matches(&l("Sr. Front-End Dev", "Ship React interfaces.")));
    assert!(q.matches(&l("Snr Frontend Eng", "Ship React interfaces.")));
}

#[test]
fn role_variants_are_exact_and_never_widen_a_phrase() {
    let q = parse("frontend developer").unwrap();
    assert!(!q.matches(&l("Frontend Designer", "Work with our engineering team.")), "engineer is exact: engineering is not a role");
    let phrase = parse(r#""java developer""#).unwrap();
    assert!(phrase.groups[0].any[0].expanded.is_empty(), "{:?}", phrase.groups[0].any[0].expanded);
    assert!(!phrase.matches(&l("Java Engineer", "Spring services.")));
    // An exclusion also reads the title's abbreviations.
    assert!(!parse("frontend -senior").unwrap().matches(&l("Sr. Frontend Engineer", "React.")));
}
