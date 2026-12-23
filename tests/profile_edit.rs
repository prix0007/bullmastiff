//! Editing profile.toml in place: comments preserved, validated, backed up, undoable.

use resume::profile::Profile;
use resume::profile_edit::{Op, ProfileDoc};
use std::path::PathBuf;

fn copy_fixture() -> (tempfile::TempDir, PathBuf) {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("profile.toml");
    std::fs::copy(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/profile.toml"), &p).unwrap();
    (d, p)
}

fn load(p: &std::path::Path) -> Profile {
    Profile::load(p).unwrap()
}

#[test]
fn set_text_edits_one_bullet_and_keeps_comments_and_everything_else() {
    let (d, p) = copy_fixture();
    let before = std::fs::read_to_string(&p).unwrap();
    let doc = ProfileDoc::new(&p, &d.path().join("backups"));
    doc.apply(Op::SetText { id: "exp/0/b/1".into(), text: "Rewritten bullet with **bold** and 42%".into() }).unwrap();
    let after = std::fs::read_to_string(&p).unwrap();
    assert!(after.contains("# Master profile"), "header comments survive");
    assert!(after.contains("Rewritten bullet with **bold** and 42%"));
    let changed: Vec<_> = before.lines().zip(after.lines()).filter(|(a, b)| a != b).collect();
    assert_eq!(changed.len(), 1, "only the edited line differs: {changed:?}");
    assert_eq!(load(&p).experience[0].bullets[1].text, "Rewritten bullet with **bold** and 42%");
}

#[test]
fn every_editable_kind_can_be_set() {
    let (d, p) = copy_fixture();
    let doc = ProfileDoc::new(&p, &d.path().join("backups"));
    doc.apply(Op::SetText { id: "summary/0".into(), text: "New summary.".into() }).unwrap();
    doc.apply(Op::SetText { id: "proj/0/b/0".into(), text: "New project line".into() }).unwrap();
    doc.apply(Op::SetText { id: "skillgroup/0".into(), text: "TypeScript, Rust,  Go ".into() }).unwrap();
    doc.apply(Op::SetText { id: "headline/0".into(), text: "Frontend Engineer (React)".into() }).unwrap();
    let pr = load(&p);
    assert_eq!(pr.summaries[0].text, "New summary.");
    assert_eq!(pr.projects[0].bullets[0], "New project line");
    assert_eq!(pr.skills[0].items, vec!["TypeScript", "Rust", "Go"]);
    assert_eq!(pr.headlines[0], "Frontend Engineer (React)");
    assert_eq!(doc.get_text("exp/0/b/0").unwrap(), pr.experience[0].bullets[0].text);
}

#[test]
fn add_delete_move_pin_and_boost_bullets() {
    let (d, p) = copy_fixture();
    let doc = ProfileDoc::new(&p, &d.path().join("backups"));
    let n0 = load(&p).experience[1].bullets.len();
    let id = doc.apply(Op::AddBullet { role: 1, text: "Brand new bullet".into() }).unwrap();
    assert_eq!(id.as_deref(), Some(format!("exp/1/b/{n0}").as_str()));
    let pr = load(&p);
    assert_eq!(pr.experience[1].bullets.len(), n0 + 1);
    assert_eq!(pr.experience[1].bullets[n0].text, "Brand new bullet");

    doc.apply(Op::Move { id: format!("exp/1/b/{n0}"), up: true }).unwrap();
    assert_eq!(load(&p).experience[1].bullets[n0 - 1].text, "Brand new bullet");

    doc.apply(Op::Pin { id: format!("exp/1/b/{}", n0 - 1), pin: true }).unwrap();
    doc.apply(Op::Boost { id: format!("exp/1/b/{}", n0 - 1), boost: 2.5 }).unwrap();
    let b = &load(&p).experience[1].bullets[n0 - 1];
    assert!(b.pin);
    assert!((b.boost - 2.5).abs() < 1e-9);

    doc.apply(Op::Delete { id: format!("exp/1/b/{}", n0 - 1) }).unwrap();
    let pr = load(&p);
    assert_eq!(pr.experience[1].bullets.len(), n0);
    assert!(pr.experience[1].bullets.iter().all(|b| b.text != "Brand new bullet"));
}

#[test]
fn invalid_edits_are_rejected_and_leave_the_file_untouched() {
    let (d, p) = copy_fixture();
    let before = std::fs::read_to_string(&p).unwrap();
    let doc = ProfileDoc::new(&p, &d.path().join("backups"));
    for op in [
        Op::SetText { id: "exp/0/b/0".into(), text: "   ".into() },
        Op::SetText { id: "exp/99/b/0".into(), text: "x".into() },
        Op::SetText { id: "nonsense".into(), text: "x".into() },
        Op::SetText { id: "skillgroup/0".into(), text: " , ".into() },
        Op::Boost { id: "exp/0/b/0".into(), boost: 99.0 },
        Op::Delete { id: "summary/99".into() },
    ] {
        assert!(doc.apply(op.clone()).is_err(), "{op:?}");
    }
    assert_eq!(std::fs::read_to_string(&p).unwrap(), before);
}

#[test]
fn every_change_is_backed_up_and_undoable() {
    let (d, p) = copy_fixture();
    let original = std::fs::read_to_string(&p).unwrap();
    let doc = ProfileDoc::new(&p, &d.path().join("backups"));
    doc.apply(Op::SetText { id: "exp/0/b/0".into(), text: "First change".into() }).unwrap();
    doc.apply(Op::SetText { id: "exp/0/b/0".into(), text: "Second change".into() }).unwrap();
    assert!(doc.undo().unwrap());
    assert_eq!(load(&p).experience[0].bullets[0].text, "First change");
    assert!(doc.undo().unwrap());
    assert_eq!(std::fs::read_to_string(&p).unwrap(), original);
    assert!(!doc.undo().unwrap(), "nothing left to undo");
    // Backups are bounded.
    for i in 0..30 {
        doc.apply(Op::SetText { id: "exp/0/b/0".into(), text: format!("Change {i}") }).unwrap();
    }
    assert!(std::fs::read_dir(d.path().join("backups")).unwrap().count() <= 20);
}

#[test]
fn undo_brings_the_profile_back_even_when_the_live_file_is_gone_or_unreadable() {
    for damage in [None, Some(vec![0xff_u8, 0xfe, 0x00])] {
        let (d, p) = copy_fixture();
        let original = std::fs::read_to_string(&p).unwrap();
        let doc = ProfileDoc::new(&p, &d.path().join("backups"));
        doc.apply(Op::SetText { id: "exp/0/b/1".into(), text: "Changed".into() }).unwrap();
        match &damage {
            None => std::fs::remove_file(&p).unwrap(),
            Some(bytes) => std::fs::write(&p, bytes).unwrap(),
        }
        assert!(doc.undo().unwrap(), "{damage:?}");
        assert_eq!(std::fs::read_to_string(&p).unwrap(), original, "{damage:?}");
    }
}

#[test]
fn a_reverted_restore_puts_back_exactly_what_was_there() {
    let (d, p) = copy_fixture();
    let doc = ProfileDoc::new(&p, &d.path().join("backups"));
    doc.apply(Op::SetText { id: "exp/0/b/1".into(), text: "Changed".into() }).unwrap();
    let edited = std::fs::read(&p).unwrap();
    let r = doc.restore_latest().unwrap().unwrap();
    assert_ne!(std::fs::read(&p).unwrap(), edited);
    r.revert().unwrap();
    assert_eq!(std::fs::read(&p).unwrap(), edited);
    assert!(doc.can_undo(), "the backup is kept");
    // With the live file gone, reverting removes it again.
    std::fs::remove_file(&p).unwrap();
    let r = doc.restore_latest().unwrap().unwrap();
    assert!(p.exists());
    r.revert().unwrap();
    assert!(!p.exists());
}

#[test]
fn a_restore_for_a_backup_that_is_no_longer_the_latest_changes_nothing() {
    let (d, p) = copy_fixture();
    let doc = ProfileDoc::new(&p, &d.path().join("backups"));
    doc.apply(Op::SetText { id: "exp/0/b/1".into(), text: "First".into() }).unwrap();
    let first = doc.latest_backup().unwrap();
    doc.apply(Op::SetText { id: "exp/0/b/1".into(), text: "Second".into() }).unwrap();
    let now = std::fs::read(&p).unwrap();
    assert!(doc.restore_expecting(&first).is_err(), "another edit came after the backup the caller looked at");
    assert_eq!(std::fs::read(&p).unwrap(), now);
    let latest = doc.latest_backup().unwrap();
    doc.restore_expecting(&latest).unwrap().finish().unwrap();
    assert!(std::fs::read_to_string(&p).unwrap().contains("First"));
}

#[cfg(unix)]
#[test]
fn an_undo_whose_backup_cannot_be_removed_says_so_instead_of_failing_silently() {
    use std::os::unix::fs::PermissionsExt;
    let (d, p) = copy_fixture();
    let backups = d.path().join("backups");
    let doc = ProfileDoc::new(&p, &backups);
    doc.apply(Op::SetText { id: "exp/0/b/1".into(), text: "Changed".into() }).unwrap();
    std::fs::set_permissions(&backups, std::fs::Permissions::from_mode(0o500)).unwrap();
    let r = doc.undo();
    std::fs::set_permissions(&backups, std::fs::Permissions::from_mode(0o700)).unwrap();
    let msg = format!("{:#}", r.expect_err("the leftover backup is reported"));
    assert!(msg.contains("was undone") && msg.contains("remove"), "{msg}");
    assert!(!std::fs::read_to_string(&p).unwrap().contains("Changed"), "the profile itself was restored");
}

#[cfg(unix)]
#[test]
fn an_unreadable_backups_folder_is_reported_as_what_it_is() {
    use std::os::unix::fs::PermissionsExt;
    let (d, p) = copy_fixture();
    let backups = d.path().join("backups");
    let doc = ProfileDoc::new(&p, &backups);
    doc.apply(Op::SetText { id: "exp/0/b/1".into(), text: "Changed".into() }).unwrap();
    let latest = doc.latest_backup().unwrap();
    std::fs::set_permissions(&backups, std::fs::Permissions::from_mode(0o000)).unwrap();
    let r = doc.restore_expecting(&latest).map(drop);
    std::fs::set_permissions(&backups, std::fs::Permissions::from_mode(0o700)).unwrap();
    let msg = format!("{:#}", r.expect_err("the folder can't be read"));
    assert!(!msg.contains("changed again"), "not blamed on another edit: {msg}");
}

// ------------------------------------------------------------------ ask-claude-improve A5

use resume::profile_edit::{ApplyError, TextEdit};

fn backups(d: &std::path::Path) -> usize {
    std::fs::read_dir(d.join("backups")).map(|r| r.filter_map(Result::ok).filter(|e| e.path().extension().is_some_and(|x| x == "toml")).count()).unwrap_or(0)
}

fn edit(doc_path: &std::path::Path, id: &str, text: &str) -> TextEdit {
    TextEdit { id: id.into(), expected: resume::profile_edit::text_of(&load(doc_path), id).unwrap(), text: text.into() }
}

#[test]
fn apply_texts_makes_one_backup_and_undo_restores_every_item() {
    let (d, p) = copy_fixture();
    let before = std::fs::read_to_string(&p).unwrap();
    let doc = ProfileDoc::new(&p, &d.path().join("backups"));
    let edits = vec![edit(&p, "exp/0/b/1", "First **new** text"), edit(&p, "proj/0/b/0", "Second new text"), edit(&p, "summary/1", "Third new text.")];
    doc.apply_texts(&edits).unwrap();
    assert_eq!(backups(d.path()), 1, "one backup for the batch");
    let pr = load(&p);
    assert_eq!(pr.experience[0].bullets[1].text, "First **new** text");
    assert_eq!(pr.projects[0].bullets[0], "Second new text");
    assert_eq!(pr.summaries[1].text, "Third new text.");
    let after = std::fs::read_to_string(&p).unwrap();
    assert!(after.contains("# Master profile") && after.contains("# ----------------------------------------------------------------- EXPERIENCE"), "comments survive");
    let changed = before.lines().zip(after.lines()).filter(|(a, b)| a != b).count();
    assert_eq!(changed, 3, "only the three lines differ");
    assert!(doc.undo().unwrap());
    assert_eq!(std::fs::read_to_string(&p).unwrap(), before, "one undo restores all three");
}

#[test]
fn apply_texts_with_one_stale_id_writes_nothing() {
    let (d, p) = copy_fixture();
    let before = std::fs::read_to_string(&p).unwrap();
    let doc = ProfileDoc::new(&p, &d.path().join("backups"));
    let mut stale = edit(&p, "exp/0/b/2", "New");
    stale.expected = "Something the user no longer has".into();
    let err = doc.apply_texts(&[edit(&p, "exp/0/b/1", "Fine"), stale]).unwrap_err();
    assert!(matches!(&err, ApplyError::Stale(id) if id == "exp/0/b/2"), "{err}");
    assert_eq!(std::fs::read_to_string(&p).unwrap(), before, "byte-identical");
    assert_eq!(backups(d.path()), 0);
}

#[test]
fn apply_texts_rejects_empty_text_and_unknown_ids() {
    let (d, p) = copy_fixture();
    let doc = ProfileDoc::new(&p, &d.path().join("backups"));
    assert!(matches!(doc.apply_texts(&[edit(&p, "exp/0/b/1", "   ")]).unwrap_err(), ApplyError::Invalid(_)));
    let ghost = TextEdit { id: "exp/0/b/99".into(), expected: "x".into(), text: "y".into() };
    assert!(matches!(doc.apply_texts(&[ghost]).unwrap_err(), ApplyError::Invalid(_)));
    assert!(matches!(doc.apply_texts(&[]).unwrap_err(), ApplyError::Invalid(_)));
    assert_eq!(backups(d.path()), 0);
}

#[test]
fn a_skill_group_keeps_items_with_commas_inside_parentheses() {
    let (d, p) = copy_fixture();
    let doc = ProfileDoc::new(&p, &d.path().join("backups"));
    let current = resume::profile_edit::text_of(&load(&p), "skillgroup/1").unwrap();
    assert!(current.contains("statistics (regression, hypothesis testing, time series)"));
    let new = current.replacen("pandas, ", "", 1);
    doc.apply_texts(&[TextEdit { id: "skillgroup/1".into(), expected: current.clone(), text: new.clone() }]).unwrap();
    let items = &load(&p).skills[1].items;
    assert!(items.iter().any(|i| i == "statistics (regression, hypothesis testing, time series)"), "{items:?}");
    assert!(!items.iter().any(|i| i == "pandas"));
    assert_eq!(resume::profile_edit::text_of(&load(&p), "skillgroup/1").unwrap(), new);
}
