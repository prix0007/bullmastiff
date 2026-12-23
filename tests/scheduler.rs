//! Phase 3 T3: the scheduler with a fake clock and a scripted runner (no network): due and not
//! yet due, restarts, overlapping ticks, de-duplication across runs, per-source backoff,
//! new-match notifications, cancel, bounded runs, the nightly retrain and inbox polling.

use resume::jobsearch::{listing_id, Listing, Query, SearchResult, SourceError};
use resume::learning::feedback::FeedbackKind;
use resume::scheduler::backoff::{delay_ms, MAX_BACKOFF_MS};
use resume::scheduler::clock::{retrain_due, Clock, FakeClock, DAY_MS, HOUR_MS};
use resume::scheduler::notify::{new_matches, top, Seen};
use resume::scheduler::{RunError, Runner, Scheduler, Trigger};
use resume::store::jobs::{JobRecord, NewFeedback, NewMatch};
use resume::store::scheduler::{NewSavedSearch, RunStatus, SavedQuery, SourceBackoff};
use resume::store::SharedStore;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

/// 2025-11-08 01:00 UTC.
const T0: u64 = 20_400 * DAY_MS + HOUR_MS;

fn listing(url: &str, title: &str, company: &str, location: &str, source: &str, fit: f64) -> Listing {
    Listing {
        id: listing_id(url),
        url: url.into(),
        title: title.into(),
        company: company.into(),
        location: location.into(),
        source: source.into(),
        fit,
        description: format!("{title} at {company}"),
        ..Default::default()
    }
}

/// A runner that answers from a script: the listings to return (each belongs to its `source`),
/// the sources that fail, the queries that error, an optional delay and an optional gate that
/// blocks the search until the test releases it. It records every call.
#[derive(Default)]
struct Script {
    sources: Vec<String>,
    results: Mutex<Vec<Listing>>,
    failing: Mutex<HashSet<String>>,
    broken_queries: Mutex<HashSet<String>>,
    delay: Mutex<Duration>,
    gate: Mutex<Option<mpsc::Receiver<()>>>,
    calls: Mutex<Vec<(String, HashSet<String>)>>,
}

impl Script {
    fn new() -> Arc<Script> {
        Arc::new(Script { sources: vec!["remotive".into(), "arbeitnow".into(), "lever:orbitworks".into()], ..Default::default() })
    }
    fn set_results(&self, l: Vec<Listing>) {
        *self.results.lock().unwrap() = l;
    }
    fn fail(&self, source: &str, on: bool) {
        let mut f = self.failing.lock().unwrap();
        if on {
            f.insert(source.into());
        } else {
            f.remove(source);
        }
    }
    fn calls(&self) -> Vec<(String, HashSet<String>)> {
        self.calls.lock().unwrap().clone()
    }
}

impl Runner for Script {
    fn search(&self, q: &Query, skip: &HashSet<String>) -> anyhow::Result<SearchResult> {
        self.calls.lock().unwrap().push((q.q.clone(), skip.clone()));
        let gate = self.gate.lock().unwrap().take();
        if let Some(rx) = gate {
            let _ = rx.recv_timeout(Duration::from_secs(10));
        }
        let d = *self.delay.lock().unwrap();
        if !d.is_zero() {
            std::thread::sleep(d);
        }
        if self.broken_queries.lock().unwrap().contains(&q.q) {
            anyhow::bail!("profile could not be read");
        }
        let failing = self.failing.lock().unwrap().clone();
        let mut r = SearchResult::default();
        for s in &self.sources {
            if skip.contains(s) {
                r.skipped.push(s.clone());
            } else {
                r.searched.push(s.clone());
                if failing.contains(s) {
                    r.errors.push(SourceError { source: s.clone(), error: "timed out after 20 s".into() });
                }
            }
        }
        let asked: HashSet<&String> = r.searched.iter().filter(|s| !failing.contains(*s)).collect();
        r.results = self.results.lock().unwrap().iter().filter(|l| asked.contains(&l.source)).cloned().collect();
        r.results.sort_by(|a, b| b.fit.total_cmp(&a.fit));
        Ok(r)
    }
}

struct World {
    store: SharedStore,
    clock: Arc<FakeClock>,
    runner: Arc<Script>,
    sched: Arc<Scheduler>,
    _dir: Option<tempfile::TempDir>,
}

fn world() -> World {
    let store = SharedStore::in_memory().unwrap();
    let clock = Arc::new(FakeClock::new(T0));
    let runner = Script::new();
    let sched = Arc::new(Scheduler::new(store.clone(), clock.clone(), runner.clone(), Arc::new(tokio::sync::Semaphore::new(1))));
    World { store, clock, runner, sched, _dir: None }
}

fn save(w: &World, q: &str, interval_hours: u32, min_score: u32) -> i64 {
    let s = NewSavedSearch { query: SavedQuery { q: q.into(), location: None, remote_only: false }, interval_hours, min_score, enabled: true };
    w.store.with(|db| db.scheduler().create(&s, w.clock.now_ms())).unwrap()
}

fn runs_of(w: &World, id: i64) -> Vec<resume::store::scheduler::ScheduledRun> {
    w.store.with(|db| db.scheduler().runs_of(id, 100)).unwrap()
}

fn notifications(w: &World) -> Vec<resume::store::scheduler::Notification> {
    w.store.with(|db| db.scheduler().notifications(100)).unwrap()
}

fn backoff(w: &World, id: i64, source: &str) -> Option<SourceBackoff> {
    w.store.with(|db| db.scheduler().backoffs(id)).unwrap().into_iter().find(|b| b.source == source)
}

fn at(w: &World, ms: u64) {
    w.clock.set(ms);
}

// ---------------------------------------------------------------- pure parts

#[test]
fn backoff_doubles_from_one_interval_and_is_capped_at_a_day() {
    assert_eq!(delay_ms(HOUR_MS, 1), HOUR_MS);
    assert_eq!(delay_ms(HOUR_MS, 2), 2 * HOUR_MS);
    assert_eq!(delay_ms(HOUR_MS, 3), 4 * HOUR_MS);
    assert_eq!(delay_ms(12 * HOUR_MS, 2), DAY_MS);
    assert_eq!(delay_ms(12 * HOUR_MS, 3), DAY_MS, "48 h is capped at 24 h");
    assert_eq!(delay_ms(HOUR_MS, 200), MAX_BACKOFF_MS, "no overflow however many failures");
    assert_eq!(delay_ms(7 * DAY_MS, 1), MAX_BACKOFF_MS, "a weekly search waits a day, not a week");
    assert_eq!(MAX_BACKOFF_MS, DAY_MS);
}

#[test]
fn retrain_is_due_once_a_day_after_3am_local_and_on_a_stale_start() {
    let day = 20_400 * DAY_MS;
    let h = |n: u64| day + n * HOUR_MS;
    // Start-up: none yet, or older than 24 h.
    assert!(retrain_due(h(1), 0, None, true));
    assert!(retrain_due(h(1), 0, Some(h(1) - DAY_MS - 1), true));
    assert!(!retrain_due(h(1), 0, Some(h(1) - 2 * HOUR_MS), true), "a fresh retrain is not repeated on start-up");
    // Nightly: before 03:00 no, from 03:00 once.
    assert!(!retrain_due(h(2), 0, Some(h(1) - DAY_MS + HOUR_MS), false));
    assert!(retrain_due(h(3), 0, Some(h(1)), false));
    assert!(!retrain_due(h(4), 0, Some(h(3)), false), "once a day");
    assert!(!retrain_due(h(23), 0, Some(h(3)), false));
    assert!(retrain_due(h(27), 0, Some(h(3)), false), "the next night");
    // 03:00 local in UTC+05:30 is 21:30 UTC the day before.
    let ist = (5 * 60 + 30) * 60_000;
    assert!(!retrain_due(day - 3 * HOUR_MS, ist, Some(day - 20 * HOUR_MS), false));
    assert!(retrain_due(day - 2 * HOUR_MS - 30 * 60_000, ist, Some(day - 20 * HOUR_MS), false));
}

#[test]
fn new_matches_are_first_seen_not_dismissed_and_at_least_the_minimum() {
    let a = listing("https://x.test/a", "A", "Co", "Remote", "remotive", 72.0);
    let b = listing("https://x.test/b", "B", "Co", "Remote", "remotive", 65.0);
    let c = listing("https://x.test/c", "C", "Co", "Remote", "remotive", 59.9);
    let d = listing("https://x.test/d", "D", "Co", "Remote", "remotive", 90.0);
    let e = listing("https://x.test/e", "E", "Co", "Remote", "remotive", 95.0);
    let results = vec![e.clone(), d.clone(), a.clone(), b.clone(), c.clone()];
    let seen = [Seen { known: true, dismissed: false }, Seen { known: false, dismissed: true }, Seen::default(), Seen::default(), Seen::default()];
    let new = new_matches(&results, &seen, 60.0);
    assert_eq!(new.iter().map(|l| l.title.as_str()).collect::<Vec<_>>(), ["A", "B"], "known, dismissed and below 60 are out");
    assert_eq!(top(&new).unwrap().title, "A");
    assert!(top(&[]).is_none());
    assert!(new_matches(&results, &seen, 0.0).iter().any(|l| l.title == "C"), "a minimum of 0 lets every new listing in");
}

// ---------------------------------------------------------------- runs

#[tokio::test(flavor = "multi_thread")]
async fn a_search_runs_when_it_is_due_and_not_before() {
    let w = world();
    w.runner.set_results(vec![listing("https://x.test/1", "Frontend Engineer", "Acme", "Remote", "remotive", 80.0)]);
    let id = save(&w, "react", 24, 60);
    // A new search is due right away.
    assert_eq!(w.sched.tick().await.ran, vec![id]);
    assert_eq!(runs_of(&w, id).len(), 1);
    at(&w, T0 + 23 * HOUR_MS);
    assert!(w.sched.tick().await.ran.is_empty(), "23 hours after a 24-hour search ran");
    at(&w, T0 + 24 * HOUR_MS);
    assert_eq!(w.sched.tick().await.ran, vec![id]);
    let runs = runs_of(&w, id);
    assert_eq!(runs.len(), 2);
    assert!(runs.iter().all(|r| r.status == RunStatus::Ok && r.finished_ms.is_some()), "{runs:?}");
    assert_eq!(runs[0].result_count, 1);
    // A disabled search never runs.
    w.store
        .with(|db| {
            let s = db.scheduler().get(id)?.unwrap();
            db.scheduler().update(id, &NewSavedSearch { query: s.query, interval_hours: 24, min_score: 60, enabled: false }, T0)
        })
        .unwrap();
    at(&w, T0 + 72 * HOUR_MS);
    assert!(w.sched.tick().await.ran.is_empty());
    assert_eq!(w.runner.calls().len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_restart_does_not_rerun_a_search_that_ran_within_its_interval() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    let clock = Arc::new(FakeClock::new(T0));
    let id = {
        let store = SharedStore::open(&path).unwrap();
        let runner = Script::new();
        let w = World { store: store.clone(), clock: clock.clone(), runner: runner.clone(), sched: Arc::new(Scheduler::new(store, clock.clone(), runner, Arc::new(tokio::sync::Semaphore::new(1)))), _dir: None };
        let id = save(&w, "react", 24, 60);
        assert_eq!(w.sched.tick().await.ran, vec![id]);
        id
    };
    // The process stops; 2 hours later it starts again on the same file.
    clock.set(T0 + 2 * HOUR_MS);
    let store = SharedStore::open(&path).unwrap();
    let runner = Script::new();
    let sched = Scheduler::new(store.clone(), clock.clone(), runner.clone(), Arc::new(tokio::sync::Semaphore::new(1)));
    sched.start().await;
    assert!(sched.tick().await.ran.is_empty(), "ran 2 hours ago");
    assert!(runner.calls().is_empty());
    clock.set(T0 + 24 * HOUR_MS);
    assert_eq!(sched.tick().await.ran, vec![id]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_left_running_by_a_stopped_process_is_marked_failed_on_start() {
    let w = world();
    let id = save(&w, "react", 24, 60);
    let run = w.store.with(|db| db.scheduler().start_run(id, &json!({"q": "react"}), T0)).unwrap();
    w.sched.start().await;
    let r = w.store.with(|db| db.scheduler().run(run)).unwrap().unwrap();
    assert_eq!(r.status, RunStatus::Failed);
    assert!(r.detail.note.as_deref().unwrap_or_default().contains("stopped"), "{:?}", r.detail);
}

#[tokio::test(flavor = "multi_thread")]
async fn overlapping_ticks_do_not_run_a_search_twice() {
    let w = world();
    *w.runner.delay.lock().unwrap() = Duration::from_millis(150);
    let a = save(&w, "react", 24, 60);
    let b = save(&w, "svelte", 24, 60);
    let (x, y) = tokio::join!(w.sched.tick(), w.sched.tick());
    let mut ran: Vec<i64> = x.ran.into_iter().chain(y.ran).collect();
    ran.sort();
    assert_eq!(ran, vec![a, b], "each search ran once");
    assert_eq!(w.runner.calls().len(), 2);
    assert_eq!(runs_of(&w, a).len() + runs_of(&w, b).len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_listing_seen_before_by_url_or_by_company_title_location_does_not_notify_again() {
    let w = world();
    let id = save(&w, "react", 24, 60);
    let a = listing("https://x.test/a", "Senior React Engineer", "Acme", "Remote", "remotive", 72.0);
    let b = listing("https://x.test/b", "Frontend Engineer", "Globex", "Berlin", "arbeitnow", 65.0);
    w.runner.set_results(vec![a.clone(), b.clone()]);
    let out = w.sched.run(id, Trigger::Scheduled).await.unwrap();
    assert_eq!(out.status, RunStatus::Ok);
    assert_eq!((out.result_count, out.new_count), (2, 2));
    let n = notifications(&w);
    assert_eq!(n.len(), 1);
    assert_eq!(n[0].count, 2);
    assert_eq!((n[0].top_title.as_str(), n[0].top_company.as_str()), ("Senior React Engineer", "Acme"), "names the best new match");
    assert_eq!(n[0].top_job_id.as_deref(), Some(a.id.as_str()));
    assert_eq!(n[0].query_text, "react");
    assert_eq!(n[0].search_run_id, out.run_id);
    assert_eq!(n[0].saved_search_id, Some(id));
    assert!(n[0].read_ms.is_none(), "unread");
    let run = w.store.with(|db| db.scheduler().run(out.run_id.unwrap())).unwrap().unwrap();
    assert_eq!(run.detail.new, vec![a.id.clone(), b.id.clone()]);
    assert_eq!(run.new_count, 2);

    // Same URL; the same role (company, title, location in another case and spacing) under a new
    // URL; and one listing that is really new.
    let b2 = listing("https://y.test/elsewhere/b", "frontend  engineer", "GLOBEX", "berlin", "arbeitnow", 66.0);
    let c = listing("https://x.test/c", "Staff Frontend Engineer", "Initech", "Remote", "remotive", 81.0);
    w.runner.set_results(vec![a.clone(), b2, c.clone()]);
    at(&w, T0 + 24 * HOUR_MS);
    let out = w.sched.run(id, Trigger::Scheduled).await.unwrap();
    assert_eq!((out.result_count, out.new_count), (3, 1));
    let n = notifications(&w);
    assert_eq!(n.len(), 2);
    assert_eq!((n[0].count, n[0].top_title.as_str()), (1, "Staff Frontend Engineer"), "newest first");
    // A listing already stored has its last-seen time refreshed.
    let stored = w.store.with(|db| db.jobs().get(&a.id)).unwrap().unwrap();
    assert_eq!((stored.first_seen_ms, stored.last_seen_ms), (T0, T0 + 24 * HOUR_MS));

    // Nothing new: no notification.
    at(&w, T0 + 48 * HOUR_MS);
    let out = w.sched.run(id, Trigger::Scheduled).await.unwrap();
    assert_eq!(out.new_count, 0);
    assert!(out.notification_id.is_none());
    assert_eq!(notifications(&w).len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn below_the_minimum_or_dismissed_listings_do_not_notify() {
    let w = world();
    let id = save(&w, "react", 24, 60);
    let low = listing("https://x.test/low", "Junior Developer", "Acme", "Remote", "remotive", 59.0);
    w.runner.set_results(vec![low]);
    let out = w.sched.run(id, Trigger::Scheduled).await.unwrap();
    assert_eq!((out.result_count, out.new_count), (1, 0));
    assert!(notifications(&w).is_empty(), "59 is below the minimum of 60");

    // A dismissed job (stored by an earlier manual search) never notifies.
    let d = listing("https://x.test/dismissed", "Frontend Engineer", "Hooli", "Remote", "remotive", 90.0);
    w.store
        .with(|db| {
            db.jobs().upsert(&JobRecord::from_listing(&d, T0))?;
            db.jobs().record_match(&NewMatch { job_id: d.id.clone(), search_run_id: None, score: 90.0, features: json!({}), explanation: json!({}), scored_ms: T0 })?;
            db.jobs().record_feedback(&NewFeedback { job_id: Some(d.id.clone()), app_id: None, kind: FeedbackKind::Dismiss, features: json!({}), at_ms: T0 })?;
            Ok(())
        })
        .unwrap();
    w.runner.set_results(vec![d]);
    let out = w.sched.run(id, Trigger::Manual).await.unwrap();
    assert_eq!(out.new_count, 0);
    assert!(notifications(&w).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failing_source_backs_off_1x_2x_4x_while_the_others_still_return_results() {
    let w = world();
    let id = save(&w, "react", 1, 0);
    w.runner.set_results(vec![
        listing("https://x.test/r", "React Engineer", "Acme", "Remote", "remotive", 80.0),
        listing("https://x.test/a", "Frontend Engineer", "Globex", "Berlin", "arbeitnow", 70.0),
    ]);
    w.runner.fail("remotive", true);
    let skips = |w: &World| w.runner.calls().into_iter().map(|(_, s)| s.contains("remotive")).collect::<Vec<_>>();

    // t0: tried, fails: 1 interval.
    assert_eq!(w.sched.tick().await.ran, vec![id]);
    let b = backoff(&w, id, "remotive").unwrap();
    assert_eq!((b.failures, b.retry_at_ms), (1, T0 + HOUR_MS));
    assert!(b.error.contains("timed out"), "{b:?}");
    let run = &runs_of(&w, id)[0];
    assert_eq!(run.status, RunStatus::Ok, "the run itself still succeeds");
    assert_eq!(run.result_count, 1, "the others' results are still ranked and stored");
    assert_eq!(run.detail.errors.iter().map(|e| e.source.as_str()).collect::<Vec<_>>(), ["remotive"]);

    // t0+1h: tried again (its 1 interval is over), fails: 2 intervals.
    at(&w, T0 + HOUR_MS);
    w.sched.tick().await;
    assert_eq!(backoff(&w, id, "remotive").unwrap().retry_at_ms, T0 + 3 * HOUR_MS);
    // t0+2h: skipped, the others still run.
    at(&w, T0 + 2 * HOUR_MS);
    assert_eq!(w.sched.tick().await.ran, vec![id]);
    assert_eq!(runs_of(&w, id)[0].detail.skipped, vec!["remotive".to_string()]);
    assert_eq!(runs_of(&w, id)[0].result_count, 1);
    assert_eq!(backoff(&w, id, "remotive").unwrap().failures, 2, "a skip is not a failure");
    // t0+3h: tried, fails: 4 intervals.
    at(&w, T0 + 3 * HOUR_MS);
    w.sched.tick().await;
    let b = backoff(&w, id, "remotive").unwrap();
    assert_eq!((b.failures, b.retry_at_ms), (3, T0 + 7 * HOUR_MS));
    for h in 4..7 {
        at(&w, T0 + h * HOUR_MS);
        w.sched.tick().await;
    }
    assert_eq!(skips(&w), [false, false, true, false, true, true, true]);

    // Run now tries every source, even one in backoff.
    w.sched.run(id, Trigger::Manual).await.unwrap();
    assert!(!w.runner.calls().last().unwrap().1.contains("remotive"));
    assert_eq!(backoff(&w, id, "remotive").unwrap().failures, 4);

    // It recovers: one success resets it.
    w.runner.fail("remotive", false);
    at(&w, T0 + 7 * HOUR_MS + 20 * HOUR_MS);
    w.sched.tick().await;
    assert!(backoff(&w, id, "remotive").is_none(), "reset by one success");
    assert_eq!(runs_of(&w, id)[0].result_count, 2);
    at(&w, T0 + 28 * HOUR_MS);
    w.sched.tick().await;
    assert!(!w.runner.calls().last().unwrap().1.contains("remotive"), "back to the normal interval");
}

#[tokio::test(flavor = "multi_thread")]
async fn backoff_never_exceeds_24_hours() {
    let w = world();
    let id = save(&w, "react", 12, 0);
    w.runner.fail("arbeitnow", true);
    let mut now = T0;
    for _ in 0..4 {
        at(&w, now);
        w.sched.run(id, Trigger::Manual).await.unwrap();
        let b = backoff(&w, id, "arbeitnow").unwrap();
        assert!(b.retry_at_ms - now <= DAY_MS, "{b:?}");
        now += DAY_MS;
    }
    assert_eq!(backoff(&w, id, "arbeitnow").unwrap().failures, 4);
}

#[tokio::test(flavor = "multi_thread")]
async fn run_now_can_be_cancelled_and_is_recorded_as_cancelled() {
    let w = world();
    let id = save(&w, "react", 24, 0);
    w.runner.set_results(vec![listing("https://x.test/1", "React Engineer", "Acme", "Remote", "remotive", 80.0)]);
    let (tx, rx) = mpsc::channel();
    *w.runner.gate.lock().unwrap() = Some(rx);
    let s = w.sched.clone();
    let h = tokio::spawn(async move { s.run(id, Trigger::Manual).await });
    for _ in 0..200 {
        if !w.runner.calls().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(w.sched.is_running(id));
    assert!(matches!(w.sched.run(id, Trigger::Manual).await, Err(RunError::AlreadyRunning)), "never two runs of one search");
    assert!(w.sched.cancel(id));
    let out = tokio::time::timeout(Duration::from_secs(2), h).await.expect("cancel answers at once").unwrap().unwrap();
    assert_eq!(out.status, RunStatus::Cancelled);
    tx.send(()).unwrap();
    let mut status = RunStatus::Running;
    for _ in 0..200 {
        status = runs_of(&w, id)[0].status;
        if status != RunStatus::Running && !w.sched.is_running(id) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(status, RunStatus::Cancelled);
    assert!(!w.sched.is_running(id));
    assert!(w.store.with(|db| db.jobs().list()).unwrap().is_empty(), "a cancelled run stores no listings");
    assert!(notifications(&w).is_empty());
    assert!(!w.sched.cancel(id), "nothing left to cancel");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cancel_stands_even_when_the_caller_waiting_for_the_run_has_gone() {
    // The HUD posts Cancel and then stops waiting: the Run now request (and its future) goes away.
    let w = world();
    let id = save(&w, "react", 24, 0);
    w.runner.set_results(vec![listing("https://x.test/1", "React Engineer", "Acme", "Remote", "remotive", 80.0)]);
    let (tx, rx) = mpsc::channel();
    *w.runner.gate.lock().unwrap() = Some(rx);
    let s = w.sched.clone();
    let h = tokio::spawn(async move { s.run(id, Trigger::Manual).await });
    for _ in 0..200 {
        if !w.runner.calls().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    h.abort();
    let _ = h.await;
    assert!(w.sched.cancel(id), "the run's thread is still going");
    assert_eq!(runs_of(&w, id)[0].status, RunStatus::Cancelled, "recorded at once");
    tx.send(()).unwrap();
    for _ in 0..200 {
        if !w.sched.is_running(id) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(!w.sched.is_running(id));
    assert_eq!(runs_of(&w, id)[0].status, RunStatus::Cancelled);
    assert!(w.store.with(|db| db.jobs().list()).unwrap().is_empty(), "nothing from a cancelled run is stored");
    assert!(notifications(&w).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failing_run_never_stops_the_scheduler_and_runs_are_bounded_in_time() {
    let w = world();
    w.runner.broken_queries.lock().unwrap().insert("broken".into());
    let a = save(&w, "broken", 24, 60);
    let b = save(&w, "react", 24, 60);
    let report = w.sched.tick().await;
    assert_eq!(report.ran, vec![a, b], "the next due search still runs");
    let ra = &runs_of(&w, a)[0];
    assert_eq!(ra.status, RunStatus::Failed);
    assert!(ra.detail.note.as_deref().unwrap_or_default().contains("profile could not be read"), "{:?}", ra.detail);
    assert_eq!(runs_of(&w, b)[0].status, RunStatus::Ok);

    // A run that takes too long is recorded as failed and the scheduler moves on.
    let store = w.store.clone();
    let slow = Script::new();
    *slow.delay.lock().unwrap() = Duration::from_millis(400);
    let sched = Scheduler::new(store, w.clock.clone(), slow.clone(), Arc::new(tokio::sync::Semaphore::new(1))).with_run_timeout(Duration::from_millis(50));
    let c = save(&w, "slow", 24, 60);
    let t = std::time::Instant::now();
    let out = sched.run(c, Trigger::Manual).await.unwrap();
    assert!(t.elapsed() < Duration::from_millis(350), "answered at the timeout");
    assert_eq!(out.status, RunStatus::Failed);
    assert!(out.note.as_deref().unwrap_or_default().contains("timed out"), "{out:?}");
    tokio::time::sleep(Duration::from_millis(600)).await;
    let rc = &runs_of(&w, c)[0];
    assert_eq!(rc.status, RunStatus::Failed, "the late answer is not stored");
    assert!(w.store.with(|db| db.jobs().list()).unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn unknown_searches_are_refused_and_deleting_one_keeps_its_runs_unlinked() {
    let w = world();
    assert!(matches!(w.sched.run(999, Trigger::Manual).await, Err(RunError::NotFound)));
    let id = save(&w, "react", 24, 0);
    w.runner.set_results(vec![listing("https://x.test/1", "React Engineer", "Acme", "Remote", "remotive", 80.0)]);
    w.runner.fail("arbeitnow", true);
    let out = w.sched.run(id, Trigger::Manual).await.unwrap();
    assert!(backoff(&w, id, "arbeitnow").is_some());
    assert!(w.store.with(|db| db.scheduler().delete(id)).unwrap());
    let run = w.store.with(|db| db.scheduler().run(out.run_id.unwrap())).unwrap().unwrap();
    assert_eq!(run.saved_search_id, None, "kept, unlinked");
    assert_eq!(notifications(&w)[0].saved_search_id, None);
    assert!(w.store.with(|db| db.scheduler().backoffs(id)).unwrap().is_empty(), "backoff goes with it");
    assert!(!w.store.with(|db| db.scheduler().delete(id)).unwrap());
}

#[tokio::test(flavor = "multi_thread")]
async fn old_runs_are_pruned_but_each_jobs_latest_match_is_kept() {
    let w = world();
    let id = save(&w, "react", 1, 0);
    let l = listing("https://x.test/1", "React Engineer", "Acme", "Remote", "remotive", 80.0);
    w.runner.set_results(vec![l.clone()]);
    for h in 0..(resume::scheduler::RUNS_KEPT as u64 + 5) {
        at(&w, T0 + h * HOUR_MS);
        w.sched.tick().await;
    }
    let runs = runs_of(&w, id);
    // The first run's notification keeps that run.
    assert!(runs.len() <= resume::scheduler::RUNS_KEPT + 1, "{}", runs.len());
    assert!(w.store.with(|db| db.jobs().latest_match(&l.id)).unwrap().is_some());
    let matches = w.store.with(|db| db.jobs().matches_for(&l.id)).unwrap();
    assert!(matches.len() <= resume::scheduler::RUNS_KEPT + 1, "{}", matches.len());
}

// ---------------------------------------------------------------- nightly retrain

struct Lcg(u64);
impl Lcg {
    fn unit(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
}

/// `n` labelled events whose taste the hand weights cannot see (as in tests/learning_api.rs).
fn seed(store: &SharedStore, n: usize, from: usize) {
    let mut r = Lcg(8);
    store
        .with(|s| {
            for i in 0..n {
                let x: Vec<f64> = (0..8).map(|_| (r.unit() * 100.0).round() / 100.0).collect();
                let positive = 3.0 * x[5] - 3.0 * x[7] - 2.0 * x[0] > 0.0;
                let features = Value::Object(resume::learning::feedback::FEATURES.iter().zip(&x).map(|(k, v)| (k.to_string(), json!(v))).collect());
                let kind = if positive { FeedbackKind::Save } else { FeedbackKind::Dismiss };
                s.jobs().record_feedback(&NewFeedback { job_id: None, app_id: Some(format!("seed-{}", from + i)), kind, features, at_ms: 1_000 * ((from + i) as u64 + 1) })?;
            }
            Ok(())
        })
        .unwrap();
}

fn retrains(w: &World) -> usize {
    w.store.with(|db| db.learning().count()).unwrap()
}

fn in_use(w: &World) -> String {
    w.store
        .with(|db| resume::learning::model::in_use(db, &resume::matching::preferences::Preferences::default()))
        .map(|s| serde_json::to_value(s.ranking()).unwrap().as_str().unwrap().to_string())
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn the_nightly_retrain_runs_once_a_day_and_switches_the_model_only_when_the_gate_passes() {
    let w = world();
    // 01:00 on start-up with no retrain yet: one now.
    assert!(w.sched.start().await);
    assert_eq!(retrains(&w), 1);
    assert_eq!(in_use(&w), "hand");
    at(&w, T0 + HOUR_MS);
    assert!(!w.sched.tick().await.retrained, "02:00");

    // Too few events: the nightly retrain records its decision and keeps the hand weights.
    seed(&w.store, 12, 0);
    at(&w, T0 + 2 * HOUR_MS);
    assert!(w.sched.tick().await.retrained, "03:00");
    assert_eq!(retrains(&w), 2);
    let d = w.store.with(|db| db.learning().latest()).unwrap().unwrap();
    assert!(!d.decision.used);
    assert_eq!(d.trained_ms, T0 + 2 * HOUR_MS);
    assert_eq!(in_use(&w), "hand");
    at(&w, T0 + 3 * HOUR_MS);
    assert!(!w.sched.tick().await.retrained, "once a day");
    at(&w, T0 + 20 * HOUR_MS);
    assert!(!w.sched.tick().await.retrained);

    // Enough events with a taste the hand weights miss: the next night switches to the model.
    seed(&w.store, 48, 12);
    at(&w, T0 + 26 * HOUR_MS);
    assert!(w.sched.tick().await.retrained, "03:00 the next day");
    assert_eq!(retrains(&w), 3);
    assert_eq!(in_use(&w), "learned");

    // A restart 2 hours after a retrain does not retrain again.
    let again = Scheduler::new(w.store.clone(), w.clock.clone(), w.runner.clone(), Arc::new(tokio::sync::Semaphore::new(1)));
    at(&w, T0 + 28 * HOUR_MS);
    assert!(!again.start().await);
    assert_eq!(retrains(&w), 3);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_nightly_retrain_waits_its_turn_behind_a_retrain_already_running() {
    let store = SharedStore::in_memory().unwrap();
    let clock = Arc::new(FakeClock::new(T0 + 2 * HOUR_MS));
    let permit = Arc::new(tokio::sync::Semaphore::new(1));
    let sched = Scheduler::new(store.clone(), clock, Script::new(), permit.clone());
    let held = permit.clone().try_acquire_owned().unwrap();
    assert!(!sched.retrain_if_due(false).await, "skipped while POST /api/learning/retrain runs");
    drop(held);
    assert!(sched.retrain_if_due(false).await);
    assert_eq!(store.with(|db| db.learning().count()).unwrap(), 1);
}

// ---------------------------------------------------------------- inbox polling

#[tokio::test(start_paused = true)]
async fn inbox_polling_calls_check_at_its_interval_and_never_twice_at_once() {
    let calls = Arc::new(AtomicUsize::new(0));
    let active = Arc::new(AtomicUsize::new(0));
    let most = Arc::new(AtomicUsize::new(0));
    let (c, a, m) = (calls.clone(), active.clone(), most.clone());
    let h = resume::scheduler::inbox::spawn_poller(Duration::from_secs(300), move || {
        let (c, a, m) = (c.clone(), a.clone(), m.clone());
        async move {
            let now = a.fetch_add(1, Ordering::SeqCst) + 1;
            m.fetch_max(now, Ordering::SeqCst);
            c.fetch_add(1, Ordering::SeqCst);
            // A slow IMAP check: longer than the interval.
            tokio::time::sleep(Duration::from_secs(400)).await;
            a.fetch_sub(1, Ordering::SeqCst);
        }
    });
    tokio::time::sleep(Duration::from_secs(299)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 0, "not before the interval");
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1, "at 300 s");
    // The next check starts one interval after the previous one finished (300 + 400 + 300 s).
    tokio::time::sleep(Duration::from_secs(698)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    tokio::time::sleep(Duration::from_secs(3_000)).await;
    assert_eq!(most.load(Ordering::SeqCst), 1, "never two checks at once");
    h.abort();
}

#[test]
fn the_switch_is_read_from_the_environment() {
    // Only this test touches the variable.
    std::env::set_var(resume::scheduler::ENV_SWITCH, "off");
    assert!(!resume::scheduler::enabled_by_env());
    for v in ["0", "false", "NO", " Off "] {
        std::env::set_var(resume::scheduler::ENV_SWITCH, v);
        assert!(!resume::scheduler::enabled_by_env(), "{v}");
    }
    std::env::set_var(resume::scheduler::ENV_SWITCH, "1");
    assert!(resume::scheduler::enabled_by_env());
    std::env::remove_var(resume::scheduler::ENV_SWITCH);
    assert!(resume::scheduler::enabled_by_env(), "on unless switched off");
}
