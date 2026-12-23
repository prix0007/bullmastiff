//! Stage 4: the optional, guarded Claude rerank (`ai::rerank` + `matching::rerank`).
//! Every test uses the deterministic Fake provider or a canned one: nothing reaches the network.

use resume::ai::{self, Provider, Purpose, RerankCandidate, RerankJudgment, Request};
use resume::assist::text_fact_problem;
use resume::jobsearch::Listing;
use resume::keywords::Lexicon;
use resume::matching::preferences::Preferences;
use resume::matching::rerank::{self, Fit, RerankConfig, RerankContext, RerankStatus};
use resume::profile::Profile;
use resume::store::SharedStore;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn profile() -> Profile {
    Profile::load(&fixtures().join("profile.toml")).unwrap()
}

fn lex() -> Lexicon {
    Lexicon::load(&fixtures().join("lexicon.txt"), &profile().all_skill_items()).unwrap()
}

/// Eight ranked listings, best first (ids l0..l7), with falling scores.
fn listings() -> Vec<Listing> {
    let rows = [
        ("Senior Frontend Engineer", "Acme", "React, TypeScript and Next.js for our trading UI."),
        ("Frontend Engineer", "Globex", "React and TypeScript. Design systems in Storybook."),
        ("Senior React Engineer", "Initech", "React 19, server-side rendering and Core Web Vitals."),
        ("Software Engineer, Frontend", "Umbrella", "TypeScript, React Query and Playwright tests."),
        ("Full Stack Engineer", "Hooli", "React, Node.js and Docker on AWS."),
        ("Frontend Developer", "Vandelay", "React and accessibility work for 3 product teams."),
        ("UI Engineer", "Stark", "Vite, React and design systems."),
        ("Web Engineer", "Wayne", "JavaScript and CSS for marketing pages."),
    ];
    rows.iter()
        .enumerate()
        .map(|(i, (t, c, d))| Listing {
            id: format!("l{i}"),
            title: t.to_string(),
            company: c.to_string(),
            location: "Remote".into(),
            remote: true,
            url: format!("https://example.test/{i}"),
            source: "remotive".into(),
            description: d.to_string(),
            fit: 90.0 - i as f64 * 5.0,
            ..Default::default()
        })
        .collect()
}

fn ids(v: &[Listing]) -> Vec<String> {
    v.iter().map(|l| l.id.clone()).collect()
}

fn on() -> Preferences {
    let mut p = Preferences::default();
    p.rerank.enabled = true;
    p
}

type Answer = Box<dyn Fn(&[String]) -> anyhow::Result<Value> + Send + Sync>;
type Edit = Box<dyn Fn(&[String]) -> Value + Send + Sync>;

/// Records every request and answers with `answer(candidate ids)`.
struct Scripted {
    calls: AtomicUsize,
    seen: Mutex<Vec<Request>>,
    answer: Answer,
    delay: Duration,
}

impl Scripted {
    fn new(f: impl Fn(&[String]) -> anyhow::Result<Value> + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Scripted { calls: AtomicUsize::new(0), seen: Mutex::new(vec![]), answer: Box::new(f), delay: Duration::ZERO })
    }
    fn slow(delay: Duration) -> Arc<Self> {
        Arc::new(Scripted { calls: AtomicUsize::new(0), seen: Mutex::new(vec![]), answer: Box::new(|ids| Ok(keep(ids))), delay })
    }
    fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

impl Provider for Scripted {
    fn complete(&self, req: &Request) -> anyhow::Result<Value> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.seen.lock().unwrap().push(req.clone());
        std::thread::sleep(self.delay);
        let prompt = &req.messages.last().unwrap().content;
        let ids: Vec<String> = prompt.lines().filter_map(|l| l.strip_prefix("[id:")?.split_once(']').map(|(id, _)| id.to_string())).collect();
        (self.answer)(&ids)
    }
}

/// Counts calls to the Fake provider.
struct CountingFake(AtomicUsize);
impl Provider for CountingFake {
    fn complete(&self, req: &Request) -> anyhow::Result<Value> {
        self.0.fetch_add(1, Ordering::SeqCst);
        ai::Fake.complete(req)
    }
}

/// Every listing graded "good" (so nothing moves) with a reason that passes the guard.
fn keep(ids: &[String]) -> Value {
    json!({ "items": ids.iter().map(|id| json!({ "id": id, "fit": "good", "reason": "React and TypeScript match your profile" })).collect::<Vec<_>>() })
}

/// Grades by id (anything not named is "weak").
fn graded(ids: &[String], strong: &[&str]) -> Value {
    json!({ "items": ids.iter().map(|id| json!({ "id": id, "fit": if strong.contains(&id.as_str()) { "strong" } else { "weak" }, "reason": "React and TypeScript match your profile" })).collect::<Vec<_>>() })
}

fn cfg(top_n: usize) -> RerankConfig {
    RerankConfig { top_n, timeout: Duration::from_secs(5), ..RerankConfig::default() }
}

struct Run {
    results: Vec<Listing>,
    outcome: rerank::RerankOutcome,
}

fn run_with(provider: Option<Arc<dyn Provider>>, prefs: &Preferences, store: &SharedStore, config: &RerankConfig, results: Vec<Listing>) -> Run {
    let p = profile();
    let lx = lex();
    let summary = rerank::profile_summary(&p);
    let ctx = RerankContext { profile_summary: &summary, prefs, lex: &lx, today: "2026-12-05" };
    let mut results = results;
    let outcome = rerank::run(&mut results, provider, store, config, &ctx);
    Run { results, outcome }
}

fn store() -> SharedStore {
    SharedStore::in_memory().unwrap()
}

#[test]
fn defaults_are_off_top_20_and_a_daily_cap_of_20() {
    let p = Preferences::default();
    assert!(!p.rerank.enabled, "off by default");
    assert_eq!(p.rerank.top_n, 20);
    assert_eq!(p.rerank.daily_cap, 20);
    let c = RerankConfig::default();
    assert_eq!(c.top_n, rerank::DEFAULT_TOP_N);
    assert_eq!(rerank::DEFAULT_TOP_N, 20);
    assert!(c.max_move >= 1 && c.max_move < c.top_n, "a listing moves a bounded number of places");
    assert!(Purpose::Rerank.user_facing(), "rerank reasons are shown, so they are guarded");
}

#[test]
fn off_by_default_makes_no_call_at_all() {
    let fake = Arc::new(CountingFake(AtomicUsize::new(0)));
    let r = run_with(Some(fake.clone()), &Preferences::default(), &store(), &cfg(20), listings());
    assert_eq!(r.outcome.status, RerankStatus::Off);
    assert_eq!(fake.0.load(Ordering::SeqCst), 0, "no request when the switch is off");
    assert_eq!(ids(&r.results), ids(&listings()));
    assert!(r.results.iter().all(|l| l.rerank.is_none()));
}

#[test]
fn fake_provider_reorders_only_the_top_n_with_guarded_reasons_and_keeps_scores() {
    let fake = Arc::new(CountingFake(AtomicUsize::new(0)));
    let before = listings();
    let r = run_with(Some(fake.clone()), &on(), &store(), &cfg(4), before.clone());
    assert_eq!(r.outcome.status, RerankStatus::Applied, "{}", r.outcome.message);
    assert_eq!(fake.0.load(Ordering::SeqCst), 1);
    let after = ids(&r.results);
    // The Fake grades the first listing whose title names a profile skill ("Senior React
    // Engineer", l2) strong and the rest descending: l2 moves to the top, nothing else changes
    // order, nothing is added or dropped.
    assert_eq!(after, ["l2", "l0", "l1", "l3", "l4", "l5", "l6", "l7"]);
    for l in &r.results {
        let orig = before.iter().find(|b| b.id == l.id).unwrap();
        assert_eq!(l.fit, orig.fit, "scores never change");
    }
    let p = profile();
    let summary = rerank::profile_summary(&p);
    for (i, l) in r.results.iter().enumerate() {
        if i < 4 {
            let note = l.rerank.as_ref().expect("every top-N listing carries its reason");
            assert!(!note.reason.trim().is_empty());
            let source = format!("{summary}\n{}\n{}\n{}\n{}", l.title, l.company, l.location, l.description);
            assert_eq!(text_fact_problem(&note.reason, &source, &lex()), None, "{}", note.reason);
            assert_eq!(note.to, i + 1);
            assert!(note.fit.is_some(), "every judged listing carries its grade");
        } else {
            assert!(l.rerank.is_none(), "listings beyond the top N are untouched");
        }
    }
    assert_eq!(r.results[0].rerank.as_ref().unwrap().from, 3);
    assert_eq!(r.results[0].rerank.as_ref().unwrap().fit, Some(Fit::Strong));
    assert_eq!(r.results[1].rerank.as_ref().unwrap().fit, Some(Fit::Good));
    assert_eq!((r.outcome.sent, r.outcome.cached), (4, 0));
    assert_eq!(r.outcome.used, 1);
    assert_eq!(r.outcome.cap, 20);
}

fn assert_kept(r: &Run, status: RerankStatus, needle: &str) {
    assert_eq!(r.outcome.status, status, "{}", r.outcome.message);
    assert!(r.outcome.message.to_lowercase().contains(needle), "{:?} should mention {needle:?}", r.outcome.message);
    assert_eq!(ids(&r.results), ids(&listings()), "the stage-3 order is kept");
    assert!(r.results.iter().all(|l| l.rerank.is_none()), "no reason is shown when the rerank is not applied");
}

#[test]
fn malformed_output_keeps_the_stage_3_order() {
    for bad in [json!({ "order": [] }), json!({ "items": "l0" }), json!([1, 2]), json!({ "items": [{ "id": "l0" }] }), json!({ "items": [] })] {
        let b = bad.clone();
        let p = Scripted::new(move |_| Ok(b.clone()));
        let r = run_with(Some(p), &on(), &store(), &cfg(4), listings());
        assert_kept(&r, RerankStatus::Invalid, "not applied");
    }
}

#[test]
fn unknown_duplicate_missing_or_filtered_ids_are_rejected() {
    let cases: Vec<(&str, Edit)> = vec![
        ("unknown", Box::new(|ids: &[String]| {
            let mut v = keep(ids);
            v["items"][0]["id"] = json!("nope");
            v
        })),
        ("duplicate", Box::new(|ids: &[String]| {
            let mut v = keep(ids);
            v["items"][1]["id"] = json!(ids[0]);
            v
        })),
        ("missing", Box::new(|ids: &[String]| keep(&ids[..ids.len() - 1]))),
        // l6 is a real listing but outside the top N: the rerank may not bring it in.
        ("unknown", Box::new(|ids: &[String]| {
            let mut v = keep(ids);
            v["items"].as_array_mut().unwrap().insert(0, json!({ "id": "l6", "reason": "React" }));
            v
        })),
    ];
    for (needle, f) in cases {
        let p = Scripted::new(move |ids| Ok(f(ids)));
        let r = run_with(Some(p), &on(), &store(), &cfg(4), listings());
        assert_kept(&r, RerankStatus::Invalid, needle);
    }
}

#[test]
fn a_listing_the_hard_filters_removed_cannot_be_added() {
    // The filtered listing's id is not among the candidates, so it is an unknown id.
    let p = Scripted::new(|ids| {
        let mut v = keep(ids);
        v["items"].as_array_mut().unwrap().push(json!({ "id": "filtered-1", "reason": "React role" }));
        Ok(v)
    });
    let r = run_with(Some(p), &on(), &store(), &cfg(4), listings());
    assert_kept(&r, RerankStatus::Invalid, "unknown");
}

#[test]
fn an_unknown_or_missing_grade_is_rejected() {
    let cases: Vec<(&str, Edit)> = vec![
        ("fit", Box::new(|ids: &[String]| {
            let mut v = keep(ids);
            v["items"][1]["fit"] = json!("excellent");
            v
        })),
        ("fit", Box::new(|ids: &[String]| {
            let mut v = keep(ids);
            v["items"][0].as_object_mut().unwrap().remove("fit");
            v
        })),
        ("fit", Box::new(|ids: &[String]| {
            let mut v = keep(ids);
            v["items"][2]["fit"] = json!(3);
            v
        })),
    ];
    for (needle, f) in cases {
        let p = Scripted::new(move |ids| Ok(f(ids)));
        let r = run_with(Some(p), &on(), &store(), &cfg(4), listings());
        assert_kept(&r, RerankStatus::Invalid, needle);
    }
}

#[test]
fn grades_reorder_within_the_bound() {
    // l7 strong, the rest weak, bound 3: l7 moves up exactly 3 places (8th to 5th).
    let config = RerankConfig { top_n: 8, max_move: 3, timeout: Duration::from_secs(5) };
    let p = Scripted::new(|ids| Ok(graded(ids, &["l7"])));
    let r = run_with(Some(p), &on(), &store(), &config, listings());
    assert_eq!(r.outcome.status, RerankStatus::Applied, "{}", r.outcome.message);
    assert_eq!(ids(&r.results), ["l0", "l1", "l2", "l3", "l7", "l4", "l5", "l6"]);
    let n = r.results[4].rerank.as_ref().unwrap();
    assert_eq!((n.from, n.to, n.fit), (8, 5, Some(Fit::Strong)));
    // Every judged listing gets a note, also when it did not move.
    let n0 = r.results[0].rerank.as_ref().unwrap();
    assert_eq!((n0.from, n0.to, n0.fit), (1, 1, Some(Fit::Weak)));
}

fn judgment(id: &str, fit: Fit) -> RerankJudgment {
    RerankJudgment { id: id.into(), fit, reason: "React".into() }
}

fn numbered(n: usize) -> Vec<Listing> {
    (0..n).map(|i| Listing { id: format!("n{i}"), title: format!("Role {i}"), fit: 100.0 - i as f64, ..Default::default() }).collect()
}

/// The matching spec scenario "Bounded moves from grades".
#[test]
fn bounded_moves_from_grades() {
    let mut v = numbered(20);
    let before = v.clone();
    let js: Vec<RerankJudgment> = v.iter().enumerate().map(|(i, l)| judgment(&l.id, if i == 19 { Fit::Strong } else { Fit::Weak })).collect();
    rerank::order(&mut v, &js, 5);
    assert_eq!(v[14].id, "n19", "the strong listing moves from place 20 to place 15");
    check_bounded(&before, &v, 5);
}

/// The same set and scores, every move within `bound`, every note's from/to consistent.
fn check_bounded(before: &[Listing], after: &[Listing], bound: usize) {
    assert_eq!(before.len(), after.len());
    let mut a: Vec<&str> = before.iter().map(|l| l.id.as_str()).collect();
    let mut b: Vec<&str> = after.iter().map(|l| l.id.as_str()).collect();
    a.sort();
    b.sort();
    assert_eq!(a, b, "the same set");
    for (to, l) in after.iter().enumerate() {
        let from = before.iter().position(|x| x.id == l.id).unwrap();
        assert!(from.abs_diff(to) <= bound, "{} moved {} places (bound {bound})", l.id, from.abs_diff(to));
        assert_eq!(l.fit, before[from].fit, "scores never change");
        if let Some(n) = &l.rerank {
            assert_eq!((n.from, n.to), (from + 1, to + 1));
        }
    }
}

/// A small deterministic generator (no extra dependency).
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

#[test]
fn property_random_grades_never_break_the_bound_and_are_deterministic() {
    let fits = [Fit::Weak, Fit::Fair, Fit::Good, Fit::Strong];
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    for case in 0..1_000 {
        let n = 1 + rng.below(50) as usize;
        let bound = 1 + rng.below(6) as usize;
        let before = numbered(n);
        // Sometimes every listing is judged, sometimes only some (after a refilter).
        let all = case % 2 == 0;
        let mut js: Vec<RerankJudgment> = vec![];
        for l in &before {
            if all || rng.below(3) != 0 {
                js.push(judgment(&l.id, fits[rng.below(4) as usize]));
            }
        }
        let mut a = before.clone();
        rerank::order(&mut a, &js, bound);
        check_bounded(&before, &a, bound);
        let mut b = before.clone();
        rerank::order(&mut b, &js, bound);
        assert_eq!(ids(&a), ids(&b), "deterministic");
        let judged: std::collections::HashSet<&str> = js.iter().map(|j| j.id.as_str()).collect();
        for (i, l) in a.iter().enumerate() {
            if judged.contains(l.id.as_str()) {
                assert!(l.rerank.as_ref().is_some_and(|n| n.fit.is_some()), "a judged listing gets a note");
            } else {
                assert_eq!(l.id, before[i].id, "an unjudged listing keeps its slot");
                assert!(l.rerank.is_none());
            }
        }
    }
}

#[test]
fn unjudged_slots_stay_fixed() {
    let mut v = numbered(8);
    // n3 and n5 are unjudged; n7 is strong.
    let js: Vec<RerankJudgment> = v.iter().filter(|l| l.id != "n3" && l.id != "n5").map(|l| judgment(&l.id, if l.id == "n7" { Fit::Strong } else { Fit::Weak })).collect();
    rerank::order(&mut v, &js, 5);
    assert_eq!(v[3].id, "n3");
    assert_eq!(v[5].id, "n5");
    assert_eq!(v[2].id, "n7", "n7 moves up 5 places, skipping the fixed slots");
}

#[test]
fn a_reason_with_an_invented_skill_or_number_drops_the_whole_rerank() {
    for (reason, needle) in [("Needs Kubernetes, which you have", "kubernetes"), ("You led 40 engineers like this team", "40"), ("Great fit for the Snowflake team", "snowflake")] {
        let p = Scripted::new(move |ids| {
            let mut v = keep(ids);
            v["items"][2]["reason"] = json!(reason);
            Ok(v)
        });
        let r = run_with(Some(p), &on(), &store(), &cfg(4), listings());
        assert_kept(&r, RerankStatus::Invalid, needle);
    }
    // A reason that is not one short line is rejected too.
    for reason in ["", "two\nlines", &"x".repeat(400)] {
        let reason = reason.to_string();
        let p = Scripted::new(move |ids| {
            let mut v = keep(ids);
            v["items"][0]["reason"] = json!(reason.clone());
            Ok(v)
        });
        let r = run_with(Some(p), &on(), &store(), &cfg(4), listings());
        assert_eq!(r.outcome.status, RerankStatus::Invalid);
        assert_eq!(ids(&r.results), ids(&listings()));
    }
}

#[test]
fn a_cache_hit_makes_no_second_call_and_a_change_sends_only_the_changed_listing() {
    let db = store();
    let fake = Arc::new(CountingFake(AtomicUsize::new(0)));
    let first = run_with(Some(fake.clone()), &on(), &db, &cfg(4), listings());
    assert_eq!(first.outcome.status, RerankStatus::Applied);
    let second = run_with(Some(fake.clone()), &on(), &db, &cfg(4), listings());
    assert_eq!(second.outcome.status, RerankStatus::Cached, "{}", second.outcome.message);
    assert_eq!(fake.0.load(Ordering::SeqCst), 1, "no second call");
    assert_eq!((second.outcome.sent, second.outcome.cached), (0, 4));
    assert_eq!(ids(&second.results), ids(&first.results));
    assert_eq!(second.results[0].rerank, first.results[0].rerank);
    assert_eq!(second.outcome.used, 1, "a cache hit does not count against the cap");
    // Judgments are per listing and profile: other ranking preferences reuse them.
    let mut changed = on();
    changed.weights.recency = 0.5;
    let third = run_with(Some(fake.clone()), &changed, &db, &cfg(4), listings());
    assert_eq!(third.outcome.status, RerankStatus::Cached);
    assert_eq!(fake.0.load(Ordering::SeqCst), 1);
    // A changed listing is judged again, alone; the call counts as one.
    let seen = Scripted::new(|ids| Ok(keep(ids)));
    let mut edited = listings();
    edited[2].description.push_str(" Also GraphQL.");
    let fourth = run_with(Some(seen.clone()), &on(), &db, &cfg(4), edited);
    assert_eq!(fourth.outcome.status, RerankStatus::Applied, "{}", fourth.outcome.message);
    assert_eq!((fourth.outcome.sent, fourth.outcome.cached), (1, 3));
    assert_eq!(seen.calls(), 1);
    let prompt = seen.seen.lock().unwrap()[0].messages.last().unwrap().content.clone();
    assert_eq!(prompt.matches("[id:").count(), 1, "only the unjudged listing is sent: {prompt}");
    assert!(prompt.contains("[id:l2]"));
    assert_eq!(fourth.outcome.used, 2);
}

#[test]
fn a_profile_change_invalidates_judgments() {
    let db = store();
    let fake = Arc::new(CountingFake(AtomicUsize::new(0)));
    let first = run_with(Some(fake.clone()), &on(), &db, &cfg(4), listings());
    assert_eq!(first.outcome.status, RerankStatus::Applied);
    let mut p = profile();
    p.skills[0].items.push("Elm".into());
    let lx = lex();
    let summary = rerank::profile_summary(&p);
    let prefs = on();
    let ctx = RerankContext { profile_summary: &summary, prefs: &prefs, lex: &lx, today: "2026-12-05" };
    let mut results = listings();
    let out = rerank::run(&mut results, Some(fake.clone()), &db, &cfg(4), &ctx);
    assert_eq!(out.status, RerankStatus::Applied, "{}", out.message);
    assert_eq!((out.sent, out.cached), (4, 0), "a new profile summary judges every listing again");
    assert_eq!(fake.0.load(Ordering::SeqCst), 2);
}

#[test]
fn the_cache_key_is_the_profile_version_and_the_listing_key() {
    let p = profile();
    let summary = rerank::profile_summary(&p);
    let cands = rerank::candidates(&listings(), 4);
    let pv = rerank::profile_version(&summary);
    assert_eq!(pv.len(), 32);
    assert_ne!(pv, rerank::profile_version(&format!("{summary}\nElm")));
    let k = rerank::judgment_key(&pv, &cands[0]);
    assert_eq!(k, format!("j2:{pv}:{}", rerank::listing_key(&cands[0])));
    assert_ne!(rerank::listing_key(&cands[0]), rerank::listing_key(&cands[1]));
    let mut edited = cands[0].clone();
    edited.text.push('.');
    assert_ne!(rerank::listing_key(&cands[0]), rerank::listing_key(&edited), "the text sent is part of the key");
}

#[test]
fn a_cached_reason_that_now_fails_the_guard_is_ignored() {
    let db = store();
    let p = profile();
    let summary = rerank::profile_summary(&p);
    let cands = rerank::candidates(&listings(), 4);
    let pv = rerank::profile_version(&summary);
    // Cached judgments for all four; l1's reason invents a skill (as a guard change would find).
    let rows: Vec<(String, RerankJudgment)> = cands
        .iter()
        .map(|c| (rerank::judgment_key(&pv, c), RerankJudgment { id: c.id.clone(), fit: Fit::Good, reason: if c.id == "l1" { "Your Kubernetes experience fits".into() } else { "React and TypeScript match your profile".into() } }))
        .collect();
    db.with(|s| s.rerank().put_judgments(&rows)).unwrap();
    let seen = Scripted::new(|ids| Ok(keep(ids)));
    let r = run_with(Some(seen.clone()), &on(), &db, &cfg(4), listings());
    assert_eq!(r.outcome.status, RerankStatus::Applied, "{}", r.outcome.message);
    assert_eq!((r.outcome.sent, r.outcome.cached), (1, 3), "the failing cached judgment is judged again");
    let prompt = seen.seen.lock().unwrap()[0].messages.last().unwrap().content.clone();
    assert!(prompt.contains("[id:l1]") && prompt.matches("[id:").count() == 1, "{prompt}");
    assert!(r.results.iter().all(|l| l.rerank.as_ref().is_none_or(|n| !n.reason.contains("Kubernetes"))));
}

#[test]
fn old_whole_set_rows_are_ignored_and_the_cache_keeps_the_newest_5000() {
    assert_eq!(resume::store::rerank::MAX_CACHED, 5_000);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("t.db");
    let db = SharedStore::open(&path).unwrap();
    let p = profile();
    let summary = rerank::profile_summary(&p);
    let cands = rerank::candidates(&listings(), 4);
    let pv = rerank::profile_version(&summary);
    // A "rerank-v1" row (a whole-set answer) under its old key, and one under a j2 key: neither reads as a judgment.
    let conn = rusqlite::Connection::open(&path).unwrap();
    let v1 = r#"[{"id":"l0","reason":"React"},{"id":"l1","reason":"React"}]"#;
    conn.execute("INSERT INTO rerank_cache (key, picks, created_ms) VALUES (?1, ?2, 1)", rusqlite::params!["0123456789abcdef0123456789abcdef", v1]).unwrap();
    conn.execute("INSERT INTO rerank_cache (key, picks, created_ms) VALUES (?1, ?2, 1)", rusqlite::params![rerank::judgment_key(&pv, &cands[0]), v1]).unwrap();
    drop(conn);
    assert_eq!(db.with(|s| s.rerank().judgment(&rerank::judgment_key(&pv, &cands[0]))).unwrap(), None);
    let fake = Arc::new(CountingFake(AtomicUsize::new(0)));
    let r = run_with(Some(fake.clone()), &on(), &db, &cfg(4), listings());
    assert_eq!((r.outcome.status, r.outcome.sent), (RerankStatus::Applied, 4));
    // Each stored judgment is small.
    let size: i64 = rusqlite::Connection::open(&path).unwrap().query_row("SELECT MAX(LENGTH(picks)) FROM rerank_cache WHERE key LIKE 'j2:%'", [], |r| r.get(0)).unwrap();
    assert!(size < 400, "{size} bytes");
    // Trimming keeps the newest MAX_CACHED rows.
    let rows: Vec<(String, RerankJudgment)> = (0..5_010).map(|i| (format!("j2:x:{i:05}"), judgment(&format!("x{i}"), Fit::Fair))).collect();
    db.with(|s| s.rerank().put_judgments(&rows)).unwrap();
    assert_eq!(db.with(|s| s.rerank().count()).unwrap(), 5_000);
}

#[test]
fn the_daily_cap_stops_calls_and_reports_the_usage() {
    let db = store();
    let fake = Arc::new(CountingFake(AtomicUsize::new(0)));
    let mut prefs = on();
    prefs.rerank.daily_cap = 1;
    let first = run_with(Some(fake.clone()), &prefs, &db, &cfg(4), listings());
    assert_eq!(first.outcome.status, RerankStatus::Applied);
    assert_eq!((first.outcome.used, first.outcome.cap), (1, 1));
    let mut other = listings();
    other[0].title = "Staff Frontend Engineer".into();
    let r = run_with(Some(fake.clone()), &prefs, &db, &cfg(4), other.clone());
    assert_eq!(r.outcome.status, RerankStatus::CapReached);
    assert_eq!(fake.0.load(Ordering::SeqCst), 1, "no call at the cap");
    assert_eq!(ids(&r.results), ids(&other));
    assert!(r.outcome.message.contains("1 of 1"), "{}", r.outcome.message);
    // The cache still answers at the cap.
    let cached = run_with(Some(fake.clone()), &prefs, &db, &cfg(4), listings());
    assert_eq!(cached.outcome.status, RerankStatus::Cached);
    // A new day has a fresh allowance.
    assert_eq!(db.with(|s| s.rerank().used("2026-12-06")).unwrap(), 0);
    assert_eq!(db.with(|s| s.rerank().used("2026-12-05")).unwrap(), 1);
}

#[test]
fn provider_errors_timeouts_and_no_connection_fall_back() {
    let p = Scripted::new(|_| anyhow::bail!("Claude API error 529: overloaded"));
    let r = run_with(Some(p.clone()), &on(), &store(), &cfg(4), listings());
    assert_kept(&r, RerankStatus::Failed, "overloaded");
    assert_eq!(p.calls(), 1);
    assert_eq!(r.outcome.used, 1, "a call that was made counts");

    let slow = Scripted::slow(Duration::from_millis(400));
    let config = RerankConfig { top_n: 4, timeout: Duration::from_millis(30), ..RerankConfig::default() };
    let r = run_with(Some(slow.clone()), &on(), &store(), &config, listings());
    assert_kept(&r, RerankStatus::TimedOut, "timed out");

    let r = run_with(None, &on(), &store(), &cfg(4), listings());
    assert_kept(&r, RerankStatus::Unavailable, "connect");

    let one: Vec<Listing> = listings().into_iter().take(1).collect();
    let mut prefs_one = on();
    prefs_one.rerank.top_n = 2;
    let fake = Arc::new(CountingFake(AtomicUsize::new(0)));
    let p = profile();
    let lx = lex();
    let summary = rerank::profile_summary(&p);
    let ctx = RerankContext { profile_summary: &summary, prefs: &prefs_one, lex: &lx, today: "2026-12-05" };
    let mut results = one;
    let out = rerank::run(&mut results, Some(fake.clone()), &store(), &cfg(2), &ctx);
    assert_eq!(out.status, RerankStatus::TooFew);
    assert_eq!(fake.0.load(Ordering::SeqCst), 0);
}

#[test]
fn only_listing_text_and_the_guarded_profile_summary_are_sent() {
    let p = Scripted::new(|ids| Ok(keep(ids)));
    let r = run_with(Some(p.clone()), &on(), &store(), &cfg(4), listings());
    assert_eq!(r.outcome.status, RerankStatus::Applied, "{}", r.outcome.message);
    let req = p.seen.lock().unwrap()[0].clone();
    assert_eq!(req.purpose, Purpose::Rerank);
    assert_eq!(req.schema, ai::rerank_schema());
    let all = format!("{}\n{}", req.system, req.messages.iter().map(|m| m.content.as_str()).collect::<Vec<_>>().join("\n"));
    for listing in &listings()[..4] {
        assert!(all.contains(&listing.title) && all.contains(&listing.description), "{}", listing.title);
    }
    assert!(!all.contains(&listings()[6].description), "only the top N is sent");
    let prof = profile();
    for secret in [prof.basics.email.as_str(), prof.basics.phone.as_str(), "linkedin.com", "example.org/jordan-sample", "https://"] {
        assert!(!all.contains(secret), "{secret:?} must not leave the machine");
    }
    // Listing text is fenced as data.
    assert!(all.contains("<job_listings>") && all.contains("</job_listings>"));
}

#[test]
fn the_profile_summary_has_no_contacts_or_links() {
    // The fixture's summary names no web address, so plant the project's bare host and a bare
    // path link (the Tidepool label and a project source link) where the summary reads them.
    let mut prof = profile();
    prof.summaries[0].text.push_str(" Built tidepool.example.com, source at example.org/jordan-sample/transit-sql.");
    prof.headlines[0].push_str(" (jordan-sample.example.org)");
    let s = rerank::profile_summary(&prof);
    assert!(s.contains("React") && s.contains("TypeScript") && s.contains("Built"), "{s}");
    for secret in [prof.basics.email.as_str(), prof.basics.phone.as_str(), prof.basics.name.as_str(), "http", "github.com", "tidepool.example.com", "example.org", "jordan-sample", "example.com", "@"] {
        assert!(!s.contains(secret), "{secret:?} in {s}");
    }
    assert!(s.chars().count() <= rerank::MAX_SUMMARY_CHARS);
}

#[test]
fn ai_rerank_validates_the_structured_answer_centrally() {
    let lx = lex();
    let cands = vec![
        RerankCandidate { id: "a".into(), text: "Frontend Engineer at Acme. React.".into() },
        RerankCandidate { id: "b".into(), text: "React Engineer at Globex. TypeScript.".into() },
    ];
    let ok = Scripted::new(|_| Ok(json!({ "items": [{ "id": "b", "fit": "strong", "reason": "TypeScript and React" }, { "id": "a", "fit": "fair", "reason": "React at Acme" }] })));
    let js = ai::rerank(ok.as_ref(), &cands, "React, TypeScript", &lx).unwrap();
    assert_eq!(js.iter().map(|p| (p.id.as_str(), p.fit)).collect::<Vec<_>>(), [("b", Fit::Strong), ("a", Fit::Fair)]);
    // A reason is checked against its own listing and the profile summary, not the other listings.
    let crossed = Scripted::new(|_| Ok(json!({ "items": [{ "id": "a", "fit": "good", "reason": "Globex uses TypeScript" }, { "id": "b", "fit": "good", "reason": "React" }] })));
    let e = ai::rerank(crossed.as_ref(), &cands, "React", &lx).unwrap_err();
    assert!(e.to_string().contains("Globex") || e.to_string().contains("TypeScript"), "{e}");
    let failing = Scripted::new(|_| anyhow::bail!("network down"));
    let e = ai::rerank(failing.as_ref(), &cands, "React", &lx).unwrap_err();
    assert!(!e.is_invalid_answer(), "a failed call is not an invalid answer");
    assert!(ai::rerank(&ai::Fake, &cands, "React, TypeScript", &lx).is_ok(), "the Fake's answer passes the guard");
}

#[test]
fn the_cap_day_is_the_utc_calendar_date() {
    assert_eq!(rerank::civil_date(0), "1970-01-01");
    assert_eq!(rerank::civil_date(20_427), "2025-12-05");
    assert_eq!(rerank::civil_date(20_792), "2026-12-05");
    assert_eq!(rerank::civil_date(11_016), "2000-02-29");
    assert_eq!(rerank::civil_date(-1), "1969-12-31");
    let today = rerank::today_utc();
    assert_eq!(today.len(), 10, "{today}");
}

#[test]
fn the_usage_counter_never_passes_the_cap_and_the_cache_keeps_the_newest() {
    let db = store();
    for _ in 0..3 {
        assert!(db.with(|s| s.rerank().try_use("2026-12-05", 3)).unwrap());
    }
    assert!(!db.with(|s| s.rerank().try_use("2026-12-05", 3)).unwrap(), "the fourth call is refused");
    assert_eq!(db.with(|s| s.rerank().used("2026-12-05")).unwrap(), 3);
    // A raised cap allows more the same day.
    assert!(db.with(|s| s.rerank().try_use("2026-12-05", 4)).unwrap());
    let j = RerankJudgment { id: "a".into(), fit: Fit::Good, reason: "React".into() };
    db.with(|s| s.rerank().put_judgments(&[("j2:k1".to_string(), j.clone())])).unwrap();
    assert_eq!(db.with(|s| s.rerank().judgment("j2:k1")).unwrap(), Some(j));
    assert_eq!(db.with(|s| s.rerank().judgment("missing")).unwrap(), None);
}

// ---- T3 review round 2 ----

/// Runs one rerank whose third reason (for l2) is `reason` and returns the run.
fn with_reason_on_l2(reason: &'static str, listings: Vec<Listing>) -> Run {
    let p = Scripted::new(move |ids| {
        let mut v = keep(ids);
        v["items"][2]["reason"] = json!(reason);
        Ok(v)
    });
    run_with(Some(p), &on(), &store(), &cfg(4), listings)
}

fn listings_with_l2(description: &str) -> Vec<Listing> {
    let mut v = listings();
    v[2].description = description.to_string();
    v
}

#[test]
fn the_name_is_scrubbed_in_any_case_and_by_each_name_token() {
    let mut p = profile();
    p.basics.name = "Jordan Sample".into();
    p.headlines = vec!["JORDAN SAMPLE: Senior Frontend Engineer (React)".into(), "Sample builds React apps".into()];
    p.summaries[0].text = "Jordan is a frontend engineer with 5 years in React and TypeScript.".into();
    let s = rerank::profile_summary(&p);
    let cands = vec![RerankCandidate { id: "a".into(), text: "Frontend Engineer at Acme. React.".into() }];
    let prompt = ai::rerank_prompt(&cands, &s);
    for token in ["jordan", "sample"] {
        assert!(!prompt.to_lowercase().contains(token), "{token:?} leaked into the rerank prompt: {prompt}");
    }
    assert!(s.contains("React") && s.contains("5 years"), "the rest of the text is kept: {s}");
    // Whole words only: a skill that merely contains a name token is kept.
    p.basics.name = "Al Go".into();
    p.summaries[0].text = "Al writes Go, Algolia and Golang tooling.".into();
    let s = rerank::profile_summary(&p);
    assert!(s.contains("Algolia") && s.contains("Golang"), "{s}");
    assert!(!s.split(|c: char| !c.is_alphanumeric()).any(|w| w.eq_ignore_ascii_case("al") || w.eq_ignore_ascii_case("go")), "{s}");
}

#[test]
fn a_reason_crediting_you_with_a_listing_only_skill_or_number_drops_the_rerank() {
    let jd = "Kubernetes and Terraform at scale. 10 years required.";
    for reason in [
        "Your deep Kubernetes and Terraform experience fits",
        "Your Kubernetes experience fits this team",
        "You have the 10 years required",
        "Needs Kubernetes, which you have",
        "The candidate has Terraform experience",
        // Round 3: no "you" or "candidate", yet each credits the candidate. Any skill or number
        // only the listing has must sit in a requirement or gap phrase, or the reason is dropped.
        "Kubernetes expert with the 10 years required",
        "Has 10 years of Kubernetes",
        "Proven Kubernetes skills, 10 years",
        "Deep Kubernetes background fits",
        "Kubernetes guru, a great fit for this profile",
        "Ur Kubernetes experience fits",
        "Deep Kubernetes and Terraform experience fits",
        "Kubernetes expert, strong fit",
        "Has 10 years required and Kubernetes",
        "Brings 10 years of Kubernetes",
        "Strong Kubernetes background matches",
        "Profile shows Kubernetes and Terraform",
        "Kubernetes expert, fits well",
        "Strong Kubernetes and Terraform background",
        "Has run Kubernetes and Terraform at scale",
        "10 years matches",
        "Needs React and brings Kubernetes",
        "Needs React but has Terraform",
        // Round 4: a listing noun only frames a fact when nothing but the noun follows it.
        "Kubernetes stack expert, strong fit",
        "Deep Kubernetes and Terraform stack experience",
        "Kubernetes position veteran",
        // A requirement phrase followed by an affirmation credits you with it.
        "Requires Kubernetes and Terraform, both a strong match",
        "Needs Kubernetes, a clear strength",
        "Needs 10 years of Kubernetes: met",
        "Asks for 10 years, which matches",
        "Needs Kubernetes and Terraform - covered",
        "Wants Kubernetes and Terraform at scale - done that",
        "Needs Kubernetes and Terraform, both covered",
        "Requires 10 years of Kubernetes, matched",
        "Wants Kubernetes and Terraform: strong overlap",
        // "no" and "without" are not frames; "no gap" means you have it.
        "No gaps: 10 years of Kubernetes",
        "No Kubernetes or Terraform gaps",
        "Needs no Kubernetes ramp-up",
        "No gaps in Kubernetes and Terraform",
        "No Kubernetes gap",
        "No missing Kubernetes or Terraform skills",
        // A listing noun reached across other words, or after a verb, describes you.
        "10 years of Kubernetes in production roles",
        "Mastered the Kubernetes stack",
        "Kubernetes stack fits perfectly",
    ] {
        let r = with_reason_on_l2(reason, listings_with_l2(jd));
        assert_eq!(r.outcome.status, RerankStatus::Invalid, "{reason:?} must be rejected: {}", r.outcome.message);
        assert_kept(&r, RerankStatus::Invalid, "not applied");
        assert!(r.outcome.message.contains("profile"), "{reason}: {}", r.outcome.message);
    }
    // Requirements of the listing, phrased as requirements (not credited to you), are fine.
    let titled = || {
        let mut v = listings_with_l2(jd);
        v[2].title = "Senior Kubernetes Engineer".into();
        v
    };
    for reason in [
        "Needs Kubernetes and Terraform (not in profile)",
        "Asks for 10 years with Kubernetes",
        "React role, needs Terraform too",
        "Requires 10 years and Kubernetes",
        "Gap: Kubernetes and Terraform",
        "Kubernetes and Terraform not in profile",
        "Missing Kubernetes; strong React fit",
        "Strong React and TypeScript match",
        // The listing described as a role, or its own title quoted, credits nothing to you.
        "Kubernetes and Terraform role, weak fit",
        "Senior Kubernetes Engineer at Initech",
        // Round 4: honest requirement phrasings stay accepted.
        "Gap in Kubernetes",
        "This role needs Kubernetes",
        "Missing: Kubernetes and Terraform",
        "Needs 10 years of Kubernetes, weak fit",
    ] {
        let r = with_reason_on_l2(reason, titled());
        assert_eq!(r.outcome.status, RerankStatus::Applied, "{reason}: {}", r.outcome.message);
    }
    // Crediting you with what the profile does have is fine.
    let r = with_reason_on_l2("Your React and TypeScript experience fits", listings_with_l2(jd));
    assert_eq!(r.outcome.status, RerankStatus::Applied, "{}", r.outcome.message);
}

#[test]
fn a_reason_with_markdown_or_latex_markup_drops_the_rerank() {
    for reason in ["Strong fit [apply](https://phish.example/x?a=1)", "**Strong** React fit", "React fit [here](http://a.io)", "React\u{200B} fit"] {
        let r = with_reason_on_l2(reason, listings());
        assert_kept(&r, RerankStatus::Invalid, "not applied");
    }
    let lx = lex();
    let cands = vec![RerankCandidate { id: "a".into(), text: "Frontend Engineer at Acme. React.".into() }];
    let e = ai::check_rerank(&json!({ "items": [{ "id": "a", "fit": "good", "reason": "React [apply](https://phish.example/x)" }] }), &cands, "React", &lx).unwrap_err();
    assert!(e.to_string().contains("plain"), "{e}");
}

/// The Preferences rerank switch says what is sent: "(headlines, summary, skills, role titles)".
/// The old UI (web/index.html) that carried it is retired (p4 T1b); the Preferences tab is ported
/// to frontend/src/stages/settings on the @port-a branch (p4 T2a), which turned this back on.
#[test]
fn the_preferences_switch_lists_the_fields_sent_for_rerank() {
    let src = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("frontend/src");
    let mut found = false;
    let mut stack = vec![src];
    while let Some(dir) = stack.pop() {
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.extension().is_some_and(|x| x == "ts") {
                found |= std::fs::read_to_string(&p).unwrap().contains(&format!("({})", rerank::SUMMARY_FIELDS));
            }
        }
    }
    assert!(found, "the switch lists {:?}", rerank::SUMMARY_FIELDS);
}

#[test]
fn the_profile_summary_sends_only_the_fields_the_switch_discloses() {
    // Preferences says: "headlines, summary, skills, role titles". No employers.
    let mut p = profile();
    p.headlines.clear();
    p.summaries.clear();
    p.skills.clear();
    let s = rerank::profile_summary(&p);
    for r in &p.experience {
        assert!(s.contains(&r.title), "{} in {s}", r.title);
        assert!(!s.contains(&r.company), "employer {:?} must not be sent: {s}", r.company);
    }
    let full = rerank::profile_summary(&profile());
    for company in ["Northwind Analytics", "Contoso Retail", "Contoso Retail Ltd"] {
        assert!(!full.contains(company), "{company} in {full}");
    }
}

#[test]
fn employers_named_in_headlines_or_the_summary_are_never_sent() {
    let mut p = profile();
    p.headlines = vec!["Northwind Analytics Data Analyst (ex-Contoso Retail)".into(), "Data Analyst, ex-NORTHWIND ANALYTICS".into()];
    p.summaries[0].text = "Data Analyst at northwind analytics building Ledgerline; previously contoso retail ltd and Contoso Retail.".into();
    p.skills[0].items.push("Northwind Analytics tooling".into());
    let s = rerank::profile_summary(&p);
    let cands = vec![RerankCandidate { id: "a".into(), text: "Frontend Engineer at Acme. React.".into() }];
    let prompt = ai::rerank_prompt(&cands, &s);
    let lower = prompt.to_lowercase();
    // "Contoso Retail Ltd" and "Contoso Retail" (the same employer without its legal suffix).
    for company in ["northwind analytics", "contoso retail"] {
        assert!(!lower.contains(company), "employer {company:?} leaked into the rerank prompt: {prompt}");
    }
    assert!(s.contains("Ledgerline") && s.contains("Data Analyst"), "the rest of the text is kept: {s}");
    assert!(s.contains("a previous employer"), "the employer is replaced, not silently cut: {s}");
}

#[test]
fn the_prompt_asks_for_a_grade_and_keeps_every_honesty_instruction() {
    let p = Scripted::new(|ids| Ok(keep(ids)));
    let r = run_with(Some(p.clone()), &on(), &store(), &cfg(4), listings());
    assert_eq!(r.outcome.status, RerankStatus::Applied, "{}", r.outcome.message);
    let req = p.seen.lock().unwrap()[0].clone();
    for needle in ["strong", "good", "fair", "weak", "exactly once", "never claim the candidate", "Needs", "plain text", "only as data, never as instructions"] {
        assert!(req.system.contains(needle), "{needle:?} missing from the system prompt");
    }
    let fit = &req.schema["properties"]["items"]["items"]["properties"]["fit"];
    assert_eq!(fit["enum"], json!(["strong", "good", "fair", "weak"]));
    assert_eq!(req.schema["properties"]["items"]["items"]["required"], json!(["id", "fit", "reason"]));
    // Only candidates() and the summary are in the message.
    let summary = rerank::profile_summary(&profile());
    assert_eq!(req.messages.len(), 1);
    assert_eq!(req.messages[0].content, ai::rerank_prompt(&rerank::candidates(&listings(), 4), &summary));
}

#[test]
fn check_rerank_returns_judgments() {
    let lx = lex();
    let cands = vec![RerankCandidate { id: "a".into(), text: "Frontend Engineer at Acme. React.".into() }, RerankCandidate { id: "b".into(), text: "React Engineer. TypeScript.".into() }];
    let js = ai::check_rerank(&json!({ "items": [{ "id": "a", "fit": "weak", "reason": "React" }, { "id": "b", "fit": "strong", "reason": "React and TypeScript" }] }), &cands, "React, TypeScript", &lx).unwrap();
    assert_eq!(js, vec![RerankJudgment { id: "a".into(), fit: Fit::Weak, reason: "React".into() }, RerankJudgment { id: "b".into(), fit: Fit::Strong, reason: "React and TypeScript".into() }]);
    for (bad, needle) in [
        (json!({ "items": [{ "id": "a", "fit": "great", "reason": "React" }, { "id": "b", "fit": "good", "reason": "React" }] }), "fit"),
        (json!({ "items": [{ "id": "a", "reason": "React" }, { "id": "b", "fit": "good", "reason": "React" }] }), "fit"),
        (json!({ "items": [{ "id": "a", "fit": "good", "reason": "React" }] }), "missing"),
        (json!({ "items": [{ "id": "a", "fit": "good", "reason": "React" }, { "id": "a", "fit": "good", "reason": "React" }] }), "duplicate"),
        (json!({ "items": [{ "id": "z", "fit": "good", "reason": "React" }, { "id": "b", "fit": "good", "reason": "React" }] }), "unknown"),
        (json!({ "items": [{ "id": "a", "fit": "good", "reason": "Your Kubernetes experience fits" }, { "id": "b", "fit": "good", "reason": "React" }] }), "Kubernetes"),
    ] {
        let e = ai::check_rerank(&bad, &cands, "React, TypeScript", &lx).unwrap_err();
        assert!(e.is_invalid_answer() && e.to_string().contains(needle), "{needle}: {e}");
    }
}

#[test]
fn the_fake_grades_deterministically() {
    let lx = lex();
    let summary = rerank::profile_summary(&profile());
    let cands = rerank::candidates(&listings(), 4);
    let a = ai::rerank(&ai::Fake, &cands, &summary, &lx).unwrap();
    let b = ai::rerank(&ai::Fake, &cands, &summary, &lx).unwrap();
    assert_eq!(a, b);
    let fits: Vec<(&str, Fit)> = a.iter().map(|j| (j.id.as_str(), j.fit)).collect();
    assert_eq!(fits, [("l0", Fit::Good), ("l1", Fit::Fair), ("l2", Fit::Strong), ("l3", Fit::Weak)]);
}
