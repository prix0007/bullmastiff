//! Audit log repository (P6 T1): append-only entries for sends, approvals, profile edits, imports,
//! exports and deletes; newest first with a kind filter and a cursor; no contact data or bodies.
//! Every test uses its own temporary or in-memory database (never data/).

use resume::store::audit::{AuditKind, AuditOutcome, MAX_PAGE, MAX_SUMMARY};
use resume::store::migrations::MIGRATIONS;
use resume::store::Store;

fn store() -> Store {
    Store::open_in_memory().unwrap()
}

#[test]
fn the_audit_log_migration_is_v7() {
    let m = MIGRATIONS.iter().find(|m| m.name == "audit_log").expect("an audit_log migration");
    assert_eq!(m.version, 7, "the audit log is V7, after the scheduler (V4) and generated documents (V5, V6)");
    let s = store();
    let has: bool = s.conn().query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'audit_log')", [], |r| r.get(0)).unwrap();
    assert!(has);
}

#[test]
fn record_and_read_back_newest_first() {
    let s = store();
    let a = s.audit().record(AuditKind::Send, "Email sent for application acme", Some("e1")).unwrap();
    let b = s.audit().record(AuditKind::Approval, "Letter approved", Some("l1")).unwrap();
    let c = s.audit().record(AuditKind::ProfileEdit, "Profile edit: set_text exp/0/b/0", Some("exp/0/b/0")).unwrap();
    assert!(a < b && b < c, "ids increase");
    let page = s.audit().page(None, None, 10).unwrap();
    let ids: Vec<i64> = page.entries.iter().map(|e| e.id).collect();
    assert_eq!(ids, vec![c, b, a], "newest first");
    assert_eq!(page.next_cursor, None, "everything fit on one page");
    let first = &page.entries[2];
    assert_eq!(first.kind, AuditKind::Send);
    assert_eq!(first.outcome, AuditOutcome::Ok);
    assert_eq!(first.target.as_deref(), Some("e1"));
    assert_eq!(first.summary, "Email sent for application acme");
    assert!(first.at_ms > 0);
}

#[test]
fn filter_by_kind_and_page_with_a_cursor() {
    let s = store();
    let mut sends = vec![];
    for i in 0..5 {
        sends.push(s.audit().record(AuditKind::Send, &format!("Email {i} sent"), None).unwrap());
        s.audit().record(AuditKind::Export, "Data exported", None).unwrap();
    }
    sends.reverse();
    let p1 = s.audit().page(Some(AuditKind::Send), None, 2).unwrap();
    assert_eq!(p1.entries.iter().map(|e| e.id).collect::<Vec<_>>(), sends[0..2]);
    assert!(p1.entries.iter().all(|e| e.kind == AuditKind::Send));
    let p2 = s.audit().page(Some(AuditKind::Send), p1.next_cursor, 2).unwrap();
    assert_eq!(p2.entries.iter().map(|e| e.id).collect::<Vec<_>>(), sends[2..4]);
    let p3 = s.audit().page(Some(AuditKind::Send), p2.next_cursor, 2).unwrap();
    assert_eq!(p3.entries.iter().map(|e| e.id).collect::<Vec<_>>(), sends[4..5]);
    assert_eq!(p3.next_cursor, None, "the last page has no cursor");
    assert_eq!(s.audit().page(None, None, 100).unwrap().entries.len(), 10);
}

#[test]
fn page_size_is_bounded() {
    let s = store();
    for _ in 0..(MAX_PAGE + 5) {
        s.audit().record(AuditKind::Import, "Imported", None).unwrap();
    }
    assert_eq!(s.audit().page(None, None, 10_000).unwrap().entries.len(), MAX_PAGE);
    assert_eq!(s.audit().page(None, None, 0).unwrap().entries.len(), 1, "a zero limit still returns one entry");
}

#[test]
fn a_pending_send_is_finished_once() {
    let s = store();
    let id = s.audit().begin(AuditKind::Send, "Email sent for application acme", Some("e1")).unwrap();
    assert_eq!(s.audit().page(None, None, 1).unwrap().entries[0].outcome, AuditOutcome::Pending);
    s.audit().finish(id, AuditOutcome::Failed).unwrap();
    assert_eq!(s.audit().page(None, None, 1).unwrap().entries[0].outcome, AuditOutcome::Failed);
    assert!(s.audit().finish(id, AuditOutcome::Ok).is_err(), "a finished entry never changes again");
    let done = s.audit().record(AuditKind::Export, "Data exported", None).unwrap();
    assert!(s.audit().finish(done, AuditOutcome::Failed).is_err(), "only pending entries can be finished");
}

#[test]
fn summaries_hold_no_contact_details_and_stay_short() {
    let s = store();
    assert!(s.audit().record(AuditKind::Send, "Email sent to jane@example.com", None).is_err(), "no email addresses");
    assert!(s.audit().record(AuditKind::Send, "  ", None).is_err(), "not empty");
    assert!(s.audit().record(AuditKind::Send, "x", Some("jane@example.com")).is_err(), "targets are ids, not addresses");
    let id = s.audit().record(AuditKind::Send, &format!("line one\nline two {}", "y".repeat(500)), None).unwrap();
    let e = s.audit().page(None, None, 1).unwrap().entries.into_iter().find(|e| e.id == id).unwrap();
    assert!(!e.summary.contains('\n'), "one line");
    assert!(e.summary.chars().count() <= MAX_SUMMARY, "{}", e.summary.len());
}

#[test]
fn kinds_round_trip_by_name() {
    for (k, name) in [
        (AuditKind::Send, "send"),
        (AuditKind::Approval, "approval"),
        (AuditKind::ProfileEdit, "profile_edit"),
        (AuditKind::Import, "import"),
        (AuditKind::Export, "export"),
        (AuditKind::Delete, "delete"),
    ] {
        assert_eq!(k.as_str(), name);
        assert_eq!(AuditKind::parse(name), Some(k));
    }
    assert_eq!(AuditKind::parse("nope"), None);
}

#[test]
fn audit_entries_persist_across_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    let id = Store::open(&path).unwrap().audit().record(AuditKind::Delete, "Everything deleted", None).unwrap();
    let again = Store::open(&path).unwrap();
    assert_eq!(again.audit().page(None, None, 5).unwrap().entries[0].id, id);
}
