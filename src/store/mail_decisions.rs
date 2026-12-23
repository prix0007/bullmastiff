//! The application-email decision log (`mail_decisions`, V22, gmail-agent-pipeline D7): one entry
//! per decision about an email (moved, no change, needs you, skipped, waiting, undone), who made it
//! and why. Append-only: entries are inserted and pruned after 180 days, never changed. Only the
//! sender's domain, the masked subject and reason (at most 200 characters each) and the phrase
//! evidence are kept; never an address or a body.

use super::{json_col, to_json};
use crate::mail::tracking::{clip, mask_contacts};
use anyhow::Result;
use rusqlite::{params, Connection, Row};
use serde::Serialize;
use std::collections::BTreeMap;

/// Every decision an entry can record.
pub const DECISIONS: &[&str] = &["moved", "no_change", "needs_you", "skipped", "waiting", "undone"];
/// Who decided.
pub const BY: &[&str] = &["agent", "guard", "you", "system"];
/// Entries older than this are pruned at the start of a check.
pub const KEEP_MS: u64 = 180 * 86_400_000;
const MAX_TEXT: usize = 200;
const MAX_EVIDENCE: usize = 8;

#[derive(Clone, Debug, PartialEq)]
pub struct NewDecision {
    pub at_ms: u64,
    pub message_id: String,
    pub app_mail_id: Option<i64>,
    pub decision: String,
    pub by: String,
    /// The agent's label (`none` included), when it answered.
    pub label: Option<String>,
    pub sentiment: Option<String>,
    pub confidence: Option<f64>,
    pub app_id: Option<String>,
    pub from_status: Option<String>,
    pub to_status: Option<String>,
    pub domain: String,
    pub subject: String,
    pub reason: String,
    /// Phrase cues and notes ("email no longer in Gmail"), masked.
    pub evidence: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DecisionRow {
    pub id: i64,
    pub at_ms: u64,
    pub message_id: String,
    pub app_mail_id: Option<i64>,
    pub decision: String,
    pub by: String,
    pub label: Option<String>,
    pub sentiment: Option<String>,
    pub confidence: Option<f64>,
    pub app_id: Option<String>,
    pub from_status: Option<String>,
    pub to_status: Option<String>,
    pub domain: String,
    pub subject: String,
    pub reason: String,
    pub evidence: Vec<String>,
}

const COLUMNS: &str = "id, at_ms, message_id, app_mail_id, decision, by, label, sentiment, confidence, app_id, from_status, to_status, domain, subject, reason, evidence_json";

fn from_row(r: &Row) -> rusqlite::Result<DecisionRow> {
    Ok(DecisionRow {
        id: r.get(0)?,
        at_ms: r.get(1)?,
        message_id: r.get(2)?,
        app_mail_id: r.get(3)?,
        decision: r.get(4)?,
        by: r.get(5)?,
        label: r.get(6)?,
        sentiment: r.get(7)?,
        confidence: r.get(8)?,
        app_id: r.get(9)?,
        from_status: r.get(10)?,
        to_status: r.get(11)?,
        domain: r.get(12)?,
        subject: r.get(13)?,
        reason: r.get(14)?,
        evidence: json_col(r, 15)?,
    })
}

/// Masked, one line, at most `max` characters.
fn safe(s: &str, max: usize) -> String {
    let one: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    clip(&mask_contacts(one.trim()), max)
}

/// Only the entry that is each email's current decision (the newest for its Message-ID).
const CURRENT: &str = "id = (SELECT max(d2.id) FROM mail_decisions d2 WHERE d2.message_id = mail_decisions.message_id)";

pub struct MailDecisionsRepo<'a> {
    conn: &'a Connection,
}

impl<'a> MailDecisionsRepo<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        MailDecisionsRepo { conn }
    }

    /// Append one entry (subject, reason and evidence masked and cut). An unknown decision or
    /// author is refused.
    pub fn insert(&self, d: &NewDecision) -> Result<i64> {
        anyhow::ensure!(DECISIONS.contains(&d.decision.as_str()), "unknown decision {}", d.decision);
        anyhow::ensure!(BY.contains(&d.by.as_str()), "unknown author {}", d.by);
        let evidence: Vec<String> = d.evidence.iter().take(MAX_EVIDENCE).map(|e| safe(e, 80)).filter(|e| !e.is_empty()).collect();
        let confidence = d.confidence.map(|c| if c.is_finite() { c.clamp(0.0, 1.0) } else { 0.0 });
        self.conn.execute(
            "INSERT INTO mail_decisions (at_ms, message_id, app_mail_id, decision, by, label, sentiment, confidence, app_id, from_status, to_status, domain, subject, reason, evidence_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            params![
                d.at_ms,
                d.message_id,
                d.app_mail_id,
                d.decision,
                d.by,
                d.label,
                d.sentiment,
                confidence,
                d.app_id,
                d.from_status,
                d.to_status,
                clip(&d.domain.to_ascii_lowercase(), 253),
                safe(&d.subject, MAX_TEXT),
                safe(&d.reason, MAX_TEXT),
                to_json(&evidence)?
            ],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// A `waiting` entry, written once per email and cause: nothing when this email's newest entry
    /// already waits for the same reason.
    pub fn log_waiting(&self, d: &NewDecision) -> Result<Option<i64>> {
        let last: Option<(String, String)> = self
            .conn
            .query_row("SELECT decision, reason FROM mail_decisions WHERE message_id = ?1 ORDER BY id DESC LIMIT 1", [&d.message_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .ok();
        if last.is_some_and(|(dec, reason)| dec == "waiting" && reason == safe(&d.reason, MAX_TEXT)) {
            return Ok(None);
        }
        self.insert(&NewDecision { decision: "waiting".into(), ..d.clone() }).map(Some)
    }

    /// Entries newest first, at most `limit`, before the entry id `before` when given. With a
    /// decision, only the entries that are their email's current decision.
    pub fn list(&self, decision: Option<&str>, before: Option<i64>, limit: usize) -> Result<Vec<DecisionRow>> {
        let mut sql = format!("SELECT {COLUMNS} FROM mail_decisions WHERE id < ?1");
        if decision.is_some() {
            sql.push_str(&format!(" AND decision = ?3 AND {CURRENT}"));
        }
        sql.push_str(" ORDER BY id DESC LIMIT ?2");
        let mut stmt = self.conn.prepare(&sql)?;
        let before = before.unwrap_or(i64::MAX);
        let rows = match decision {
            Some(d) => stmt.query_map(params![before, limit as i64, d], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?,
            None => stmt.query_map(params![before, limit as i64], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?,
        };
        Ok(rows)
    }

    /// One entry by id.
    pub fn get(&self, id: i64) -> Result<Option<DecisionRow>> {
        use rusqlite::OptionalExtension;
        Ok(self.conn.query_row(&format!("SELECT {COLUMNS} FROM mail_decisions WHERE id = ?1"), [id], from_row).optional()?)
    }

    /// The id of an email's newest entry (its current decision), if it has any.
    pub fn latest_id(&self, message_id: &str) -> Result<Option<i64>> {
        Ok(self.conn.query_row("SELECT max(id) FROM mail_decisions WHERE message_id = ?1", [message_id], |r| r.get(0))?)
    }

    /// How many emails each decision is the current one of (every decision listed, 0 included).
    pub fn counts(&self) -> Result<BTreeMap<String, usize>> {
        let mut out: BTreeMap<String, usize> = DECISIONS.iter().map(|d| (d.to_string(), 0)).collect();
        let mut stmt = self.conn.prepare(&format!("SELECT decision, count(*) FROM mail_decisions WHERE {CURRENT} GROUP BY decision"))?;
        for r in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
            let (d, n) = r?;
            out.insert(d, n.max(0) as usize);
        }
        Ok(out)
    }

    /// Drop entries older than [`KEEP_MS`] before `now_ms`. Returns how many went.
    pub fn prune(&self, now_ms: u64) -> Result<usize> {
        Ok(self.conn.execute("DELETE FROM mail_decisions WHERE at_ms < ?1", [now_ms.saturating_sub(KEEP_MS)])?)
    }
}
