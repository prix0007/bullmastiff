//! Job search across free public sources, ranked by fit against the profile.

use resume::fetch::Sources;
use resume::jobsearch::*;
use resume::keywords::Lexicon;
use std::path::PathBuf;
use std::sync::Mutex;

fn fx(name: &str) -> String {
    std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/jobs/search").join(name)).unwrap()
}

fn lex_and_profile() -> (Lexicon, String) {
    let f = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let p = resume::profile::Profile::load(&f.join("profile.toml")).unwrap();
    (Lexicon::load(&f.join("lexicon.txt"), &p.all_skill_items()).unwrap(), p.full_plain_text())
}

const BASE: &str = "https://fixtures.test";

struct Fake {
    calls: Mutex<Vec<String>>,
    down: Option<&'static str>,
}
impl Sources for Fake {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        self.calls.lock().unwrap().push(url.to_string());
        if self.down.is_some_and(|d| url.contains(d)) {
            anyhow::bail!("timed out");
        }
        let path = url.trim_start_matches(BASE).trim_start_matches('/');
        let file = path.split('?').next().unwrap();
        Ok(fx(file))
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

#[test]
fn parsers_read_each_source() {
    let r = parse_remotive(&fx("remotive.json")).unwrap();
    assert_eq!(r.len(), 3);
    assert_eq!(r[0].company, "Nova Labs");
    assert_eq!(r[0].source, "remotive");
    assert!(r[0].description.contains("React and TypeScript") && !r[0].description.contains("<p>"));
    let a = parse_arbeitnow(&fx("arbeitnow.json")).unwrap();
    assert_eq!(a[0].location, "Berlin");
    assert!(a[0].posted.as_deref().unwrap().starts_with("2026-"));
    let h = parse_hn_comments(&fx("hn-comments.json"), "900").unwrap();
    assert_eq!(h.len(), 1, "only top-level postings, not replies");
    assert_eq!(h[0].company, "Acme Robotics");
    assert_eq!(h[0].title, "Senior Frontend Engineer");
    assert_eq!(h[0].url, "https://news.ycombinator.com/item?id=911");
    assert_eq!(hn_hiring_story(&fx("hn-stories.json")).as_deref(), Some("900"));
    let g = parse_greenhouse_list(&fx("greenhouse-watchco.json"), "watchco").unwrap();
    assert_eq!(g[0].company, "watchco");
    assert_eq!(g.len(), 3);
}

#[test]
fn watchlist_lines_become_boards() {
    let w = parse_watchlist("# my companies\ngreenhouse:watchco\nhttps://jobs.lever.co/acme\nashby: nova-labs \nbogus line\n");
    assert_eq!(w.boards, vec![Board::Greenhouse("watchco".into()), Board::Lever("acme".into()), Board::Ashby("nova-labs".into())]);
    assert_eq!(w.invalid, vec!["bogus line".to_string()]);
}

#[test]
fn search_filters_dedupes_ranks_and_survives_a_dead_source() {
    let (lex, profile) = lex_and_profile();
    let fake = Fake { calls: Mutex::new(vec![]), down: Some("arbeitnow") };
    let q = Query { q: "react".into(), location: None, remote_only: false, ..Default::default() };
    let watch = vec![Board::Greenhouse("watchco".into())];
    let res = search(&q, &fake, &Endpoints::with_base(BASE), &watch, &lex, &profile);
    assert_eq!(res.errors.len(), 1, "{:?}", res.errors);
    assert_eq!(res.errors[0].source, "arbeitnow");
    let titles: Vec<&str> = res.results.iter().map(|l| l.title.as_str()).collect();
    assert!(titles.contains(&"Senior React Engineer"));
    assert!(titles.contains(&"Senior Frontend Engineer"), "HN");
    assert!(titles.contains(&"Frontend Engineer, Web Platform"), "watchlist");
    assert!(!titles.contains(&"Freelance Copywriter"), "query filter");
    // Fit: the React role outranks the Java role that only mentions React.
    let pos = |t: &str| titles.iter().position(|x| *x == t);
    assert!(pos("Senior React Engineer").unwrap() < pos("Backend Engineer (Java)").unwrap_or(usize::MAX));
    assert!(res.results.windows(2).all(|w| w[0].fit >= w[1].fit));
    assert!(res.results[0].matched.iter().any(|m| m == "React"));

    // Every source answering: the Nova Labs duplicate across sources appears once.
    let fake = Fake { calls: Mutex::new(vec![]), down: None };
    let res = search(&q, &fake, &Endpoints::with_base(BASE), &[], &lex, &profile);
    assert!(res.errors.is_empty(), "{:?}", res.errors);
    assert_eq!(res.results.iter().filter(|l| l.title == "Senior React Engineer").count(), 1);
    // Location and remote filters.
    let q = Query { q: "react".into(), location: Some("berlin".into()), remote_only: false, ..Default::default() };
    let res = search(&q, &fake, &Endpoints::with_base(BASE), &[], &lex, &profile);
    assert!(res.results.iter().all(|l| l.location.to_lowercase().contains("berlin")), "{:?}", res.results.iter().map(|l| &l.location).collect::<Vec<_>>());
    let q = Query { q: "react".into(), location: None, remote_only: true, ..Default::default() };
    let res = search(&q, &fake, &Endpoints::with_base(BASE), &[], &lex, &profile);
    assert!(res.results.iter().all(|l| l.remote), "remote only");
}

#[test]
fn hn_titles_skip_links_and_short_listings_are_not_overconfident() {
    let body = serde_json::json!({"hits": [
        {"objectID": "921", "parent_id": "900", "created_at": "2026-12-01T17:00:00Z", "comment_text": "QUILLFEATHER | https://www.quillfeather.example/ | Amsterdam | ONSITE<p>We build robots. React welcome."},
    ]}).to_string();
    let l = parse_hn_comments(&body, "900").unwrap();
    assert!(!l[0].title.starts_with("http"), "{}", l[0].title);
    assert_eq!(l[0].location, "Amsterdam");

    let (lex, profile) = lex_and_profile();
    let mut short = Listing { title: "Engineer".into(), description: "SQL".into(), url: "https://x.test/1".into(), ..Default::default() };
    score(&mut short, &lex, &profile);
    let long_text = "SQL, Python, dbt, Looker, PostgreSQL, BigQuery, Airflow, Docker, pandas, statistics, A/B testing";
    let mut long = Listing { title: "Data Analyst".into(), description: long_text.into(), url: "https://x.test/2".into(), ..Default::default() };
    score(&mut long, &lex, &profile);
    assert!(short.fit < 75.0, "one matching keyword is weak evidence: {}", short.fit);
    assert!(long.fit > short.fit, "{} vs {}", long.fit, short.fit);
    assert!(long.signals >= 8 && short.signals == 1, "{} {}", long.signals, short.signals);
}

#[test]
fn greenhouse_boards_list_light_then_fetch_details_and_same_titles_in_other_locations_stay() {
    let (lex, profile) = lex_and_profile();
    let fake = Fake { calls: Mutex::new(vec![]), down: None };
    let q = Query { q: "react".into(), location: None, remote_only: false, ..Default::default() };
    let res = search(&q, &fake, &Endpoints::with_base(BASE), &[Board::Greenhouse("watchco".into())], &lex, &profile);
    let calls = fake.calls.lock().unwrap().clone();
    assert!(calls.iter().any(|c| c.ends_with("/greenhouse-watchco.json")), "light list: {calls:?}");
    assert!(!calls.iter().any(|c| c.contains("content=true")));
    assert!(calls.iter().any(|c| c.ends_with("/greenhouse-watchco-77.json")), "details for candidates");
    let gh: Vec<_> = res.results.iter().filter(|l| l.source == "greenhouse:watchco").collect();
    assert_eq!(gh.len(), 2, "same title in two locations are two listings: {:?}", gh.iter().map(|l| &l.location).collect::<Vec<_>>());
    assert!(gh.iter().all(|l| l.description.contains("React")));
}

#[test]
fn watchlist_accepts_bare_and_uppercase_links_and_eu_boards() {
    let w = parse_watchlist("boards.greenhouse.io/Stripe\nHTTPS://jobs.lever.co/acme\nhttps://job-boards.eu.greenhouse.io/euco\njobs.eu.lever.co/eulever\n");
    assert_eq!(w.boards, vec![
        Board::Greenhouse("stripe".into()),
        Board::Lever("acme".into()),
        Board::GreenhouseEu("euco".into()),
        Board::LeverEu("eulever".into()),
    ], "{:?}", w.invalid);
}

/// A source that panics while answering, like a parser crash on one bad listing (round 14, c2-1).
struct Panicky;
impl Sources for Panicky {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        if url.contains("arbeitnow") {
            panic!("a parser bug in one source");
        }
        let path = url.trim_start_matches(BASE).trim_start_matches('/');
        Ok(fx(path.split('?').next().unwrap()))
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

#[test]
fn one_source_panicking_fails_only_that_source_not_the_whole_search() {
    let (lex, profile) = lex_and_profile();
    let q = Query { q: "react".into(), location: None, remote_only: false, ..Default::default() };
    let res = search(&q, &Panicky, &Endpoints::with_base(BASE), &[], &lex, &profile);
    let failed: Vec<&str> = res.errors.iter().map(|e| e.source.as_str()).collect();
    assert_eq!(failed, vec!["arbeitnow"], "{:?}", res.errors);
    assert!(!res.errors[0].error.contains("panicked"), "plain message, not a Rust panic string: {}", res.errors[0].error);
    assert!(res.results.iter().any(|l| l.title == "Senior React Engineer"), "the other sources still answer");
}

// ------------------------------------------------------------------ improve-job-search: grouping, Did you mean, paging

mod grouping_did_you_mean_and_pages {
    use super::{fx, lex_and_profile, Fake, BASE};
    use resume::fetch::Sources;
    use resume::jobsearch::*;
    use resume::matching::preferences::{Preferences, SearchFilters};
    use resume::matching::score::Scorer;
    use resume::portals::{Feed, Selection};
    use std::collections::HashSet;
    use std::path::PathBuf;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    fn listing(source: &str, url: &str, title: &str, company: &str, location: &str, description: &str) -> Listing {
        Listing { id: url.into(), title: title.into(), company: company.into(), location: location.into(), remote: true, url: url.into(), source: source.into(), description: description.into(), ..Default::default() }
    }

    #[test]
    fn the_same_job_on_two_portals_is_one_result() {
        let a = listing("remotive", "https://x.test/r", "Sr. Front-End Engineer", "Lumen Demo Co", "Worldwide", "Build our React design system. A longer description wins.");
        let b = listing("remoteok", "https://x.test/ok", "Senior Frontend Engineer", "Lumen Demo Co Inc", "Remote", "Build our React design system.");
        let c = listing("remotive", "https://x.test/other", "Senior Frontend Engineer", "Other Demo", "Remote", "Other company.");
        let (out, folded) = group(vec![b.clone(), a.clone(), c]);
        assert_eq!(folded, 1);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].url, a.url, "the longer description is the primary");
        assert_eq!(out[0].also_on, vec![AlsoOn { source: "remoteok".into(), url: b.url.clone(), id: b.id.clone() }]);
        assert_eq!(group_key(&a), group_key(&b));
    }

    fn paged_sources() -> (impl Sources + Sync, Endpoints) {
        struct Paged(Mutex<Vec<String>>, Duration);
        impl Sources for Paged {
            fn get(&self, url: &str) -> anyhow::Result<String> {
                self.0.lock().unwrap().push(url.to_string());
                std::thread::sleep(self.1);
                let file = url.trim_start_matches(BASE).trim_start_matches('/').split('?').next().unwrap().to_string();
                Ok(std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/jobs/paged").join(file))?)
            }
            fn browser(&self, _: &str) -> anyhow::Result<String> {
                anyhow::bail!("no browser")
            }
        }
        (Paged(Mutex::new(vec![]), Duration::ZERO), Endpoints::with_base(BASE))
    }

    fn sel() -> Selection {
        Selection { feeds: vec![Feed::Arbeitnow, Feed::Himalayas] }
    }

    fn q(text: &str) -> Query {
        Query { q: text.into(), ..Default::default() }
    }

    #[test]
    fn a_first_search_pages_until_the_target_or_the_end() {
        let (lex, profile) = lex_and_profile();
        let (src, ep) = paged_sources();
        let prefs = Preferences::default();
        let mut cursor = SearchCursor::default();
        let limits = PageLimits { target: 1000, ..PageLimits::default() };
        let r = search_paged(&q("frontend OR react OR ui"), &src, &ep, &[], &lex, &profile, &prefs, &Scorer::in_use(&prefs, None), &HashSet::new(), &sel(), &limits, &mut cursor);
        let urls: Vec<&str> = r.results.iter().map(|l| l.url.as_str()).collect();
        assert_eq!(urls.iter().filter(|u| u.ends_with("/a1")).count(), 1, "a repeated URL shows once: {urls:?}");
        assert!(!urls.iter().any(|u| u.ends_with("/h3")), "the same role on another portal is grouped: {urls:?}");
        assert_eq!(r.grouped, 1);
        assert_eq!(r.results.len(), 8, "{urls:?}");
        assert!(!r.has_more, "both sources are exhausted after page 3");
        assert_eq!(r.exhausted.get("arbeitnow"), Some(&true));
        assert_eq!(cursor.sources["arbeitnow"].pages, 3);
        assert_eq!(cursor.sources["himalayas"].pages, 3);
        assert_eq!(r.totals.shown, 8);
    }

    #[test]
    fn load_more_fetches_the_next_page_and_stops_when_exhausted() {
        let (lex, profile) = lex_and_profile();
        let (src, ep) = paged_sources();
        let prefs = Preferences::default();
        let scorer = Scorer::in_use(&prefs, None);
        let mut cursor = SearchCursor::default();
        let query = q("frontend OR react OR ui");
        let first = search_paged(&query, &src, &ep, &[], &lex, &profile, &prefs, &scorer, &HashSet::new(), &sel(), &PageLimits { target: 3, ..PageLimits::default() }, &mut cursor);
        assert_eq!(first.results.len(), 4, "page 1 of each source reaches the target");
        assert!(first.has_more);
        let more = search_more(&query, &src, &ep, &[], &lex, &profile, &prefs, &scorer, &sel(), &mut cursor);
        let urls: Vec<&str> = more.results.iter().map(|l| l.url.as_str()).collect();
        assert_eq!(urls.len(), 2, "only the new listings of page 2: {urls:?}");
        assert!(urls.iter().any(|u| u.ends_with("/a3")) && urls.iter().any(|u| u.ends_with("/h4")));
        assert_eq!(more.grouped, 1, "the role already shown from Arbeitnow is not repeated");
        assert!(more.has_more);
        assert_eq!(more.totals.shown, 6, "counts accumulate across pages");
        let last = search_more(&query, &src, &ep, &[], &lex, &profile, &prefs, &scorer, &sel(), &mut cursor);
        assert_eq!(last.results.len(), 2);
        assert!(!last.has_more);
        let none = search_more(&query, &src, &ep, &[], &lex, &profile, &prefs, &scorer, &sel(), &mut cursor);
        assert!(none.results.is_empty() && !none.has_more);
    }

    #[test]
    fn the_first_search_keeps_its_time_budget() {
        struct Slow(Duration);
        impl Sources for Slow {
            fn get(&self, url: &str) -> anyhow::Result<String> {
                std::thread::sleep(self.0);
                let file = url.trim_start_matches(BASE).trim_start_matches('/').split('?').next().unwrap().to_string();
                Ok(std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/jobs/paged").join(file))?)
            }
            fn browser(&self, _: &str) -> anyhow::Result<String> {
                anyhow::bail!("no browser")
            }
        }
        let (lex, profile) = lex_and_profile();
        let prefs = Preferences::default();
        let mut cursor = SearchCursor::default();
        let limits = PageLimits { target: 1000, max_pages: 3, budget: Duration::from_millis(100) };
        let started = Instant::now();
        let r = search_paged(&q("frontend OR react OR ui"), &Slow(Duration::from_millis(150)), &Endpoints::with_base(BASE), &[], &lex, &profile, &prefs, &Scorer::in_use(&prefs, None), &HashSet::new(), &sel(), &limits, &mut cursor);
        assert!(started.elapsed() < Duration::from_millis(1000), "no new round after the budget: {:?}", started.elapsed());
        assert_eq!(cursor.sources["arbeitnow"].pages, 1);
        assert!(r.has_more, "the rest is left for Load more");
    }

    #[test]
    fn did_you_mean_spelling_broaden_and_drop_filter() {
        let (lex, profile) = lex_and_profile();
        let fake = Fake { calls: Mutex::new(vec![]), down: None };
        let ep = Endpoints::with_base(BASE);
        let prefs = Preferences::default();
        let r = search_with(&q("fronted reakt"), &fake, &ep, &[], &lex, &profile, &prefs);
        assert!(r.results.is_empty());
        let spelling = r.did_you_mean.iter().find(|s| s.kind == SuggestionKind::Spelling).expect("a spelling suggestion");
        assert_eq!(spelling.q.as_deref(), Some("frontend react"));
        assert_eq!(spelling.label, "Search for “frontend react”");
        // A broader query: the phrase never appears, but its words do.
        let r = search_with(&q("\"react typescript graphql\""), &fake, &ep, &[], &lex, &profile, &prefs);
        if r.results.is_empty() {
            let b = r.did_you_mean.iter().find(|s| s.kind == SuggestionKind::Broaden).expect("a broader query");
            assert!(b.shows.unwrap() > 0);
        }
        // A quick filter that hides everything: clearing it shows them all again.
        let mut query = q("react");
        query.filters = serde_json::from_value::<SearchFilters>(serde_json::json!({ "posted_within": "24h" })).unwrap();
        let r = search_with(&query, &fake, &ep, &[], &lex, &profile, &prefs);
        assert!(r.results.is_empty(), "{:?}", r.results.iter().map(|l| &l.posted).collect::<Vec<_>>());
        let d = r.did_you_mean.iter().find(|s| s.kind == SuggestionKind::DropFilter).expect("clear the filter");
        assert_eq!(d.filters_patch.as_ref().unwrap().posted_within, Some(resume::matching::preferences::PostedWithin::Any));
        assert_eq!(d.shows, Some(r.filtered.len()));
        assert!(d.label.starts_with("Clear “Posted"), "{}", d.label);
        // Suggestions only when nothing is shown.
        let r = search_with(&q("react"), &fake, &ep, &[], &lex, &profile, &prefs);
        assert!(!r.results.is_empty() && r.did_you_mean.is_empty());
        let _ = fx;
    }

    #[test]
    fn refilter_applies_quick_filters_to_the_pool_without_fetching() {
        let (lex, profile) = lex_and_profile();
        let fake = Fake { calls: Mutex::new(vec![]), down: None };
        let prefs = Preferences::default();
        let r = search_with(&q("react"), &fake, &Endpoints::with_base(BASE), &[], &lex, &profile, &prefs);
        assert!(!r.pool.is_empty() && r.pool.len() <= 300 && r.pool.iter().all(|l| l.enriched));
        let calls = fake.calls.lock().unwrap().len();
        let mut query = q("react");
        query.filters = serde_json::from_value::<SearchFilters>(serde_json::json!({ "posted_within": "24h" })).unwrap();
        let rf = refilter(&r.pool, &query, &prefs, &lex, &profile, &[], resume::matching::features::days_from_iso("2026-12-07"), &Scorer::in_use(&prefs, None));
        assert_eq!(fake.calls.lock().unwrap().len(), calls, "no portal request");
        assert_eq!(rf.results.len() + rf.filtered.len(), r.pool.len());
        assert!(rf.active_filters.iter().any(|a| a.kind == resume::matching::filter::FilterKind::Posted && a.origin == resume::matching::filter::Origin::Quick));
    }
}
