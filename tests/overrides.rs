//! Per-resume overrides (replace / hide lines for one job) and the addressable document in reports.

use resume::engine::{tailor, Paths, TailorOpts};
use resume::overrides::Overrides;
use resume::store::SharedStore;
use std::path::PathBuf;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// Paths whose per-resume overrides come from a fresh store.
fn setup() -> (tempfile::TempDir, Paths, SharedStore) {
    let d = tempfile::tempdir().unwrap();
    let store = SharedStore::open(&d.path().join("resume.db")).unwrap();
    let mut p = Paths::new(&fixtures().join("profile.toml"), &fixtures().join("lexicon.txt"));
    p.out = d.path().join("output");
    p.overrides = Some(store.clone());
    (d, p, store)
}

fn load(store: &SharedStore, job: &str) -> Overrides {
    store.with(|s| s.overrides().get(job)).unwrap()
}

fn save(store: &SharedStore, job: &str, o: &Overrides) {
    store.with(|s| s.overrides().put(job, o)).unwrap()
}

fn opts(job: &str) -> TailorOpts {
    TailorOpts { job: job.into(), headline: None, max_pages: None, engine: Default::default(), build: Default::default(), key: None, role: None, summary_text: None }
}

fn jd() -> String {
    std::fs::read_to_string(fixtures().join("jd-frontend.txt")).unwrap()
}

#[test]
fn overrides_round_trip_per_job() {
    let (_d, _p, store) = setup();
    let mut o = load(&store, "Ov Co Role");
    assert!(o.is_empty());
    o.set_text("exp/0/b/0", "Replaced lead bullet").unwrap();
    o.hide("exp/0/b/2", true).unwrap();
    assert!(o.set_text("bogus", "x").is_err());
    save(&store, "Ov Co Role", &o);
    let back = load(&store, "ov co role");
    assert_eq!(back.replace.get("exp/0/b/0").map(String::as_str), Some("Replaced lead bullet"));
    assert!(back.hide.contains(&"exp/0/b/2".to_string()));
    assert!(load(&store, "Other Job").is_empty(), "scoped to one job");
}

#[test]
fn builds_apply_overrides_and_report_an_addressable_document() {
    let (d, p, store) = setup();
    let profile = resume::profile::Profile::load(&fixtures().join("profile.toml")).unwrap();
    // Pick a bullet that the baseline build selects, then hide it.
    let base = tailor(&p, &jd(), &opts("Ov Co Role"), &mut |_| {}).unwrap();
    let doc = &base.report.document;
    assert!(doc.iter().any(|l| l.id == "summary/0" || l.id.starts_with("summary/")));
    assert!(doc.iter().any(|l| l.id.starts_with("skillgroup/")));
    assert!(doc.iter().any(|l| l.id.starts_with("proj/")));
    let shown: Vec<&str> = doc.iter().filter(|l| l.id.starts_with("exp/0/")).map(|l| l.id.as_str()).collect();
    assert!(shown.len() >= 3, "{shown:?}");
    let hide_id = shown.iter().find(|id| **id != "exp/0/b/0").unwrap().to_string();
    let hidden_text = resume::latex::plain(&resume::profile_edit::text_of(&profile, &hide_id).unwrap());

    let mut o = Overrides::default();
    o.set_text("exp/0/b/0", "Replaced lead bullet for this job only").unwrap();
    o.hide(&hide_id, true).unwrap();
    save(&store, "Ov Co Role", &o);

    let out = tailor(&p, &jd(), &opts("Ov Co Role"), &mut |_| {}).unwrap();
    let tex = std::fs::read_to_string(&out.tex).unwrap();
    assert!(tex.contains("Replaced lead bullet for this job only"));
    assert!(!out.report.document.iter().any(|l| l.id == hide_id), "hidden line is gone");
    assert!(!resume::latex::plain(&tex).contains(&hidden_text[..40.min(hidden_text.len())]));
    let line = out.report.document.iter().find(|l| l.id == "exp/0/b/0").unwrap();
    assert_eq!(line.text, "Replaced lead bullet for this job only");
    assert!(line.overridden);

    // Another job is unaffected.
    let other = tailor(&p, &jd(), &opts("Other Co Role"), &mut |_| {}).unwrap();
    assert!(!std::fs::read_to_string(&other.tex).unwrap().contains("Replaced lead bullet"));
    drop(d);
}

#[test]
fn stale_overrides_are_skipped_not_misapplied() {
    let mut profile = resume::profile::Profile::load(&fixtures().join("profile.toml")).unwrap();
    let mut o = Overrides::default();
    o.set_text("exp/0/b/0", "Replacement").unwrap();
    o.remember("exp/0/b/0", "text that no longer matches the profile");
    let (touched, stale) = o.apply_report(&mut profile);
    assert!(touched.is_empty());
    assert_eq!(stale, vec!["exp/0/b/0".to_string()]);
    assert_ne!(profile.experience[0].bullets[0].text, "Replacement");
    // A matching remembered text applies.
    let mut profile = resume::profile::Profile::load(&fixtures().join("profile.toml")).unwrap();
    let current = profile.experience[0].bullets[0].text.clone();
    o.remember("exp/0/b/0", &current);
    assert!(o.apply_report(&mut profile).0.contains("exp/0/b/0"));
}

#[test]
fn deleting_or_moving_bullets_reindexes_every_jobs_overrides() {
    use resume::overrides::Reindex;
    let (_d, _p, store) = setup();
    for job in ["Job A", "Job B"] {
        let mut o = Overrides::default();
        o.set_text("exp/0/b/3", "Three").unwrap();
        o.hide("exp/0/b/2", true).unwrap();
        o.set_text("exp/0/b/1", "One").unwrap();
        o.set_text("exp/1/b/3", "Other role").unwrap();
        save(&store, job, &o);
    }
    store.with(|s| s.overrides().reindex_all(&Reindex::Delete { role: 0, index: 1 })).unwrap();
    for job in ["Job A", "Job B"] {
        let o = load(&store, job);
        assert_eq!(o.replace.get("exp/0/b/2").map(String::as_str), Some("Three"), "{job}");
        assert!(o.hide.contains(&"exp/0/b/1".to_string()));
        assert!(!o.replace.values().any(|v| v == "One"), "override of the deleted bullet is dropped");
        assert_eq!(o.replace.get("exp/1/b/3").map(String::as_str), Some("Other role"), "other roles untouched");
    }
    store.with(|s| s.overrides().reindex_all(&Reindex::Swap { role: 0, a: 1, b: 2 })).unwrap();
    let o = load(&store, "Job A");
    assert_eq!(o.replace.get("exp/0/b/1").map(String::as_str), Some("Three"));
    assert!(o.hide.contains(&"exp/0/b/2".to_string()));
}

#[test]
fn reindexing_is_all_or_nothing() {
    use resume::overrides::Reindex;
    let (_d, _p, store) = setup();
    let mut o = Overrides::default();
    o.set_text("exp/0/b/3", "Three").unwrap();
    save(&store, "Job A", &o);
    save(&store, "Job B", &o);
    // The second job's write fails: the first job's reindex must not be kept either.
    store
        .with(|s| {
            Ok(s.conn().execute_batch(
                "CREATE TRIGGER no_b BEFORE UPDATE ON overrides WHEN NEW.job_slug = 'job-b' BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
            )?)
        })
        .unwrap();
    assert!(store.with(|s| s.overrides().reindex_all(&Reindex::Delete { role: 0, index: 1 })).is_err());
    assert_eq!(load(&store, "Job A").replace.get("exp/0/b/3").map(String::as_str), Some("Three"), "rolled back");
}

#[test]
fn hides_do_not_depend_on_wording_and_skill_groups_are_normalized() {
    let mut profile = resume::profile::Profile::load(&fixtures().join("profile.toml")).unwrap();
    let mut o = Overrides::default();
    o.hide("exp/0/b/0", true).unwrap();
    o.remember("exp/0/b/0", "older wording of the bullet");
    o.apply(&mut profile);
    assert!(profile.experience[0].bullets[0].hidden, "a reworded bullet stays hidden on this resume");
    let mut o = Overrides::default();
    o.set_text("skillgroup/0", "TypeScript,Go ,  Rust").unwrap();
    assert_eq!(o.replace["skillgroup/0"], "TypeScript, Go, Rust");
}
