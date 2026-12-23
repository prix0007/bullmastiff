//! Phase 3 T1: feedback events (store level) and the tracker's automatic events.

use resume::engine::{Report, Source};
use resume::learning::feedback::{self, FeedbackKind, Label, MIN_EVENTS};
use resume::store::jobs::{JobRecord, NewMatch};
use resume::store::{SharedStore, Store};
use resume::tracker::{BuildRecord, Status, Tracker};
use serde_json::{json, Value};
use std::path::PathBuf;

fn features(v: f64) -> Value {
    json!({
        "skill_coverage": v, "must_have_coverage": v, "seniority_fit": v, "title_similarity": v,
        "location_fit": v, "recency": v, "company_preference": v, "source_quality": v,
    })
}

fn job(id: &str, url: &str) -> JobRecord {
    JobRecord {
        id: id.into(),
        url: url.into(),
        title: "Senior React Engineer".into(),
        company: "Nova".into(),
        location: "Remote".into(),
        remote: true,
        source: "remotive".into(),
        posted: None,
        description: String::new(),
        tags: vec![],
        dedup_key: format!("nova|senior react engineer|remote|{id}"),
        first_seen_ms: 1,
        last_seen_ms: 1,
    }
}

fn scored(s: &Store, id: &str, v: f64, at: u64) {
    s.jobs()
        .record_match(&NewMatch { job_id: id.into(), search_run_id: None, score: v * 100.0, features: features(v), explanation: json!([]), scored_ms: at })
        .unwrap();
}

fn store_with_job(id: &str) -> Store {
    let s = Store::open_in_memory().unwrap();
    s.jobs().upsert(&job(id, &format!("https://jobs.example/{id}"))).unwrap();
    scored(&s, id, 0.5, 10);
    s
}

#[test]
fn labels_save_build_apply_interview_offer_positive_dismiss_negative_reject_none() {
    use FeedbackKind::*;
    for k in [Save, Build, Apply, Interview, Offer] {
        assert_eq!(feedback::label(k), Some(Label::Positive), "{k:?}");
    }
    assert_eq!(feedback::label(Dismiss), Some(Label::Negative));
    assert_eq!(feedback::label(Reject), None, "a rejection is the employer's decision, not the user's taste");
}

#[test]
fn kinds_parse_by_their_api_names_and_nothing_else() {
    for name in feedback::KINDS {
        let k = feedback::parse_kind(name).unwrap_or_else(|| panic!("{name}"));
        assert_eq!(serde_json::to_value(k).unwrap(), json!(name));
    }
    for bad in ["", "Save", "like", "save ", "rejected"] {
        assert_eq!(feedback::parse_kind(bad), None, "{bad:?}");
    }
}

#[test]
fn tracker_statuses_map_to_kinds() {
    assert_eq!(feedback::kind_for_status(Status::Applied), Some(FeedbackKind::Apply));
    assert_eq!(feedback::kind_for_status(Status::Interview), Some(FeedbackKind::Interview));
    assert_eq!(feedback::kind_for_status(Status::Offer), Some(FeedbackKind::Offer));
    assert_eq!(feedback::kind_for_status(Status::Rejected), Some(FeedbackKind::Reject));
    assert_eq!(feedback::kind_for_status(Status::Generated), None);
    assert_eq!(feedback::kind_for_status(Status::Archived), None);
}

#[test]
fn feature_vector_needs_all_eight_finite_values_in_range() {
    assert_eq!(feedback::feature_vector(&features(0.25)), Some([0.25; 8]));
    assert_eq!(feedback::feature_vector(&json!({})), None);
    let mut seven = features(0.5);
    seven.as_object_mut().unwrap().remove("recency");
    assert_eq!(feedback::feature_vector(&seven), None);
    let mut out = features(0.5);
    out["recency"] = json!(1.5);
    assert_eq!(feedback::feature_vector(&out), None);
    let mut text = features(0.5);
    text["recency"] = json!("0.5");
    assert_eq!(feedback::feature_vector(&text), None);
    assert_eq!(feedback::feature_vector(&json!([0.5, 0.5])), None);
}

#[test]
fn snapshot_of_contributions_keeps_names_and_values_only() {
    use resume::matching::explain::Contribution;
    let cs: Vec<Contribution> = feedback::FEATURES
        .iter()
        .enumerate()
        .map(|(i, n)| Contribution { name: (*n).into(), label: "x".into(), value: i as f64 / 10.0, weight: 3.0, points: 7.0 })
        .collect();
    let snap = feedback::snapshot_of(&cs);
    assert_eq!(snap.as_object().unwrap().len(), 8);
    assert_eq!(snap["recency"], json!(0.5));
    assert_eq!(feedback::feature_vector(&snap), Some([0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]));
}

#[test]
fn save_is_stored_once_with_the_latest_match_features() {
    let s = store_with_job("j1");
    scored(&s, "j1", 0.75, 20); // the latest match
    let r = feedback::record(&s, Some("j1"), None, FeedbackKind::Save, 100).unwrap();
    assert!(r.created && r.has_features);
    let again = feedback::record(&s, Some("j1"), None, FeedbackKind::Save, 200).unwrap();
    assert_eq!(again.id, r.id);
    assert!(!again.created, "the same job and kind is recorded once");
    let all = s.jobs().feedback().unwrap();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].features, features(0.75));
    assert_eq!(all[0].at_ms, 100);
    // A different kind for the same job is its own event.
    assert!(feedback::record(&s, Some("j1"), None, FeedbackKind::Build, 300).unwrap().created);
}

#[test]
fn save_and_dismiss_on_one_job_are_exclusive_and_the_latest_stands() {
    let s = store_with_job("j1");
    let save = feedback::record(&s, Some("j1"), None, FeedbackKind::Save, 100).unwrap();
    assert!(save.removed.is_empty(), "nothing to replace yet");
    let dismiss = feedback::record(&s, Some("j1"), None, FeedbackKind::Dismiss, 200).unwrap();
    assert!(dismiss.created);
    assert_eq!(dismiss.removed, vec![feedback::Removed { id: save.id, kind: FeedbackKind::Save }], "the Dismiss replaces the Save");
    let kinds: Vec<FeedbackKind> = s.jobs().feedback().unwrap().iter().map(|e| e.kind).collect();
    assert_eq!(kinds, vec![FeedbackKind::Dismiss]);
    let st = feedback::status(&s).unwrap();
    assert_eq!((st.labelled, st.positives, st.negatives), (1, 0, 1), "never a positive and a negative for one snapshot");

    // And back: a Save replaces the Dismiss.
    let again = feedback::record(&s, Some("j1"), None, FeedbackKind::Save, 300).unwrap();
    assert_eq!(again.removed, vec![feedback::Removed { id: dismiss.id, kind: FeedbackKind::Dismiss }]);
    let kinds: Vec<FeedbackKind> = s.jobs().feedback().unwrap().iter().map(|e| e.kind).collect();
    assert_eq!(kinds, vec![FeedbackKind::Save]);
    let st = feedback::status(&s).unwrap();
    assert_eq!((st.labelled, st.positives, st.negatives), (1, 1, 0));

    // Other kinds are not touched: a Build stays when the job is dismissed.
    feedback::record(&s, Some("j1"), None, FeedbackKind::Build, 400).unwrap();
    let r = feedback::record(&s, Some("j1"), None, FeedbackKind::Dismiss, 500).unwrap();
    assert_eq!(r.removed.iter().map(|x| x.kind).collect::<Vec<_>>(), vec![FeedbackKind::Save]);
    let kinds: Vec<FeedbackKind> = s.jobs().feedback().unwrap().iter().map(|e| e.kind).collect();
    assert_eq!(kinds, vec![FeedbackKind::Build, FeedbackKind::Dismiss]);
}

#[test]
fn a_later_rescore_does_not_change_a_stored_event() {
    let s = store_with_job("j1");
    feedback::record(&s, Some("j1"), None, FeedbackKind::Dismiss, 100).unwrap();
    scored(&s, "j1", 0.9, 500);
    assert_eq!(s.jobs().feedback().unwrap()[0].features, features(0.5));
}

#[test]
fn undo_removes_the_event_and_a_second_undo_finds_nothing() {
    let s = store_with_job("j1");
    let r = feedback::record(&s, Some("j1"), None, FeedbackKind::Dismiss, 100).unwrap();
    let gone = feedback::undo(&s, r.id).unwrap().expect("the event");
    assert_eq!(gone.kind, FeedbackKind::Dismiss);
    assert!(s.jobs().feedback().unwrap().is_empty());
    assert_eq!(feedback::undo(&s, r.id).unwrap(), None);
    // After undo the same kind can be recorded again.
    assert!(feedback::record(&s, Some("j1"), None, FeedbackKind::Dismiss, 200).unwrap().created);
}

#[test]
fn an_unknown_job_is_refused_and_nothing_is_stored() {
    let s = store_with_job("j1");
    assert!(feedback::record(&s, Some("nope"), None, FeedbackKind::Save, 1).is_err());
    assert!(s.jobs().feedback().unwrap().is_empty());
    assert!(feedback::record(&s, None, None, FeedbackKind::Save, 1).is_err(), "an event needs a job or an application");
}

#[test]
fn events_are_kept_unlinked_when_their_job_is_deleted() {
    let s = store_with_job("j1");
    feedback::record(&s, Some("j1"), None, FeedbackKind::Save, 100).unwrap();
    assert!(s.jobs().delete("j1").unwrap());
    let all = s.jobs().feedback().unwrap();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].job_id, None);
    assert_eq!(all[0].features, features(0.5), "kept for training");
    assert_eq!(feedback::status(&s).unwrap().labelled, 1);
}

#[test]
fn a_job_without_a_match_records_an_event_without_features() {
    let s = Store::open_in_memory().unwrap();
    s.jobs().upsert(&job("j2", "https://jobs.example/j2")).unwrap();
    let r = feedback::record(&s, Some("j2"), None, FeedbackKind::Save, 1).unwrap();
    assert!(r.created && !r.has_features);
}

#[test]
fn status_counts_labelled_events_and_skips_rejects_and_missing_snapshots() {
    let s = Store::open_in_memory().unwrap();
    for i in 0..4 {
        let id = format!("j{i}");
        s.jobs().upsert(&job(&id, &format!("https://jobs.example/{id}"))).unwrap();
        scored(&s, &id, 0.5, 10);
    }
    feedback::record(&s, Some("j0"), None, FeedbackKind::Save, 1).unwrap();
    feedback::record(&s, Some("j1"), None, FeedbackKind::Dismiss, 2).unwrap();
    feedback::record(&s, Some("j2"), Some("app-2"), FeedbackKind::Apply, 3).unwrap();
    feedback::record(&s, Some("j3"), Some("app-3"), FeedbackKind::Reject, 4).unwrap();
    feedback::record(&s, None, Some("pasted-jd"), FeedbackKind::Build, 5).unwrap();
    let st = feedback::status(&s).unwrap();
    assert_eq!(st.total, 5);
    assert_eq!(st.labelled, 3);
    assert_eq!((st.positives, st.negatives), (2, 1));
    assert_eq!(st.rejects, 1);
    assert_eq!(st.without_features, 1);
    assert_eq!(st.min_events, MIN_EVENTS);
    assert_eq!(st.needed, MIN_EVENTS - 3);

    let ex = feedback::training_examples(&s.jobs().feedback().unwrap());
    assert_eq!(ex.len(), 3, "reject and the featureless build are skipped");
    assert_eq!(ex.iter().map(|e| e.positive).collect::<Vec<_>>(), vec![true, false, true]);
    assert!(ex.windows(2).all(|w| w[0].at_ms <= w[1].at_ms), "oldest first");
}

#[test]
fn needed_never_goes_below_zero() {
    let s = Store::open_in_memory().unwrap();
    for i in 0..(MIN_EVENTS + 2) {
        let id = format!("j{i}");
        s.jobs().upsert(&job(&id, &format!("https://jobs.example/{id}"))).unwrap();
        scored(&s, &id, 0.5, 10);
        feedback::record(&s, Some(&id), None, FeedbackKind::Save, i as u64).unwrap();
    }
    assert_eq!(feedback::status(&s).unwrap().needed, 0);
}

// ------------------------------------------------------------------ tracker events

fn build(job_name: &str, slug: &str, source_url: Option<&str>) -> BuildRecord {
    BuildRecord {
        job: job_name.into(),
        slug: slug.into(),
        jd_file: PathBuf::from(format!("jobs/{slug}.txt")),
        pdf: PathBuf::from(format!("output/Jordan-{slug}-Resume.pdf")),
        tex: PathBuf::from(format!("output/Jordan-{slug}-Resume.tex")),
        report: Report {
            match_pct: 70.0,
            source: source_url.map(|u| Source { url: u.into(), strategy: "job-search".into(), title: None, company: None, quality: 0.0, checks: vec![] }),
            ..Default::default()
        },
    }
}

/// The id a listing at this URL gets (the same id the Jobs search gives it).
fn listing_job(db: &SharedStore, url: &str) -> String {
    let id = resume::jobsearch::listing_id(url);
    db.with(|s| {
        s.jobs().upsert(&job(&id, url))?;
        scored(s, &id, 0.6, 10);
        Ok(())
    })
    .unwrap();
    id
}

fn events(db: &SharedStore) -> Vec<resume::learning::feedback::FeedbackEvent> {
    db.with(|s| s.jobs().feedback()).unwrap()
}

#[test]
fn a_build_from_a_jobs_result_records_one_build_event_with_its_features() {
    let db = SharedStore::in_memory().unwrap();
    let url = "https://jobs.example/nova/1";
    let jid = listing_job(&db, url);
    let mut t = Tracker::load(db.clone()).unwrap();
    let app = t.record_build(build("Nova Senior React", "Nova-Senior-React", Some(url))).unwrap();
    t.record_build(build("Nova Senior React", "Nova-Senior-React", Some(url))).unwrap(); // a rebuild
    let ev = events(&db);
    assert_eq!(ev.len(), 1, "a rebuild does not record a second Build: {ev:?}");
    assert_eq!(ev[0].kind, FeedbackKind::Build);
    assert_eq!(ev[0].job_id.as_deref(), Some(jid.as_str()));
    assert_eq!(ev[0].app_id.as_deref(), Some(app.as_str()));
    assert_eq!(ev[0].features, features(0.6));
}

#[test]
fn a_build_from_a_pasted_jd_records_a_build_without_features_that_training_skips() {
    let db = SharedStore::in_memory().unwrap();
    let mut t = Tracker::load(db.clone()).unwrap();
    let app = t.record_build(build("Pasted Co", "Pasted-Co", None)).unwrap();
    let ev = events(&db);
    assert_eq!(ev.len(), 1);
    assert_eq!((ev[0].kind, ev[0].job_id.as_deref(), ev[0].app_id.as_deref()), (FeedbackKind::Build, None, Some(app.as_str())));
    assert_eq!(ev[0].features, json!({}));
    assert!(feedback::training_examples(&ev).is_empty());
    assert_eq!(db.with(feedback::status).unwrap().without_features, 1);
}

#[test]
fn a_brief_build_records_no_event() {
    let db = SharedStore::in_memory().unwrap();
    let mut t = Tracker::load(db.clone()).unwrap();
    let mut b = build("Brief Resume", "Brief-Resume", None);
    b.report.from_brief = true;
    t.record_build(b).unwrap();
    assert!(events(&db).is_empty(), "a brief describes a resume, not a job: no taste to learn");
}

#[test]
fn status_changes_record_apply_interview_offer_and_reject_once_each() {
    let db = SharedStore::in_memory().unwrap();
    let url = "https://jobs.example/nova/2";
    let jid = listing_job(&db, url);
    let mut t = Tracker::load(db.clone()).unwrap();
    let app = t.record_build(build("Nova Staff", "Nova-Staff", Some(url))).unwrap();
    for s in [Status::Applied, Status::Applied, Status::Interview, Status::Offer, Status::Archived, Status::Rejected, Status::Applied] {
        t.set_status(&app, s).unwrap();
    }
    let kinds: Vec<FeedbackKind> = events(&db).iter().map(|e| e.kind).collect();
    use FeedbackKind::*;
    assert_eq!(kinds, vec![Build, Apply, Interview, Offer, Reject]);
    assert!(events(&db).iter().all(|e| e.job_id.as_deref() == Some(jid.as_str()) && e.app_id.as_deref() == Some(app.as_str())));
    // Reject is stored but not labelled.
    let st = db.with(feedback::status).unwrap();
    assert_eq!((st.total, st.labelled, st.rejects), (5, 4, 1));
}

#[test]
fn a_status_change_for_a_pasted_jd_records_against_the_application() {
    let db = SharedStore::in_memory().unwrap();
    let mut t = Tracker::load(db.clone()).unwrap();
    let app = t.record_build(build("Pasted Co", "Pasted-Co", None)).unwrap();
    t.set_status(&app, Status::Interview).unwrap();
    t.set_status(&app, Status::Interview).unwrap();
    let ev = events(&db);
    assert_eq!(ev.iter().filter(|e| e.kind == FeedbackKind::Interview).count(), 1);
    assert!(ev.iter().all(|e| e.job_id.is_none() && e.app_id.as_deref() == Some(app.as_str())));
}

#[test]
fn deleting_an_application_keeps_its_feedback() {
    let db = SharedStore::in_memory().unwrap();
    let mut t = Tracker::load(db.clone()).unwrap();
    let app = t.record_build(build("Pasted Co", "Pasted-Co", None)).unwrap();
    t.set_status(&app, Status::Applied).unwrap();
    t.delete(&app).unwrap();
    assert_eq!(events(&db).len(), 2);
}

#[test]
fn listing_ids_match_the_jobs_search() {
    // Same normalisation as the search: case, a trailing slash and a fragment don't change the id.
    let a = resume::jobsearch::listing_id("https://Jobs.example/x/");
    assert_eq!(a, resume::jobsearch::listing_id("https://jobs.example/x#apply"));
    assert_eq!(a.len(), 16);
    assert_ne!(a, resume::jobsearch::listing_id("https://jobs.example/y"));
}

#[test]
fn dedup_keys_ignore_case_punctuation_and_spacing() {
    let k = resume::jobsearch::dedup_key("Nova, Inc.", "Senior  React Engineer", "Berlin");
    assert_eq!(k, resume::jobsearch::dedup_key("nova inc", "senior react engineer", " BERLIN "));
    assert_ne!(k, resume::jobsearch::dedup_key("Nova Inc", "Senior React Engineer", "Remote"));
    assert_ne!(k, resume::jobsearch::dedup_key("Nova Inc Senior", "React Engineer", "Berlin"), "fields stay apart");
}
