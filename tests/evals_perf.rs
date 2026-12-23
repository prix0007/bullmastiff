//! E8: performance. Three timings, each the median of several runs after one warm-up:
//! - ranking 300 synthetic listings through stages 1-3 (hard filters, semantic stage, features
//!   and score; no rerank), gated on the Phase 6 target (under 300 ms) and on the baseline;
//! - cold start: the release server from spawn to a 200 on `/api/health`, on a fresh temp
//!   workspace (new database, migrations, fixture profile);
//! - building the fixture resume (tests/fixtures/jd-frontend.txt, tectonic) into a temp dir;
//! - the documents library's first page (`store::library`, `q=react`, `sort=job`) over 5,000
//!   seeded items with bodies of about 2 KB, gated on its target (under 50 ms, not on the baseline).
//!
//! Timings only mean something in release mode: `cargo test --release --test evals_perf`
//! (scripts/evals.sh runs it that way). A debug build only checks that the synthetic set ranks.
//! Cold start and build time gate against `evals/baseline.json` with the noise tolerances below,
//! which are written with the results so the baseline records them too.

use resume::engine::{tailor, Engine, Paths, TailorOpts};
use resume::evalkit::{check_target, check_timing, load_baseline, median, off_cpu_share, timing_gate, write_result, Direction, MachineLoad};
use resume::jobsearch::{rank, Listing};
use resume::keywords::Lexicon;
use resume::matching::preferences::Preferences;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

/// How many synthetic listings E8 ranks.
const LISTINGS: usize = 300;
/// The Phase 6 target (`docs/plans/hud-v2.plan.md`): ranking 300 listings in under 300 ms.
const TARGET_RANK_MS: f64 = 300.0;
/// Noise tolerances: (relative share of the baseline, absolute milliseconds). A run fails when it
/// is slower than `baseline * (1 + rel) + abs`. Measured spread on a busy laptop (parallel
/// builds): ranking 61-83 ms, cold start 13-20 ms, build 700-840 ms. Ranking still fails at the
/// 140 ms it took before the keyword prefilter, and a doubled build time fails. Cold start is so
/// short that process-spawn noise dominates, so it gets a fixed allowance on top.
const TOL_RANK: (f64, f64) = (0.75, 10.0);
const TOL_COLD_START: (f64, f64) = (0.5, 150.0);
const TOL_BUILD: (f64, f64) = (0.5, 300.0);
/// improve-job-search D23 budgets (release build, medians): eligibility extraction over the 300
/// listings, parsing and expanding 1,000 queries, re-filtering 300 listings, and one "Load more"
/// round (D25) over 200 new listings from two in-memory sources (network excluded).
const TARGET_ELIGIBILITY_MS: f64 = 20.0;
const TARGET_QUERY_MS: f64 = 20.0;
const TARGET_REFILTER_MS: f64 = 50.0;
const TARGET_MORE_MS: f64 = 200.0;
/// Noise tolerance of the new timings against a recorded baseline.
const TOL_NEW: (f64, f64) = (0.75, 5.0);
/// Measured runs per timing (after one warm-up run).
const RANK_RUNS: usize = 9;
const COLD_START_RUNS: usize = 5;
const BUILD_RUNS: usize = 3;
/// Loopback ports for the cold-start server (the E2E suite uses 7940-7941). `E8_PORTS=first-last`
/// moves them (parallel worktrees each have their own port range).
const PORTS: std::ops::RangeInclusive<u16> = 7945..=7949;
/// The documents library target (design D12 of add-documents-library): the first page in under 50 ms.
const TARGET_LIBRARY_MS: f64 = 50.0;
const LIBRARY_RUNS: usize = 9;
/// The seeded library: generated documents, letters and emails (5,000 items).
const LIBRARY_DOCS: usize = 2_000;
const LIBRARY_LETTERS: usize = 500;
const LIBRARY_EMAILS: usize = 2_500;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn fixtures() -> PathBuf {
    root().join("tests/fixtures")
}

/// A tiny deterministic generator (no dependency, same set on every run).
struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> usize {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 33) as usize
    }
    fn pick<'a, T>(&mut self, v: &'a [T]) -> &'a T {
        &v[self.next() % v.len()]
    }
}

/// The fixture preferences and `n` synthetic listings built from the E3 listing set: each one
/// takes a fixture title and company and a realistic-length description (several fixture
/// descriptions plus the usual boilerplate), with varied places, remote flags, dates and salaries.
fn synthetic(n: usize) -> (Preferences, Vec<Listing>) {
    let raw = std::fs::read_to_string(root().join("evals/fixtures/listings.jsonl")).unwrap();
    let mut rows = raw.lines().map(|l| serde_json::from_str::<Value>(l).unwrap());
    let header = rows.next().unwrap();
    let prefs: Preferences = serde_json::from_value(header["preferences"].clone()).unwrap();
    let prefs = prefs.validate().unwrap();
    let rows: Vec<Value> = rows.collect();
    let places = ["Remote", "Bengaluru", "Bengaluru, India", "Berlin", "London", "Remote (EU)", "New York, NY", "Pune"];
    let salaries = ["", "Salary: $120,000 - $150,000 per year.", "CTC 30-40 LPA.", "", "EUR 70k-85k."];
    let boilerplate = "About us: we are a growing team that ships often and cares about quality. \
        What we offer: flexible hours, learning budget, health cover and a modern laptop. \
        We are an equal opportunity employer and welcome applicants from every background. \
        How to apply: send your resume and a short note about a project you are proud of.";
    let mut rng = Lcg(0x005E_EDE8);
    let listings = (0..n)
        .map(|i| {
            let base = &rows[i % rows.len()];
            let parts: Vec<&str> = (0..6 + rng.next() % 6).map(|_| rng.pick(&rows)["description"].as_str().unwrap()).collect();
            let place = *rng.pick(&places);
            Listing {
                id: format!("{i}"),
                title: base["title"].as_str().unwrap().into(),
                company: format!("{} {}", base["company"].as_str().unwrap(), i / rows.len()),
                location: place.into(),
                remote: place.starts_with("Remote") || base["remote"].as_bool().unwrap_or(false) && rng.next().is_multiple_of(2),
                url: format!("https://perf.test/{i}"),
                source: "perf".into(),
                posted: Some(format!("2026-{:02}-{:02}", 1 + rng.next() % 12, 1 + rng.next() % 28)),
                description: format!("{}\n\n{}\n\n{}\n\n{}", base["description"].as_str().unwrap(), parts.join("\n"), rng.pick(&salaries), boilerplate),
                ..Default::default()
            }
        })
        .collect();
    (prefs, listings)
}

fn load_matching() -> (Lexicon, String) {
    let p = resume::profile::Profile::load(&fixtures().join("profile.toml")).unwrap();
    let lex = Lexicon::load(&fixtures().join("lexicon.txt"), &p.all_skill_items()).unwrap();
    (lex, p.full_plain_text())
}

fn ms(d: Duration) -> f64 {
    d.as_secs_f64() * 1000.0
}

/// The synthetic set is the right size, realistic in length, and goes through stages 1-3: the
/// hard filters remove some listings and the rest come back scored with an explanation.
#[test]
fn e8_synthetic_listings_rank_through_stages_1_to_3() {
    let (prefs, listings) = synthetic(LISTINGS);
    assert_eq!(listings.len(), LISTINGS);
    let avg_len = listings.iter().map(|l| l.description.len()).sum::<usize>() / LISTINGS;
    assert!(avg_len >= 800, "descriptions are realistic in length: {avg_len} chars on average");
    assert_eq!(synthetic(LISTINGS).1.iter().map(|l| &l.description).collect::<Vec<_>>(), listings.iter().map(|l| &l.description).collect::<Vec<_>>(), "deterministic");
    let (lex, profile) = load_matching();
    let ranked = rank(listings, &lex, &profile, &prefs);
    assert!(!ranked.filtered.is_empty(), "stage 1 removes some listings");
    assert!(ranked.results.len() >= LISTINGS / 2, "most listings are ranked: {}", ranked.results.len());
    assert_eq!(ranked.results.len() + ranked.filtered.len(), LISTINGS);
    assert!(ranked.results.iter().all(|l| l.explanation.is_some()), "stage 3 explains every ranked listing");
    assert!(ranked.results.windows(2).all(|w| w[0].fit >= w[1].fit), "best first");
}

/// Kill the server when the measurement ends, whatever happens.
struct KillOnDrop(Child);
impl Drop for KillOnDrop {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn health_ok(port: u16) -> bool {
    let Ok(mut s) = std::net::TcpStream::connect(("127.0.0.1", port)) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
    if write!(s, "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nCookie: bm_session={}\r\nConnection: close\r\n\r\n", "5e55".repeat(16)).is_err() {
        return false;
    }
    let mut body = String::new();
    let _ = s.read_to_string(&mut body);
    body.starts_with("HTTP/1.1 200")
}

fn ports() -> std::ops::RangeInclusive<u16> {
    std::env::var("E8_PORTS")
        .ok()
        .and_then(|v| {
            let (a, b) = v.split_once('-')?;
            Some(a.trim().parse().ok()?..=b.trim().parse().ok()?)
        })
        .unwrap_or(PORTS)
}

fn free_port() -> u16 {
    let range = ports();
    range.clone().find(|p| std::net::TcpListener::bind(("127.0.0.1", *p)).is_ok()).unwrap_or_else(|| panic!("a free port in {range:?}"))
}

/// One cold start: a fresh temp workspace, spawn the server, wait for `/api/health`.
fn cold_start(bin: &Path) -> f64 {
    let ws = tempfile::tempdir().unwrap();
    for name in ["profile.toml", "lexicon.txt"] {
        std::fs::copy(fixtures().join(name), ws.path().join(name)).unwrap();
    }
    let port = free_port();
    let started = Instant::now();
    let child = Command::new(bin)
        .arg("--profile")
        .arg(fixtures().join("profile.toml"))
        .arg("--lexicon")
        .arg(fixtures().join("lexicon.txt"))
        .args(["serve", "--port", &port.to_string(), "--workspace"])
        .arg(ws.path())
        // The per-launch session token, chosen here so the health probe can send the cookie.
        .env("RESUME_SESSION_TOKEN", "5e55".repeat(16))
        // Test-only: no scheduler, simulated mail, no assistant or key, nothing leaves the machine.
        .env("RESUME_SCHEDULER", "off")
        .env("RESUME_FAKE_MAIL", "1")
        .env("RESUME_NO_BROWSER_FETCH", "1")
        .env_remove("ANTHROPIC_API_KEY")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut child = KillOnDrop(child);
    while !health_ok(port) {
        assert!(started.elapsed() < Duration::from_secs(30), "the server did not answer /api/health within 30 s");
        assert!(child.0.try_wait().unwrap().is_none(), "the server exited before it was ready");
        std::thread::sleep(Duration::from_millis(2));
    }
    ms(started.elapsed())
}

/// One build of the fixture resume (tectonic) into a fresh temp dir.
fn build_once() -> f64 {
    let out = tempfile::tempdir().unwrap();
    let mut paths = Paths::new(&fixtures().join("profile.toml"), &fixtures().join("lexicon.txt"));
    paths.out = out.path().to_path_buf();
    let jd = std::fs::read_to_string(fixtures().join("jd-frontend.txt")).unwrap();
    let started = Instant::now();
    let o = tailor(&paths, &jd, &TailorOpts { job: "Perf Co Frontend".into(), headline: None, max_pages: None, engine: Engine::Tectonic, build: Default::default(), key: None, role: None, summary_text: None }, &mut |_| {}).unwrap();
    let t = ms(started.elapsed());
    assert!(o.pdf.exists(), "the build wrote the PDF");
    t
}

fn timed<T>(runs: usize, f: impl FnMut() -> T) -> Vec<f64> {
    timed_cpu(runs, f).0
}

/// This thread's CPU time (ms): what a single-threaded timing cost, whatever else runs.
fn thread_cpu_ms() -> f64 {
    let mut ts = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    // SAFETY: clock_gettime writes one timespec we own.
    let rc = unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut ts) };
    if rc != 0 {
        return f64::NAN;
    }
    ts.tv_sec as f64 * 1_000.0 + ts.tv_nsec as f64 / 1_000_000.0
}

/// Wall and thread-CPU samples (ms) after one warm-up run (final-lows 7: the CPU time tells a slow
/// machine from slow code).
fn timed_cpu<T>(runs: usize, mut f: impl FnMut() -> T) -> (Vec<f64>, Vec<f64>) {
    f(); // warm-up
    let mut wall = Vec::with_capacity(runs);
    let mut cpu = Vec::with_capacity(runs);
    for _ in 0..runs {
        let c = thread_cpu_ms();
        let t = Instant::now();
        std::hint::black_box(f());
        wall.push(ms(t.elapsed()));
        cpu.push(thread_cpu_ms() - c);
    }
    (wall, cpu)
}

/// The 1-minute load average (0 when it can't be read).
fn load_average() -> f64 {
    let mut l = [0f64; 3];
    // SAFETY: getloadavg writes at most 1 value into our buffer.
    if unsafe { libc::getloadavg(l.as_mut_ptr(), 1) } == 1 {
        l[0]
    } else {
        0.0
    }
}

/// A fresh in-memory store with 5,000 library items (bodies of about 2 KB; one in four mentions
/// React) and the number of items whose body mentions it. Titles, jobs, companies, names and
/// subjects never do, so that number is exactly what `q=react` matches.
fn seed_library() -> (resume::store::Store, u64) {
    let store = resume::store::Store::open_in_memory().unwrap();
    let words = [
        "team", "product", "shipped", "dashboard", "users", "latency", "design", "review", "TypeScript", "Rust", "testing", "support", "agents",
        "quality", "release", "mentor", "Example", "Corp", "migration", "accessible", "keyboard", "charts", "API", "cache", "queue",
    ];
    let mut rng = Lcg(0x11B2_A2E5);
    let mut react = 0u64;
    let mut body = |i: usize| {
        let mut b = String::with_capacity(2_100);
        let mention = i.is_multiple_of(4);
        while b.len() < 2_000 {
            for _ in 0..12 {
                b.push_str(rng.pick(&words));
                b.push(' ');
            }
            b.push_str(".\n\n");
            if mention && b.len() > 1_000 && !b.contains("React") {
                b.push_str("I built it in React. ");
            }
        }
        if mention {
            react += 1;
        }
        b
    };
    store
        .transaction(|s| {
            let c = s.conn();
            for a in 0..50 {
                // A realistic report (several KB: matched keywords and printed lines), so the
                // per-row company lookup is measured at its real cost.
                let lines: Vec<Value> = (0..120).map(|l| json!({ "id": format!("exp/{}/b/{l}", l % 5), "text": "Built a dashboard used daily by support agents, cutting latency by a third." })).collect();
                let report = json!({ "match_pct": 80.0, "document": lines, "source": { "url": "https://example.com/job", "strategy": "perf", "title": null, "company": format!("Company {a}"), "quality": 1.0, "checks": [] } });
                c.execute(
                    "INSERT INTO applications (id, job, slug, status, created_ms, updated_ms, jd_file, pdf, tex, report_json) VALUES (?1, ?2, ?1, 'generated', 1, 1, 'jd', 'p', 't', ?3)",
                    rusqlite::params![format!("app-{a}"), format!("Role {a}"), report.to_string()],
                )?;
            }
            let kinds = ["cover_letter", "answers", "interview_prep"];
            // The inputs keep the job description (several KB), as real documents do.
            let inputs = json!({ "jd": "We are hiring a frontend engineer to build dashboards for support agents. ".repeat(60), "company": null, "role": null, "questions": [] }).to_string();
            for i in 0..LIBRARY_DOCS {
                let app = (!i.is_multiple_of(7)).then(|| format!("app-{}", i % 50));
                let job = if i.is_multiple_of(7) { String::new() } else { format!("Role {}", i % 50) };
                c.execute(
                    "INSERT INTO generated_documents (id, kind, app_id, job, inputs_hash, inputs, body, status, guard, covered, missing, notes, items, polished, created_ms, updated_ms, approved_ms)
                     VALUES (?1, ?2, ?3, ?4, 'h', ?9, ?5, ?6, '{}', '[]', '[]', '[]', '[]', 0, ?7, ?7, ?8)",
                    rusqlite::params![format!("doc-{i}"), kinds[i % 3], app, job, body(i), if i.is_multiple_of(2) { "approved" } else { "draft" }, 1_000 + i as u64, (i.is_multiple_of(2)).then_some(1_000 + i as u64), &inputs],
                )?;
            }
            for r in 0..25 {
                c.execute(
                    "INSERT INTO recommenders (id, name, title, org, email, relationship, known_since) VALUES (?1, ?2, 'Manager', 'Example Labs', 'avery@example.com', 'manager', '2023')",
                    rusqlite::params![format!("rec-{r}"), format!("Avery Demo {r}")],
                )?;
            }
            for i in 0..LIBRARY_LETTERS {
                let n = LIBRARY_DOCS + i;
                c.execute(
                    "INSERT INTO letters (id, recommender_id, app_id, addressee, body, status, created_ms, updated_ms) VALUES (?1, ?2, ?3, 'Hiring team', ?4, 'draft', 1, ?5)",
                    rusqlite::params![format!("lor-{i}"), format!("rec-{}", i % 25), format!("app-{}", i % 60), body(n), 1_000 + n as u64],
                )?;
            }
            for k in 0..100 {
                c.execute(
                    "INSERT INTO contacts (id, app_id, name, email, added_ms) VALUES (?1, ?2, ?3, ?4, 1)",
                    rusqlite::params![format!("con-{k}"), format!("app-{}", k % 50), format!("Riley Example {k}"), format!("riley{k}@example.com")],
                )?;
            }
            for i in 0..LIBRARY_EMAILS {
                let n = LIBRARY_DOCS + LIBRARY_LETTERS + i;
                c.execute(
                    "INSERT INTO emails (id, app_id, contact_id, kind, subject, body, status, created_ms, sent_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    rusqlite::params![
                        format!("em-{i}"),
                        format!("app-{}", i % 50),
                        format!("con-{}", i % 100),
                        if i.is_multiple_of(3) { "follow_up" } else { "initial" },
                        format!("Hello from Jordan {i}"),
                        body(n),
                        if i.is_multiple_of(2) { "sent" } else { "draft" },
                        1_000 + n as u64,
                        (i.is_multiple_of(2)).then_some(2_000 + n as u64)
                    ],
                )?;
            }
            Ok(())
        })
        .unwrap();
    (store, react)
}

fn library_query() -> resume::store::library::LibraryQuery {
    resume::store::library::LibraryQuery { q: Some("react".into()), sort: resume::store::library::LibrarySort::Job, limit: 50, ..Default::default() }
}

/// The E8 library set is the right size and the timed query gives the right first page.
#[test]
fn e8_library_first_page_is_correct() {
    let (store, react) = seed_library();
    let report_len: i64 = store.conn().query_row("SELECT MIN(length(report_json)) FROM applications", [], |r| r.get(0)).unwrap();
    assert!(report_len > 8_000, "realistic reports: {report_len} bytes");
    let lib = store.library();
    let all = lib.query(&resume::store::library::LibraryQuery { limit: 1, ..Default::default() }).unwrap();
    assert_eq!(all.total as usize, LIBRARY_DOCS + LIBRARY_LETTERS + LIBRARY_EMAILS);
    let page = lib.query(&library_query()).unwrap();
    assert_eq!(page.total, react, "q=react matches exactly the bodies that mention React");
    assert_eq!(page.items.len(), 50);
    let jobs: Vec<Option<String>> = page.items.iter().map(|i| i.job.as_ref().map(|j| j.to_lowercase())).collect();
    assert!(jobs.windows(2).all(|w| match (&w[0], &w[1]) {
        (Some(a), Some(b)) => a <= b,
        (None, Some(_)) => false,
        _ => true,
    }), "sorted by job, no job last: {jobs:?}");
    for i in &page.items {
        assert!(lib.get(i.kind, &i.id).unwrap().unwrap().text.to_lowercase().contains("react"), "{}", i.id);
    }
}

#[test]
fn e8_performance() {
    if cfg!(debug_assertions) {
        println!("E8 performance: timings need a release build; run `cargo test --release --test evals_perf`");
        return;
    }
    let (prefs, listings) = synthetic(LISTINGS);
    let (lex, profile) = load_matching();
    let (rank_samples, rank_cpu) = timed_cpu(RANK_RUNS, || rank(listings.clone(), &lex, &profile, &prefs));
    let rank_ms = median(&rank_samples);
    let rank_max = rank_samples.iter().cloned().fold(0.0, f64::max);

    let bin = PathBuf::from(env!("CARGO_BIN_EXE_resume"));
    cold_start(&bin); // warm-up (binary in the page cache)
    let cold: Vec<f64> = (0..COLD_START_RUNS).map(|_| cold_start(&bin)).collect();
    let cold_ms = median(&cold);

    // D23: eligibility, query parsing, re-filtering; D25: one Load more round.
    let (elig_samples, elig_cpu) = timed_cpu(RANK_RUNS, || listings.iter().map(|l| resume::matching::eligibility::extract(&l.title, &l.location, l.remote, &l.description).regions.len()).sum::<usize>());
    let eligibility_ms = median(&elig_samples);
    let queries = query_list();
    let (query_samples, query_cpu) = timed_cpu(RANK_RUNS, || queries.iter().filter_map(|q| resume::matching::query::parse(q).ok()).map(|p| p.groups.len()).sum::<usize>());
    let query_ms = median(&query_samples);
    let pool = resume::jobsearch::search_with(&resume::jobsearch::Query { q: "engineer".into(), ..Default::default() }, &PoolSources(listings.clone()), &resume::jobsearch::Endpoints::with_base("https://perf.test"), &[], &lex, &profile, &prefs).pool;
    let mut quick = resume::jobsearch::Query { q: "engineer".into(), ..Default::default() };
    quick.filters.posted_within = Some(resume::matching::preferences::PostedWithin::D30);
    let scorer = resume::matching::score::Scorer::in_use(&prefs, None);
    let (refilter_samples, refilter_cpu) = timed_cpu(RANK_RUNS, || resume::jobsearch::refilter(&pool, &quick, &prefs, &lex, &profile, &[], Some(20_800), &scorer).results.len());
    let refilter_ms = median(&refilter_samples);
    let more_samples = timed(RANK_RUNS, || more_round(&listings, &lex, &profile, &prefs));
    let more_ms = median(&more_samples);
    println!("E8 D23: eligibility {eligibility_ms:.1} ms ({LISTINGS} listings), query {query_ms:.1} ms (1000 queries), refilter {refilter_ms:.1} ms ({} listings), Load more {more_ms:.1} ms", pool.len());

    build_once(); // warm-up (tectonic's bundle cache)
    let builds: Vec<f64> = (0..BUILD_RUNS).map(|_| build_once()).collect();
    let build_ms = median(&builds);

    let (library, _) = seed_library();
    let q = library_query();
    let (library_samples, library_cpu) = timed_cpu(LIBRARY_RUNS, || library.library().query(&q).unwrap());
    let library_ms = median(&library_samples);
    // final-lows 7: how busy the machine was. The single-threaded timings' off-CPU share (time the
    // thread waited for a CPU) and the load average decide whether a missed timing is the code's.
    let wall_all: Vec<f64> = [&rank_samples, &elig_samples, &query_samples, &refilter_samples, &library_samples].iter().flat_map(|v| v.iter().copied()).collect();
    let cpu_all: Vec<f64> = [&rank_cpu, &elig_cpu, &query_cpu, &refilter_cpu, &library_cpu].iter().flat_map(|v| v.iter().copied()).collect();
    let load = MachineLoad { load1: load_average(), cpus: std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1), off_cpu: off_cpu_share(&wall_all, &cpu_all) };

    write_result(
        "e8_perf",
        &json!({
            "listings": LISTINGS,
            "load": {"load1": load.load1, "cpus": load.cpus, "off_cpu": load.off_cpu, "busy": load.busy()},
            "rank_cpu_ms": median(&rank_cpu),
            "library_cpu_ms": median(&library_cpu),
            "rank_ms": rank_ms,
            "rank_max_ms": rank_max,
            "rank_samples_ms": rank_samples,
            "cold_start_ms": cold_ms,
            "cold_start_samples_ms": cold,
            "build_ms": build_ms,
            "build_samples_ms": builds,
            "target_rank_ms": TARGET_RANK_MS,
            "library_items": LIBRARY_DOCS + LIBRARY_LETTERS + LIBRARY_EMAILS,
            "library_ms": library_ms,
            "library_samples_ms": library_samples,
            "target_library_ms": TARGET_LIBRARY_MS,
            "eligibility_ms": eligibility_ms,
            "query_ms": query_ms,
            "refilter_ms": refilter_ms,
            "more_ms": more_ms,
            "targets": {"eligibility_ms": TARGET_ELIGIBILITY_MS, "query_ms": TARGET_QUERY_MS, "refilter_ms": TARGET_REFILTER_MS, "more_ms": TARGET_MORE_MS},
            "tolerance": {
                "rank_ms": {"rel": TOL_RANK.0, "abs_ms": TOL_RANK.1},
                "cold_start_ms": {"rel": TOL_COLD_START.0, "abs_ms": TOL_COLD_START.1},
                "build_ms": {"rel": TOL_BUILD.0, "abs_ms": TOL_BUILD.1},
                "eligibility_ms": {"rel": TOL_NEW.0, "abs_ms": TOL_NEW.1},
                "query_ms": {"rel": TOL_NEW.0, "abs_ms": TOL_NEW.1},
                "refilter_ms": {"rel": TOL_NEW.0, "abs_ms": TOL_NEW.1},
                "more_ms": {"rel": TOL_NEW.0, "abs_ms": TOL_NEW.1},
            },
        }),
    );
    println!("E8 performance: ranking {LISTINGS} listings {rank_ms:.1} ms (median of {RANK_RUNS}, max {rank_max:.1}), cold start {cold_ms:.0} ms (median of {COLD_START_RUNS}), build {build_ms:.0} ms (median of {BUILD_RUNS}), library first page {library_ms:.1} ms (median of {LIBRARY_RUNS}, {} items)", LIBRARY_DOCS + LIBRARY_LETTERS + LIBRARY_EMAILS);

    // Every timing check is collected; on a busy machine a miss is reported, not failed (final-lows
    // 7). The budgets and tolerances are the same either way.
    let base = load_baseline();
    let mut checks = vec![
        check_target("e8", "rank_ms", rank_ms, TARGET_RANK_MS, Direction::Lower),
        check_target("e8", "library_ms", library_ms, TARGET_LIBRARY_MS, Direction::Lower),
        check_timing(&base, "e8", "rank_ms", rank_ms, TOL_RANK.0, TOL_RANK.1),
        check_timing(&base, "e8", "cold_start_ms", cold_ms, TOL_COLD_START.0, TOL_COLD_START.1),
        check_timing(&base, "e8", "build_ms", build_ms, TOL_BUILD.0, TOL_BUILD.1),
    ];
    for (metric, v, target) in [("eligibility_ms", eligibility_ms, TARGET_ELIGIBILITY_MS), ("query_ms", query_ms, TARGET_QUERY_MS), ("refilter_ms", refilter_ms, TARGET_REFILTER_MS), ("more_ms", more_ms, TARGET_MORE_MS)] {
        checks.push(check_target("e8", metric, v, target, Direction::Lower));
        checks.push(check_timing(&base, "e8", metric, v, TOL_NEW.0, TOL_NEW.1));
    }
    let misses: Vec<String> = checks.into_iter().filter_map(Result::err).collect();
    println!("E8 load: {:.1} on {} CPUs, timing thread off the CPU {:.0}% of the time", load.load1, load.cpus, load.off_cpu * 100.0);
    match timing_gate(&misses, &load) {
        Ok(None) => {}
        Ok(Some(note)) => println!("{note}"),
        Err(e) => panic!("{e}"),
    }
}

/// 1,000 queries from a fixed list of phrasings (phrases, OR, exclusions, abbreviations).
fn query_list() -> Vec<String> {
    let base = [
        "senior frontend react",
        "\"design system\" react OR vue -angular",
        "ui engineer typescript",
        "sr fe dev remote",
        "full stack node OR go -php",
        "react native OR flutter mobile",
        "\"core web vitals\" performance",
        "devops OR sre kubernetes -\"on call\"",
        "data engineer spark",
        "javascript engineer next.js",
    ];
    (0..1000).map(|i| format!("{} w{}", base[i % base.len()], i % 7)).collect()
}

/// Serves the synthetic listings as one Remotive page (every other feed is empty).
struct PoolSources(Vec<Listing>);
impl resume::fetch::Sources for PoolSources {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        if url.contains("remotive") {
            let jobs: Vec<Value> = self.0.iter().map(|l| json!({"title": l.title, "company_name": l.company, "candidate_required_location": l.location, "url": l.url, "description": l.description, "publication_date": l.posted})).collect();
            return Ok(json!({ "jobs": jobs }).to_string());
        }
        anyhow::bail!("not in the perf set")
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

/// One "Load more" round: page 2 of Arbeitnow and Himalayas, 100 new synthetic listings each.
fn more_round(listings: &[Listing], lex: &Lexicon, profile: &str, prefs: &Preferences) -> usize {
    struct Pages(Vec<Listing>);
    impl resume::fetch::Sources for Pages {
        fn get(&self, url: &str) -> anyhow::Result<String> {
            if url.contains("arbeitnow-p2") {
                let data: Vec<Value> = self.0.iter().take(100).map(|l| json!({"title": l.title, "company_name": l.company, "location": l.location, "remote": l.remote, "url": format!("{}-a", l.url), "description": l.description, "created_at": 1796300000})).collect();
                return Ok(json!({ "data": data, "links": {} }).to_string());
            }
            if url.contains("himalayas-p2") {
                let jobs: Vec<Value> = self.0.iter().skip(100).take(100).map(|l| json!({"title": l.title, "companyName": l.company, "applicationLink": format!("{}-h", l.url), "description": l.description, "pubDate": 1796200000})).collect();
                return Ok(json!({ "offset": 100, "limit": 100, "totalCount": 200, "jobs": jobs }).to_string());
            }
            anyhow::bail!("not in the perf set")
        }
        fn browser(&self, _: &str) -> anyhow::Result<String> {
            anyhow::bail!("no browser")
        }
    }
    let mut cursor = resume::jobsearch::SearchCursor::default();
    for f in ["arbeitnow", "himalayas"] {
        cursor.sources.insert(f.into(), resume::jobsearch::SourceCursor { pages: 1, exhausted: false, token: None });
    }
    let sel = resume::portals::Selection { feeds: vec![resume::portals::Feed::Arbeitnow, resume::portals::Feed::Himalayas] };
    let q = resume::jobsearch::Query { q: "engineer OR developer OR manager OR designer OR analyst".into(), ..Default::default() };
    let scorer = resume::matching::score::Scorer::in_use(prefs, None);
    resume::jobsearch::search_more(&q, &Pages(listings.to_vec()), &resume::jobsearch::Endpoints::with_base("https://perf.test"), &[], lex, profile, prefs, &scorer, &sel, &mut cursor).results.len()
}

/// The keyword prefilter (one pass over the text, then the whole-word search only for aliases
/// that occur) finds exactly what searching every alias finds. A lexicon whose terms change
/// after first use falls back to searching every alias, so it is the reference here.
#[test]
fn e8_keyword_prefilter_finds_the_same_terms_as_a_full_search() {
    use resume::keywords::{Alias, JdAnalysis, Term};
    let (_, listings) = synthetic(60);
    let (lex, _) = load_matching();
    let (mut full, _) = load_matching();
    let _ = JdAnalysis::new("warm up", &full);
    full.terms.push(Term { canonical: "zz-never".into(), aliases: vec![Alias { text: "zz-never-in-text".into(), case_sensitive: false }] });
    let mut texts: Vec<String> = listings.iter().map(|l| format!("{}\n{}", l.title, l.description)).collect();
    texts.push(std::fs::read_to_string(fixtures().join("jd-frontend.txt")).unwrap());
    texts.push(std::fs::read_to_string(fixtures().join("jd-nova-labs.txt")).unwrap());
    texts.push("C# and c++ with NODE.JS, node and Next.js; React Native, react-query, @scope/react, Go, golang.".into());
    for text in &texts {
        let (a, b) = (JdAnalysis::new(text, &lex), JdAnalysis::new(text, &full));
        let terms = |j: &JdAnalysis| j.terms.iter().map(|t| (t.term, t.count, t.surface.clone())).collect::<Vec<_>>();
        assert_eq!(terms(&a), terms(&b), "terms differ on {:.60}", text);
        assert_eq!(a.unknown, b.unknown);
        assert!(!a.terms.is_empty() || text.len() < 100);
    }
}
