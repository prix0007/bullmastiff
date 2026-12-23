//! add-auto-apply A1 (design D20, D22, D25): the V8 migration, the `apply_attempts` repository,
//! the `apply` audit kind and `Tracker::record_applied`. Every test runs on its own temporary or
//! in-memory database (never data/), with fictional data only.

use resume::engine::Report;
use resume::store::apply::{FieldSummary, Finish, NewAttempt};
use resume::store::audit::{AuditKind, AuditOutcome};
use resume::store::migrations::{self, MIGRATIONS};
use resume::store::{privacy, SharedStore, Store};
use resume::tracker::{BuildRecord, Status, Tracker};
use serde_json::json;
use std::path::PathBuf;

fn build(slug: &str) -> BuildRecord {
    BuildRecord {
        job: slug.replace('-', " "),
        slug: slug.into(),
        jd_file: PathBuf::from(format!("jobs/{slug}.txt")),
        pdf: PathBuf::from(format!("output/Jordan-{slug}-Resume.pdf")),
        tex: PathBuf::from(format!("output/Jordan-{slug}-Resume.tex")),
        report: Report { match_pct: 70.0, ..Default::default() },
    }
}

fn attempt<'a>(id: &'a str, app: &'a str, started_ms: u64) -> NewAttempt<'a> {
    NewAttempt {
        id,
        app_id: app,
        ats: "greenhouse",
        listing_url: "https://job-boards.greenhouse.io/demo-robotics/jobs/4001",
        target_host: "job-boards.greenhouse.io",
        state: "detecting",
        started_ms,
    }
}

/// A store with one application (the attempts' parent row).
fn with_app(id: &str) -> (SharedStore, Tracker) {
    let shared = SharedStore::in_memory().unwrap();
    let mut t = Tracker::load(shared.clone()).unwrap();
    t.record_build(build(id)).unwrap();
    (shared, t)
}

#[test]
fn the_auto_apply_migration_is_v8_after_the_audit_log() {
    let m = MIGRATIONS.iter().find(|m| m.name == "auto_apply").expect("a V8 auto_apply migration");
    assert_eq!(m.version, 8);
    assert_eq!(MIGRATIONS.len(), 24, "the list stays strict 1..n (add-assistant V9 audit_web, V10 contacts_company, add-assistant-auto-accept V11 audit_auto, harden-assistant V12 assistant_threads, job-index V13 job_index, apply-agent V14 apply_generic, job-index V15 job_index_search, track-applications-from-gmail V16 app_mail, gmail-ai-match V17 app_mail_ai, gmail-match-company V18 mission_company, gmail-ack-flow V19 app_mail_ask, desktop-ai-provider V20 ai_usage and V21 notifications_ai_limit, gmail-agent-pipeline V22 mail_agent, jd-title-headline V23 mission_role, pipeline-card-details V24 app_mail_dates after it)");
    assert_eq!(MIGRATIONS[8].name, "audit_web");
    assert_eq!(MIGRATIONS[9].name, "contacts_company");
    assert_eq!(MIGRATIONS[10].name, "audit_auto");
    assert_eq!(MIGRATIONS[11].name, "assistant_threads");
    assert_eq!(MIGRATIONS[12].name, "job_index");
}

#[test]
fn a_v7_database_migrates_with_its_audit_rows_byte_identical() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    let rows_v7: Vec<(i64, i64, String, String, Option<String>, String)>;
    {
        let mut conn = rusqlite::Connection::open(&path).unwrap();
        migrations::apply(&mut conn, &MIGRATIONS[..7]).unwrap();
        conn.execute_batch(
            "INSERT INTO audit_log (at_ms, kind, summary, target, outcome) VALUES (1, 'send', 'Email sent for application demo', 'e1', 'ok');
             INSERT INTO audit_log (at_ms, kind, summary, target, outcome) VALUES (2, 'approval', 'Cover letter approved', NULL, 'pending');
             INSERT INTO audit_log (at_ms, kind, summary, target, outcome) VALUES (3, 'delete', 'Deleted all data (9 rows)', NULL, 'failed');",
        )
        .unwrap();
        // A gap in the ids must survive too.
        conn.execute("DELETE FROM audit_log WHERE id = 2", []).unwrap();
        conn.execute("INSERT INTO audit_log (at_ms, kind, summary, target, outcome) VALUES (4, 'export', 'Exported all data', NULL, 'ok')", []).unwrap();
        let err = conn.execute("INSERT INTO audit_log (at_ms, kind, summary, outcome) VALUES (5, 'apply', 'x', 'ok')", []);
        assert!(err.is_err(), "V7 refuses the apply kind");
        rows_v7 = dump(&conn);
        assert_eq!(rows_v7.len(), 3);
    }
    let store = Store::open(&path).unwrap();
    assert_eq!(store.schema_version().unwrap(), MIGRATIONS.last().unwrap().version);
    assert_eq!(dump(store.conn()), rows_v7, "every audit row keeps its id, time, kind, summary, target and outcome");
    let id = store.audit().record(AuditKind::Apply, "Applied to Demo Robotics via Greenhouse (job-boards.greenhouse.io): 3 fields: 3 profile", Some("demo")).unwrap();
    assert!(id > rows_v7.last().unwrap().0, "new ids continue after the old ones ({id})");
    let page = store.audit().page(Some(AuditKind::Apply), None, 10).unwrap();
    assert_eq!(page.entries.len(), 1);
    let idx: i64 = store.conn().query_row("SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = 'audit_log_by_kind'", [], |r| r.get(0)).unwrap();
    assert_eq!(idx, 1, "the kind index is rebuilt");
}

fn dump(conn: &rusqlite::Connection) -> Vec<(i64, i64, String, String, Option<String>, String)> {
    let mut stmt = conn.prepare("SELECT id, at_ms, kind, summary, target, outcome FROM audit_log ORDER BY id").unwrap();
    stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))).unwrap().map(Result::unwrap).collect()
}

#[test]
fn the_apply_audit_kind_round_trips() {
    assert_eq!(AuditKind::Apply.as_str(), "apply");
    assert_eq!(AuditKind::parse("apply"), Some(AuditKind::Apply));
    assert!(AuditKind::ALL.contains(&AuditKind::Apply));
    let s = Store::open_in_memory().unwrap();
    let id = s.audit().begin(AuditKind::Apply, "Applied to Demo Robotics via Lever (jobs.lever.co): 2 fields: 2 profile", Some("demo")).unwrap();
    s.audit().finish(id, AuditOutcome::Ok).unwrap();
    assert!(s.audit().begin(AuditKind::Apply, "Applied for jordan.sample@example.com", None).is_err(), "no address in a summary");
}

#[test]
fn attempts_insert_read_and_finish() {
    let (shared, _t) = with_app("demo-robotics-frontend");
    shared
        .with(|s| {
            let r = s.apply_attempts();
            r.insert(&attempt("ap-1765100000000-3fa9c1", "demo-robotics-frontend", 10))?;
            r.insert(&attempt("ap-1765100000001-000001", "demo-robotics-frontend", 20))?;
            r.set_state("ap-1765100000000-3fa9c1", "review")?;
            assert_eq!(r.get("ap-1765100000000-3fa9c1")?.unwrap().state, "review");
            let summary = FieldSummary::from_value(&json!({"total": 2, "by_source": {"profile": 2}, "by_status": {"filled": 2}, "keys": ["email", "phone"]}))?;
            r.set_field_summary("ap-1765100000000-3fa9c1", &summary)?;
            r.finish(
                "ap-1765100000000-3fa9c1",
                &Finish { state: "submitted", error_code: None, submitted_ms: Some(30), submitted_by: Some("app"), screenshot: Some("ap-1765100000000-3fa9c1/confirmation.png") },
            )?;
            let a = r.get("ap-1765100000000-3fa9c1")?.unwrap();
            assert_eq!((a.state.as_str(), a.submitted_ms, a.submitted_by.as_deref()), ("submitted", Some(30), Some("app")));
            assert!(a.finished_ms.is_some());
            assert_eq!(a.field_summary.keys, vec!["email", "phone"]);
            let list = r.list_for_app("demo-robotics-frontend")?;
            assert_eq!(list.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), vec!["ap-1765100000001-000001", "ap-1765100000000-3fa9c1"], "newest first");
            assert_eq!(r.latest_submitted("demo-robotics-frontend")?.unwrap().id, "ap-1765100000000-3fa9c1");
            assert!(r.latest_submitted("nobody")?.is_none());
            assert!(r.insert(&attempt("not-an-id", "demo-robotics-frontend", 1)).is_err(), "the id pattern is checked");
            let mut bad = attempt("ap-1765100000002-000002", "demo-robotics-frontend", 1);
            bad.ats = "workday";
            assert!(r.insert(&bad).is_err(), "only the four ATSs");
            Ok(())
        })
        .unwrap();
}

#[test]
fn list_for_app_keeps_at_most_twenty() {
    let (shared, _t) = with_app("demo-robotics-frontend");
    shared
        .with(|s| {
            for i in 0..25u64 {
                let id = format!("ap-17651000000{i:02}-{i:06x}");
                s.apply_attempts().insert(&attempt(&id, "demo-robotics-frontend", i))?;
            }
            assert_eq!(s.apply_attempts().list_for_app("demo-robotics-frontend")?.len(), 20);
            Ok(())
        })
        .unwrap();
}

#[test]
fn close_stale_fails_every_unfinished_attempt_with_server_restarted() {
    let (shared, _t) = with_app("demo-robotics-frontend");
    shared
        .with(|s| {
            let r = s.apply_attempts();
            r.insert(&attempt("ap-1765100000000-000001", "demo-robotics-frontend", 1))?;
            r.set_state("ap-1765100000000-000001", "filling")?;
            r.insert(&attempt("ap-1765100000000-000002", "demo-robotics-frontend", 2))?;
            r.finish("ap-1765100000000-000002", &Finish { state: "cancelled", error_code: Some("cancelled"), submitted_ms: None, submitted_by: None, screenshot: None })?;
            assert_eq!(r.close_stale()?, 1);
            let a = r.get("ap-1765100000000-000001")?.unwrap();
            assert_eq!((a.state.as_str(), a.error_code.as_deref()), ("failed", Some("server_restarted")));
            assert!(a.finished_ms.is_some());
            assert_eq!(r.get("ap-1765100000000-000002")?.unwrap().state, "cancelled", "finished attempts are left alone");
            assert_eq!(r.close_stale()?, 0);
            Ok(())
        })
        .unwrap();
}

#[test]
fn field_summary_never_holds_values() {
    assert!(FieldSummary::from_value(&json!({"total": 1, "by_source": {}, "by_status": {}, "keys": ["email"], "value": "jordan.sample@example.com"})).is_err());
    assert!(FieldSummary::from_value(&json!({"total": 1, "by_source": {"value": 1}, "by_status": {}, "keys": []})).is_err(), "only source names");
    assert!(FieldSummary::from_value(&json!({"total": 1, "by_source": {}, "by_status": {}, "keys": ["jordan.sample@example.com"]})).is_err(), "keys are field keys");
    assert!(FieldSummary::from_value(&json!({"total": 0, "by_source": {}, "by_status": {}, "keys": []})).is_ok());
}

#[test]
fn record_applied_moves_generated_to_applied_with_both_events() {
    let (_shared, mut t) = with_app("demo-robotics-frontend");
    t.record_applied("demo-robotics-frontend", "lever", "https://jobs.lever.co/demo-robotics/0001", "ap-1765100000000-3fa9c1", 42).unwrap();
    let a = t.get("demo-robotics-frontend").unwrap();
    assert_eq!(a.status, Status::Applied);
    let tail: Vec<(&str, &str)> = a.events.iter().rev().take(2).rev().map(|e| (e.kind.as_str(), e.detail.as_str())).collect();
    assert_eq!(tail, vec![("status", "generated -> applied"), ("apply", "lever https://jobs.lever.co/demo-robotics/0001 ap-1765100000000-3fa9c1")]);
}

#[test]
fn record_applied_keeps_a_later_status_and_only_adds_the_apply_event() {
    for later in [Status::Interview, Status::Offer, Status::Rejected] {
        let (_shared, mut t) = with_app("demo-robotics-frontend");
        t.set_status("demo-robotics-frontend", later).unwrap();
        let before = t.get("demo-robotics-frontend").unwrap().events.len();
        t.record_applied("demo-robotics-frontend", "greenhouse", "https://job-boards.greenhouse.io/demo-robotics/jobs/4001", "ap-1765100000000-3fa9c1", 7).unwrap();
        let a = t.get("demo-robotics-frontend").unwrap();
        assert_eq!(a.status, later);
        assert_eq!(a.events.len(), before + 1);
        assert_eq!(a.events.last().unwrap().kind, "apply");
    }
}

#[test]
fn record_applied_is_persisted() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("resume.db");
    {
        let mut t = Tracker::load(SharedStore::open(&p).unwrap()).unwrap();
        t.record_build(build("demo-robotics-frontend")).unwrap();
        t.record_applied("demo-robotics-frontend", "ashby", "https://jobs.ashbyhq.com/demo-robotics/7d1e-0001", "ap-1765100000000-3fa9c1", 9).unwrap();
    }
    let t = Tracker::load(SharedStore::open(&p).unwrap()).unwrap();
    assert_eq!(t.get("demo-robotics-frontend").unwrap().status, Status::Applied);
}

#[test]
fn export_and_delete_cover_apply_attempts() {
    let (shared, _t) = with_app("demo-robotics-frontend");
    shared
        .with(|s| {
            s.apply_attempts().insert(&attempt("ap-1765100000000-3fa9c1", "demo-robotics-frontend", 1))?;
            let bundle = privacy::export_bundle(s, std::path::Path::new("/nonexistent/profile.toml"))?;
            let rows = bundle["tables"]["apply_attempts"].as_array().expect("an apply_attempts table in the export");
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0]["id"], "ap-1765100000000-3fa9c1");
            assert!(rows[0].get("screenshot").is_some());
            let removed = privacy::wipe(s)?;
            assert_eq!(removed.get("apply_attempts"), Some(&1));
            assert!(s.apply_attempts().get("ap-1765100000000-3fa9c1")?.is_none());
            Ok(())
        })
        .unwrap();
}

#[test]
fn deleting_a_mission_takes_its_attempts() {
    let (shared, mut t) = with_app("demo-robotics-frontend");
    shared.with(|s| s.apply_attempts().insert(&attempt("ap-1765100000000-3fa9c1", "demo-robotics-frontend", 1))).unwrap();
    t.delete("demo-robotics-frontend").unwrap();
    assert!(shared.with(|s| s.apply_attempts().get("ap-1765100000000-3fa9c1")).unwrap().is_none());
}

/// apply-agent (V14 after job-index V13): on a database already at V13, V14 rebuilds
/// `apply_attempts` so `generic` is allowed, keeping every attempt and leaving the job index alone.
#[test]
fn v14_apply_generic_runs_on_top_of_v13_job_index() {
    let mut conn = rusqlite::Connection::open_in_memory().unwrap();
    let applied = migrations::apply(&mut conn, &MIGRATIONS[..13]).unwrap();
    assert_eq!(applied.last(), Some(&13));
    conn.execute_batch(
        "INSERT INTO applications (id, job, slug, status, created_ms, updated_ms, jd_file, pdf, tex, report_json) VALUES ('app-1', 'Demo', 'Demo', 'generated', 1, 1, 'j', 'p', 't', '{}');
         INSERT INTO apply_attempts (id, app_id, ats, listing_url, target_host, state, started_ms) VALUES ('ap-1000000000000-abc123', 'app-1', 'lever', 'https://jobs.lever.co/demo/1', 'jobs.lever.co', 'cancelled', 5);
         INSERT INTO companies (ats, slug, name, origin, added_ms) VALUES ('greenhouse', 'demo-robotics', 'Demo Robotics', 'user', 7);",
    )
    .unwrap();
    // Before V14 a generic attempt is refused.
    assert!(conn.execute("INSERT INTO apply_attempts (id, app_id, ats, listing_url, target_host, state, started_ms) VALUES ('ap-1000000000001-abc124', 'app-1', 'generic', 'https://careers.example.com/x', 'careers.example.com', 'detecting', 6)", []).is_err());
    assert_eq!(migrations::apply(&mut conn, &MIGRATIONS[..14]).unwrap(), vec![14]);
    let kept: (String, String, i64) = conn.query_row("SELECT id, ats, started_ms FROM apply_attempts", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
    assert_eq!(kept, ("ap-1000000000000-abc123".into(), "lever".into(), 5));
    conn.execute("INSERT INTO apply_attempts (id, app_id, ats, listing_url, target_host, state, started_ms) VALUES ('ap-1000000000001-abc124', 'app-1', 'generic', 'https://careers.example.com/x', 'careers.example.com', 'detecting', 6)", []).unwrap();
    assert!(conn.execute("INSERT INTO apply_attempts (id, app_id, ats, listing_url, target_host, state, started_ms) VALUES ('ap-1000000000002-abc125', 'app-1', 'monster', 'https://x.example.com', 'x.example.com', 'detecting', 7)", []).is_err(), "other ATS names stay refused");
    let n: i64 = conn.query_row("SELECT count(*) FROM companies", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1, "the job index is untouched");
    let idx: i64 = conn.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = 'apply_attempts_by_app'", [], |r| r.get(0)).unwrap();
    assert_eq!(idx, 1);
    // Deleting the application still cascades to its attempts.
    conn.execute_batch("PRAGMA foreign_keys = ON; DELETE FROM applications WHERE id = 'app-1';").unwrap();
    let left: i64 = conn.query_row("SELECT count(*) FROM apply_attempts", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 0);
}
