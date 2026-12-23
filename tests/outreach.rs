//! Outreach store: contacts, drafts/sent emails, send cap, follow-ups, and reply matching.

use resume::outreach::{valid_email, EmailKind, EmailStatus, Incoming, NewContact, Outreach};
use resume::sentiment::Sentiment;
use resume::store::SharedStore;

const DAY: u64 = 24 * 60 * 60 * 1000;

fn tmp() -> (tempfile::TempDir, std::path::PathBuf) {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("resume.db");
    (d, p)
}

/// Outreach over its own connection to the database at `p` (reopening sees what was committed).
fn open(p: &std::path::Path) -> anyhow::Result<Outreach> {
    Outreach::load(SharedStore::open(p)?)
}

fn contact(name: &str, email: &str) -> NewContact {
    NewContact { name: name.into(), email: email.into(), role: "Recruiter".into() }
}

fn incoming(from: &str, subject: &str, body: &str, id: &str, in_reply_to: Option<&str>, at: u64) -> Incoming {
    Incoming {
        from: from.into(),
        subject: subject.into(),
        body: body.into(),
        message_id: id.into(),
        in_reply_to: in_reply_to.map(Into::into),
        received_ms: at,
    }
}

#[test]
fn email_validation_rejects_malformed_and_header_injection() {
    for ok in ["jane@acme.example", "Jane.Doe+jobs@sub.acme.co.uk", "a_b@x.io"] {
        assert!(valid_email(ok), "{ok}");
    }
    for bad in ["", "jane", "jane@", "@acme.com", "jane@acme", "jane doe@acme.com", "jane@acme.example\r\nBcc: x@y.com", "jane@acme.example,other@x.com", "<jane@acme.example>"] {
        assert!(!valid_email(bad), "{bad:?}");
    }
}

#[test]
fn contacts_are_validated_persisted_and_scoped_to_an_application() {
    let (_d, p) = tmp();
    let id = {
        let mut o = open(&p).unwrap();
        assert!(o.add_contact("acme-frontend", contact("Jane", "not-an-email")).is_err());
        assert!(o.add_contact("acme-frontend", contact("", "jane@acme.example")).is_err(), "name required");
        let c = o.add_contact("acme-frontend", contact("Jane Doe", "Jane@Acme.example")).unwrap();
        assert_eq!(c.email, "jane@acme.example", "emails are normalized to lowercase");
        assert!(o.add_contact("acme-frontend", contact("Jane again", "jane@acme.example")).is_err(), "no duplicate contact per app");
        o.add_contact("other-job", contact("Sam", "sam@other.io")).unwrap();
        c.id
    };
    let o = open(&p).unwrap();
    let mine = o.contacts_for("acme-frontend");
    assert_eq!(mine.len(), 1);
    assert_eq!(mine[0].id, id);
    assert!(resume::tracker::valid_id(&id), "ids are URL-safe: {id}");
}

#[test]
fn drafts_are_editable_until_sent() {
    let (_d, p) = tmp();
    let mut o = open(&p).unwrap();
    let c = o.add_contact("acme", contact("Jane", "jane@acme.example")).unwrap();
    let e = o.create_draft("acme", &c.id, EmailKind::Initial, "Hello", "Body", true).unwrap();
    assert_eq!(e.status, EmailStatus::Draft);
    o.update_draft(&e.id, "Hello Jane", "Better body").unwrap();
    assert!(o.update_draft(&e.id, "x\r\nBcc: evil@x.com", "b").is_err(), "no newlines in subjects");
    o.mark_sent(&e.id, "<m1@mail.gmail.com>", 1_000).unwrap();
    assert!(o.update_draft(&e.id, "changed", "changed").is_err(), "sent emails are immutable");
    let reloaded = open(&p).unwrap();
    let sent = reloaded.email(&e.id).unwrap();
    assert_eq!(sent.status, EmailStatus::Sent);
    assert_eq!(sent.subject, "Hello Jane");
    assert_eq!(sent.message_id.as_deref(), Some("<m1@mail.gmail.com>"));
    assert!(o.create_draft("acme", "c-missing", EmailKind::Initial, "s", "b", false).is_err(), "contact must exist");
}

#[test]
fn the_daily_cap_counts_sends_in_the_last_24_hours() {
    let (_d, p) = tmp();
    let mut o = open(&p).unwrap();
    let c = o.add_contact("acme", contact("Jane", "jane@acme.example")).unwrap();
    let now = 10 * DAY;
    for i in 0..3u64 {
        let e = o.create_draft("acme", &c.id, EmailKind::Initial, "s", "b", false).unwrap();
        // one old send (yesterday-minus), two recent
        let at = if i == 0 { now - DAY - 1 } else { now - 1000 };
        o.mark_sent(&e.id, &format!("<m{i}@x>"), at).unwrap();
    }
    assert_eq!(o.sent_in_last_day(now), 2);
    assert!(o.check_cap(now, 3).is_ok());
    assert!(o.check_cap(now, 2).unwrap_err().to_string().contains("daily"));
}

#[test]
fn follow_ups_are_due_only_without_a_reply_and_only_once() {
    let (_d, p) = tmp();
    let mut o = open(&p).unwrap();
    let jane = o.add_contact("acme", contact("Jane", "jane@acme.example")).unwrap();
    let sam = o.add_contact("beta", contact("Sam", "sam@beta.io")).unwrap();
    let e1 = o.create_draft("acme", &jane.id, EmailKind::Initial, "s", "b", true).unwrap();
    o.mark_sent(&e1.id, "<a1@x>", 0).unwrap();
    let e2 = o.create_draft("beta", &sam.id, EmailKind::Initial, "s", "b", true).unwrap();
    o.mark_sent(&e2.id, "<b1@x>", 0).unwrap();

    // Not due before 5 days.
    assert!(o.due_follow_ups(4 * DAY, 5).is_empty());
    // Both due after 5 days.
    assert_eq!(o.due_follow_ups(6 * DAY, 5).len(), 2);
    // Sam replied: no follow-up for Sam.
    o.record_reply(incoming("Sam <SAM@beta.io>", "Re: s", "Thanks!", "<r1@x>", Some("<b1@x>"), DAY), Sentiment::default())
        .unwrap()
        .expect("reply from a contact");
    let due = o.due_follow_ups(6 * DAY, 5);
    assert_eq!(due.len(), 1);
    assert_eq!(due[0].id, e1.id);
    // A follow-up draft for Jane exists: not due again.
    o.create_draft("acme", &jane.id, EmailKind::FollowUp, "Re: s", "bump", false).unwrap();
    assert!(o.due_follow_ups(6 * DAY, 5).is_empty());
}

#[test]
fn replies_match_contacts_by_address_or_thread_and_are_deduplicated() {
    let (_d, p) = tmp();
    let mut o = open(&p).unwrap();
    let jane = o.add_contact("acme", contact("Jane", "jane@acme.example")).unwrap();
    let e = o.create_draft("acme", &jane.id, EmailKind::Initial, "s", "b", true).unwrap();
    o.mark_sent(&e.id, "<sent1@x>", 0).unwrap();

    // From the contact: matched.
    let r = o.record_reply(incoming("\"Jane D\" <jane@acme.example>", "Re: s", "Let's chat", "<in1@x>", None, 5), Sentiment::default()).unwrap().unwrap();
    assert_eq!(r.app_id, "acme");
    assert_eq!(r.contact_id, jane.id);
    // Same message again: ignored.
    assert!(o.record_reply(incoming("jane@acme.example", "Re: s", "Let's chat", "<in1@x>", None, 5), Sentiment::default()).unwrap().is_none());
    // A colleague replying on the thread: matched by In-Reply-To.
    let r2 = o.record_reply(incoming("boss@acme.com", "Re: s", "Looping in", "<in2@x>", Some("<sent1@x>"), 6), Sentiment::default()).unwrap().unwrap();
    assert_eq!(r2.app_id, "acme");
    // Unrelated mail: ignored.
    assert!(o.record_reply(incoming("news@shop.com", "Sale", "50% off", "<in3@x>", None, 7), Sentiment::default()).unwrap().is_none());
    assert_eq!(o.replies().len(), 2);
    // Body snippets are bounded.
    let long = "x".repeat(5000);
    let r3 = o.record_reply(incoming("jane@acme.example", "Re", &long, "<in4@x>", None, 8), Sentiment::default()).unwrap().unwrap();
    assert!(r3.snippet.chars().count() <= 500);
}

#[test]
fn every_change_is_written_through_and_survives_a_reopen() {
    let (_d, p) = tmp();
    let (jane, sent, deleted, reply) = {
        let mut o = open(&p).unwrap();
        let jane = o.add_contact("acme", contact("Jane", "jane@acme.example")).unwrap();
        let gone = o.add_contact("acme", contact("Gone", "gone@acme.com")).unwrap();
        o.remove_contact(&gone.id).unwrap();
        let sent = o.create_draft("acme", &jane.id, EmailKind::Initial, "Hello", "Body", true).unwrap();
        o.update_draft_with(&sent.id, "Hello again", "Better body", Some(true)).unwrap();
        o.set_attach_pdf(&sent.id, false).unwrap();
        o.mark_sent(&sent.id, "<out1@x>", 1_000).unwrap();
        let deleted = o.create_draft("acme", &jane.id, EmailKind::FollowUp, "Later", "Body", false).unwrap();
        o.delete_draft(&deleted.id).unwrap();
        let failed = o.create_draft("acme", &jane.id, EmailKind::FollowUp, "Retry", "Body", false).unwrap();
        o.mark_failed(&failed.id, "smtp said no").unwrap();
        let reply = o.record_reply(incoming("Jane <jane@acme.example>", "Re: Hello", "Thanks", "<in1@x>", Some("<out1@x>"), 2_000), Sentiment::default()).unwrap().unwrap();
        o.mark_seen(&reply.id).unwrap();
        o.note_external_send(1_500).unwrap();
        o.set_inbox_cursor(5_000).unwrap();
        (jane, sent, deleted, reply)
    };
    let o = open(&p).unwrap();
    assert_eq!(o.contacts().len(), 1);
    assert_eq!(o.contact(&jane.id).unwrap().email, "jane@acme.example");
    let e = o.email(&sent.id).unwrap();
    assert_eq!((e.subject.as_str(), e.body.as_str(), e.polished, e.attach_pdf), ("Hello again", "Better body", true, false));
    assert_eq!((e.status, e.message_id.as_deref(), e.sent_ms), (EmailStatus::Sent, Some("<out1@x>"), Some(1_000)));
    assert!(o.email(&deleted.id).is_none());
    assert_eq!(o.emails().iter().filter(|e| e.status == EmailStatus::Failed).count(), 1);
    assert_eq!(o.emails().iter().find(|e| e.status == EmailStatus::Failed).unwrap().error.as_deref(), Some("smtp said no"));
    assert!(o.replies()[0].seen);
    assert_eq!(o.replies()[0].id, reply.id);
    assert_eq!(o.inbox_cursor_ms(), 5_000);
    assert_eq!(o.sent_in_last_day(2_000), 2, "the sent email and the external send both count");
}

#[test]
fn a_failed_write_rolls_back_memory_and_the_database() {
    let store = SharedStore::in_memory().unwrap();
    let mut o = Outreach::load(store.clone()).unwrap();
    let jane = o.add_contact("acme", contact("Jane", "jane@acme.example")).unwrap();
    let e = o.create_draft("acme", &jane.id, EmailKind::Initial, "Hi", "Body", false).unwrap();
    store
        .with(|s| {
            Ok(s.conn().execute_batch(
                "CREATE TRIGGER no_emails BEFORE UPDATE ON emails BEGIN SELECT RAISE(ABORT, 'disk full'); END;
                 CREATE TRIGGER no_replies BEFORE INSERT ON replies BEGIN SELECT RAISE(ABORT, 'disk full'); END;
                 CREATE TRIGGER no_contacts BEFORE INSERT ON contacts BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
            )?)
        })
        .unwrap();
    assert!(o.mark_sent(&e.id, "<m@x>", 10).is_err());
    assert_eq!(o.email(&e.id).unwrap().status, EmailStatus::Draft, "memory rolled back");
    assert_eq!(o.sent_in_last_day(10), 0, "a send that wasn't recorded doesn't count");
    assert!(o.add_contact("acme", contact("Sam", "sam@acme.com")).is_err());
    assert_eq!(o.contacts().len(), 1);
    // A reply and the cursor move together or not at all.
    let r = o.record_reply(incoming("jane@acme.example", "Re", "Hi", "<in@x>", None, 99), Sentiment::default());
    assert!(r.is_err());
    assert!(o.replies().is_empty());
    assert_eq!(o.inbox_cursor_ms(), 0);
    assert_eq!(store.with(|s| s.outreach().inbox_cursor_ms()).unwrap(), 0, "the cursor write was rolled back with the reply");
}

#[test]
fn control_characters_in_names_are_rejected_up_front() {
    let (_d, p) = tmp();
    let mut o = open(&p).unwrap();
    assert!(o.add_contact("acme", contact("Jane\tDoe", "jane@acme.example")).is_err(), "tabs would make every send fail later");
}
