//! V22 (gmail-agent-pipeline): the `mail_decisions` log and the new `app_mail` columns (`sentiment`,
//! `agent_tries`, `wait_cause`, the `waiting` state), added to a V21 database with rows kept; old
//! suggested rejections and offers converted to Needs you with their mission suggested; the log is
//! append-only, writes one `waiting` entry per email and cause, is pruned at 180 days and stores no
//! address or body. Every company, person and address is FICTIONAL.

use resume::store::app_mail::NewAppMail;
use resume::store::mail_decisions::NewDecision;
use resume::store::migrations::{self, MIGRATIONS};
use resume::store::Store;

const DAY: u64 = 86_400_000;

fn v21_db() -> (tempfile::TempDir, std::path::PathBuf) {
    let v22 = MIGRATIONS.iter().position(|m| m.name == "mail_agent").expect("a migration named mail_agent");
    assert_eq!(MIGRATIONS[v22].version, 22, "numbered after V21 notifications_ai_limit");
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    migrations::apply(&mut conn, &MIGRATIONS[..v22]).unwrap();
    conn.execute_batch(
        r#"
        INSERT INTO applications (id, job, slug, status, notes, created_ms, updated_ms, builds, downloads, jd_file, pdf, tex, match_pct, report_json)
        VALUES ('quill-fe', 'Senior Frontend Engineer · Quillfeather Labs', 'quill-fe', 'applied', '', 1, 2, 1, 0, 'jobs/a.txt', 'output/a.pdf', 'output/a.tex', 80.0, '{}'),
               ('globex-platform', 'Platform Engineer · Globex', 'globex-platform', 'interview', '', 3, 4, 1, 0, 'jobs/b.txt', 'output/b.pdf', 'output/b.tex', 70.0, '{}');
        INSERT INTO app_mail (message_id, from_domain, subject, received_ms, kind, cues_json, snippet, by_claude, app_id, candidates_json, state, from_status, to_status, created_ms, updated_ms, read_ms, ai_state, ai_app_id, ai_confidence, ai_reason)
        VALUES ('<rej-1@quill.example>', 'quill.example', 'Your application', 10, 'rejection', '["not be progressing"]', 'We will not be progressing your application.', 0, 'quill-fe', '[]', 'suggested', 'applied', 'rejected', 10, 10, NULL, NULL, NULL, NULL, ''),
               ('<offer-1@globex.example>', 'globex.example', 'Offer letter', 11, 'offer', '[]', 'We are pleased to offer you the role.', 1, 'globex-platform', '[]', 'suggested', 'interview', 'offer', 11, 11, NULL, 'attached', 'globex-platform', 0.91, 'An offer from Globex.'),
               ('<ack-1@quill.example>', 'quill.example', 'Thanks for applying', 9, 'ack', '[]', '', 0, 'quill-fe', '[]', 'moved', 'generated', 'applied', 9, 9, 9, NULL, NULL, NULL, ''),
               ('<skip-1@shop.example>', '', '', 8, 'other', '[]', '', 0, NULL, '[]', 'skipped', NULL, NULL, 8, 8, 8, NULL, NULL, NULL, ''),
               ('<ack-sug@globex.example>', 'globex.example', 'We received your application', 12, 'ack', '[]', '', 0, 'globex-platform', '[]', 'suggested', 'generated', 'applied', 12, 12, NULL, NULL, NULL, NULL, ''),
               ('<um-1@mail.example>', 'mail.example', 'Thanks for applying', 13, 'ack', '[]', '', 0, NULL, '["quill-fe"]', 'unmatched', NULL, NULL, 13, 13, NULL, NULL, NULL, NULL, '');
        "#,
    )
    .unwrap();
    drop(conn);
    (dir, path)
}

#[test]
fn v22_adds_the_log_and_the_agent_columns_and_keeps_every_row() {
    let (_dir, path) = v21_db();
    let store = Store::open(&path).unwrap();
    assert_eq!(store.schema_version().unwrap(), MIGRATIONS.last().unwrap().version);
    let n = |sql: &str| store.conn().query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(n("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'mail_decisions'"), 1);
    assert_eq!(n("SELECT count(*) FROM app_mail"), 6, "every row kept");
    for col in ["sentiment", "agent_tries", "wait_cause"] {
        assert_eq!(n(&format!("SELECT count(*) FROM pragma_table_info('app_mail') WHERE name = '{col}'")), 1, "{col}");
    }
    // The waiting state and its cause are accepted; an unknown cause is not.
    store
        .conn()
        .execute("INSERT INTO app_mail (message_id, received_ms, kind, state, created_ms, updated_ms, wait_cause) VALUES ('<w@x.example>', 1, 'other', 'waiting', 1, 1, 'ai_off')", [])
        .unwrap();
    assert!(store
        .conn()
        .execute("INSERT INTO app_mail (message_id, received_ms, kind, state, created_ms, updated_ms, wait_cause) VALUES ('<w2@x.example>', 1, 'other', 'waiting', 1, 1, 'whenever')", [])
        .is_err());
    // The other rows' ids and states are kept.
    let ack = store.app_mail().get(3).unwrap().unwrap();
    assert_eq!((ack.message_id.as_str(), ack.state.as_str()), ("<ack-1@quill.example>", "moved"));
    for idx in ["mail_decisions_by_time", "mail_decisions_by_decision", "app_mail_by_time", "app_mail_by_app"] {
        assert_eq!(n(&format!("SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = '{idx}'")), 1, "{idx}");
    }
}

#[test]
fn v22_turns_old_suggested_rejections_and_offers_into_needs_you_with_the_mission_suggested() {
    let (_dir, path) = v21_db();
    let store = Store::open(&path).unwrap();
    let rej = store.app_mail().get(1).unwrap().unwrap();
    assert_eq!(rej.state, "unmatched", "{rej:?}");
    assert_eq!(rej.ai_state.as_deref(), Some("suggested"));
    assert_eq!(rej.ai_app_id.as_deref(), Some("quill-fe"));
    assert_eq!(rej.app_id, None, "nothing attached: it waits for the user");
    assert_eq!((rej.from_status.as_deref(), rej.to_status.as_deref()), (None, None));
    assert_eq!(rej.read_ms, None, "a notification again");
    let offer = store.app_mail().get(2).unwrap().unwrap();
    assert_eq!((offer.state.as_str(), offer.ai_app_id.as_deref(), offer.ai_confidence), ("unmatched", Some("globex-platform"), Some(0.91)));
    // A rule-made suggestion had no AI behind it: no confidence is made up (the HUD says
    // "Suggested" without a percentage).
    assert_eq!(rej.ai_confidence, None);
}

// Review 5.2: Inbox lists emails from the decision log, so every email that waits for the user
// from before V22 gets one `needs_you` entry (by the app), and the log's count agrees with the
// overview's.
#[test]
fn v22_logs_every_email_carried_over_as_needs_you() {
    let (_dir, path) = v21_db();
    let store = Store::open(&path).unwrap();
    let log = store.mail_decisions();
    let needs = log.list(Some("needs_you"), None, 50).unwrap();
    let mut ids: Vec<&str> = needs.iter().map(|e| e.message_id.as_str()).collect();
    ids.sort_unstable();
    assert_eq!(ids, vec!["<ack-sug@globex.example>", "<offer-1@globex.example>", "<rej-1@quill.example>", "<um-1@mail.example>"], "{needs:?}");
    for e in &needs {
        assert_eq!(e.by, "system", "{e:?}");
        assert!(e.reason.contains("carried over"), "{e:?}");
        assert!(e.app_mail_id.is_some(), "{e:?}");
        assert!(!e.domain.is_empty());
    }
    let rej = needs.iter().find(|e| e.message_id == "<rej-1@quill.example>").unwrap();
    assert_eq!((rej.label.as_deref(), rej.app_id.as_deref(), rej.subject.as_str()), (Some("rejection"), Some("quill-fe"), "Your application"));
    let ack = needs.iter().find(|e| e.message_id == "<ack-sug@globex.example>").unwrap();
    assert_eq!(ack.app_id.as_deref(), Some("globex-platform"));
    // Rows that wait for nobody get no entry.
    assert_eq!(log.list(None, None, 50).unwrap().len(), 4);
    assert_eq!(log.counts().unwrap()["needs_you"], store.app_mail().needs_you_count().unwrap());
}

// Review 5.2: personal subjects and the agent's summaries do not pile up in `app_mail` either.
#[test]
fn old_rows_nobody_waits_on_lose_their_text_after_180_days_and_keep_their_message_id() {
    let store = Store::open_in_memory().unwrap();
    let mail = store.app_mail();
    let now = 400 * DAY;
    let row = |id: &str, state: &str, at_ms: u64| NewAppMail {
        message_id: id.into(),
        from_domain: "bank.example".into(),
        subject: "Your card payment is late".into(),
        received_ms: at_ms,
        kind: "other".into(),
        cues: vec!["late".into()],
        snippet: "A short snippet.".into(),
        by_claude: true,
        app_id: None,
        candidates: vec![],
        state: state.into(),
        from_status: None,
        to_status: None,
        at_ms,
    };
    let mut old = vec![];
    for (n, state) in ["skipped", "info", "undone", "dismissed"].iter().enumerate() {
        let id = mail.insert(&row(&format!("<old-{n}@bank.example>"), state, now - 181 * DAY)).unwrap();
        mail.set_ai(id, &resume::store::app_mail::AiNote { state: "none", app_id: None, confidence: Some(0.1), reason: "not about a job application: a bank notice".into() }).unwrap();
        mail.set_ai_names(id, "Bank", "Card").unwrap();
        old.push(id);
    }
    let fresh = mail.insert(&row("<new@bank.example>", "skipped", now - 179 * DAY)).unwrap();
    let waits = mail.insert(&row("<wait@bank.example>", "unmatched", now - 181 * DAY)).unwrap();
    let moved = mail.insert(&row("<moved@bank.example>", "moved", now - 181 * DAY)).unwrap();
    assert_eq!(mail.prune_text(now).unwrap(), 4);
    for id in old {
        let r = mail.get(id).unwrap().unwrap();
        assert_eq!((r.subject.as_str(), r.snippet.as_str(), r.ai_reason.as_str(), r.ai_company.as_str(), r.ai_title.as_str()), ("", "", "", "", ""), "{r:?}");
        assert!(r.cues.is_empty());
        assert!(r.message_id.starts_with("<old-"), "kept for de-duplication");
        assert_eq!(r.from_domain, "bank.example");
    }
    for id in [fresh, waits, moved] {
        assert_eq!(mail.get(id).unwrap().unwrap().subject, "Your card payment is late");
    }
    assert!(mail.known_ids().unwrap().contains("<old-0@bank.example>"));
    assert_eq!(mail.prune_text(now).unwrap(), 0, "once");
}

fn entry(msg: &str, decision: &str, by: &str, reason: &str, at_ms: u64) -> NewDecision {
    NewDecision {
        at_ms,
        message_id: msg.into(),
        app_mail_id: None,
        decision: decision.into(),
        by: by.into(),
        label: None,
        sentiment: None,
        confidence: None,
        app_id: None,
        from_status: None,
        to_status: None,
        domain: "quill.example".into(),
        subject: "Your application".into(),
        reason: reason.into(),
        evidence: vec![],
    }
}

#[test]
fn the_log_is_append_only_newest_first_with_filters_and_paging() {
    let store = Store::open_in_memory().unwrap();
    let log = store.mail_decisions();
    let a = log.insert(&entry("<a@x.example>", "waiting", "system", "waiting: the usage limit was reached", 1_000)).unwrap();
    let b = log.insert(&entry("<a@x.example>", "moved", "agent", "A rejection from Quillfeather Labs.", 2_000)).unwrap();
    let c = log.insert(&entry("<b@x.example>", "skipped", "agent", "not about a job application: a shop receipt", 3_000)).unwrap();
    assert!(a < b && b < c);
    // Waiting, then decided: both entries are kept.
    let all = log.list(None, None, 50).unwrap();
    assert_eq!(all.iter().map(|e| e.id).collect::<Vec<_>>(), vec![c, b, a], "newest first");
    let skipped = log.list(Some("skipped"), None, 50).unwrap();
    assert_eq!(skipped.len(), 1);
    assert!(skipped[0].reason.starts_with("not about a job application"));
    // A filter shows each email's current decision only: the earlier waiting entry is history.
    assert!(log.list(Some("waiting"), None, 50).unwrap().is_empty());
    // Paging: before an id.
    let page = log.list(None, Some(b), 50).unwrap();
    assert_eq!(page.iter().map(|e| e.id).collect::<Vec<_>>(), vec![a]);
    assert_eq!(log.list(None, None, 1).unwrap().len(), 1);
    let counts = log.counts().unwrap();
    assert_eq!(counts.get("moved"), Some(&1));
    assert_eq!(counts.get("skipped"), Some(&1));
    assert_eq!(counts.get("waiting").copied().unwrap_or(0), 0);
    // Append-only: no update or delete API, and an unknown decision or author is refused.
    assert!(log.insert(&entry("<c@x.example>", "suggested", "agent", "x", 4_000)).is_err());
    assert!(log.insert(&entry("<c@x.example>", "moved", "claude", "x", 4_000)).is_err());
}

#[test]
fn one_waiting_entry_per_email_and_cause() {
    let store = Store::open_in_memory().unwrap();
    let log = store.mail_decisions();
    let off = entry("<w@x.example>", "waiting", "system", "waiting: AI is off", 1_000);
    assert!(log.log_waiting(&off).unwrap().is_some());
    assert!(log.log_waiting(&NewDecision { at_ms: 2_000, ..off.clone() }).unwrap().is_none(), "the same cause again: no new entry");
    let limit = entry("<w@x.example>", "waiting", "system", "waiting: the usage limit was reached", 3_000);
    assert!(log.log_waiting(&limit).unwrap().is_some(), "a new cause: one more entry");
    assert!(log.log_waiting(&entry("<w2@x.example>", "waiting", "system", "waiting: AI is off", 3_000)).unwrap().is_some(), "another email");
    assert_eq!(log.list(None, None, 50).unwrap().len(), 3);
}

#[test]
fn pruning_drops_entries_older_than_180_days() {
    let store = Store::open_in_memory().unwrap();
    let log = store.mail_decisions();
    let now = 400 * DAY;
    log.insert(&entry("<old@x.example>", "skipped", "agent", "old", now - 181 * DAY)).unwrap();
    log.insert(&entry("<new@x.example>", "skipped", "agent", "new", now - 179 * DAY)).unwrap();
    assert_eq!(log.prune(now).unwrap(), 1);
    let left = log.list(None, None, 50).unwrap();
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].reason, "new");
}

#[test]
fn the_log_stores_no_address_and_no_body() {
    let store = Store::open_in_memory().unwrap();
    let log = store.mail_decisions();
    let long_body = "Dear Jordan, ".repeat(100);
    let e = NewDecision {
        subject: format!("Re: jordan.sample@example.com {long_body}"),
        reason: "Rejection from talent@quill.example, call +1 415 555 0100 or see https://quill.example/x".into(),
        evidence: vec!["write to hr@quill.example".into()],
        ..entry("<p@x.example>", "moved", "agent", "", 1_000)
    };
    log.insert(&e).unwrap();
    let got = &log.list(None, None, 50).unwrap()[0];
    assert!(got.subject.chars().count() <= 200, "{}", got.subject.len());
    assert!(got.reason.chars().count() <= 200);
    for text in [got.subject.as_str(), got.reason.as_str(), &got.evidence.join(" ")] {
        assert!(!text.contains('@'), "no address: {text}");
        assert!(!text.contains("555 0100"), "no phone: {text}");
        assert!(!text.contains("https://"), "no link: {text}");
    }
    // The table has no column that could hold a body or an address.
    let cols: Vec<String> = store.conn().prepare("SELECT name FROM pragma_table_info('mail_decisions')").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    for banned in ["body", "snippet", "from", "from_address", "address"] {
        assert!(!cols.iter().any(|c| c == banned), "{banned} in {cols:?}");
    }
}

#[test]
fn a_waiting_row_is_put_in_place_when_it_is_decided() {
    let store = Store::open_in_memory().unwrap();
    let mail = store.app_mail();
    let row = |state: &str| NewAppMail {
        message_id: "<w@quill.example>".into(),
        from_domain: "quill.example".into(),
        subject: "Your application".into(),
        received_ms: 5,
        kind: "other".into(),
        cues: vec![],
        snippet: String::new(),
        by_claude: false,
        app_id: None,
        candidates: vec![],
        state: state.into(),
        from_status: None,
        to_status: None,
        at_ms: 10,
    };
    let id = mail.put(&row("waiting")).unwrap();
    mail.set_agent(id, None, 1, Some("limit")).unwrap();
    assert_eq!(mail.waiting_count().unwrap(), 1);
    assert_eq!(mail.wait_cause().unwrap().as_deref(), Some("limit"));
    let w = mail.waiting_rows(40).unwrap();
    assert_eq!(w.len(), 1);
    assert_eq!((w[0].agent_tries, w[0].wait_cause.as_deref()), (1, Some("limit")));
    let again = mail.put(&NewAppMail { kind: "rejection".into(), state: "unmatched".into(), ..row("") }).unwrap();
    assert_eq!(again, id, "the same row, so its log entries stay linked");
    mail.set_agent(id, Some("negative"), 1, None).unwrap();
    let r = mail.get(id).unwrap().unwrap();
    assert_eq!((r.state.as_str(), r.sentiment.as_deref(), r.wait_cause.as_deref()), ("unmatched", Some("negative"), None));
    assert_eq!(mail.waiting_count().unwrap(), 0);
    assert_eq!(mail.needs_you_count().unwrap(), 1);
}
