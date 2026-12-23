//! The improve-job-search API contract (openspec/changes/archive/2026-12-07-improve-job-search, design "API
//! contract"). The examples live in `tests/fixtures/job-search-contract/` (byte copies of the
//! change's `contract/*.json`, checked below while the change is open), so these tests keep
//! working after the change is archived.
//!
//! - Every request example deserialises into the Rust request type.
//! - Every response example's keys are exactly what the serialised Rust types produce, and the
//!   nested values (query, active filters, suggestions, rank step, rerank notes, eligibility)
//!   survive a round trip unchanged.

use resume::jobsearch::{refilter, Listing, Query, RefilterRequest, SearchRerank, SearchResult};
use resume::matching::eligibility::{Confidence, Eligibility, Verdict};
use resume::matching::filter::{ActiveFilter, Origin, Reason};
use resume::matching::preferences::{EmploymentType, Level, PostedWithin, Preferences, SearchFilters, WorkMode};
use resume::matching::query::ParsedQuery;
use resume::matching::rerank::{Fit, OfferAnswer, RankStep, RerankMode, RerankNote, RerankOfferRequest, RerankRequest};
use resume::jobsearch::{MoreRequest, Suggestion, Totals};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::PathBuf;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn contract(name: &str) -> Value {
    let text = std::fs::read_to_string(root().join("tests/fixtures/job-search-contract").join(name)).unwrap_or_else(|e| panic!("{name}: {e}"));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn keys(v: &Value) -> BTreeSet<String> {
    v.as_object().expect("an object").keys().cloned().collect()
}

/// The keys of an object, leaving out keys whose value is an empty list (the Rust side skips
/// empty lists such as `notes` and `also_on`; the examples sometimes spell them out).
fn keys_skipping_empty(v: &Value) -> BTreeSet<String> {
    v.as_object().expect("an object").iter().filter(|(_, x)| x.as_array().is_none_or(|a| !a.is_empty())).map(|(k, _)| k.clone()).collect()
}

fn roundtrip<T: serde::de::DeserializeOwned + serde::Serialize>(v: &Value) -> Value {
    let t: T = serde_json::from_value(v.clone()).unwrap_or_else(|e| panic!("{e}: {v}"));
    serde_json::to_value(t).unwrap()
}

#[test]
fn fixture_copies_match_the_open_change() {
    let dir = root().join("openspec/changes/improve-job-search/contract");
    let Ok(entries) = std::fs::read_dir(&dir) else { return }; // archived: the copies are the contract
    for e in entries {
        let p = e.unwrap().path();
        let name = p.file_name().unwrap().to_string_lossy().to_string();
        let copy = std::fs::read(root().join("tests/fixtures/job-search-contract").join(&name)).unwrap_or_else(|_| panic!("{name} is copied"));
        assert_eq!(std::fs::read(&p).unwrap(), copy, "{name}: the test copy differs from the contract");
    }
}

#[test]
fn search_request_deserialises() {
    let q: Query = serde_json::from_value(contract("search-request.json")).unwrap();
    assert_eq!(q.q, "\"design system\" react OR vue sr frontend -angular");
    assert_eq!(q.rerank, SearchRerank::Auto);
    let f = &q.filters;
    assert_eq!(f.posted_within, Some(PostedWithin::D7));
    assert_eq!(f.salary_floor.as_ref().and_then(|s| s.as_ref()).map(|s| (s.amount, s.currency.as_str())), Some((2_500_000, "INR")));
    assert_eq!(f.work_modes, Some(vec![WorkMode::Remote, WorkMode::Hybrid]));
    assert_eq!(f.employment_types, Some(vec![EmploymentType::FullTime]));
    assert_eq!(f.seniority_min, Some(Some(Level::Mid)));
    assert_eq!(f.seniority_max, Some(Some(Level::Staff)));
    assert_eq!(f.must_have_keywords.as_deref(), Some(&["typescript".to_string()][..]));
    assert_eq!(f.exclude_keywords.as_deref(), Some(&["php".to_string()][..]));
    assert_eq!(f.sources.as_deref(), Some(&[][..]));
    assert_eq!(f.hide_ineligible, Some(true));
    assert_eq!(f.visa_sponsorship, Some(false));
    assert_eq!(f.salary_required, Some(false));
    // Without the new fields a request still parses: no quick filters, rerank "auto".
    let old: Query = serde_json::from_value(json!({ "q": "react" })).unwrap();
    assert_eq!(old.filters, SearchFilters::default());
    assert_eq!(old.rerank, SearchRerank::Auto);
    let skip: Query = serde_json::from_value(json!({ "q": "react", "rerank": "skip" })).unwrap();
    assert_eq!(skip.rerank, SearchRerank::Skip);
    // A null salary floor clears the saved floor for this search; an absent one keeps it.
    let cleared: SearchFilters = serde_json::from_value(json!({ "salary_floor": null })).unwrap();
    assert_eq!(cleared.salary_floor, Some(None));
    assert!(serde_json::from_value::<SearchFilters>(json!({ "nope": 1 })).is_err(), "unknown quick filters are rejected");
}

#[test]
fn other_requests_deserialise() {
    let r: RefilterRequest = serde_json::from_value(contract("refilter-request.json")).unwrap();
    assert_eq!(r.search_id, "s3-18d2f0a1b2c");
    assert_eq!(r.filters.posted_within, Some(PostedWithin::Any));
    assert_eq!(r.filters.work_modes, Some(vec![WorkMode::Remote]));
    let r: RerankRequest = serde_json::from_value(contract("rerank-request.json")).unwrap();
    assert_eq!(r.mode, RerankMode::BeforeShow);
    let r: RerankRequest = serde_json::from_value(json!({ "search_id": "s1" })).unwrap();
    assert_eq!(r.mode, RerankMode::OnDemand, "mode defaults to on_demand");
    let offer = contract("rerank-offer.json");
    let r: RerankOfferRequest = serde_json::from_value(offer["request"].clone()).unwrap();
    assert_eq!(r.answer, OfferAnswer::On);
    let r: RerankOfferRequest = serde_json::from_value(json!({ "answer": "not_now" })).unwrap();
    assert_eq!(r.answer, OfferAnswer::NotNow);
}

#[test]
fn preferences_carry_the_new_fields() {
    let example = contract("preferences.json");
    let p: Preferences = serde_json::from_value(example.clone()).unwrap();
    assert_eq!(p.work_regions, vec!["IN", "APAC"]);
    assert!(p.hide_ineligible);
    assert_eq!(p.posted_within, PostedWithin::D30);
    assert_eq!(p.work_modes, vec![WorkMode::Remote, WorkMode::Hybrid]);
    assert_eq!(p.employment_types, vec![EmploymentType::FullTime, EmploymentType::Contract]);
    assert_eq!(p.must_have_keywords, vec!["typescript"]);
    assert_eq!(p.exclude_keywords, vec!["php", "wordpress"]);
    assert_eq!(serde_json::to_value(&p).unwrap(), example, "preferences round-trip exactly");
    assert_eq!(keys(&serde_json::to_value(Preferences::default()).unwrap()), keys(&example));
    // The defaults of the new fields.
    let d = Preferences::default();
    assert!(d.work_regions.is_empty() && d.hide_ineligible && d.posted_within == PostedWithin::Any && !d.salary_required);
    assert!(d.work_modes.is_empty() && d.employment_types.is_empty() && !d.visa_sponsorship);
    assert!(d.must_have_keywords.is_empty() && d.exclude_keywords.is_empty() && d.sources.is_empty());
    assert!(!d.rerank.enabled, "the library default stays off");
    // Old saved preferences (no new fields) still load.
    let old: Preferences = serde_json::from_value(json!({ "remote_ok": true, "locations": ["Bengaluru"] })).unwrap();
    assert!(old.hide_ineligible && old.work_regions.is_empty());
}

#[test]
fn default_for_turns_the_rerank_on_only_when_connected() {
    // RESUME_RERANK_DEFAULT is not set in the test environment.
    if std::env::var("RESUME_RERANK_DEFAULT").is_ok_and(|v| v == "off") {
        return;
    }
    assert!(Preferences::default_for(true).rerank.enabled);
    assert!(!Preferences::default_for(false).rerank.enabled);
    let mut a = Preferences::default_for(true);
    a.rerank.enabled = false;
    assert_eq!(a, Preferences::default(), "only the rerank switch differs");
}

#[test]
fn listings_serialise_to_the_example_keys() {
    for name in ["search-response.json"] {
        let resp = contract(name);
        let mut listings: Vec<Value> = resp["results"].as_array().unwrap().clone();
        listings.extend(resp["filtered"].as_array().unwrap().iter().map(|f| f["listing"].clone()));
        for mut example in listings {
            // The explanation is the pipeline's own type (tested elsewhere); the example abbreviates it.
            let had_explanation = example.as_object_mut().unwrap().remove("explanation").is_some();
            let back = roundtrip::<Listing>(&example);
            assert_eq!(keys_skipping_empty(&back), keys_skipping_empty(&example), "listing {}", example["id"]);
            assert_eq!(keys(&back["facets"]), keys(&example["facets"]), "facets keys");
            assert_eq!(back["facets"], example["facets"]);
            if example.get("eligibility").is_some() {
                assert_eq!(back["eligibility"], example["eligibility"]);
            }
            if example.get("rerank").is_some() {
                assert_eq!(back["rerank"], example["rerank"]);
            }
            if example.get("also_on").is_some() {
                assert_eq!(back["also_on"], example["also_on"]);
            }
            let _ = had_explanation;
        }
    }
}

#[test]
fn search_result_serialises_to_the_example_keys() {
    for name in ["search-response.json", "search-response-empty.json"] {
        let resp = contract(name);
        let r = SearchResult {
            query: serde_json::from_value::<ParsedQuery>(resp["query"].clone()).unwrap(),
            grouped: resp["grouped"].as_u64().unwrap() as usize,
            did_you_mean: serde_json::from_value::<Vec<Suggestion>>(resp["did_you_mean"].clone()).unwrap(),
            active_filters: serde_json::from_value::<Vec<ActiveFilter>>(resp["active_filters"].clone()).unwrap(),
            has_more: resp["has_more"].as_bool().unwrap(),
            exhausted: serde_json::from_value(resp["exhausted"].clone()).unwrap(),
            totals: serde_json::from_value::<Totals>(resp["totals"].clone()).unwrap(),
            pool: vec![Listing::default()],
            ..Default::default()
        };
        let v = serde_json::to_value(&r).unwrap();
        // The keys the library's SearchResult produces (the API adds search_id, rank_step,
        // rerank_offer, preferences_saved, rerank, ranking, dismissed, feedback, also and
        // watchlist_invalid around it; Track B's tests check those).
        let lib: BTreeSet<String> =
            ["results", "errors", "searched", "filtered", "filtered_counts", "query", "grouped", "did_you_mean", "active_filters", "has_more", "exhausted", "totals"].iter().map(|s| s.to_string()).collect();
        let optional: BTreeSet<String> = ["skipped", "waiting", "fetched"].iter().map(|s| s.to_string()).collect();
        let got = keys(&v);
        assert!(lib.is_subset(&got), "{name}: missing {:?}", lib.difference(&got).collect::<Vec<_>>());
        assert!(got.is_subset(&lib.union(&optional).cloned().collect()), "{name}: extra {:?}", got.difference(&lib).collect::<Vec<_>>());
        assert!(got.is_subset(&keys(&resp).union(&optional).cloned().collect()), "{name}: every key is in the example");
        assert!(v.get("pool").is_none(), "the pool is never serialised");
        assert_eq!(v["query"], resp["query"], "{name}: query");
        assert_eq!(v["did_you_mean"], resp["did_you_mean"], "{name}: did_you_mean");
        assert_eq!(v["active_filters"], resp["active_filters"], "{name}: active_filters");
        assert_eq!((&v["has_more"], &v["exhausted"], &v["totals"]), (&resp["has_more"], &resp["exhausted"], &resp["totals"]), "{name}: paging");
        assert_eq!(roundtrip::<RankStep>(&resp["rank_step"]), resp["rank_step"], "{name}: rank_step");
        for f in resp["filtered"].as_array().unwrap() {
            assert_eq!(roundtrip::<Vec<Reason>>(&f["reasons"]), f["reasons"], "{name}: reasons");
        }
    }
    let refilter_resp = contract("refilter-response.json");
    assert_eq!(roundtrip::<Vec<ActiveFilter>>(&refilter_resp["active_filters"]), refilter_resp["active_filters"]);
    let a: Vec<ActiveFilter> = serde_json::from_value(refilter_resp["active_filters"].clone()).unwrap();
    assert_eq!(a[1].origin, Origin::Quick);
}

#[test]
fn rerank_notes_and_eligibility_match_the_examples() {
    for name in ["rerank-response.json", "rerank-response-timeout.json"] {
        let resp = contract(name);
        for item in resp["reranked"].as_array().unwrap() {
            let mut note = item.clone();
            note.as_object_mut().unwrap().remove("id");
            assert_eq!(roundtrip::<RerankNote>(&note), note);
        }
    }
    let n: RerankNote = serde_json::from_value(json!({ "reason": "r", "from": 2, "to": 1, "fit": "strong" })).unwrap();
    assert_eq!(n.fit, Some(Fit::Strong));
    let e: Eligibility = serde_json::from_value(contract("search-response.json")["results"][1]["eligibility"].clone()).unwrap();
    assert_eq!((e.confidence, e.verdict), (Confidence::Medium, Verdict::Check));
    assert_eq!(e.regions, vec!["CA"]);
    let cases = contract("eligibility-cases.json");
    assert!(cases["rows"].as_array().unwrap().len() >= 5);
}

#[test]
fn filter_options_have_the_example_shape() {
    let example = contract("filter-options.json");
    let got = resume::api::jobfilters_api::filter_options();
    assert_eq!(keys(&got), keys(&example));
    for r in got["regions"].as_array().unwrap() {
        let k = keys(r);
        assert!(k.is_subset(&["code", "label", "kind", "members"].iter().map(|s| s.to_string()).collect()), "{r}");
        assert!(["country", "group"].contains(&r["kind"].as_str().unwrap()));
    }
    for key in ["posted_within", "work_modes", "employment_types"] {
        assert_eq!(got[key], example[key], "{key}");
    }
    assert_eq!(got["levels"], example["levels"]);
    let sources: Vec<&str> = got["sources"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert!(sources.contains(&"remotive") && sources.contains(&"watchlist"), "{sources:?}");
}

#[test]
fn refilter_reranks_the_pool_with_the_saved_preferences() {
    let lex = resume::keywords::Lexicon::load(&root().join("tests/fixtures/lexicon.txt"), &[]).unwrap();
    let pool = vec![Listing { id: "a".into(), title: "Frontend Engineer".into(), url: "https://x.test/a".into(), ..Default::default() }];
    let q = Query { q: "frontend".into(), ..Default::default() };
    let r = refilter(&pool, &q, &Preferences::default(), &lex, "", &[], None, &resume::matching::score::Scorer::in_use(&Preferences::default(), None));
    assert_eq!(r.results.len(), 1);
    assert!(r.filtered.is_empty());
}

#[test]
fn load_more_has_the_example_shape() {
    let r: MoreRequest = serde_json::from_value(contract("search-more-request.json")).unwrap();
    assert_eq!(r.search_id, "s3-18d2f0a1b2c");
    let resp = contract("search-more-response.json");
    for item in resp["results"].as_array().unwrap() {
        assert_eq!(keys_skipping_empty(&roundtrip::<Listing>(item)), keys_skipping_empty(item));
    }
    // The page's library keys are all in the example (search_id, rank_step, dismissed and
    // feedback come from the API, as for a search).
    let page = SearchResult { has_more: false, totals: Totals { shown: 3, hidden: 2 }, ..Default::default() };
    let v = serde_json::to_value(&page).unwrap();
    for k in ["results", "filtered", "filtered_counts", "active_filters", "grouped", "has_more", "exhausted", "totals", "errors", "searched"] {
        assert!(v.get(k).is_some() && resp.get(k).is_some(), "{k}");
    }
    assert_eq!(roundtrip::<Totals>(&resp["totals"]), resp["totals"]);
    assert_eq!(roundtrip::<RankStep>(&resp["rank_step"]), resp["rank_step"]);
}
