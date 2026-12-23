//! Phase 3 T4: the job portals catalogue, its defaults and search links, the feed adapters on
//! recorded fixtures, the politeness wrapper (cache, rate limits, User-Agent) and a search over
//! the enabled feeds through the Phase 2 pipeline. No live network: fixture files only.

use resume::fetch::Sources;
use resume::jobsearch::{search_selected, search_skipping, Endpoints, Query};
use resume::keywords::Lexicon;
use resume::matching::preferences::Preferences;
use resume::matching::score::Scorer;
use resume::portals::{self, Access, Feed, Polite, Selection, CATEGORIES};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn fixture(name: &str) -> String {
    std::fs::read_to_string(fixtures().join("jobs/search").join(name)).unwrap()
}

/// The search fixtures, recording every URL asked for and whether it came through `feed`.
#[derive(Default)]
struct Files {
    asked: Mutex<Vec<String>>,
    feeds: Mutex<Vec<(String, String)>>,
    failing: Mutex<HashSet<String>>,
}
impl Sources for Files {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        self.asked.lock().unwrap().push(url.to_string());
        let file = url.trim_start_matches("https://fixtures.test/").split('?').next().unwrap().to_string();
        if self.failing.lock().unwrap().contains(&file) {
            anyhow::bail!("HTTP 503 from fixtures.test");
        }
        std::fs::read_to_string(fixtures().join("jobs/search").join(file)).map_err(|e| anyhow::anyhow!("{e}"))
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
    fn feed(&self, portal: &str, url: &str) -> anyhow::Result<String> {
        self.feeds.lock().unwrap().push((portal.to_string(), url.to_string()));
        self.get(url)
    }
}

fn lex() -> Lexicon {
    let profile = resume::profile::Profile::load(&fixtures().join("profile.toml")).unwrap();
    Lexicon::load(&fixtures().join("lexicon.txt"), &profile.all_skill_items()).unwrap()
}

fn profile_text() -> String {
    resume::profile::Profile::load(&fixtures().join("profile.toml")).unwrap().full_plain_text()
}

fn ep() -> Endpoints {
    Endpoints::with_base("https://fixtures.test")
}

fn q(text: &str) -> Query {
    Query { q: text.into(), location: None, remote_only: false, ..Default::default() }
}

fn sel(feeds: &[Feed]) -> Selection {
    Selection { feeds: feeds.to_vec() }
}

// ---------------------------------------------------------------- catalogue

#[test]
fn the_catalogue_parses_with_unique_ids_known_categories_and_https_links() {
    let all = portals::catalogue();
    assert!(all.len() >= 125, "{} portals", all.len());
    let mut ids = HashSet::new();
    for p in all {
        assert!(ids.insert(p.id.as_str()), "duplicate id {}", p.id);
        assert!(p.id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'), "id {}", p.id);
        assert!(!p.name.trim().is_empty() && !p.region.trim().is_empty(), "{}", p.id);
        assert!(p.url.starts_with("https://"), "{}: {}", p.id, p.url);
        assert!(!p.categories.is_empty(), "{} has no category", p.id);
        for c in &p.categories {
            assert!(CATEGORIES.contains(&c.as_str()), "{}: unknown category {c}", p.id);
        }
        if let Some(t) = &p.search {
            assert!(t.starts_with("https://") && (t.contains("{q}") || t.contains("{q_slug}")), "{}: {t}", p.id);
        }
        match p.access {
            Access::Feed => {
                let f = p.feed.as_deref().and_then(Feed::from_id);
                assert!(f.is_some(), "{}: feed portal without a known adapter", p.id);
                assert!(p.docs.as_deref().is_some_and(|d| d.starts_with("https://")), "{}: a feed names the docs that allow it", p.id);
                assert!(p.terms.is_some(), "{}: a feed states its terms", p.id);
                assert!(!p.no_automation, "{}", p.id);
            }
            Access::Search => assert!(p.search.is_some(), "{}: search access needs a template", p.id),
            Access::Link => assert!(p.feed.is_none(), "{}", p.id),
        }
    }
    // Every category is used.
    for c in CATEGORIES {
        assert!(all.iter().any(|p| p.categories.iter().any(|x| x == c)), "no portal in {c}");
    }
    // Every adapter is in the catalogue once.
    for f in Feed::ALL {
        assert_eq!(all.iter().filter(|p| p.feed.as_deref() == Some(f.id())).count(), 1, "{f:?}");
        assert_eq!(Feed::from_id(f.id()), Some(f));
    }
}

#[test]
fn sites_whose_terms_forbid_scraping_are_links_only() {
    for id in ["linkedin", "indeed", "indeed-in", "glassdoor", "naukri", "foundit", "ziprecruiter", "wellfound", "upwork"] {
        let p = portals::portal(id).unwrap_or_else(|| panic!("{id} missing"));
        assert_ne!(p.access, Access::Feed, "{id}");
        assert!(p.feed.is_none(), "{id}");
        assert!(p.no_automation, "{id} is marked as never fetched");
    }
    // The verified feeds.
    for (id, f) in [("remoteok", Feed::RemoteOk), ("weworkremotely", Feed::WeWorkRemotely), ("himalayas", Feed::Himalayas), ("remotive", Feed::Remotive), ("hn-who-is-hiring", Feed::HnWhoIsHiring), ("python-jobs", Feed::PythonJobs)] {
        let p = portals::portal(id).unwrap();
        assert_eq!(p.access, Access::Feed, "{id}");
        assert_eq!(p.feed.as_deref(), Some(f.id()));
    }
    // web3.career's API needs a sign-up key: a search link, not a feed.
    assert_eq!(portals::portal("web3-career").unwrap().access, Access::Search);
}

#[test]
fn every_portal_in_the_users_list_is_catalogued() {
    let list = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tech-job-portals.txt");
    let Ok(text) = std::fs::read_to_string(&list) else {
        eprintln!("tech-job-portals.txt not present; skipped");
        return;
    };
    let norm = |u: &str| u.trim().trim_end_matches('/').to_lowercase().replace("://www.", "://");
    let have: HashSet<String> = portals::catalogue().iter().map(|p| norm(&p.url)).collect();
    let wanted: Vec<String> = text.split(',').map(norm).filter(|u| !u.is_empty()).collect();
    assert!(wanted.len() >= 120);
    for u in &wanted {
        assert!(have.contains(u), "{u} is not in resources/portals.toml");
    }
}

#[test]
fn a_malformed_catalogue_is_refused_with_the_portal_named() {
    let ok = "[[portal]]\nid = \"a\"\nname = \"A\"\nurl = \"https://a.example\"\nregion = \"Global\"\ncategories = [\"remote\"]\naccess = \"link\"\n";
    assert_eq!(portals::parse_catalogue(ok).unwrap().len(), 1);
    let dup = format!("{ok}\n{ok}");
    assert!(portals::parse_catalogue(&dup).unwrap_err().to_string().contains("a"));
    let bad_cat = ok.replace("[\"remote\"]", "[\"crypto\"]");
    assert!(portals::parse_catalogue(&bad_cat).unwrap_err().to_string().contains("crypto"));
    let unknown_feed = ok.replace("access = \"link\"", "access = \"feed\"\nfeed = \"scraper\"\ndocs = \"https://x\"\nterms = \"t\"");
    assert!(portals::parse_catalogue(&unknown_feed).is_err());
    let http = ok.replace("https://a.example", "http://a.example");
    assert!(portals::parse_catalogue(&http).is_err());
    let no_template = ok.replace("access = \"link\"", "access = \"search\"");
    assert!(portals::parse_catalogue(&no_template).is_err());
    let forbidden_feed = ok.replace("access = \"link\"", "access = \"feed\"\nfeed = \"remoteok\"\ndocs = \"https://x\"\nterms = \"t\"\nno_automation = true");
    assert!(portals::parse_catalogue(&forbidden_feed).is_err());
}

#[test]
fn search_links_encode_the_query_and_location() {
    let li = portals::portal("linkedin").unwrap();
    assert_eq!(
        portals::search_link(li, "rust & web3", Some("Bengaluru, India")).unwrap(),
        "https://www.linkedin.com/jobs/search/?keywords=rust+%26+web3&location=Bengaluru%2C+India"
    );
    assert_eq!(portals::search_link(li, "rust", None).unwrap(), "https://www.linkedin.com/jobs/search/?keywords=rust&location=");
    let naukri = portals::portal("naukri").unwrap();
    assert_eq!(portals::search_link(naukri, "  Senior Front-end/React dev ", None).unwrap(), "https://www.naukri.com/senior-front-end-react-dev-jobs");
    assert_eq!(portals::search_link(portals::portal("instahyre").unwrap(), "rust", None), None);
}

fn india() -> Preferences {
    Preferences { locations: vec!["Bengaluru".into()], ..Preferences::default() }
}

#[test]
fn defaults_follow_the_preferences_and_the_profile() {
    let profile = profile_text();
    let on = |id: &str, prefs: &Preferences| portals::default_enabled(portals::portal(id).unwrap(), prefs, &profile);
    // The built-in sources stay on, so a search with no switches set is the same as before.
    for id in ["remotive", "arbeitnow", "hn-who-is-hiring"] {
        assert!(on(id, &Preferences::default()), "{id}");
        assert!(on(id, &Preferences { remote_ok: false, ..india() }), "{id}");
    }
    // Remote portals follow "remote welcome".
    assert!(on("remoteok", &Preferences::default()));
    assert!(on("weworkremotely", &india()));
    let onsite = Preferences { remote_ok: false, remote_only: false, ..india() };
    assert!(!on("remoteok", &onsite));
    assert!(!on("himalayas", &onsite));
    // India portals follow an Indian location.
    assert!(on("instahyre", &india()));
    assert!(!on("instahyre", &Preferences { locations: vec!["Berlin".into()], ..Preferences::default() }));
    assert!(on("berlinstartupjobs", &Preferences { locations: vec!["Berlin".into()], ..Preferences::default() }));
    assert!(!on("berlinstartupjobs", &india()));
    // Startups and web3 are on; a curated general pick is on; other general boards are off.
    assert!(on("workatastartup", &india()));
    assert!(on("web3-career", &india()));
    assert!(on("linkedin", &india()));
    assert!(!on("indeed", &india()));
    // Language boards follow the profile's skills (the fixture profile names Python, not Rust).
    assert!(on("python-jobs", &india()));
    assert!(!on("rustjobs", &india()));
    assert!(!on("golang-cafe", &india()), "\"go\" in prose is not Go");
    assert!(!on("cybersn", &india()));
}

#[test]
fn switches_override_the_defaults_and_unknown_ids_are_ignored() {
    let profile = profile_text();
    let mut o = BTreeMap::new();
    o.insert("python-jobs".to_string(), true);
    o.insert("remotive".to_string(), false);
    o.insert("not-a-portal".to_string(), true);
    let en = portals::enabled_ids(&o, &india(), &profile);
    assert!(en.contains("python-jobs"));
    assert!(!en.contains("remotive"));
    assert!(!en.contains("not-a-portal"));
    assert!(en.contains("remoteok"));
    let s = Selection::from_enabled(&en);
    assert!(s.has(Feed::PythonJobs) && s.has(Feed::RemoteOk) && !s.has(Feed::Remotive));
    assert_eq!(Selection::builtin(), sel(&[Feed::Remotive, Feed::Arbeitnow, Feed::HnWhoIsHiring]));
}

#[test]
fn also_search_on_lists_enabled_portals_that_are_not_fetched() {
    let en: BTreeSet<String> = ["linkedin", "remoteok", "instahyre", "naukri"].iter().map(|s| s.to_string()).collect();
    let links = portals::also_links(&en, "rust", Some("Pune"));
    let ids: Vec<&str> = links.iter().map(|l| l.id.as_str()).collect();
    assert!(!ids.contains(&"remoteok"), "feeds are searched, not linked");
    assert!(!ids.contains(&"indeed"), "off portals are not linked");
    // Search links first, then link-only ones.
    let first_link = ids.iter().position(|i| *i == "instahyre").unwrap();
    assert!(ids.iter().position(|i| *i == "linkedin").unwrap() < first_link);
    assert!(ids.iter().position(|i| *i == "naukri").unwrap() < first_link);
    let li = links.iter().find(|l| l.id == "linkedin").unwrap();
    assert!(li.url.contains("keywords=rust") && li.url.contains("location=Pune"), "{}", li.url);
    assert_eq!(links.iter().find(|l| l.id == "instahyre").unwrap().url, "https://www.instahyre.com");
}

// ---------------------------------------------------------------- feed adapters

#[test]
fn remote_ok_skips_its_legal_notice_and_maps_each_job() {
    let l = portals::parse_remoteok(&fixture("remoteok.json")).unwrap();
    assert_eq!(l.len(), 2, "the legal element and the job without a title are skipped");
    let s = &l[0];
    assert_eq!(s.title, "Senior Solidity Engineer");
    assert_eq!(s.company, "Chainforge");
    assert_eq!(s.location, "Worldwide");
    assert!(s.remote);
    assert_eq!(s.source, "remoteok");
    assert_eq!(s.url, "https://remoteOK.com/remote-jobs/remote-senior-solidity-engineer-chainforge-1138001");
    assert_eq!(s.posted.as_deref(), Some("2026-12-03T10:00:00+00:00"));
    assert!(s.tags.contains(&"solidity".to_string()));
    assert!(s.description.contains("Solidity smart contracts") && !s.description.contains('<'));
    let sal = s.salary.as_ref().unwrap();
    assert_eq!((sal.min, sal.max, sal.currency.as_str()), (120_000, 160_000, "USD"));
    assert!(l[1].salary.is_none(), "0/0 is not a salary");
    assert!(portals::parse_remoteok("{\"not\": \"a list\"}").is_err());
    assert!(portals::parse_remoteok("<html>").is_err());
}

#[test]
fn we_work_remotely_reads_its_rss_items() {
    let l = portals::parse_weworkremotely(&fixture("weworkremotely.rss")).unwrap();
    assert_eq!(l.len(), 2);
    assert_eq!(l[0].company, "Ferrous Labs");
    assert_eq!(l[0].title, "Rust Backend Engineer");
    assert_eq!(l[0].location, "Anywhere in the World");
    assert!(l[0].remote);
    assert_eq!(l[0].source, "weworkremotely");
    assert_eq!(l[0].url, "https://weworkremotely.com/remote-jobs/ferrous-labs-rust-backend-engineer");
    assert_eq!(l[0].posted.as_deref(), Some("2026-12-02"));
    assert!(l[0].description.contains("PostgreSQL storage & WebAssembly"), "{}", l[0].description);
    assert!(l[1].description.contains("wallet flows") && !l[1].description.contains("<p>"), "{}", l[1].description);
    assert!(l[0].tags.contains(&"Rust".to_string()));
    assert!(portals::parse_weworkremotely("{}").is_err());
}

#[test]
fn himalayas_keeps_the_apply_link_unchanged() {
    let l = portals::parse_himalayas(&fixture("himalayas.json")).unwrap();
    // improve-job-search Track C added a third fictional listing ("Remote - CA", the Check eligibility E2E).
    assert_eq!(l.len(), 3);
    assert_eq!(l[2].location, "Remote - CA");
    assert_eq!(l[0].location, "Worldwide", "no restriction is worldwide");
    assert_eq!(l[1].location, "India, Singapore");
    assert_eq!(l[1].url, "https://lakehouse.example/careers/data-platform-engineer?ref=himalayas");
    assert_eq!(l[1].source, "himalayas");
    assert_eq!(l[1].company, "Lakehouse Co");
    assert!(l.iter().all(|x| x.remote));
    assert_eq!(l[1].posted.as_deref(), Some("2026-12-03"));
    let sal = l[1].salary.as_ref().unwrap();
    assert_eq!((sal.min, sal.max), (40_000, 60_000));
    assert!(portals::parse_himalayas("[]").is_err());
}

#[test]
fn python_org_splits_role_and_company() {
    let l = portals::parse_python_jobs(&fixture("python-jobs.rss")).unwrap();
    assert_eq!(l.len(), 2);
    assert_eq!(l[0].title, "Django Developer");
    assert_eq!(l[0].company, "Serpent Systems");
    assert_eq!(l[0].location, "Bengaluru, Karnataka, India");
    assert!(l[0].remote, "says remote friendly");
    assert_eq!(l[1].title, "Data Engineer (Python)");
    assert_eq!(l[1].company, "Brook & Co");
    assert_eq!(l[1].location, "Berlin, Germany");
    assert!(!l[1].remote);
    assert_eq!(l[1].source, "python-jobs");
}

#[test]
fn only_the_search_words_are_sent_and_only_to_feeds_that_search() {
    let e = ep();
    assert_eq!(portals::feed_url(Feed::Himalayas, &e, "rust & web3"), "https://fixtures.test/himalayas.json?search=rust+%26+web3");
    assert_eq!(portals::feed_url(Feed::RemoteOk, &e, "rust"), "https://fixtures.test/remoteok.json");
    let real = Endpoints::real();
    assert_eq!(portals::feed_url(Feed::Himalayas, &real, "rust & web3"), "https://himalayas.app/jobs/api/search?q=rust+%26+web3");
    assert_eq!(portals::feed_url(Feed::RemoteOk, &real, "rust"), "https://remoteok.com/api");
    assert_eq!(portals::feed_url(Feed::WeWorkRemotely, &real, "rust"), "https://weworkremotely.com/categories/remote-programming-jobs.rss");
    assert_eq!(portals::feed_url(Feed::PythonJobs, &real, "rust"), "https://www.python.org/jobs/feed/rss/");
}

#[test]
fn the_feed_user_agent_names_the_app_generically() {
    let ua = portals::FEED_USER_AGENT;
    assert!(ua.starts_with("resume-hud/"), "{ua}");
    assert!(!ua.contains('@') && !ua.contains("Mozilla"), "{ua}");
    let profile = std::fs::read_to_string(fixtures().join("profile.toml")).unwrap();
    let name = profile.lines().find(|l| l.trim_start().starts_with("name")).unwrap().split('"').nth(1).unwrap().to_lowercase();
    for part in name.split_whitespace() {
        assert!(!ua.to_lowercase().contains(part), "{ua}");
    }
}

// ---------------------------------------------------------------- politeness

#[derive(Default)]
struct Counting {
    calls: AtomicUsize,
    fail: std::sync::atomic::AtomicBool,
}
impl Sources for Counting {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        if self.fail.load(Ordering::SeqCst) {
            anyhow::bail!("HTTP 503");
        }
        Ok(format!("body of {url}"))
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no")
    }
}

fn polite(limits: bool) -> (Arc<Counting>, Arc<AtomicU64>, Polite) {
    let inner = Arc::new(Counting::default());
    let now = Arc::new(AtomicU64::new(1_000_000));
    let n = now.clone();
    let p = Polite::with_clock(inner.clone(), Arc::new(move || n.load(Ordering::SeqCst)), limits);
    (inner, now, p)
}

#[test]
fn feeds_are_cached_for_ten_minutes() {
    let (inner, now, p) = polite(true);
    assert_eq!(p.feed("remoteok", "https://remoteok.com/api").unwrap(), "body of https://remoteok.com/api");
    now.fetch_add(9 * 60_000, Ordering::SeqCst);
    p.feed("remoteok", "https://remoteok.com/api").unwrap();
    assert_eq!(inner.calls.load(Ordering::SeqCst), 1, "served from the cache");
    now.fetch_add(2 * 60_000, Ordering::SeqCst);
    p.feed("remoteok", "https://remoteok.com/api").unwrap();
    assert_eq!(inner.calls.load(Ordering::SeqCst), 2, "fetched again after the TTL");
    // Page fetches are not cached.
    p.get("https://example.com/job").unwrap();
    p.get("https://example.com/job").unwrap();
    assert_eq!(inner.calls.load(Ordering::SeqCst), 4);
}

#[test]
fn errors_are_not_cached() {
    let (inner, _now, p) = polite(true);
    inner.fail.store(true, Ordering::SeqCst);
    assert!(p.feed("himalayas", "https://himalayas.app/jobs/api/search?q=a").is_err());
    inner.fail.store(false, Ordering::SeqCst);
    assert!(p.feed("himalayas", "https://himalayas.app/jobs/api/search?q=a").is_ok());
    assert_eq!(inner.calls.load(Ordering::SeqCst), 2);
}

#[test]
fn each_portal_is_rate_limited_per_minute_without_calling_it() {
    let (inner, now, p) = polite(true);
    assert_eq!(portals::per_minute("remotive"), 2, "Remotive blocks more than 2 a minute");
    let limit = portals::per_minute("himalayas");
    assert!(limit >= 1);
    for i in 0..limit {
        p.feed("himalayas", &format!("https://himalayas.app/jobs/api/search?q=q{i}")).unwrap();
    }
    let err = p.feed("himalayas", "https://himalayas.app/jobs/api/search?q=over").unwrap_err().to_string();
    assert!(err.contains("rate limit"), "{err}");
    assert_eq!(inner.calls.load(Ordering::SeqCst), limit, "the portal was not asked");
    // A cached query still answers; another portal is not affected.
    p.feed("himalayas", "https://himalayas.app/jobs/api/search?q=q0").unwrap();
    p.feed("remoteok", "https://remoteok.com/api").unwrap();
    // A minute later it may be asked again.
    now.fetch_add(61_000, Ordering::SeqCst);
    p.feed("himalayas", "https://himalayas.app/jobs/api/search?q=over").unwrap();
}

#[test]
fn the_fixture_server_has_no_rate_limits_but_keeps_the_cache() {
    let (inner, _now, p) = polite(false);
    for i in 0..20 {
        p.feed("remotive", &format!("https://fixtures.test/remotive.json?search=q{i}")).unwrap();
    }
    // The newest query is still cached (q0 may have been dropped: the cache holds 16).
    p.feed("remotive", "https://fixtures.test/remotive.json?search=q19").unwrap();
    assert_eq!(inner.calls.load(Ordering::SeqCst), 20);
}

/// The cache drops the oldest body first, even when every body was fetched at the same clock time
/// (a test clock, or a burst within one millisecond): ties go to the first one fetched.
#[test]
fn a_full_cache_drops_the_first_fetched_body_even_at_one_clock_time() {
    let (inner, _now, p) = polite(false);
    for i in 0..17 {
        p.feed("remotive", &format!("https://fixtures.test/remotive.json?search=q{i}")).unwrap();
    }
    assert_eq!(inner.calls.load(Ordering::SeqCst), 17);
    for i in 1..17 {
        p.feed("remotive", &format!("https://fixtures.test/remotive.json?search=q{i}")).unwrap();
    }
    assert_eq!(inner.calls.load(Ordering::SeqCst), 17, "q1..q16 are the 16 newest and stay cached");
    p.feed("remotive", "https://fixtures.test/remotive.json?search=q0").unwrap();
    assert_eq!(inner.calls.load(Ordering::SeqCst), 18, "q0 was fetched first and was dropped");
}

// ---------------------------------------------------------------- search over the enabled feeds

#[test]
fn a_search_fetches_the_enabled_feeds_through_the_pipeline_and_dedups_across_portals() {
    let files = Files::default();
    let prefs = Preferences::default();
    let s = sel(&[Feed::RemoteOk, Feed::WeWorkRemotely, Feed::Himalayas]);
    let r = search_selected(&q("rust"), &files, &ep(), &[], &lex(), &profile_text(), &prefs, &Scorer::in_use(&prefs, None), &HashSet::new(), &s);
    assert_eq!(r.searched, ["remoteok", "weworkremotely", "himalayas"], "only the enabled feeds");
    assert!(r.errors.is_empty(), "{:?}", r.errors);
    // Ferrous Labs' Rust Backend Engineer is on all three portals (three URLs, worldwide under
    // three names): one result.
    let ferrous: Vec<_> = r.results.iter().filter(|l| l.company == "Ferrous Labs").collect();
    assert_eq!(ferrous.len(), 1, "{:?}", r.results.iter().map(|l| (&l.source, &l.title)).collect::<Vec<_>>());
    assert!(r.results.iter().any(|l| l.source == "remoteok" && l.title == "Senior Solidity Engineer"));
    assert!(r.results.iter().any(|l| l.source == "himalayas" && l.company == "Lakehouse Co"));
    // Ranked with an explanation, like every other source.
    assert!(r.results.iter().all(|l| l.explanation.is_some() && (0.0..=100.0).contains(&l.fit)));
    assert_eq!(r.fetched.get("remoteok"), Some(&2));
    assert_eq!(r.fetched.get("weworkremotely"), Some(&2));
    // Each feed went through `feed` under its portal id; nothing else was fetched.
    let feeds = files.feeds.lock().unwrap().clone();
    let portals_asked: BTreeSet<&str> = feeds.iter().map(|(p, _)| p.as_str()).collect();
    assert_eq!(portals_asked, BTreeSet::from(["remoteok", "weworkremotely", "himalayas"]));
    assert_eq!(files.asked.lock().unwrap().len(), 3);
}

#[test]
fn feed_listings_pass_the_hard_filters() {
    let files = Files::default();
    let prefs = Preferences { exclude_companies: vec!["Chainforge".into()], ..Preferences::default() };
    let r = search_selected(&q("solidity"), &files, &ep(), &[], &lex(), &profile_text(), &prefs, &Scorer::in_use(&prefs, None), &HashSet::new(), &sel(&[Feed::RemoteOk]));
    assert!(r.results.iter().all(|l| l.company != "Chainforge"));
    assert!(r.filtered.iter().any(|f| f.listing.company == "Chainforge"));
}

#[test]
fn switched_off_built_in_sources_are_not_asked_and_not_listed_as_skipped() {
    let files = Files::default();
    let prefs = Preferences::default();
    let r = search_selected(&q("react"), &files, &ep(), &[], &lex(), &profile_text(), &prefs, &Scorer::in_use(&prefs, None), &HashSet::new(), &sel(&[Feed::Arbeitnow]));
    assert_eq!(r.searched, ["arbeitnow"]);
    assert!(r.skipped.is_empty());
    assert!(files.asked.lock().unwrap().iter().all(|u| !u.contains("remotive") && !u.contains("hn-")));
}

#[test]
fn a_failing_feed_is_reported_while_the_others_still_return_results() {
    let files = Files::default();
    files.failing.lock().unwrap().insert("himalayas.json".into());
    let prefs = Preferences::default();
    let r = search_selected(&q("rust"), &files, &ep(), &[], &lex(), &profile_text(), &prefs, &Scorer::in_use(&prefs, None), &HashSet::new(), &sel(&[Feed::RemoteOk, Feed::Himalayas]));
    assert_eq!(r.errors.len(), 1);
    assert_eq!(r.errors[0].source, "himalayas");
    assert!(r.results.iter().any(|l| l.source == "remoteok"));
    // Backoff (a saved search) skips a feed by its id like any source.
    let skip: HashSet<String> = ["remoteok".to_string()].into();
    let r = search_selected(&q("rust"), &files, &ep(), &[], &lex(), &profile_text(), &prefs, &Scorer::in_use(&prefs, None), &skip, &sel(&[Feed::RemoteOk, Feed::WeWorkRemotely]));
    assert_eq!(r.skipped, ["remoteok"]);
    assert_eq!(r.searched, ["weworkremotely"]);
}

#[test]
fn the_built_in_selection_searches_exactly_as_before() {
    let prefs = Preferences::default();
    let a = Files::default();
    let b = Files::default();
    let one = search_skipping(&q("react"), &a, &ep(), &[], &lex(), &profile_text(), &prefs, &Scorer::in_use(&prefs, None), &HashSet::new());
    let two = search_selected(&q("react"), &b, &ep(), &[], &lex(), &profile_text(), &prefs, &Scorer::in_use(&prefs, None), &HashSet::new(), &Selection::builtin());
    assert_eq!(one.searched, two.searched);
    assert_eq!(one.searched, ["remotive", "arbeitnow", "hn-who-is-hiring"]);
    let ids = |r: &resume::jobsearch::SearchResult| r.results.iter().map(|l| (l.id.clone(), l.fit.to_bits())).collect::<Vec<_>>();
    assert_eq!(ids(&one), ids(&two));
    let mut ua = a.asked.lock().unwrap().clone();
    let mut ub = b.asked.lock().unwrap().clone();
    ua.sort();
    ub.sort();
    assert_eq!(ua, ub);
}

// ---------------------------------------------------------------- the real fetcher's User-Agent

/// One loopback HTTP answer per connection, recording each request's head.
fn header_server(n: usize) -> (u16, std::sync::mpsc::Receiver<String>) {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for stream in listener.incoming().take(n) {
            let mut s = stream.unwrap();
            let mut buf = [0u8; 4096];
            let k = s.read(&mut buf).unwrap_or(0);
            tx.send(String::from_utf8_lossy(&buf[..k]).to_string()).unwrap();
            let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n[]");
        }
    });
    (port, rx)
}

#[test]
fn the_real_fetcher_sends_the_app_user_agent_to_feeds_and_keeps_its_page_user_agent() {
    let (port, rx) = header_server(2);
    let http = resume::fetch::HttpSources { allow_private: true, use_browser: false };
    let url = format!("http://127.0.0.1:{port}/feed.json?search=rust");
    assert_eq!(http.feed("remoteok", &url).unwrap(), "[]");
    let head = rx.recv().unwrap().to_lowercase();
    assert!(head.contains(&format!("user-agent: {}", portals::FEED_USER_AGENT.to_lowercase())), "{head}");
    assert!(!head.contains("cookie"), "{head}");
    http.get(&url).unwrap();
    let head = rx.recv().unwrap().to_lowercase();
    assert!(head.contains("user-agent: mozilla/"), "page fetches keep the browser User-Agent: {head}");
}

// ---------------------------------------------------------------- the app's own rate limit

/// The fixture files behind [`Polite`] with its limits on, on a fixed clock.
fn limited() -> Polite {
    Polite::with_clock(Arc::new(Files::default()), Arc::new(|| 5_000_000), true)
}

#[test]
fn the_apps_own_rate_limit_is_waiting_not_a_source_failure() {
    let p = limited();
    let prefs = Preferences::default();
    let s = sel(&[Feed::Remotive]);
    let search = |text: &str| search_selected(&q(text), &p, &ep(), &[], &lex(), &profile_text(), &prefs, &Scorer::in_use(&prefs, None), &HashSet::new(), &s);
    for text in ["rust", "svelte"] {
        let r = search(text);
        assert_eq!(r.searched, ["remotive"], "{text}");
        assert!(r.errors.is_empty(), "{:?}", r.errors);
    }
    // The third uncached query a minute: Remotive is not asked, and that is not its failure.
    let r = search("solidity");
    assert!(r.errors.is_empty(), "the app's own limit is not a portal failure: {:?}", r.errors);
    assert!(!r.searched.contains(&"remotive".to_string()), "{:?}", r.searched);
    let v = serde_json::to_value(&r).unwrap();
    let waiting = v["waiting"].as_array().unwrap_or_else(|| panic!("no waiting list: {v}"));
    assert_eq!(waiting.len(), 1, "{v}");
    assert_eq!(waiting[0]["source"], "remotive");
    let msg = waiting[0]["error"].as_str().unwrap();
    assert!(msg.contains("rate limit") && msg.contains("try again in"), "{msg}");
}

/// The production pipeline for a saved search: the enabled feeds behind [`Polite`] with its
/// limits on, and each portal's last fetch recorded.
struct LimitedRunner {
    sources: Polite,
    store: resume::store::SharedStore,
    sel: Selection,
}
impl resume::scheduler::Runner for LimitedRunner {
    fn search(&self, query: &Query, skip: &HashSet<String>) -> anyhow::Result<resume::jobsearch::SearchResult> {
        let prefs = Preferences::default();
        let r = search_selected(query, &self.sources, &ep(), &[], &lex(), &profile_text(), &prefs, &Scorer::in_use(&prefs, None), skip, &self.sel);
        self.store.with(|db| portals::record_status(db, &r, 5_000_000))?;
        Ok(r)
    }
}

#[tokio::test]
async fn scheduled_saved_searches_over_the_apps_rate_limit_do_not_back_off_a_portal() {
    use resume::scheduler::clock::{FakeClock, DAY_MS, HOUR_MS};
    use resume::store::scheduler::{NewSavedSearch, SavedQuery};
    let t0 = 20_400 * DAY_MS + HOUR_MS;
    let store = resume::store::SharedStore::in_memory().unwrap();
    let clock = Arc::new(FakeClock::new(t0));
    let runner = Arc::new(LimitedRunner { sources: limited(), store: store.clone(), sel: sel(&[Feed::Remotive, Feed::Himalayas]) });
    let sched = resume::scheduler::Scheduler::new(store.clone(), clock, runner, Arc::new(tokio::sync::Semaphore::new(1)));
    // Seven due searches with different queries: past Remotive's 2 and Himalayas' 6 a minute.
    let ids: Vec<i64> = (0..7)
        .map(|i| {
            let s = NewSavedSearch { query: SavedQuery { q: format!("rust {i}"), location: None, remote_only: false }, interval_hours: 24, min_score: 60, enabled: true };
            store.with(|db| db.scheduler().create(&s, t0)).unwrap()
        })
        .collect();
    assert_eq!(sched.tick().await.ran.len(), 7);
    for id in &ids {
        let backoffs = store.with(|db| db.scheduler().backoffs(*id)).unwrap();
        assert!(backoffs.is_empty(), "saved search {id} backed off for the app's own limit: {backoffs:?}");
        let run = store.with(|db| db.scheduler().runs_of(*id, 10)).unwrap().remove(0);
        assert!(run.detail.errors.is_empty(), "{:?}", run.detail.errors);
    }
    // The third run did not ask Remotive and says so; the seventh did not ask Himalayas.
    let third = store.with(|db| db.scheduler().runs_of(ids[2], 10)).unwrap().remove(0);
    assert!(third.detail.skipped.contains(&"remotive".to_string()), "{:?}", third.detail.skipped);
    let seventh = store.with(|db| db.scheduler().runs_of(ids[6], 10)).unwrap().remove(0);
    assert!(seventh.detail.skipped.contains(&"himalayas".to_string()), "{:?}", seventh.detail.skipped);
    // Settings keeps each portal's last real fetch.
    let st = store.with(portals::statuses).unwrap();
    assert!(st["remotive"].ok && st["himalayas"].ok, "{st:?}");
}

// ---------------------------------------------------------------- feed size cap (fix-job-search-visa)

/// Serves `n` responses of `size` bytes of JSON-ish padding.
fn big_server(n: usize, size: usize) -> u16 {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        let body = format!("{{\"data\":[],\"pad\":\"{}\"}}", "x".repeat(size));
        for stream in listener.incoming().take(n) {
            let mut s = stream.unwrap();
            let mut buf = [0u8; 4096];
            let _ = s.read(&mut buf);
            let head = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
            let _ = s.write_all(head.as_bytes());
            let _ = s.write_all(body.as_bytes());
        }
    });
    port
}

#[test]
fn arbeitnow_feeds_may_exceed_four_mb_and_others_may_not() {
    let port = big_server(3, 5 * 1024 * 1024);
    let http = resume::fetch::HttpSources { allow_private: true, use_browser: false };
    let url = format!("http://127.0.0.1:{port}/arbeitnow.json");
    let body = http.feed("arbeitnow", &url).expect("Arbeitnow's page is read");
    assert!(body.len() > 5 * 1024 * 1024);
    let err = http.feed("remoteok", &url).unwrap_err().to_string();
    assert!(err.contains("page larger than 4 MB"), "{err}");
    let err = http.get(&url).unwrap_err().to_string();
    assert!(err.contains("page larger than 4 MB"), "{err}");
    // The hard cap stays.
    assert_eq!(resume::fetch::feed_max_bytes("arbeitnow"), 16 * 1024 * 1024);
    assert_eq!(resume::fetch::feed_max_bytes("remoteok"), 4 * 1024 * 1024);
}

#[test]
fn a_feed_above_its_hard_cap_is_refused() {
    let port = big_server(1, 17 * 1024 * 1024);
    let http = resume::fetch::HttpSources { allow_private: true, use_browser: false };
    let err = http.feed("arbeitnow", &format!("http://127.0.0.1:{port}/arbeitnow.json")).unwrap_err().to_string();
    assert!(err.contains("page larger than 16 MB"), "{err}");
}
