//! The audit log (`audit_log`, P6 T1): an append-only record of sends, letter approvals, profile
//! edits, imports, exports, deletes and auto-apply submissions (`apply`, add-auto-apply D25: a
//! field summary only, never values).
//!
//! An entry says what happened and when: a kind, one short summary line and the id it concerns.
//! It never holds message bodies, contact details, secrets or profile text; summaries and targets
//! that look like an email address are refused. Entries are only appended, except that a send's
//! entry is written as [`AuditOutcome::Pending`] before the send and finished exactly once.

use crate::tracker::now_ms;
use anyhow::{bail, Result};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

/// Longest summary kept (characters); longer ones are cut with an ellipsis.
pub const MAX_SUMMARY: usize = 200;
/// Most entries one page returns.
pub const MAX_PAGE: usize = 200;
const MAX_TARGET: usize = 200;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuditKind {
    Send,
    Approval,
    ProfileEdit,
    Import,
    Export,
    Delete,
    Apply,
    /// The assistant searched the web or read a page (add-assistant D9): the host only.
    Web,
    /// A mission's status moved from an application email (track-applications-from-gmail D9).
    Status,
}

impl AuditKind {
    pub const ALL: [AuditKind; 9] = [
        AuditKind::Send,
        AuditKind::Approval,
        AuditKind::ProfileEdit,
        AuditKind::Import,
        AuditKind::Export,
        AuditKind::Delete,
        AuditKind::Apply,
        AuditKind::Web,
        AuditKind::Status,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            AuditKind::Send => "send",
            AuditKind::Approval => "approval",
            AuditKind::ProfileEdit => "profile_edit",
            AuditKind::Import => "import",
            AuditKind::Export => "export",
            AuditKind::Delete => "delete",
            AuditKind::Apply => "apply",
            AuditKind::Web => "web",
            AuditKind::Status => "status",
        }
    }

    pub fn parse(s: &str) -> Option<AuditKind> {
        Self::ALL.into_iter().find(|k| k.as_str() == s)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuditOutcome {
    Ok,
    Pending,
    Failed,
}

impl AuditOutcome {
    fn as_str(self) -> &'static str {
        match self {
            AuditOutcome::Ok => "ok",
            AuditOutcome::Pending => "pending",
            AuditOutcome::Failed => "failed",
        }
    }

    fn parse(s: &str) -> Option<AuditOutcome> {
        [AuditOutcome::Ok, AuditOutcome::Pending, AuditOutcome::Failed].into_iter().find(|o| o.as_str() == s)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AuditEntry {
    pub id: i64,
    pub at_ms: u64,
    pub kind: AuditKind,
    pub summary: String,
    pub target: Option<String>,
    pub outcome: AuditOutcome,
    /// The assistant's Auto-accept applied it (add-assistant-auto-accept AA5).
    pub auto: bool,
}

/// One page of entries, newest first; `next_cursor` (pass it back) is set when more remain.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AuditPage {
    pub entries: Vec<AuditEntry>,
    pub next_cursor: Option<i64>,
}

pub struct AuditRepo<'a> {
    conn: &'a Connection,
}

/// Something that looks like an email address (contact details never go into the log).
fn has_address(s: &str) -> bool {
    s.split(|c: char| c.is_whitespace() || "<>(),;\"'".contains(c))
        .any(|w| w.split_once('@').is_some_and(|(l, d)| !l.is_empty() && d.contains('.')))
}

/// One line, trimmed, at most [`MAX_SUMMARY`] characters.
fn clean_summary(s: &str) -> Result<String> {
    let line = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.is_empty() {
        bail!("an audit entry needs a summary");
    }
    if has_address(&line) {
        bail!("audit summaries must not contain contact details");
    }
    if line.chars().count() <= MAX_SUMMARY {
        return Ok(line);
    }
    let mut cut: String = line.chars().take(MAX_SUMMARY - 1).collect();
    cut.push('…');
    Ok(cut)
}

fn clean_target(t: Option<&str>) -> Result<Option<String>> {
    let Some(t) = t.map(str::trim).filter(|t| !t.is_empty()) else { return Ok(None) };
    if has_address(t) || t.chars().any(char::is_control) || t.chars().count() > MAX_TARGET {
        bail!("an audit target must be a short id");
    }
    Ok(Some(t.to_string()))
}

impl<'a> AuditRepo<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        AuditRepo { conn }
    }

    fn insert(&self, kind: AuditKind, summary: &str, target: Option<&str>, outcome: AuditOutcome, auto: bool) -> Result<i64> {
        let (summary, target) = (clean_summary(summary)?, clean_target(target)?);
        self.conn.execute(
            "INSERT INTO audit_log (at_ms, kind, summary, target, outcome, auto) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![now_ms(), kind.as_str(), summary, target, outcome.as_str(), auto as i64],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Append a finished entry.
    pub fn record(&self, kind: AuditKind, summary: &str, target: Option<&str>) -> Result<i64> {
        self.insert(kind, summary, target, AuditOutcome::Ok, false)
    }

    /// Append a finished entry, marked as applied by the assistant's Auto-accept when `auto`.
    pub fn record_auto(&self, kind: AuditKind, summary: &str, target: Option<&str>, auto: bool) -> Result<i64> {
        self.insert(kind, summary, target, AuditOutcome::Ok, auto)
    }

    /// Append a pending entry (before an action such as a send), to [`AuditRepo::finish`] after it.
    pub fn begin(&self, kind: AuditKind, summary: &str, target: Option<&str>) -> Result<i64> {
        self.insert(kind, summary, target, AuditOutcome::Pending, false)
    }

    /// Settle a pending entry; an entry that is not pending (or doesn't exist) never changes.
    pub fn finish(&self, id: i64, outcome: AuditOutcome) -> Result<()> {
        if outcome == AuditOutcome::Pending {
            bail!("an audit entry can only be finished as ok or failed");
        }
        let n = self.conn.execute("UPDATE audit_log SET outcome = ?1 WHERE id = ?2 AND outcome = 'pending'", params![outcome.as_str(), id])?;
        if n == 0 {
            bail!("audit entry {id} is not pending");
        }
        Ok(())
    }

    /// Entries newest first, optionally of one kind, older than `cursor` (an entry id).
    /// `limit` is clamped to 1..=[`MAX_PAGE`].
    pub fn page(&self, kind: Option<AuditKind>, cursor: Option<i64>, limit: usize) -> Result<AuditPage> {
        let limit = limit.clamp(1, MAX_PAGE);
        let mut stmt = self.conn.prepare(
            "SELECT id, at_ms, kind, summary, target, outcome, auto FROM audit_log
             WHERE (?1 IS NULL OR kind = ?1) AND (?2 IS NULL OR id < ?2)
             ORDER BY id DESC LIMIT ?3",
        )?;
        let rows = stmt.query_map(params![kind.map(AuditKind::as_str), cursor, (limit + 1) as i64], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, u64>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, Option<String>>(4)?, r.get::<_, String>(5)?, r.get::<_, i64>(6)? != 0))
        })?;
        let mut entries = vec![];
        for row in rows {
            let (id, at_ms, kind, summary, target, outcome, auto) = row?;
            let (Some(kind), Some(outcome)) = (AuditKind::parse(&kind), AuditOutcome::parse(&outcome)) else {
                bail!("audit entry {id} has an unknown kind or outcome");
            };
            entries.push(AuditEntry { id, at_ms, kind, summary, target, outcome, auto });
        }
        let next_cursor = if entries.len() > limit {
            entries.truncate(limit);
            entries.last().map(|e| e.id)
        } else {
            None
        };
        Ok(AuditPage { entries, next_cursor })
    }

    /// The newest entry, if any.
    pub fn latest(&self) -> Result<Option<AuditEntry>> {
        Ok(self.page(None, None, 1)?.entries.into_iter().next())
    }

    /// The newest entry of `kind` about `target`: when, and its summary (add-auto-apply D32: an
    /// `apply` entry about a mission is a submit click, written before it, or a Mark as Applied).
    pub fn latest_at_for(&self, kind: AuditKind, target: &str) -> Result<Option<(u64, String)>> {
        let mut stmt = self.conn.prepare("SELECT at_ms, summary FROM audit_log WHERE kind = ?1 AND target = ?2 ORDER BY id DESC LIMIT 1")?;
        let mut rows = stmt.query(params![kind.as_str(), target])?;
        Ok(match rows.next()? {
            Some(r) => Some((r.get::<_, u64>(0)?, r.get::<_, String>(1)?)),
            None => None,
        })
    }

    /// How many entries there are.
    pub fn count(&self) -> Result<u64> {
        Ok(self.conn.query_row("SELECT count(*) FROM audit_log", [], |r| r.get(0))?)
    }
}
