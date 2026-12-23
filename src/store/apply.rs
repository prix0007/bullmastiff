//! Auto-apply attempts (`apply_attempts`, add-auto-apply D25): one row per session, with its
//! state, timings, ATS, host and a field summary. Never field values: the summary holds field
//! keys, sources and statuses only, and [`FieldSummary`] refuses anything else.

use crate::tracker::now_ms;
use anyhow::{bail, Context, Result};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// Most attempts [`ApplyAttempts::list_for_app`] returns.
pub const MAX_LISTED: usize = 20;
/// The states that end a session.
pub const TERMINAL: [&str; 3] = ["submitted", "failed", "cancelled"];
/// Field sources a summary may count (D11).
pub const SOURCES: [&str; 12] =
    ["profile", "resume", "cover_letter", "approved_answer", "draft_answer", "preference", "you", "browser", "needs_you", "skipped", "declined", "claude_draft"];
/// Field statuses a summary may count (D11).
pub const STATUSES: [&str; 7] = ["filled", "needs_input", "needs_review", "skipped", "left_for_you", "fill_failed", "site_error"];

const COLUMNS: &str = "id, app_id, ats, listing_url, target_host, state, started_ms, finished_ms, submitted_ms, submitted_by, error_code, field_summary, screenshot";

/// What was filled, by count: `{"total", "by_source", "by_status", "keys"}`. Nothing else.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FieldSummary {
    pub total: u32,
    pub by_source: BTreeMap<String, u32>,
    pub by_status: BTreeMap<String, u32>,
    /// Field keys (D10 `FieldKey` names), never labels or values.
    pub keys: Vec<String>,
}

impl FieldSummary {
    /// Parse and check a summary: unknown keys (a `value`, say), unknown source or status names
    /// and keys that are not snake_case field-key names are refused.
    pub fn from_value(v: &Value) -> Result<FieldSummary> {
        let s: FieldSummary = serde_json::from_value(v.clone()).context("a field summary holds only total, by_source, by_status and keys")?;
        s.check()?;
        Ok(s)
    }

    fn check(&self) -> Result<()> {
        if let Some(k) = self.by_source.keys().find(|k| !SOURCES.contains(&k.as_str())) {
            bail!("unknown field source {k:?} in a field summary");
        }
        if let Some(k) = self.by_status.keys().find(|k| !STATUSES.contains(&k.as_str())) {
            bail!("unknown field status {k:?} in a field summary");
        }
        let key_ok = |k: &str| !k.is_empty() && k.len() <= 40 && k.bytes().all(|b| b.is_ascii_lowercase() || b == b'_');
        if self.keys.iter().any(|k| !key_ok(k)) {
            bail!("field summary keys must be field-key names");
        }
        Ok(())
    }
}

/// A new attempt's row.
#[derive(Clone, Debug)]
pub struct NewAttempt<'a> {
    pub id: &'a str,
    pub app_id: &'a str,
    pub ats: &'a str,
    pub listing_url: &'a str,
    pub target_host: &'a str,
    pub state: &'a str,
    pub started_ms: u64,
}

/// How an attempt ended.
#[derive(Clone, Debug)]
pub struct Finish<'a> {
    pub state: &'a str,
    pub error_code: Option<&'a str>,
    pub submitted_ms: Option<u64>,
    pub submitted_by: Option<&'a str>,
    /// Relative to `<data dir>/apply/`.
    pub screenshot: Option<&'a str>,
}

/// A stored attempt.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AttemptRow {
    pub id: String,
    pub app_id: String,
    pub ats: String,
    pub listing_url: String,
    pub target_host: String,
    pub state: String,
    pub started_ms: u64,
    pub finished_ms: Option<u64>,
    pub submitted_ms: Option<u64>,
    pub submitted_by: Option<String>,
    pub error_code: Option<String>,
    pub field_summary: FieldSummary,
    pub screenshot: Option<String>,
}

fn from_row(r: &Row) -> rusqlite::Result<AttemptRow> {
    let raw: String = r.get(11)?;
    // A summary that doesn't parse (written by hand, say) reads as empty rather than failing a list.
    let field_summary = serde_json::from_str(&raw).unwrap_or_default();
    Ok(AttemptRow {
        id: r.get(0)?,
        app_id: r.get(1)?,
        ats: r.get(2)?,
        listing_url: r.get(3)?,
        target_host: r.get(4)?,
        state: r.get(5)?,
        started_ms: r.get(6)?,
        finished_ms: r.get(7)?,
        submitted_ms: r.get(8)?,
        submitted_by: r.get(9)?,
        error_code: r.get(10)?,
        field_summary,
        screenshot: r.get(12)?,
    })
}

/// The attempt id pattern, `^ap-[0-9]{13}-[0-9a-f]{6}$` (D22, D26).
pub fn valid_attempt_id(id: &str) -> bool {
    let b = id.as_bytes();
    b.len() == 23
        && id.starts_with("ap-")
        && b[3..16].iter().all(u8::is_ascii_digit)
        && b[16] == b'-'
        && b[17..].iter().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(c))
}

pub struct ApplyAttempts<'a> {
    conn: &'a Connection,
}

impl<'a> ApplyAttempts<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        ApplyAttempts { conn }
    }

    pub fn insert(&self, a: &NewAttempt) -> Result<()> {
        if !valid_attempt_id(a.id) {
            bail!("an attempt id must look like ap-<13 digits>-<6 hex>");
        }
        self.conn.execute(
            "INSERT INTO apply_attempts (id, app_id, ats, listing_url, target_host, state, started_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![a.id, a.app_id, a.ats, a.listing_url, a.target_host, a.state, a.started_ms],
        )?;
        Ok(())
    }

    /// Move a running attempt to `state` (a finished one never changes).
    pub fn set_state(&self, id: &str, state: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE apply_attempts SET state = ?2 WHERE id = ?1 AND state NOT IN ('submitted', 'failed', 'cancelled')",
            params![id, state],
        )?;
        Ok(())
    }

    /// The application goes on at another address (the job board a company page links to).
    pub fn set_target(&self, id: &str, ats: &str, host: &str) -> Result<()> {
        self.conn.execute("UPDATE apply_attempts SET ats = ?2, target_host = ?3 WHERE id = ?1", params![id, ats, host])?;
        Ok(())
    }

    pub fn set_field_summary(&self, id: &str, s: &FieldSummary) -> Result<()> {
        s.check()?;
        self.conn.execute("UPDATE apply_attempts SET field_summary = ?2 WHERE id = ?1", params![id, serde_json::to_string(s)?])?;
        Ok(())
    }

    /// End an attempt: its final state, error code, submission and screenshot, stamped now.
    pub fn finish(&self, id: &str, f: &Finish) -> Result<()> {
        if !TERMINAL.contains(&f.state) {
            bail!("an attempt finishes as submitted, failed or cancelled");
        }
        self.conn.execute(
            "UPDATE apply_attempts SET state = ?2, error_code = ?3, submitted_ms = ?4, submitted_by = ?5, screenshot = ?6, finished_ms = ?7 WHERE id = ?1",
            params![id, f.state, f.error_code, f.submitted_ms, f.submitted_by, f.screenshot, now_ms()],
        )?;
        Ok(())
    }

    pub fn get(&self, id: &str) -> Result<Option<AttemptRow>> {
        Ok(self.conn.query_row(&format!("SELECT {COLUMNS} FROM apply_attempts WHERE id = ?1"), [id], from_row).optional()?)
    }

    /// A mission's attempts, newest first, at most [`MAX_LISTED`].
    pub fn list_for_app(&self, app_id: &str) -> Result<Vec<AttemptRow>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {COLUMNS} FROM apply_attempts WHERE app_id = ?1 ORDER BY started_ms DESC, id DESC LIMIT {MAX_LISTED}"
        ))?;
        let rows = stmt.query_map([app_id], from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// When the user last sent this mission's form in Brave themselves (`you_in_brave`), if ever.
    pub fn latest_hand_sent_ms(&self, app_id: &str) -> Result<Option<u64>> {
        let mut stmt = self.conn.prepare(
            "SELECT submitted_ms FROM apply_attempts WHERE app_id = ?1 AND state = 'submitted' AND submitted_by = 'you_in_brave'
             ORDER BY submitted_ms DESC LIMIT 1",
        )?;
        let mut rows = stmt.query(params![app_id])?;
        Ok(match rows.next()? {
            Some(r) => r.get::<_, Option<u64>>(0)?,
            None => None,
        })
    }

    /// The newest submitted attempt of a mission.
    pub fn latest_submitted(&self, app_id: &str) -> Result<Option<AttemptRow>> {
        Ok(self
            .conn
            .query_row(
                &format!("SELECT {COLUMNS} FROM apply_attempts WHERE app_id = ?1 AND state = 'submitted' ORDER BY started_ms DESC, id DESC LIMIT 1"),
                [app_id],
                from_row,
            )
            .optional()?)
    }

    /// On server start: attempts left running by a previous process fail with `server_restarted`.
    /// Returns how many.
    pub fn close_stale(&self) -> Result<usize> {
        Ok(self.conn.execute(
            "UPDATE apply_attempts SET state = 'failed', error_code = 'server_restarted', finished_ms = ?1
             WHERE state NOT IN ('submitted', 'failed', 'cancelled')",
            [now_ms()],
        )?)
    }
}
