//! Title synonyms and normalisation (improve-job-search D10, D11).

use resume::jobsearch::Listing;
use resume::matching::query::parse;
use resume::matching::synonyms::{families, normalise_title};
use std::collections::BTreeMap;

#[test]
fn the_map_is_valid() {
    let mut seen: BTreeMap<String, String> = BTreeMap::new();
    let fams = families();
    assert!(fams.len() >= 10);
    for f in fams {
        for p in &f.phrases {
            let key = resume::matching::synonyms::norm(p);
            if let Some(other) = seen.insert(key.clone(), f.head.clone()) {
                assert_eq!(other, f.head, "{p:?} is in two families");
            }
        }
    }
}

#[test]
fn titles_are_normalised() {
    assert_eq!(normalise_title("Sr. Front-End Dev"), "senior frontend developer");
    assert_eq!(normalise_title("Senior Frontend Developer"), "senior frontend developer");
    assert_eq!(normalise_title("UI Engineer"), "frontend engineer");
    assert_eq!(normalise_title("React Developer"), "frontend developer");
    assert_eq!(normalise_title("Full-Stack Engineer"), normalise_title("Fullstack Engineer"));
    // Skills are left alone: js, ts and k8s are not rewritten.
    assert_eq!(normalise_title("JS / TS Engineer (k8s)"), "js ts engineer k8s");
}

#[test]
fn a_synonym_title_is_found_and_expansions_are_capped() {
    let q = parse("frontend").unwrap();
    let t = &q.groups[0].any[0];
    assert!(t.expanded.contains(&"ui engineer".to_string()), "{:?}", t.expanded);
    assert!(t.expanded.len() <= 6);
    let ui = Listing { title: "UI Engineer".into(), description: "React and TypeScript.".into(), url: "https://x.test/u".into(), ..Default::default() };
    assert!(q.matches(&ui));
    assert!(!q.matches(&Listing { title: "Data Engineer".into(), url: "https://x.test/d".into(), ..Default::default() }));
}

#[test]
fn extra_source_queries_are_bounded() {
    let q = parse("ui engineer").unwrap();
    assert_eq!(q.source_queries, vec!["ui engineer", "frontend"]);
    let q = parse("react OR vue OR svelte").unwrap();
    assert_eq!(q.source_queries, vec!["react", "vue"], "an OR-only query: the first two alternatives");
    for text in ["sr ui engineer devops", "ui engineer react developer sre", "frontend"] {
        assert!(parse(text).unwrap().source_queries.len() <= 3, "{text}");
    }
}
