//! job-index phase A (tasks 1.1): the starter list of company boards (`resources/companies.toml`),
//! the `companies` table and its seed merge, the watchlist as watched companies, and the V13
//! migration on a database that already holds jobs, a shortlist and applications. FICTIONAL data.

use resume::jobs::companies::{self, merge_seed, seed, SeedCompany, CATEGORIES};
use resume::jobs::feeds::Ats;
use resume::store::migrations::{self, MIGRATIONS};
use resume::store::Store;
use std::collections::HashSet;

fn count(conn: &rusqlite::Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |r| r.get(0)).unwrap()
}

fn entry(name: &str, ats: &str, slug: &str) -> SeedCompany {
    SeedCompany { name: name.into(), ats: ats.into(), slug: slug.into(), category: "devtools".into(), region: "remote".into(), verified_on: "2026-12-09".into(), ..Default::default() }
}

#[test]
fn the_starter_list_parses_and_every_entry_is_complete() {
    let list = seed().expect("resources/companies.toml parses");
    assert!(list.len() >= 200, "the verified seed has at least 200 boards, got {}", list.len());
    let mut keys = HashSet::new();
    for c in &list {
        assert!(!c.name.trim().is_empty(), "{c:?} has a name");
        let ats = Ats::parse(&c.ats).unwrap_or_else(|| panic!("{} has a known ATS: {}", c.name, c.ats));
        assert!(companies::slug_ok(ats, &c.slug), "{}: slug {:?} is a valid board name", c.name, c.slug);
        assert!(CATEGORIES.contains(&c.category.as_str()), "{}: category {:?} is known", c.name, c.category);
        assert!(c.verified_on.len() == 10 && c.verified_on.starts_with("20"), "{}: verified_on {:?}", c.name, c.verified_on);
        assert!(keys.insert((c.ats.clone(), c.slug.to_ascii_lowercase())), "duplicate board {}:{}", c.ats, c.slug);
    }
    // Decisions of the change: SmartRecruiters joins the seed (India coverage); Workable stays for user adds.
    assert!(list.iter().any(|c| c.ats == "smartrecruiters"), "the seed has SmartRecruiters boards");
    assert!(Ats::parse("workable").is_some(), "Workable stays an ATS for companies the user adds");
}

#[test]
fn the_seed_merge_adds_new_rows_keeps_user_rows_and_never_revives_a_removed_one() {
    let store = Store::open_in_memory().unwrap();
    let v1 = vec![entry("Acme Labs", "lever", "acmelabs"), entry("Nimbus Demo", "greenhouse", "nimbusdemo")];
    assert_eq!(merge_seed(&store, &v1, 1_000).unwrap(), 2);
    assert_eq!(merge_seed(&store, &v1, 2_000).unwrap(), 0, "a second merge adds nothing");
    let db = store.companies();
    let acme = db.find("lever", "acmelabs").unwrap().unwrap();
    assert_eq!((acme.origin.as_str(), acme.enabled, acme.removed, acme.added_ms), ("seed", true, false, 1_000));

    // The user removes Acme Labs and adds their own board.
    assert!(db.set_removed(acme.id, true).unwrap());
    db.insert(&resume::store::companies::NewCompany { ats: "ashby".into(), slug: "lumendemo".into(), name: "Lumen Demo".into(), category: "other".into(), region: String::new(), origin: "user".into() }, 3_000)
        .unwrap();

    // A newer app version ships the same starter list plus one more board.
    let v2 = vec![entry("Acme Labs", "lever", "acmelabs"), entry("Nimbus Demo", "greenhouse", "nimbusdemo"), entry("Lumen Demo", "ashby", "lumendemo"), entry("Orbit Demo", "lever", "orbitdemo")];
    assert_eq!(merge_seed(&store, &v2, 4_000).unwrap(), 1, "only Orbit Demo is new");
    let acme = db.find("lever", "acmelabs").unwrap().unwrap();
    assert!(acme.removed && !acme.enabled, "a removed starter company stays removed");
    assert_eq!(db.find("ashby", "lumendemo").unwrap().unwrap().origin, "user", "the user's row is kept as theirs");
    let fetched: Vec<String> = db.enabled().unwrap().into_iter().map(|c| c.slug).collect();
    assert!(!fetched.contains(&"acmelabs".to_string()), "a removed company is not fetched");
    assert_eq!(fetched.len(), 3);
}

#[test]
fn the_watchlist_imports_as_watched_user_companies_and_reads_back_the_same() {
    let store = Store::open_in_memory().unwrap();
    merge_seed(&store, &[entry("Nimbus Demo", "greenhouse", "nimbusdemo")], 1).unwrap();
    let text = "# my companies\ngreenhouse:acme\nhttps://jobs.lever.co/orbitdemo\ngreenhouse:nimbusdemo\nnot a board\n";
    store.watchlist().set(text).unwrap();
    companies::ensure_ready(&store, &[entry("Nimbus Demo", "greenhouse", "nimbusdemo")], 2).unwrap();
    companies::ensure_ready(&store, &[entry("Nimbus Demo", "greenhouse", "nimbusdemo")], 3).unwrap();
    let db = store.companies();
    let acme = db.find("greenhouse", "acme").unwrap().expect("greenhouse:acme imported");
    assert!(acme.watched && acme.enabled && !acme.removed);
    assert_eq!(acme.origin, "user");
    assert!(db.find("lever", "orbitdemo").unwrap().unwrap().watched, "a board link imports too");
    let nimbus = db.find("greenhouse", "nimbusdemo").unwrap().unwrap();
    assert!(nimbus.watched, "a starter company on the watchlist is marked watched");
    assert_eq!(nimbus.origin, "seed", "and stays a starter company");
    assert_eq!(count(store.conn(), "SELECT count(*) FROM companies WHERE watched = 1"), 3, "imported once, no duplicates");
    assert_eq!(store.watchlist().get().unwrap(), text, "the watchlist text reads back the same");

    // Watching a removed company puts it back in the list.
    let orbit = db.find("lever", "orbitdemo").unwrap().unwrap();
    db.set_removed(orbit.id, true).unwrap();
    store.watchlist().set("lever:orbitdemo\n").unwrap();
    let orbit = db.find("lever", "orbitdemo").unwrap().unwrap();
    assert!(orbit.watched && !orbit.removed && orbit.enabled, "a watched company is in the list");

    // Editing the watchlist text moves the watched mark.
    store.watchlist().set("lever:orbitdemo\n").unwrap();
    assert!(!db.find("greenhouse", "acme").unwrap().unwrap().watched);
    assert!(db.find("lever", "orbitdemo").unwrap().unwrap().watched);
}

/// The V12 schema with a user's data (jobs, a shortlist, an application, feedback, the watchlist)
/// migrates to V13 with every row intact; old jobs become open with a source key.
#[test]
fn v13_is_additive_on_a_database_with_jobs_shortlist_and_applications() {
    let v13 = MIGRATIONS.iter().position(|m| m.name == "job_index").expect("a migration named job_index");
    assert_eq!(MIGRATIONS[v13].version, 13, "numbered after V12");
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    migrations::apply(&mut conn, &MIGRATIONS[..v13]).unwrap();
    conn.execute_batch(
        r#"
        INSERT INTO jobs (id, url, title, company, location, remote, source, posted, description, tags_json, dedup_key, first_seen_ms, last_seen_ms)
        VALUES ('00000000000000a1', 'https://job-boards.greenhouse.io/nimbusdemo/jobs/7001', 'Senior Frontend Engineer', 'Nimbus Demo', 'Bengaluru, India', 0, 'greenhouse:nimbusdemo', '2026-12-01', 'React', '["react"]', 'nimbus demo|senior frontend engineer|bengaluru india', 100, 200),
               ('00000000000000a2', 'https://remotive.example/jobs/1', 'Frontend Developer', 'Globe Demo', 'Worldwide', 1, 'remotive', NULL, 'Vue', '[]', 'globe demo|frontend developer|worldwide', 300, 400);
        INSERT INTO job_shortlist (id, url, listing_json, added_ms) VALUES ('00000000000000a1', 'https://job-boards.greenhouse.io/nimbusdemo/jobs/7001', '{"id":"00000000000000a1","title":"Senior Frontend Engineer","company":"Nimbus Demo","location":"","remote":false,"url":"https://job-boards.greenhouse.io/nimbusdemo/jobs/7001","source":"greenhouse:nimbusdemo","posted":null,"description":""}', 500);
        INSERT INTO applications (id, job, slug, status, notes, created_ms, updated_ms, jd_file, pdf, tex, match_pct, report_json)
        VALUES ('app-1', 'Nimbus Demo Senior Frontend Engineer', 'nimbus-demo', 'applied', 'Jordan Sample applied', 1, 2, 'jd.txt', 'out.pdf', 'out.tex', 87.5, '{}');
        INSERT INTO feedback_events (job_id, app_id, kind, features_json, at_ms) VALUES ('00000000000000a1', NULL, 'save', '{}', 600);
        INSERT INTO settings (key, value, updated_ms) VALUES ('watchlist', '"greenhouse:nimbusdemo\n"', 0);
        "#,
    )
    .unwrap();
    let before_apps: String = conn.query_row("SELECT json_group_array(json_array(id, job, status, match_pct)) FROM applications", [], |r| r.get(0)).unwrap();
    drop(conn);

    let store = Store::open(&path).unwrap();
    let conn = store.conn();
    assert_eq!(count(conn, "SELECT count(*) FROM jobs"), 2);
    assert_eq!(count(conn, "SELECT count(*) FROM job_shortlist"), 1);
    assert_eq!(count(conn, "SELECT count(*) FROM feedback_events WHERE job_id = '00000000000000a1'"), 1);
    let after_apps: String = conn.query_row("SELECT json_group_array(json_array(id, job, status, match_pct)) FROM applications", [], |r| r.get(0)).unwrap();
    assert_eq!(before_apps, after_apps, "applications unchanged");
    assert_eq!(count(conn, "SELECT count(*) FROM jobs WHERE status = 'open' AND missing_runs = 0 AND closed_ms IS NULL"), 2, "old jobs are open");
    let keys: Vec<String> = conn.prepare("SELECT source_key FROM jobs ORDER BY id").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert_eq!(keys, vec!["greenhouse:nimbusdemo".to_string(), "board:remotive".to_string()]);
    let first_seen: i64 = conn.query_row("SELECT first_seen_ms FROM jobs WHERE id = '00000000000000a1'", [], |r| r.get(0)).unwrap();
    assert_eq!(first_seen, 100, "first-seen kept");
    for t in ["companies", "index_sources", "index_runs"] {
        assert_eq!(count(conn, &format!("SELECT count(*) FROM {t}")), 0, "{t} starts empty");
    }
    assert_eq!(store.watchlist().get().unwrap(), "greenhouse:nimbusdemo\n", "the watchlist text is kept");
    // Re-opening an up-to-date database changes nothing.
    drop(store);
    let store = Store::open(&path).unwrap();
    assert_eq!(count(store.conn(), "SELECT count(*) FROM jobs"), 2);
}
