//! The `generated_documents` table (migration V5): round trips, filters and constraints.

use resume::generate::{DocKind, DocStatus, GenInput, GeneratedDocument, GuardReport};
use resume::store::migrations::MIGRATIONS;
use resume::store::Store;

fn doc(id: &str, kind: DocKind, app: Option<&str>, at: u64) -> GeneratedDocument {
    GeneratedDocument {
        id: id.into(),
        kind,
        app_id: app.map(str::to_string),
        job: "Acme Frontend".into(),
        inputs_hash: "00ff00ff00ff00ff".into(),
        inputs: GenInput { jd: "We need React.".into(), company: Some("Acme".into()), role: Some("Frontend Engineer".into()), questions: vec!["Why us?".into()] },
        body: "Dear Acme hiring team,\n\nBody.".into(),
        status: DocStatus::Draft,
        guard: GuardReport { ok: true, problem: None, polish_requested: true, polish_applied: false, polish_note: Some("Polish was discarded: it adds numbers".into()) },
        covered: vec!["React".into()],
        missing: vec!["Kubernetes".into()],
        notes: vec!["note".into()],
        items: vec![],
        polished: false,
        created_ms: at,
        updated_ms: at,
        approved_ms: None,
        edited_ms: None,
    }
}

#[test]
fn the_documents_migration_is_v5() {
    let m = MIGRATIONS.iter().find(|m| m.name == "generated_documents").expect("a generated_documents migration");
    assert_eq!(m.version, 5, "the generated_documents migration is V5");
    let store = Store::open_in_memory().unwrap();
    assert_eq!(store.schema_version().unwrap(), MIGRATIONS.last().unwrap().version);
}

#[test]
fn documents_round_trip_update_list_and_delete() {
    let store = Store::open_in_memory().unwrap();
    let r = store.documents();
    let a = doc("doc-1", DocKind::CoverLetter, Some("acme"), 1_000);
    let b = doc("doc-2", DocKind::InterviewPrep, None, 2_000);
    r.insert(&a).unwrap();
    r.insert(&b).unwrap();
    assert_eq!(r.get("doc-1").unwrap().as_ref(), Some(&a));
    assert_eq!(r.get("nope").unwrap(), None);
    let ids = |v: Vec<GeneratedDocument>| v.into_iter().map(|d| d.id).collect::<Vec<_>>();
    assert_eq!(ids(r.list(None, None).unwrap()), ["doc-2", "doc-1"], "newest first");
    assert_eq!(ids(r.list(Some(DocKind::CoverLetter), None).unwrap()), ["doc-1"]);
    assert_eq!(ids(r.list(None, Some("acme")).unwrap()), ["doc-1"]);
    let mut changed = a.clone();
    changed.status = DocStatus::Approved;
    changed.approved_ms = Some(3_000);
    changed.body = "New body.".into();
    changed.updated_ms = 3_000;
    changed.edited_ms = Some(2_500);
    assert!(r.update(&changed).unwrap());
    assert_eq!(r.get("doc-1").unwrap().unwrap(), changed);
    assert!(!r.update(&doc("missing", DocKind::Answers, None, 1)).unwrap());
    assert!(r.delete("doc-2").unwrap());
    assert!(!r.delete("doc-2").unwrap());
}

#[test]
fn the_table_refuses_unknown_kinds_and_statuses() {
    let store = Store::open_in_memory().unwrap();
    store.documents().insert(&doc("doc-1", DocKind::Answers, None, 1)).unwrap();
    assert!(store.conn().execute("UPDATE generated_documents SET status = 'sent' WHERE id = 'doc-1'", []).is_err(), "only draft or approved");
    assert!(store.conn().execute("UPDATE generated_documents SET kind = 'resume' WHERE id = 'doc-1'", []).is_err());
    assert!(store.conn().execute("UPDATE generated_documents SET covered = 'not json' WHERE id = 'doc-1'", []).is_err());
}
