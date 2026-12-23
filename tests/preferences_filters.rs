//! The new preference fields and their validation (improve-job-search D5), quick filters merged
//! over the saved preferences (D8), and GET /api/jobs/filter-options.

use resume::matching::filter::{FilterKind, Origin};
use resume::matching::preferences::{EmploymentType, PostedWithin, Preferences, SearchFilters, WorkMode};
use serde_json::json;

fn invalid(p: Preferences) -> (String, String) {
    let e = p.validate().expect_err("rejected");
    (e.field, e.message)
}

#[test]
fn region_codes_are_checked() {
    let p = Preferences { work_regions: vec!["in".into(), "APAC".into()], ..Default::default() };
    assert_eq!(p.validate().unwrap().work_regions, vec!["IN", "APAC"], "codes are upper-cased");
    let (f, m) = invalid(Preferences { work_regions: vec!["XX".into()], ..Default::default() });
    assert_eq!((f.as_str(), m.as_str()), ("work_regions", "unknown region XX; pick from the list"));
    let (f, _) = invalid(Preferences { work_regions: (0..21).map(|_| "IN".to_string()).collect(), ..Default::default() });
    assert_eq!(f, "work_regions");
}

#[test]
fn work_modes_rules() {
    let (f, m) = invalid(Preferences { work_modes: vec![WorkMode::Remote, WorkMode::Remote], ..Default::default() });
    assert_eq!(f, "work_modes");
    assert!(m.contains("once"), "{m}");
    let (f, _) = invalid(Preferences { remote_only: true, work_modes: vec![WorkMode::Hybrid], ..Default::default() });
    assert_eq!(f, "work_modes");
    assert!(Preferences { remote_only: true, work_modes: vec![WorkMode::Remote], ..Default::default() }.validate().is_ok());
    let (f, _) = invalid(Preferences { remote_ok: false, work_modes: vec![WorkMode::Remote], ..Default::default() });
    assert_eq!(f, "work_modes");
    let (f, _) = invalid(Preferences { employment_types: vec![EmploymentType::Contract, EmploymentType::Contract], ..Default::default() });
    assert_eq!(f, "employment_types");
}

#[test]
fn keyword_and_source_bounds() {
    let (f, _) = invalid(Preferences { must_have_keywords: (0..21).map(|i| format!("k{i}")).collect(), ..Default::default() });
    assert_eq!(f, "must_have_keywords");
    let (f, _) = invalid(Preferences { exclude_keywords: vec!["x".repeat(41)], ..Default::default() });
    assert_eq!(f, "exclude_keywords");
    let p = Preferences { exclude_keywords: vec!["  PHP ".into(), "php".into()], ..Default::default() }.validate().unwrap();
    assert_eq!(p.exclude_keywords, vec!["PHP"]);
    let (f, m) = invalid(Preferences { sources: vec!["nope".into()], ..Default::default() });
    assert_eq!(f, "sources");
    assert!(m.contains("nope"), "{m}");
    assert!(Preferences { sources: vec!["remotive".into(), "watchlist".into()], ..Default::default() }.validate().is_ok());
}

#[test]
fn old_json_loads_and_filters_nothing() {
    let p: Preferences = serde_json::from_value(json!({ "remote_ok": true, "remote_only": false })).unwrap();
    assert!(p.filters_nothing());
    assert!(Preferences::default().filters_nothing(), "hide_ineligible alone hides nothing");
    for changed in [
        Preferences { work_regions: vec!["IN".into()], ..Default::default() },
        Preferences { posted_within: PostedWithin::D7, ..Default::default() },
        Preferences { salary_required: true, ..Default::default() },
        Preferences { work_modes: vec![WorkMode::Remote], ..Default::default() },
        Preferences { employment_types: vec![EmploymentType::FullTime], ..Default::default() },
        Preferences { visa_sponsorship: true, ..Default::default() },
        Preferences { must_have_keywords: vec!["react".into()], ..Default::default() },
        Preferences { exclude_keywords: vec!["php".into()], ..Default::default() },
        Preferences { sources: vec!["remotive".into()], ..Default::default() },
    ] {
        assert!(!changed.filters_nothing(), "{changed:?}");
    }
}

#[test]
fn quick_filters_override_for_one_search() {
    let saved = Preferences { work_modes: vec![WorkMode::Remote], posted_within: PostedWithin::D30, ..Default::default() };
    let quick: SearchFilters = serde_json::from_value(json!({ "work_modes": [], "posted_within": "7d", "exclude_keywords": ["php"] })).unwrap();
    let (p, origins) = saved.with_quick(&quick).unwrap();
    assert!(p.work_modes.is_empty(), "an empty list turns the filter off for this search");
    assert_eq!(p.posted_within, PostedWithin::D7);
    assert_eq!(p.exclude_keywords, vec!["php"]);
    assert_eq!(origins.of(FilterKind::Posted), Origin::Quick);
    assert_eq!(origins.of(FilterKind::ExcludedKeyword), Origin::Quick);
    assert_eq!(origins.of(FilterKind::Eligibility), Origin::Preferences);
    assert_eq!(saved.work_modes, vec![WorkMode::Remote], "the saved preferences are unchanged");
    let cleared: SearchFilters = serde_json::from_value(json!({ "salary_floor": null, "seniority_min": null })).unwrap();
    let saved = Preferences { salary_floor: Some(resume::matching::preferences::SalaryFloor { amount: 10, currency: "INR".into() }), ..Default::default() };
    assert_eq!(saved.with_quick(&cleared).unwrap().0.salary_floor, None);
    // An invalid merge names the field with the filters. prefix.
    let bad: SearchFilters = serde_json::from_value(json!({ "sources": ["nope"] })).unwrap();
    assert_eq!(Preferences::default().with_quick(&bad).unwrap_err().field, "filters.sources");
    let bad: SearchFilters = serde_json::from_value(json!({ "seniority_min": "staff", "seniority_max": "junior" })).unwrap();
    assert_eq!(Preferences::default().with_quick(&bad).unwrap_err().field, "filters.seniority_min");
}

#[test]
fn filter_options_list_the_gazetteer_and_the_sources() {
    let o = resume::api::jobfilters_api::filter_options();
    let regions = o["regions"].as_array().unwrap();
    let g = resume::matching::eligibility::gazetteer();
    assert_eq!(regions.len(), g.countries().count() + g.groups().count(), "every gazetteer region");
    assert!(regions.iter().any(|r| r["code"] == "IN" && r["label"] == "India" && r["kind"] == "country"));
    assert!(regions.iter().any(|r| r["code"] == "APAC" && r["kind"] == "group" && r["members"].as_array().is_some_and(|m| m.iter().any(|c| c == "IN"))));
    let sources: Vec<&str> = o["sources"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect();
    for f in resume::portals::Feed::ALL {
        assert!(sources.contains(&f.id()), "{}", f.id());
    }
    assert_eq!(sources.last(), Some(&"watchlist"));
    assert_eq!(o["work_modes"], json!(["remote", "hybrid", "onsite"]));
}
