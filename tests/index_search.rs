//! job-index phase B (tasks 2.7): instant search over the local index. The FTS5 prefilter is a
//! superset of the query matcher (an index search over FTS candidates gives exactly the results of
//! the same pipeline over every stored listing), closed, paused and stale rows are left out, the
//! triggers keep the FTS rows in step, V15 is additive over phase A index rows, and 5,000 open listings
//! are searched and ranked fast. FICTIONAL listings only.

use resume::jobs::feeds::BoardJob;
use resume::jobs::index;
use resume::jobsearch::{search_index, Listing, Query, SearchCursor};
use resume::keywords::Lexicon;
use resume::matching::preferences::Preferences;
use resume::matching::score::Scorer;
use resume::store::companies::NewCompany;
use resume::store::migrations::{self, MIGRATIONS};
use resume::store::Store;
use std::path::PathBuf;

const DAY: u64 = 86_400_000;
const NOW: u64 = 1_765_000_000_000;

fn lex_and_profile() -> (Lexicon, String) {
    let f = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let p = resume::profile::Profile::load(&f.join("profile.toml")).unwrap();
    (Lexicon::load(&f.join("lexicon.txt"), &p.all_skill_items()).unwrap(), p.full_plain_text())
}

const TITLES: &[&str] = &[
    "Senior Frontend Developer",
    "Sr. Front-End Dev",
    "Frontend Engineer II",
    "Senior Software Engineer, Web",
    "Staff Engineer (React)",
    "Backend Engineer - Go",
    "Full Stack Developer",
    "SDE-2 Frontend",
    "Product Designer",
    "C++ Systems Engineer",
    "Data Scientist",
    "React Native Developer",
    "UI Engineer",
    "Engineering Manager, Payments",
    "Développeur Front-End Sénior",
    "DevOps Engineer (Kubernetes)",
    "Senior Fullstack Engineer, TypeScript",
    "Front End Developer - Vue.js",
    "QA Automation Engineer",
    "Principal Frontend Architect",
];

const PLACES: &[&str] = &["Bengaluru, India", "Remote", "Pune, India", "Berlin, Germany", "Remote - India", "Hyderabad", "New York, NY", "Worldwide"];

const BODIES: &[&str] = &[
    "Build our dashboard with React and TypeScript. Next.js a plus.",
    "Own the web app: reactjs, redux, GraphQL. Hybrid in the office twice a week.",
    "Write services in Go and Postgres. On-call rotation.",
    "C++ and Rust for low-latency trading systems. Visa sponsorship available.",
    "Figma, user research and prototyping.",
    "Kubernetes, Terraform and AWS. Remote friendly.",
    "Vue 3, Nuxt and Tailwind for the storefront.",
    "Python, pandas and machine learning models.",
    "Selenium, Playwright and CI pipelines.",
    "Lead a team of frontend engineers building design systems in React.",
];

/// A fictional listing n of a source.
fn listing(n: usize, source: &str) -> BoardJob {
    let url = format!("https://jobs.example.test/{source}/{n}");
    BoardJob {
        external_id: format!("{n}"),
        listing: Listing {
            id: resume::jobsearch::listing_id(&url),
            title: TITLES[n % TITLES.len()].to_string(),
            company: format!("Demo Co {}", n % 37),
            location: PLACES[n % PLACES.len()].to_string(),
            remote: PLACES[n % PLACES.len()].contains("Remote") || PLACES[n % PLACES.len()] == "Worldwide",
            url,
            source: source.to_string(),
            posted: Some(format!("2026-11-{:02}", 1 + n % 28)),
            tags: if n.is_multiple_of(3) { vec!["react".into(), "typescript".into()] } else { vec![] },
            description: format!("{} Fictional role {n}.", BODIES[n % BODIES.len()]),
            ..Default::default()
        },
    }
}

fn company(store: &Store, ats: &str, slug: &str) {
    store.companies().insert(&NewCompany { ats: ats.into(), slug: slug.into(), name: slug.into(), category: "other".into(), region: String::new(), origin: "user".into() }, NOW).unwrap();
}

/// A store with `n` open listings across two companies and a board feed.
fn filled(n: usize) -> Store {
    let store = Store::open_in_memory().unwrap();
    company(&store, "lever", "orbitdemo");
    company(&store, "greenhouse", "nimbusdemo");
    let mut by: std::collections::BTreeMap<&str, Vec<BoardJob>> = Default::default();
    for i in 0..n {
        let src = ["lever:orbitdemo", "greenhouse:nimbusdemo", "board:remotive"][i % 3];
        by.entry(src).or_default().push(listing(i, src));
    }
    for (src, jobs) in by {
        index::ingest(&store, src, &jobs, false, NOW - DAY).unwrap();
    }
    store
}

fn q(text: &str) -> Query {
    Query { q: text.into(), ..Default::default() }
}

fn ids(r: &resume::jobsearch::SearchResult) -> Vec<String> {
    let mut v: Vec<String> = r.results.iter().map(|l| l.id.clone()).collect();
    v.extend(r.filtered.iter().map(|f| f.listing.id.clone()));
    v.sort();
    v
}

#[test]
fn fts5_is_available_and_v15_adds_the_index_tables() {
    let store = Store::open_in_memory().unwrap();
    let names: Vec<String> = store.conn().prepare("SELECT name FROM sqlite_master WHERE name LIKE 'jobs_fts%' ORDER BY name").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert!(names.contains(&"jobs_fts".to_string()), "{names:?}");
    assert!(names.contains(&"jobs_fts_map".to_string()), "{names:?}");
    assert!(MIGRATIONS.iter().any(|m| m.version == 15 && m.name == "job_index_search"));
}

/// The FTS prefilter never drops a listing the matcher would keep: an index search over the FTS
/// candidates equals the same pipeline over every stored listing, for many query shapes.
#[test]
fn the_fts_prefilter_is_a_superset_of_the_query_matcher() {
    let store = filled(2_000);
    let (lex, profile) = lex_and_profile();
    let prefs = Preferences::default();
    let scorer = Scorer::in_use(&prefs, None);
    let all = index::candidates(&store, &resume::matching::query::parse("").unwrap_or_default(), NOW, 10_000).unwrap();
    assert_eq!(all.len(), 2_000, "an empty query reads every open listing");
    let queries = [
        "senior frontend developer",
        "Senior Frontend Developer",
        "sr fe dev",
        "front-end",
        "react",
        "\"design systems\"",
        "c++",
        "frontend OR backend",
        "frontend -vue",
        "typescript react",
        "sde 2",
        "kubernetes remote",
        "développeur",
        "engineer",
        "reactjs",
        "go",
        "ui",
        "nothing-matches-this",
    ];
    for text in queries {
        let pq = resume::matching::query::parse(text).unwrap_or_default();
        let cands = index::candidates(&store, &pq, NOW, 10_000).unwrap();
        let (mut c1, mut c2) = (SearchCursor::default(), SearchCursor::default());
        let via_fts = search_index(&q(text), &[], &lex, &profile, &prefs, &scorer, &mut c1, &cands);
        let via_all = search_index(&q(text), &[], &lex, &profile, &prefs, &scorer, &mut c2, &all);
        assert_eq!(ids(&via_fts), ids(&via_all), "query {text:?}: FTS candidates {} of {}", cands.len(), all.len());
        if text != "engineer" && text != "nothing-matches-this" && !pq.groups.is_empty() {
            assert!(cands.len() < all.len(), "query {text:?} should prefilter ({} of {})", cands.len(), all.len());
        }
    }
}

#[test]
fn closed_paused_and_stale_rows_are_left_out() {
    let store = filled(30);
    let pq = resume::matching::query::parse("").unwrap_or_default();
    let before = index::candidates(&store, &pq, NOW, 10_000).unwrap().len();
    assert_eq!(before, 30);
    // A closed company listing leaves the results.
    let closed = listing(0, "lever:orbitdemo").listing.id;
    store.conn().execute("UPDATE jobs SET status = 'closed' WHERE id = ?1", [&closed]).unwrap();
    // A paused company's listings leave the results.
    store.conn().execute("UPDATE companies SET enabled = 0 WHERE slug = 'nimbusdemo'", []).unwrap();
    let left = index::candidates(&store, &pq, NOW, 10_000).unwrap();
    assert!(left.iter().all(|l| l.id != closed && !l.source.starts_with("greenhouse:")));
    assert_eq!(left.len(), 30 - 10 - 1);
    // A board listing not seen for 22 days is stale; a company listing never is.
    let later = NOW + 22 * DAY;
    let stale = index::candidates(&store, &pq, later, 10_000).unwrap();
    assert!(stale.iter().all(|l| l.source.starts_with("lever:")), "only the company board's listings stay");
    assert_eq!(stale.len(), 9);
    assert_eq!(index::visible_count(&store, later).unwrap(), 9);
}

#[test]
fn triggers_keep_the_fts_rows_in_step() {
    let store = filled(6);
    let pq = |t: &str| resume::matching::query::parse(t).unwrap_or_default();
    assert!(index::candidates(&store, &pq("zanzibar"), NOW, 100).unwrap().is_empty());
    // A changed description is searchable at the next search.
    let id = listing(1, "greenhouse:nimbusdemo").listing.id;
    store.conn().execute("UPDATE jobs SET description = 'Zanzibar office, React.' WHERE id = ?1", [&id]).unwrap();
    let found = index::candidates(&store, &pq("zanzibar"), NOW, 100).unwrap();
    assert_eq!(found.iter().map(|l| l.id.clone()).collect::<Vec<_>>(), vec![id.clone()]);
    // A deleted listing leaves the FTS table at once.
    store.conn().execute("DELETE FROM jobs WHERE id = ?1", [&id]).unwrap();
    assert!(index::candidates(&store, &pq("zanzibar"), NOW, 100).unwrap().is_empty());
    let fts_rows: i64 = store.conn().query_row("SELECT count(*) FROM jobs_fts_map", [], |r| r.get(0)).unwrap();
    assert_eq!(fts_rows, 5);
    // Re-storing unchanged listings marks nothing dirty.
    index::sync_fts(&store).unwrap();
    index::ingest(&store, "lever:orbitdemo", &[listing(0, "lever:orbitdemo")], false, NOW).unwrap();
    assert_eq!(index::sync_fts(&store).unwrap(), 0, "an unchanged listing is not re-indexed");
}

#[test]
fn the_match_expression_ors_alternatives_and_ands_groups() {
    let pq = resume::matching::query::parse("senior frontend -vue").unwrap();
    let m = index::fts_match(&pq).unwrap();
    assert!(m.contains("\"senior\"*") && m.contains("\"frontend\"*") && m.contains(" AND "), "{m}");
    assert!(!m.to_lowercase().contains("vue"), "exclusions are not pushed down: {m}");
    assert!(index::fts_match(&resume::matching::query::parse("remote").unwrap_or_default()).is_none(), "nothing to match on");
    // Quotes in a phrase cannot break out of it.
    let pq = resume::matching::query::parse("\"a\\\" OR b\"").unwrap_or_default();
    let store = filled(3);
    index::candidates(&store, &pq, NOW, 10).unwrap();
}

/// A database at V14 holding V13 (phase A) index rows, a shortlist and companies migrates to V15
/// with every row intact, and every
/// stored listing becomes searchable.
#[test]
fn v15_is_additive_on_a_database_with_phase_a_index_rows() {
    let v14 = MIGRATIONS.iter().position(|m| m.name == "job_index_search").expect("a migration named job_index_search");
    assert_eq!(MIGRATIONS[v14].version, 15, "numbered after V13 job_index and V14 apply_generic");
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    migrations::apply(&mut conn, &MIGRATIONS[..v14]).unwrap();
    conn.execute_batch(
        r#"
        INSERT INTO companies (ats, slug, name, category, region, origin, added_ms) VALUES ('greenhouse', 'nimbusdemo', 'Nimbus Demo', 'india-product', 'Bengaluru', 'seed', 1);
        INSERT INTO jobs (id, url, title, company, location, remote, source, posted, description, tags_json, dedup_key, first_seen_ms, last_seen_ms, status, source_key, external_id, content_hash)
        VALUES ('00000000000000b1', 'https://job-boards.greenhouse.io/nimbusdemo/jobs/7001', 'Senior Frontend Engineer', 'Nimbus Demo', 'Bengaluru, India', 0, 'greenhouse:nimbusdemo', '2026-12-01', 'React and TypeScript', '["react"]', 'k1', 100, 200, 'open', 'greenhouse:nimbusdemo', '7001', 'h1'),
               ('00000000000000b2', 'https://remotive.example/jobs/2', 'Backend Developer', 'Globe Demo', 'Worldwide', 1, 'remotive', NULL, 'Go', '[]', 'k2', 300, 400, 'closed', 'board:remotive', NULL, NULL);
        INSERT INTO job_shortlist (id, url, listing_json, added_ms) VALUES ('00000000000000b1', 'https://job-boards.greenhouse.io/nimbusdemo/jobs/7001', '{"id":"00000000000000b1","title":"Senior Frontend Engineer","company":"Nimbus Demo","location":"","remote":false,"url":"https://job-boards.greenhouse.io/nimbusdemo/jobs/7001","source":"greenhouse:nimbusdemo","posted":null,"description":""}', 500);
        INSERT INTO index_runs (trigger, started_ms, finished_ms, status) VALUES ('manual', 10, 20, 'ok');
        INSERT INTO settings (key, value, updated_ms) VALUES ('watchlist', '"greenhouse:nimbusdemo\n"', 0);
        "#,
    )
    .unwrap();
    let before: String = conn.query_row("SELECT json_group_array(json_array(id, title, status, first_seen_ms, last_seen_ms, source_key, content_hash)) FROM jobs ORDER BY id", [], |r| r.get(0)).unwrap();
    drop(conn);

    let store = Store::open(&path).unwrap();
    let after: String = store.conn().query_row("SELECT json_group_array(json_array(id, title, status, first_seen_ms, last_seen_ms, source_key, content_hash)) FROM jobs ORDER BY id", [], |r| r.get(0)).unwrap();
    assert_eq!(before, after, "job rows unchanged");
    let n = |sql: &str| store.conn().query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(n("SELECT count(*) FROM job_shortlist"), 1);
    assert_eq!(n("SELECT count(*) FROM companies"), 1);
    assert_eq!(n("SELECT count(*) FROM index_runs"), 1);
    assert_eq!(n("SELECT count(*) FROM jobs_fts_map WHERE dirty = 1"), 2, "every stored listing is queued for the FTS table");
    assert_eq!(n("SELECT count(*) FROM jobs WHERE detail_key IS NULL"), 2);
    let found = index::candidates(&store, &resume::matching::query::parse("frontend").unwrap(), 300, 10).unwrap();
    assert_eq!(found.iter().map(|l| l.id.as_str()).collect::<Vec<_>>(), vec!["00000000000000b1"]);
    assert!(index::candidates(&store, &resume::matching::query::parse("backend").unwrap(), 300, 10).unwrap().is_empty(), "closed rows stay out");
    drop(store);
    let store = Store::open(&path).unwrap();
    assert_eq!(store.schema_version().unwrap(), MIGRATIONS.last().unwrap().version, "re-opening changes nothing (later migrations apply too)");
}

/// 5,000 open listings: the FTS prefilter, the load, the match, the filters and the ranking of an
/// index search. Release builds must stay under 300 ms (`cargo test --release`); debug builds
/// only record the time.
#[test]
fn five_thousand_open_listings_are_searched_and_ranked_fast() {
    let store = filled(5_000);
    let (lex, profile) = lex_and_profile();
    let prefs = Preferences::default();
    let scorer = Scorer::in_use(&prefs, None);
    index::sync_fts(&store).unwrap();
    let started = std::time::Instant::now();
    let pq = resume::matching::query::parse("Senior Frontend Developer").unwrap();
    let cands = index::candidates(&store, &pq, NOW, index::INDEX_CANDIDATES).unwrap();
    let mut cursor = SearchCursor::default();
    let r = search_index(&q("Senior Frontend Developer"), &[], &lex, &profile, &prefs, &scorer, &mut cursor, &cands);
    let ms = started.elapsed().as_millis();
    eprintln!("index search over 5,000: {} candidates, {} results, {ms} ms", cands.len(), r.results.len());
    assert!(!r.results.is_empty());
    if !cfg!(debug_assertions) {
        assert!(ms <= 300, "release index search took {ms} ms");
    }
}

/// More than one page of matches: Load more pages over the stored candidates and never repeats one.
#[test]
fn load_more_pages_over_the_stored_candidates() {
    let store = filled(1_500);
    let (lex, profile) = lex_and_profile();
    let prefs = Preferences::default();
    let scorer = Scorer::in_use(&prefs, None);
    let pq = resume::matching::query::parse("engineer").unwrap();
    let cands = index::candidates(&store, &pq, NOW, index::INDEX_CANDIDATES).unwrap();
    let mut cursor = SearchCursor::default();
    let first = search_index(&q("engineer"), &[], &lex, &profile, &prefs, &scorer, &mut cursor, &cands);
    assert!(cursor.has_more(), "more than one page of matches");
    let second = search_index(&q("engineer"), &[], &lex, &profile, &prefs, &scorer, &mut cursor, &cands);
    let a: std::collections::HashSet<String> = first.results.iter().map(|l| l.id.clone()).collect();
    assert!(!second.results.is_empty());
    assert!(second.results.iter().all(|l| !a.contains(&l.id)), "no listing twice");
    assert!(first.from_index && second.from_index);
    assert!(first.searched.is_empty(), "no source was asked");
}

/// Export and Delete everything leave the FTS table's own (derived) tables alone, and after a
/// delete the index is empty and searchable again.
#[test]
fn delete_everything_clears_the_fts_rows_and_export_skips_them() {
    let store = filled(12);
    index::sync_fts(&store).unwrap();
    let tables = resume::store::privacy::user_tables(store.conn()).unwrap();
    assert!(tables.contains(&"jobs".to_string()) && tables.contains(&"jobs_fts_map".to_string()));
    assert!(tables.iter().all(|t| t == "jobs_fts_map" || !t.starts_with("jobs_fts")), "no FTS table or shadow table: {tables:?}");
    resume::store::privacy::wipe(&store).unwrap();
    let pq = resume::matching::query::parse("frontend").unwrap();
    assert!(index::candidates(&store, &pq, NOW, 100).unwrap().is_empty());
    let fts: i64 = store.conn().query_row("SELECT count(*) FROM jobs_fts WHERE jobs_fts MATCH 'frontend'", [], |r| r.get(0)).unwrap();
    assert_eq!(fts, 0, "no FTS row is left behind");
    index::ingest(&store, "lever:orbitdemo", &[listing(0, "lever:orbitdemo")], false, NOW).unwrap();
    store.companies().insert(&NewCompany { ats: "lever".into(), slug: "orbitdemo".into(), name: "Orbit".into(), category: "other".into(), region: String::new(), origin: "user".into() }, NOW).unwrap();
    assert_eq!(index::candidates(&store, &resume::matching::query::parse("frontend").unwrap(), NOW, 100).unwrap().len(), 1);
}

/// A realistic index (fictional): 20,000 open listings with 5-8 KB descriptions, the size the
/// smoke test refreshed. "Senior Frontend Developer" end to end (FTS prefilter, load, match,
/// filters, ranking) stays under a second in release.
#[test]
fn a_realistic_index_answers_a_common_query_in_under_a_second() {
    let store = Store::open_in_memory().unwrap();
    company(&store, "lever", "orbitdemo");
    company(&store, "greenhouse", "nimbusdemo");
    let filler = "We build products for millions of fictional users across India and beyond, with a small team that ships every week, writes tests, reviews code kindly and cares about accessibility, performance and good documentation. ";
    let mut by: std::collections::BTreeMap<&str, Vec<BoardJob>> = Default::default();
    for i in 0..20_000 {
        let src = ["lever:orbitdemo", "greenhouse:nimbusdemo", "board:remotive"][i % 3];
        let mut j = listing(i, src);
        j.listing.description = format!("{} {}", j.listing.description, filler.repeat(25 + i % 15));
        by.entry(src).or_default().push(j);
    }
    for (src, jobs) in by {
        index::ingest(&store, src, &jobs, false, NOW - DAY).unwrap();
    }
    index::sync_fts(&store).unwrap();
    let (lex, profile) = lex_and_profile();
    let prefs = Preferences::default();
    let scorer = Scorer::in_use(&prefs, None);
    for round in 0..2 {
        let started = std::time::Instant::now();
        let pq = resume::matching::query::parse("Senior Frontend Developer").unwrap();
        let cands = index::candidates(&store, &pq, NOW, index::INDEX_CANDIDATES).unwrap();
        let loaded = started.elapsed().as_millis();
        let mut cursor = SearchCursor::default();
        let r = search_index(&q("Senior Frontend Developer"), &[], &lex, &profile, &prefs, &scorer, &mut cursor, &cands);
        let ms = started.elapsed().as_millis();
        eprintln!("round {round}: {} candidates loaded in {loaded} ms, {} results, {ms} ms in all", cands.len(), r.results.len());
        if !cfg!(debug_assertions) {
            assert!(ms < 1_000, "release index search took {ms} ms");
        }
    }
}
