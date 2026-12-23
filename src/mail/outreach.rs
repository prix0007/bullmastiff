//! Outreach: contacts per application, draft/sent emails, replies, send cap and follow-ups.
//! Kept in memory and written through to the store (`contacts`, `emails`, `replies`, the send log
//! and the inbox cursor): every change writes only what it touched, in one transaction, and
//! memory is restored if the write fails (the same guarantees as the tracker).

use crate::sentiment::Sentiment;
use crate::store::{changes, SharedStore, Store};
use crate::tracker::now_ms;
use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};

const DAY_MS: u64 = 24 * 60 * 60 * 1000;
const MAX_SNIPPET: usize = 500;
const MAX_SUBJECT: usize = 200;
const MAX_BODY: usize = 20_000;

/// A deliberately strict address check: one plain `local@domain.tld`, no display names,
/// whitespace, commas, angle brackets or control characters (header injection).
pub fn valid_email(s: &str) -> bool {
    let Some((local, domain)) = s.split_once('@') else { return false };
    let ok_local = !local.is_empty()
        && local.len() <= 64
        && local.chars().all(|c| c.is_ascii_alphanumeric() || "._+-%".contains(c));
    let labels: Vec<&str> = domain.split('.').collect();
    let ok_domain = domain.len() <= 253
        && labels.len() >= 2
        && labels.iter().all(|l| !l.is_empty() && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        && labels.last().is_some_and(|tld| tld.len() >= 2 && tld.chars().all(|c| c.is_ascii_alphabetic()));
    ok_local && ok_domain
}

/// Extract the bare address from "Name <addr>" / "<addr>" / "addr", lowercased.
pub fn bare_address(from: &str) -> String {
    let s = match (from.rfind('<'), from.rfind('>')) {
        (Some(a), Some(b)) if b > a => &from[a + 1..b],
        _ => from,
    };
    s.trim().trim_matches('"').to_ascii_lowercase()
}

fn no_newlines(s: &str) -> bool {
    !s.chars().any(|c| c == '\r' || c == '\n' || c == '\0')
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Contact {
    pub id: String,
    pub app_id: String,
    pub name: String,
    pub email: String,
    #[serde(default)]
    pub role: String,
    pub added_ms: u64,
    /// Where they work (add-assistant 6.4); empty when unknown (and then left out of the JSON).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub company: String,
}

#[derive(Clone, Debug)]
pub struct NewContact {
    pub name: String,
    pub email: String,
    pub role: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EmailKind {
    Initial,
    FollowUp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EmailStatus {
    Draft,
    Sent,
    Failed,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Email {
    pub id: String,
    pub app_id: String,
    pub contact_id: String,
    pub kind: EmailKind,
    pub subject: String,
    pub body: String,
    pub attach_pdf: bool,
    pub status: EmailStatus,
    pub created_ms: u64,
    #[serde(default)]
    pub sent_ms: Option<u64>,
    #[serde(default)]
    pub message_id: Option<String>,
    /// For follow-ups: the Message-ID this replies to (threading).
    #[serde(default)]
    pub in_reply_to: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    /// True when Claude polished the draft.
    #[serde(default)]
    pub polished: bool,
}

/// A message fetched from the inbox.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Incoming {
    pub from: String,
    pub subject: String,
    pub body: String,
    pub message_id: String,
    pub in_reply_to: Option<String>,
    pub received_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Reply {
    pub id: String,
    pub app_id: String,
    pub contact_id: String,
    pub from: String,
    pub subject: String,
    pub snippet: String,
    pub message_id: String,
    pub received_ms: u64,
    pub sentiment: Sentiment,
    #[serde(default)]
    pub seen: bool,
}

#[derive(Clone, Default)]
struct Data {
    contacts: Vec<Contact>,
    emails: Vec<Email>,
    replies: Vec<Reply>,
    /// Highest received_ms seen by inbox polling.
    inbox_cursor_ms: u64,
    /// Other emails sent through the same account (e.g. letters for review); they count toward the cap.
    external_sends: Vec<u64>,
}

pub struct Outreach {
    store: SharedStore,
    data: Data,
    seq: u64,
}

impl Outreach {
    /// Load everything from the store.
    pub fn load(store: SharedStore) -> Result<Self> {
        let data = store.with(|s| {
            let o = s.outreach();
            Ok(Data {
                contacts: o.contacts()?,
                emails: o.emails()?,
                replies: o.replies_in_order()?,
                inbox_cursor_ms: o.inbox_cursor_ms()?,
                external_sends: o.external_sends()?,
            })
        })?;
        Ok(Outreach { store, data, seq: 0 })
    }

    fn new_id(&mut self, prefix: &str) -> String {
        self.seq += 1;
        format!("{prefix}-{}-{}", now_ms(), self.seq)
    }

    // ------------------------------------------------------------- contacts

    pub fn add_contact(&mut self, app_id: &str, c: NewContact) -> Result<Contact> {
        let name = c.name.trim().to_string();
        let email = c.email.trim().to_ascii_lowercase();
        let role = c.role.trim().to_string();
        if name.is_empty() || name.chars().count() > 120 || name.chars().any(char::is_control) {
            bail!("contact name is required (max 120 characters)");
        }
        if !valid_email(&email) {
            bail!("not a valid email address: {email:?}");
        }
        if role.chars().count() > 120 || role.chars().any(char::is_control) {
            bail!("role is too long");
        }
        if self.data.contacts.iter().any(|x| x.app_id == app_id && x.email == email) {
            bail!("{email} is already a contact for this application");
        }
        let contact = Contact { id: self.new_id("c"), app_id: app_id.into(), name, email, role, added_ms: now_ms(), company: String::new() };
        let c = contact.clone();
        self.mutate(|d| d.contacts.push(c))?;
        Ok(contact)
    }

    /// Change a contact's name, company and role (add-assistant 6.4). The address and the
    /// application never change here: a different address is a different contact.
    pub fn update_contact(&mut self, id: &str, name: &str, company: &str, role: &str) -> Result<Contact> {
        let (name, company, role) = (name.trim().to_string(), company.trim().to_string(), role.trim().to_string());
        if name.is_empty() || name.chars().count() > 120 || name.chars().any(char::is_control) || name.contains('@') {
            bail!("contact name is required (max 120 characters, no address)");
        }
        for (what, v) in [("company", &company), ("role", &role)] {
            if v.chars().count() > 120 || v.chars().any(char::is_control) || v.contains('@') {
                bail!("{what} must be at most 120 characters, without an address");
            }
        }
        if self.contact(id).is_none() {
            bail!("no contact {id:?}");
        }
        self.mutate(|d| {
            if let Some(c) = d.contacts.iter_mut().find(|c| c.id == id) {
                c.name = name;
                c.company = company;
                c.role = role;
            }
        })?;
        Ok(self.contact(id).cloned().unwrap())
    }

    /// Take back a contact the assistant added (its Undo, assistant-full-coverage C2): only while it
    /// is exactly as added and no email was drafted or sent to it.
    pub fn take_back_contact(&mut self, id: &str, name: &str, email: &str) -> Result<()> {
        let same = self.contact(id).is_some_and(|c| c.name == name && c.email == email);
        if !same {
            bail!("that contact changed since");
        }
        if self.data.emails.iter().any(|e| e.contact_id == id) || self.data.replies.iter().any(|r| r.contact_id == id) {
            bail!("that contact has emails now");
        }
        self.mutate(|d| d.contacts.retain(|c| c.id != id))
    }

    pub fn remove_contact(&mut self, id: &str) -> Result<()> {
        if self.contact(id).is_none() {
            bail!("no contact {id:?}");
        }
        self.mutate(|d| d.contacts.retain(|c| c.id != id))
    }

    pub fn contact(&self, id: &str) -> Option<&Contact> {
        self.data.contacts.iter().find(|c| c.id == id)
    }

    pub fn contacts_for(&self, app_id: &str) -> Vec<&Contact> {
        self.data.contacts.iter().filter(|c| c.app_id == app_id).collect()
    }

    pub fn contacts(&self) -> &[Contact] {
        &self.data.contacts
    }

    // ------------------------------------------------------------- emails

    fn check_text(subject: &str, body: &str) -> Result<()> {
        if subject.trim().is_empty() || subject.chars().count() > MAX_SUBJECT || !no_newlines(subject) {
            bail!("subject must be one line of 1-{MAX_SUBJECT} characters");
        }
        if body.trim().is_empty() || body.chars().count() > MAX_BODY || body.contains('\0') {
            bail!("body must be 1-{MAX_BODY} characters");
        }
        Ok(())
    }

    pub fn create_draft(&mut self, app_id: &str, contact_id: &str, kind: EmailKind, subject: &str, body: &str, attach_pdf: bool) -> Result<Email> {
        let contact = self.contact(contact_id).ok_or_else(|| anyhow!("no contact {contact_id:?}"))?;
        if contact.app_id != app_id {
            bail!("contact belongs to a different application");
        }
        Self::check_text(subject, body)?;
        let in_reply_to = if kind == EmailKind::FollowUp {
            self.data
                .emails
                .iter()
                .filter(|e| e.contact_id == contact_id && e.status == EmailStatus::Sent)
                .max_by_key(|e| e.sent_ms)
                .and_then(|e| e.message_id.clone())
        } else {
            None
        };
        let email = Email {
            id: self.new_id("e"),
            app_id: app_id.into(),
            contact_id: contact_id.into(),
            kind,
            subject: subject.trim().into(),
            body: body.into(),
            attach_pdf,
            status: EmailStatus::Draft,
            created_ms: now_ms(),
            sent_ms: None,
            message_id: None,
            in_reply_to,
            error: None,
            polished: false,
        };
        self.mutate(|d| d.emails.push(email.clone()))?;
        Ok(email)
    }

    pub fn email(&self, id: &str) -> Option<&Email> {
        self.data.emails.iter().find(|e| e.id == id)
    }

    pub fn emails(&self) -> &[Email] {
        &self.data.emails
    }

    pub fn update_draft(&mut self, id: &str, subject: &str, body: &str) -> Result<Email> {
        self.update_draft_with(id, subject, body, None)
    }

    /// Edit a draft; `polished` marks Claude-polished text.
    pub fn update_draft_with(&mut self, id: &str, subject: &str, body: &str, polished: Option<bool>) -> Result<Email> {
        Self::check_text(subject, body)?;
        let e = self.email(id).ok_or_else(|| anyhow!("no email {id:?}"))?;
        if e.status != EmailStatus::Draft && e.status != EmailStatus::Failed {
            bail!("sent emails can't be edited");
        }
        let (subject, body) = (subject.trim().to_string(), body.to_string());
        self.mutate(|d| {
            if let Some(e) = d.emails.iter_mut().find(|e| e.id == id) {
                e.subject = subject;
                e.body = body;
                if let Some(p) = polished {
                    e.polished = p;
                }
            }
        })?;
        Ok(self.email(id).cloned().unwrap())
    }

    pub fn set_attach_pdf(&mut self, id: &str, attach: bool) -> Result<()> {
        let e = self.email(id).ok_or_else(|| anyhow!("no email {id:?}"))?;
        if e.status == EmailStatus::Sent {
            bail!("sent emails can't be edited");
        }
        self.mutate(|d| {
            if let Some(e) = d.emails.iter_mut().find(|e| e.id == id) {
                e.attach_pdf = attach;
            }
        })
    }

    pub fn delete_draft(&mut self, id: &str) -> Result<()> {
        let e = self.email(id).ok_or_else(|| anyhow!("no email {id:?}"))?;
        if e.status == EmailStatus::Sent {
            bail!("sent emails are kept in the send log");
        }
        self.mutate(|d| d.emails.retain(|e| e.id != id))
    }

    pub fn mark_sent(&mut self, id: &str, message_id: &str, at: u64) -> Result<()> {
        if self.email(id).is_none() {
            bail!("no email {id:?}");
        }
        self.mutate(|d| {
            if let Some(e) = d.emails.iter_mut().find(|e| e.id == id) {
                e.status = EmailStatus::Sent;
                e.sent_ms = Some(at);
                e.message_id = Some(message_id.to_string());
                e.error = None;
            }
        })
    }

    pub fn mark_failed(&mut self, id: &str, error: &str) -> Result<()> {
        let err: String = error.chars().take(500).collect();
        self.mutate(|d| {
            if let Some(e) = d.emails.iter_mut().find(|e| e.id == id) {
                e.status = EmailStatus::Failed;
                e.error = Some(err);
            }
        })
    }

    /// Emails sent in the rolling 24 hours before `now` (outreach plus other sends on the account).
    pub fn sent_in_last_day(&self, now: u64) -> usize {
        self.data
            .emails
            .iter()
            .filter(|e| e.status == EmailStatus::Sent && e.sent_ms.is_some_and(|t| t + DAY_MS > now))
            .count()
            + self.data.external_sends.iter().filter(|&&t| t + DAY_MS > now).count()
    }

    /// Record a non-outreach send (counts toward the daily cap).
    pub fn note_external_send(&mut self, at: u64) -> Result<()> {
        self.mutate(|d| {
            d.external_sends.retain(|&t| t + 2 * DAY_MS > at);
            d.external_sends.push(at);
        })
    }

    pub fn check_cap(&self, now: u64, cap: usize) -> Result<()> {
        let n = self.sent_in_last_day(now);
        if n >= cap {
            bail!("daily send cap reached ({n}/{cap} in the last 24 hours); try again later");
        }
        Ok(())
    }

    /// Initial emails sent at least `days` ago whose contact hasn't replied since and that have
    /// no follow-up drafted or sent after them.
    pub fn due_follow_ups(&self, now: u64, days: u64) -> Vec<&Email> {
        self.data
            .emails
            .iter()
            .filter(|e| e.kind == EmailKind::Initial && e.status == EmailStatus::Sent)
            .filter(|e| e.sent_ms.is_some_and(|t| now >= t + days * DAY_MS))
            .filter(|e| {
                let sent = e.sent_ms.unwrap_or(0);
                let replied = self.data.replies.iter().any(|r| r.contact_id == e.contact_id && r.received_ms >= sent);
                let followed = self
                    .data
                    .emails
                    .iter()
                    .any(|f| f.kind == EmailKind::FollowUp && f.contact_id == e.contact_id && f.created_ms >= e.created_ms);
                !replied && !followed
            })
            .collect()
    }

    // ------------------------------------------------------------- replies

    /// Record an inbox message if it's from a contact (by address) or on one of our threads
    /// (In-Reply-To = a Message-ID we sent). Duplicates (same Message-ID) are ignored.
    pub fn record_reply(&mut self, m: Incoming, sentiment: Sentiment) -> Result<Option<Reply>> {
        if self.data.replies.iter().any(|r| r.message_id == m.message_id) {
            return Ok(None);
        }
        let from = bare_address(&m.from);
        let by_thread = m.in_reply_to.as_ref().and_then(|irt| {
            self.data.emails.iter().find(|e| e.message_id.as_deref() == Some(irt.as_str())).map(|e| (e.app_id.clone(), e.contact_id.clone()))
        });
        let by_address = || {
            self.data
                .contacts
                .iter()
                .filter(|c| c.email == from)
                // Prefer the contact we most recently emailed.
                .max_by_key(|c| self.data.emails.iter().filter(|e| e.contact_id == c.id).filter_map(|e| e.sent_ms).max().unwrap_or(0))
                .map(|c| (c.app_id.clone(), c.id.clone()))
        };
        let Some((app_id, contact_id)) = by_thread.or_else(by_address) else { return Ok(None) };
        let reply = Reply {
            id: self.new_id("r"),
            app_id,
            contact_id,
            from: m.from.chars().filter(|c| !c.is_control()).take(200).collect(),
            subject: m.subject.chars().filter(|c| !c.is_control()).take(MAX_SUBJECT).collect(),
            snippet: m.body.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_SNIPPET).collect(),
            message_id: m.message_id,
            received_ms: m.received_ms,
            sentiment,
            seen: false,
        };
        let r = reply.clone();
        self.mutate(|d| {
            d.inbox_cursor_ms = d.inbox_cursor_ms.max(r.received_ms);
            d.replies.push(r);
        })?;
        Ok(Some(reply))
    }

    /// Replies, newest first.
    pub fn replies(&self) -> Vec<&Reply> {
        let mut v: Vec<&Reply> = self.data.replies.iter().collect();
        v.sort_by_key(|r| std::cmp::Reverse(r.received_ms));
        v
    }

    pub fn mark_seen(&mut self, id: &str) -> Result<()> {
        self.mutate(|d| {
            if let Some(r) = d.replies.iter_mut().find(|r| r.id == id) {
                r.seen = true;
            }
        })
    }

    pub fn inbox_cursor_ms(&self) -> u64 {
        self.data.inbox_cursor_ms
    }

    pub fn set_inbox_cursor(&mut self, ms: u64) -> Result<()> {
        self.mutate(|d| d.inbox_cursor_ms = d.inbox_cursor_ms.max(ms))
    }

    // ------------------------------------------------------------- persistence

    /// Apply `f` in memory, then write what it changed; on failure memory is restored, so it
    /// never disagrees with the database.
    fn mutate(&mut self, f: impl FnOnce(&mut Data)) -> Result<()> {
        let before = self.data.clone();
        f(&mut self.data);
        let after = &self.data;
        let written = self.store.with(|s| s.transaction(|s| write_changes(s, &before, after)));
        if written.is_err() {
            self.data = before;
        }
        written
    }
}

fn write_changes(s: &Store, before: &Data, after: &Data) -> Result<()> {
    let o = s.outreach();
    let contacts = changes(&before.contacts, &after.contacts, |c| &c.id)?;
    // Only the name, role and company are edited in place; the address and application never.
    for c in &contacts.changed {
        let old = before.contacts.iter().find(|x| x.id == c.id);
        if old.is_none_or(|o| o.email != c.email || o.app_id != c.app_id || o.added_ms != c.added_ms) {
            bail!("a contact's address and application never change in place");
        }
    }
    for c in contacts.changed {
        o.update_contact(c)?;
    }
    for id in contacts.removed {
        o.delete_contact(id)?;
    }
    for c in contacts.added {
        o.insert_contact(c)?;
    }
    let emails = changes(&before.emails, &after.emails, |e| &e.id)?;
    for id in emails.removed {
        o.delete_email(id)?;
    }
    for e in emails.added {
        o.insert_email(e)?;
    }
    for e in emails.changed {
        o.update_email(e)?;
    }
    let replies = changes(&before.replies, &after.replies, |r| &r.id)?;
    if !replies.removed.is_empty() {
        bail!("replies are never removed");
    }
    for r in replies.added {
        if !o.insert_reply(r)? {
            bail!("reply {} was already recorded", r.message_id);
        }
    }
    for r in replies.changed {
        o.update_reply(r)?;
    }
    if after.inbox_cursor_ms != before.inbox_cursor_ms {
        o.set_inbox_cursor(after.inbox_cursor_ms)?;
    }
    if after.external_sends != before.external_sends {
        o.replace_external_sends(&after.external_sends)?;
    }
    Ok(())
}

/// A digest of what a send of `e` to `c` would send: the recipient, subject, body, whether the
/// resume is attached and, when it is, the attached PDF's content (`pdf`, its bytes; final-lows: a
/// rebuilt resume is another attachment) (assistant-full-coverage C3). A user-gated card shows the
/// email and carries this; `POST /api/emails/{id}/send {expect}` refuses when the email no longer
/// matches it.
pub fn send_digest(e: &Email, c: &Contact, pdf: Option<&[u8]>) -> String {
    let attached = match (e.attach_pdf, pdf) {
        (true, Some(b)) => format!("pdf:{}", bytes_digest(b)),
        (true, None) => "pdf:missing".to_string(),
        (false, _) => "-".to_string(),
    };
    digest(&[&c.name, &c.email, &e.subject, &e.body, &attached, e.in_reply_to.as_deref().unwrap_or("")])
}

/// FNV-1a, 128 bits as two lanes: a version, not a secret.
struct Fnv(u64, u64);

impl Fnv {
    fn new() -> Self {
        Fnv(0xcbf2_9ce4_8422_2325, 0x6c62_272e_07bb_0142)
    }
    fn eat(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            self.0 = (self.0 ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3);
            self.1 = (self.1 ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3).rotate_left(5);
        }
    }
    fn hex(&self) -> String {
        format!("{:016x}{:016x}", self.0, self.1)
    }
}

/// A 128-bit FNV-1a digest of the parts (each length-prefixed), as hex: a version, not a secret.
pub fn digest(parts: &[&str]) -> String {
    let mut h = Fnv::new();
    for p in parts {
        h.eat(&(p.len() as u64).to_le_bytes());
        h.eat(p.as_bytes());
    }
    h.hex()
}

/// The same digest over raw bytes (a PDF's content).
pub fn bytes_digest(bytes: &[u8]) -> String {
    let mut h = Fnv::new();
    h.eat(&(bytes.len() as u64).to_le_bytes());
    h.eat(bytes);
    h.hex()
}
