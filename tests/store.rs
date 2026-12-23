//! SQLite store: migrations, repositories for every persisted type, foreign keys, WAL concurrency.
//! Every test uses its own temporary database (never data/).

use resume::account_api::Account;
use resume::engine::{Keyword, Report};
use resume::jobsearch::Listing;
use resume::lor::{Letter, LetterStatus, Recommender};
use resume::outreach::{Contact, Email, EmailKind, EmailStatus, Reply};
use resume::outreach_api::MailSettings;
use resume::overrides::Overrides;
use resume::sentiment::{Label, Sentiment};
use resume::store::jobs::{FeedbackKind, JobRecord, NewFeedback, NewMatch};
use resume::store::migrations::{self, Migration, MIGRATIONS};
use resume::store::{ProfileBackup, Store};
use resume::tracker::{Application, Event, Status, MAX_EVENTS};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

// ------------------------------------------------------------------ helpers

fn temp_store() -> (tempfile::TempDir, PathBuf, Store) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nested/resume.db");
    let store = Store::open(&path).unwrap();
    (dir, path, store)
}

/// Compare values of types that don't implement PartialEq through their JSON form.
fn same<T: Serialize>(a: &T, b: &T) {
    assert_eq!(serde_json::to_value(a).unwrap(), serde_json::to_value(b).unwrap());
}

fn kw(term: &str) -> Keyword {
    Keyword { term: term.into(), surface: term.to_uppercase(), count: 2, weight: 1.5 }
}

fn app(id: &str, updated_ms: u64) -> Application {
    Application {
        id: id.into(),
        job: format!("Job {id}"),
        slug: id.to_uppercase(),
        status: Status::Generated,
        notes: String::new(),
        created_ms: 1_000,
        updated_ms,
        builds: 1,
        downloads: 0,
        last_download_ms: None,
        jd_file: PathBuf::from(format!("jobs/{id}.txt")),
        pdf: PathBuf::from(format!("output/Jordan-{id}-Resume.pdf")),
        tex: PathBuf::from(format!("output/Jordan-{id}-Resume.tex")),
        report: Report {
            match_pct: 74.5,
            claim_pct: 60.0,
            verified_pct: Some(71.25),
            headline: "Frontend Engineer".into(),
            total_terms: 30,
            matched: vec![kw("react"), kw("typescript")],
            gaps: vec![kw("kubernetes")],
            unknown: vec![("ledgerline".into(), 3)],
            pages: 1,
            max_pages: Some(1),
            ..Default::default()
        },
        events: vec![Event { at_ms: 1_000, kind: "built".into(), detail: "74.5% match".into() }],
        company: None,
        company_by: None,
        company_ai: false,
        role: None,
        role_by: None,
        role_ai: false,
    }
}

fn contact(id: &str, app_id: &str, email: &str) -> Contact {
    Contact { id: id.into(), app_id: app_id.into(), name: "Ada Lovelace".into(), email: email.into(), role: "Hiring manager".into(), added_ms: 5, company: String::new() }
}

fn email(id: &str, app_id: &str, contact_id: &str, created_ms: u64) -> Email {
    Email {
        id: id.into(),
        app_id: app_id.into(),
        contact_id: contact_id.into(),
        kind: EmailKind::Initial,
        subject: "Frontend Engineer role".into(),
        body: "Hello,\n\nI'd like to apply.".into(),
        attach_pdf: true,
        status: EmailStatus::Draft,
        created_ms,
        sent_ms: None,
        message_id: None,
        in_reply_to: None,
        error: None,
        polished: false,
    }
}

fn reply(id: &str, message_id: &str, received_ms: u64) -> Reply {
    Reply {
        id: id.into(),
        app_id: "acme".into(),
        contact_id: "c-1".into(),
        from: "Ada <ada@acme.io>".into(),
        subject: "Re: Frontend Engineer role".into(),
        snippet: "Let's schedule an interview".into(),
        message_id: message_id.into(),
        received_ms,
        sentiment: Sentiment { label: Label::Interview, score: 0.9, cues: vec!["schedule an interview".into()] },
        seen: false,
    }
}

fn recommender(id: &str) -> Recommender {
    Recommender {
        id: id.into(),
        name: "Grace Hopper".into(),
        title: "Engineering Manager".into(),
        org: "Northwind Analytics".into(),
        email: "grace@example.com".into(),
        relationship: "my manager".into(),
        known_since: "2022".into(),
        notes: "Led the Ledgerline rewrite.".into(),
        evidence: vec!["exp/0/b/1".into(), "exp/0/b/3".into()],
    }
}

fn letter(id: &str, rec_id: &str, app_id: Option<&str>) -> Letter {
    Letter {
        id: id.into(),
        recommender_id: rec_id.into(),
        app_id: app_id.map(str::to_string),
        addressee: "Dear hiring team".into(),
        body: "I recommend Jordan.".into(),
        status: LetterStatus::SentForReview,
        created_ms: 10,
        updated_ms: 20,
        sent_for_review_ms: Some(30),
        approved_ms: None,
        polished: true,
        pdf: Some(PathBuf::from("output/letters/x.pdf")),
    }
}

fn listing(id: &str, url: &str) -> Listing {
    Listing {
        id: id.into(),
        title: "Senior Frontend Engineer".into(),
        company: "Acme".into(),
        location: "Remote".into(),
        remote: true,
        url: url.into(),
        source: "remotive".into(),
        posted: Some("2026-11-30".into()),
        tags: vec!["react".into()],
        description: "Build things with React.".into(),
        fit: 82.5,
        matched: vec!["react".into(), "typescript".into()],
        signals: 7,
        salary: None,
        notes: vec![],
        explanation: None,
        rerank: None,
        ..Default::default()
    }
}

fn job(id: &str, url: &str, seen_ms: u64) -> JobRecord {
    JobRecord {
        id: id.into(),
        url: url.into(),
        title: "Frontend Engineer".into(),
        company: "Acme".into(),
        location: "Remote, EU".into(),
        remote: true,
        source: "greenhouse".into(),
        posted: Some("2026-12-01".into()),
        description: "React, TypeScript".into(),
        tags: vec!["react".into()],
        dedup_key: "acme|frontend engineer|remote, eu".into(),
        first_seen_ms: seen_ms,
        last_seen_ms: seen_ms,
    }
}

fn table_names(store: &Store) -> Vec<String> {
    let mut stmt = store.conn().prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").unwrap();
    stmt.query_map([], |r| r.get::<_, String>(0)).unwrap().map(Result::unwrap).collect()
}

// ------------------------------------------------------------------ opening and migrations

#[test]
fn open_creates_the_file_with_wal_and_foreign_keys_on() {
    let (_d, path, store) = temp_store();
    assert!(path.exists(), "the database file and its parent directory are created");
    let mode: String = store.conn().query_row("PRAGMA journal_mode", [], |r| r.get(0)).unwrap();
    assert_eq!(mode.to_lowercase(), "wal");
    let fk: i64 = store.conn().query_row("PRAGMA foreign_keys", [], |r| r.get(0)).unwrap();
    assert_eq!(fk, 1);
    let timeout: i64 = store.conn().query_row("PRAGMA busy_timeout", [], |r| r.get(0)).unwrap();
    assert!(timeout >= 1_000, "concurrent writers wait instead of failing (busy_timeout {timeout})");
}

#[test]
fn every_migration_is_applied_in_order_and_recorded() {
    let (_d, _p, store) = temp_store();
    let applied = store.applied_migrations().unwrap();
    let expected: Vec<u32> = MIGRATIONS.iter().map(|m| m.version).collect();
    assert_eq!(applied.iter().map(|(v, _)| *v).collect::<Vec<_>>(), expected);
    assert_eq!(applied[0], (1, "init".to_string()));
    assert_eq!(store.schema_version().unwrap(), *expected.last().unwrap());
}

#[test]
fn reopening_and_reapplying_is_a_no_op() {
    let (_d, path, store) = temp_store();
    store.applications().upsert(&app("acme", 2_000)).unwrap();
    drop(store);
    let store = Store::open(&path).unwrap();
    assert_eq!(store.applied_migrations().unwrap().len(), MIGRATIONS.len(), "no migration is recorded twice");
    assert!(store.applications().get("acme").unwrap().is_some(), "data survives a reopen");
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    assert_eq!(migrations::apply(&mut conn, MIGRATIONS).unwrap(), Vec::<u32>::new(), "nothing left to apply");
}

#[test]
fn every_migration_file_is_embedded_in_order() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
    let mut files: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".sql"))
        .collect();
    files.sort_by_key(|n| n.trim_start_matches('V').split("__").next().unwrap().parse::<u32>().unwrap());
    let embedded: Vec<String> = MIGRATIONS.iter().map(|m| format!("V{}__{}.sql", m.version, m.name)).collect();
    assert_eq!(files, embedded, "every file in migrations/ is embedded, and nothing else");
    for (i, m) in MIGRATIONS.iter().enumerate() {
        assert_eq!(m.version as usize, i + 1, "versions are numbered 1, 2, 3 ... without gaps (the merged V50/V60 blocks are renumbered)");
        let on_disk = std::fs::read_to_string(dir.join(format!("V{}__{}.sql", m.version, m.name))).unwrap();
        assert_eq!(on_disk, m.sql, "embedded SQL matches the file");
    }
}

#[test]
fn v1_creates_a_table_for_everything_the_app_persists() {
    let (_d, _p, store) = temp_store();
    let tables = table_names(&store);
    for t in [
        "schema_migrations",
        "applications",
        "application_events",
        "account",
        "settings",
        "contacts",
        "emails",
        "replies",
        "external_sends",
        "recommenders",
        "letters",
        "chat_threads",
        "overrides",
        "profile_backups",
        "job_shortlist",
        "jobs",
        "job_matches",
        "feedback_events",
        "search_runs",
    ] {
        assert!(tables.iter().any(|x| x == t), "missing table {t}; have {tables:?}");
    }
}

#[test]
fn a_failing_migration_rolls_back_completely() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = rusqlite::Connection::open(dir.path().join("m.db")).unwrap();
    let list = [
        Migration { version: 1, name: "one", sql: "CREATE TABLE a (x INTEGER);" },
        Migration { version: 2, name: "two", sql: "CREATE TABLE b (x INTEGER); INSERT INTO nope VALUES (1);" },
    ];
    let err = migrations::apply(&mut conn, &list).unwrap_err().to_string();
    assert!(err.contains("V2"), "the error names the migration: {err}");
    let has = |t: &str| conn.query_row("SELECT count(*) FROM sqlite_master WHERE name = ?1", [t], |r| r.get::<_, i64>(0)).unwrap() == 1;
    assert!(has("a"), "V1 committed");
    assert!(!has("b"), "V2's partial work is rolled back");
    let versions: Vec<i64> = conn.prepare("SELECT version FROM schema_migrations").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert_eq!(versions, vec![1]);
}

#[test]
fn migration_lists_must_be_numbered_in_order() {
    let mut conn = rusqlite::Connection::open_in_memory().unwrap();
    let out_of_order = [
        Migration { version: 2, name: "two", sql: "SELECT 1;" },
        Migration { version: 1, name: "one", sql: "SELECT 1;" },
    ];
    assert!(migrations::apply(&mut conn, &out_of_order).is_err());
    let repeated = [Migration { version: 1, name: "one", sql: "SELECT 1;" }, Migration { version: 1, name: "again", sql: "SELECT 1;" }];
    assert!(migrations::apply(&mut conn, &repeated).is_err());
    let zero = [Migration { version: 0, name: "zero", sql: "SELECT 1;" }];
    assert!(migrations::apply(&mut conn, &zero).is_err());
}

/// The parallel branches' separate blocks (V50, V60) were renumbered at the merge: a list with a
/// gap is refused again, so a stray block number can't slip in.
#[test]
fn migration_lists_with_a_gap_are_refused() {
    let mut conn = rusqlite::Connection::open_in_memory().unwrap();
    let gap = [Migration { version: 1, name: "one", sql: "CREATE TABLE a (x);" }, Migration { version: 50, name: "fifty", sql: "CREATE TABLE b (x);" }];
    let err = migrations::apply(&mut conn, &gap).unwrap_err().to_string();
    assert!(err.contains("V50"), "the error names the stray version: {err}");
    let has_b: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE name = 'b')", [], |r| r.get(0)).unwrap();
    assert!(!has_b, "nothing is applied from a refused list");
}

#[test]
fn a_database_from_a_newer_version_is_refused() {
    let (_d, path, store) = temp_store();
    store.conn().execute("INSERT INTO schema_migrations (version, name, applied_ms) VALUES (999, 'future', 0)", []).unwrap();
    drop(store);
    let err = format!("{:#}", Store::open(&path).err().expect("a newer schema must not be opened"));
    assert!(err.contains("999") || err.contains("newer"), "{err}");
}

#[test]
fn in_memory_store_is_fully_migrated() {
    let store = Store::open_in_memory().unwrap();
    assert_eq!(store.schema_version().unwrap(), MIGRATIONS.last().unwrap().version);
}

// ------------------------------------------------------------------ applications

#[test]
fn application_round_trip_keeps_every_field() {
    let (_d, _p, store) = temp_store();
    let mut a = app("acme-frontend", 9_000);
    a.status = Status::Interview;
    a.notes = "Referred by a friend; \"quoted\" and unicode: ✓".into();
    a.downloads = 3;
    a.last_download_ms = Some(8_500);
    a.builds = 4;
    a.events.push(Event { at_ms: 8_000, kind: "status".into(), detail: "applied -> interview".into() });
    store.applications().upsert(&a).unwrap();
    let got = store.applications().get("acme-frontend").unwrap().unwrap();
    same(&got, &a);
    assert!(store.applications().get("missing").unwrap().is_none());
}

#[test]
fn every_status_round_trips() {
    let (_d, _p, store) = temp_store();
    for (i, s) in Status::ALL.into_iter().enumerate() {
        let mut a = app(&format!("app-{i}"), 1_000 + i as u64);
        a.status = s;
        store.applications().upsert(&a).unwrap();
        assert_eq!(store.applications().get(&a.id).unwrap().unwrap().status, s);
    }
}

#[test]
fn applications_list_newest_first_like_the_tracker() {
    let (_d, _p, store) = temp_store();
    store.applications().upsert(&app("old", 1_000)).unwrap();
    store.applications().upsert(&app("new", 3_000)).unwrap();
    store.applications().upsert(&app("mid", 2_000)).unwrap();
    let ids: Vec<String> = store.applications().list().unwrap().into_iter().map(|a| a.id).collect();
    assert_eq!(ids, ["new", "mid", "old"]);
    assert_eq!(store.applications().count().unwrap(), 3);
}

#[test]
fn upsert_updates_in_place_and_replaces_events() {
    let (_d, _p, store) = temp_store();
    let mut a = app("acme", 1_000);
    store.applications().upsert(&a).unwrap();
    a.builds = 2;
    a.updated_ms = 2_000;
    a.report.match_pct = 80.0;
    a.events = vec![a.events[0].clone(), Event { at_ms: 2_000, kind: "rebuilt".into(), detail: "74.5% -> 80.0%".into() }];
    store.applications().upsert(&a).unwrap();
    assert_eq!(store.applications().count().unwrap(), 1, "same id updates instead of duplicating");
    same(&store.applications().get("acme").unwrap().unwrap(), &a);
}

#[test]
fn push_event_appends_and_trims_keeping_the_built_event() {
    let (_d, _p, store) = temp_store();
    store.applications().upsert(&app("acme", 1_000)).unwrap();
    for i in 0..(MAX_EVENTS as u64 + 5) {
        store.applications().push_event("acme", &Event { at_ms: 2_000 + i, kind: "download".into(), detail: format!("#{i}") }).unwrap();
    }
    let events = store.applications().get("acme").unwrap().unwrap().events;
    assert_eq!(events.len(), MAX_EVENTS);
    assert_eq!(events[0].kind, "built", "the first event is always kept");
    assert_eq!(events.last().unwrap().detail, format!("#{}", MAX_EVENTS + 4), "the newest is last");
    assert_eq!(events[1].detail, "#6", "the oldest non-first events were dropped");
    assert!(store.applications().push_event("missing", &Event { at_ms: 1, kind: "x".into(), detail: String::new() }).is_err());
}

#[test]
fn deleting_an_application_cascades_to_events_and_chat() {
    let (_d, _p, store) = temp_store();
    store.applications().upsert(&app("acme", 1_000)).unwrap();
    store.chats().put("acme", &[json!({"role": "user", "content": "hi"})]).unwrap();
    assert!(store.applications().delete("acme").unwrap());
    assert!(!store.applications().delete("acme").unwrap(), "deleting twice reports nothing removed");
    let events: i64 = store.conn().query_row("SELECT count(*) FROM application_events", [], |r| r.get(0)).unwrap();
    assert_eq!(events, 0, "events cascade");
    assert!(store.chats().get("acme").unwrap().is_empty(), "the chat thread cascades");
}

#[test]
fn events_need_an_existing_application() {
    let (_d, _p, store) = temp_store();
    let r = store.conn().execute("INSERT INTO application_events (app_id, seq, at_ms, kind, detail) VALUES ('ghost', 1, 0, 'x', '')", []);
    assert!(r.is_err(), "foreign keys are enforced");
}

// ------------------------------------------------------------------ account and settings

#[test]
fn account_is_a_single_row() {
    let (_d, _p, store) = temp_store();
    assert!(store.account().get().unwrap().is_none());
    let a = Account { name: "Jordan".into(), email: "jordan@example.com".into(), tour_done: false, setup_done: true };
    store.account().put(&a).unwrap();
    assert_eq!(store.account().get().unwrap(), Some(a.clone()));
    let b = Account { tour_done: true, ..a };
    store.account().put(&b).unwrap();
    assert_eq!(store.account().get().unwrap(), Some(b));
    let rows: i64 = store.conn().query_row("SELECT count(*) FROM account", [], |r| r.get(0)).unwrap();
    assert_eq!(rows, 1);
}

#[test]
fn settings_are_key_value_json() {
    let (_d, _p, store) = temp_store();
    let s = store.settings();
    assert_eq!(s.get("chat_provider").unwrap(), None);
    s.set("chat_provider", &json!("claude-code")).unwrap();
    assert_eq!(s.get("chat_provider").unwrap(), Some(json!("claude-code")));
    s.set("chat_provider", &json!("api")).unwrap();
    assert_eq!(s.get("chat_provider").unwrap(), Some(json!("api")), "set replaces");
    let mail = MailSettings { email: Some("me@gmail.com".into()), from_name: "Jordan".into(), daily_cap: 15, follow_up_days: 4, has_secret: true, last_check_ms: Some(77), last_error: None, last_test: None };
    s.set_as("mail", &mail).unwrap();
    same(&s.get_as::<MailSettings>("mail").unwrap().unwrap(), &mail);
    let all = s.all().unwrap();
    assert_eq!(all.len(), 2);
    assert!(s.remove("chat_provider").unwrap());
    assert!(!s.remove("chat_provider").unwrap());
    assert_eq!(s.get("chat_provider").unwrap(), None);
}

#[test]
fn watchlist_text_round_trips() {
    let (_d, _p, store) = temp_store();
    assert_eq!(store.watchlist().get().unwrap(), "");
    let text = "# companies\ngreenhouse:acme\nlever:globex\n";
    store.watchlist().set(text).unwrap();
    assert_eq!(store.watchlist().get().unwrap(), text);
}

// ------------------------------------------------------------------ outreach

#[test]
fn contacts_round_trip_in_insertion_order() {
    let (_d, _p, store) = temp_store();
    let o = store.outreach();
    o.insert_contact(&contact("c-2", "acme", "b@acme.io")).unwrap();
    o.insert_contact(&contact("c-1", "acme", "a@acme.io")).unwrap();
    o.insert_contact(&contact("c-3", "globex", "c@globex.io")).unwrap();
    same(&o.contact("c-1").unwrap().unwrap(), &contact("c-1", "acme", "a@acme.io"));
    let ids: Vec<String> = o.contacts().unwrap().into_iter().map(|c| c.id).collect();
    assert_eq!(ids, ["c-2", "c-1", "c-3"], "insertion order, like the JSON list");
    assert_eq!(o.contacts_for("acme").unwrap().len(), 2);
    assert!(o.delete_contact("c-2").unwrap());
    assert!(!o.delete_contact("c-2").unwrap());
    assert!(o.contact("c-2").unwrap().is_none());
}

#[test]
fn the_same_address_is_one_contact_per_application() {
    let (_d, _p, store) = temp_store();
    let o = store.outreach();
    o.insert_contact(&contact("c-1", "acme", "a@acme.io")).unwrap();
    assert!(o.insert_contact(&contact("c-2", "acme", "a@acme.io")).is_err());
    o.insert_contact(&contact("c-3", "globex", "a@acme.io")).unwrap();
}

#[test]
fn emails_round_trip_update_and_delete() {
    let (_d, _p, store) = temp_store();
    let o = store.outreach();
    let mut e = email("e-1", "acme", "c-1", 100);
    o.insert_email(&e).unwrap();
    o.insert_email(&email("e-2", "acme", "c-1", 200)).unwrap();
    same(&o.email("e-1").unwrap().unwrap(), &e);
    e.kind = EmailKind::FollowUp;
    e.status = EmailStatus::Sent;
    e.sent_ms = Some(150);
    e.message_id = Some("<abc@mail>".into());
    e.in_reply_to = Some("<prev@mail>".into());
    e.polished = true;
    assert!(o.update_email(&e).unwrap());
    same(&o.email("e-1").unwrap().unwrap(), &e);
    let mut failed = email("e-2", "acme", "c-1", 200);
    failed.status = EmailStatus::Failed;
    failed.error = Some("smtp said no".into());
    assert!(o.update_email(&failed).unwrap());
    same(&o.email("e-2").unwrap().unwrap(), &failed);
    assert!(!o.update_email(&email("ghost", "acme", "c-1", 1)).unwrap(), "updating a missing email reports false");
    let ids: Vec<String> = o.emails().unwrap().into_iter().map(|e| e.id).collect();
    assert_eq!(ids, ["e-1", "e-2"]);
    assert!(o.delete_email("e-2").unwrap());
    assert_eq!(o.emails().unwrap().len(), 1);
}

#[test]
fn sent_mail_outlives_its_contact_and_application() {
    // The send log counts toward the daily cap, so removing a contact or an application never deletes it.
    let (_d, _p, store) = temp_store();
    store.applications().upsert(&app("acme", 1_000)).unwrap();
    let o = store.outreach();
    o.insert_contact(&contact("c-1", "acme", "a@acme.io")).unwrap();
    let mut e = email("e-1", "acme", "c-1", 100);
    e.status = EmailStatus::Sent;
    e.sent_ms = Some(100);
    o.insert_email(&e).unwrap();
    o.insert_reply(&reply("r-1", "<m1@x>", 300)).unwrap();
    assert!(o.delete_contact("c-1").unwrap());
    assert!(store.applications().delete("acme").unwrap());
    assert_eq!(o.emails().unwrap().len(), 1);
    assert_eq!(o.replies().unwrap().len(), 1);
}

#[test]
fn replies_dedupe_by_message_id_and_list_newest_first() {
    let (_d, _p, store) = temp_store();
    let o = store.outreach();
    assert!(o.insert_reply(&reply("r-1", "<m1@x>", 100)).unwrap());
    assert!(o.insert_reply(&reply("r-2", "<m2@x>", 300)).unwrap());
    assert!(!o.insert_reply(&reply("r-3", "<m1@x>", 400)).unwrap(), "same Message-ID is ignored");
    assert!(o.has_reply("<m1@x>").unwrap());
    let rs = o.replies().unwrap();
    assert_eq!(rs.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["r-2", "r-1"]);
    same(&rs[1], &reply("r-1", "<m1@x>", 100));
    assert!(o.mark_seen("r-1").unwrap());
    assert!(!o.mark_seen("ghost").unwrap());
    assert!(o.replies().unwrap()[1].seen);
}

#[test]
fn inbox_cursor_only_moves_forward() {
    let (_d, _p, store) = temp_store();
    let o = store.outreach();
    assert_eq!(o.inbox_cursor_ms().unwrap(), 0);
    o.set_inbox_cursor(500).unwrap();
    o.set_inbox_cursor(200).unwrap();
    assert_eq!(o.inbox_cursor_ms().unwrap(), 500);
}

#[test]
fn external_sends_are_kept_for_two_days() {
    let (_d, _p, store) = temp_store();
    let o = store.outreach();
    let day = 24 * 60 * 60 * 1000;
    o.note_external_send(1_000).unwrap();
    o.note_external_send(1_000 + day).unwrap();
    o.note_external_send(1_000 + 3 * day).unwrap();
    assert_eq!(o.external_sends().unwrap(), vec![1_000 + 3 * day], "sends older than two days are pruned");
    o.note_external_send(1_000 + 3 * day).unwrap();
    assert_eq!(o.external_sends().unwrap().len(), 2, "two sends at the same moment both count");
}

// ------------------------------------------------------------------ letters

#[test]
fn recommenders_and_letters_round_trip() {
    let (_d, _p, store) = temp_store();
    let l = store.letters();
    let mut r = recommender("rec-1");
    l.insert_recommender(&r).unwrap();
    same(&l.recommender("rec-1").unwrap().unwrap(), &r);
    r.title = "Director".into();
    r.evidence = vec![];
    assert!(l.update_recommender(&r).unwrap());
    same(&l.recommender("rec-1").unwrap().unwrap(), &r);
    assert!(!l.update_recommender(&recommender("ghost")).unwrap());

    let mut a = letter("lor-1", "rec-1", Some("acme"));
    l.insert_letter(&a).unwrap();
    l.insert_letter(&letter("lor-2", "rec-1", None)).unwrap();
    same(&l.letter("lor-1").unwrap().unwrap(), &a);
    same(&l.letter("lor-2").unwrap().unwrap(), &letter("lor-2", "rec-1", None));
    a.status = LetterStatus::Approved;
    a.approved_ms = Some(99);
    a.pdf = None;
    assert!(l.update_letter(&a).unwrap());
    same(&l.letter("lor-1").unwrap().unwrap(), &a);
    assert_eq!(l.letters().unwrap().iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), ["lor-1", "lor-2"]);
    assert_eq!(l.recommenders().unwrap().len(), 1);
    assert!(l.delete_letter("lor-2").unwrap());
    assert!(!l.delete_letter("lor-2").unwrap());
}

#[test]
fn removing_a_recommender_removes_their_letters() {
    let (_d, _p, store) = temp_store();
    let l = store.letters();
    l.insert_recommender(&recommender("rec-1")).unwrap();
    l.insert_recommender(&recommender("rec-2")).unwrap();
    l.insert_letter(&letter("lor-1", "rec-1", None)).unwrap();
    l.insert_letter(&letter("lor-2", "rec-2", None)).unwrap();
    assert!(l.delete_recommender("rec-1").unwrap());
    assert_eq!(l.letters().unwrap().iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), ["lor-2"]);
}

#[test]
fn a_letter_needs_an_existing_recommender_but_may_outlive_its_application() {
    let (_d, _p, store) = temp_store();
    let l = store.letters();
    assert!(l.insert_letter(&letter("lor-1", "ghost", None)).is_err(), "foreign key on recommender");
    l.insert_recommender(&recommender("rec-1")).unwrap();
    store.applications().upsert(&app("acme", 1)).unwrap();
    l.insert_letter(&letter("lor-1", "rec-1", Some("acme"))).unwrap();
    store.applications().delete("acme").unwrap();
    assert_eq!(l.letter("lor-1").unwrap().unwrap().app_id.as_deref(), Some("acme"), "letters are kept, as today");
}

// ------------------------------------------------------------------ chats

#[test]
fn chat_threads_round_trip_and_count() {
    let (_d, _p, store) = temp_store();
    store.applications().upsert(&app("acme", 1)).unwrap();
    store.applications().upsert(&app("globex", 2)).unwrap();
    let c = store.chats();
    assert!(c.get("acme").unwrap().is_empty());
    let msgs = vec![
        json!({"role": "user", "content": "tighten my summary"}),
        json!({"role": "assistant", "content": "Here is a tighter one", "proposals": [{"id": "p1", "section": "summary", "old_text": "a", "new_text": "b", "allowed": true}]}),
    ];
    c.put("acme", &msgs).unwrap();
    c.put("globex", &msgs[..1]).unwrap();
    assert_eq!(c.get("acme").unwrap(), msgs);
    let counts = c.counts().unwrap();
    assert_eq!(counts.get("acme"), Some(&2));
    assert_eq!(counts.get("globex"), Some(&1));
    c.put("globex", &[]).unwrap();
    assert!(!c.counts().unwrap().contains_key("globex"), "an empty thread is deleted");
    assert!(c.delete("acme").unwrap());
    assert!(!c.delete("acme").unwrap());
}

#[test]
fn a_chat_thread_needs_an_existing_application() {
    let (_d, _p, store) = temp_store();
    assert!(store.chats().put("ghost", &[json!({"role": "user", "content": "hi"})]).is_err());
}

// ------------------------------------------------------------------ overrides and backups

#[test]
fn overrides_round_trip_by_job_name() {
    let (_d, _p, store) = temp_store();
    let o = store.overrides();
    assert!(o.get("Acme Frontend").unwrap().is_empty(), "missing overrides are empty");
    let mut ov = Overrides::default();
    ov.replace.insert("exp/0/b/1".into(), "Rewrote the explorer in React".into());
    ov.hide.push("proj/1/b/0".into());
    ov.remember("exp/0/b/1", "Original line");
    o.put("Acme Frontend", &ov).unwrap();
    same(&o.get("Acme Frontend").unwrap(), &ov);
    same(&o.get("acme-frontend").unwrap(), &ov);
    let all = o.all().unwrap();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].0, "acme-frontend", "keyed by the same slug as data/overrides/<slug>.json");
    o.put("Acme Frontend", &Overrides::default()).unwrap();
    assert!(o.all().unwrap().is_empty(), "saving empty overrides deletes them");
    assert!(o.get("!!!").is_err(), "a job name without letters or digits has no key");
}

#[test]
fn profile_backups_keep_their_overrides_snapshot() {
    let (_d, _p, store) = temp_store();
    let b = store.backups();
    assert!(b.latest().unwrap().is_none());
    let snap = json!({"acme.json": "{\"replace\":{}}", "new.json": null});
    b.record(&ProfileBackup { name: "profile.1000.toml".into(), created_ms: 1_000, overrides_snapshot: snap.clone() }).unwrap();
    b.record(&ProfileBackup { name: "profile.2000.toml".into(), created_ms: 2_000, overrides_snapshot: json!({}) }).unwrap();
    assert_eq!(b.latest().unwrap().unwrap().name, "profile.2000.toml");
    assert_eq!(b.get("profile.1000.toml").unwrap().unwrap().overrides_snapshot, snap);
    assert_eq!(b.list().unwrap().len(), 2);
    assert!(b.delete("profile.2000.toml").unwrap());
    assert_eq!(b.latest().unwrap().unwrap().name, "profile.1000.toml");
}

// ------------------------------------------------------------------ jobs

#[test]
fn shortlist_adds_once_and_lists_newest_first() {
    let (_d, _p, store) = temp_store();
    let s = store.shortlist();
    assert!(s.add(&listing("00000000000000a1", "https://x.io/1")).unwrap());
    assert!(s.add(&listing("00000000000000b2", "https://x.io/2")).unwrap());
    assert!(!s.add(&listing("00000000000000a1", "https://x.io/1")).unwrap(), "already shortlisted");
    let items = s.list().unwrap();
    assert_eq!(items.iter().map(|l| l.id.as_str()).collect::<Vec<_>>(), ["00000000000000b2", "00000000000000a1"]);
    same(&items[1], &listing("00000000000000a1", "https://x.io/1"));
    assert_eq!(s.count().unwrap(), 2);
    assert!(s.remove("00000000000000a1").unwrap());
    assert!(!s.remove("00000000000000a1").unwrap());
    assert_eq!(s.count().unwrap(), 1);
}

#[test]
fn jobs_upsert_keeps_first_seen_and_dedupes_by_key() {
    let (_d, _p, store) = temp_store();
    let j = store.jobs();
    assert!(j.upsert(&job("j1", "https://acme.io/jobs/1", 1_000)).unwrap(), "new job");
    let mut again = job("j1", "https://acme.io/jobs/1", 5_000);
    again.title = "Senior Frontend Engineer".into();
    assert!(!j.upsert(&again).unwrap(), "seen before");
    let got = j.get("j1").unwrap().unwrap();
    assert_eq!(got.first_seen_ms, 1_000);
    assert_eq!(got.last_seen_ms, 5_000);
    assert_eq!(got.title, "Senior Frontend Engineer");
    let expected = JobRecord { first_seen_ms: 1_000, ..again.clone() };
    assert_eq!(got, expected);
    assert_eq!(j.find_by_dedup_key("acme|frontend engineer|remote, eu").unwrap().map(|x| x.id), Some("j1".to_string()));
    assert!(j.upsert(&job("j2", "https://acme.io/jobs/1", 6_000)).is_err(), "one job per URL");
    assert_eq!(j.list().unwrap().len(), 1);
}

#[test]
fn search_runs_matches_and_feedback() {
    let (_d, _p, store) = temp_store();
    let j = store.jobs();
    j.upsert(&job("j1", "https://acme.io/jobs/1", 1_000)).unwrap();
    let run = j.start_run(&json!({"q": "frontend react", "remote": true}), 1_000).unwrap();
    j.finish_run(run, 2_000, 1, &["remotive: timeout".to_string()]).unwrap();
    let runs = j.runs(10).unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].id, run);
    assert_eq!(runs[0].finished_ms, Some(2_000));
    assert_eq!(runs[0].result_count, 1);
    assert_eq!(runs[0].errors, vec!["remotive: timeout".to_string()]);
    assert_eq!(runs[0].query["q"], "frontend react");

    let features = json!({"skill_coverage": 0.8, "seniority_fit": 1.0});
    j.record_match(&NewMatch { job_id: "j1".into(), search_run_id: Some(run), score: 0.71, features: features.clone(), explanation: json!(["matches react"]), scored_ms: 2_000 }).unwrap();
    j.record_match(&NewMatch { job_id: "j1".into(), search_run_id: None, score: 0.75, features: features.clone(), explanation: json!([]), scored_ms: 3_000 }).unwrap();
    let latest = j.latest_match("j1").unwrap().unwrap();
    assert!((latest.score - 0.75).abs() < 1e-9);
    assert_eq!(j.matches_for("j1").unwrap().len(), 2);
    assert!(j.record_match(&NewMatch { job_id: "ghost".into(), search_run_id: None, score: 0.1, features: json!({}), explanation: json!([]), scored_ms: 1 }).is_err());

    for (i, k) in [FeedbackKind::Save, FeedbackKind::Dismiss, FeedbackKind::Build, FeedbackKind::Apply, FeedbackKind::Interview, FeedbackKind::Offer, FeedbackKind::Reject].into_iter().enumerate() {
        j.record_feedback(&NewFeedback { job_id: Some("j1".into()), app_id: None, kind: k, features: features.clone(), at_ms: 10 + i as u64 }).unwrap();
    }
    let fb = j.feedback().unwrap();
    assert_eq!(fb.len(), 7);
    assert_eq!(fb[0].kind, FeedbackKind::Save);
    assert_eq!(fb[6].kind, FeedbackKind::Reject);
    assert_eq!(fb[0].features, features);

    // Deleting a job removes its matches but keeps the feedback (training data) with the job unlinked.
    assert!(j.delete("j1").unwrap());
    assert!(j.matches_for("j1").unwrap().is_empty());
    let fb = j.feedback().unwrap();
    assert_eq!(fb.len(), 7);
    assert!(fb.iter().all(|f| f.job_id.is_none()));
}

// ------------------------------------------------------------------ transactions and concurrency

#[test]
fn a_transaction_is_all_or_nothing() {
    let (_d, _p, store) = temp_store();
    let r: anyhow::Result<()> = store.transaction(|s| {
        s.applications().upsert(&app("acme", 1))?;
        s.settings().set("k", &json!(1))?;
        anyhow::bail!("boom")
    });
    assert!(r.is_err());
    assert!(store.applications().get("acme").unwrap().is_none(), "rolled back");
    assert_eq!(store.settings().get("k").unwrap(), None);
    store
        .transaction(|s| {
            s.applications().upsert(&app("acme", 1))?;
            s.applications().push_event("acme", &Event { at_ms: 2, kind: "download".into(), detail: "#1".into() })
        })
        .unwrap();
    assert_eq!(store.applications().get("acme").unwrap().unwrap().events.len(), 2, "committed, repository calls nest");
}

#[test]
fn two_connections_write_concurrently_without_losing_rows() {
    let (_d, path, store) = temp_store();
    drop(store);
    let handles: Vec<_> = (0..2)
        .map(|t| {
            let path = path.clone();
            std::thread::spawn(move || {
                let s = Store::open(&path).unwrap();
                for i in 0..40u64 {
                    s.applications().upsert(&app(&format!("t{t}-{i}"), i)).unwrap();
                    s.applications().push_event(&format!("t{t}-{i}"), &Event { at_ms: i, kind: "download".into(), detail: String::new() }).unwrap();
                }
            })
        })
        .collect();
    for h in handles {
        h.join().unwrap();
    }
    let s = Store::open(&path).unwrap();
    assert_eq!(s.applications().count().unwrap(), 80);
    let events: i64 = s.conn().query_row("SELECT count(*) FROM application_events", [], |r| r.get(0)).unwrap();
    assert_eq!(events, 160);
}

#[test]
fn readers_are_not_blocked_by_an_open_write() {
    let (_d, path, writer) = temp_store();
    writer.settings().set("k", &json!("old")).unwrap();
    let reader = Store::open(&path).unwrap();
    writer.conn().execute_batch("BEGIN IMMEDIATE; UPDATE settings SET value = '\"new\"' WHERE key = 'k';").unwrap();
    let started = std::time::Instant::now();
    assert_eq!(reader.settings().get("k").unwrap(), Some(json!("old")), "WAL: the reader sees the last committed value");
    assert!(started.elapsed() < std::time::Duration::from_millis(500), "and doesn't wait for the writer");
    writer.conn().execute_batch("COMMIT").unwrap();
    assert_eq!(reader.settings().get("k").unwrap(), Some(json!("new")));
}

#[test]
fn json_columns_hold_valid_json() {
    let (_d, _p, store) = temp_store();
    store.applications().upsert(&app("acme", 1)).unwrap();
    let raw: String = store.conn().query_row("SELECT report_json FROM applications WHERE id = 'acme'", [], |r| r.get(0)).unwrap();
    let v: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(v["headline"], "Frontend Engineer");
    let valid: i64 = store.conn().query_row("SELECT json_valid(report_json) FROM applications WHERE id = 'acme'", [], |r| r.get(0)).unwrap();
    assert_eq!(valid, 1);
}

// ------------------------------------------------------------------ review fixes

/// The real migrations plus `extra`, numbered after the last real one (tests of what a future
/// migration may and may not do).
fn after_real(extra: &[(&'static str, &'static str)]) -> Vec<Migration> {
    let mut list = MIGRATIONS.to_vec();
    for (name, sql) in extra {
        let version = list.last().map_or(1, |m| m.version + 1);
        list.push(Migration { version, name, sql });
    }
    list
}

/// The version the first extra migration gets.
fn next_version() -> u32 {
    MIGRATIONS.last().map_or(1, |m| m.version + 1)
}

#[test]
fn a_migration_can_rebuild_a_parent_table_without_cascading_deletes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    {
        let store = Store::open(&path).unwrap();
        store.applications().upsert(&app("acme", 1)).unwrap();
        store.chats().put("acme", &[json!({"role": "user", "content": "hi"})]).unwrap();
    }
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    conn.pragma_update(None, "foreign_keys", true).unwrap();
    // The standard SQLite table rebuild: new table, copy, drop the old one, rename.
    let ddl: String = conn.query_row("SELECT sql FROM sqlite_master WHERE name = 'applications'", [], |r| r.get(0)).unwrap();
    let sql = format!(
        "{}; INSERT INTO applications_new SELECT * FROM applications; DROP TABLE applications; ALTER TABLE applications_new RENAME TO applications;",
        ddl.replacen("CREATE TABLE applications", "CREATE TABLE applications_new", 1)
    );
    let list = after_real(&[("rebuild", Box::leak(sql.into_boxed_str()))]);
    assert_eq!(migrations::apply(&mut conn, &list).unwrap(), vec![next_version()]);
    let count = |t: &str| conn.query_row(&format!("SELECT count(*) FROM {t}"), [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(count("application_events"), 1, "dropping the old table must not cascade to events");
    assert_eq!(count("chat_threads"), 1, "nor to chat threads");
    let fk: i64 = conn.query_row("PRAGMA foreign_keys", [], |r| r.get(0)).unwrap();
    assert_eq!(fk, 1, "foreign keys are switched back on afterwards");
}

#[test]
fn a_migration_that_breaks_foreign_keys_is_rolled_back() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    {
        let store = Store::open(&path).unwrap();
        store.applications().upsert(&app("acme", 1)).unwrap();
    }
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    let list = after_real(&[("orphans", "DELETE FROM applications;")]);
    let err = format!("{:#}", migrations::apply(&mut conn, &list).unwrap_err());
    assert!(err.contains("foreign key"), "{err}");
    let apps: i64 = conn.query_row("SELECT count(*) FROM applications", [], |r| r.get(0)).unwrap();
    assert_eq!(apps, 1, "rolled back");
    assert_eq!(conn.query_row("SELECT MAX(version) FROM schema_migrations", [], |r| r.get::<_, u32>(0)).unwrap(), next_version() - 1);
}

#[test]
fn reads_see_one_consistent_snapshot_while_another_connection_writes() {
    let (_d, path, reader) = temp_store();
    let mut a = app("acme", 1);
    reader.applications().upsert(&a).unwrap();
    let writer = {
        let path = path.clone();
        std::thread::spawn(move || {
            let w = Store::open(&path).unwrap();
            for i in 0..400u32 {
                // Every committed version has exactly `builds` events (within the MAX_EVENTS cap).
                let n = 2 + i % (MAX_EVENTS as u32 - 1);
                a.builds = n;
                a.events = (0..n).map(|j| Event { at_ms: u64::from(j), kind: "rebuilt".into(), detail: String::new() }).collect();
                w.applications().upsert(&a).unwrap();
            }
        })
    };
    // At least one read, then until the writer ends (finished or panicked: never hangs).
    loop {
        let got = reader.applications().get("acme").unwrap().unwrap();
        assert_eq!(got.events.len(), got.builds as usize, "get() mixed two versions");
        let listed = reader.applications().list().unwrap();
        assert_eq!(listed[0].events.len(), listed[0].builds as usize, "list() mixed two versions");
        if writer.is_finished() {
            break;
        }
    }
    writer.join().expect("the writer thread failed");
}

#[test]
fn contact_addresses_are_unique_per_application_regardless_of_case() {
    let (_d, _p, store) = temp_store();
    let o = store.outreach();
    o.insert_contact(&contact("c-1", "acme", "jane@acme.io")).unwrap();
    assert!(o.insert_contact(&contact("c-2", "acme", "Jane@Acme.io")).is_err());
}

#[test]
fn upsert_applies_the_same_event_cap_as_push_event() {
    let (_d, _p, store) = temp_store();
    let mut a = app("acme", 1);
    a.events.extend((0..(MAX_EVENTS as u64 + 49)).map(|i| Event { at_ms: 2 + i, kind: "download".into(), detail: format!("#{i}") }));
    store.applications().upsert(&a).unwrap();
    let events = store.applications().get("acme").unwrap().unwrap().events;
    assert_eq!(events.len(), MAX_EVENTS);
    assert_eq!(events[0].kind, "built", "the first event is kept");
    assert_eq!(events.last().unwrap().detail, format!("#{}", MAX_EVENTS + 48), "and the newest");
    assert_eq!(events[1].detail, "#50");
}

#[test]
fn old_foreign_key_damage_does_not_block_new_migrations() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    drop(Store::open(&path).unwrap());
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    // An orphan written with foreign keys off (the stock sqlite3 shell's default).
    conn.pragma_update(None, "foreign_keys", false).unwrap();
    conn.execute("INSERT INTO application_events (app_id, seq, at_ms, kind, detail) VALUES ('ghost', 1, 0, 'x', '')", []).unwrap();
    let list = after_real(&[("harmless", "CREATE TABLE extra (x INTEGER);")]);
    assert_eq!(migrations::apply(&mut conn, &list).unwrap(), vec![next_version()], "the orphan predates the new migration, so it is not blamed");
    // A migration that adds new damage is still refused.
    let list = after_real(&[("harmless", "CREATE TABLE extra (x INTEGER);"), ("orphans", "INSERT INTO application_events VALUES ('ghost2', 1, 0, 'x', '');")]);
    let err = format!("{:#}", migrations::apply(&mut conn, &list).unwrap_err());
    assert!(err.contains(&format!("V{}", next_version() + 1)) && err.contains("application_events"), "{err}");
}

#[test]
fn an_empty_migration_list_still_refuses_a_newer_database() {
    let (_d, path, store) = temp_store();
    drop(store);
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    assert!(migrations::apply(&mut conn, &[]).is_err(), "the database has V1, which an empty list doesn't know");
}

#[test]
fn opening_an_up_to_date_database_takes_no_write_lock() {
    let (_d, path, writer) = temp_store();
    writer.conn().execute_batch("BEGIN IMMEDIATE; INSERT INTO settings (key, value, updated_ms) VALUES ('k', '1', 0);").unwrap();
    let started = std::time::Instant::now();
    let other = Store::open(&path).expect("nothing to migrate, so no need to wait for the writer");
    assert!(started.elapsed() < std::time::Duration::from_secs(2), "open waited {:?}", started.elapsed());
    assert_eq!(other.settings().get("k").unwrap(), None);
    writer.conn().execute_batch("COMMIT").unwrap();
}

#[test]
fn old_foreign_key_damage_survives_a_table_rebuild_that_renumbers_rows() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    drop(Store::open(&path).unwrap());
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    conn.pragma_update(None, "foreign_keys", false).unwrap();
    conn.execute("INSERT INTO application_events (rowid, app_id, seq, at_ms, kind, detail) VALUES (57, 'ghost', 1, 0, 'x', '')", []).unwrap();
    let ddl: String = conn.query_row("SELECT sql FROM sqlite_master WHERE name = 'application_events'", [], |r| r.get(0)).unwrap();
    let sql = format!(
        "{}; INSERT INTO events_new (app_id, seq, at_ms, kind, detail) SELECT app_id, seq, at_ms, kind, detail FROM application_events;
         DROP TABLE application_events; ALTER TABLE events_new RENAME TO application_events;",
        ddl.replacen("CREATE TABLE application_events", "CREATE TABLE events_new", 1)
    );
    let list = after_real(&[("rebuild_events", Box::leak(sql.into_boxed_str()))]);
    assert_eq!(migrations::apply(&mut conn, &list).unwrap(), vec![next_version()], "the same orphan under a new rowid is not new damage");
}

#[test]
fn new_foreign_key_damage_is_caught_even_where_rows_look_alike() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    drop(Store::open(&path).unwrap());
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    conn.pragma_update(None, "foreign_keys", false).unwrap();
    // A WITHOUT ROWID child table: foreign_key_check reports no rowid, so its rows all look alike.
    conn.execute_batch(
        "CREATE TABLE notes (k TEXT PRIMARY KEY, app_id TEXT REFERENCES applications (id)) WITHOUT ROWID;
         INSERT INTO notes VALUES ('a', 'ghost');",
    )
    .unwrap();
    let list = after_real(&[("more_orphans", "INSERT INTO notes VALUES ('b', 'ghost'), ('c', 'ghost');")]);
    let err = format!("{:#}", migrations::apply(&mut conn, &list).unwrap_err());
    assert!(err.contains(&format!("V{}", next_version())) && err.contains("notes"), "{err}");
}

// ------------------------------------------------------------------ jd-title-headline V23

#[test]
fn v23_mission_role_round_trips_and_is_checked() {
    let (_d, _p, store) = temp_store();
    let mut a = app("quill", 2_000);
    a.role = Some("Senior Frontend Engineer".into());
    a.role_by = Some("source".into());
    a.role_ai = true;
    a.report.headline_origin = Some("jd_title".into());
    a.report.headline_removed = vec!["Staff".into()];
    store.applications().upsert(&a).unwrap();
    let back = store.applications().get("quill").unwrap().unwrap();
    assert_eq!(back.role.as_deref(), Some("Senior Frontend Engineer"));
    assert_eq!(back.role_by.as_deref(), Some("source"));
    assert!(back.role_ai);
    assert_eq!(back.report.headline_origin.as_deref(), Some("jd_title"));
    assert_eq!(back.report.headline_removed, vec!["Staff".to_string()]);
    let v = serde_json::to_value(&back).unwrap();
    assert_eq!(v["role"], "Senior Frontend Engineer");
    assert_eq!(v["role_by"], "source");
    assert_eq!(v["role_ai"], true);

    // An unset role stays out of the JSON (the legacy shape, like company).
    let plain = serde_json::to_value(app("plain", 1)).unwrap();
    assert!(plain.get("role").is_none() && plain.get("role_by").is_none() && plain.get("role_ai").is_none());

    // The CHECKs: origin in the fixed set, role 1..=80 characters.
    let conn = store.conn();
    assert!(conn.execute("UPDATE applications SET role_by = 'guess' WHERE id = 'quill'", []).is_err());
    assert!(conn.execute("UPDATE applications SET role = ?1 WHERE id = 'quill'", ["x".repeat(81)]).is_err());
    assert!(conn.execute("UPDATE applications SET role = '' WHERE id = 'quill'", []).is_err());
    assert!(conn.execute("UPDATE applications SET role = ?1, role_by = 'user' WHERE id = 'quill'", ["x".repeat(80)]).is_ok());
    assert!(conn.execute("UPDATE applications SET role_ai = 2 WHERE id = 'quill'", []).is_err());
}
