//! Contacts, emails, replies and the send log (was `data/outreach.json`).
//!
//! Rows keep insertion order (like the JSON lists). Emails and replies are never removed when a
//! contact or application goes: sent mail counts toward the daily send cap.

use super::settings::Settings;
use super::{atomically, enum_col, enum_name, json_col, to_json};
use crate::outreach::{Contact, Email, Reply};
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension, Row};

const DAY_MS: u64 = 24 * 60 * 60 * 1000;
/// External sends older than this can't affect the rolling 24-hour cap any more.
const EXTERNAL_SEND_RETENTION_MS: u64 = 2 * DAY_MS;
const INBOX_CURSOR_KEY: &str = "outreach.inbox_cursor_ms";

const CONTACT_COLUMNS: &str = "id, app_id, name, email, role, added_ms, company";
const EMAIL_COLUMNS: &str =
    "id, app_id, contact_id, kind, subject, body, attach_pdf, status, created_ms, sent_ms, message_id, in_reply_to, error, polished";
const REPLY_COLUMNS: &str = "id, app_id, contact_id, from_addr, subject, snippet, message_id, received_ms, sentiment_json, seen";

fn contact_from_row(r: &Row) -> rusqlite::Result<Contact> {
    Ok(Contact { id: r.get(0)?, app_id: r.get(1)?, name: r.get(2)?, email: r.get(3)?, role: r.get(4)?, added_ms: r.get(5)?, company: r.get(6)? })
}

fn email_from_row(r: &Row) -> rusqlite::Result<Email> {
    Ok(Email {
        id: r.get(0)?,
        app_id: r.get(1)?,
        contact_id: r.get(2)?,
        kind: enum_col(r, 3)?,
        subject: r.get(4)?,
        body: r.get(5)?,
        attach_pdf: r.get(6)?,
        status: enum_col(r, 7)?,
        created_ms: r.get(8)?,
        sent_ms: r.get(9)?,
        message_id: r.get(10)?,
        in_reply_to: r.get(11)?,
        error: r.get(12)?,
        polished: r.get(13)?,
    })
}

fn reply_from_row(r: &Row) -> rusqlite::Result<Reply> {
    Ok(Reply {
        id: r.get(0)?,
        app_id: r.get(1)?,
        contact_id: r.get(2)?,
        from: r.get(3)?,
        subject: r.get(4)?,
        snippet: r.get(5)?,
        message_id: r.get(6)?,
        received_ms: r.get(7)?,
        sentiment: json_col(r, 8)?,
        seen: r.get(9)?,
    })
}

pub struct OutreachRepo<'a> {
    conn: &'a Connection,
}

impl<'a> OutreachRepo<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        OutreachRepo { conn }
    }

    // ------------------------------------------------------------- contacts

    /// Insert a contact. Fails if the address is already a contact for that application.
    pub fn insert_contact(&self, c: &Contact) -> Result<()> {
        self.conn.execute(
            &format!("INSERT INTO contacts ({CONTACT_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)"),
            params![c.id, c.app_id, c.name, c.email, c.role, c.added_ms, c.company],
        )?;
        Ok(())
    }

    /// Change a contact's name, role and company (never its address or application). False when
    /// there is no such contact.
    pub fn update_contact(&self, c: &Contact) -> Result<bool> {
        Ok(self.conn.execute("UPDATE contacts SET name = ?2, role = ?3, company = ?4 WHERE id = ?1", params![c.id, c.name, c.role, c.company])? > 0)
    }

    pub fn contact(&self, id: &str) -> Result<Option<Contact>> {
        Ok(self
            .conn
            .query_row(&format!("SELECT {CONTACT_COLUMNS} FROM contacts WHERE id = ?1"), [id], contact_from_row)
            .optional()?)
    }

    pub fn contacts(&self) -> Result<Vec<Contact>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {CONTACT_COLUMNS} FROM contacts ORDER BY rowid"))?;
        let rows = stmt.query_map([], contact_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn contacts_for(&self, app_id: &str) -> Result<Vec<Contact>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {CONTACT_COLUMNS} FROM contacts WHERE app_id = ?1 ORDER BY rowid"))?;
        let rows = stmt.query_map([app_id], contact_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Remove a contact (their emails and replies stay). False when there was none.
    pub fn delete_contact(&self, id: &str) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM contacts WHERE id = ?1", [id])? > 0)
    }

    // ------------------------------------------------------------- emails

    pub fn insert_email(&self, e: &Email) -> Result<()> {
        self.conn.execute(
            &format!("INSERT INTO emails ({EMAIL_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)"),
            params![
                e.id,
                e.app_id,
                e.contact_id,
                enum_name(&e.kind)?,
                e.subject,
                e.body,
                e.attach_pdf,
                enum_name(&e.status)?,
                e.created_ms,
                e.sent_ms,
                e.message_id,
                e.in_reply_to,
                e.error,
                e.polished
            ],
        )?;
        Ok(())
    }

    /// Replace an email's fields by id. False when there is no such email.
    pub fn update_email(&self, e: &Email) -> Result<bool> {
        let n = self.conn.execute(
            "UPDATE emails SET app_id = ?2, contact_id = ?3, kind = ?4, subject = ?5, body = ?6, attach_pdf = ?7,
                 status = ?8, created_ms = ?9, sent_ms = ?10, message_id = ?11, in_reply_to = ?12, error = ?13, polished = ?14
             WHERE id = ?1",
            params![
                e.id,
                e.app_id,
                e.contact_id,
                enum_name(&e.kind)?,
                e.subject,
                e.body,
                e.attach_pdf,
                enum_name(&e.status)?,
                e.created_ms,
                e.sent_ms,
                e.message_id,
                e.in_reply_to,
                e.error,
                e.polished
            ],
        )?;
        Ok(n > 0)
    }

    pub fn email(&self, id: &str) -> Result<Option<Email>> {
        Ok(self.conn.query_row(&format!("SELECT {EMAIL_COLUMNS} FROM emails WHERE id = ?1"), [id], email_from_row).optional()?)
    }

    pub fn emails(&self) -> Result<Vec<Email>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {EMAIL_COLUMNS} FROM emails ORDER BY rowid"))?;
        let rows = stmt.query_map([], email_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Delete an email. The caller decides which emails may go (sent ones are the send log).
    pub fn delete_email(&self, id: &str) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM emails WHERE id = ?1", [id])? > 0)
    }

    // ------------------------------------------------------------- replies

    /// Record a reply. Returns false (and changes nothing) when its Message-ID was already recorded.
    pub fn insert_reply(&self, r: &Reply) -> Result<bool> {
        let n = self.conn.execute(
            &format!(
                "INSERT INTO replies ({REPLY_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT (message_id) DO NOTHING"
            ),
            params![r.id, r.app_id, r.contact_id, r.from, r.subject, r.snippet, r.message_id, r.received_ms, to_json(&r.sentiment)?, r.seen],
        )?;
        Ok(n > 0)
    }

    pub fn has_reply(&self, message_id: &str) -> Result<bool> {
        Ok(self.conn.query_row("SELECT EXISTS (SELECT 1 FROM replies WHERE message_id = ?1)", [message_id], |r| r.get(0))?)
    }

    /// Replace a reply's fields by id. False when there is no such reply.
    pub fn update_reply(&self, r: &Reply) -> Result<bool> {
        let n = self.conn.execute(
            "UPDATE replies SET app_id = ?2, contact_id = ?3, from_addr = ?4, subject = ?5, snippet = ?6, message_id = ?7,
                 received_ms = ?8, sentiment_json = ?9, seen = ?10
             WHERE id = ?1",
            params![r.id, r.app_id, r.contact_id, r.from, r.subject, r.snippet, r.message_id, r.received_ms, to_json(&r.sentiment)?, r.seen],
        )?;
        Ok(n > 0)
    }

    /// Replies in the order they were recorded.
    pub fn replies_in_order(&self) -> Result<Vec<Reply>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {REPLY_COLUMNS} FROM replies ORDER BY rowid"))?;
        let rows = stmt.query_map([], reply_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Replies, newest first.
    pub fn replies(&self) -> Result<Vec<Reply>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {REPLY_COLUMNS} FROM replies ORDER BY received_ms DESC, rowid DESC"))?;
        let rows = stmt.query_map([], reply_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// False when there is no such reply.
    pub fn mark_seen(&self, id: &str) -> Result<bool> {
        Ok(self.conn.execute("UPDATE replies SET seen = 1 WHERE id = ?1", [id])? > 0)
    }

    // ------------------------------------------------------------- inbox cursor and send log

    /// Highest received_ms seen by inbox polling (0 before the first check).
    pub fn inbox_cursor_ms(&self) -> Result<u64> {
        Ok(Settings::new(self.conn).get_as::<u64>(INBOX_CURSOR_KEY)?.unwrap_or(0))
    }

    /// Move the cursor forward (never back).
    pub fn set_inbox_cursor(&self, ms: u64) -> Result<()> {
        atomically(self.conn, || {
            let s = Settings::new(self.conn);
            let cur = s.get_as::<u64>(INBOX_CURSOR_KEY)?.unwrap_or(0);
            if ms > cur {
                s.set_as(INBOX_CURSOR_KEY, &ms)?;
            }
            Ok(())
        })
    }

    /// Record a non-outreach send at `at` (it counts toward the cap) and prune ones too old to matter.
    pub fn note_external_send(&self, at: u64) -> Result<()> {
        atomically(self.conn, || {
            self.conn.execute("DELETE FROM external_sends WHERE at_ms + ?2 <= ?1", params![at, EXTERNAL_SEND_RETENTION_MS])?;
            self.conn.execute("INSERT INTO external_sends (at_ms) VALUES (?1)", [at])?;
            Ok(())
        })
    }

    /// Replace the whole send log (it is only ever a handful of recent times).
    pub fn replace_external_sends(&self, times: &[u64]) -> Result<()> {
        atomically(self.conn, || {
            self.conn.execute("DELETE FROM external_sends", [])?;
            let mut ins = self.conn.prepare_cached("INSERT INTO external_sends (at_ms) VALUES (?1)")?;
            for t in times {
                ins.execute([t])?;
            }
            Ok(())
        })
    }

    /// Times of recorded external sends, oldest first.
    pub fn external_sends(&self) -> Result<Vec<u64>> {
        let mut stmt = self.conn.prepare("SELECT at_ms FROM external_sends ORDER BY at_ms, id")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}
