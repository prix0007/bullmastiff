//! Letters of recommendation: recommenders, evidence-only composition, approval, and LaTeX rendering.

use resume::lor::{compose_letter, render_tex, LetterContext, LetterStatus, Lor, NewRecommender};
use resume::profile::Profile;
use resume::store::SharedStore;
use std::path::PathBuf;

fn profile() -> Profile {
    Profile::load(&PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/profile.toml")).unwrap()
}

fn rec(evidence: Vec<String>, notes: &str) -> NewRecommender {
    NewRecommender {
        name: "Alex Kim".into(),
        title: "Engineering Manager".into(),
        org: "Northwind Analytics".into(),
        email: "alex@northwind.example".into(),
        relationship: "Jordan's engineering manager on the Ledgerline team".into(),
        known_since: "2023".into(),
        notes: notes.into(),
        evidence,
    }
}

fn tmp() -> (tempfile::TempDir, PathBuf) {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("resume.db");
    (d, p)
}

/// Letters over their own connection to the database at `p` (reopening sees what was committed).
fn open(p: &std::path::Path) -> anyhow::Result<Lor> {
    Lor::load(SharedStore::open(p)?)
}

/// Letters over a private in-memory database.
fn fresh() -> Lor {
    Lor::load(SharedStore::in_memory().unwrap()).unwrap()
}

#[test]
fn profile_bullets_have_stable_addressable_ids() {
    let p = profile();
    let cat = p.bullet_catalog();
    assert!(cat.len() > 10);
    let first = &cat[0];
    assert_eq!(first.id, "exp/0/b/0");
    assert!(first.section.contains("Senior Data Analyst") && first.section.contains("Northwind Analytics"), "{}", first.section);
    assert!(cat.iter().any(|b| b.id.starts_with("proj/")));
    assert_eq!(p.bullet_text("exp/0/b/0").as_deref(), Some(first.text.as_str()));
    assert!(p.bullet_text("exp/99/b/0").is_none());
    assert!(cat.iter().all(|b| !b.text.contains("**")), "plain text, no markup");
}

#[test]
fn recommenders_are_validated_and_persisted() {
    let (_d, path) = tmp();
    let p = profile();
    let ev = vec![p.bullet_catalog()[0].id.clone()];
    let id = {
        let mut l = open(&path).unwrap();
        let mut bad = rec(ev.clone(), "");
        bad.email = "not-an-email".into();
        assert!(l.add_recommender(bad, &p).is_err());
        let mut bad = rec(ev.clone(), "");
        bad.name = "Alex\nKim".into();
        assert!(l.add_recommender(bad, &p).is_err());
        assert!(l.add_recommender(rec(vec!["exp/99/b/0".into()], ""), &p).is_err(), "evidence must be real profile bullets");
        l.add_recommender(rec(ev.clone(), ""), &p).unwrap().id
    };
    let l = open(&path).unwrap();
    assert_eq!(l.recommender(&id).unwrap().name, "Alex Kim");
    assert!(resume::tracker::valid_id(&id));
}

#[test]
fn letters_use_only_the_chosen_evidence_and_notes() {
    let p = profile();
    let cat = p.bullet_catalog();
    let picked = vec![cat[1].text.clone(), cat[3].text.clone()];
    let mut l = fresh();
    let r = l
        .add_recommender(rec(vec![cat[1].id.clone(), cat[3].id.clone()], "He mentored two new hires and ran our hiring loop."), &p)
        .unwrap();
    let body = compose_letter(&LetterContext {
        candidate_name: "Jordan Sample".into(),
        recommender: r.clone(),
        evidence: picked.clone(),
        role: Some("Senior Frontend Engineer".into()),
        company: Some("Acme".into()),
        addressee: "Dear Hiring Committee".into(),
    })
    .unwrap();
    for want in ["Dear Hiring Committee,", "Jordan Sample", "Senior Frontend Engineer", "Acme", "Engineering Manager", "Northwind Analytics", "since 2023", "engineering manager on the Ledgerline team", "alex@northwind.example", "Alex Kim"] {
        assert!(body.contains(want), "missing {want:?}:\n{body}");
    }
    for e in &picked {
        assert!(body.contains(e.as_str()), "evidence verbatim: {e}");
    }
    assert!(body.contains("He mentored two new hires and ran our hiring loop."), "notes verbatim");
    // Bullets that weren't picked never appear.
    assert!(!body.contains(cat[0].text.as_str()));

    // No evidence and no notes: nothing true to say, so refuse.
    let mut bare = r.clone();
    bare.notes = String::new();
    let err = compose_letter(&LetterContext {
        candidate_name: "Jordan Sample".into(),
        recommender: bare,
        evidence: vec![],
        role: None,
        company: None,
        addressee: "To whom it may concern".into(),
    })
    .unwrap_err();
    assert!(err.to_string().contains("evidence"), "{err}");
}

#[test]
fn editing_an_approved_letter_revokes_the_approval() {
    let p = profile();
    let cat = p.bullet_catalog();
    let (_d, path) = tmp();
    let mut l = open(&path).unwrap();
    let r = l.add_recommender(rec(vec![cat[0].id.clone()], ""), &p).unwrap();
    let letter = l.create_letter(&r.id, Some("acme-frontend"), "Dear Hiring Committee", "Body text").unwrap();
    assert_eq!(letter.status, LetterStatus::Draft);
    l.mark_sent_for_review(&letter.id, 10).unwrap();
    l.approve(&letter.id, 20).unwrap();
    assert_eq!(l.letter(&letter.id).unwrap().status, LetterStatus::Approved);
    l.update_letter(&letter.id, "Dear Hiring Committee", "Changed body").unwrap();
    let after = l.letter(&letter.id).unwrap();
    assert_eq!(after.status, LetterStatus::Draft, "changed text needs a fresh approval");
    assert!(after.approved_ms.is_none());
    assert!(l.update_letter(&letter.id, "x\ny", "b").is_err(), "addressee is one line");
}

#[test]
fn rendering_escapes_text_and_watermarks_unapproved_drafts() {
    let p = profile();
    let cat = p.bullet_catalog();
    let mut l = fresh();
    let r = l.add_recommender(rec(vec![cat[0].id.clone()], ""), &p).unwrap();
    let letter = l
        .create_letter(&r.id, None, "Dear Committee", "Paragraph with 100% & $5 \\input{x}.\n\n- Shipped A\n- Shipped B\n\nSincerely,\nAlex Kim")
        .unwrap();
    let tex = render_tex(&letter, &r, "Jordan Sample", "5 December 2026", false);
    assert!(tex.contains("DRAFT prepared by Jordan Sample for Alex Kim"), "draft watermark");
    assert!(tex.contains(r"100\% \& \$5 \textbackslash{}input\{x\}"), "escaped: {tex}");
    assert!(tex.contains(r"\begin{itemize}") && tex.contains(r"\item Shipped A"), "dash lines become a list");
    assert!(tex.contains("Engineering Manager") && tex.contains("Northwind Analytics") && tex.contains("5 December 2026"));
    let approved = render_tex(&letter, &r, "Jordan Sample", "5 December 2026", true);
    assert!(!approved.contains("DRAFT"), "approved letters carry no watermark");
}

#[test]
fn changing_the_recommender_or_text_revokes_approval_and_drops_the_old_pdf() {
    let p = profile();
    let cat = p.bullet_catalog();
    let (_d, path) = tmp();
    let mut l = open(&path).unwrap();
    let r = l.add_recommender(rec(vec![cat[0].id.clone()], ""), &p).unwrap();
    let letter = l.create_letter(&r.id, None, "Dear Committee", "Body").unwrap();
    l.approve(&letter.id, 5).unwrap();
    l.set_pdf(&letter.id, std::path::Path::new("/tmp/x.pdf")).unwrap();
    let mut changed = rec(vec![cat[0].id.clone()], "");
    changed.title = "VP Engineering".into();
    l.update_recommender(&r.id, changed, &p).unwrap();
    let after = l.letter(&letter.id).unwrap();
    assert_eq!(after.status, LetterStatus::Draft, "letterhead changed: approval revoked");
    assert!(after.pdf.is_none());

    l.approve(&letter.id, 6).unwrap();
    l.set_pdf(&letter.id, std::path::Path::new("/tmp/x.pdf")).unwrap();
    l.update_letter(&letter.id, "Dear Committee", "New body").unwrap();
    assert!(l.letter(&letter.id).unwrap().pdf.is_none(), "stale PDF dropped on edit");
}

#[test]
fn evidence_is_deduplicated_and_bounded() {
    let p = profile();
    let id = p.bullet_catalog()[0].id.clone();
    let mut l = fresh();
    let r = l.add_recommender(rec(vec![id.clone(), id.clone(), id.clone()], ""), &p).unwrap();
    assert_eq!(r.evidence, vec![id.clone()]);
    assert!(l.add_recommender(rec(vec![id; 51], ""), &p).is_err(), "at most 50 evidence ids");
}

#[test]
fn square_brackets_cannot_inject_latex_optional_arguments() {
    let p = profile();
    let mut l = fresh();
    let mut r = rec(vec![p.bullet_catalog()[0].id.clone()], "");
    r.title = "[30cm] Manager".into();
    let r = l.add_recommender(r, &p).unwrap();
    let letter = l.create_letter(&r.id, None, "Dear Committee", "Intro\n[-5cm] moved\n\n- [SIGNED] item").unwrap();
    let tex = render_tex(&letter, &r, "Jordan Sample", "5 December 2026", false);
    assert!(!tex.contains("\\\\\n[") && !tex.contains("\\item ["), "{tex}");
    assert!(tex.contains("{[}30cm{]}") && tex.contains("{[}SIGNED{]}"), "{tex}");
}

#[test]
fn every_change_is_written_through_and_survives_a_reopen() {
    let (_d, path) = tmp();
    let p = profile();
    let ev = vec![p.bullet_catalog()[0].id.clone()];
    let (rec_id, kept, dropped) = {
        let mut l = open(&path).unwrap();
        let r = l.add_recommender(rec(ev.clone(), "notes"), &p).unwrap();
        let other = l.add_recommender(rec(vec![], ""), &p).unwrap();
        let kept = l.create_letter(&r.id, Some("acme-frontend"), "Dear Acme", "Body one").unwrap();
        let dropped = l.create_letter(&r.id, None, "Dear Someone", "Body two").unwrap();
        l.mark_sent_for_review(&kept.id, 10).unwrap();
        l.approve(&kept.id, 20).unwrap();
        l.set_pdf(&kept.id, std::path::Path::new("output/letters/x.pdf")).unwrap();
        l.delete_letter(&dropped.id).unwrap();
        let theirs = l.create_letter(&other.id, None, "Dear Other", "Body three").unwrap();
        l.remove_recommender(&other.id).unwrap();
        assert!(l.letter(&theirs.id).is_none());
        (r.id, kept.id, dropped.id)
    };
    let l = open(&path).unwrap();
    assert_eq!(l.recommenders().len(), 1);
    assert_eq!(l.recommender(&rec_id).unwrap().notes, "notes");
    assert_eq!(l.letters().len(), 1, "the deleted letter and the removed recommender's letter are gone");
    let k = l.letter(&kept).unwrap();
    assert_eq!(k.status, LetterStatus::Approved);
    assert_eq!((k.sent_for_review_ms, k.approved_ms), (Some(10), Some(20)));
    assert_eq!(k.pdf.as_deref(), Some(std::path::Path::new("output/letters/x.pdf")));
    assert!(l.letter(&dropped).is_none());
}

#[test]
fn a_failed_write_rolls_back_memory_and_the_database() {
    let store = SharedStore::in_memory().unwrap();
    let mut l = Lor::load(store.clone()).unwrap();
    let p = profile();
    let r = l.add_recommender(rec(vec![], ""), &p).unwrap();
    let letter = l.create_letter(&r.id, None, "Dear A", "Body").unwrap();
    l.approve(&letter.id, 5).unwrap();
    store
        .with(|s| Ok(s.conn().execute_batch("CREATE TRIGGER no_letters BEFORE UPDATE ON letters BEGIN SELECT RAISE(ABORT, 'disk full'); END;")?))
        .unwrap();
    // Changing the letterhead revokes approval of every letter: neither half may be kept alone.
    let mut changed = rec(vec![], "");
    changed.name = "Alex B. Kim".into();
    assert!(l.update_recommender(&r.id, changed, &p).is_err());
    assert_eq!(l.recommender(&r.id).unwrap().name, "Alex Kim", "memory rolled back");
    assert_eq!(l.letter(&letter.id).unwrap().status, LetterStatus::Approved);
    let stored = store.with(|s| s.letters().recommender(&r.id)).unwrap().unwrap();
    assert_eq!(stored.name, "Alex Kim", "the recommender update was rolled back with the letter update");
    assert!(l.update_letter(&letter.id, "Dear B", "Body").is_err());
    assert_eq!(l.letter(&letter.id).unwrap().addressee, "Dear A");
}

// ------------------------------------------------------------------ ask-claude-improve A4

fn letter_with(l: &mut Lor) -> resume::lor::Letter {
    let p = profile();
    let r = l.add_recommender(rec(vec![p.bullet_catalog()[0].id.clone()], ""), &p).unwrap();
    l.create_letter(&r.id, None, "Dear Team", "Dear Team,\n\nJordan ships fast.\n\nSincerely,\nAlex Kim").unwrap()
}

#[test]
fn improvement_with_a_stale_version_changes_nothing() {
    let mut l = fresh();
    let letter = letter_with(&mut l);
    let err = l.apply_improvement(&letter.id, letter.updated_ms - 1, "Dear Team,\n\nJordan ships quickly.").unwrap_err();
    assert!(matches!(err, resume::lor::ImproveWriteError::Stale), "{err}");
    let now = l.letter(&letter.id).unwrap();
    assert_eq!(now.body, letter.body);
    assert_eq!(now.updated_ms, letter.updated_ms);
    assert!(matches!(l.apply_improvement("lor-nope", 1, "x").unwrap_err(), resume::lor::ImproveWriteError::NotFound));
}

#[test]
fn improving_an_approved_letter_makes_it_a_polished_draft_without_its_pdf() {
    let (_d, path) = tmp();
    let mut l = open(&path).unwrap();
    let letter = letter_with(&mut l);
    l.set_pdf(&letter.id, std::path::Path::new("output/letters/x.pdf")).unwrap();
    l.approve(&letter.id, 42).unwrap();
    let new_body = "Dear Team,\n\nJordan ships quickly.\n\nSincerely,\nAlex Kim";
    let applied = l.apply_improvement(&letter.id, letter.updated_ms, new_body).unwrap();
    assert_eq!(applied.previous_status, LetterStatus::Approved);
    let a = &applied.letter;
    assert_eq!(a.body, new_body);
    assert_eq!(a.status, LetterStatus::Draft);
    assert_eq!(a.approved_ms, None);
    assert!(a.pdf.is_none());
    assert!(a.polished);
    assert!(a.updated_ms > letter.updated_ms);
    let reread = open(&path).unwrap();
    let r = reread.letter(&letter.id).unwrap();
    assert_eq!((r.body.as_str(), r.status, r.polished), (new_body, LetterStatus::Draft, true), "persisted");
}

#[test]
fn improving_a_letter_sent_for_review_keeps_the_review_time() {
    let mut l = fresh();
    let letter = letter_with(&mut l);
    l.mark_sent_for_review(&letter.id, 77).unwrap();
    let applied = l.apply_improvement(&letter.id, letter.updated_ms, "Dear Team,\n\nJordan ships well.").unwrap();
    assert_eq!(applied.previous_status, LetterStatus::SentForReview);
    assert_eq!(applied.letter.status, LetterStatus::Draft);
    assert_eq!(applied.letter.sent_for_review_ms, Some(77));
}

#[test]
fn undoing_an_improvement_restores_the_body_and_never_the_approval() {
    let mut l = fresh();
    let letter = letter_with(&mut l);
    l.approve(&letter.id, 42).unwrap();
    let applied = l.apply_improvement(&letter.id, letter.updated_ms, "Dear Team,\n\nJordan ships quickly.").unwrap();
    let undone = l.undo_improvement(&letter.id, applied.letter.updated_ms, &letter.body).unwrap();
    assert_eq!(undone.body, letter.body);
    assert_eq!(undone.status, LetterStatus::Draft);
    assert_eq!(undone.approved_ms, None);
    assert!(undone.updated_ms > applied.letter.updated_ms);
}

#[test]
fn undo_after_a_manual_edit_is_stale() {
    let mut l = fresh();
    let letter = letter_with(&mut l);
    let applied = l.apply_improvement(&letter.id, letter.updated_ms, "Dear Team,\n\nJordan ships quickly.").unwrap();
    l.update_letter(&letter.id, "Dear Team", "Dear Team,\n\nHand edit.").unwrap();
    let err = l.undo_improvement(&letter.id, applied.letter.updated_ms, &letter.body).unwrap_err();
    assert!(matches!(err, resume::lor::ImproveWriteError::Stale));
    assert_eq!(l.letter(&letter.id).unwrap().body, "Dear Team,\n\nHand edit.");
}

#[test]
fn an_improvement_must_be_a_valid_body() {
    let mut l = fresh();
    let letter = letter_with(&mut l);
    assert!(matches!(l.apply_improvement(&letter.id, letter.updated_ms, "  ").unwrap_err(), resume::lor::ImproveWriteError::Invalid(_)));
}
