//! The documents library (add-documents-library, Track A): the store query
//! (`store::library`), its plain-text rule, and the read-only HTTP routes (`/api/library`).
//! In-memory or temp-dir stores seeded with fictional data only (Jordan Sample, Avery Demo,
//! Riley Example, Example Corp).

use resume::store::library::{map_status, plain_text, LibraryKind, LibraryQuery, LibrarySort, LibraryStatus};
use resume::store::Store;
use rusqlite::params;
use serde_json::Value;
use std::path::PathBuf;

fn contract(name: &str) -> Value {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/library/contract").join(name);
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))).unwrap()
}

// ------------------------------------------------------------------ seeding

/// Raw inserts into the source tables, so every stored state (including ones the HUD can't
/// reach quickly) can be set up exactly.
struct Seed<'a>(&'a Store);

impl Seed<'_> {
    fn app(&self, id: &str, job: &str, company: Option<&str>) {
        let report = match company {
            Some(c) => serde_json::json!({ "source": { "url": "https://example.com/job", "strategy": "test", "title": job, "company": c, "quality": 1.0, "checks": [] } }),
            None => serde_json::json!({}),
        };
        self.0
            .conn()
            .execute(
                "INSERT INTO applications (id, job, slug, status, created_ms, updated_ms, jd_file, pdf, tex, report_json)
                 VALUES (?1, ?2, ?1, 'generated', 1, 1, 'jd.txt', 'x.pdf', 'x.tex', ?3)",
                params![id, job, report.to_string()],
            )
            .unwrap();
    }

    #[allow(clippy::too_many_arguments)]
    fn doc(&self, id: &str, kind: &str, app: Option<&str>, job: &str, company: Option<&str>, body: &str, status: &str, updated_ms: u64) {
        let inputs = serde_json::json!({ "jd": "a job", "company": company, "role": job, "questions": [] });
        let items = if kind == "answers" {
            serde_json::json!([{ "question": "Why Example Corp?", "answered": true, "note": null }, { "question": "Describe a hard project.", "answered": false, "note": "Add a project to your profile first." }])
        } else {
            serde_json::json!([])
        };
        let approved_ms = (status == "approved").then_some(updated_ms);
        self.0
            .conn()
            .execute(
                "INSERT INTO generated_documents (id, kind, app_id, job, inputs_hash, inputs, body, status, guard, covered, missing, notes, items, polished,
                     created_ms, updated_ms, approved_ms, edited_ms)
                 VALUES (?1, ?2, ?3, ?4, 'h', ?5, ?6, ?7, '{\"ok\": true, \"polish_requested\": false, \"polish_applied\": false}', '[]', '[]', '[]', ?8, 0, ?9, ?9, ?10, NULL)",
                params![id, kind, app, job, inputs.to_string(), body, status, items.to_string(), updated_ms, approved_ms],
            )
            .unwrap();
    }

    fn recommender(&self, id: &str, name: &str) {
        self.0
            .conn()
            .execute(
                "INSERT INTO recommenders (id, name, title, org, email, relationship, known_since) VALUES (?1, ?2, 'Engineering Manager', 'Example Labs', 'avery@example.com', 'manager', '2023')",
                params![id, name],
            )
            .unwrap();
    }

    #[allow(clippy::too_many_arguments)]
    fn letter(&self, id: &str, rec: &str, app: Option<&str>, body: &str, status: &str, updated_ms: u64, pdf: Option<&str>) {
        self.0
            .conn()
            .execute(
                "INSERT INTO letters (id, recommender_id, app_id, addressee, body, status, created_ms, updated_ms, pdf) VALUES (?1, ?2, ?3, 'Hiring team', ?4, ?5, 1, ?6, ?7)",
                params![id, rec, app, body, status, updated_ms, pdf],
            )
            .unwrap();
    }

    fn contact(&self, id: &str, app: &str, name: &str) {
        self.0
            .conn()
            .execute("INSERT INTO contacts (id, app_id, name, email, added_ms) VALUES (?1, ?2, ?3, ?4, 1)", params![id, app, name, format!("{id}@example.com")])
            .unwrap();
    }

    #[allow(clippy::too_many_arguments)]
    fn email(&self, id: &str, app: &str, contact: &str, kind: &str, subject: &str, body: &str, status: &str, created_ms: u64, sent_ms: Option<u64>) {
        self.0
            .conn()
            .execute(
                "INSERT INTO emails (id, app_id, contact_id, kind, subject, body, status, created_ms, sent_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![id, app, contact, kind, subject, body, status, created_ms, sent_ms],
            )
            .unwrap();
    }
}

const COVER: &str = "Dear Example Corp hiring team,\r\n\r\nI am applying for the Demo Frontend Engineer role. In my last role I built a React and TypeScript dashboard used by every support agent.\r\n\r\nThank you for your time,\r\nJordan Sample\r\n\r\n";
const ANSWERS: &str = "Why Example Corp?\nI want to work on a product used daily by developers.\n\nDescribe a hard project.\nYour profile has nothing that answers this yet: add a project to your profile first.";
const LETTER: &str = "To the hiring team at Example Corp,\n\nI am writing to recommend Jordan Sample for the Demo Frontend Engineer role at Example Corp.\n\nSincerely,\nAvery Demo\nEngineering Manager, Example Labs";
const SENT: &str = "Hi Riley,\n\nI applied for the Demo Frontend Engineer role last week and wanted to share a project that matches it.\n\nBest,\nJordan";
const FOLLOW: &str = "Hi Riley,\n\na short follow-up on my note from last week. I also tried GraphQL since.\n\nBest,\nJordan";
const PREP: &str = "Likely question: Tell us about a React performance problem you solved.";

const APP: &str = "app-1796536000000-1";

/// The contract's five items (list-response.json), plus a draft cover letter, a sent-for-review
/// letter and a failed email.
fn seeded() -> Store {
    let s = Store::open_in_memory().unwrap();
    let d = Seed(&s);
    d.app(APP, "Demo Frontend Engineer", Some("Example Corp"));
    d.doc("doc-1796626000000-3", "cover_letter", Some(APP), "Demo Frontend Engineer", Some("Example Corp"), COVER, "approved", 1796626000000);
    d.doc("doc-1796616000000-2", "answers", Some(APP), "Demo Frontend Engineer", Some("Example Corp"), ANSWERS, "draft", 1796616000000);
    d.recommender("rec-1", "Avery Demo");
    d.letter("lor-1796606000000-1", "rec-1", Some(APP), LETTER, "sent_for_review", 1796606000000, Some("/tmp/x.pdf"));
    d.contact("con-1", APP, "Riley Example");
    d.email("em-1796596000000-4", APP, "con-1", "initial", "Following up on the Example Corp role", SENT, "sent", 1796590000000, Some(1796596000000));
    d.email("em-1796631000000-5", APP, "con-1", "follow_up", "  ", FOLLOW, "draft", 1796631000000, None);
    d.doc("doc-1796586000000-1", "interview_prep", None, "", None, PREP, "draft", 1796586000000);
    d.email("em-1796500000000-6", APP, "con-1", "initial", "Hello Example Corp", "Hi Riley,\n\n100% keen.", "failed", 1796500000000, None);
    s
}

fn q() -> LibraryQuery {
    LibraryQuery::default()
}

fn ids(s: &Store, q: &LibraryQuery) -> Vec<String> {
    s.library().query(q).unwrap().items.into_iter().map(|i| i.id).collect()
}

// ------------------------------------------------------------------ 1.1 types and plain text

#[test]
fn plain_text_passes_every_shared_case() {
    let cases = contract("plain-text-cases.json");
    let cases = cases["cases"].as_array().unwrap();
    assert!(cases.len() >= 11);
    for c in cases {
        let got = plain_text(c["in"].as_str().unwrap());
        assert_eq!(got, c["out"].as_str().unwrap(), "case {}", c["name"]);
    }
}

#[test]
fn status_mapping_matches_the_contract() {
    let m = contract("status-map.json");
    for row in m["map"].as_array().unwrap() {
        let (status, needs) = map_status(row["source"].as_str().unwrap(), row["stored"].as_str().unwrap()).unwrap_or_else(|| panic!("no mapping for {row}"));
        assert_eq!(status.as_str(), row["status"], "{row}");
        assert_eq!(needs, row["needs_approval"].as_bool().unwrap(), "{row}");
    }
    for (name, v) in m["statuses"].as_object().unwrap() {
        let s = LibraryStatus::from_str(name).unwrap();
        assert_eq!(s.as_str(), name);
        assert_eq!(s.label(), v["label"]);
    }
    assert_eq!(LibraryStatus::ALL.len(), m["statuses"].as_object().unwrap().len());
    assert!(map_status("letters", "sent").is_none());
    assert!(map_status("chats", "draft").is_none());
}

#[test]
fn kinds_and_sorts_parse_and_refuse_unknown_values() {
    let m = contract("status-map.json");
    for (name, v) in m["kinds"].as_object().unwrap() {
        let k = LibraryKind::from_str(name).unwrap();
        assert_eq!(k.as_str(), name);
        assert_eq!(k.label(), v["label"]);
    }
    assert_eq!(LibraryKind::ALL.len(), 5);
    for bad in ["resume", "", "Cover_Letter", "cover-letter", " answers"] {
        assert!(LibraryKind::from_str(bad).is_none(), "{bad:?}");
    }
    for bad in ["pending", "", "Draft", "sent_for_review"] {
        assert!(LibraryStatus::from_str(bad).is_none(), "{bad:?}");
    }
    for s in ["updated_desc", "updated_asc", "title", "job"] {
        assert_eq!(LibrarySort::from_str(s).unwrap().as_str(), s);
    }
    assert!(LibrarySort::from_str("random").is_none());
    assert_eq!(LibrarySort::default(), LibrarySort::UpdatedDesc);
    let d = LibraryQuery::default();
    assert_eq!((d.limit, d.offset, d.sort), (50, 0, LibrarySort::UpdatedDesc));
}

// ------------------------------------------------------------------ 1.2 query

#[test]
fn all_three_sources_are_listed_newest_first() {
    let s = seeded();
    let page = s.library().query(&q()).unwrap();
    assert_eq!(page.total, 7);
    let got: Vec<(&str, LibraryKind)> = page.items.iter().map(|i| (i.id.as_str(), i.kind)).collect();
    assert_eq!(
        got,
        [
            ("em-1796631000000-5", LibraryKind::OutreachEmail),
            ("doc-1796626000000-3", LibraryKind::CoverLetter),
            ("doc-1796616000000-2", LibraryKind::Answers),
            ("lor-1796606000000-1", LibraryKind::RecommendationLetter),
            ("em-1796596000000-4", LibraryKind::OutreachEmail),
            ("doc-1796586000000-1", LibraryKind::InterviewPrep),
            ("em-1796500000000-6", LibraryKind::OutreachEmail),
        ]
    );
}

#[test]
fn items_carry_derived_titles_jobs_companies_and_statuses() {
    let s = seeded();
    let page = s.library().query(&q()).unwrap();
    let by = |id: &str| page.items.iter().find(|i| i.id == id).unwrap().clone();

    let c = by("doc-1796626000000-3");
    assert_eq!(c.title, "Cover letter · Demo Frontend Engineer");
    assert_eq!(c.job.as_deref(), Some("Demo Frontend Engineer"));
    assert_eq!(c.company.as_deref(), Some("Example Corp"));
    assert_eq!(c.mission_id.as_deref(), Some(APP));
    assert_eq!((c.status, c.needs_approval, c.has_pdf), (LibraryStatus::Approved, false, true));
    assert_eq!(c.updated_ms, 1796626000000);
    assert_eq!(c.variant, None);
    assert_eq!(c.counterpart, None);
    assert!(c.excerpt.starts_with("Dear Example Corp hiring team, I am applying"), "{}", c.excerpt);
    assert!(c.excerpt.ends_with('…'));
    assert_eq!(c.excerpt.chars().count(), 141, "140 characters and the ellipsis: {}", c.excerpt);
    assert!(!c.excerpt.contains('\n') && !c.excerpt.contains('\r'));

    let a = by("doc-1796616000000-2");
    assert_eq!(a.title, "Application answers · Demo Frontend Engineer");
    assert_eq!((a.status, a.needs_approval, a.has_pdf), (LibraryStatus::Draft, true, false));

    let l = by("lor-1796606000000-1");
    assert_eq!(l.title, "Recommendation from Avery Demo · Demo Frontend Engineer");
    assert_eq!(l.counterpart.as_deref(), Some("Avery Demo"));
    assert_eq!(l.company.as_deref(), Some("Example Corp"));
    assert_eq!((l.status, l.needs_approval, l.has_pdf), (LibraryStatus::InReview, true, true));

    let e = by("em-1796596000000-4");
    assert_eq!(e.title, "Following up on the Example Corp role");
    assert_eq!(e.variant.as_deref(), Some("initial"));
    assert_eq!(e.counterpart.as_deref(), Some("Riley Example"));
    assert_eq!(e.updated_ms, 1796596000000, "a sent email sorts by its send time");
    assert_eq!((e.status, e.needs_approval, e.has_pdf), (LibraryStatus::Sent, false, false));
    assert_eq!(e.excerpt, "Hi Riley, I applied for the Demo Frontend Engineer role last week and wanted to share a project that matches it. Best, Jordan");

    let f = by("em-1796631000000-5");
    assert_eq!(f.title, "(no subject)");
    assert_eq!(f.variant.as_deref(), Some("follow_up"));
    assert_eq!(f.updated_ms, 1796631000000, "a draft email sorts by its creation time");
    assert_eq!((f.status, f.needs_approval), (LibraryStatus::Draft, false), "a draft email needs sending, not approval");

    let x = by("em-1796500000000-6");
    assert_eq!((x.status, x.needs_approval), (LibraryStatus::Failed, false));

    let p = by("doc-1796586000000-1");
    assert_eq!(p.title, "Interview prep", "no job: the label alone");
    assert_eq!((p.mission_id.clone(), p.job.clone(), p.company.clone()), (None, None, None));
}

#[test]
fn derived_strings_are_one_clean_line_and_titles_are_capped() {
    let s = Store::open_in_memory().unwrap();
    let d = Seed(&s);
    let long = format!("Lead\n\tEngineer\u{7}  {}", "x".repeat(300));
    d.doc("doc-1", "cover_letter", None, &long, Some("  Example\nCorp "), "Body", "draft", 5);
    let i = &s.library().query(&q()).unwrap().items[0];
    assert!(i.title.starts_with("Cover letter · Lead Engineer xxx"), "{}", i.title);
    assert_eq!(i.title.chars().count(), 160);
    assert!(i.title.ends_with('…'));
    assert!(i.job.as_deref().unwrap().starts_with("Lead Engineer xxx"));
    assert!(!i.job.as_deref().unwrap().chars().any(char::is_control));
    assert_eq!(i.company.as_deref(), Some("Example Corp"));
}

#[test]
fn kind_and_status_filters_alone_and_combined() {
    let s = seeded();
    let mut x = q();
    x.kinds = vec![LibraryKind::OutreachEmail];
    assert_eq!(ids(&s, &x), ["em-1796631000000-5", "em-1796596000000-4", "em-1796500000000-6"]);
    x.kinds = vec![LibraryKind::CoverLetter, LibraryKind::Answers];
    assert_eq!(ids(&s, &x), ["doc-1796626000000-3", "doc-1796616000000-2"]);
    x.statuses = vec![LibraryStatus::Approved];
    assert_eq!(ids(&s, &x), ["doc-1796626000000-3"]);
    x.kinds = vec![];
    x.statuses = vec![LibraryStatus::Draft];
    assert_eq!(ids(&s, &x), ["em-1796631000000-5", "doc-1796616000000-2", "doc-1796586000000-1"]);
    x.statuses = vec![LibraryStatus::InReview, LibraryStatus::Failed];
    assert_eq!(ids(&s, &x), ["lor-1796606000000-1", "em-1796500000000-6"]);
    x.kinds = vec![LibraryKind::RecommendationLetter];
    assert_eq!(ids(&s, &x), ["lor-1796606000000-1"]);
    assert_eq!(s.library().query(&x).unwrap().total, 1);
}

#[test]
fn mission_and_job_filters() {
    let s = seeded();
    let mut x = q();
    x.mission_id = Some(APP.into());
    assert_eq!(s.library().query(&x).unwrap().total, 6, "everything but the prep made outside a mission");
    x.mission_id = Some("app-other".into());
    assert_eq!(s.library().query(&x).unwrap().total, 0);
    x.mission_id = None;
    x.job = Some("demo FRONTEND engineer".into());
    assert_eq!(s.library().query(&x).unwrap().total, 6, "job matches exactly, ignoring case");
    x.job = Some("Demo Frontend".into());
    assert_eq!(s.library().query(&x).unwrap().total, 0, "not a substring match");
    x.job = Some("Demo Frontend Engineer".into());
    x.kinds = vec![LibraryKind::CoverLetter, LibraryKind::Answers];
    x.statuses = vec![LibraryStatus::Approved];
    x.mission_id = Some(APP.into());
    assert_eq!(ids(&s, &x), ["doc-1796626000000-3"]);
}

#[test]
fn search_matches_body_subject_counterpart_title_job_and_company() {
    let s = seeded();
    let search = |text: &str| {
        let mut x = q();
        x.q = Some(text.into());
        ids(&s, &x)
    };
    assert_eq!(search("graphql"), ["em-1796631000000-5"], "the body, ignoring case");
    assert_eq!(search("FOLLOWING UP ON"), ["em-1796596000000-4"], "the subject");
    assert_eq!(search("avery"), ["lor-1796606000000-1"], "the counterpart (the letter body also names Avery)");
    assert_eq!(search("riley").len(), 3, "the contact on every email");
    assert_eq!(search("interview prep"), ["doc-1796586000000-1"], "the title");
    assert_eq!(search("example corp").len(), 6, "the company");
    assert_eq!(search("   "), search(""), "a blank q is ignored");
    assert_eq!(search("  graphql  "), ["em-1796631000000-5"], "q is trimmed");
    assert!(search("nothing-matches-this").is_empty());
}

#[test]
fn like_wildcards_match_literally() {
    let s = seeded();
    let d = Seed(&s);
    d.doc("doc-pct", "cover_letter", None, "Under_score", None, "I am 100\\% sure", "draft", 10);
    let search = |text: &str| {
        let mut x = q();
        x.q = Some(text.into());
        ids(&s, &x)
    };
    assert_eq!(search("%"), ["em-1796500000000-6", "doc-pct"], "only the texts that contain %");
    assert_eq!(search("_"), ["doc-pct"], "only the text that contains _");
    assert_eq!(search("\\"), ["doc-pct"], "only the text that contains a backslash");
    assert_eq!(search("100\\%"), ["doc-pct"]);
    assert!(search("1_0").is_empty(), "_ is not a single-character wildcard");
    assert!(search("am%sure").is_empty(), "% is not a wildcard");
}

#[test]
fn sort_orders_and_stable_ties() {
    let s = Store::open_in_memory().unwrap();
    let d = Seed(&s);
    d.app("app-a", "A job", None);
    d.app("app-b", "b job", None);
    d.doc("doc-3", "answers", Some("app-b"), "b job", None, "x", "draft", 300);
    d.doc("doc-2", "cover_letter", Some("app-a"), "A job", None, "x", "draft", 100);
    d.doc("doc-1", "cover_letter", None, "", None, "x", "draft", 300);
    d.doc("doc-4", "interview_prep", Some("app-a"), "A job", None, "x", "draft", 200);
    d.recommender("rec-1", "Avery Demo");
    d.letter("lor-1", "rec-1", None, "x", "draft", 300, None);
    d.contact("con-1", "app-b", "Riley Example");
    d.email("em-1", "app-b", "con-1", "initial", "Zed subject", "x", "draft", 100, None);
    let sorted = |sort: LibrarySort| {
        let mut x = q();
        x.sort = sort;
        ids(&s, &x)
    };
    // Ties on updated_ms (300) break by kind ascending, then id ascending.
    assert_eq!(sorted(LibrarySort::UpdatedDesc), ["doc-3", "doc-1", "lor-1", "doc-4", "doc-2", "em-1"]);
    assert_eq!(sorted(LibrarySort::UpdatedAsc), ["doc-2", "em-1", "doc-4", "doc-3", "doc-1", "lor-1"]);
    // Titles, ignoring case: "Application answers · b job", "Cover letter", "Cover letter · A job",
    // "Interview prep · A job", "Recommendation from Avery Demo", "Zed subject".
    assert_eq!(sorted(LibrarySort::Title), ["doc-3", "doc-1", "doc-2", "doc-4", "lor-1", "em-1"]);
    // Job A (newest first), then job b, then no job; ties by kind, then id.
    assert_eq!(sorted(LibrarySort::Job), ["doc-4", "doc-2", "doc-3", "em-1", "doc-1", "lor-1"]);
    for sort in [LibrarySort::UpdatedDesc, LibrarySort::UpdatedAsc, LibrarySort::Title, LibrarySort::Job] {
        assert_eq!(sorted(sort), sorted(sort), "stable");
    }
}

#[test]
fn paging_reports_total_and_pages_do_not_overlap() {
    let s = Store::open_in_memory().unwrap();
    let d = Seed(&s);
    for i in 0..120u64 {
        // Several items share each time, so ties are exercised across page borders.
        d.doc(&format!("doc-{i:03}"), "cover_letter", None, "Job", None, "x", "draft", 1000 + i / 7);
    }
    let page = |limit: u32, offset: u32| {
        let mut x = q();
        x.limit = limit;
        x.offset = offset;
        s.library().query(&x).unwrap()
    };
    let last = page(50, 100);
    assert_eq!((last.items.len(), last.total), (20, 120));
    let all: Vec<String> = [page(50, 0), page(50, 50), last].into_iter().flat_map(|p| p.items).map(|i| i.id).collect();
    let mut uniq = all.clone();
    uniq.sort();
    uniq.dedup();
    assert_eq!(uniq.len(), 120, "every item exactly once across the pages");
    assert_eq!(all, page(200, 0).items.into_iter().map(|i| i.id).collect::<Vec<_>>());
    let beyond = page(50, 500);
    assert_eq!((beyond.items.len(), beyond.total), (0, 120), "total is known even past the end");
}

#[test]
fn a_dangling_app_id_keeps_the_mission_and_drops_the_job() {
    let s = Store::open_in_memory().unwrap();
    let d = Seed(&s);
    d.recommender("rec-1", "Avery Demo");
    d.letter("lor-1", "rec-1", Some("app-gone"), "Dear team", "draft", 5, None);
    d.contact("con-1", "app-gone", "Riley Example");
    d.email("em-1", "app-gone", "con-1", "follow_up", "Hi", "Hello", "draft", 4, None);
    let page = s.library().query(&q()).unwrap();
    let l = &page.items[0];
    assert_eq!((l.mission_id.as_deref(), l.job.as_deref(), l.company.as_deref()), (Some("app-gone"), None, None));
    assert_eq!(l.title, "Recommendation from Avery Demo");
    let e = &page.items[1];
    assert_eq!((e.mission_id.as_deref(), e.job.as_deref()), (Some("app-gone"), None));
}

#[test]
fn company_falls_back_to_the_mission_source() {
    let s = Store::open_in_memory().unwrap();
    let d = Seed(&s);
    d.app("app-1", "Demo Frontend Engineer", Some("Example Corp"));
    d.doc("doc-1", "cover_letter", Some("app-1"), "Demo Frontend Engineer", None, "x", "draft", 5);
    assert_eq!(s.library().query(&q()).unwrap().items[0].company.as_deref(), Some("Example Corp"));
}

#[test]
fn an_empty_library_is_an_empty_page() {
    let s = Store::open_in_memory().unwrap();
    let page = s.library().query(&q()).unwrap();
    assert_eq!((page.items.len(), page.total), (0, 0));
}

// ------------------------------------------------------------------ 1.6 review fixes

#[test]
fn the_job_filter_and_grouping_use_the_job_as_shown() {
    let s = Store::open_in_memory().unwrap();
    let d = Seed(&s);
    d.doc("doc-1", "cover_letter", None, "Senior  Engineer\n", None, "x", "draft", 2);
    d.doc("doc-2", "answers", None, "Senior Engineer", None, "x", "draft", 1);
    d.doc("doc-3", "interview_prep", None, "Senior\tEngineer", None, "x", "draft", 3);
    let page = s.library().query(&q()).unwrap();
    assert!(page.items.iter().all(|i| i.job.as_deref() == Some("Senior Engineer")), "{:?}", page.items);
    let mut x = q();
    x.job = page.items[0].job.clone();
    assert_eq!(ids(&s, &x), ["doc-3", "doc-1", "doc-2"], "filtering on the shown job finds every spelling");
    x.job = None;
    x.sort = LibrarySort::Job;
    d.doc("doc-4", "cover_letter", None, "Senior Engineer x", None, "x", "draft", 9);
    assert_eq!(ids(&s, &x), ["doc-3", "doc-1", "doc-2", "doc-4"], "one group, newest first");
}

#[test]
fn a_subject_of_only_blank_characters_is_no_subject() {
    let s = Store::open_in_memory().unwrap();
    let d = Seed(&s);
    d.contact("con-1", "app-1", "Riley Example");
    d.email("em-1", "app-1", "con-1", "initial", "\t\n\u{200B}", "Body", "draft", 1, None);
    assert_eq!(s.library().query(&q()).unwrap().items[0].title, "(no subject)");
}

#[test]
fn answers_with_unreadable_questions_still_open() {
    let s = Store::open_in_memory().unwrap();
    let d = Seed(&s);
    d.doc("doc-1", "answers", None, "Job", None, "Q and A", "draft", 1);
    s.conn().execute("UPDATE generated_documents SET items = '[{\"q\": 1}]' WHERE id = 'doc-1'", []).unwrap();
    let doc = s.library().get(LibraryKind::Answers, "doc-1").unwrap().unwrap();
    assert_eq!(doc.text, "Q and A");
    assert!(doc.items.is_empty());
}

#[test]
fn many_repeated_kinds_and_statuses_are_fine() {
    let s = seeded();
    let mut x = q();
    x.kinds = std::iter::repeat_n(LibraryKind::OutreachEmail, 12).chain([LibraryKind::Answers]).collect();
    x.statuses = std::iter::repeat_n(LibraryStatus::Draft, 12).collect();
    assert_eq!(ids(&s, &x), ["em-1796631000000-5", "doc-1796616000000-2"]);
}

// ------------------------------------------------------------------ 1.3 get and approved_for_mission

#[test]
fn get_returns_the_clean_text_and_the_detail_for_every_kind() {
    let s = seeded();
    let lib = s.library();
    let c = lib.get(LibraryKind::CoverLetter, "doc-1796626000000-3").unwrap().unwrap();
    assert_eq!(c.text, "Dear Example Corp hiring team,\n\nI am applying for the Demo Frontend Engineer role. In my last role I built a React and TypeScript dashboard used by every support agent.\n\nThank you for your time,\nJordan Sample");
    assert_eq!((c.subject.clone(), c.version), (None, Some(1796626000000)));
    assert!(c.items.is_empty());
    assert_eq!(c.item.title, "Cover letter · Demo Frontend Engineer");

    let a = lib.get(LibraryKind::Answers, "doc-1796616000000-2").unwrap().unwrap();
    assert_eq!(a.text, ANSWERS);
    assert_eq!(a.items.len(), 2);
    assert_eq!(a.items[1].question, "Describe a hard project.");
    assert!(!a.items[1].answered);
    assert_eq!(a.items[1].note.as_deref(), Some("Add a project to your profile first."));

    let l = lib.get(LibraryKind::RecommendationLetter, "lor-1796606000000-1").unwrap().unwrap();
    assert_eq!(l.text, LETTER);
    assert_eq!(l.version, Some(1796606000000));
    assert_eq!(l.subject, None);

    let e = lib.get(LibraryKind::OutreachEmail, "em-1796596000000-4").unwrap().unwrap();
    assert_eq!(e.text, SENT, "the body only");
    assert_eq!(e.subject.as_deref(), Some("Following up on the Example Corp role"));
    assert_eq!(e.version, None);
    let f = lib.get(LibraryKind::OutreachEmail, "em-1796631000000-5").unwrap().unwrap();
    assert_eq!(f.subject.as_deref(), Some(""), "a blank subject stays blank (the title says (no subject))");

    let p = lib.get(LibraryKind::InterviewPrep, "doc-1796586000000-1").unwrap().unwrap();
    assert_eq!(p.text, PREP);
}

#[test]
fn get_needs_the_kind_to_match_the_row() {
    let s = seeded();
    let lib = s.library();
    assert!(lib.get(LibraryKind::Answers, "doc-1796626000000-3").unwrap().is_none());
    assert!(lib.get(LibraryKind::RecommendationLetter, "doc-1796626000000-3").unwrap().is_none());
    assert!(lib.get(LibraryKind::OutreachEmail, "lor-1796606000000-1").unwrap().is_none());
    assert!(lib.get(LibraryKind::CoverLetter, "doc-does-not-exist").unwrap().is_none());
    assert!(lib.get(LibraryKind::CoverLetter, "' OR 1=1 --").unwrap().is_none());
}

#[test]
fn a_long_body_is_read_in_full_by_get() {
    let s = Store::open_in_memory().unwrap();
    let d = Seed(&s);
    let body = format!("{}\n\nThe end.", "word ".repeat(1000).trim_end());
    d.doc("doc-1", "cover_letter", None, "Job", None, &body, "draft", 5);
    let doc = s.library().get(LibraryKind::CoverLetter, "doc-1").unwrap().unwrap();
    assert_eq!(doc.text, body);
    assert!(doc.item.excerpt.ends_with('…'));
    assert!(doc.item.excerpt.chars().count() <= 141);
}

#[test]
fn approved_for_mission_returns_the_newest_approved_document() {
    let s = Store::open_in_memory().unwrap();
    let d = Seed(&s);
    d.app("app-1", "Demo Frontend Engineer", Some("Example Corp"));
    d.app("app-2", "Other Role", None);
    d.doc("doc-t1", "cover_letter", Some("app-1"), "Demo Frontend Engineer", None, "First approved", "approved", 100);
    d.doc("doc-t2", "cover_letter", Some("app-1"), "Demo Frontend Engineer", None, "Second approved\r\n", "approved", 200);
    d.doc("doc-new", "cover_letter", Some("app-1"), "Demo Frontend Engineer", None, "Newer draft", "draft", 300);
    d.doc("doc-ans", "answers", Some("app-1"), "Demo Frontend Engineer", None, "Approved answers", "approved", 400);
    d.doc("doc-other", "cover_letter", Some("app-2"), "Other Role", None, "Other mission", "approved", 500);
    let lib = s.library();
    let got = lib.approved_for_mission("app-1", LibraryKind::CoverLetter).unwrap().unwrap();
    assert_eq!(got.item.id, "doc-t2");
    assert_eq!(got.text, "Second approved", "with its full, clean text");
    assert_eq!(got.item.status, LibraryStatus::Approved);
    assert_eq!(lib.approved_for_mission("app-1", LibraryKind::Answers).unwrap().unwrap().item.id, "doc-ans");
    assert!(lib.approved_for_mission("app-1", LibraryKind::InterviewPrep).unwrap().is_none());
    assert!(lib.approved_for_mission("app-3", LibraryKind::CoverLetter).unwrap().is_none());
    assert!(lib.approved_for_mission("app-1", LibraryKind::OutreachEmail).unwrap().is_none(), "emails are never approved");
}

#[test]
fn approved_for_mission_skips_a_document_edited_after_approval() {
    let s = Store::open_in_memory().unwrap();
    let d = Seed(&s);
    d.app("app-1", "Demo Frontend Engineer", None);
    d.doc("doc-1", "cover_letter", Some("app-1"), "Demo Frontend Engineer", None, "Approved text", "approved", 100);
    assert_eq!(s.library().approved_for_mission("app-1", LibraryKind::CoverLetter).unwrap().unwrap().item.id, "doc-1");
    // What PUT /api/documents/{id} does to an approved document (V6): a draft again.
    let mut doc = s.documents().get("doc-1").unwrap().unwrap();
    doc.body = "Edited text".into();
    doc.status = resume::generate::document::DocStatus::Draft;
    doc.approved_ms = None;
    doc.updated_ms = 150;
    doc.edited_ms = Some(150);
    assert!(s.documents().update(&doc).unwrap());
    assert!(s.library().approved_for_mission("app-1", LibraryKind::CoverLetter).unwrap().is_none());
}

#[test]
fn approved_for_mission_finds_an_approved_letter() {
    let s = Store::open_in_memory().unwrap();
    let d = Seed(&s);
    d.app("app-1", "Demo Frontend Engineer", None);
    d.recommender("rec-1", "Avery Demo");
    d.letter("lor-1", "rec-1", Some("app-1"), "Approved letter", "approved", 100, None);
    d.letter("lor-2", "rec-1", Some("app-1"), "In review", "sent_for_review", 200, None);
    let got = s.library().approved_for_mission("app-1", LibraryKind::RecommendationLetter).unwrap().unwrap();
    assert_eq!(got.item.id, "lor-1");
}

#[test]
fn the_query_never_writes() {
    let s = seeded();
    let before = s.conn().total_changes();
    let mut x = q();
    x.q = Some("react".into());
    x.sort = LibrarySort::Job;
    s.library().query(&x).unwrap();
    s.library().get(LibraryKind::CoverLetter, "doc-1796626000000-3").unwrap();
    s.library().approved_for_mission(APP, LibraryKind::CoverLetter).unwrap();
    assert_eq!(s.conn().total_changes(), before);
}

// ------------------------------------------------------------------ 1.4 the HTTP routes

mod http {
    use super::*;
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use axum::Router;
    use http_body_util::BodyExt;
    use resume::engine::{Output, Paths, Report, TailorOpts};
    use resume::mail::{FakeMailer, MemorySecrets};
    use resume::server::{router, AppConfig, AppState, GenerateConfig, OutreachConfig};
    use resume::store::library::{LibraryItem, LibraryStatus};
    use serde_json::json;
    use std::sync::Arc;
    use std::time::Duration;
    use tower::ServiceExt;

    fn fixtures() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
    }

    pub(super) struct Ws {
        _dir: tempfile::TempDir,
        pub app: Router,
        db: PathBuf,
    }

    impl Ws {
        /// A second connection to the workspace database, to seed rows the way the stages store them.
        fn store(&self) -> Store {
            Store::open(&self.db).unwrap()
        }
    }

    /// A temp workspace with the generators and outreach (fake mailer) enabled.
    fn workspace() -> Ws {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        let out_dir = root.join("output");
        let out_b = out_dir.clone();
        let builder: resume::server::Builder = Arc::new(move |_jd: &str, opts: &TailorOpts, _log: &mut dyn FnMut(String)| {
            let stem = format!("Jordan-{}-Resume", resume::engine::slugify(&opts.job));
            std::fs::create_dir_all(&out_b)?;
            let pdf = out_b.join(format!("{stem}.pdf"));
            std::fs::write(&pdf, b"%PDF-1.4 fake")?;
            let tex = out_b.join(format!("{stem}.tex"));
            std::fs::write(&tex, "x")?;
            let report_txt = out_b.join(format!("{stem}.ats.txt"));
            std::fs::write(&report_txt, "r")?;
            Ok(Output { stem, pdf, tex, report_txt, report: Report { match_pct: 80.0, ..Default::default() } })
        });
        let data = root.join("data");
        let cfg = AppConfig {
            store: resume::store::import::open_data_dir(&data).unwrap().store,
            jobs_dir: root.join("jobs"),
            out_dir: out_dir.clone(),
            builder,
            analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
            fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
        };
        let state = AppState::new(cfg).unwrap();
        let mut paths = Paths::new(&fixtures().join("profile.toml"), &fixtures().join("lexicon.txt"));
        paths.out = out_dir;
        state.enable_generate(GenerateConfig { paths: paths.clone(), provider: None, polish_timeout: Duration::from_secs(5) }).unwrap();
        state
            .enable_outreach(OutreachConfig { paths, mailer: Arc::new(FakeMailer::default()), secrets: Arc::new(MemorySecrets::default()), polisher: None, poll_every: None })
            .unwrap();
        Ws { _dir: dir, app: router(state), db: data.join("resume.db") }
    }

    fn req(method: Method, uri: &str, body: Option<Value>) -> Request<Body> {
        let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:7878");
        let body = match body {
            Some(v) => {
                b = b.header(header::CONTENT_TYPE, "application/json");
                Body::from(v.to_string())
            }
            None => Body::empty(),
        };
        b.body(body).unwrap()
    }

    /// (status, JSON body, Cache-Control).
    async fn call(app: &Router, r: Request<Body>) -> (StatusCode, Value, String) {
        let res = app.clone().oneshot(r).await.unwrap();
        let s = res.status();
        let cache = res.headers().get(header::CACHE_CONTROL).and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null), cache)
    }

    async fn get(app: &Router, uri: &str) -> (StatusCode, Value, String) {
        call(app, req(Method::GET, uri, None)).await
    }

    /// The contract's five items, stored exactly as list-response.json and item-*.json show them.
    fn seed_contract(ws: &Ws) {
        let s = ws.store();
        let d = Seed(&s);
        d.app(APP, "Demo Frontend Engineer", Some("Example Corp"));
        d.doc("doc-1796626000000-3", "cover_letter", Some(APP), "Demo Frontend Engineer", Some("Example Corp"), COVER, "approved", 1796626000000);
        d.doc("doc-1796616000000-2", "answers", Some(APP), "Demo Frontend Engineer", Some("Example Corp"), ANSWERS, "draft", 1796616000000);
        d.recommender("rec-1", "Avery Demo");
        d.letter("lor-1796606000000-1", "rec-1", Some(APP), LETTER, "sent_for_review", 1796606000000, Some("/tmp/lor.pdf"));
        d.contact("con-1", APP, "Riley Example");
        d.email("em-1796596000000-4", APP, "con-1", "initial", "Following up on the Example Corp role", SENT, "sent", 1796590000000, Some(1796596000000));
        d.doc("doc-1796586000000-1", "interview_prep", None, "", None, PREP, "draft", 1796586000000);
    }

    /// Every key of `want` is in `got` with the same JSON type, and no other key is.
    fn same_shape(got: &Value, want: &Value, at: &str) {
        let (g, w) = (got.as_object().unwrap_or_else(|| panic!("{at}: not an object: {got}")), want.as_object().unwrap());
        let mut gk: Vec<&String> = g.keys().collect();
        let mut wk: Vec<&String> = w.keys().collect();
        gk.sort();
        wk.sort();
        assert_eq!(gk, wk, "{at}: keys");
        for (k, wv) in w {
            let gv = &g[k];
            let ty = |v: &Value| match v {
                Value::Null => "null",
                Value::Bool(_) => "bool",
                Value::Number(_) => "number",
                Value::String(_) => "string",
                Value::Array(_) => "array",
                Value::Object(_) => "object",
            };
            assert_eq!(ty(gv), ty(wv), "{at}.{k}: {gv} vs {wv}");
        }
    }

    /// `got` equals `want`, except the excerpt (the contract's excerpts are illustrative), which
    /// must be the start of the text on one line.
    fn same_item(got: &Value, want: &Value) {
        let id = want["id"].as_str().unwrap();
        same_shape(got, want, id);
        for (k, wv) in want.as_object().unwrap() {
            if k != "excerpt" {
                assert_eq!(&got[k], wv, "{id}.{k}");
            }
        }
        let ex = got["excerpt"].as_str().unwrap();
        assert!(!ex.is_empty() && !ex.contains('\n'), "{id}: {ex}");
        assert!(want["excerpt"].as_str().unwrap().trim_end_matches('…').starts_with(ex.trim_end_matches('…')) || ex.trim_end_matches('…').starts_with(want["excerpt"].as_str().unwrap().trim_end_matches('…')), "{id}: {ex}");
    }

    #[tokio::test]
    async fn the_list_matches_the_contract_response() {
        let ws = workspace();
        seed_contract(&ws);
        let want = contract("list-response.json");
        let (s, got, _) = get(&ws.app, "/api/library").await;
        assert_eq!(s, StatusCode::OK, "{got}");
        same_shape(&got, &want, "response");
        assert_eq!((&got["total"], &got["limit"], &got["offset"], &got["next_offset"]), (&want["total"], &want["limit"], &want["offset"], &want["next_offset"]));
        let (g, w) = (got["items"].as_array().unwrap(), want["items"].as_array().unwrap());
        assert_eq!(g.len(), w.len());
        for (g, w) in g.iter().zip(w) {
            same_item(g, w);
        }
    }

    #[tokio::test]
    async fn the_detail_of_every_kind_matches_the_contract() {
        let ws = workspace();
        seed_contract(&ws);
        {
            let s = ws.store();
            Seed(&s).email("em-1796631000000-5", APP, "con-1", "follow_up", "", "Hi Riley,\n\na short follow-up on my note from last week.\n\nBest,\nJordan\n", "draft", 1796631000000, None);
        }
        for file in ["item-cover-letter.json", "item-answers.json", "item-letter.json", "item-email-sent.json", "item-email-draft.json"] {
            let want = contract(file);
            let (s, got, cache) = get(&ws.app, &format!("/api/library/{}/{}", want["kind"].as_str().unwrap(), want["id"].as_str().unwrap())).await;
            assert_eq!(s, StatusCode::OK, "{file}: {got}");
            assert_eq!(cache, "no-store", "{file}");
            same_item(&got, &want);
            let text = got["text"].as_str().unwrap();
            assert!(!text.contains('\r') && !text.contains("DRAFT") && !text.contains('<'), "{file}: {text}");
        }
    }

    #[tokio::test]
    async fn every_bad_filter_example_is_refused() {
        let ws = workspace();
        let ex = contract("error-bad-filter.json");
        for e in ex["examples"].as_array().unwrap() {
            let uri = e["request"].as_str().unwrap().replace("<201 characters>", &"a".repeat(201));
            let (s, got, _) = get(&ws.app, &uri).await;
            assert_eq!(s.as_u16(), e["status"].as_u64().unwrap() as u16, "{uri}: {got}");
            assert_eq!(got, e["body"], "{uri}");
        }
        // More of the same rules.
        for (uri, field) in [
            ("/api/library?kind=answers,nope", "kind"),
            ("/api/library?status=draft,Draft", "status"),
            ("/api/library?limit=0", "limit"),
            ("/api/library?limit=abc", "limit"),
            ("/api/library?offset=-1", "offset"),
            ("/api/library?offset=x", "offset"),
            ("/api/library?mission_id=APP-1", "mission_id"),
            ("/api/library?sort=TITLE", "sort"),
        ] {
            let (s, got, _) = get(&ws.app, uri).await;
            assert_eq!(s, StatusCode::BAD_REQUEST, "{uri}: {got}");
            assert_eq!(got["field"], field, "{uri}: {got}");
            assert_eq!(got["retryable"], false, "{uri}");
        }
        let (s, got, _) = get(&ws.app, &format!("/api/library?job={}", "j".repeat(121))).await;
        assert_eq!((s, got["field"].as_str()), (StatusCode::BAD_REQUEST, Some("job")), "{got}");
        // 200 characters after trimming is fine; a blank q is ignored.
        let (s, _, _) = get(&ws.app, &format!("/api/library?q=%20{}%20", "a".repeat(200))).await;
        assert_eq!(s, StatusCode::OK);
        let (s, got, _) = get(&ws.app, "/api/library?q=%20%20&kind=&status=").await;
        assert_eq!((s, &got["total"]), (StatusCode::OK, &json!(0)), "{got}");
    }

    #[tokio::test]
    async fn every_not_found_example_is_a_404() {
        let ws = workspace();
        seed_contract(&ws);
        let ex = contract("error-not-found.json");
        for e in ex["examples"].as_array().unwrap() {
            let uri = e["request"].as_str().unwrap();
            let (s, got, _) = get(&ws.app, uri).await;
            assert_eq!(s.as_u16(), e["status"].as_u64().unwrap() as u16, "{uri}: {got}");
            assert_eq!(got, e["body"], "{uri}");
        }
        let (s, _, _) = get(&ws.app, "/api/library/cover_letter/..%2F..%2Fetc").await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }

    fn item(kind: LibraryKind, id: &str, mission: Option<&str>, needs_approval: bool) -> LibraryItem {
        LibraryItem {
            id: id.into(),
            kind,
            variant: None,
            title: "t".into(),
            mission_id: mission.map(Into::into),
            job: None,
            company: None,
            counterpart: None,
            status: if needs_approval { LibraryStatus::Draft } else { LibraryStatus::Approved },
            needs_approval,
            updated_ms: 0,
            has_pdf: false,
            excerpt: String::new(),
        }
    }

    #[test]
    fn deep_links_match_every_contract_case() {
        let links = contract("deep-links.json");
        for c in links["cases"].as_array().unwrap() {
            let kind = LibraryKind::from_str(c["kind"].as_str().unwrap()).unwrap();
            let v = resume::library_api::item_view(&item(kind, c["id"].as_str().unwrap(), c["mission_id"].as_str(), c["needs_approval"].as_bool().unwrap()));
            assert_eq!(v["source_link"], c["source_link"], "{c}");
            assert_eq!(v["approve_link"], c["approve_link"], "{c}");
        }
        // Every kind's source pattern.
        for (kind, pattern) in links["source"].as_object().unwrap() {
            let k = LibraryKind::from_str(kind).unwrap();
            let v = resume::library_api::item_view(&item(k, "x-1", Some("app-1"), false));
            assert_eq!(v["source_link"], pattern.as_str().unwrap().replace("{id}", "x-1"), "{kind}");
        }
        // Emails never get an approve link, even if asked.
        let v = resume::library_api::item_view(&item(LibraryKind::OutreachEmail, "em-1", Some("app-1"), true));
        assert_eq!(v["approve_link"], Value::Null);
    }

    #[test]
    fn updated_at_is_rfc3339_utc_with_milliseconds() {
        let mut i = item(LibraryKind::CoverLetter, "doc-1", None, false);
        for (ms, want) in [(1796626000000u64, "2026-12-07T06:46:40.000Z"), (0, "1970-01-01T00:00:00.000Z"), (951_782_400_123, "2000-02-29T00:00:00.123Z")] {
            i.updated_ms = ms;
            assert_eq!(resume::library_api::item_view(&i)["updated_at"], want);
        }
    }

    #[tokio::test]
    async fn filters_over_http() {
        let ws = workspace();
        seed_contract(&ws);
        {
            let s = ws.store();
            let d = Seed(&s);
            d.doc("doc-draft-cl", "cover_letter", Some(APP), "Demo Frontend Engineer", None, "Draft letter", "draft", 1796000000000);
            d.doc("doc-appr-ans", "answers", Some(APP), "Demo Frontend Engineer", None, "Approved answers with 100% focus", "approved", 1796000000001);
        }
        let ids = |v: &Value| v["items"].as_array().unwrap().iter().map(|i| i["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        let (s, v, _) = get(&ws.app, &format!("/api/library?kind=cover_letter,answers&status=approved&mission_id={APP}")).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        assert_eq!(ids(&v), ["doc-1796626000000-3", "doc-appr-ans"]);
        let (_, v, _) = get(&ws.app, "/api/library?q=%25").await;
        assert_eq!(ids(&v), ["doc-appr-ans"], "% matches literally");
        let (_, v, _) = get(&ws.app, "/api/library?q=RILEY&sort=title").await;
        assert_eq!(ids(&v), ["em-1796596000000-4"]);
        let (_, v, _) = get(&ws.app, "/api/library?job=demo%20frontend%20engineer&sort=job&limit=2").await;
        assert_eq!((v["total"].as_u64(), v["next_offset"].as_u64()), (Some(6), Some(2)), "{v}");
    }

    #[tokio::test]
    async fn paging_sets_next_offset() {
        let ws = workspace();
        {
            let s = ws.store();
            let d = Seed(&s);
            for i in 0..120u64 {
                d.doc(&format!("doc-{i:03}"), "interview_prep", None, "Job", None, "x", "draft", 1000 + i);
            }
        }
        let (_, v, _) = get(&ws.app, "/api/library?limit=50&offset=100").await;
        assert_eq!((v["items"].as_array().unwrap().len(), v["total"].as_u64(), &v["next_offset"]), (20, Some(120), &Value::Null));
        let (_, v, _) = get(&ws.app, "/api/library?limit=50&offset=50").await;
        assert_eq!((v["limit"].as_u64(), v["offset"].as_u64(), v["next_offset"].as_u64()), (Some(50), Some(50), Some(100)));
        let (_, v, _) = get(&ws.app, "/api/library?offset=1000").await;
        assert_eq!((v["items"].as_array().unwrap().len(), v["total"].as_u64(), &v["next_offset"]), (0, Some(120), &Value::Null));
    }

    #[tokio::test]
    async fn a_generated_letter_is_listed_at_once() {
        let ws = workspace();
        let rec = json!({"name": "Avery Demo", "title": "Engineering Manager", "org": "Example Labs", "email": "avery@example.com",
            "relationship": "Jordan's engineering manager", "known_since": "2023", "notes": "", "evidence": ["exp/0/b/0"]});
        let (s, r, _) = call(&ws.app, req(Method::POST, "/api/recommenders", Some(rec))).await;
        assert_eq!(s, StatusCode::OK, "{r}");
        let (s, l, _) = call(&ws.app, req(Method::POST, "/api/letters/generate", Some(json!({"recommender_id": r["id"], "app_id": null})))).await;
        assert_eq!(s, StatusCode::OK, "{l}");
        let (s, v, _) = get(&ws.app, "/api/library?kind=recommendation_letter").await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(v["total"], 1, "{v}");
        let it = &v["items"][0];
        assert_eq!(it["id"], l["id"]);
        assert_eq!(it["title"], "Recommendation from Avery Demo");
        assert_eq!(it["counterpart"], "Avery Demo");
        assert_eq!(it["status"], "draft");
        assert_eq!(it["needs_approval"], true);
        let link = format!("#/letters/letter/{}", l["id"].as_str().unwrap());
        assert_eq!(it["source_link"], link.as_str());
        assert_eq!(it["approve_link"], format!("{link}/approve").as_str());
        let (s, d, _) = get(&ws.app, &format!("/api/library/recommendation_letter/{}", l["id"].as_str().unwrap())).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(d["text"].as_str().unwrap(), plain_text(l["body"].as_str().unwrap()));
    }

    #[tokio::test]
    async fn the_generator_routes_are_unchanged() {
        let ws = workspace();
        seed_contract(&ws);
        let (s, v, _) = get(&ws.app, "/api/documents").await;
        assert_eq!(s, StatusCode::OK, "{v}");
        assert_eq!(v["documents"].as_array().unwrap().len(), 3, "{v}");
        let (s, v, _) = get(&ws.app, "/api/documents/doc-1796626000000-3").await;
        assert_eq!((s, &v["kind"]), (StatusCode::OK, &json!("cover_letter")));
        let (s, _, _) = call(&ws.app, req(Method::POST, "/api/documents/doc-1796626000000-3/approve", Some(json!({})))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "approve still needs its confirm");
    }

    #[tokio::test]
    async fn only_get_is_served_under_api_library() {
        let ws = workspace();
        seed_contract(&ws);
        for uri in ["/api/library", "/api/library/cover_letter/doc-1796626000000-3"] {
            for m in [Method::POST, Method::PUT, Method::PATCH, Method::DELETE] {
                let (s, _, _) = call(&ws.app, req(m.clone(), uri, Some(json!({})))).await;
                assert_eq!(s, StatusCode::METHOD_NOT_ALLOWED, "{m} {uri}");
            }
        }
    }

    #[tokio::test]
    async fn reading_the_library_writes_nothing() {
        let ws = workspace();
        seed_contract(&ws);
        let watcher = ws.store();
        let version = |s: &Store| -> i64 { s.conn().query_row("PRAGMA data_version", [], |r| r.get(0)).unwrap() };
        let audit = |s: &Store| -> i64 { s.conn().query_row("SELECT COUNT(*) FROM audit_log", [], |r| r.get(0)).unwrap() };
        let (v0, a0) = (version(&watcher), audit(&watcher));
        for uri in [
            "/api/library",
            "/api/library?q=react&sort=job",
            "/api/library?kind=cover_letter,answers&status=approved&mission_id=app-1796536000000-1",
            "/api/library/cover_letter/doc-1796626000000-3",
            "/api/library/outreach_email/em-1796596000000-4",
            "/api/library/answers/doc-missing",
            "/api/library?kind=resume",
        ] {
            get(&ws.app, uri).await;
        }
        assert_eq!(version(&watcher), v0, "no other connection committed a change");
        assert_eq!(audit(&watcher), a0, "no audit entry");
    }
}
