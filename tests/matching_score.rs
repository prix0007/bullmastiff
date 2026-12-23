//! Stages 2 and 3 of the matching pipeline: the semantic similarity (`matching::semantic`), the 8
//! features (`matching::features`), the weighted score (`matching::score`) and the explanation
//! (`matching::explain`). Pure functions only; no store, no network.

use resume::compose::new_fact_problem;
use resume::jobsearch::{rank, rank_with, Listing};
use resume::keywords::{term_in, JdAnalysis, Lexicon};
use resume::matching::features::{
    company_preference, days_from_iso, extract, location_fit, must_have_coverage, must_haves, recency, seniority_fit, skill_coverage, source_quality,
    title_similarity, Context, Features, ProfileSignals, NEUTRAL,
};
use resume::matching::preferences::{Level, Preferences, Weights};
use resume::matching::score::{combine, score_listings, ScoreError};
use resume::matching::semantic::{cosine, similarities, Tfidf};
use std::collections::HashSet;
use std::path::PathBuf;

fn fixtures() -> (Lexicon, String) {
    let f = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let p = resume::profile::Profile::load(&f.join("profile.toml")).unwrap();
    (Lexicon::load(&f.join("lexicon.txt"), &p.all_skill_items()).unwrap(), p.full_plain_text())
}

fn listing(title: &str, description: &str) -> Listing {
    Listing {
        id: title.to_lowercase().replace(' ', "-"),
        title: title.into(),
        company: "Acme".into(),
        location: "Remote".into(),
        remote: true,
        url: format!("https://example.test/{}", title.len()),
        description: description.into(),
        ..Default::default()
    }
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

fn in_unit(v: f64) -> bool {
    v.is_finite() && (0.0..=1.0).contains(&v)
}

/// Deterministic pseudo-random numbers for the property tests (no extra dependency).
struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        self.0 >> 33
    }
    fn unit(&mut self) -> f64 {
        (self.next() % 10_001) as f64 / 10_000.0
    }
    fn pick<'a>(&mut self, xs: &'a [&'a str]) -> &'a str {
        xs[(self.next() as usize) % xs.len()]
    }
}

// ------------------------------------------------------------------ semantic (stage 2)

#[test]
fn tfidf_cosine_is_deterministic_bounded_and_ranks_related_text_higher() {
    let profile = "Frontend engineer building React and TypeScript web apps with Next.js and server-side rendering.";
    let docs = [
        "Build React and TypeScript interfaces with Next.js.",
        "Java backend services on Spring and Kafka.",
        "",
        "Accountant for payroll and taxes.",
    ];
    let a = similarities(profile, &docs);
    let b = similarities(profile, &docs);
    assert_eq!(a, b, "same input, same output");
    assert_eq!(a.len(), docs.len());
    assert!(a.iter().all(|v| in_unit(*v)), "{a:?}");
    assert!(a[0] > a[1] && a[0] > a[3], "{a:?}");
    assert_eq!(a[2], 0.0, "empty text has no similarity");
    // Identical text is maximally similar; cosine is symmetric.
    let t = Tfidf::fit(&[profile, docs[0]]);
    let (p, d) = (t.vector(profile), t.vector(docs[0]));
    assert!((cosine(&p, &p) - 1.0).abs() < 1e-9);
    assert!(close(cosine(&p, &d), cosine(&d, &p)));
    assert_eq!(cosine(&t.vector(""), &p), 0.0);
}

#[test]
fn semantic_treats_front_end_and_frontend_as_one_word() {
    let a = similarities("Front-end engineer", &["Frontend Engineer", "Back-end Engineer"]);
    assert!(a[0] > 0.99, "{a:?}");
    assert!(a[1] < a[0]);
}

// ------------------------------------------------------------------ profile signals

#[test]
fn profile_signals_read_titles_skills_and_level_from_the_profile() {
    let (lex, text) = fixtures();
    let p = ProfileSignals::new(&text, &lex);
    assert!(p.titles.iter().any(|t| t == "Data Analyst"), "{:?}", p.titles);
    assert!(p.titles.iter().any(|t| t.starts_with("Senior Data Analyst")), "{:?}", p.titles);
    assert!(!p.titles.iter().any(|t| t.starts_with("Languages")), "skill lines are not titles: {:?}", p.titles);
    assert_eq!(p.level, Some(Level::Senior), "the highest level the profile's titles name");
    let react = lex.term_for_exact("React").unwrap();
    assert!(p.skills.contains(&react));
    let k8s = lex.term_for_exact("Kubernetes").unwrap();
    assert!(!p.skills.contains(&k8s), "Kubernetes is not in the profile");
    // An empty profile never panics.
    let e = ProfileSignals::new("", &lex);
    assert!(e.titles.is_empty() && e.skills.is_empty() && e.level.is_none());
}

// ------------------------------------------------------------------ features (stage 3)

#[test]
fn skill_coverage_known_answers() {
    let (lex, text) = fixtures();
    let p = ProfileSignals::new(&text, &lex);
    let jd = |t: &str| JdAnalysis::new(t, &lex);
    // No known skills: neutral, never zero or a panic.
    assert_eq!(skill_coverage(&jd("We sell shoes."), &p.skills), NEUTRAL);
    assert_eq!(skill_coverage(&jd(""), &p.skills), NEUTRAL);
    // All covered: above neutral, and more evidence is more confident.
    let one = skill_coverage(&jd("React"), &p.skills);
    let many = skill_coverage(&jd("React, SQL, Python, dbt, Looker, PostgreSQL, Docker, Airflow"), &p.skills);
    assert!(one > NEUTRAL && one < 0.75, "one keyword is weak evidence: {one}");
    assert!(many > one && many <= 1.0, "{many} vs {one}");
    // Nothing covered: below neutral.
    let none = skill_coverage(&jd("Kubernetes, Swift, PHP, Java"), &p.skills);
    assert!(none < NEUTRAL, "{none}");
    // Known answer: 1 of 1 term covered, weight 1, prior 4 at 0.5 -> (1 + 2) / (1 + 4) = 0.6.
    assert!(close(one, 0.6), "{one}");
}

#[test]
fn must_haves_come_from_the_title_and_requirement_sentences() {
    let (lex, text) = fixtures();
    let p = ProfileSignals::new(&text, &lex);
    let names = |m: &[usize]| m.iter().map(|i| lex.terms[*i].canonical.clone()).collect::<Vec<_>>();
    let m = must_haves("iOS Engineer (Swift)", "We build mobile apps.", &lex);
    assert_eq!(names(&m), vec!["Swift".to_string()]);
    let desc = "We ship a web app.\nRequirements:\n- Strong experience with React and TypeScript\n- Kubernetes in production\nNice to have:\n- GraphQL\n";
    let m = must_haves("Engineer", desc, &lex);
    let n = names(&m);
    assert!(n.contains(&"React".into()) && n.contains(&"TypeScript".into()) && n.contains(&"Kubernetes".into()), "{n:?}");
    assert!(!n.contains(&"GraphQL".into()), "nice-to-haves are not must-haves: {n:?}");
    let m = must_haves("Engineer", "You must know Kubernetes. Go is a plus.", &lex);
    let n = names(&m);
    assert!(n.contains(&"Kubernetes".into()) && !n.contains(&"Go".into()), "{n:?}");
    // Nothing required: no must-haves, and the coverage is neutral.
    let m = must_haves("Engineer", "We are a friendly team.", &lex);
    assert!(m.is_empty());
    assert_eq!(must_have_coverage(&m, &p.skills), NEUTRAL);
    // Known answers.
    let react = lex.term_for_exact("React").unwrap();
    let k8s = lex.term_for_exact("Kubernetes").unwrap();
    assert_eq!(must_have_coverage(&[react], &p.skills), 1.0);
    assert_eq!(must_have_coverage(&[k8s], &p.skills), 0.0);
    assert_eq!(must_have_coverage(&[react, k8s], &p.skills), 0.5);
}

#[test]
fn seniority_fit_known_answers() {
    let none = Preferences::default();
    // From the profile's level when no range is set.
    assert_eq!(seniority_fit("Senior Frontend Engineer", &none, Some(Level::Senior)), 1.0);
    assert!(close(seniority_fit("Staff Frontend Engineer", &none, Some(Level::Senior)), 0.6));
    assert!(close(seniority_fit("Junior Frontend Engineer", &none, Some(Level::Senior)), 0.25));
    assert_eq!(seniority_fit("Frontend Intern", &none, Some(Level::Senior)), 0.0);
    // Missing data is neutral: no level in the title, or no level anywhere.
    assert_eq!(seniority_fit("Frontend Engineer", &none, Some(Level::Senior)), NEUTRAL);
    assert_eq!(seniority_fit("Senior Frontend Engineer", &none, None), NEUTRAL);
    assert_eq!(seniority_fit("", &none, None), NEUTRAL);
    // The preferences' range wins over the profile.
    let p = Preferences { seniority_min: Some(Level::Mid), seniority_max: Some(Level::Senior), ..Default::default() };
    assert_eq!(seniority_fit("Mid-level Engineer", &p, Some(Level::Principal)), 1.0);
    assert_eq!(seniority_fit("Senior Engineer", &p, Some(Level::Principal)), 1.0);
    assert!(close(seniority_fit("Staff Engineer", &p, None), 0.6));
    let open = Preferences { seniority_min: Some(Level::Senior), ..Default::default() };
    assert_eq!(seniority_fit("Principal Engineer", &open, None), 1.0);
    assert!(close(seniority_fit("Mid Engineer", &open, None), 0.6));
}

#[test]
fn title_similarity_known_answers() {
    let titles = vec!["Frontend Engineer".to_string(), "Full Stack Developer".to_string()];
    assert!((title_similarity("Frontend Engineer", &titles) - 1.0).abs() < 1e-9);
    assert!((title_similarity("front-end engineer", &titles) - 1.0).abs() < 1e-9, "spelling variants");
    let close_t = title_similarity("Senior Frontend Engineer", &titles);
    let far = title_similarity("Accountant", &titles);
    assert!(close_t > 0.5 && close_t < 1.0, "{close_t}");
    assert_eq!(far, 0.0);
    // Missing data is neutral.
    assert_eq!(title_similarity("", &titles), NEUTRAL);
    assert_eq!(title_similarity("Frontend Engineer", &[]), NEUTRAL);
}

#[test]
fn location_fit_known_answers() {
    let mut l = listing("Frontend Engineer", "");
    let defaults = Preferences::default();
    let blr = Preferences { locations: vec!["Bengaluru".into()], remote_ok: true, ..Default::default() };
    let onsite_only = Preferences { locations: vec!["Bengaluru".into()], remote_ok: false, ..Default::default() };
    // Remote.
    assert_eq!(location_fit(&l, &defaults), 1.0);
    assert_eq!(location_fit(&l, &blr), 1.0);
    assert_eq!(location_fit(&l, &onsite_only), 0.0);
    // On site in a chosen place (aliases count), elsewhere, or with no places chosen.
    l.remote = false;
    l.location = "Bangalore, India".into();
    assert_eq!(location_fit(&l, &blr), 1.0);
    l.location = "Berlin".into();
    assert_eq!(location_fit(&l, &blr), 0.0);
    assert_eq!(location_fit(&l, &defaults), NEUTRAL, "no places chosen: on site anywhere is neutral");
    // Unknown place: neutral.
    l.location = "  ".into();
    assert_eq!(location_fit(&l, &blr), NEUTRAL);
    // "Anywhere" reads as remote.
    l.location = "Anywhere".into();
    assert_eq!(location_fit(&l, &blr), 1.0);
}

#[test]
fn recency_known_answers() {
    let today = days_from_iso("2026-12-05").unwrap();
    assert_eq!(days_from_iso("1970-01-01"), Some(0));
    assert_eq!(days_from_iso("2026-12-05T10:00:00Z"), Some(today));
    assert_eq!(days_from_iso("not a date"), None);
    assert_eq!(days_from_iso("2026-13-40"), None);
    assert_eq!(days_from_iso(""), None);
    assert_eq!(recency(Some("2026-12-04"), Some(today)), 1.0, "this week");
    assert_eq!(recency(Some("2026-12-10"), Some(today)), 1.0, "a future date is not punished");
    assert!(close(recency(Some("2026-10-29"), Some(today)), 0.5), "30 days past the first week halves it");
    let old = recency(Some("2025-01-01"), Some(today));
    assert!((0.0..0.01).contains(&old), "{old}");
    // Missing data is neutral.
    assert_eq!(recency(None, Some(today)), NEUTRAL);
    assert_eq!(recency(Some("garbage"), Some(today)), NEUTRAL);
    assert_eq!(recency(Some("2026-12-04"), None), NEUTRAL, "no clock, no opinion");
}

#[test]
fn company_preference_known_answers() {
    let mut l = listing("Frontend Engineer", "");
    let watch = vec!["watchco".to_string(), "nova-labs".to_string()];
    assert_eq!(company_preference(&l, &watch), NEUTRAL);
    assert_eq!(company_preference(&l, &[]), NEUTRAL);
    l.company = "WatchCo".into();
    assert_eq!(company_preference(&l, &watch), 1.0);
    l.company = "Nova Labs".into();
    assert_eq!(company_preference(&l, &watch), 1.0, "board names ignore case, spaces and dashes");
    l.company = "Other".into();
    l.source = "greenhouse:watchco".into();
    assert_eq!(company_preference(&l, &watch), 1.0, "found on a watched board");
}

#[test]
fn source_quality_known_answers() {
    let long = "x ".repeat(400);
    let mut l = listing("Frontend Engineer", &long);
    l.source = "greenhouse:acme".into();
    assert_eq!(source_quality(&l), 1.0);
    l.source = "hn-who-is-hiring".into();
    let hn = source_quality(&l);
    l.source = "remotive".into();
    let remotive = source_quality(&l);
    assert!(hn < remotive && remotive < 1.0, "{hn} {remotive}");
    // A thin listing is less trustworthy than a full one from the same source.
    l.description = "React.".into();
    assert!(source_quality(&l) < remotive);
    // Missing data (no source, no description) is neutral.
    l.source = String::new();
    l.description = String::new();
    assert_eq!(source_quality(&l), NEUTRAL);
}

#[test]
fn every_feature_is_in_unit_range_and_extraction_never_panics_on_odd_listings() {
    let (lex, text) = fixtures();
    let profile = ProfileSignals::new(&text, &lex);
    let prefs = Preferences::default();
    let ctx = Context { lex: &lex, profile: &profile, prefs: &prefs, watch: &[], today: days_from_iso("2026-12-05") };
    let odd = [
        Listing::default(),
        listing("", ""),
        listing("🚀🚀🚀", "\u{0}\u{1f}  \t"),
        listing(&"Senior ".repeat(200), &"React ".repeat(5000)),
        Listing { posted: Some("9999-99-99".into()), source: "???".into(), location: "Mars".into(), remote: false, ..listing("Engineer", "C++ C# .NET") },
    ];
    for l in &odd {
        let x = extract(l, &ctx);
        for (name, v) in x.features.as_array() {
            assert!(in_unit(v), "{name} = {v} for {:?}", l.title);
        }
    }
    let empty = extract(&Listing::default(), &ctx);
    assert_eq!(empty.features.skill_coverage, NEUTRAL);
    assert_eq!(empty.features.must_have_coverage, NEUTRAL);
    assert_eq!(empty.features.recency, NEUTRAL);
}

// ------------------------------------------------------------------ score

#[test]
fn score_is_the_weighted_mean_on_a_0_to_100_scale() {
    let all = |v: f64| Features {
        skill_coverage: v,
        must_have_coverage: v,
        seniority_fit: v,
        title_similarity: v,
        location_fit: v,
        recency: v,
        company_preference: v,
        source_quality: v,
    };
    let w = Weights::default();
    assert_eq!(combine(&all(1.0), &w).unwrap(), 100.0);
    assert_eq!(combine(&all(0.0), &w).unwrap(), 0.0);
    assert_eq!(combine(&all(0.5), &w).unwrap(), 50.0);
    // Known answer: only skill coverage weighted.
    let only = Weights {
        skill_coverage: 1.0,
        must_have_coverage: 0.0,
        seniority_fit: 0.0,
        title_similarity: 0.0,
        location_fit: 0.0,
        recency: 0.0,
        company_preference: 0.0,
        source_quality: 0.0,
    };
    let mut f = all(0.0);
    f.skill_coverage = 0.734;
    assert_eq!(combine(&f, &only).unwrap(), 73.4);
    // Two equal weights: the mean.
    let two = Weights { title_similarity: 1.0, ..only.clone() };
    f.title_similarity = 0.2;
    assert!((combine(&f, &two).unwrap() - 46.7).abs() < 1e-9);
}

#[test]
fn invalid_weights_or_features_are_rejected() {
    let f = Features::default();
    let zero = Weights {
        skill_coverage: 0.0,
        must_have_coverage: 0.0,
        seniority_fit: 0.0,
        title_similarity: 0.0,
        location_fit: 0.0,
        recency: 0.0,
        company_preference: 0.0,
        source_quality: 0.0,
    };
    assert_eq!(combine(&f, &zero), Err(ScoreError::ZeroWeights));
    for bad in [-0.1, 1.5, f64::NAN, f64::INFINITY] {
        let w = Weights { recency: bad, ..Weights::default() };
        assert_eq!(combine(&f, &w), Err(ScoreError::Weight("recency")), "{bad}");
    }
    let bad_f = Features { location_fit: 2.0, ..Features::default() };
    assert_eq!(combine(&bad_f, &Weights::default()), Err(ScoreError::Feature("location_fit")));
    let nan_f = Features { recency: f64::NAN, ..Features::default() };
    assert_eq!(combine(&nan_f, &Weights::default()), Err(ScoreError::Feature("recency")));
}

#[test]
fn property_score_stays_in_0_100_for_any_valid_features_and_weights() {
    let mut r = Lcg(7);
    for _ in 0..2_000 {
        let f = Features {
            skill_coverage: r.unit(),
            must_have_coverage: r.unit(),
            seniority_fit: r.unit(),
            title_similarity: r.unit(),
            location_fit: r.unit(),
            recency: r.unit(),
            company_preference: r.unit(),
            source_quality: r.unit(),
        };
        let mut w = Weights {
            skill_coverage: r.unit(),
            must_have_coverage: r.unit(),
            seniority_fit: r.unit(),
            title_similarity: r.unit(),
            location_fit: r.unit(),
            recency: r.unit(),
            company_preference: r.unit(),
            source_quality: r.unit(),
        };
        if w.as_array().iter().all(|(_, v)| *v == 0.0) {
            w.skill_coverage = 0.5;
        }
        let s = combine(&f, &w).unwrap();
        assert!((0.0..=100.0).contains(&s), "{s}");
    }
}

#[test]
fn property_adding_a_profile_skill_the_jd_names_never_lowers_skill_coverage() {
    let (lex, _) = fixtures();
    let pool = ["React", "TypeScript", "Kubernetes", "Swift", "Java", "GraphQL", "Docker", "PHP", "Python", "Vue", "Angular", "Playwright", "Go", "Rust"];
    let mut r = Lcg(42);
    for _ in 0..300 {
        let jd_words: Vec<&str> = (0..1 + r.next() % 6).map(|_| r.pick(&pool)).collect();
        let profile_words: Vec<&str> = (0..r.next() % 6).map(|_| r.pick(&pool)).collect();
        let jd = JdAnalysis::new(&jd_words.join(", "), &lex);
        let before = ProfileSignals::new(&profile_words.join(", "), &lex);
        let added = r.pick(&jd_words);
        let after = ProfileSignals::new(&format!("{}, {added}", profile_words.join(", ")), &lex);
        let (b, a) = (skill_coverage(&jd, &before.skills), skill_coverage(&jd, &after.skills));
        assert!(a + 1e-12 >= b, "adding {added} lowered coverage {b} -> {a} for JD {jd_words:?}, profile {profile_words:?}");
    }
}

// ------------------------------------------------------------------ ranking and explanation

#[test]
fn more_profile_skills_score_higher_and_results_are_ordered_by_score() {
    let (lex, text) = fixtures();
    let a = listing("Frontend Engineer", "Requirements: React, TypeScript, Next.js, GraphQL and Playwright.");
    let b = listing("Frontend Engineer ", "Requirements: React and Kubernetes, Terraform and Java.");
    let r = rank(vec![b, a], &lex, &text, &Preferences::default());
    assert_eq!(r.results[0].description, "Requirements: React, TypeScript, Next.js, GraphQL and Playwright.");
    assert!(r.results[0].fit > r.results[1].fit);
    assert!(r.results.windows(2).all(|w| w[0].fit >= w[1].fit));
    assert!(r.results.iter().all(|l| (0.0..=100.0).contains(&l.fit)));
    assert!(r.results.iter().all(|l| l.explanation.is_some()), "every ranked listing carries its why");
}

#[test]
fn raising_the_location_weight_moves_preferred_listings_up() {
    let (lex, text) = fixtures();
    let mut remote = listing("Engineer", "Requirements: Kubernetes, Java.");
    remote.id = "remote".into();
    let mut onsite = listing("Frontend Engineer", "Requirements: React, TypeScript, Next.js.");
    onsite.id = "onsite".into();
    onsite.remote = false;
    onsite.location = "Munich".into();
    let low = Preferences::default();
    let r = rank(vec![remote.clone(), onsite.clone()], &lex, &text, &low);
    assert_eq!(r.results[0].id, "onsite", "skills win with default weights");
    let high = Preferences { weights: Weights { location_fit: 1.0, skill_coverage: 0.01, must_have_coverage: 0.01, title_similarity: 0.01, ..Weights::default() }, ..Default::default() };
    let r = rank(vec![remote, onsite], &lex, &text, &high);
    assert_eq!(r.results[0].id, "remote", "location weight up: the remote listing leads");
}

#[test]
fn watchlist_and_recency_feed_the_score() {
    let (lex, text) = fixtures();
    let mut a = listing("Frontend Engineer", "React and TypeScript.");
    a.id = "a".into();
    let mut b = a.clone();
    b.id = "b".into();
    b.company = "WatchCo".into();
    let r = rank_with(vec![a.clone(), b.clone()], &lex, &text, &Preferences::default(), &["watchco".into()], None);
    assert_eq!(r.results[0].id, "b", "a watched company ranks higher, all else equal");
    let mut fresh = a.clone();
    fresh.id = "fresh".into();
    fresh.posted = Some("2026-12-04".into());
    let mut stale = a.clone();
    stale.id = "stale".into();
    stale.posted = Some("2026-06-01".into());
    let r = rank_with(vec![stale, fresh], &lex, &text, &Preferences::default(), &[], days_from_iso("2026-12-05"));
    assert_eq!(r.results[0].id, "fresh");
}

#[test]
fn explanation_names_only_profile_skills_and_reports_jd_gaps() {
    let (lex, text) = fixtures();
    let l = listing("Senior Frontend Engineer", "Requirements: React, TypeScript and Kubernetes. Nice to have: Swift.");
    let r = rank(vec![l.clone()], &lex, &text, &Preferences::default());
    let e = r.results[0].explanation.clone().unwrap();
    assert!(e.matched.contains(&"React".to_string()) && e.matched.contains(&"TypeScript".to_string()), "{:?}", e.matched);
    assert!(e.gaps.contains(&"Kubernetes".to_string()), "must-have gap: {:?}", e.gaps);
    assert!(!e.matched.contains(&"Kubernetes".to_string()));
    assert!(e.missing.contains(&"Swift".to_string()) && !e.gaps.contains(&"Swift".to_string()), "nice-to-have gap is not a must-have: {:?} {:?}", e.gaps, e.missing);
    // Every matched skill is in the profile; every gap is in the listing and not in the profile.
    let jd_text = format!("{}\n{}", l.title, l.description);
    for m in &e.matched {
        let t = &lex.terms[lex.term_for_exact(m).unwrap()];
        assert!(term_in(&text, t), "{m} is not in the profile");
        assert!(term_in(&jd_text, t), "{m} is not in the listing");
    }
    for g in e.gaps.iter().chain(&e.missing) {
        let t = &lex.terms[lex.term_for_exact(g).unwrap()];
        assert!(term_in(&jd_text, t) && !term_in(&text, t), "{g}");
    }
    // The gap is not added anywhere: the listing's matched skills stay profile skills.
    assert!(!r.results[0].matched.contains(&"Kubernetes".to_string()));
    // All 8 features, best contribution first, with the weights used; the top ones named.
    assert_eq!(e.features.len(), 8);
    assert!(e.features.windows(2).all(|w| w[0].points >= w[1].points));
    assert!(e.features.iter().all(|f| in_unit(f.value) && !f.label.is_empty()));
    let total: f64 = e.features.iter().map(|f| f.points).sum();
    assert!((total - e.score).abs() < 0.2, "points add up to the score: {total} vs {}", e.score);
    assert_eq!(e.top.len(), 3);
    assert_eq!(e.top[0], e.features[0].name);
    assert!((e.score - r.results[0].fit).abs() < 1e-9);
    assert!(in_unit(e.semantic));
}

#[test]
fn explanation_text_passes_the_fact_guard_and_carries_filter_notes() {
    let (lex, text) = fixtures();
    let prefs = Preferences { seniority_min: Some(Level::Senior), salary_floor: None, ..Default::default() };
    let mut l = listing("Frontend Engineer", "React.");
    l.posted = Some("2025-01-01".into());
    let r = rank_with(vec![l.clone()], &lex, &text, &prefs, &[], days_from_iso("2026-12-05"));
    let res = &r.results[0];
    let e = res.explanation.as_ref().unwrap();
    assert!(e.notes.iter().any(|n| n.contains("level not in the title")), "filter notes are part of the why: {:?}", e.notes);
    assert!(!e.penalties.is_empty(), "an old, thin listing has soft penalties");
    let source = format!("{}\n{}\n{}\n{}\n{text}", l.title, l.company, l.location, l.description);
    for line in e.penalties.iter().chain(&e.notes) {
        assert_eq!(new_fact_problem(&source, line), None, "{line}");
    }
    // No generated prose: labels are fixed, values are numbers.
    let labels: HashSet<&str> = e.features.iter().map(|f| f.label.as_str()).collect();
    for want in ["Skill coverage", "Must-have coverage", "Seniority fit", "Title similarity", "Location / remote fit", "Recency", "Watchlist / company", "Source quality"] {
        assert!(labels.contains(want), "{want}");
    }
}

#[test]
fn score_listings_is_deterministic_and_ties_break_stably() {
    let (lex, text) = fixtures();
    let profile = ProfileSignals::new(&text, &lex);
    let prefs = Preferences::default();
    let ctx = Context { lex: &lex, profile: &profile, prefs: &prefs, watch: &[], today: None };
    let mk = |i: usize| Listing { id: format!("{i}"), ..listing("Frontend Engineer", "React and TypeScript.") };
    let a = score_listings((0..6).map(mk).collect(), &ctx);
    let b = score_listings((0..6).rev().map(mk).collect(), &ctx);
    let ids = |v: &[Listing]| v.iter().map(|l| l.id.clone()).collect::<Vec<_>>();
    assert_eq!(ids(&a), ids(&b), "input order never changes the ranking");
    assert_eq!(a, score_listings((0..6).map(mk).collect(), &ctx));
}

#[test]
fn ranking_300_listings_is_fast() {
    let (lex, text) = fixtures();
    let base = std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("evals/fixtures/listings.jsonl")).unwrap();
    let rows: Vec<serde_json::Value> = base.lines().skip(1).map(|l| serde_json::from_str(l).unwrap()).collect();
    let listings: Vec<Listing> = (0..300)
        .map(|i| {
            let r = &rows[i % rows.len()];
            Listing {
                id: format!("{i}"),
                title: r["title"].as_str().unwrap().into(),
                company: r["company"].as_str().unwrap().into(),
                location: r["location"].as_str().unwrap().into(),
                remote: r["remote"].as_bool().unwrap(),
                // Real listings are longer than the labelled snippets.
                description: r["description"].as_str().unwrap().repeat(12),
                url: format!("https://eval.test/{i}"),
                ..Default::default()
            }
        })
        .collect();
    let prefs = Preferences::default();
    let t = std::time::Instant::now();
    let r = rank(listings, &lex, &text, &prefs);
    let ms = t.elapsed().as_millis();
    assert_eq!(r.results.len(), 300);
    // E8: under 300 ms in a release build (`cargo test --release --test matching_score`).
    let limit = if cfg!(debug_assertions) { 5_000 } else { 300 };
    println!("E8 ranking 300 listings: {ms} ms (limit {limit} ms)");
    assert!(ms < limit, "ranking 300 listings took {ms} ms");
}

/// Canonical names of the must-haves (review findings on T2: section headings).
fn must_names(title: &str, desc: &str) -> Vec<String> {
    let (lex, _) = fixtures();
    must_haves(title, desc, &lex).iter().map(|i| lex.terms[*i].canonical.clone()).collect()
}

fn assert_not_required(n: &[String], skills: &[&str]) {
    for s in skills {
        assert!(!n.contains(&s.to_string()), "{s} is not required by the listing: {n:?}");
    }
}

#[test]
fn a_short_requirement_bullet_is_not_a_heading() {
    // "5+ years required" is a sentence, not a "Requirements" heading: what follows is not required.
    let n = must_names(
        "Engineer",
        "We build tools for teams.\n5+ years required\nOur office has Kubernetes, Terraform and AWS workshops.\nFree lunch, Python meetups.",
    );
    assert_not_required(&n, &["Kubernetes", "Terraform", "AWS", "Python"]);
    let n = must_names("Engineer", "React required.\nAbout us: our platform also runs Kubernetes, Terraform and Python.");
    assert!(n.contains(&"React".to_string()), "{n:?}");
    assert_not_required(&n, &["Kubernetes", "Terraform", "Python"]);
}

#[test]
fn a_neutral_heading_ends_the_requirements_section() {
    let n = must_names(
        "Engineer",
        "Requirements:\n- React\nAbout the team\nOur platform runs on Kubernetes and Kafka.\nHow we work\nWe deploy with Terraform.",
    );
    assert!(n.contains(&"React".to_string()), "{n:?}");
    assert_not_required(&n, &["Kubernetes", "Kafka", "Terraform"]);
    let n = must_names("Frontend Engineer", "Requirements:\n- React\n\nAbout us:\nWe run Kubernetes and Java services in production.");
    assert!(n.contains(&"React".to_string()), "{n:?}");
    assert_not_required(&n, &["Kubernetes", "Java"]);
    let n = must_names("Frontend Engineer", "Requirements:\n- React\n\nOur stack\nKubernetes, Java, Go");
    assert_not_required(&n, &["Kubernetes", "Java", "Go"]);
    let n = must_names(
        "Engineer",
        "Requirements:\n- React and TypeScript\n\nAbout us\nOur platform team runs Kubernetes and Kafka.\nWe also use Java.",
    );
    assert!(n.contains(&"React".to_string()) && n.contains(&"TypeScript".to_string()), "{n:?}");
    assert_not_required(&n, &["Kubernetes", "Kafka", "Java"]);
    let n = must_names("Engineer", "Requirements:\n- React\nResponsibilities:\n- Maintain Java and Kubernetes services");
    assert_not_required(&n, &["Kubernetes", "Java"]);
    // A requirements heading after a neutral one turns required mode back on.
    let n = must_names("Engineer", "About us:\nWe use Java.\nWhat you'll need:\n- Kubernetes");
    assert!(n.contains(&"Kubernetes".to_string()), "{n:?}");
    assert_not_required(&n, &["Java"]);
    // Known heading phrases count without a colon.
    let n = must_names("Engineer", "Intro text about us.\nQualifications\n- Kubernetes in production");
    assert!(n.contains(&"Kubernetes".to_string()), "{n:?}");
}

#[test]
fn gaps_never_include_skills_from_company_sections() {
    let (lex, text) = fixtures();
    let p = ProfileSignals::new(&text, &lex);
    let n = must_names("Engineer", "Requirements:\n- React and TypeScript\n\nAbout us\nOur platform team runs Kubernetes and Kafka.");
    let gaps: Vec<_> = n.iter().filter(|s| lex.term_for_exact(s).is_some_and(|t| !p.skills.contains(&t))).collect();
    assert!(gaps.is_empty(), "no required gaps: {gaps:?}");
}

#[test]
fn a_skill_sub_heading_keeps_the_requirements_section_and_requirement_headings_without_words_count() {
    // "Frontend:" inside Requirements is a sub-heading, not the end of the section.
    let n = must_names("Engineer", "Requirements:\nFrontend:\n- React\nCloud:\n- Kubernetes in production\nAbout us:\nWe use Kafka.");
    assert!(n.contains(&"React".to_string()) && n.contains(&"Kubernetes".to_string()), "{n:?}");
    assert_not_required(&n, &["Kafka"]);
    // "Who you are" opens a requirements section.
    let n = must_names("Engineer", "We build apps.\nWho you are\n- Kubernetes in production");
    assert!(n.contains(&"Kubernetes".to_string()), "{n:?}");
}

// ---------------------------------------------------------------- T2 review round 2: headings

/// `head` placed after a "Requirements:" block naming React, followed by `rest`.
fn after_requirements(head: &str, rest: &str) -> Vec<String> {
    must_names("Engineer", &format!("Requirements:\n- React\n\n{head}\n{rest}"))
}

#[test]
fn optional_headings_without_a_colon_end_the_requirements_section() {
    for (head, rest) in [
        ("Benefits & Perks", "Free Python meetups and Kubernetes training."),
        ("Perks & Benefits", "A Kubernetes training budget and Python meetups."),
        ("Perks and Benefits", "A Kubernetes training budget and Python meetups."),
        ("What we offer you", "Kubernetes and Python workshops."),
        ("Preferred", "- Kubernetes\n- Python"),
        ("Preferred skills", "- Kubernetes\n- Python"),
        ("Nice to Have Skills", "- Kubernetes\n- Python"),
        ("## Benefits", "- Kubernetes workshops\n- Python meetups"),
    ] {
        let n = after_requirements(head, rest);
        assert!(n.contains(&"React".to_string()), "{head}: {n:?}");
        assert_not_required(&n, &["Kubernetes", "Python"]);
    }
}

#[test]
fn unlisted_neutral_headings_end_the_requirements_section() {
    for (head, rest) in [
        ("About Acme", "Our platform runs Kubernetes and Kafka."),
        ("About the job", "We run Kafka and Kubernetes."),
        ("What you'll be doing", "- Build Kubernetes tooling with Kafka"),
        ("The Opportunity", "You will build Kubernetes tooling with Kafka."),
        ("Life at Acme", "We run Kubernetes and Kafka."),
        ("Our mission", "We run Kubernetes and Kafka."),
        ("What we do", "We run Kubernetes and Kafka."),
        ("Company description", "We run Kubernetes and Kafka."),
        ("## About us", "We run Kubernetes and Kafka."),
        ("**About us**", "We run Kubernetes and Kafka."),
        ("About us: we run Kubernetes and Kafka.", "We also use Java."),
        ("Our Kubernetes platform:", "We use Kafka and Java."),
        ("About our Kubernetes platform:", "We use Kafka and Java."),
    ] {
        let n = after_requirements(head, rest);
        assert!(n.contains(&"React".to_string()), "{head}: {n:?}");
        assert_not_required(&n, &["Kubernetes", "Kafka", "Java"]);
    }
}

#[test]
fn requirement_headings_without_a_colon_open_the_section() {
    for head in [
        "Key Requirements",
        "Minimum Requirements",
        "Requirements & Skills",
        "What you'll bring",
        "What You\u{2019}ll Bring",
        "Your profile",
    ] {
        let n = must_names("Engineer", &format!("We build apps for teams.\n{head}\n- Kubernetes in production"));
        assert!(n.contains(&"Kubernetes".to_string()), "{head}: {n:?}");
    }
}

#[test]
fn markdown_requirement_headings_and_category_sub_headings_keep_must_haves() {
    let has = |n: &[String], s: &str| n.contains(&s.to_string());
    let n = must_names("Engineer", "**Requirements**\n- Kubernetes");
    assert!(has(&n, "Kubernetes"), "{n:?}");
    let n = must_names("Engineer", "## Requirements\n- React\n## About us\nWe run Kubernetes");
    assert!(has(&n, "React"), "{n:?}");
    assert_not_required(&n, &["Kubernetes"]);
    let n = must_names("Engineer", "What you'll need:\nTechnical skills:\n- Kubernetes\n- React");
    assert!(has(&n, "Kubernetes") && has(&n, "React"), "{n:?}");
    let n = must_names("Engineer", "Requirements:\nSkills:\n- Kubernetes");
    assert!(has(&n, "Kubernetes"), "{n:?}");
    let n = must_names("Engineer", "Requirements:\nExperience:\n- Kubernetes in production");
    assert!(has(&n, "Kubernetes"), "{n:?}");
    // "* " is a bullet; "**" is bold.
    let n = must_names("Engineer", "Requirements:\n* Kubernetes\n* React");
    assert!(has(&n, "Kubernetes") && has(&n, "React"), "{n:?}");
}

#[test]
fn heading_driven_gaps_only_come_from_requirement_sections() {
    let (lex, text) = fixtures();
    let p = ProfileSignals::new(&text, &lex);
    for head in ["About Acme", "Benefits & Perks", "Preferred"] {
        let n = after_requirements(head, "- Kubernetes and Kafka workshops");
        let gaps: Vec<_> = n.iter().filter(|s| lex.term_for_exact(s).is_some_and(|t| !p.skills.contains(&t))).collect();
        assert!(gaps.is_empty(), "{head}: no required gaps: {gaps:?}");
    }
}

// ---------------------------------------------------------------- T2 review round 3: headings

fn assert_required(n: &[String], skills: &[&str], ctx: &str) {
    for s in skills {
        assert!(n.contains(&s.to_string()), "{ctx}: {s} is required by the listing: {n:?}");
    }
}

#[test]
fn negated_requirement_lines_do_not_open_a_requirements_section() {
    for head in ["No degree required", "Sponsorship is not required", "Experience not required", "No experience required", "Cover letter not required", "Relocation not required"] {
        let n = must_names("Engineer", &format!("{head}\nWe use Kubernetes and Kafka daily."));
        assert_not_required(&n, &["Kubernetes", "Kafka"]);
    }
}

#[test]
fn prose_with_a_requirement_word_does_not_open_a_requirements_section() {
    for head in ["We need help scaling", "Mandatory in-office days", "Degree required"] {
        let n = must_names("Engineer", &format!("{head}\nOur platform runs Kubernetes and Kafka."));
        assert_not_required(&n, &["Kubernetes", "Kafka"]);
    }
    for head in ["Key Requirements", "Minimum Requirements", "You need to know", "Required skills", "You should have:"] {
        let n = must_names("Engineer", &format!("We build apps for teams.\n{head}\n- Kubernetes in production"));
        assert_required(&n, &["Kubernetes"], head);
    }
}

#[test]
fn short_unbulleted_requirement_items_keep_the_requirements_section() {
    for (desc, want) in [
        ("Requirements:\nTeam player\nKubernetes in production\nKafka at scale", &["Kubernetes", "Kafka"][..]),
        ("Requirements:\n- React\nComfortable with ambiguity\n- Kubernetes", &["React", "Kubernetes"][..]),
        ("Requirements:\nKubernetes\nGo\nThe ability to learn fast\nKafka", &["Kubernetes", "Go", "Kafka"][..]),
        ("What you'll need:\nExcellent written English\n- Kubernetes\n- Go", &["Kubernetes", "Go"][..]),
        ("Requirements:\n- React\nBachelor's degree or equivalent\n- Kubernetes", &["React", "Kubernetes"][..]),
        ("Requirements:\n- React\nTeam player\n- Kubernetes", &["React", "Kubernetes"][..]),
        ("Requirements\n3+ years with React\nBachelor's degree\nKubernetes in production\nGraphQL APIs", &["React", "Kubernetes", "GraphQL"][..]),
        ("Requirements\nReact and TypeScript\nSelf-starter\nKafka at scale", &["React", "TypeScript", "Kafka"][..]),
        ("Requirements\nReact and TypeScript\nExcellent written English\nKafka at scale", &["React", "TypeScript", "Kafka"][..]),
        ("Requirements:\nKubernetes in production\nTeam player\nPostgreSQL and Kafka", &["Kubernetes", "PostgreSQL", "Kafka"][..]),
        ("Requirements\nExcellent written English\nFluent Kafka and Kubernetes", &["Kubernetes", "Kafka"][..]),
        ("Requirements:\nSoftware engineering fundamentals\nKubernetes at scale", &["Kubernetes"][..]),
        ("Requirements:\nAWS\nGood communicator\nKubernetes", &["AWS", "Kubernetes"][..]),
    ] {
        assert_required(&must_names("Engineer", desc), want, desc);
    }
}

#[test]
fn other_bullet_glyphs_are_bullets_not_headings() {
    for b in ["◦ ", "+ ", "▪ ", "● ", "o "] {
        let desc = format!("Requirements:\n{b}Excellent written English\n{b}Kubernetes\n{b}Kafka");
        assert_required(&must_names("Engineer", &desc), &["Kubernetes", "Kafka"], &desc);
    }
}

#[test]
fn colon_sub_headings_inside_requirements_keep_the_section() {
    for head in [
        "You should have:",
        "Ability to:",
        "Ideal candidate:",
        "DevOps:",
        "Databases:",
        "Programming languages:",
        "Tech stack:",
        "Certifications:",
        "Cloud & DevOps:",
    ] {
        let n = must_names("Engineer", &format!("Requirements:\n- React\n{head}\n- Kubernetes\n- Kafka"));
        assert_required(&n, &["React", "Kubernetes", "Kafka"], head);
    }
}

// ------------------------------------------------------------------ visa penalty (fix-job-search-visa)

#[test]
fn a_move_without_a_visa_word_scores_five_points_lower_and_says_why() {
    let (lex, profile) = fixtures();
    let mut l = listing("Frontend Engineer", "Build React and TypeScript interfaces.");
    l.location = "Berlin, Germany".into();
    l.remote = false;
    resume::jobsearch::enrich(&mut l, None);
    let base = Preferences { work_regions: vec!["IN".into()], hide_ineligible: false, ..Default::default() };
    let visa = Preferences { visa_sponsorship: true, ..base.clone() };
    let without = rank(vec![l.clone()], &lex, &profile, &base).results.remove(0);
    let with = rank(vec![l], &lex, &profile, &visa).results.remove(0);
    assert!(close(without.fit - with.fit, 5.0), "{} vs {}", without.fit, with.fit);
    let e = with.explanation.unwrap();
    assert!(e.penalties.contains(&"may need a visa; sponsorship not mentioned".to_string()), "{:?}", e.penalties);
    assert!(!without.explanation.unwrap().penalties.iter().any(|p| p.contains("visa")));
}
