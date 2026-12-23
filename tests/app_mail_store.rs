//! V16 (track-applications-from-gmail): the `app_mail` table and the `status` audit kind, added to
//! a V15 database with sample rows (every row kept), and the repository's round trip.

use resume::store::app_mail::{AiNote, AppMailRow, NewAppMail};
use resume::store::audit::AuditKind;
use resume::store::migrations::{self, MIGRATIONS};
use resume::store::Store;

#[test]
fn v16_keeps_every_v15_row_and_adds_app_mail() {
    let v16 = MIGRATIONS.iter().position(|m| m.name == "app_mail").expect("a migration named app_mail");
    assert_eq!(MIGRATIONS[v16].version, 16, "numbered after V15 job_index_search");
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    migrations::apply(&mut conn, &MIGRATIONS[..v16]).unwrap();
    conn.execute_batch(
        r#"
        INSERT INTO applications (id, job, slug, status, notes, created_ms, updated_ms, builds, downloads, jd_file, pdf, tex, match_pct, report_json)
        VALUES ('northwind-fe', 'Senior Frontend Engineer · Northwind Labs', 'northwind-fe', 'generated', '', 1, 2, 1, 0, 'jobs/a.txt', 'output/a.pdf', 'output/a.tex', 80.0, '{}'),
               ('globex-platform', 'Platform Engineer · Globex', 'globex-platform', 'applied', 'n', 3, 4, 1, 2, 'jobs/b.txt', 'output/b.pdf', 'output/b.tex', 70.0, '{}');
        INSERT INTO application_events (app_id, seq, at_ms, kind, detail) VALUES ('northwind-fe', 0, 1, 'built', '80.0% match'), ('globex-platform', 0, 3, 'built', '70.0% match'), ('globex-platform', 1, 4, 'status', 'generated -> applied');
        INSERT INTO audit_log (at_ms, kind, summary, target, outcome, auto) VALUES (10, 'send', 'Email sent for application globex-platform', 'e-1', 'ok', 0), (11, 'web', 'Searched the web', NULL, 'ok', 1), (12, 'apply', 'Auto-apply submitted', 'globex-platform', 'pending', 0);
        INSERT INTO settings (key, value, updated_ms) VALUES ('mail', '{"email":"jordan.sample@example.com"}', 0);
        "#,
    )
    .unwrap();
    let audit_before: String = conn.query_row("SELECT json_group_array(json_array(id, at_ms, kind, summary, target, outcome, auto)) FROM (SELECT * FROM audit_log ORDER BY id)", [], |r| r.get(0)).unwrap();
    let apps_before: String = conn.query_row("SELECT json_group_array(json_array(id, status, notes, created_ms, downloads)) FROM (SELECT * FROM applications ORDER BY id)", [], |r| r.get(0)).unwrap();
    drop(conn);

    let store = Store::open(&path).unwrap();
    let latest = MIGRATIONS.last().unwrap().version;
    assert_eq!(store.schema_version().unwrap(), latest);
    let audit_after: String = store.conn().query_row("SELECT json_group_array(json_array(id, at_ms, kind, summary, target, outcome, auto)) FROM (SELECT * FROM audit_log ORDER BY id)", [], |r| r.get(0)).unwrap();
    assert_eq!(audit_before, audit_after, "audit rows unchanged");
    let apps_after: String = store.conn().query_row("SELECT json_group_array(json_array(id, status, notes, created_ms, downloads)) FROM (SELECT * FROM applications ORDER BY id)", [], |r| r.get(0)).unwrap();
    assert_eq!(apps_before, apps_after, "application rows unchanged");
    let n = |sql: &str| store.conn().query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(n("SELECT count(*) FROM application_events"), 3);
    assert_eq!(n("SELECT count(*) FROM app_mail"), 0);
    // The new audit kind is accepted, and new ids continue after the old ones.
    let id = store.audit().record(AuditKind::Status, "From Gmail: a mission moved", Some("northwind-fe")).unwrap();
    assert!(id > 3);
    // The audit index survives the rebuild.
    assert_eq!(n("SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = 'audit_log_by_kind'"), 1);
    drop(store);
    let store = Store::open(&path).unwrap();
    assert_eq!(store.schema_version().unwrap(), latest, "re-opening changes nothing");
}

fn new_row(message_id: &str, app_id: Option<&str>) -> NewAppMail {
    NewAppMail {
        message_id: message_id.into(),
        from_domain: "hire.lever.co".into(),
        subject: "Thanks for applying to Globex!".into(),
        received_ms: 1_000,
        kind: "ack".into(),
        cues: vec!["thanks for applying".into()],
        snippet: "Thanks for applying for the Platform Engineer position".into(),
        by_claude: false,
        app_id: app_id.map(str::to_string),
        candidates: vec![],
        state: "moved".into(),
        from_status: Some("generated".into()),
        to_status: Some("applied".into()),
        at_ms: 2_000,
    }
}

#[test]
fn the_repository_round_trips_and_deduplicates() {
    let store = Store::open_in_memory().unwrap();
    store
        .conn()
        .execute_batch("INSERT INTO applications (id, job, slug, status, notes, created_ms, updated_ms, builds, downloads, jd_file, pdf, tex, match_pct, report_json) VALUES ('globex-platform', 'Platform Engineer · Globex', 'globex-platform', 'generated', '', 1, 2, 1, 0, 'a', 'b', 'c', 0, '{}');")
        .unwrap();
    let repo = store.app_mail();
    let id = repo.insert(&new_row("<a@x>", Some("globex-platform"))).unwrap();
    assert!(repo.seen("<a@x>").unwrap());
    assert!(!repo.seen("<b@x>").unwrap());
    assert!(repo.insert(&new_row("<a@x>", None)).is_err(), "one row per Message-ID");
    let r: AppMailRow = repo.get(id).unwrap().unwrap();
    assert_eq!(r.cues, vec!["thanks for applying".to_string()]);
    assert_eq!(r.state, "moved");
    assert_eq!(r.read_ms, None);
    assert_eq!(repo.unread().unwrap(), 1);
    repo.set_state(id, "undone", 3_000).unwrap();
    assert_eq!(repo.get(id).unwrap().unwrap().state, "undone");
    repo.mark_read(id, 4_000).unwrap();
    assert_eq!(repo.unread().unwrap(), 0);
    // A skipped row is not listed.
    let mut skip = new_row("<s@x>", None);
    skip.state = "skipped".into();
    repo.insert(&skip).unwrap();
    assert_eq!(repo.list(50).unwrap().len(), 1);
    // Deleting the mission keeps the row, unlinked.
    store.conn().execute("DELETE FROM applications WHERE id = 'globex-platform'", []).unwrap();
    assert_eq!(repo.get(id).unwrap().unwrap().app_id, None);
}

#[test]
fn v17_adds_the_ai_match_columns_and_keeps_every_app_mail_row() {
    let v17 = MIGRATIONS.iter().position(|m| m.name == "app_mail_ai").expect("a migration named app_mail_ai");
    assert_eq!(MIGRATIONS[v17].version, 17, "numbered after V16 app_mail");
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    migrations::apply(&mut conn, &MIGRATIONS[..v17]).unwrap();
    conn.execute_batch(
        r#"
        INSERT INTO applications (id, job, slug, status, notes, created_ms, updated_ms, builds, downloads, jd_file, pdf, tex, match_pct, report_json)
        VALUES ('umbrella-data', 'Data Engineer · Umbrella Works', 'umbrella-data', 'generated', '', 1, 2, 1, 0, 'jobs/a.txt', 'output/a.pdf', 'output/a.tex', 80.0, '{}');
        INSERT INTO app_mail (message_id, from_domain, subject, received_ms, kind, state, created_ms, updated_ms)
        VALUES ('<a@myworkday.com>', 'myworkday.com', 'We received your application', 5, 'ack', 'unmatched', 5, 5),
               ('<b@greenhouse.io>', 'greenhouse.io', 'Thanks', 4, 'ack', 'moved', 4, 4);
        "#,
    )
    .unwrap();
    drop(conn);
    let store = Store::open(&path).unwrap();
    let repo = store.app_mail();
    let rows = repo.list(10).unwrap();
    assert_eq!(rows.len(), 2, "every row kept");
    assert!(rows.iter().all(|r| r.ai_state.is_none() && r.ai_confidence.is_none() && r.ai_reason.is_empty()));
    // The 30-day agent read (gmail-agent-pipeline) sees only the rule-only Unmatched row, and never
    // again once an AI read it.
    let backlog = repo.backfill_ids().unwrap();
    assert_eq!(backlog.into_iter().collect::<Vec<_>>(), ["<a@myworkday.com>"]);
    let id = rows.iter().find(|r| r.message_id == "<a@myworkday.com>").unwrap().id;
    repo.set_ai(id, &AiNote { state: "suggested", app_id: Some("umbrella-data".into()), confidence: Some(0.72), reason: "Umbrella Works is named.".into() }).unwrap();
    let r = repo.get(id).unwrap().unwrap();
    assert_eq!((r.ai_state.as_deref(), r.ai_app_id.as_deref(), r.ai_confidence, r.ai_reason.as_str()), (Some("suggested"), Some("umbrella-data"), Some(0.72), "Umbrella Works is named."));
    assert!(repo.backfill_ids().unwrap().is_empty());
    // The checks hold: an unknown state or a confidence over 1 is refused by the table itself.
    assert!(store.conn().execute("UPDATE app_mail SET ai_state = 'maybe' WHERE id = ?1", [id]).is_err());
    assert!(store.conn().execute("UPDATE app_mail SET ai_confidence = 1.5 WHERE id = ?1", [id]).is_err());
    // A deleted mission unlinks the suggestion.
    store.conn().execute("DELETE FROM applications WHERE id = 'umbrella-data'", []).unwrap();
    assert_eq!(repo.get(id).unwrap().unwrap().ai_app_id, None);
}
