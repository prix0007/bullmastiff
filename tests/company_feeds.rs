//! job-index phase A (tasks 1.3): the five company-board adapters on recorded fixture responses
//! (tests/fixtures/jobs/search, fictional companies in the ATSs' real shapes), the conditional feed
//! request (ETag / Last-Modified, 304, size cap, fixed ATS hosts) against a loopback server, the
//! per-host gap, and `detect_board` for Workable / SmartRecruiters postings and board-root links.
//! Never the live network.

use resume::fetch::{detect_board, detect_company_board, Board, ConditionalGet, FeedReply, FeedStatus, HttpSources, Sources};
use resume::jobs::feeds::{self, parse_board, Ats, CompanyBoard, FetchOutcome, HostGate, Validators};
use resume::jobsearch::Endpoints;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn fixture(name: &str) -> String {
    std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/jobs/search").join(name)).unwrap()
}

fn board(ats: Ats, slug: &str, name: &str) -> CompanyBoard {
    CompanyBoard::new(ats, slug, name)
}

#[test]
fn greenhouse_with_content() {
    let b = board(Ats::Greenhouse, "nimbusdemo", "Nimbus Demo");
    let list = parse_board(&b, &fixture("greenhouse-nimbusdemo.json")).unwrap();
    assert_eq!(list.jobs.len(), 4);
    assert_eq!(list.board_name.as_deref(), Some("Nimbus Demo"));
    let j = &list.jobs[0];
    assert_eq!(j.external_id, "7001");
    assert_eq!(j.listing.source, "greenhouse:nimbusdemo");
    assert_eq!(j.listing.url, "https://job-boards.greenhouse.io/nimbusdemo/jobs/7001");
    assert_eq!(j.listing.company, "Nimbus Demo");
    assert_eq!(j.listing.location, "Bengaluru, India");
    assert!(j.listing.description.contains("React and TypeScript"), "content is unescaped to text: {}", j.listing.description);
    assert!(!j.listing.description.contains('<'));
    assert!(list.jobs.iter().find(|j| j.external_id == "7004").unwrap().listing.remote, "a Remote location is remote");
    assert_eq!(b.source_key(), "greenhouse:nimbusdemo");
}

#[test]
fn greenhouse_without_content() {
    let b = board(Ats::Greenhouse, "nimbusdemo", "Nimbus Demo");
    let list = parse_board(&b, &fixture("greenhouse-nimbusdemo-nocontent.json")).unwrap();
    assert_eq!(list.jobs.len(), 4);
    assert!(list.jobs.iter().all(|j| j.listing.description.is_empty()));
    assert!(list.jobs[1].listing.remote, "Remote - India");
}

#[test]
fn lever_list() {
    let b = board(Ats::Lever, "orbitdemo", "Orbit Demo");
    let list = parse_board(&b, &fixture("lever-orbitdemo.json")).unwrap();
    assert_eq!(list.jobs.len(), 3);
    let j = &list.jobs[0];
    assert_eq!(j.external_id, "0b7c0e2a-1111-4aaa-8bbb-000000000000");
    assert_eq!(j.listing.source, "lever:orbitdemo");
    assert_eq!(j.listing.url, "https://jobs.lever.co/orbitdemo/0b7c0e2a-1111-4aaa-8bbb-000000000000");
    assert_eq!(j.listing.company, "Orbit Demo", "the company's name, not the slug");
    assert!(j.listing.location.contains("Bengaluru") && j.listing.location.contains("Pune"), "all locations: {}", j.listing.location);
    assert!(!j.listing.remote);
    assert!(j.listing.description.contains("Build accessible UI"), "lists are part of the description");
    assert!(list.jobs[1].listing.remote, "workplaceType remote");
}

#[test]
fn ashby_secondary_locations_workplace_type_and_compensation() {
    let b = board(Ats::Ashby, "lumendemo", "Lumen Demo");
    let list = parse_board(&b, &fixture("ashby-lumendemo.json")).unwrap();
    assert_eq!(list.jobs.len(), 2, "an unlisted job is left out");
    let j = &list.jobs[0];
    assert_eq!(j.external_id, "a1b2c3d4-0000-4000-8000-000000000001");
    assert_eq!(j.listing.source, "ashby:lumendemo");
    assert!(j.listing.location.contains("Bengaluru") && j.listing.location.contains("Remote - India"), "secondary locations: {}", j.listing.location);
    assert!(!j.listing.remote, "hybrid is not remote");
    assert!(j.listing.description.to_lowercase().contains("hybrid"), "the work mode is kept for the facets: {}", j.listing.description);
    let s = j.listing.salary.as_ref().expect("compensation read");
    assert_eq!((s.currency.as_str(), s.min as i64, s.max as i64), ("INR", 3_000_000, 4_500_000));
    let k = &list.jobs[1];
    assert!(k.listing.remote);
    let s = k.listing.salary.as_ref().expect("the tier summary is read");
    assert_eq!((s.currency.as_str(), s.min as i64, s.max as i64), ("USD", 150_000, 190_000));
}

#[test]
fn workable_widget_with_details() {
    let b = board(Ats::Workable, "harbordemo", "Harbor Demo");
    let list = parse_board(&b, &fixture("workable-harbordemo.json")).unwrap();
    assert_eq!(list.jobs.len(), 2);
    assert_eq!(list.board_name.as_deref(), Some("Harbor Demo"));
    let j = &list.jobs[0];
    assert_eq!(j.external_id, "HD1A2B3C4D");
    assert_eq!(j.listing.source, "workable:harbordemo");
    assert_eq!(j.listing.url, "https://apply.workable.com/harbordemo/j/HD1A2B3C4D/", "the posting link auto-apply knows");
    assert_eq!(j.listing.location, "Pune, Maharashtra, India");
    assert!(j.listing.remote, "telecommuting");
    assert!(j.listing.description.contains("accessibility"));
    assert_eq!(j.listing.posted.as_deref(), Some("2026-12-04"));
    let ep = Endpoints::real();
    assert_eq!(feeds::list_url(&ep, &b, false, 0), "https://apply.workable.com/api/v1/widget/accounts/harbordemo?details=true");
}

#[test]
fn smartrecruiters_pages() {
    let b = board(Ats::SmartRecruiters, "MonsoonDemo", "Monsoon Demo");
    let list = parse_board(&b, &fixture("smartrecruiters-MonsoonDemo.json")).unwrap();
    assert_eq!(list.jobs.len(), 2);
    assert_eq!(list.total, Some(3));
    assert_eq!(list.board_name.as_deref(), Some("Monsoon Demo"));
    let j = &list.jobs[0];
    assert_eq!(j.external_id, "744000000001");
    assert_eq!(j.listing.source, "smartrecruiters:MonsoonDemo");
    assert_eq!(j.listing.url, "https://jobs.smartrecruiters.com/MonsoonDemo/744000000001");
    assert_eq!(j.listing.location, "Bengaluru, India");
    assert_eq!(j.listing.posted.as_deref(), Some("2026-12-01T10:00:00.000Z"));
    assert!(j.listing.description.to_lowercase().contains("hybrid"), "work mode and level are kept for the facets");
    let ep = Endpoints::real();
    assert_eq!(feeds::list_url(&ep, &b, false, 0), "https://api.smartrecruiters.com/v1/companies/MonsoonDemo/postings?limit=100&offset=0");
    assert_eq!(feeds::list_url(&ep, &b, false, 100), "https://api.smartrecruiters.com/v1/companies/MonsoonDemo/postings?limit=100&offset=100");
}

#[test]
fn the_real_list_urls_name_only_the_board() {
    let ep = Endpoints::real();
    let u = |ats, slug, content| feeds::list_url(&ep, &board(ats, slug, "X"), content, 0);
    assert_eq!(u(Ats::Greenhouse, "acme", true), "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true");
    assert_eq!(u(Ats::Greenhouse, "acme", false), "https://boards-api.greenhouse.io/v1/boards/acme/jobs");
    assert_eq!(u(Ats::GreenhouseEu, "acme", false), "https://boards-api.eu.greenhouse.io/v1/boards/acme/jobs");
    assert_eq!(u(Ats::Lever, "cred", false), "https://api.lever.co/v0/postings/cred?mode=json");
    assert_eq!(u(Ats::LeverEu, "cred", false), "https://api.eu.lever.co/v0/postings/cred?mode=json");
    assert_eq!(u(Ats::Ashby, "acme", false), "https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true");
}

#[test]
fn a_truncated_or_invalid_body_is_an_error() {
    for (ats, slug, file) in [
        (Ats::Greenhouse, "nimbusdemo", "greenhouse-nimbusdemo.json"),
        (Ats::Lever, "orbitdemo", "lever-orbitdemo.json"),
        (Ats::Ashby, "lumendemo", "ashby-lumendemo.json"),
        (Ats::Workable, "harbordemo", "workable-harbordemo.json"),
        (Ats::SmartRecruiters, "MonsoonDemo", "smartrecruiters-MonsoonDemo.json"),
    ] {
        let body = fixture(file);
        let b = board(ats, slug, "X");
        assert!(parse_board(&b, &body[..body.len() / 2]).is_err(), "{file}: a cut body fails");
        assert!(parse_board(&b, "<html>Too many requests</html>").is_err(), "{file}: HTML fails");
        assert!(parse_board(&b, "{\"error\": \"nope\"}").is_err(), "{file}: another JSON shape fails");
    }
}

// ------------------------------------------------------------------ fetching a board

/// Serves fixture boards by slug from tests/fixtures/jobs/search (the fixture-server layout).
struct Files {
    asked: Mutex<Vec<String>>,
}

impl Sources for Files {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        self.asked.lock().unwrap().push(url.to_string());
        let file = url.trim_start_matches("https://fixtures.test/").split('?').next().unwrap().to_string();
        std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/jobs/search").join(file)).map_err(|e| anyhow::anyhow!("{e}"))
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

#[test]
fn fetch_board_follows_smartrecruiters_pages_and_counts_requests() {
    let files = Files { asked: Mutex::new(vec![]) };
    let ep = Endpoints::with_base("https://fixtures.test");
    let gate = HostGate::new(Duration::ZERO);
    let (out, requests) = feeds::fetch_board(&files, &ep, &board(Ats::SmartRecruiters, "MonsoonDemo", "Monsoon Demo"), &Validators::default(), &gate);
    let FetchOutcome::Fresh { list, .. } = out else { panic!("fresh list expected") };
    assert_eq!(list.jobs.len(), 3, "both pages");
    assert_eq!(requests, 2);
    assert_eq!(*files.asked.lock().unwrap(), vec!["https://fixtures.test/smartrecruiters-MonsoonDemo.json".to_string(), "https://fixtures.test/smartrecruiters-MonsoonDemo-o2.json".to_string()]);
}

#[test]
fn fetch_board_reports_a_missing_board_as_a_failure() {
    let files = Files { asked: Mutex::new(vec![]) };
    let ep = Endpoints::with_base("https://fixtures.test");
    let (out, _) = feeds::fetch_board(&files, &ep, &board(Ats::Lever, "no-such-demo", "Nope"), &Validators::default(), &HostGate::new(Duration::ZERO));
    assert!(matches!(out, FetchOutcome::Failed(_)), "{out:?}");
}

#[test]
fn the_host_gate_spaces_requests_to_one_host_and_not_across_hosts() {
    let gate = Arc::new(HostGate::new(Duration::from_millis(120)));
    let t0 = Instant::now();
    for _ in 0..3 {
        gate.wait("api.lever.co");
    }
    assert!(t0.elapsed() >= Duration::from_millis(240), "three requests to one host take two gaps: {:?}", t0.elapsed());
    let t1 = Instant::now();
    gate.wait("api.ashbyhq.com");
    gate.wait("boards-api.greenhouse.io");
    assert!(t1.elapsed() < Duration::from_millis(100), "other hosts do not wait: {:?}", t1.elapsed());
    // Threads share one schedule per host.
    let t2 = Instant::now();
    let hs: Vec<_> = (0..3)
        .map(|_| {
            let g = gate.clone();
            std::thread::spawn(move || g.wait("api.smartrecruiters.com"))
        })
        .collect();
    hs.into_iter().for_each(|h| h.join().unwrap());
    assert!(t2.elapsed() >= Duration::from_millis(240), "{:?}", t2.elapsed());
}

// ------------------------------------------------------------------ the conditional request

#[derive(Default, Clone)]
struct Seen {
    lines: Vec<String>,
}

/// A one-thread HTTP/1.1 server on loopback: answers each request with `reply(request_text)`.
fn serve(reply: impl Fn(&str) -> String + Send + 'static) -> (String, Arc<Mutex<Seen>>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = l.local_addr().unwrap();
    let seen = Arc::new(Mutex::new(Seen::default()));
    let s2 = seen.clone();
    std::thread::spawn(move || {
        for stream in l.incoming() {
            let Ok(mut stream) = stream else { break };
            let mut r = BufReader::new(stream.try_clone().unwrap());
            let mut text = String::new();
            loop {
                let mut line = String::new();
                if r.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                text.push_str(&line);
            }
            s2.lock().unwrap().lines.push(text.clone());
            let out = reply(&text);
            let _ = stream.write_all(out.as_bytes());
            let mut sink = [0u8; 1];
            let _ = stream.set_read_timeout(Some(Duration::from_millis(10)));
            let _ = stream.read(&mut sink);
        }
    });
    (format!("http://{addr}"), seen)
}

fn ok(body: &str, extra: &str) -> String {
    format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{extra}Connection: close\r\n\r\n{body}", body.len())
}

#[test]
fn conditional_get_sends_validators_and_reads_304() {
    let (base, seen) = serve(|req| {
        if req.contains("If-None-Match: W/\"abc\"") || req.to_ascii_lowercase().contains("if-none-match: w/\"abc\"") {
            "HTTP/1.1 304 Not Modified\r\nETag: W/\"abc\"\r\nConnection: close\r\n\r\n".into()
        } else {
            ok("{\"jobs\":[]}", "ETag: W/\"abc\"\r\nLast-Modified: Tue, 08 Dec 2026 10:00:00 GMT\r\nSet-Cookie: track=1\r\n")
        }
    });
    let http = HttpSources { allow_private: true, use_browser: false };
    let url = format!("{base}/v1/boards/acme/jobs");
    let first = http.feed_conditional(&ConditionalGet { url: &url, etag: None, last_modified: None, max_bytes: 1 << 20 }).unwrap();
    let FeedReply::Fresh { body, etag, last_modified } = first else { panic!("200 expected") };
    assert_eq!(body, "{\"jobs\":[]}");
    assert_eq!(etag.as_deref(), Some("W/\"abc\""));
    assert_eq!(last_modified.as_deref(), Some("Tue, 08 Dec 2026 10:00:00 GMT"));
    let second = http.feed_conditional(&ConditionalGet { url: &url, etag: etag.as_deref(), last_modified: last_modified.as_deref(), max_bytes: 1 << 20 }).unwrap();
    assert!(matches!(second, FeedReply::NotModified));
    let lines = seen.lock().unwrap().lines.clone();
    assert_eq!(lines.len(), 2);
    for req in &lines {
        let lower = req.to_ascii_lowercase();
        assert!(lower.contains(&format!("user-agent: {}", resume::portals::FEED_USER_AGENT.to_ascii_lowercase())), "the generic feed UA: {req}");
        assert!(!lower.contains("cookie:"), "no cookies, not even the one the server set: {req}");
        assert!(!lower.contains("referer:"), "no referrer: {req}");
        assert!(req.starts_with("GET /v1/boards/acme/jobs HTTP/1.1"), "only the board path: {req}");
    }
    assert!(lines[1].to_ascii_lowercase().contains("if-modified-since: tue, 08 dec 2026 10:00:00 gmt"));
}

#[test]
fn conditional_get_errors_carry_the_status_and_retry_after() {
    let (base, _) = serve(|req| {
        if req.starts_with("GET /busy") {
            "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 120\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into()
        } else if req.starts_with("GET /big") {
            ok(&"x".repeat(5_000), "")
        } else if req.starts_with("GET /moved") {
            "HTTP/1.1 301 Moved\r\nLocation: http://127.0.0.1:1/elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into()
        } else {
            "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into()
        }
    });
    let http = HttpSources { allow_private: true, use_browser: false };
    let get = |path: &str, max: u64| http.feed_conditional(&ConditionalGet { url: &format!("{base}{path}"), etag: None, last_modified: None, max_bytes: max });
    let e = get("/busy", 1 << 20).unwrap_err();
    let st = e.downcast_ref::<FeedStatus>().expect("a FeedStatus");
    assert_eq!((st.code, st.retry_after_s), (429, Some(120)));
    let e = get("/gone", 1 << 20).unwrap_err();
    assert_eq!(e.downcast_ref::<FeedStatus>().unwrap().code, 404);
    assert!(get("/big", 1_000).is_err(), "over the size cap is an error (a truncated body never counts)");
    assert!(get("/moved", 1 << 20).is_err(), "a board API never redirects: not followed");
}

#[test]
fn company_feeds_reach_only_the_ats_api_hosts() {
    let http = HttpSources { allow_private: false, use_browser: false };
    for url in ["https://example.com/v1/boards/acme/jobs", "https://www.linkedin.com/jobs/view/1", "http://127.0.0.1:9/x", "https://boards-api.greenhouse.io.evil.test/v1/boards/a/jobs"] {
        let e = http.feed_conditional(&ConditionalGet { url, etag: None, last_modified: None, max_bytes: 1 << 20 }).unwrap_err();
        assert!(format!("{e:#}").contains("not a company job-board API"), "{url}: {e:#}");
    }
    for host in feeds::API_HOSTS {
        assert!(host.ends_with("greenhouse.io") || host.ends_with("lever.co") || host.ends_with("ashbyhq.com") || host.ends_with("workable.com") || host.ends_with("smartrecruiters.com"), "{host}");
    }
}

// ------------------------------------------------------------------ detect_board

#[test]
fn detect_board_reads_workable_and_smartrecruiters_postings() {
    assert_eq!(detect_board("https://apply.workable.com/harbordemo/j/HD1A2B3C4D/"), Board::Workable { account: "harbordemo".into(), id: "HD1A2B3C4D".into() });
    assert_eq!(
        detect_board("https://jobs.smartrecruiters.com/MonsoonDemo/744000000001-senior-frontend-developer"),
        Board::SmartRecruiters { company: "MonsoonDemo".into(), id: "744000000001".into() }
    );
    // Unchanged.
    assert!(matches!(detect_board("https://jobs.lever.co/orbit/5b1c9a0e-1111-2222-3333-444455556666/apply"), Board::Lever { .. }));
}

#[test]
fn detect_company_board_reads_board_roots_and_postings() {
    let d = |u: &str| detect_company_board(u).map(|(a, s)| format!("{a}:{s}"));
    assert_eq!(d("https://job-boards.greenhouse.io/nimbusdemo"), Some("greenhouse:nimbusdemo".into()));
    assert_eq!(d("https://boards.greenhouse.io/nimbusdemo/jobs/7001"), Some("greenhouse:nimbusdemo".into()));
    assert_eq!(d("https://boards.greenhouse.io/embed/job_board?for=nimbusdemo"), Some("greenhouse:nimbusdemo".into()));
    assert_eq!(d("https://job-boards.eu.greenhouse.io/eudemo"), Some("greenhouse-eu:eudemo".into()));
    assert_eq!(d("https://jobs.lever.co/orbitdemo"), Some("lever:orbitdemo".into()));
    assert_eq!(d("https://jobs.lever.co/orbitdemo/0b7c0e2a-1111-4aaa-8bbb-000000000000/apply"), Some("lever:orbitdemo".into()));
    assert_eq!(d("https://jobs.eu.lever.co/eulever"), Some("lever-eu:eulever".into()));
    assert_eq!(d("https://jobs.ashbyhq.com/lumendemo"), Some("ashby:lumendemo".into()));
    assert_eq!(d("https://jobs.ashbyhq.com/lumendemo/a1b2c3d4-0000-4000-8000-000000000001/application"), Some("ashby:lumendemo".into()));
    assert_eq!(d("https://apply.workable.com/harbordemo/"), Some("workable:harbordemo".into()));
    assert_eq!(d("https://apply.workable.com/harbordemo/j/HD1A2B3C4D/"), Some("workable:harbordemo".into()));
    assert_eq!(d("https://jobs.smartrecruiters.com/MonsoonDemo/744000000001"), Some("smartrecruiters:MonsoonDemo".into()));
    assert_eq!(d("https://careers.smartrecruiters.com/MonsoonDemo"), Some("smartrecruiters:MonsoonDemo".into()));
    for no in ["https://www.linkedin.com/company/acme/jobs", "https://example.com/careers", "https://jobs.lever.co/", "https://apply.workable.com/j/HD1A2B3C4D", "not a url", "https://jobs.lever.co/..%2f"] {
        assert_eq!(d(no), None, "{no}");
    }
}
