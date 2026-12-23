//! Application tracker: persistence (in the store), statuses, downloads, stats.

use resume::engine::{Keyword, Report};
use resume::store::SharedStore;
use resume::tracker::{BuildRecord, Status, Tracker};
use std::path::PathBuf;

fn kw(term: &str) -> Keyword {
    Keyword { term: term.into(), surface: term.into(), count: 1, weight: 1.0 }
}

fn build(job: &str, slug: &str, match_pct: f64, gaps: &[&str]) -> BuildRecord {
    BuildRecord {
        job: job.into(),
        slug: slug.into(),
        jd_file: PathBuf::from(format!("jobs/{slug}.txt")),
        pdf: PathBuf::from(format!("output/Jordan-{slug}-Resume.pdf")),
        tex: PathBuf::from(format!("output/Jordan-{slug}-Resume.tex")),
        report: Report { match_pct, gaps: gaps.iter().map(|g| kw(g)).collect(), ..Default::default() },
    }
}

fn tmp() -> (tempfile::TempDir, PathBuf) {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("resume.db");
    (d, p)
}

/// A tracker over its own connection to the database at `p` (reopening sees what was committed).
fn open(p: &std::path::Path) -> anyhow::Result<Tracker> {
    Tracker::load(SharedStore::open(p)?)
}

#[test]
fn an_empty_store_opens_empty() {
    let (_d, p) = tmp();
    let t = open(&p).unwrap();
    assert!(t.list().is_empty());
}

#[test]
fn build_is_persisted_and_reloaded() {
    let (_d, p) = tmp();
    let id = {
        let mut t = open(&p).unwrap();
        t.record_build(build("Nova Labs Analytics Engineer", "Nova-Labs-Analytics-Engineer", 74.3, &[])).unwrap()
    };
    assert_eq!(id, "nova-labs-analytics-engineer");
    let t = open(&p).unwrap();
    let a = t.get(&id).unwrap();
    assert_eq!(a.job, "Nova Labs Analytics Engineer");
    assert_eq!(a.status, Status::Generated);
    assert_eq!(a.builds, 1);
    assert!((a.report.match_pct - 74.3).abs() < 1e-9);
    assert_eq!(a.events.first().unwrap().kind, "built");
}

#[test]
fn rebuilding_same_slug_updates_instead_of_duplicating() {
    let (_d, p) = tmp();
    let mut t = open(&p).unwrap();
    let id = t.record_build(build("Nova Labs SE", "Nova-Labs-SE", 70.0, &[])).unwrap();
    t.set_status(&id, Status::Applied).unwrap();
    t.set_notes(&id, "referred by a friend").unwrap();
    t.record_download(&id).unwrap();
    let id2 = t.record_build(build("Nova Labs SE", "Nova-Labs-SE", 80.0, &[])).unwrap();
    assert_eq!(id, id2);
    assert_eq!(t.list().len(), 1);
    let a = t.get(&id).unwrap();
    assert_eq!(a.builds, 2);
    assert!((a.report.match_pct - 80.0).abs() < 1e-9, "report replaced");
    assert_eq!(a.status, Status::Applied, "status kept");
    assert_eq!(a.notes, "referred by a friend", "notes kept");
    assert_eq!(a.downloads, 1, "downloads kept");
}

#[test]
fn status_changes_are_logged_and_persisted() {
    let (_d, p) = tmp();
    let mut t = open(&p).unwrap();
    let id = t.record_build(build("X", "X", 50.0, &[])).unwrap();
    t.set_status(&id, Status::Interview).unwrap();
    let t = open(&p).unwrap();
    let a = t.get(&id).unwrap();
    assert_eq!(a.status, Status::Interview);
    let ev = a.events.last().unwrap();
    assert_eq!(ev.kind, "status");
    assert_eq!(ev.detail, "generated -> interview");
}

#[test]
fn status_parses_from_lowercase_names() {
    for s in ["generated", "applied", "interview", "offer", "rejected", "archived"] {
        assert_eq!(s.parse::<Status>().unwrap().as_str(), s);
    }
    assert!("hired!".parse::<Status>().is_err());
}

#[test]
fn downloads_increment_with_timestamps() {
    let (_d, p) = tmp();
    let mut t = open(&p).unwrap();
    let id = t.record_build(build("X", "X", 50.0, &[])).unwrap();
    assert_eq!(t.record_download(&id).unwrap(), 1);
    assert_eq!(t.record_download(&id).unwrap(), 2);
    let a = open(&p).unwrap().get(&id).unwrap().clone();
    assert_eq!(a.downloads, 2);
    assert!(a.last_download_ms.unwrap() >= a.created_ms);
    assert_eq!(a.events.iter().filter(|e| e.kind == "download").count(), 2);
}

#[test]
fn unknown_ids_are_errors() {
    let (_d, p) = tmp();
    let mut t = open(&p).unwrap();
    assert!(t.set_status("nope", Status::Applied).is_err());
    assert!(t.record_download("nope").is_err());
    assert!(t.delete("nope").is_err());
    assert!(t.get("nope").is_none());
}

#[test]
fn delete_removes_and_persists() {
    let (_d, p) = tmp();
    let mut t = open(&p).unwrap();
    let id = t.record_build(build("X", "X", 50.0, &[])).unwrap();
    t.delete(&id).unwrap();
    assert!(open(&p).unwrap().list().is_empty());
}

#[test]
fn list_is_most_recently_updated_first() {
    let (_d, p) = tmp();
    let mut t = open(&p).unwrap();
    let a = t.record_build(build("A", "A", 50.0, &[])).unwrap();
    let b = t.record_build(build("B", "B", 50.0, &[])).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(5));
    t.set_notes(&a, "touched").unwrap();
    let ids: Vec<&str> = t.list().iter().map(|x| x.id.as_str()).collect();
    assert_eq!(ids, vec![a.as_str(), b.as_str()]);
}

#[test]
fn stats_aggregate_status_match_downloads_and_gaps() {
    let (_d, p) = tmp();
    let mut t = open(&p).unwrap();
    let a = t.record_build(build("A", "A", 80.0, &["Kubernetes", "Terraform"])).unwrap();
    let b = t.record_build(build("B", "B", 60.0, &["Kubernetes"])).unwrap();
    t.set_status(&a, Status::Applied).unwrap();
    t.record_download(&b).unwrap();
    let s = t.stats();
    assert_eq!(s.total, 2);
    assert_eq!(s.by_status.get("applied"), Some(&1));
    assert_eq!(s.by_status.get("generated"), Some(&1));
    assert!((s.avg_match - 70.0).abs() < 1e-9);
    assert_eq!(s.downloads, 1);
    assert_eq!(s.top_gaps[0], ("Kubernetes".to_string(), 2));
    assert_eq!(s.top_gaps[1], ("Terraform".to_string(), 1));
}

#[test]
fn writes_go_to_the_database_and_nowhere_else() {
    let (d, p) = tmp();
    let mut t = open(&p).unwrap();
    t.record_build(build("X", "X", 50.0, &[])).unwrap();
    let names: Vec<String> =
        std::fs::read_dir(d.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert!(names.iter().all(|n| n.starts_with("resume.db")), "no JSON or temp files: {names:?}");
    let stored = SharedStore::open(&p).unwrap().with(|s| s.applications().list()).unwrap();
    assert_eq!(stored.len(), 1);
    assert_eq!(stored[0].events.len(), 1);
}

#[test]
fn ids_are_strict() {
    use resume::tracker::valid_id;
    assert!(valid_id("nova-labs-analytics-engineer"));
    for bad in ["", "../etc", "a/b", "A", "x.pdf", "a b", &"a".repeat(121)] {
        assert!(!valid_id(bad), "{bad:?} should be invalid");
    }
}

#[test]
fn a_failed_write_rolls_back_in_memory_state_and_the_database() {
    let (_d, p) = tmp();
    let store = SharedStore::open(&p).unwrap();
    let mut t = Tracker::load(store.clone()).unwrap();
    let id = t.record_build(build("X", "X", 50.0, &[])).unwrap();
    // Make every write to applications fail, the way a full disk or I/O error would.
    store
        .with(|s| {
            Ok(s.conn().execute_batch(
                "CREATE TRIGGER no_update BEFORE UPDATE ON applications BEGIN SELECT RAISE(ABORT, 'disk full'); END;
                 CREATE TRIGGER no_insert BEFORE INSERT ON applications BEGIN SELECT RAISE(ABORT, 'disk full'); END;
                 CREATE TRIGGER no_delete BEFORE DELETE ON applications BEGIN SELECT RAISE(ABORT, 'disk full'); END;
                 CREATE TRIGGER no_events BEFORE INSERT ON application_events BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
            )?)
        })
        .unwrap();
    let r1 = t.set_status(&id, Status::Offer);
    let r2 = t.delete(&id);
    let r3 = t.record_build(build("Y", "Y", 50.0, &[]));
    let r4 = t.record_download(&id);
    assert!(r1.is_err() && r2.is_err() && r3.is_err() && r4.is_err(), "writes must fail");
    assert_eq!(t.get(&id).unwrap().status, Status::Generated, "status rolled back");
    assert_eq!(t.get(&id).unwrap().downloads, 0, "download rolled back");
    assert_eq!(t.list().len(), 1, "delete and insert rolled back");
    let stored = store.with(|s| s.applications().get(&id)).unwrap().unwrap();
    assert_eq!(stored.status, Status::Generated);
    assert_eq!(stored.events.len(), 1, "no half-written event survives a failed write");
}

#[test]
fn deleting_an_application_takes_its_chat_thread_with_it() {
    let (_d, p) = tmp();
    let store = SharedStore::open(&p).unwrap();
    let mut t = Tracker::load(store.clone()).unwrap();
    let id = t.record_build(build("X", "X", 50.0, &[])).unwrap();
    store.with(|s| s.chats().put(&id, &[serde_json::json!({"role": "user", "content": "hi"})])).unwrap();
    t.delete(&id).unwrap();
    assert!(store.with(|s| s.chats().get(&id)).unwrap().is_empty());
}

#[test]
fn event_history_is_capped() {
    let (_d, p) = tmp();
    let mut t = open(&p).unwrap();
    let id = t.record_build(build("X", "X", 50.0, &[])).unwrap();
    for _ in 0..300 {
        t.record_download(&id).unwrap();
    }
    let a = t.get(&id).unwrap();
    assert_eq!(a.downloads, 300, "the counter itself is never capped");
    assert!(a.events.len() <= resume::tracker::MAX_EVENTS);
    assert_eq!(a.events.first().unwrap().kind, "built", "the creation event is kept");
}

/// mission-rename: a rename changes the display name only, adds a `renamed` event, persists, and
/// is refused for bad or duplicate names.
#[test]
fn rename_changes_only_the_name_and_persists() {
    let (_d, p) = tmp();
    let id = {
        let mut t = open(&p).unwrap();
        t.record_build(build("Other Co Engineer", "Other-Co-Engineer", 60.0, &[])).unwrap();
        let id = t.record_build(build("Nova Labs Analytics Engineer", "Nova-Labs-Analytics-Engineer", 74.3, &[])).unwrap();
        assert!(t.rename(&id, "  Nova Labs Staff Engineer ").unwrap());
        assert!(!t.rename(&id, "Nova Labs Staff Engineer").unwrap(), "the same name is a no-op");
        assert!(t.rename(&id, "other co engineer").unwrap_err().to_string().contains("already"));
        assert!(t.rename(&id, "").is_err());
        assert!(t.rename(&id, "%%%").is_err());
        assert!(t.rename(&id, &"x".repeat(121)).is_err());
        assert!(t.rename("nope", "Fine Name").is_err());
        id
    };
    let t = open(&p).unwrap();
    let a = t.get(&id).unwrap();
    assert_eq!(a.id, "nova-labs-analytics-engineer");
    assert_eq!(a.slug, "Nova-Labs-Analytics-Engineer");
    assert_eq!(a.key(), "Nova-Labs-Analytics-Engineer");
    assert_eq!(a.job, "Nova Labs Staff Engineer");
    assert_eq!(a.pdf, PathBuf::from("output/Jordan-Nova-Labs-Analytics-Engineer-Resume.pdf"));
    let e = a.events.last().unwrap();
    assert_eq!((e.kind.as_str(), e.detail.as_str()), ("renamed", "Nova Labs Analytics Engineer -> Nova Labs Staff Engineer"));
    assert_eq!(a.events.iter().filter(|e| e.kind == "renamed").count(), 1);
    assert_eq!(resume::tracker::check_job_name("  Ok Name ").unwrap(), "Ok Name");
}
