//! Mail plumbing: outgoing MIME, incoming parsing, secret storage.

use resume::mail::{build_message, parse_incoming, MemorySecrets, Outgoing, SecretStore};

fn out(subject: &str, attach: bool, in_reply_to: Option<&str>) -> Outgoing {
    Outgoing {
        to_name: "Jane Doe".into(),
        to_email: "jane@acme.example".into(),
        subject: subject.into(),
        body: "Hi Jane,\n\nShort note.\n\nThanks,\nJordan".into(),
        attachment: attach.then(|| ("Jordan-Acme-Resume.pdf".to_string(), b"%PDF-1.4 fake pdf bytes".to_vec())),
        in_reply_to: in_reply_to.map(Into::into),
    }
}

#[test]
fn outgoing_message_carries_headers_body_and_the_pdf() {
    let (msg, id) = build_message("Jordan Sample", "jordan.sample@example.com", &out("Senior Frontend Engineer at Acme", true, None)).unwrap();
    let raw = String::from_utf8(msg.formatted()).unwrap();
    assert!(id.starts_with('<') && id.ends_with('>') && id.contains('@'), "{id}");
    assert!(raw.contains(&format!("Message-ID: {id}")), "{raw}");
    assert!(raw.contains("Subject: Senior Frontend Engineer at Acme"));
    assert!(raw.contains("To: \"Jane Doe\" <jane@acme.example>") || raw.contains("To: Jane Doe <jane@acme.example>"), "{raw}");
    assert!(raw.contains("From: \"Jordan Sample\" <jordan.sample@example.com>") || raw.contains("From: Jordan Sample <jordan.sample@example.com>"));
    assert!(raw.contains("application/pdf"));
    assert!(raw.contains("Jordan-Acme-Resume.pdf"));
    assert!(raw.contains("Short note."));
}

#[test]
fn follow_ups_thread_with_in_reply_to_and_references() {
    let (msg, _) = build_message("Jordan", "p@gmail.com", &out("Re: Hello", false, Some("<orig-1@x.local>"))).unwrap();
    let raw = String::from_utf8(msg.formatted()).unwrap();
    assert!(raw.contains("In-Reply-To: <orig-1@x.local>"), "{raw}");
    assert!(raw.contains("References: <orig-1@x.local>"), "{raw}");
    assert!(!raw.contains("application/pdf"));
}

#[test]
fn header_injection_and_bad_addresses_are_refused() {
    assert!(build_message("Jordan", "p@gmail.com", &out("Hello\r\nBcc: evil@x.com", false, None)).is_err());
    let mut o = out("Hello", false, None);
    o.to_email = "jane@acme.example, evil@x.com".into();
    assert!(build_message("Jordan", "p@gmail.com", &o).is_err());
    let mut o = out("Hello", false, None);
    o.to_name = "Jane\r\nBcc: evil@x.com".into();
    assert!(build_message("Jordan", "p@gmail.com", &o).is_err());
}

#[test]
fn incoming_mail_is_parsed_to_text_with_threading_and_date() {
    let raw = std::fs::read(std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/mail/reply.eml")).unwrap();
    let m = parse_incoming(&raw).unwrap();
    assert_eq!(m.from, "\"Jane Doe\" <jane@acme.example>");
    assert_eq!(m.subject, "Re: Senior Frontend Engineer at Acme");
    assert_eq!(m.message_id, "<CAJane123@mail.gmail.com>");
    assert_eq!(m.in_reply_to.as_deref(), Some("<jordan-1@resume-hud.local>"));
    assert_eq!(m.received_ms, 1_796_409_000_000);
    assert!(m.body.contains("Are you available for a 30 minute call next Tuesday?"), "{}", m.body);
    assert!(!m.body.contains("I am reaching out about the role"), "quoted history is stripped: {}", m.body);
    assert!(!m.body.contains("<p>"), "plain text preferred over html");
}

#[test]
fn secrets_round_trip_and_are_never_listed() {
    let s = MemorySecrets::default();
    assert!(s.get("jordan.sample@example.com").unwrap().is_none());
    s.set("jordan.sample@example.com", "abcd efgh ijkl mnop").unwrap();
    assert_eq!(s.get("jordan.sample@example.com").unwrap().as_deref(), Some("abcd efgh ijkl mnop"));
    s.delete("jordan.sample@example.com").unwrap();
    assert!(s.get("jordan.sample@example.com").unwrap().is_none());
}
