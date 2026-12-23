//! The local job index (job-index phase A, D4-D7): company-board listings upserted into `jobs`
//! with a status, closed detection over complete fetches, each source's fetch state with backoff,
//! and the manual "Refresh companies" pass (one worker per ATS host, polite, cancellable, each
//! board committed on its own so no store lock is held during network I/O).

use crate::fetch::Sources;
use crate::jobs::feeds::{self, Ats, BoardJob, CompanyBoard, FetchFailure, FetchOutcome, HostGate, Validators};
use crate::jobsearch::{Endpoints, Listing};
use crate::store::companies::{IndexRun, SourceState};
use crate::store::{SharedStore, Store};
use anyhow::Result;
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

/// The refresh interval the backoff is based on until phase B makes it a setting (D6, D7).
pub const DEFAULT_INTERVAL_MS: u64 = 6 * 3_600_000;
/// The most stored company listings a live search reads (newest first).
pub const SEARCH_INDEX_CAP: usize = 3_000;
/// How long a host that answered 429 or 503 without `Retry-After` is left alone.
pub const HOST_BACKOFF_MS: u64 = 10 * 60_000;
/// A fetch that would mark more than this many listings missing, and more than half of a board,
/// is held back once (D5).
const SUSPECT_MIN: usize = 5;
/// Misses in a row that close a listing.
const CLOSE_AFTER: i64 = 2;
/// 404s in a row that make a board gone.
const GONE_AFTER: u32 = 3;

/// What one ingest did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct IngestOutcome {
    pub new: usize,
    /// Seen before with different content.
    pub updated: usize,
    /// Closed before, listed again.
    pub reopened: usize,
    /// Open listings absent from this complete fetch (closed ones included).
    pub missing: usize,
    pub closed: usize,
    /// The absences were held back: more than half the board (and more than five) at once.
    pub suspect: bool,
    /// Open listings of the source after the ingest.
    pub open: usize,
}

fn fnv(text: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in text.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

/// A listing version's hash: what a user sees of it.
pub fn content_hash(l: &Listing) -> String {
    let salary = l.salary.as_ref().map(|s| format!("{}-{}{}", s.min, s.max, s.currency)).unwrap_or_default();
    fnv(&[l.title.as_str(), &l.company, &l.location, if l.remote { "1" } else { "0" }, &l.url, l.posted.as_deref().unwrap_or(""), &salary, &l.description].join("\u{1f}"))
}

/// Days from 1970-01-01 for a proleptic Gregorian date.
pub(crate) fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// "2026-12-01..." as milliseconds (the day's start, UTC).
pub fn posted_ms(posted: Option<&str>) -> Option<i64> {
    let p = posted?.trim();
    let (y, m, d) = (p.get(0..4)?.parse::<i64>().ok()?, p.get(5..7)?.parse::<u32>().ok()?, p.get(8..10)?.parse::<u32>().ok()?);
    ((1..=12).contains(&m) && (1..=31).contains(&d) && (1990..=2100).contains(&y)).then(|| days_from_civil(y, m, d) * 86_400_000)
}

fn is_board_feed(key: &str) -> bool {
    key.starts_with("board:")
}

/// Store a source's listings. Every listing is upserted as open (first-seen kept, missing count
/// reset). After a `complete` fetch of a company board, its open listings that are absent count a
/// miss and close at the second; when more than half of the board (and more than five) would go
/// at once, nothing is marked and the board is flagged suspect, unless it already was (the next
/// run decides). Board feeds (`board:*`) are never closed by absence. A complete fetch also
/// records the source as fetched (200 or suspect), resetting its backoff.
pub fn ingest(db: &Store, source_key: &str, jobs: &[BoardJob], complete: bool, now_ms: u64) -> Result<IngestOutcome> {
    ingest_with(db, source_key, jobs, complete, false, now_ms)
}

/// [`ingest`] for a list without descriptions (a big Greenhouse board, SmartRecruiters): a
/// listing whose list entry is unchanged keeps the description its details brought (D3); a
/// changed one gets the list's text until its details are fetched again.
pub fn ingest_with(db: &Store, source_key: &str, jobs: &[BoardJob], complete: bool, list_only: bool, now_ms: u64) -> Result<IngestOutcome> {
    db.transaction(|db| {
        let conn = db.conn();
        let prev = db.index_sources().get(source_key)?.unwrap_or_else(|| SourceState { source_key: source_key.into(), ..Default::default() });
        let open_before: Vec<(String, i64)> = {
            let mut st = conn.prepare("SELECT id, missing_runs FROM jobs WHERE source_key = ?1 AND status = 'open'")?;
            let rows = st.query_map([source_key], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        let mut out = IngestOutcome::default();
        let mut present: HashSet<String> = HashSet::new();
        for j in jobs {
            let l = &j.listing;
            if l.id.is_empty() || !present.insert(l.id.clone()) {
                continue;
            }
            // Another row already owns this URL under another id: leave it.
            let owner: Option<String> = conn.query_row("SELECT id FROM jobs WHERE url = ?1", [&l.url], |r| r.get(0)).optional()?;
            if owner.as_deref().is_some_and(|o| o != l.id) {
                continue;
            }
            let hash = content_hash(l);
            let existing: Option<(String, Option<String>)> = conn.query_row("SELECT status, content_hash FROM jobs WHERE id = ?1", [&l.id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
            let salary = l.salary.as_ref().map(serde_json::to_string).transpose()?;
            let title_norm = crate::matching::synonyms::normalise_title(&l.title);
            match &existing {
                None => out.new += 1,
                Some((status, old)) => {
                    if status == "closed" {
                        out.reopened += 1;
                    }
                    if old.as_deref() != Some(hash.as_str()) {
                        out.updated += 1;
                    }
                }
            }
            conn.execute(
                "INSERT INTO jobs (id, url, title, company, location, remote, source, posted, description, tags_json, dedup_key, first_seen_ms, last_seen_ms,
                                   status, source_key, external_id, missing_runs, closed_ms, content_hash, title_norm, posted_ms, salary_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, 'open', ?13, ?14, 0, NULL, ?15, ?16, ?17, ?18)
                 ON CONFLICT (id) DO UPDATE SET
                     url = excluded.url, title = excluded.title, company = excluded.company, location = excluded.location,
                     remote = excluded.remote, source = excluded.source, posted = excluded.posted,
                     description = CASE WHEN ?19 AND jobs.detail_key = excluded.content_hash THEN jobs.description ELSE excluded.description END,
                     detail_key = CASE WHEN ?19 AND jobs.detail_key = excluded.content_hash THEN jobs.detail_key ELSE NULL END,
                     tags_json = excluded.tags_json, dedup_key = excluded.dedup_key, last_seen_ms = MAX(jobs.last_seen_ms, excluded.last_seen_ms),
                     status = 'open', source_key = excluded.source_key, external_id = excluded.external_id, missing_runs = 0, closed_ms = NULL,
                     content_hash = excluded.content_hash, title_norm = excluded.title_norm, posted_ms = excluded.posted_ms, salary_json = excluded.salary_json",
                params![
                    l.id,
                    l.url,
                    l.title,
                    l.company,
                    l.location,
                    l.remote,
                    l.source,
                    l.posted,
                    l.description,
                    serde_json::to_string(&l.tags)?,
                    crate::jobsearch::dedup_key(&l.company, &l.title, &l.location),
                    now_ms,
                    source_key,
                    j.external_id,
                    hash,
                    title_norm,
                    posted_ms(l.posted.as_deref()),
                    salary,
                    list_only,
                ],
            )?;
        }
        if complete && !is_board_feed(source_key) {
            let absent: Vec<&(String, i64)> = open_before.iter().filter(|(id, _)| !present.contains(id)).collect();
            let newly = absent.iter().filter(|(_, m)| *m == 0).count();
            if newly > SUSPECT_MIN && newly * 2 > open_before.len() && prev.last_status.as_deref() != Some("suspect") {
                out.suspect = true;
            } else {
                for (id, m) in absent {
                    out.missing += 1;
                    if m + 1 >= CLOSE_AFTER {
                        out.closed += 1;
                        conn.execute("UPDATE jobs SET missing_runs = ?2, status = 'closed', closed_ms = ?3 WHERE id = ?1", params![id, m + 1, now_ms])?;
                    } else {
                        conn.execute("UPDATE jobs SET missing_runs = ?2 WHERE id = ?1", params![id, m + 1])?;
                    }
                }
            }
        }
        out.open = conn.query_row("SELECT count(*) FROM jobs WHERE source_key = ?1 AND status = 'open'", [source_key], |r| r.get(0))?;
        if complete {
            db.index_sources().put(&SourceState {
                last_attempt_ms: Some(now_ms),
                last_ok_ms: Some(now_ms),
                last_status: Some(if out.suspect { "suspect" } else { "200" }.into()),
                last_error: None,
                failures: 0,
                not_found_runs: 0,
                retry_at_ms: None,
                open_count: out.open,
                list_size: jobs.len(),
                ..prev
            })?;
        }
        Ok(out)
    })
}

/// Record a fetch that answered fresh but was cut (an incomplete list): the source counts as
/// reached (no backoff), its validators and size are kept, nothing was closed.
pub fn record_partial(db: &Store, source_key: &str, list_size: usize, now_ms: u64) -> Result<()> {
    let prev = db.index_sources().get(source_key)?.unwrap_or_else(|| SourceState { source_key: source_key.into(), ..Default::default() });
    let open = db.conn().query_row("SELECT count(*) FROM jobs WHERE source_key = ?1 AND status = 'open'", [source_key], |r| r.get(0))?;
    db.index_sources().put(&SourceState { last_attempt_ms: Some(now_ms), last_ok_ms: Some(now_ms), last_status: Some("200".into()), last_error: None, failures: 0, not_found_runs: 0, retry_at_ms: None, open_count: open, list_size, ..prev })
}

/// Keep the validators a fresh answer sent, for the next conditional request.
pub fn record_validators(db: &Store, source_key: &str, etag: Option<&str>, last_modified: Option<&str>) -> Result<()> {
    db.conn().execute("UPDATE index_sources SET etag = ?2, last_modified = ?3 WHERE source_key = ?1", params![source_key, etag, last_modified])?;
    Ok(())
}

/// A 304: the board repeats its last complete list. What it listed stays open; what it lacked
/// (open listings already missed once) has now missed twice and closes. Returns how many closed.
pub fn record_not_modified(db: &Store, source_key: &str, now_ms: u64) -> Result<usize> {
    db.transaction(|db| {
        let prev = db.index_sources().get(source_key)?.unwrap_or_else(|| SourceState { source_key: source_key.into(), ..Default::default() });
        let closed = if is_board_feed(source_key) {
            0
        } else {
            db.conn().execute(
                "UPDATE jobs SET missing_runs = missing_runs + 1, status = 'closed', closed_ms = ?2
                 WHERE source_key = ?1 AND status = 'open' AND missing_runs >= ?3",
                params![source_key, now_ms, CLOSE_AFTER - 1],
            )?
        };
        let open = db.conn().query_row("SELECT count(*) FROM jobs WHERE source_key = ?1 AND status = 'open'", [source_key], |r| r.get(0))?;
        db.index_sources().put(&SourceState { last_attempt_ms: Some(now_ms), last_ok_ms: Some(now_ms), last_status: Some("304".into()), last_error: None, failures: 0, not_found_runs: 0, retry_at_ms: None, open_count: open, ..prev })?;
        Ok(closed)
    })
}

/// Store a fresh list: [`ingest`] (closing only after a complete list), the source's state, and
/// its validators for the next conditional request. A suspect fetch keeps no validators, so the
/// next run reads the whole list again instead of a 304. A Greenhouse list fetched without its
/// descriptions (too big) is remembered as a big board, so the next run does not try them again.
pub fn store_fresh(db: &Store, source_key: &str, list: &feeds::BoardList, etag: Option<&str>, last_modified: Option<&str>, now_ms: u64) -> Result<IngestOutcome> {
    db.transaction(|db| {
        let out = ingest_with(db, source_key, &list.jobs, list.complete, list_only(source_key, list), now_ms)?;
        let size = if list.light { list.jobs.len().max(feeds::GH_CONTENT_MAX_JOBS + 1) } else { list.jobs.len() };
        if !list.complete || list.light {
            record_partial(db, source_key, size, now_ms)?;
        }
        if out.suspect {
            record_validators(db, source_key, None, None)?;
        } else {
            record_validators(db, source_key, etag, last_modified)?;
        }
        Ok(out)
    })
}

/// A failed fetch changes no listing. The board backs off for interval × 2^(failures − 1), at
/// most 24 hours; a 404 three times in a row makes it gone (not fetched until Retry).
pub fn record_failure(db: &Store, source_key: &str, f: &FetchFailure, now_ms: u64) -> Result<()> {
    let mut st = db.index_sources().get(source_key)?.unwrap_or_else(|| SourceState { source_key: source_key.into(), ..Default::default() });
    st.failures = st.failures.saturating_add(1);
    st.last_attempt_ms = Some(now_ms);
    st.last_error = Some(f.message.chars().take(300).collect());
    st.not_found_runs = if f.status == Some(404) { st.not_found_runs.saturating_add(1) } else { 0 };
    if st.not_found_runs >= GONE_AFTER {
        st.last_status = Some("gone".into());
        st.retry_at_ms = None;
    } else {
        st.last_status = Some("error".into());
        st.retry_at_ms = Some(now_ms + crate::scheduler::backoff::delay_ms(DEFAULT_INTERVAL_MS, st.failures));
    }
    db.index_sources().put(&st)
}

/// Whether a board should be fetched at `now_ms`: not gone and out of its backoff.
pub fn is_due(st: &SourceState, now_ms: u64) -> bool {
    st.last_status.as_deref() != Some("gone") && st.retry_at_ms.is_none_or(|t| now_ms >= t)
}

/// Retry: a failing or gone board is due again at once.
pub fn retry(db: &Store, source_key: &str) -> Result<()> {
    db.conn().execute(
        "UPDATE index_sources SET retry_at_ms = NULL, not_found_runs = 0, last_status = CASE WHEN last_status = 'gone' THEN 'error' ELSE last_status END WHERE source_key = ?1",
        [source_key],
    )?;
    Ok(())
}

/// The open listings of the companies being fetched (in the list, not paused), newest first:
/// phase A's live search adds them to its results.
pub fn open_company_listings(db: &Store, limit: usize) -> Result<Vec<Listing>> {
    let mut st = db.conn().prepare(
        "SELECT j.id, j.url, j.title, j.company, j.location, j.remote, j.source, j.posted, j.description, j.tags_json, j.salary_json
         FROM jobs j JOIN companies c ON j.source_key = c.ats || ':' || c.slug
         WHERE j.status = 'open' AND c.enabled = 1 AND c.removed = 0
         ORDER BY COALESCE(j.posted_ms, j.first_seen_ms) DESC, j.id LIMIT ?1",
    )?;
    let rows = st.query_map([limit], |r| {
        let tags: String = r.get(9)?;
        let salary: Option<String> = r.get(10)?;
        Ok(Listing {
            id: r.get(0)?,
            url: r.get(1)?,
            title: r.get(2)?,
            company: r.get(3)?,
            location: r.get(4)?,
            remote: r.get(5)?,
            source: r.get(6)?,
            posted: r.get(7)?,
            description: r.get(8)?,
            tags: serde_json::from_str(&tags).unwrap_or_default(),
            salary: salary.and_then(|s| serde_json::from_str(&s).ok()),
            ..Default::default()
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

// ------------------------------------------------------------------ the refresh pass

/// A refresh's progress, as the API reports it.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Progress {
    pub trigger: String,
    pub started_ms: u64,
    /// Boards to fetch in this pass.
    pub total: usize,
    pub done: usize,
    pub requests: usize,
    pub not_modified: usize,
    pub new: usize,
    pub closed: usize,
    pub errors: usize,
    /// Boards left out: in backoff, gone, or their host is rate-limited.
    pub skipped: usize,
    /// Per ATS host, the board being fetched.
    pub current: BTreeMap<String, String>,
    /// Job details fetched (D3).
    pub details: usize,
}

/// A running refresh: its progress and the cancel switch.
#[derive(Default)]
pub struct Refresh {
    cancel: AtomicBool,
    progress: Mutex<Progress>,
}

impl Refresh {
    pub fn new(trigger: &str, started_ms: u64) -> Self {
        Refresh { cancel: AtomicBool::new(false), progress: Mutex::new(Progress { trigger: trigger.into(), started_ms, ..Default::default() }) }
    }
    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::SeqCst);
    }
    pub fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }
    pub fn progress(&self) -> Progress {
        self.progress.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }
    pub(crate) fn update(&self, f: impl FnOnce(&mut Progress)) {
        f(&mut self.progress.lock().unwrap_or_else(|p| p.into_inner()));
    }
}

/// What a refresh pass uses besides the store: the sources, the endpoints, the per-host gate, and
/// the board feeds with the queries they are asked (D9).
pub struct RefreshDeps<'a> {
    pub store: &'a SharedStore,
    pub sources: &'a (dyn Sources + Sync),
    pub ep: &'a Endpoints,
    pub gate: &'a HostGate,
    /// Enabled board feeds; asked only for `queries` (at most five), through the polite client.
    pub feeds: Vec<crate::portals::Feed>,
    pub queries: Vec<String>,
    /// The aggregators (phase E) and the place their searches name; each provider with a key is
    /// asked for the same queries.
    pub aggregators: Option<(&'a crate::jobs::aggregators::Aggregators, crate::jobs::aggregators::AggConfig)>,
}

/// [`refresh_all`] over the company boards only (phase A's manual pass).
pub fn refresh_companies(store: &SharedStore, sources: &(dyn Sources + Sync), ep: &Endpoints, gate: &HostGate, ctl: &Refresh, now: &(dyn Fn() -> u64 + Sync)) -> Result<IndexRun> {
    refresh_all(&RefreshDeps { store, sources, ep, gate, feeds: vec![], queries: vec![], aggregators: None }, ctl, now)
}

/// One refresh (D6): every enabled company board that is due, one worker per ATS host (strictly
/// one request at a time per host, spaced by `gate`), each board stored in its own transaction;
/// then, on the same host worker, the details of new tech-titled jobs of list-only boards (at most
/// 25 per board and 300 per refresh, D3). Meanwhile one more worker asks the board feeds for the
/// refresh queries and the aggregators (phase E). A 429 or 503 blocks that host for its
/// `Retry-After` (or ten minutes) and ends its pass; the other hosts go on. A cancel stops before
/// the next request and keeps what was stored. The run is recorded in `index_runs`. `now` is the
/// clock (the system clock in the app).
pub fn refresh_all(deps: &RefreshDeps<'_>, ctl: &Refresh, now: &(dyn Fn() -> u64 + Sync)) -> Result<IndexRun> {
    let (store, sources, ep, gate) = (deps.store, deps.sources, deps.ep, deps.gate);
    let started = now();
    let trigger = ctl.progress().trigger;
    let (companies, states, run_id) = store.with(|db| Ok((db.companies().enabled()?, db.index_sources().all()?, db.index_runs().start(&trigger, started)?)))?;
    let mut by_host: BTreeMap<&'static str, Vec<(CompanyBoard, Validators)>> = BTreeMap::new();
    let mut skipped = 0;
    for c in &companies {
        let Some(ats) = Ats::parse(&c.ats) else { continue };
        let st = states.get(&c.source_key()).cloned().unwrap_or_default();
        if !is_due(&st, started) || gate.blocked_until(ats.host(), started).is_some() {
            skipped += 1;
            continue;
        }
        let v = Validators { etag: st.etag.clone(), last_modified: st.last_modified.clone(), list_size: st.list_size };
        by_host.entry(ats.host()).or_default().push((CompanyBoard::new(ats, &c.slug, &c.name), v));
    }
    let feed_tasks: Vec<(crate::portals::Feed, String)> = deps.feeds.iter().flat_map(|f| deps.queries.iter().take(MAX_REFRESH_QUERIES).map(move |q| (*f, q.clone()))).collect();
    let agg_tasks = deps.aggregators.as_ref().map(|(a, _)| a.tasks(&deps.queries)).unwrap_or_default();
    let total: usize = by_host.values().map(Vec::len).sum::<usize>() + feed_tasks.len() + agg_tasks.len();
    ctl.update(|p| {
        p.total = total;
        p.skipped = skipped;
    });
    let errors: Mutex<Map<String, Value>> = Mutex::new(Map::new());
    let detail_budget = std::sync::atomic::AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for (host, boards) in &by_host {
            let errors = &errors;
            let detail_budget = &detail_budget;
            scope.spawn(move || {
                let mut list_only_boards: Vec<CompanyBoard> = vec![];
                for (i, (b, v)) in boards.iter().enumerate() {
                    if ctl.cancelled() {
                        return;
                    }
                    if gate.blocked_until(host, now()).is_some() {
                        let left = boards.len() - i;
                        ctl.update(|p| p.skipped += left);
                        return;
                    }
                    ctl.update(|p| {
                        p.current.insert((*host).to_string(), b.name.clone());
                    });
                    let (outcome, requests) = feeds::fetch_board(sources, ep, b, v, gate);
                    let key = b.source_key();
                    let at = now();
                    let stored = store.with(|db| match &outcome {
                        FetchOutcome::Fresh { list, etag, last_modified } => store_fresh(db, &key, list, etag.as_deref(), last_modified.as_deref(), at).map(|o| Some((o.new, o.closed))),
                        FetchOutcome::NotModified => record_not_modified(db, &key, at).map(|closed| Some((0, closed))),
                        FetchOutcome::Failed(f) => record_failure(db, &key, f, at).map(|_| None),
                    });
                    let list_only_now = match &outcome {
                        FetchOutcome::Fresh { list, .. } => list_only(&key, list),
                        // A 304 repeats the last list: a big Greenhouse board or SmartRecruiters.
                        FetchOutcome::NotModified => b.ats == Ats::SmartRecruiters || v.list_size > feeds::GH_CONTENT_MAX_JOBS,
                        FetchOutcome::Failed(_) => false,
                    };
                    if list_only_now && stored.is_ok() && matches!(b.ats, Ats::Greenhouse | Ats::GreenhouseEu | Ats::SmartRecruiters) {
                        list_only_boards.push(b.clone());
                    }
                    let mut rate_limited = None;
                    if let FetchOutcome::Failed(f) = &outcome {
                        lock(errors).insert(key.clone(), json!(f.message));
                        if f.rate_limited() {
                            rate_limited = Some(at + f.retry_after_s.map(|s| s.saturating_mul(1000)).unwrap_or(HOST_BACKOFF_MS));
                        }
                    }
                    if let Err(e) = &stored {
                        lock(errors).insert(key.clone(), json!(format!("not stored: {e:#}")));
                    }
                    ctl.update(|p| {
                        p.done += 1;
                        p.requests += requests as usize;
                        match (&outcome, &stored) {
                            (FetchOutcome::NotModified, Ok(Some((_, closed)))) => {
                                p.not_modified += 1;
                                p.closed += closed;
                            }
                            (_, Ok(Some((new, closed)))) => {
                                p.new += new;
                                p.closed += closed;
                            }
                            _ => {}
                        }
                        if matches!(outcome, FetchOutcome::Failed(_)) || stored.is_err() {
                            p.errors += 1;
                        }
                        p.current.remove(*host);
                    });
                    if let Some(until) = rate_limited {
                        // The whole host backs off and its pass ends here.
                        gate.block(host, until);
                        let left = boards.len() - i - 1;
                        ctl.update(|p| p.skipped += left);
                        return;
                    }
                }
                fetch_details(store, sources, ep, gate, host, &list_only_boards, detail_budget, ctl, now, errors);
            });
        }
        if !feed_tasks.is_empty() || !agg_tasks.is_empty() {
            let errors = &errors;
            let (feed_tasks, agg_tasks) = (&feed_tasks, &agg_tasks);
            scope.spawn(move || {
                refresh_board_feeds(store, sources, ep, feed_tasks, ctl, now, errors);
                if let Some((a, c)) = &deps.aggregators {
                    a.refresh(store, sources, ep, c, agg_tasks, ctl, now, errors);
                }
            });
        }
    });
    let p = ctl.progress();
    let errors = errors.into_inner().unwrap_or_else(|e| e.into_inner());
    // Details and aggregator errors are not boards: only board and feed errors can fail a run.
    let board_errors = errors.keys().filter(|k| !k.ends_with(" (details)") && crate::jobs::aggregators::Provider::parse(k.trim_start_matches("board:")).is_none()).count();
    let failed_all = p.done > 0 && board_errors >= p.done;
    let status = if ctl.cancelled() {
        "cancelled"
    } else if failed_all {
        "failed"
    } else if !errors.is_empty() || p.skipped > skipped {
        "partial"
    } else {
        "ok"
    };
    let run = IndexRun {
        id: run_id,
        trigger,
        started_ms: started,
        finished_ms: Some(now()),
        status: status.into(),
        boards: p.done,
        requests: p.requests,
        not_modified: p.not_modified,
        new_count: p.new,
        closed_count: p.closed,
        errors: Value::Object(errors),
    };
    store.with(|db| {
        db.index_runs().finish(&run)?;
        // Keep the FTS rows in step now, so the first search after a refresh is instant.
        sync_fts(db).map(|_| ())
    })?;
    Ok(run)
}

/// The details pass of one ATS host (D3): after its lists, the missing details of new or changed
/// tech-titled jobs of its list-only boards, one request at a time through the gate, at most
/// [`DETAILS_PER_BOARD`] per board and [`DETAILS_PER_REFRESH`] in all (`budget`, shared by the
/// hosts). A 429 or 503 blocks the host and ends the pass; a 404 marks the job as having none.
#[allow(clippy::too_many_arguments)]
fn fetch_details(
    store: &SharedStore,
    sources: &(dyn Sources + Sync),
    ep: &Endpoints,
    gate: &HostGate,
    host: &str,
    boards: &[CompanyBoard],
    budget: &std::sync::atomic::AtomicUsize,
    ctl: &Refresh,
    now: &(dyn Fn() -> u64 + Sync),
    errors: &Mutex<Map<String, Value>>,
) {
    use std::sync::atomic::Ordering as O;
    for b in boards {
        let key = b.source_key();
        let Ok(due) = store.with(|db| details_due(db, &key, DETAILS_PER_BOARD)) else { continue };
        for (id, ext, list_desc) in due {
            if ctl.cancelled() || gate.blocked_until(host, now()).is_some() {
                return;
            }
            let Some(url) = feeds::detail_url(ep, b, &ext) else {
                // No detail URL for this id: never asked, and not asked again.
                let _ = store.with(|db| store_details(db, &id, None));
                continue;
            };
            if budget.fetch_add(1, O::SeqCst) >= DETAILS_PER_REFRESH {
                return;
            }
            gate.wait(host);
            ctl.update(|p| {
                p.requests += 1;
                p.current.insert(host.to_string(), format!("{} (details)", b.name));
            });
            let reply = sources.feed_conditional(&crate::fetch::ConditionalGet { url: &url, etag: None, last_modified: None, max_bytes: feeds::DETAIL_MAX_BYTES });
            let result = match reply {
                Ok(crate::fetch::FeedReply::Fresh { body, .. }) => feeds::parse_detail(b.ats, &body, &list_desc).map(Some),
                Ok(crate::fetch::FeedReply::NotModified) => Ok(None),
                Err(e) => Err(e),
            };
            match result {
                Ok(desc) => {
                    let _ = store.with(|db| store_details(db, &id, desc.as_deref()));
                    ctl.update(|p| p.details += 1);
                }
                Err(e) => {
                    let f = FetchFailure::of(&e);
                    if f.rate_limited() {
                        gate.block(host, now() + f.retry_after_s.map(|s| s.saturating_mul(1000)).unwrap_or(HOST_BACKOFF_MS));
                        lock(errors).insert(format!("{key} (details)"), json!(f.message));
                        return;
                    }
                    // A 404, a page that does not parse, or a server error: the list's text stays
                    // and this version is not asked again (it would hold the backlog's head).
                    let _ = store.with(|db| store_details(db, &id, None));
                }
            }
        }
        ctl.update(|p| {
            p.current.remove(host);
        });
    }
}

/// The board-feed pass (D9): each enabled feed asked for each refresh query, page 1 only, through
/// the polite client (its cache and per-portal limits); the listings are stored as board listings
/// (never closed by absence). A feed held back by its rate limit skips its other queries.
fn refresh_board_feeds(store: &SharedStore, sources: &(dyn Sources + Sync), ep: &Endpoints, tasks: &[(crate::portals::Feed, String)], ctl: &Refresh, now: &(dyn Fn() -> u64 + Sync), errors: &Mutex<Map<String, Value>>) {
    let mut held: HashSet<&'static str> = HashSet::new();
    for (f, q) in tasks {
        if ctl.cancelled() {
            return;
        }
        let id = f.id();
        if held.contains(id) {
            ctl.update(|p| p.skipped += 1);
            continue;
        }
        ctl.update(|p| {
            p.current.insert("boards".into(), format!("{} · {q}", f.id()));
        });
        let pq = crate::matching::query::parse(q).unwrap_or_default();
        let words: Vec<String> = pq.source_queries.into_iter().take(1).collect();
        let r = if words.is_empty() { Ok(vec![]) } else { crate::jobsearch::fetch_feed_listings(*f, sources, ep, &words) };
        let key = format!("board:{id}");
        match r {
            Ok(listings) => {
                let jobs: Vec<BoardJob> = listings.into_iter().map(|l| BoardJob { external_id: l.id.clone(), listing: l }).collect();
                let stored = store.with(|db| ingest(db, &key, &jobs, false, now()));
                ctl.update(|p| {
                    p.done += 1;
                    p.requests += 1;
                    match &stored {
                        Ok(o) => p.new += o.new,
                        Err(_) => p.errors += 1,
                    }
                });
                if let Err(e) = stored {
                    lock(errors).insert(key, json!(format!("not stored: {e:#}")));
                }
            }
            Err(e) if e.downcast_ref::<crate::portals::RateLimited>().is_some() => {
                held.insert(id);
                ctl.update(|p| p.skipped += 1);
            }
            Err(e) => {
                lock(errors).insert(format!("{key} · {q}"), json!(format!("{e:#}").chars().take(300).collect::<String>()));
                ctl.update(|p| {
                    p.done += 1;
                    p.requests += 1;
                    p.errors += 1;
                });
            }
        }
    }
    ctl.update(|p| {
        p.current.remove("boards");
    });
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

/// Open listings per source key (the Companies list's open-role counts).
pub fn open_counts(db: &Store) -> Result<HashMap<String, usize>> {
    let mut st = db.conn().prepare("SELECT source_key, count(*) FROM jobs WHERE status = 'open' AND source_key IS NOT NULL GROUP BY source_key")?;
    let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, usize>(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

// ------------------------------------------------------------------ phase B: local search (D8)

/// Board-feed (and aggregator) listings not seen for this long are left out of index results.
pub const STALE_AFTER_MS: u64 = 21 * 86_400_000;
/// The most stored listings one index search reads (newest first), after the FTS prefilter.
pub const INDEX_CANDIDATES: usize = 3_000;
/// FTS rows written per batch.
const FTS_BATCH: usize = 500;

fn listing_from_row(r: &rusqlite::Row) -> rusqlite::Result<Listing> {
    let tags: String = r.get(9)?;
    let salary: Option<String> = r.get(10)?;
    Ok(Listing {
        id: r.get(0)?,
        url: r.get(1)?,
        title: r.get(2)?,
        company: r.get(3)?,
        location: r.get(4)?,
        remote: r.get(5)?,
        source: r.get(6)?,
        posted: r.get(7)?,
        description: r.get(8)?,
        tags: serde_json::from_str(&tags).unwrap_or_default(),
        salary: salary.and_then(|s| serde_json::from_str(&s).ok()),
        ..Default::default()
    })
}

const LISTING_COLUMNS: &str = "j.id, j.url, j.title, j.company, j.location, j.remote, j.source, j.posted, j.description, j.tags_json, j.salary_json";

/// A listing's FTS document: exactly the words the query matcher reads ([`crate::matching::query::haystack`]),
/// so an FTS match is a superset of a query match.
pub fn fts_words(l: &Listing) -> String {
    crate::matching::query::haystack(l).join(" ")
}

/// Write the FTS rows of every listing the triggers marked (new or changed). Returns how many.
pub fn sync_fts(db: &Store) -> Result<usize> {
    let mut done = 0;
    loop {
        let batch: Vec<(i64, Listing)> = {
            let mut st = db.conn().prepare(&format!("SELECT m.rowid, j.id, j.title, j.company, j.tags_json, j.description FROM jobs_fts_map m JOIN jobs j ON j.id = m.job_id WHERE m.dirty = 1 LIMIT {FTS_BATCH}"))?;
            let rows = st.query_map([], |r| {
                let tags: String = r.get(4)?;
                Ok((r.get(0)?, Listing { id: r.get(1)?, title: r.get(2)?, company: r.get(3)?, tags: serde_json::from_str(&tags).unwrap_or_default(), description: r.get(5)?, ..Default::default() }))
            })?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        if batch.is_empty() {
            // Marks whose listing is gone (cannot normally happen: the delete trigger removes them).
            db.conn().execute("DELETE FROM jobs_fts_map WHERE dirty = 1 AND job_id NOT IN (SELECT id FROM jobs)", [])?;
            return Ok(done);
        }
        db.transaction(|db| {
            let conn = db.conn();
            for (rowid, l) in &batch {
                conn.execute("DELETE FROM jobs_fts WHERE rowid = ?1", [rowid])?;
                conn.execute("INSERT INTO jobs_fts (rowid, words) VALUES (?1, ?2)", params![rowid, fts_words(l)])?;
                conn.execute("UPDATE jobs_fts_map SET dirty = 0 WHERE rowid = ?1", [rowid])?;
            }
            Ok(())
        })?;
        done += batch.len();
    }
}

/// One FTS phrase for a term: its words quoted, the last word as a prefix when the matcher would
/// match it as one (4 characters or more).
fn fts_phrase(text: &str) -> Option<String> {
    let ws = crate::matching::synonyms::words(text);
    let last = ws.last()?;
    let star = if last.chars().count() >= 4 { "*" } else { "" };
    Some(format!("\"{}\"{star}", ws.join(" ").replace('"', "\"\"")))
}

/// The FTS `MATCH` expression for a query: each group as an OR of its alternatives and their
/// expansions, the groups ANDed. Exclusions are not pushed down (the matcher applies them). None:
/// nothing to match on (every open listing is a candidate).
pub fn fts_match(pq: &crate::matching::query::ParsedQuery) -> Option<String> {
    let mut groups = vec![];
    for g in &pq.groups {
        let mut alts: Vec<String> = vec![];
        for t in &g.any {
            for text in std::iter::once(&t.text).chain(t.expanded.iter()) {
                if let Some(p) = fts_phrase(text) {
                    if !alts.contains(&p) {
                        alts.push(p);
                    }
                }
            }
        }
        if !alts.is_empty() {
            groups.push(format!("({})", alts.join(" OR ")));
        }
    }
    (!groups.is_empty()).then(|| groups.join(" AND "))
}

/// Which stored listings an index search shows: open, and from a company in the list and not
/// paused, or (board feeds, aggregators and anything else) seen in the last 21 days.
const VISIBLE: &str = "j.status = 'open' AND (
        j.source_key IN (SELECT ats || ':' || slug FROM companies WHERE enabled = 1 AND removed = 0)
        OR (j.last_seen_ms >= ?1 AND (j.source_key IS NULL OR j.source_key NOT IN (SELECT ats || ':' || slug FROM companies))))";

/// The stored listings that may match `pq` (an FTS superset of the matcher), visible now, newest
/// first, at most `cap`, read whole. The FTS table is brought up to date first.
pub fn candidates(db: &Store, pq: &crate::matching::query::ParsedQuery, now_ms: u64, cap: usize) -> Result<Vec<Listing>> {
    candidates_where(db, pq, now_ms, cap, VISIBLE)
}

/// [`candidates`] from the companies in the list only (a live search adds these to its first
/// round, as in phase A; its board listings come from the boards themselves).
pub fn company_candidates(db: &Store, pq: &crate::matching::query::ParsedQuery, now_ms: u64, cap: usize) -> Result<Vec<Listing>> {
    candidates_where(db, pq, now_ms, cap, COMPANY_VISIBLE)
}

/// Open listings of companies in the list and not paused (`?1` is unused, kept for one shape).
const COMPANY_VISIBLE: &str = "j.status = 'open' AND ?1 = ?1 AND j.source_key IN (SELECT ats || ':' || slug FROM companies WHERE enabled = 1 AND removed = 0)";

fn candidates_where(db: &Store, pq: &crate::matching::query::ParsedQuery, now_ms: u64, cap: usize, visible: &str) -> Result<Vec<Listing>> {
    sync_fts(db)?;
    let stale = now_ms.saturating_sub(STALE_AFTER_MS) as i64;
    let ids: Vec<String> = match fts_match(pq) {
        Some(m) => {
            let mut st = db.conn().prepare(&format!(
                "SELECT j.id FROM jobs_fts f JOIN jobs_fts_map m ON m.rowid = f.rowid JOIN jobs j ON j.id = m.job_id
                 WHERE jobs_fts MATCH ?2 AND {visible}
                 ORDER BY COALESCE(j.posted_ms, j.first_seen_ms) DESC, j.id LIMIT ?3"
            ))?;
            let rows = st.query_map(params![stale, m, cap as i64], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<_>>()?
        }
        None => {
            let mut st = db.conn().prepare(&format!("SELECT j.id FROM jobs j WHERE {visible} ORDER BY COALESCE(j.posted_ms, j.first_seen_ms) DESC, j.id LIMIT ?2"))?;
            let rows = st.query_map(params![stale, cap as i64], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<_>>()?
        }
    };
    let mut out = Vec::with_capacity(ids.len());
    let mut st = db.conn().prepare(&format!("SELECT {LISTING_COLUMNS} FROM jobs j WHERE j.id = ?1"))?;
    for id in &ids {
        if let Some(l) = st.query_row([id], listing_from_row).optional()? {
            out.push(l);
        }
    }
    Ok(out)
}

/// Whether searches read the index (`mode: auto`): a refresh has filled it and it has open
/// listings. Listings a live search stored alone do not make an index.
pub fn ready(db: &Store, now_ms: u64) -> Result<bool> {
    Ok(db.index_runs().last_ok()?.is_some() && visible_count(db, now_ms)? > 0)
}

/// Open listings an index search can show now.
pub fn visible_count(db: &Store, now_ms: u64) -> Result<usize> {
    let stale = now_ms.saturating_sub(STALE_AFTER_MS) as i64;
    Ok(db.conn().query_row(&format!("SELECT count(*) FROM jobs j WHERE {VISIBLE}"), [stale], |r| r.get(0))?)
}

/// First-seen times of the given listings.
pub fn first_seen(db: &Store, ids: &[String]) -> Result<HashMap<String, u64>> {
    let mut st = db.conn().prepare("SELECT first_seen_ms FROM jobs WHERE id = ?1")?;
    let mut out = HashMap::new();
    for id in ids {
        if let Some(t) = st.query_row([id], |r| r.get::<_, u64>(0)).optional()? {
            out.insert(id.clone(), t);
        }
    }
    Ok(out)
}

// ------------------------------------------------------------------ phase B: settings (D6, D13)

/// The refresh interval setting (hours).
pub const INTERVAL_KEY: &str = "jobs.index.interval_hours";
pub const DEFAULT_INTERVAL_HOURS: u32 = 6;
pub const INTERVAL_HOURS: std::ops::RangeInclusive<u32> = 1..=48;

/// The refresh interval in hours (6 unless set).
pub fn interval_hours(db: &Store) -> Result<u32> {
    let v = db.settings().get(INTERVAL_KEY)?;
    Ok(v.and_then(|v| v.as_u64()).map(|h| h as u32).filter(|h| INTERVAL_HOURS.contains(h)).unwrap_or(DEFAULT_INTERVAL_HOURS))
}

/// Save the refresh interval: 1 to 48 hours.
pub fn set_interval_hours(db: &Store, hours: u32) -> Result<()> {
    if !INTERVAL_HOURS.contains(&hours) {
        anyhow::bail!("the refresh interval is 1 to 48 hours");
    }
    db.settings().set(INTERVAL_KEY, &json!(hours))
}

/// The settings key of the Jobs visits (D13).
pub const VISIT_KEY: &str = "jobs.visit";
/// Opening Jobs this long after the current visit started starts a new visit.
pub const VISIT_GAP_MS: u64 = 30 * 60_000;

/// The previous and current visit to Jobs: a listing first seen after `previous_ms` is New.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, serde::Deserialize)]
pub struct Visit {
    pub previous_ms: u64,
    pub current_ms: u64,
}

pub fn visit(db: &Store) -> Result<Visit> {
    Ok(db.settings().get_as::<Visit>(VISIT_KEY)?.unwrap_or_default())
}

/// Jobs opened at `now_ms`: more than 30 minutes after the current visit started, that visit
/// becomes the previous one. The first visit ever has no previous one (`previous_ms` 0: nothing
/// is New until the next visit).
pub fn open_visit(db: &Store, now_ms: u64) -> Result<Visit> {
    let v = visit(db)?;
    let next = if v.current_ms == 0 {
        Visit { previous_ms: 0, current_ms: now_ms }
    } else if now_ms.saturating_sub(v.current_ms) > VISIT_GAP_MS {
        Visit { previous_ms: v.current_ms, current_ms: now_ms }
    } else {
        v
    };
    if next != v {
        db.settings().set_as(VISIT_KEY, &next)?;
    }
    Ok(next)
}

/// "Mark all seen": nothing is New any more.
pub fn mark_all_seen(db: &Store, now_ms: u64) -> Result<Visit> {
    let v = Visit { previous_ms: now_ms, current_ms: visit(db)?.current_ms.max(now_ms) };
    db.settings().set_as(VISIT_KEY, &v)?;
    Ok(v)
}

/// Open, visible listings first seen after `since_ms`.
pub fn new_since(db: &Store, since_ms: u64, now_ms: u64) -> Result<usize> {
    let stale = now_ms.saturating_sub(STALE_AFTER_MS) as i64;
    Ok(db.conn().query_row(&format!("SELECT count(*) FROM jobs j WHERE {VISIBLE} AND j.first_seen_ms > ?2"), params![stale, since_ms as i64], |r| r.get(0))?)
}

/// What the Jobs stage's status line shows.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct IndexSummary {
    /// Open listings a search can show.
    pub open: usize,
    /// Companies in the list and not paused.
    pub companies: usize,
    /// Distinct sources with open listings.
    pub sources: usize,
    /// When the last refresh that stored anything ended.
    pub last_refresh_ms: Option<u64>,
    pub interval_hours: u32,
    /// The last refresh is older than two intervals.
    pub stale: bool,
}

pub fn summary(db: &Store, now_ms: u64) -> Result<IndexSummary> {
    let open = visible_count(db, now_ms)?;
    let companies = db.conn().query_row("SELECT count(*) FROM companies WHERE enabled = 1 AND removed = 0", [], |r| r.get(0))?;
    let stale_cut = now_ms.saturating_sub(STALE_AFTER_MS) as i64;
    let sources = db.conn().query_row(&format!("SELECT count(DISTINCT j.source_key) FROM jobs j WHERE {VISIBLE}"), [stale_cut], |r| r.get(0))?;
    let last_refresh_ms = db.index_runs().last_ok()?.and_then(|r| r.finished_ms);
    let interval_hours = interval_hours(db)?;
    let stale = last_refresh_ms.is_some_and(|t| now_ms.saturating_sub(t) > 2 * u64::from(interval_hours) * 3_600_000);
    Ok(IndexSummary { open, companies, sources, last_refresh_ms, interval_hours, stale })
}

// ------------------------------------------------------------------ phase B: refresh queries (D9)

/// Queries one board feed (or aggregator) gets per refresh at most.
pub const MAX_REFRESH_QUERIES: usize = 5;
/// Recent distinct Jobs searches that join the saved searches' queries.
const RECENT_QUERIES: usize = 3;

/// The words board feeds are asked for in a refresh: the enabled saved searches' queries, then
/// the last three distinct Jobs searches, at most five, nothing else.
pub fn refresh_queries(db: &Store) -> Result<Vec<String>> {
    let mut out: Vec<String> = vec![];
    let push = |q: &str, out: &mut Vec<String>| {
        let q = q.split_whitespace().collect::<Vec<_>>().join(" ");
        if !q.is_empty() && q.chars().count() <= 200 && !out.iter().any(|x| x.eq_ignore_ascii_case(&q)) {
            out.push(q);
        }
    };
    for s in db.scheduler().list()?.into_iter().filter(|s| s.enabled) {
        push(&s.query.q, &mut out);
    }
    let mut recent = 0;
    let mut st = db.conn().prepare("SELECT query_json FROM search_runs WHERE saved_search_id IS NULL ORDER BY started_ms DESC, id DESC LIMIT 50")?;
    let rows: Vec<String> = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    for raw in rows {
        if recent >= RECENT_QUERIES {
            break;
        }
        let q = serde_json::from_str::<Value>(&raw).ok().and_then(|v| v.get("q").and_then(Value::as_str).map(str::to_string)).unwrap_or_default();
        let before = out.len();
        push(&q, &mut out);
        if out.len() > before {
            recent += 1;
        }
    }
    out.truncate(MAX_REFRESH_QUERIES);
    Ok(out)
}

// ------------------------------------------------------------------ phase B: details (D3)

/// Details fetched per board and per refresh at most; the rest waits for the next refresh.
pub const DETAILS_PER_BOARD: usize = 25;
pub const DETAILS_PER_REFRESH: usize = 300;

/// A list stored without descriptions: a Greenhouse list asked (or cut back) without content, or
/// any SmartRecruiters list.
pub fn list_only(source_key: &str, list: &feeds::BoardList) -> bool {
    list.light || source_key.starts_with("smartrecruiters:")
}

/// A title the details are worth fetching for (the live search's role words).
pub fn tech_title(title: &str) -> bool {
    crate::jobsearch::is_role_title(title)
}

/// Open listings of a list-only board whose details are missing for their current version (new,
/// changed, or left over from an earlier refresh), tech titles only, newest first, at most `cap`:
/// (listing id, ATS job id, the list's description).
pub fn details_due(db: &Store, source_key: &str, cap: usize) -> Result<Vec<(String, String, String)>> {
    let mut st = db.conn().prepare(
        "SELECT id, external_id, title, description FROM jobs
         WHERE source_key = ?1 AND status = 'open' AND external_id IS NOT NULL AND (detail_key IS NULL OR detail_key IS NOT content_hash)
         ORDER BY COALESCE(posted_ms, first_seen_ms) DESC, first_seen_ms DESC, length(external_id) DESC, external_id DESC",
    )?;
    let rows = st.query_map([source_key], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)))?;
    let mut out = vec![];
    for row in rows {
        let (id, ext, title, desc) = row?;
        if tech_title(&title) {
            out.push((id, ext, desc));
            if out.len() >= cap {
                break;
            }
        }
    }
    Ok(out)
}

/// Keep a listing's details (`description` None: there are none, e.g. a 404; the list's text stays
/// and the listing is not asked again until it changes).
pub fn store_details(db: &Store, id: &str, description: Option<&str>) -> Result<()> {
    match description {
        Some(d) => db.conn().execute("UPDATE jobs SET description = ?2, detail_key = content_hash WHERE id = ?1", params![id, d])?,
        None => db.conn().execute("UPDATE jobs SET detail_key = content_hash WHERE id = ?1", [id])?,
    };
    Ok(())
}
