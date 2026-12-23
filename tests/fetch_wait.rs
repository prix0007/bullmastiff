//! wait-for-jd-content: the browser fallback keeps the tab open and re-checks the rendered page
//! until the job description shows up, a stable shell, a human check, or the content budget.
//! A fake browser tab and a fake clock stand in for Brave and time.

use resume::evals::extraction_quality;
use resume::fetch::*;
use resume::keywords::Lexicon;
use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Duration;

fn fx(name: &str) -> String {
    std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/jobs").join(name)).unwrap()
}

fn lex() -> Lexicon {
    Lexicon::load(&PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/lexicon.txt"), &[]).unwrap()
}

/// A client-rendered page before its data arrives.
const SHELL: &str = r#"<!doctype html><html><head><title>Careers</title><script src="/static/js/main.4f2a9c.js"></script></head>
<body><noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div></body></html>"#;

/// A weak page whose text changes every time (a spinner with a counter).
fn changing(n: usize) -> String {
    format!("<html><head><title>Careers</title></head><body><main><p>Loading jobs… {n}</p></main></body></html>")
}

const BOT: &str = r#"<html><head><title>Just a moment...</title></head><body><main><h1>Verify you are human</h1>
<p>Checking your browser before accessing the site.</p></main></body></html>"#;

/// Time that only moves when someone sleeps (plus a fixed cost per snapshot).
#[derive(Default)]
struct FakeClock {
    now: Cell<Duration>,
    sleeps: RefCell<Vec<Duration>>,
}

impl Clock for FakeClock {
    fn now(&self) -> Duration {
        self.now.get()
    }
    fn sleep(&self, d: Duration) {
        self.sleeps.borrow_mut().push(d);
        self.now.set(self.now.get() + d);
    }
}

#[derive(Default)]
struct TabLog {
    opened: Cell<usize>,
    snapshots: Cell<usize>,
    closed: Cell<usize>,
}

/// A browser whose tab returns `pages` in order (the last one repeats).
struct FakeBrowser {
    direct: Option<String>,
    pages: Vec<String>,
    tab: Rc<TabLog>,
    /// Panic on this snapshot (1-based).
    panic_on: Option<usize>,
}

struct FakeTab {
    pages: Vec<String>,
    log: Rc<TabLog>,
    panic_on: Option<usize>,
}

impl BrowserTab for FakeTab {
    fn snapshot(&mut self) -> anyhow::Result<String> {
        let n = self.log.snapshots.get() + 1;
        self.log.snapshots.set(n);
        if self.panic_on == Some(n) {
            panic!("snapshot {n} blew up");
        }
        Ok(self.pages[(n - 1).min(self.pages.len() - 1)].clone())
    }
    fn close(&mut self) {
        self.log.closed.set(self.log.closed.get() + 1);
    }
}

impl Sources for FakeBrowser {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        self.direct.clone().ok_or_else(|| anyhow::anyhow!("HTTP 403 for {url}"))
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        panic!("the waiting fallback opens a tab; it never takes a one-shot snapshot")
    }
    fn open_tab(&self, _: &str) -> anyhow::Result<Box<dyn BrowserTab + '_>> {
        self.tab.opened.set(self.tab.opened.get() + 1);
        Ok(Box::new(FakeTab { pages: self.pages.clone(), log: self.tab.clone(), panic_on: self.panic_on }))
    }
}

fn browser(pages: Vec<String>) -> FakeBrowser {
    FakeBrowser { direct: None, pages, tab: Rc::default(), panic_on: None }
}

fn policy() -> WaitPolicy {
    WaitPolicy { budget: Duration::from_secs(30), first_delay: Duration::from_millis(1500), max_delay: Duration::from_secs(3), stable_snapshots: 3, min_wait: Duration::from_secs(10) }
}

fn run(src: &dyn Sources, clock: &FakeClock) -> (anyhow::Result<JobPosting>, Vec<String>) {
    let l = lex();
    let mut log = vec![];
    let r = fetch_job_with("https://careers.example/jobs/42", src, &|p: &JobPosting| extraction_quality(p, &l), &mut |s| log.push(s), &policy(), clock);
    (r, log)
}

#[test]
fn the_jd_that_renders_after_two_shell_snapshots_is_accepted() {
    let src = browser(vec![SHELL.into(), changing(1), fx("readable.html")]);
    let clock = FakeClock::default();
    let (r, log) = run(&src, &clock);
    let p = r.unwrap_or_else(|e| panic!("{e}\n{log:#?}"));
    assert_eq!(p.strategy, Strategy::Browser);
    assert_eq!(src.tab.snapshots.get(), 3, "{log:#?}");
    assert_eq!(src.tab.opened.get(), 1);
    assert_eq!(src.tab.closed.get(), 1, "the tab is closed once");
    // Backoff: 1.5 s, then ×1.5.
    assert_eq!(*clock.sleeps.borrow(), vec![Duration::from_millis(1500), Duration::from_millis(2250)]);
    // The HUD's step line shows the wait, with the time so far.
    let waits: Vec<&String> = log.iter().filter(|l| l.starts_with("Waiting for the page to finish loading… (")).collect();
    assert_eq!(waits.len(), 2, "{log:#?}");
    assert!(waits[1].ends_with(" s)"), "{}", waits[1]);
    assert!(log.iter().all(|l| !l.trim_start().starts_with("->")), "wait lines must not be hidden detail lines");
}

#[test]
fn a_page_that_never_renders_a_jd_gives_up_after_the_budget() {
    let src = browser((0..100).map(changing).collect());
    let clock = FakeClock::default();
    let (r, log) = run(&src, &clock);
    let err = r.unwrap_err().to_string();
    assert!(err.contains("Could not extract a usable job description") && err.contains("Paste the JD text instead"), "{err}");
    assert!(clock.now() <= Duration::from_secs(30), "stays within the budget: {:?}", clock.now());
    assert!(clock.now() >= Duration::from_secs(25), "uses the budget: {:?}", clock.now());
    assert!(clock.sleeps.borrow().iter().all(|d| *d <= Duration::from_secs(3)));
    assert_eq!(src.tab.closed.get(), 1, "{log:#?}");
}

#[test]
fn a_stable_shell_stops_early() {
    let src = browser(vec![SHELL.into()]);
    let clock = FakeClock::default();
    let (r, log) = run(&src, &clock);
    assert!(r.unwrap_err().to_string().contains("Paste the JD text instead"));
    // Snapshots at 0, 1.5, 3.75, 6.75, 9.75 and 12.75 s: unchanged, but no stop before 10 s (a
    // loading skeleton can sit still for a few seconds).
    assert_eq!(src.tab.snapshots.get(), 6, "{log:#?}");
    assert!(clock.now() < Duration::from_secs(15), "stops well before the 30 s budget: {:?}", clock.now());
    assert!(log.iter().any(|l| l.contains("stopped changing")), "{log:#?}");
    assert_eq!(src.tab.closed.get(), 1);
}

#[test]
fn a_human_check_that_never_clears_is_named_and_not_cut_short() {
    let src = browser(vec![BOT.into()]);
    let clock = FakeClock::default();
    let (r, log) = run(&src, &clock);
    let err = r.unwrap_err().to_string();
    assert_eq!(err, "The site asked for a human check: open it in your browser, then paste the JD.");
    // A stable check page is waited on for the whole budget (it may still clear).
    assert!(src.tab.snapshots.get() > 3, "{log:#?}");
    assert!(clock.now() >= Duration::from_secs(25));
    assert_eq!(src.tab.closed.get(), 1);
}

#[test]
fn a_human_check_that_clears_goes_on_to_the_jd() {
    let src = browser(vec![BOT.into(), BOT.into(), fx("readable.html")]);
    let clock = FakeClock::default();
    let (r, _) = run(&src, &clock);
    assert_eq!(r.unwrap().strategy, Strategy::Browser);
    assert_eq!(src.tab.closed.get(), 1);
}

#[test]
fn the_tab_is_closed_when_a_snapshot_panics() {
    let src = FakeBrowser { panic_on: Some(2), ..browser(vec![SHELL.into(), changing(2)]) };
    let clock = FakeClock::default();
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run(&src, &clock)));
    assert!(res.is_err());
    assert_eq!(src.tab.closed.get(), 1);
}

#[test]
fn bot_checks_and_app_shells_are_recognised() {
    assert!(is_bot_check(BOT));
    assert!(is_bot_check("<html><head><title>Attention Required! | Cloudflare</title></head><body>x</body></html>"));
    assert!(!is_bot_check(&fx("readable.html")));
    // Review: "captcha" alone is not a check (a company or a form's reCAPTCHA notice).
    assert!(!is_bot_check("<html><head><title>Senior Engineer - hCaptcha</title></head><body><main><p>This site is protected by reCAPTCHA.</p></main></body></html>"));
    assert!(looks_like_app_shell(SHELL));
    assert!(looks_like_app_shell(r#"<html><body><div id="__next"></div><script src="/_next/static/chunks/main.js"></script></body></html>"#));
    assert!(!looks_like_app_shell(&fx("readable.html")));
    // The navigation-heavy fixture is itself a shell (an empty #root next to /app.js).
    assert!(looks_like_app_shell(&fx("navheavy.html")));
    assert!(!looks_like_app_shell(&fx("jsonld.html")));
}

#[test]
fn an_app_shell_is_rendered_in_the_browser() {
    let src = FakeBrowser { direct: Some(SHELL.into()), ..browser(vec![fx("readable.html")]) };
    let clock = FakeClock::default();
    let (r, log) = run(&src, &clock);
    assert_eq!(r.unwrap().strategy, Strategy::Browser);
    assert!(log.iter().any(|l| l.contains("app shell")), "{log:#?}");
    assert_eq!(src.tab.closed.get(), 1);
}

#[test]
fn the_wait_policy_defaults_to_30_seconds_and_reads_the_env_clamped() {
    let d = WaitPolicy::default();
    assert_eq!(d.budget, Duration::from_secs(30));
    assert_eq!((d.first_delay, d.max_delay, d.stable_snapshots, d.min_wait), (Duration::from_millis(1500), Duration::from_secs(3), 3, Duration::from_secs(10)));
    assert_eq!(WaitPolicy::with_budget_secs(Some("8")).budget, Duration::from_secs(8));
    assert_eq!(WaitPolicy::with_budget_secs(Some("999")).budget, Duration::from_secs(120));
    assert_eq!(WaitPolicy::with_budget_secs(Some("nope")).budget, Duration::from_secs(30));
    assert_eq!(WaitPolicy::with_budget_secs(None).budget, Duration::from_secs(30));
}

/// Sources that only implement the one-shot `browser` (every older fake) still work: one snapshot.
#[test]
fn a_one_shot_browser_is_judged_once() {
    struct OneShot(Cell<usize>);
    impl Sources for OneShot {
        fn get(&self, url: &str) -> anyhow::Result<String> {
            anyhow::bail!("HTTP 403 for {url}")
        }
        fn browser(&self, _: &str) -> anyhow::Result<String> {
            self.0.set(self.0.get() + 1);
            Ok(SHELL.into())
        }
    }
    let src = OneShot(Cell::new(0));
    let clock = FakeClock::default();
    let (r, _) = run(&src, &clock);
    assert!(r.is_err());
    assert_eq!(src.0.get(), 1);
    assert!(clock.sleeps.borrow().is_empty());
}

/// Review: a page flagged as a check is still judged; a passing posting is accepted.
#[test]
fn a_passing_page_that_mentions_a_check_is_accepted() {
    let page = fx("readable.html").replacen("<title>", "<title>Just a moment - ", 1);
    assert!(is_bot_check(&page));
    let src = browser(vec![page]);
    let clock = FakeClock::default();
    let (r, log) = run(&src, &clock);
    assert_eq!(r.unwrap_or_else(|e| panic!("{e}\n{log:#?}")).strategy, Strategy::Browser);
}
