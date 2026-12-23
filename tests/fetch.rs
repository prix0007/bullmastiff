//! Job-link fetching: board detection, parsers, SSRF guard, naming, and the strategy orchestrator.

use resume::evals::extraction_quality;
use resume::fetch::*;
use resume::keywords::Lexicon;
use std::cell::RefCell;
use std::path::PathBuf;

fn fx(name: &str) -> String {
    std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/jobs").join(name)).unwrap()
}

fn lex() -> Lexicon {
    Lexicon::load(&PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/lexicon.txt"), &[]).unwrap()
}

#[test]
fn detects_job_boards_from_urls() {
    assert_eq!(
        detect_board("https://boards.greenhouse.io/acmechain/jobs/4012345?gh_src=x"),
        Board::Greenhouse { board: "acmechain".into(), id: "4012345".into() }
    );
    assert_eq!(
        detect_board("https://job-boards.greenhouse.io/acmechain/jobs/4012345"),
        Board::Greenhouse { board: "acmechain".into(), id: "4012345".into() }
    );
    assert_eq!(
        detect_board("https://jobs.lever.co/orbit/5b1c9a0e-1111-2222-3333-444455556666/apply"),
        Board::Lever { company: "orbit".into(), id: "5b1c9a0e-1111-2222-3333-444455556666".into() }
    );
    assert_eq!(
        detect_board("https://jobs.ashbyhq.com/lumen/bbbbbbbb-0000-0000-0000-000000000002"),
        Board::Ashby { org: "lumen".into(), id: "bbbbbbbb-0000-0000-0000-000000000002".into() }
    );
    assert_eq!(detect_board("https://careers.example.com/details/software-engineer"), Board::Generic);
}

#[test]
fn parses_greenhouse_api_json() {
    let p = parse_greenhouse(&fx("greenhouse.json")).unwrap();
    assert_eq!(p.title.as_deref(), Some("Software Engineer, Frontend"));
    assert_eq!(p.company.as_deref(), Some("Acme Chain"));
    assert!(p.text.contains("What you'll do"));
    assert!(p.text.contains("Build user-facing features in React, TypeScript and Next.js"));
    assert!(!p.text.contains("<li>") && !p.text.contains("&lt;"), "{}", p.text);
}

#[test]
fn parses_lever_api_json() {
    let p = parse_lever(&fx("lever.json"), "orbit").unwrap();
    assert_eq!(p.title.as_deref(), Some("Full Stack Engineer"));
    assert_eq!(p.company.as_deref(), Some("Orbit"));
    for want in ["About the role", "Responsibilities", "Write Go services backed by PostgreSQL", "Requirements", "Strong communication"] {
        assert!(p.text.contains(want), "missing {want:?} in {}", p.text);
    }
    assert!(!p.text.contains("<li>"));
}

#[test]
fn parses_ashby_board_json_picking_the_right_job() {
    let p = parse_ashby(&fx("ashby.json"), "lumen", "bbbbbbbb-0000-0000-0000-000000000002").unwrap();
    assert_eq!(p.title.as_deref(), Some("Senior Software Engineer, Web"));
    assert_eq!(p.company.as_deref(), Some("Lumen"));
    assert!(p.text.contains("Integrate LLM features using the Anthropic API"));
    assert!(parse_ashby(&fx("ashby.json"), "lumen", "missing").is_err());
}

#[test]
fn extracts_schema_org_job_posting() {
    let p = extract_jsonld(&fx("jsonld.html")).unwrap();
    assert_eq!(p.title.as_deref(), Some("Senior Frontend Engineer"));
    assert_eq!(p.company.as_deref(), Some("Nova Labs"));
    assert!(p.text.contains("Responsibilities"));
    assert!(p.text.contains("Own our React and TypeScript web app end to end"));
    assert!(!p.text.contains("<li>") && !p.text.contains("&lt;"));
    assert!(extract_jsonld(&fx("readable.html")).is_none());
}

#[test]
fn readable_text_drops_scripts_nav_and_footer() {
    let p = readable_page(&fx("readable.html"));
    assert_eq!(p.title.as_deref(), Some("Frontend Engineer"));
    assert_eq!(p.company.as_deref(), Some("Quanta"), "company falls back to the <title> suffix");
    assert!(p.text.contains("What you will do"));
    assert!(p.text.contains("Build data-intensive user-facing features in React and TypeScript"));
    assert!(p.text.contains("Requirements"));
    for junk in ["should never appear", "Pricing", "Cookies", "color:red"] {
        assert!(!p.text.contains(junk), "{junk:?} leaked into {}", p.text);
    }
}

#[test]
fn private_and_special_addresses_are_not_public() {
    for ok in ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"] {
        assert!(is_public_ip(ok.parse().unwrap()), "{ok}");
    }
    for bad in [
        "127.0.0.1", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1",
        "0.0.0.0", "255.255.255.255", "224.0.0.1", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1",
    ] {
        assert!(!is_public_ip(bad.parse().unwrap()), "{bad}");
    }
}

#[test]
fn url_validation_rejects_non_http_and_local_targets() {
    for bad in ["ftp://example.com/job", "file:///etc/passwd", "javascript:alert(1)", "http://127.0.0.1:7878/api/stats", "http://[::1]/", "http://10.0.0.5/jobs", "not a url"] {
        assert!(validate_url(bad, false).is_err(), "{bad}");
    }
    assert!(validate_url("https://8.8.8.8/careers/123", false).is_ok());
    assert!(validate_url("http://127.0.0.1:9000/job", true).is_ok(), "test override allows loopback");
}

#[test]
fn job_names_come_from_title_and_company() {
    let p = |t: &str, c: Option<&str>| JobPosting {
        title: Some(t.into()),
        company: c.map(Into::into),
        text: String::new(),
        url: "https://x".into(),
        strategy: Strategy::JsonLd,
    };
    assert_eq!(job_name(&p("Senior Frontend Engineer", Some("Nova Labs"))), "Nova Labs Senior Frontend Engineer");
    assert_eq!(job_name(&p("Analytics Engineer | Nova Labs", None)), "Nova Labs Analytics Engineer");
    assert_eq!(job_name(&p("Frontend Engineer - Quanta", Some("Quanta"))), "Quanta Frontend Engineer");
    assert_eq!(job_name(&p("Quanta Frontend Engineer", Some("Quanta"))), "Quanta Frontend Engineer");
    // Site names are often "Tagline | Brand" (Nova Labs's og:site_name): the brand is the short segment.
    assert_eq!(job_name(&p("Analytics Engineer", Some("Transit data for every city | Nova Labs"))), "Nova Labs Analytics Engineer");
    assert_eq!(job_name(&p("Backend Engineer", Some("Stripe | Payments infrastructure for the internet"))), "Stripe Backend Engineer");
}

/// Fake network: maps URLs to bodies, records calls.
struct Fake {
    pages: Vec<(&'static str, String)>,
    browser: Option<String>,
    calls: RefCell<Vec<String>>,
}

impl Sources for Fake {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        self.calls.borrow_mut().push(url.to_string());
        self.pages.iter().find(|(u, _)| *u == url).map(|(_, b)| b.clone()).ok_or_else(|| anyhow::anyhow!("HTTP 403 for {url}"))
    }
    fn browser(&self, url: &str) -> anyhow::Result<String> {
        self.calls.borrow_mut().push(format!("browser:{url}"));
        self.browser.clone().ok_or_else(|| anyhow::anyhow!("browser unavailable"))
    }
}

fn run(url: &str, fake: &dyn Sources) -> anyhow::Result<JobPosting> {
    let l = lex();
    let mut log = vec![];
    fetch_job(url, fake, &|p: &JobPosting| extraction_quality(p, &l), &mut |s| log.push(s))
}

#[test]
fn greenhouse_links_use_the_api() {
    let fake = Fake {
        pages: vec![("https://boards-api.greenhouse.io/v1/boards/acmechain/jobs/4012345", fx("greenhouse.json"))],
        browser: None,
        calls: RefCell::new(vec![]),
    };
    let p = run("https://job-boards.greenhouse.io/acmechain/jobs/4012345", &fake).unwrap();
    assert_eq!(p.strategy, Strategy::GreenhouseApi);
    assert_eq!(p.url, "https://job-boards.greenhouse.io/acmechain/jobs/4012345");
}

#[test]
fn lever_and_ashby_links_use_their_apis() {
    let fake = Fake {
        pages: vec![
            ("https://api.lever.co/v0/postings/orbit/5b1c9a0e-1111-2222-3333-444455556666", fx("lever.json")),
            ("https://api.ashbyhq.com/posting-api/job-board/lumen", fx("ashby.json")),
        ],
        browser: None,
        calls: RefCell::new(vec![]),
    };
    assert_eq!(run("https://jobs.lever.co/orbit/5b1c9a0e-1111-2222-3333-444455556666", &fake).unwrap().strategy, Strategy::LeverApi);
    assert_eq!(run("https://jobs.ashbyhq.com/lumen/bbbbbbbb-0000-0000-0000-000000000002", &fake).unwrap().strategy, Strategy::AshbyApi);
}

#[test]
fn generic_pages_prefer_json_ld_then_readable_text() {
    let fake = Fake {
        pages: vec![("https://nova.example/jobs/1", fx("jsonld.html")), ("https://quanta.example/jobs/2", fx("readable.html"))],
        browser: None,
        calls: RefCell::new(vec![]),
    };
    assert_eq!(run("https://nova.example/jobs/1", &fake).unwrap().strategy, Strategy::JsonLd);
    assert_eq!(run("https://quanta.example/jobs/2", &fake).unwrap().strategy, Strategy::Readable);
}

#[test]
fn low_quality_or_blocked_pages_fall_back_to_the_browser() {
    let fake = Fake {
        pages: vec![("https://mega.example/careers/9", fx("navheavy.html"))],
        browser: Some(fx("readable.html")),
        calls: RefCell::new(vec![]),
    };
    let p = run("https://mega.example/careers/9", &fake).unwrap();
    assert_eq!(p.strategy, Strategy::Browser);
    assert!(fake.calls.borrow().iter().any(|c| c.starts_with("browser:")));

    let blocked = Fake { pages: vec![], browser: Some(fx("jsonld.html")), calls: RefCell::new(vec![]) };
    assert_eq!(run("https://blocked.example/job", &blocked).unwrap().strategy, Strategy::Browser);
}

/// The direct fetch was redirected to a non-public address (as HttpSources reports it).
struct RedirectsToPrivate {
    calls: RefCell<Vec<String>>,
}

impl Sources for RedirectsToPrivate {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        self.calls.borrow_mut().push(url.to_string());
        Err(redirect_target(&url::Url::parse(url).unwrap(), "http://169.254.169.254/latest/meta-data", false).unwrap_err())
    }
    fn browser(&self, url: &str) -> anyhow::Result<String> {
        self.calls.borrow_mut().push(format!("browser:{url}"));
        Ok(fx("jsonld.html"))
    }
}

#[test]
fn a_redirect_to_a_private_address_is_refused_and_never_retried_in_the_browser() {
    // Every hop is validated: a public page that redirects to a private, local or link-local
    // address is a BlockedRedirect.
    // (A public IP literal, so the test needs no DNS.)
    let from = url::Url::parse("https://1.1.1.1/apply/1").unwrap();
    for to in ["http://127.0.0.1:7878/api/export", "http://10.0.0.5/", "http://169.254.169.254/latest/meta-data", "http://[::1]/", "file:///etc/passwd"] {
        let e = redirect_target(&from, to, false).unwrap_err();
        assert!(e.downcast_ref::<BlockedRedirect>().is_some(), "{to}: {e}");
    }
    assert_eq!(redirect_target(&from, "/jobs/2", false).unwrap().as_str(), "https://1.1.1.1/jobs/2");
    // Brave follows redirects itself: after the direct path saw one to a non-public host, the
    // browser fallback must not open the link at all.
    let src = RedirectsToPrivate { calls: RefCell::new(vec![]) };
    let err = run("https://jobs.example/apply/1", &src).unwrap_err().to_string();
    assert!(!src.calls.borrow().iter().any(|c| c.starts_with("browser:")), "{:?}", src.calls.borrow());
    assert!(err.contains("private") || err.contains("non-public"), "{err}");
}

#[test]
fn when_every_strategy_fails_the_error_says_to_paste_the_jd() {
    let fake = Fake { pages: vec![("https://mega.example/careers/9", fx("navheavy.html"))], browser: None, calls: RefCell::new(vec![]) };
    let err = run("https://mega.example/careers/9", &fake).unwrap_err().to_string();
    assert!(err.to_lowercase().contains("paste"), "{err}");
}

// ------------------------------------------------------------------ review fixes (ECC security/code review)

#[test]
fn deeply_nested_html_cannot_crash_the_process() {
    // 30k nested divs overflowed a 2 MB (tokio blocking) stack with the recursive walker.
    let html = format!("<html><body><main>{}deep text{}</main></body></html>", "<div>".repeat(30_000), "</div>".repeat(30_000));
    let handle = std::thread::Builder::new()
        .stack_size(2 * 1024 * 1024)
        .spawn(move || {
            let p = readable_page(&html);
            let _ = extract_jsonld(&html);
            p.text.len()
        })
        .unwrap();
    // Either a clean extraction or a rejected page: never an abort.
    handle.join().expect("no stack overflow");
}

#[test]
fn absurd_nesting_is_rejected_cheaply() {
    assert!(nesting_depth(&"<div>".repeat(5_000)) > MAX_NESTING);
    assert!(nesting_depth("<html><body><p>a<br>b</p><img src=x></body></html>") < 10);
    let p = readable_page(&"<div>".repeat(5_000));
    assert!(p.text.is_empty(), "over-nested pages yield no text");
}

#[test]
fn job_names_collapse_control_characters() {
    let p = JobPosting {
        title: Some("Frontend\n\nEngineer\t".into()),
        company: Some("Nova\rLabs".into()),
        text: String::new(),
        url: "https://x".into(),
        strategy: Strategy::JsonLd,
    };
    assert_eq!(job_name(&p), "Nova Labs Frontend Engineer");
}

#[test]
fn tunneled_and_non_global_ipv6_forms_are_not_public() {
    for bad in ["::7f00:1", "64:ff9b::7f00:1", "64:ff9b::a00:1", "2002:7f00:1::", "2002:0a00:0001::", "fec0::1", "100::1"] {
        assert!(!is_public_ip(bad.parse().unwrap()), "{bad}");
    }
    // 6to4 wrapping a public IPv4 is fine.
    assert!(is_public_ip("2002:0808:0808::1".parse().unwrap()));
}

#[test]
fn extracts_jobs_embedded_as_json_in_client_rendered_pages() {
    let html = fx("embedded.html");
    // The readable text of the shell is useless...
    let l = lex();
    assert!(!extraction_quality(&readable_page(&html), &l).pass);
    // ...but the hydration JSON carries the posting.
    let p = extract_embedded(&html).expect("embedded job");
    assert_eq!(p.strategy, Strategy::EmbeddedJson);
    assert_eq!(p.title.as_deref(), Some("UI Full Stack Engineer"));
    for want in ["React applications in TypeScript", "Own end-to-end delivery", "Minimum Qualifications", "Playwright"] {
        assert!(p.text.contains(want), "{want} in {}", p.text);
    }
    assert!(!p.text.contains("Please submit your resume"), "UI strings are not the job");
    assert!(!p.text.contains("duplicate"), "the richest posting object wins");
    let q = extraction_quality(&p, &l);
    assert!(q.pass, "{q:?}");
    assert!(extract_embedded(&fx("embedded-nojob.html")).is_none());
    assert!(extract_embedded("<script>window.X = JSON.parse(\"{broken\");</script>").is_none());
}

#[test]
fn fetch_falls_through_to_embedded_json_before_the_browser() {
    let fake = Fake { pages: vec![("https://careers.example.com/details/123", fx("embedded.html"))], browser: None, calls: RefCell::new(vec![]) };
    let p = run("https://careers.example.com/details/123", &fake).unwrap();
    assert_eq!(p.strategy, Strategy::EmbeddedJson);
    assert!(!fake.calls.borrow().iter().any(|c| c.starts_with("browser:")));
}

#[test]
fn job_names_fall_back_to_the_brand_in_the_link() {
    let p = |url: &str| JobPosting { title: Some("UI Full Stack Engineer".into()), company: None, text: String::new(), url: url.into(), strategy: Strategy::EmbeddedJson };
    assert_eq!(job_name(&p("https://jobs.fabrikam.example/en-us/details/1/ui")), "Fabrikam UI Full Stack Engineer");
    assert_eq!(job_name(&p("https://careers.example-labs.co.uk/x")), "Example-labs UI Full Stack Engineer");
    assert_eq!(job_name(&p("https://myworkdayjobs.com/x")), "UI Full Stack Engineer", "shared hosting platforms are not brands");
    assert_eq!(job_name(&p("https://x")), "UI Full Stack Engineer");
}

#[test]
fn embedded_extraction_prefers_the_page_posting_over_related_jobs_and_survives_deep_branches() {
    let long = "Build React and TypeScript interfaces with Next.js, GraphQL and Playwright tests. ".repeat(8);
    let longer = "Own data pipelines in Python, Spark and Airflow, with dbt models and Snowflake warehouses. ".repeat(14);
    let blob = serde_json::json!({
        "job": {"title": "Frontend Engineer", "description": long, "responsibilities": long},
        "similarJobs": [{"title": "Data Lead", "description": longer, "responsibilities": longer}],
    });
    let html = format!(
        "<html><head><title>Frontend Engineer | Example</title></head><body><script>window.__DATA__ = {};</script></body></html>",
        blob
    );
    let p = extract_embedded(&html).unwrap();
    assert_eq!(p.title.as_deref(), Some("Frontend Engineer"), "{}", p.text.chars().take(80).collect::<String>());

    let mut deep = serde_json::json!(1);
    for _ in 0..70 {
        deep = serde_json::json!([deep]);
    }
    let blob = serde_json::json!({"aa": {"title": "Frontend Engineer", "description": long, "responsibilities": long}, "zz": deep});
    let html = format!("<script type=\"application/json\">{blob}</script>");
    assert!(extract_embedded(&html).is_some(), "a deep sibling branch must not end the search");
}

#[test]
fn brands_from_links_skip_ips_and_aggregators() {
    let p = |url: &str| JobPosting { title: Some("Engineer".into()), company: None, text: String::new(), url: url.into(), strategy: Strategy::EmbeddedJson };
    assert_eq!(job_name(&p("https://jobs.sap.de/x")), "Sap Engineer");
    assert_eq!(job_name(&p("https://careers.google.com/x")), "Google Engineer");
    assert_eq!(job_name(&p("https://builtin.com/job/x")), "Engineer");
    assert_eq!(job_name(&p("https://www.glassdoor.com/job/x")), "Engineer");
    assert_eq!(job_name(&p("http://10.0.100.5/x")), "Engineer");
    assert_eq!(job_name(&p("https://careers.acme.co.uk/x")), "Acme Engineer");
}

// ------------------------------------------------------------------ Workable and SmartRecruiters APIs

const WK_LINK: &str = "https://apply.workable.com/tideway-labs/j/AB12CD34EF/";
const WK_API: &str = "https://apply.workable.com/api/v2/accounts/tideway-labs/jobs/AB12CD34EF";
const WK_ACCOUNT: &str = "https://apply.workable.com/api/v1/accounts/tideway-labs";
const SR_LINK: &str = "https://jobs.smartrecruiters.com/MonsoonDemo/744000100000001-backend-engineer-payments";
const SR_API: &str = "https://api.smartrecruiters.com/v1/companies/MonsoonDemo/postings/744000100000001";

#[test]
fn detects_workable_and_smartrecruiters_posting_links() {
    assert_eq!(detect_board(WK_LINK), Board::Workable { account: "tideway-labs".into(), id: "AB12CD34EF".into() });
    assert_eq!(detect_board(SR_LINK), Board::SmartRecruiters { company: "MonsoonDemo".into(), id: "744000100000001".into() });
    assert_eq!(detect_board("https://apply.workable.com/tideway-labs/"), Board::Generic);
}

#[test]
fn parses_a_workable_posting_with_its_account() {
    let p = parse_workable(&fx("workable.json"), Some(&fx("workable-account.json")), "tideway-labs").unwrap();
    assert_eq!(p.strategy, Strategy::WorkableApi);
    assert_eq!(p.title.as_deref(), Some("Senior Frontend Engineer"));
    assert_eq!(p.company.as_deref(), Some("Tideway Labs"));
    let facts = p.text.lines().next().unwrap();
    for want in ["Lisbon", "Portugal", "Spain", "Remote", "Full-time", "Engineering"] {
        assert!(facts.contains(want), "facts line {facts:?} misses {want:?}");
    }
    assert!(!facts.contains("Nowhere"), "hidden locations stay hidden: {facts}");
    for want in [
        "Build user-facing features in React, TypeScript and Next.js",
        "Requirements",
        "5+ years of experience with React and TypeScript",
        "Strong written communication & ownership",
        "Benefits",
        "Learning budget",
    ] {
        assert!(p.text.contains(want), "missing {want:?} in {}", p.text);
    }
    for junk in ["<li>", "<p>", "&amp;", "<strong>"] {
        assert!(!p.text.contains(junk), "{junk:?} leaked into {}", p.text);
    }
    assert_eq!(p.url, "https://apply.workable.com/tideway-labs/j/AB12CD34EF/");
}

#[test]
fn a_workable_company_falls_back_to_the_humanised_account_slug() {
    let p = parse_workable(&fx("workable.json"), None, "tideway-labs").unwrap();
    assert_eq!(p.company.as_deref(), Some("Tideway Labs"));
    let p = parse_workable(&fx("workable.json"), Some("not json"), "harbor_and_co").unwrap();
    assert_eq!(p.company.as_deref(), Some("Harbor And Co"));
    let p = parse_workable(&fx("workable.json"), Some(r#"{"name":"  "}"#), "acme").unwrap();
    assert_eq!(p.company.as_deref(), Some("Acme"));
    assert!(parse_workable(r#"{"title":"X","description":"","requirements":"","benefits":""}"#, None, "acme").is_err());
    assert!(parse_workable("Job not found", None, "acme").is_err());
}

#[test]
fn parses_a_smartrecruiters_posting() {
    let p = parse_smartrecruiters(&fx("smartrecruiters.json"), "MonsoonDemo").unwrap();
    assert_eq!(p.strategy, Strategy::SmartRecruitersApi);
    assert_eq!(p.title.as_deref(), Some("Backend Engineer, Payments"));
    assert_eq!(p.company.as_deref(), Some("Monsoon Demo"));
    for want in ["Job Description", "Write Node.js and TypeScript services backed by PostgreSQL", "Qualifications", "Additional Information", "Company Description"] {
        assert!(p.text.contains(want), "missing {want:?} in {}", p.text);
    }
    assert!(!p.text.contains("<li>"));
    assert!(p.text.find("Job Description").unwrap() < p.text.find("Company Description").unwrap(), "the job comes first");
    let no_company = fx("smartrecruiters.json").replace(r#""name": "Monsoon Demo""#, r#""name": """#);
    assert_eq!(parse_smartrecruiters(&no_company, "monsoon-demo").unwrap().company.as_deref(), Some("Monsoon Demo"));
    assert!(parse_smartrecruiters(r#"{"name":"X","jobAd":{"sections":{}}}"#, "x").is_err());
}

fn run_on(url: &str, fake: &dyn Sources, ep: &resume::jobsearch::Endpoints) -> (anyhow::Result<JobPosting>, Vec<String>) {
    let l = lex();
    let mut log = vec![];
    let r = fetch_job_on(url, fake, &|p: &JobPosting| extraction_quality(p, &l), &mut |s| log.push(s), &WaitPolicy::default(), &SystemClock::default(), ep);
    (r, log)
}

#[test]
fn workable_links_use_the_api_and_the_account_name() {
    let fake = Fake {
        pages: vec![(WK_API, fx("workable.json")), (WK_ACCOUNT, fx("workable-account.json").replace("Tideway Labs", "Tideway Labs Ltd"))],
        browser: None,
        calls: RefCell::new(vec![]),
    };
    let (p, log) = run_on(WK_LINK, &fake, &resume::jobsearch::Endpoints::real());
    let p = p.unwrap();
    assert_eq!(p.strategy, Strategy::WorkableApi, "{log:?}");
    assert_eq!(p.company.as_deref(), Some("Tideway Labs Ltd"));
    assert_eq!(p.url, WK_LINK);
    assert_eq!(*fake.calls.borrow(), vec![WK_API.to_string(), WK_ACCOUNT.to_string()], "no page fetch and no browser");
    assert!(log.iter().any(|l| l.contains("workable-api")), "{log:?}");
}

#[test]
fn a_workable_posting_reads_even_when_the_account_call_fails() {
    let fake = Fake { pages: vec![(WK_API, fx("workable.json"))], browser: None, calls: RefCell::new(vec![]) };
    let p = run(WK_LINK, &fake).unwrap();
    assert_eq!(p.strategy, Strategy::WorkableApi);
    assert_eq!(p.company.as_deref(), Some("Tideway Labs"));
}

#[test]
fn a_removed_workable_posting_falls_back_to_the_page_then_the_browser() {
    // The API answers 404 (the fake's error), the page is served: JSON-LD wins.
    let fake = Fake { pages: vec![(WK_LINK, fx("jsonld.html"))], browser: None, calls: RefCell::new(vec![]) };
    let (p, log) = run_on(WK_LINK, &fake, &resume::jobsearch::Endpoints::real());
    assert_eq!(p.unwrap().strategy, Strategy::JsonLd);
    assert_eq!(fake.calls.borrow()[0], WK_API);
    assert!(fake.calls.borrow().iter().any(|c| c == WK_LINK), "{:?}", fake.calls.borrow());
    assert!(log.iter().any(|l| l.contains("workable-api failed")), "{log:?}");
    // Nothing on the page either: the browser is tried.
    let fake = Fake { pages: vec![], browser: Some(fx("jsonld.html")), calls: RefCell::new(vec![]) };
    assert_eq!(run(WK_LINK, &fake).unwrap().strategy, Strategy::Browser);
    assert!(fake.calls.borrow().iter().any(|c| c.starts_with("browser:")));
}

#[test]
fn smartrecruiters_links_use_the_api() {
    let fake = Fake { pages: vec![(SR_API, fx("smartrecruiters.json"))], browser: None, calls: RefCell::new(vec![]) };
    let p = run(SR_LINK, &fake).unwrap();
    assert_eq!(p.strategy, Strategy::SmartRecruitersApi);
    assert_eq!(p.title.as_deref(), Some("Backend Engineer, Payments"));
    assert_eq!(*fake.calls.borrow(), vec![SR_API.to_string()]);
}

#[test]
fn board_apis_read_the_fixture_server_under_a_test_base() {
    let ep = resume::jobsearch::Endpoints::with_base("http://127.0.0.1:9/search/");
    let fake = Fake {
        pages: vec![
            ("http://127.0.0.1:9/search/workable-tideway-labs-job-AB12CD34EF.json", fx("workable.json")),
            ("http://127.0.0.1:9/search/workable-tideway-labs-account.json", fx("workable-account.json")),
            ("http://127.0.0.1:9/search/smartrecruiters-MonsoonDemo-posting-744000100000001.json", fx("smartrecruiters.json")),
        ],
        browser: None,
        calls: RefCell::new(vec![]),
    };
    assert_eq!(run_on(WK_LINK, &fake, &ep).0.unwrap().strategy, Strategy::WorkableApi);
    assert_eq!(run_on(SR_LINK, &fake, &ep).0.unwrap().strategy, Strategy::SmartRecruitersApi);
    assert!(fake.calls.borrow().iter().all(|c| c.starts_with("http://127.0.0.1:9/search/")), "{:?}", fake.calls.borrow());
}

#[test]
fn new_strategies_have_stable_names() {
    assert_eq!(Strategy::WorkableApi.as_str(), "workable-api");
    assert_eq!(Strategy::SmartRecruitersApi.as_str(), "smartrecruiters-api");
    assert_eq!(serde_json::to_string(&Strategy::SmartRecruitersApi).unwrap(), "\"smartrecruiters-api\"");
}

// ------------------------------------------------------------------ Himalayas API (himalayas-api-intake)

const HM_LINK: &str = "https://himalayas.app/companies/tideway-labs/jobs/senior-frontend-engineer?utm_source=newsletter#apply";
const HM_Q_COMPANY: &str = "https://himalayas.app/jobs/api/search?q=tideway+labs";
const HM_Q_JOB: &str = "https://himalayas.app/jobs/api/search?q=senior+frontend+engineer";
const HM_Q_BOTH: &str = "https://himalayas.app/jobs/api/search?q=tideway+labs+senior+frontend+engineer";

fn hm_board(company: &str, job: &str) -> Board {
    Board::Himalayas { company: company.into(), job: job.into() }
}

#[test]
fn detects_himalayas_job_links_only() {
    assert_eq!(detect_board(HM_LINK), hm_board("tideway-labs", "senior-frontend-engineer"));
    assert_eq!(detect_board("https://www.himalayas.app/companies/tideway-labs/jobs/senior-frontend-engineer"), hm_board("tideway-labs", "senior-frontend-engineer"));
    assert_eq!(detect_board("https://himalayas.app/companies/tideway-labs/jobs/senior-frontend-engineer/"), hm_board("tideway-labs", "senior-frontend-engineer"));
    for not_a_job in [
        "https://himalayas.app/companies/tideway-labs",
        "https://himalayas.app/companies/tideway-labs/jobs",
        "https://himalayas.app/jobs/frontend",
        "https://himalayas.app/jobs/api/search?q=tideway",
        "https://himalayas.app/companies/tideway-labs/jobs/senior-frontend-engineer/apply",
        "https://himalayas.app/companies/tideway%20labs/jobs/senior-frontend-engineer",
        "https://himalayas.example/companies/tideway-labs/jobs/senior-frontend-engineer",
        "https://evil-himalayas.app/companies/tideway-labs/jobs/senior-frontend-engineer",
        "https://himalayas.app.evil.example/companies/tideway-labs/jobs/senior-frontend-engineer",
        "ftp://himalayas.app/companies/tideway-labs/jobs/senior-frontend-engineer",
    ] {
        assert_eq!(detect_board(not_a_job), Board::Generic, "{not_a_job}");
    }
}

#[test]
fn himalayas_queries_are_company_then_job_then_both() {
    assert_eq!(himalayas_queries("tideway-labs", "senior-frontend-engineer"), vec!["tideway labs", "senior frontend engineer", "tideway labs senior frontend engineer"]);
    assert_eq!(himalayas_queries("acme", "acme"), vec!["acme"], "no repeated query");
    assert!(himalayas_queries("a-b", "c_d").len() <= 3);
}

#[test]
fn a_himalayas_job_is_picked_by_its_exact_path() {
    let body = fx("himalayas-search.json");
    let p = parse_himalayas_job(&body, "tideway-labs", "senior-frontend-engineer").unwrap();
    assert_eq!(p.strategy, Strategy::HimalayasApi);
    assert_eq!(p.title.as_deref(), Some("Senior Frontend Engineer"));
    assert_eq!(p.company.as_deref(), Some("Tideway Labs"));
    assert!(!p.text.contains("Near-miss") && !p.text.contains("Another company"), "the exact job, not a neighbour: {}", p.text);
    let facts = p.text.lines().next().unwrap();
    for want in ["Portugal", "Spain", "Senior", "Full Time"] {
        assert!(facts.contains(want), "facts line {facts:?} misses {want:?}");
    }
    for want in ["Responsibilities", "Build user-facing features in React, TypeScript and Next.js", "Strong written communication & ownership", "Learning budget"] {
        assert!(p.text.contains(want), "missing {want:?} in {}", p.text);
    }
    for junk in ["<li>", "<p>", "&amp;", "<strong>"] {
        assert!(!p.text.contains(junk), "{junk:?} leaked into {}", p.text);
    }
    // Same job slug, other company; and the "-ii" job is its own posting.
    assert_eq!(parse_himalayas_job(&body, "harbor-works", "senior-frontend-engineer").unwrap().company.as_deref(), Some("Harbor Works"));
    assert!(parse_himalayas_job(&body, "harbor-works", "senior-frontend-engineer").unwrap().text.lines().next().unwrap().contains("Worldwide"));
    assert_eq!(parse_himalayas_job(&body, "tideway-labs", "senior-frontend-engineer-ii").unwrap().title.as_deref(), Some("Senior Frontend Engineer II"));
}

#[test]
fn a_himalayas_near_miss_or_missing_job_never_matches() {
    let body = fx("himalayas-search.json");
    for (company, job) in [
        ("tideway-labs", "senior-frontend-enginee"),
        ("tideway-labs", "senior-frontend"),
        ("tideway-lab", "senior-frontend-engineer"),
        ("tideway-labs", "staff-backend-engineer"),
        ("TIDEWAY-LABS", "senior-frontend-engineer"),
    ] {
        assert!(parse_himalayas_job(&body, company, job).is_err(), "{company}/{job} must not match");
    }
    // A link on another host with the same path is not a Himalayas job.
    let spoofed = body.replace("https://himalayas.app/companies/tideway-labs/jobs/senior-frontend-engineer", "https://evil.example/companies/tideway-labs/jobs/senior-frontend-engineer");
    assert!(parse_himalayas_job(&spoofed, "tideway-labs", "senior-frontend-engineer").is_err());
    assert!(parse_himalayas_job("not json", "tideway-labs", "senior-frontend-engineer").is_err());
    assert!(parse_himalayas_job(r#"{"jobs":[]}"#, "tideway-labs", "senior-frontend-engineer").is_err());
}

#[test]
fn himalayas_links_use_the_search_api_with_no_page_or_browser() {
    let fake = Fake { pages: vec![(HM_Q_COMPANY, fx("himalayas-search.json"))], browser: None, calls: RefCell::new(vec![]) };
    let (p, log) = run_on(HM_LINK, &fake, &resume::jobsearch::Endpoints::real());
    let p = p.unwrap();
    assert_eq!(p.strategy, Strategy::HimalayasApi, "{log:?}");
    assert_eq!(p.title.as_deref(), Some("Senior Frontend Engineer"));
    assert_eq!(p.company.as_deref(), Some("Tideway Labs"));
    assert_eq!(p.url, HM_LINK);
    assert_eq!(*fake.calls.borrow(), vec![HM_Q_COMPANY.to_string()], "one search, no page fetch and no browser");
    assert!(log.iter().any(|l| l.contains("himalayas-api")), "{log:?}");
}

#[test]
fn himalayas_tries_the_job_words_when_the_company_search_misses() {
    let fake = Fake { pages: vec![(HM_Q_COMPANY, r#"{"jobs":[]}"#.into()), (HM_Q_JOB, fx("himalayas-search.json"))], browser: None, calls: RefCell::new(vec![]) };
    let (p, _) = run_on(HM_LINK, &fake, &resume::jobsearch::Endpoints::real());
    assert_eq!(p.unwrap().strategy, Strategy::HimalayasApi);
    assert_eq!(*fake.calls.borrow(), vec![HM_Q_COMPANY.to_string(), HM_Q_JOB.to_string()]);
}

#[test]
fn himalayas_tries_both_slugs_last() {
    let empty = r#"{"jobs":[]}"#.to_string();
    let fake = Fake { pages: vec![(HM_Q_COMPANY, empty.clone()), (HM_Q_JOB, empty), (HM_Q_BOTH, fx("himalayas-search.json"))], browser: None, calls: RefCell::new(vec![]) };
    let (p, _) = run_on(HM_LINK, &fake, &resume::jobsearch::Endpoints::real());
    assert_eq!(p.unwrap().strategy, Strategy::HimalayasApi);
    assert_eq!(*fake.calls.borrow(), vec![HM_Q_COMPANY.to_string(), HM_Q_JOB.to_string(), HM_Q_BOTH.to_string()]);
}

#[test]
fn himalayas_reads_the_fixture_server_under_a_test_base() {
    let ep = resume::jobsearch::Endpoints::with_base("http://127.0.0.1:9/search/");
    let fake = Fake { pages: vec![("http://127.0.0.1:9/search/himalayas.json?search=tideway+labs", fx("himalayas-search.json"))], browser: None, calls: RefCell::new(vec![]) };
    assert_eq!(run_on(HM_LINK, &fake, &ep).0.unwrap().strategy, Strategy::HimalayasApi);
    assert!(fake.calls.borrow().iter().all(|c| c.starts_with("http://127.0.0.1:9/search/")), "{:?}", fake.calls.borrow());
}

/// The fake with Read hard pages off: the browser step refuses as the real one does.
struct HardPagesOff(Fake);

impl Sources for HardPagesOff {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        self.0.get(url)
    }
    fn browser(&self, _url: &str) -> anyhow::Result<String> {
        Err(BrowserFallbackOff.into())
    }
}

#[test]
fn a_missing_himalayas_job_ends_with_the_existing_failure() {
    let near_miss = "https://himalayas.app/companies/tideway-labs/jobs/senior-frontend-enginee";
    let pages = vec![
        ("https://himalayas.app/jobs/api/search?q=tideway+labs", fx("himalayas-search.json")),
        ("https://himalayas.app/jobs/api/search?q=senior+frontend+enginee", fx("himalayas-search.json")),
        ("https://himalayas.app/jobs/api/search?q=tideway+labs+senior+frontend+enginee", fx("himalayas-search.json")),
    ];
    let fake = HardPagesOff(Fake { pages, browser: None, calls: RefCell::new(vec![]) });
    let (r, log) = run_on(near_miss, &fake, &resume::jobsearch::Endpoints::real());
    let err = r.unwrap_err().to_string();
    assert!(
        err.starts_with("Could not extract a usable job description from this link") && err.ends_with("Paste the JD text instead, or turn on Read hard pages in Settings → Job sources."),
        "{err}"
    );
    let calls = fake.0.calls.borrow();
    assert_eq!(calls.iter().filter(|c| c.contains("/jobs/api/search")).count(), 3, "at most 3 searches: {calls:?}");
    assert!(calls.iter().any(|c| c == near_miss), "the page is still tried: {calls:?}");
    assert!(log.iter().any(|l| l.contains("himalayas-api failed")), "{log:?}");
}

#[test]
fn other_links_never_call_the_himalayas_api() {
    let fake = Fake { pages: vec![], browser: None, calls: RefCell::new(vec![]) };
    let _ = run_on("https://himalayas.app/companies/tideway-labs", &fake, &resume::jobsearch::Endpoints::real());
    let _ = run_on("https://jobs.example/companies/tideway-labs/jobs/senior-frontend-engineer", &fake, &resume::jobsearch::Endpoints::real());
    assert!(fake.calls.borrow().iter().all(|c| !c.contains("/jobs/api/search")), "{:?}", fake.calls.borrow());
}

#[test]
fn the_himalayas_strategy_has_a_stable_name() {
    assert_eq!(Strategy::HimalayasApi.as_str(), "himalayas-api");
    assert_eq!(serde_json::to_string(&Strategy::HimalayasApi).unwrap(), "\"himalayas-api\"");
}
