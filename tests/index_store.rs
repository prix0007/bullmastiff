//! job-index phase A (tasks 1.5): the local index in the `jobs` table. Upsert keeps first-seen and
//! sets open, source key and content hash; closed detection needs two complete misses; a 304, an
//! error, a 429, a truncated body or a parse failure change nothing; a mass disappearance is held
//! back once (suspect); board-feed rows are never closed by absence; a failing board backs off and
//! a 404 three times in a row is gone. FICTIONAL listings.

use resume::jobs::feeds::{BoardJob, FetchFailure};
use resume::jobs::index::{self, IngestOutcome};
use resume::jobsearch::Listing;
use resume::store::Store;

fn job(n: u32) -> BoardJob {
    BoardJob {
        external_id: format!("{n}"),
        listing: Listing {
            id: resume::jobsearch::listing_id(&format!("https://jobs.lever.co/orbitdemo/{n}")),
            title: format!("Frontend Engineer {n}"),
            company: "Orbit Demo".into(),
            location: "Bengaluru, India".into(),
            url: format!("https://jobs.lever.co/orbitdemo/{n}"),
            source: "lever:orbitdemo".into(),
            posted: Some("2026-12-01".into()),
            description: format!("Fictional role {n}: React and TypeScript."),
            ..Default::default()
        },
    }
}

fn jobs(ns: impl IntoIterator<Item = u32>) -> Vec<BoardJob> {
    ns.into_iter().map(job).collect()
}

const KEY: &str = "lever:orbitdemo";

fn row(store: &Store, n: u32) -> (String, i64, Option<i64>, i64, i64) {
    let id = resume::jobsearch::listing_id(&format!("https://jobs.lever.co/orbitdemo/{n}"));
    store
        .conn()
        .query_row("SELECT status, missing_runs, closed_ms, first_seen_ms, last_seen_ms FROM jobs WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
        .unwrap()
}

fn status(store: &Store, n: u32) -> (String, i64) {
    let r = row(store, n);
    (r.0, r.1)
}

#[test]
fn upsert_sets_open_source_key_hash_and_keeps_first_seen() {
    let store = Store::open_in_memory().unwrap();
    let out = index::ingest(&store, KEY, &jobs(1..=3), true, 1_000).unwrap();
    assert_eq!(out, IngestOutcome { new: 3, updated: 0, reopened: 0, missing: 0, closed: 0, suspect: false, open: 3 });
    let (st, missing, closed, first, last) = row(&store, 1);
    assert_eq!((st.as_str(), missing, closed, first, last), ("open", 0, None, 1_000, 1_000));
    let (key, ext, hash, norm): (String, String, String, String) =
        store.conn().query_row("SELECT source_key, external_id, content_hash, title_norm FROM jobs WHERE url = 'https://jobs.lever.co/orbitdemo/1'", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap();
    assert_eq!((key.as_str(), ext.as_str()), (KEY, "1"));
    assert_eq!(hash.len(), 16, "a short content hash");
    assert!(!norm.is_empty(), "the normalised title is stored");
    // Seen again on Wednesday: first-seen stays Monday's.
    let out = index::ingest(&store, KEY, &jobs(1..=3), true, 5_000).unwrap();
    assert_eq!((out.new, out.updated), (0, 0), "unchanged content is not an update");
    let (_, _, _, first, last) = row(&store, 1);
    assert_eq!((first, last), (1_000, 5_000));
    let mut changed = jobs(1..=3);
    changed[0].listing.description.push_str(" Now hybrid.");
    let out = index::ingest(&store, KEY, &changed, true, 6_000).unwrap();
    assert_eq!(out.updated, 1);
    let s = store.index_sources().get(KEY).unwrap().unwrap();
    assert_eq!((s.last_status.as_deref(), s.open_count, s.list_size, s.failures), (Some("200"), 3, 3, 0));
}

#[test]
fn closed_after_two_complete_misses_and_reopened_when_back() {
    let store = Store::open_in_memory().unwrap();
    index::ingest(&store, KEY, &jobs(1..=10), true, 1).unwrap();
    let out = index::ingest(&store, KEY, &jobs(1..=9), true, 2).unwrap();
    assert_eq!((out.missing, out.closed), (1, 0));
    assert_eq!(status(&store, 10), ("open".into(), 1), "one miss: still open");
    let out = index::ingest(&store, KEY, &jobs(1..=9), true, 3).unwrap();
    assert_eq!((out.missing, out.closed, out.open), (1, 1, 9));
    let (st, _, closed, _, _) = row(&store, 10);
    assert_eq!((st.as_str(), closed), ("closed", Some(3)), "two misses: closed with closed_ms");
    let out = index::ingest(&store, KEY, &jobs(1..=10), true, 4).unwrap();
    assert_eq!(out.reopened, 1);
    let (st, missing, closed, _, _) = row(&store, 10);
    assert_eq!((st.as_str(), missing, closed), ("open", 0, None), "back again: open");
    // A miss then a return resets the count.
    index::ingest(&store, KEY, &jobs(1..=9), true, 5).unwrap();
    index::ingest(&store, KEY, &jobs(1..=10), true, 6).unwrap();
    index::ingest(&store, KEY, &jobs(1..=9), true, 7).unwrap();
    assert_eq!(status(&store, 10), ("open".into(), 1));
}

#[test]
fn not_modified_errors_and_incomplete_fetches_change_nothing() {
    let store = Store::open_in_memory().unwrap();
    index::ingest(&store, KEY, &jobs(1..=10), true, 1).unwrap();
    index::ingest(&store, KEY, &jobs(1..=9), true, 2).unwrap();
    let before: Vec<(String, i64)> = (1..=10).map(|n| status(&store, n)).collect();
    for f in [
        FetchFailure { message: "HTTP 503".into(), status: Some(503), retry_after_s: None },
        FetchFailure { message: "HTTP 429".into(), status: Some(429), retry_after_s: Some(120) },
        FetchFailure { message: "request failed: timed out".into(), status: None, retry_after_s: None },
        FetchFailure { message: "page larger than 4 MB".into(), status: None, retry_after_s: None },
        FetchFailure { message: "Lever response is not JSON".into(), status: None, retry_after_s: None },
    ] {
        index::record_failure(&store, KEY, &f, 4).unwrap();
    }
    // An incomplete list (a cut board) upserts what it has but closes nothing.
    index::ingest(&store, KEY, &jobs(1..=2), false, 5).unwrap();
    let after: Vec<(String, i64)> = (1..=10).map(|n| status(&store, n)).collect();
    assert_eq!(before, after);
    assert_eq!(status(&store, 10), ("open".into(), 1), "still one miss, never two");
    let s = store.index_sources().get(KEY).unwrap().unwrap();
    assert_eq!(s.failures, 5);
}

#[test]
fn a_mass_disappearance_is_held_back_once_and_flags_suspect() {
    let store = Store::open_in_memory().unwrap();
    index::ingest(&store, KEY, &jobs(1..=40), true, 1).unwrap();
    let out = index::ingest(&store, KEY, &[], true, 2).unwrap();
    assert!(out.suspect);
    assert_eq!((out.missing, out.closed), (0, 0));
    assert!((1..=40).all(|n| status(&store, n) == ("open".into(), 0)), "no listing marked missing");
    assert_eq!(store.index_sources().get(KEY).unwrap().unwrap().last_status.as_deref(), Some("suspect"), "Settings shows the board as suspect");
    // The next run decides: still empty, so the misses count from here.
    let out = index::ingest(&store, KEY, &[], true, 3).unwrap();
    assert!(!out.suspect);
    assert_eq!(out.missing, 40);
    assert!((1..=40).all(|n| status(&store, n) == ("open".into(), 1)));
    // Five or fewer gone is never a mass disappearance; more than half of a small board is fine too.
    let store = Store::open_in_memory().unwrap();
    index::ingest(&store, KEY, &jobs(1..=6), true, 1).unwrap();
    let out = index::ingest(&store, KEY, &jobs(1..=1), true, 2).unwrap();
    assert!(!out.suspect, "5 missing is not more than five");
    assert_eq!(out.missing, 5);
    // Half or less of a big board is a normal update.
    let store = Store::open_in_memory().unwrap();
    index::ingest(&store, KEY, &jobs(1..=40), true, 1).unwrap();
    let out = index::ingest(&store, KEY, &jobs(1..=20), true, 2).unwrap();
    assert!(!out.suspect);
    assert_eq!(out.missing, 20);
}

#[test]
fn board_feed_rows_are_never_closed_by_absence() {
    let store = Store::open_in_memory().unwrap();
    let mut feed: Vec<BoardJob> = jobs(1..=3);
    for j in &mut feed {
        j.listing.source = "remotive".into();
    }
    index::ingest(&store, "board:remotive", &feed, true, 1).unwrap();
    for t in 2..5 {
        index::ingest(&store, "board:remotive", &[], true, t).unwrap();
    }
    assert!((1..=3).all(|n| status(&store, n) == ("open".into(), 0)));
    // And a company board's absence never touches another source's rows.
    index::ingest(&store, KEY, &[], true, 9).unwrap();
    assert!((1..=3).all(|n| status(&store, n) == ("open".into(), 0)));
}

#[test]
fn a_failing_board_backs_off_and_three_404s_are_gone() {
    let store = Store::open_in_memory().unwrap();
    let hour = 3_600_000u64;
    let f503 = FetchFailure { message: "HTTP 503".into(), status: Some(503), retry_after_s: None };
    index::record_failure(&store, KEY, &f503, 0).unwrap();
    let s = store.index_sources().get(KEY).unwrap().unwrap();
    assert_eq!((s.failures, s.retry_at_ms), (1, Some(6 * hour)), "interval × 2^0");
    index::record_failure(&store, KEY, &f503, 0).unwrap();
    assert_eq!(store.index_sources().get(KEY).unwrap().unwrap().retry_at_ms, Some(12 * hour), "interval × 2^1");
    for _ in 0..5 {
        index::record_failure(&store, KEY, &f503, 0).unwrap();
    }
    assert_eq!(store.index_sources().get(KEY).unwrap().unwrap().retry_at_ms, Some(24 * hour), "capped at 24 h");
    // One success resets it.
    index::ingest(&store, KEY, &jobs(1..=1), true, 50).unwrap();
    let s = store.index_sources().get(KEY).unwrap().unwrap();
    assert_eq!((s.failures, s.retry_at_ms, s.last_ok_ms), (0, None, Some(50)));

    let f404 = FetchFailure { message: "HTTP 404".into(), status: Some(404), retry_after_s: None };
    for _ in 0..2 {
        index::record_failure(&store, KEY, &f404, 60).unwrap();
    }
    assert_ne!(store.index_sources().get(KEY).unwrap().unwrap().last_status.as_deref(), Some("gone"));
    index::record_failure(&store, KEY, &f404, 60).unwrap();
    let s = store.index_sources().get(KEY).unwrap().unwrap();
    assert_eq!(s.last_status.as_deref(), Some("gone"), "404 three times in a row");
    assert!(!index::is_due(&s, 10 * 24 * hour), "a gone board is not fetched until Retry");
    index::retry(&store, KEY).unwrap();
    let s = store.index_sources().get(KEY).unwrap().unwrap();
    assert!(index::is_due(&s, 61), "Retry makes it due at once");
}

#[test]
fn open_company_listings_reads_open_rows_of_enabled_companies_only() {
    let store = Store::open_in_memory().unwrap();
    let ins = |ats: &str, slug: &str| {
        store
            .companies()
            .insert(&resume::store::companies::NewCompany { ats: ats.into(), slug: slug.into(), name: "Orbit Demo".into(), category: "other".into(), region: String::new(), origin: "user".into() }, 1)
            .unwrap()
    };
    let orbit = ins("lever", "orbitdemo");
    index::ingest(&store, KEY, &jobs(1..=3), true, 1).unwrap();
    index::ingest(&store, KEY, &jobs(1..=2), true, 2).unwrap();
    index::ingest(&store, KEY, &jobs(1..=2), true, 3).unwrap();
    let got = index::open_company_listings(&store, 100).unwrap();
    assert_eq!(got.len(), 2, "the closed one is left out");
    assert!(got.iter().all(|l| l.source == KEY && !l.description.is_empty()));
    store.companies().set_enabled(orbit.id, false).unwrap();
    assert!(index::open_company_listings(&store, 100).unwrap().is_empty(), "a paused company's listings are not shown");
    store.companies().set_enabled(orbit.id, true).unwrap();
    store.companies().set_removed(orbit.id, true).unwrap();
    assert!(index::open_company_listings(&store, 100).unwrap().is_empty(), "nor a removed one's");
    store.companies().set_removed(orbit.id, false).unwrap();
    assert_eq!(index::open_company_listings(&store, 100).unwrap().len(), 2, "Undo brings its listings back");
}

#[test]
fn a_304_repeats_the_last_list_so_what_it_lacked_closes() {
    let store = Store::open_in_memory().unwrap();
    index::ingest(&store, KEY, &jobs(1..=10), true, 1).unwrap();
    index::ingest(&store, KEY, &jobs(1..=9), true, 2).unwrap();
    assert_eq!(status(&store, 10), ("open".into(), 1));
    let closed = index::record_not_modified(&store, KEY, 3).unwrap();
    assert_eq!(closed, 1, "the board is unchanged: still missing, the second miss");
    let (st, _, closed_ms, _, _) = row(&store, 10);
    assert_eq!((st.as_str(), closed_ms), ("closed", Some(3)));
    assert!((1..=9).all(|n| status(&store, n) == ("open".into(), 0)), "what was listed stays open");
    assert_eq!(index::record_not_modified(&store, KEY, 4).unwrap(), 0);
}

#[test]
fn a_suspect_fetch_keeps_no_validators_so_the_next_run_reads_the_list_again() {
    let store = Store::open_in_memory().unwrap();
    let list = |ns: Vec<BoardJob>| resume::jobs::feeds::BoardList { jobs: ns, complete: true, ..Default::default() };
    index::store_fresh(&store, KEY, &list(jobs(1..=40)), Some("W/\"a\""), None, 1).unwrap();
    assert_eq!(store.index_sources().get(KEY).unwrap().unwrap().etag.as_deref(), Some("W/\"a\""));
    let out = index::store_fresh(&store, KEY, &list(vec![]), Some("W/\"b\""), Some("Tue"), 2).unwrap();
    assert!(out.suspect);
    let s = store.index_sources().get(KEY).unwrap().unwrap();
    assert_eq!((s.etag, s.last_modified), (None, None), "no 304 can hide the held-back absences");
    // A light Greenhouse list (descriptions too big) is remembered as a big board.
    let mut light = list(jobs(1..=3));
    light.light = true;
    index::store_fresh(&store, "greenhouse:big", &light, None, None, 3).unwrap();
    assert!(store.index_sources().get("greenhouse:big").unwrap().unwrap().list_size > resume::jobs::feeds::GH_CONTENT_MAX_JOBS);
}
