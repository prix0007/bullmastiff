//! Application emails seen in Gmail (`app_mail`, V16, track-applications-from-gmail D4): one row
//! per Message-ID with only the evidence (sender domain, subject, date, label, cues, a short
//! snippet), the mission it matched (or the tied candidates), and what was done with it; and, for
//! an email the rules left Unmatched or tied, what the AI match said (V17, gmail-ai-match); and the
//! agent's sentiment, its invalid tries and why an email waits for it (V22, gmail-agent-pipeline).

use super::{json_col, to_json};
use crate::mail::dates::MailDate;
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use std::collections::HashSet;

/// States that are notifications until read: something happened or waits for the user.
pub const NOTIFY_STATES: &[&str] = &["moved", "suggested", "unmatched"];

#[derive(Clone, Debug, PartialEq)]
pub struct NewAppMail {
    pub message_id: String,
    pub from_domain: String,
    pub subject: String,
    pub received_ms: u64,
    pub kind: String,
    pub cues: Vec<String>,
    pub snippet: String,
    pub by_claude: bool,
    pub app_id: Option<String>,
    pub candidates: Vec<String>,
    pub state: String,
    pub from_status: Option<String>,
    pub to_status: Option<String>,
    pub at_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AppMailRow {
    pub id: i64,
    pub message_id: String,
    pub from_domain: String,
    pub subject: String,
    pub received_ms: u64,
    pub kind: String,
    pub cues: Vec<String>,
    pub snippet: String,
    pub by_claude: bool,
    pub app_id: Option<String>,
    pub candidates: Vec<String>,
    pub state: String,
    pub from_status: Option<String>,
    pub to_status: Option<String>,
    pub created_ms: u64,
    pub updated_ms: u64,
    pub read_ms: Option<u64>,
    /// The AI match: None until it ran, then none / suggested / attached / failed.
    pub ai_state: Option<String>,
    pub ai_app_id: Option<String>,
    pub ai_confidence: Option<f64>,
    pub ai_reason: String,
    /// The user's Add to mission placed it (gmail-ack-flow): Undo puts it back to Needs you.
    pub assigned: bool,
    /// A skipped email waiting for Claude's read on a later check.
    pub ai_pending: bool,
    /// Checks that deferred it.
    pub ai_tries: u32,
    /// The company and role the email names (New mission's prefill), "" when none.
    pub ai_company: String,
    pub ai_title: String,
    /// The agent's positive / neutral / negative (gmail-agent-pipeline).
    pub sentiment: Option<String>,
    /// Invalid answers so far (at 3 the email needs the user).
    pub agent_tries: u32,
    /// Why a `waiting` email waits: ai_off, signed_out, limit, offline, timeout or budget.
    pub wait_cause: Option<String>,
    /// Interview dates and deadlines the email names (V24); None when never read.
    pub dates: Option<Vec<MailDate>>,
}

/// One past choice of the user (gmail-ack-flow D8): mail from `from_domain` was about `app_id`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct MailAlias {
    pub from_domain: String,
    pub company_key: String,
    pub app_id: String,
    pub kind: String,
    pub created_ms: u64,
}

/// What the AI match decided for one row (gmail-ai-match).
#[derive(Clone, Debug, PartialEq)]
pub struct AiNote {
    /// none, suggested, attached or failed.
    pub state: &'static str,
    pub app_id: Option<String>,
    pub confidence: Option<f64>,
    pub reason: String,
}

impl AiNote {
    pub fn plain(state: &'static str) -> AiNote {
        AiNote { state, app_id: None, confidence: None, reason: String::new() }
    }
}

const COLUMNS: &str = "id, message_id, from_domain, subject, received_ms, kind, cues_json, snippet, by_claude, app_id, candidates_json, state, from_status, to_status, created_ms, updated_ms, read_ms, ai_state, ai_app_id, ai_confidence, ai_reason, assigned, ai_pending, ai_tries, ai_company, ai_title, sentiment, agent_tries, wait_cause, dates_json";

fn from_row(r: &Row) -> rusqlite::Result<AppMailRow> {
    Ok(AppMailRow {
        id: r.get(0)?,
        message_id: r.get(1)?,
        from_domain: r.get(2)?,
        subject: r.get(3)?,
        received_ms: r.get(4)?,
        kind: r.get(5)?,
        cues: json_col(r, 6)?,
        snippet: r.get(7)?,
        by_claude: r.get::<_, i64>(8)? != 0,
        app_id: r.get(9)?,
        candidates: json_col(r, 10)?,
        state: r.get(11)?,
        from_status: r.get(12)?,
        to_status: r.get(13)?,
        created_ms: r.get(14)?,
        updated_ms: r.get(15)?,
        read_ms: r.get(16)?,
        ai_state: r.get(17)?,
        ai_app_id: r.get(18)?,
        ai_confidence: r.get(19)?,
        ai_reason: r.get(20)?,
        assigned: r.get::<_, i64>(21)? != 0,
        ai_pending: r.get::<_, i64>(22)? != 0,
        ai_tries: r.get::<_, i64>(23)?.clamp(0, i64::from(u32::MAX)) as u32,
        ai_company: r.get(24)?,
        ai_title: r.get(25)?,
        sentiment: r.get(26)?,
        agent_tries: r.get::<_, i64>(27)?.clamp(0, i64::from(u32::MAX)) as u32,
        wait_cause: r.get(28)?,
        // A damaged value reads as never read, never as a failure of the whole list.
        dates: r.get::<_, Option<String>>(29)?.and_then(|s| serde_json::from_str(&s).ok()),
    })
}

pub struct AppMailRepo<'a> {
    conn: &'a Connection,
}

impl<'a> AppMailRepo<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        AppMailRepo { conn }
    }

    /// Insert a row (a Message-ID seen twice is an error). Rows that are not notifications start read.
    pub fn insert(&self, m: &NewAppMail) -> Result<i64> {
        let read = (!NOTIFY_STATES.contains(&m.state.as_str())).then_some(m.at_ms);
        self.conn.execute(
            "INSERT INTO app_mail (message_id, from_domain, subject, received_ms, kind, cues_json, snippet, by_claude, app_id, candidates_json, state, from_status, to_status, created_ms, updated_ms, read_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14, ?15)",
            params![
                m.message_id,
                m.from_domain,
                m.subject,
                m.received_ms,
                m.kind,
                to_json(&m.cues)?,
                m.snippet,
                m.by_claude as i64,
                m.app_id,
                to_json(&m.candidates)?,
                m.state,
                m.from_status,
                m.to_status,
                m.at_ms,
                read
            ],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn get(&self, id: i64) -> Result<Option<AppMailRow>> {
        Ok(self.conn.query_row(&format!("SELECT {COLUMNS} FROM app_mail WHERE id = ?1"), [id], from_row).optional()?)
    }

    /// Whether this Message-ID was processed before.
    pub fn seen(&self, message_id: &str) -> Result<bool> {
        Ok(self.conn.query_row("SELECT EXISTS (SELECT 1 FROM app_mail WHERE message_id = ?1)", [message_id], |r| r.get(0))?)
    }

    /// Every processed Message-ID (the check's de-duplication set).
    pub fn known_ids(&self) -> Result<HashSet<String>> {
        let mut stmt = self.conn.prepare("SELECT message_id FROM app_mail")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Listed rows (never `skipped` or `waiting`), newest email first.
    pub fn list(&self, limit: usize) -> Result<Vec<AppMailRow>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {COLUMNS} FROM app_mail WHERE state NOT IN ('skipped', 'waiting') ORDER BY received_ms DESC, id DESC LIMIT ?1"))?;
        let rows = stmt.query_map([limit as i64], from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Rows about one mission, newest first.
    pub fn for_app(&self, app_id: &str) -> Result<Vec<AppMailRow>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {COLUMNS} FROM app_mail WHERE app_id = ?1 ORDER BY received_ms DESC, id DESC"))?;
        let rows = stmt.query_map([app_id], from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Write a row's mutable fields back (mission, candidates, state, statuses, read, by Claude) and stamp it.
    pub fn save(&self, r: &AppMailRow, at_ms: u64) -> Result<()> {
        self.conn.execute(
            "UPDATE app_mail SET app_id = ?2, candidates_json = ?3, state = ?4, from_status = ?5, to_status = ?6, updated_ms = ?7, read_ms = ?8, by_claude = ?9, kind = ?10 WHERE id = ?1",
            params![r.id, r.app_id, to_json(&r.candidates)?, r.state, r.from_status, r.to_status, at_ms.max(r.updated_ms + 1), r.read_ms, r.by_claude as i64, r.kind],
        )?;
        Ok(())
    }

    /// Record the AI match's decision (the row's state, mission and stamps are left alone).
    pub fn set_ai(&self, id: i64, ai: &AiNote) -> Result<()> {
        let reason: String = ai.reason.chars().take(200).collect();
        let confidence = ai.confidence.map(|c| if c.is_finite() { c.clamp(0.0, 1.0) } else { 0.0 });
        self.conn.execute(
            "UPDATE app_mail SET ai_state = ?2, ai_app_id = ?3, ai_confidence = ?4, ai_reason = ?5 WHERE id = ?1",
            params![id, ai.state, ai.app_id, confidence, reason],
        )?;
        Ok(())
    }

    pub fn set_state(&self, id: i64, state: &str, at_ms: u64) -> Result<()> {
        self.conn.execute("UPDATE app_mail SET state = ?2, updated_ms = max(?3, updated_ms + 1) WHERE id = ?1", params![id, state, at_ms])?;
        Ok(())
    }

    /// False when there is no such row (marking one twice is fine).
    pub fn mark_read(&self, id: i64, at_ms: u64) -> Result<bool> {
        self.conn.execute("UPDATE app_mail SET read_ms = ?2 WHERE id = ?1 AND read_ms IS NULL", params![id, at_ms])?;
        Ok(self.conn.query_row("SELECT EXISTS (SELECT 1 FROM app_mail WHERE id = ?1)", [id], |r| r.get(0))?)
    }

    pub fn mark_all_read(&self, at_ms: u64) -> Result<usize> {
        Ok(self.conn.execute("UPDATE app_mail SET read_ms = ?1 WHERE read_ms IS NULL", [at_ms])?)
    }

    // ------------------------------------------------------------ gmail-ack-flow

    /// The company and role the email names (masked by the caller; cut to the column limits).
    pub fn set_ai_names(&self, id: i64, company: &str, title: &str) -> Result<()> {
        let company: String = company.chars().take(80).collect();
        let title: String = title.chars().take(120).collect();
        self.conn.execute("UPDATE app_mail SET ai_company = ?2, ai_title = ?3 WHERE id = ?1", params![id, company, title])?;
        Ok(())
    }

    /// A skipped email keeps no snippet or cues (gmail-ack-flow: Not a job email).
    pub fn strip_evidence(&self, id: i64) -> Result<()> {
        self.conn.execute("UPDATE app_mail SET snippet = '', cues_json = '[]', dates_json = '[]' WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn set_assigned(&self, id: i64, assigned: bool) -> Result<()> {
        self.conn.execute("UPDATE app_mail SET assigned = ?2 WHERE id = ?1", params![id, assigned as i64])?;
        Ok(())
    }

    /// Skipped rows that keep a subject (the agent or the user called them not job-related), newest first.
    pub fn skipped_listed(&self, limit: usize) -> Result<Vec<AppMailRow>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {COLUMNS} FROM app_mail WHERE state = 'skipped' AND subject <> '' ORDER BY received_ms DESC, id DESC LIMIT ?1"))?;
        let rows = stmt.query_map([limit as i64], from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Remember (or replace) one past choice.
    pub fn record_alias(&self, a: &MailAlias) -> Result<()> {
        self.conn.execute(
            "INSERT INTO mail_alias (from_domain, company_key, app_id, kind, created_ms) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (from_domain, company_key) DO UPDATE SET app_id = excluded.app_id, kind = excluded.kind, created_ms = excluded.created_ms",
            params![a.from_domain, a.company_key, a.app_id, a.kind, a.created_ms],
        )?;
        Ok(())
    }

    /// The past choices for one exact sender domain, newest first.
    pub fn aliases_for(&self, from_domain: &str) -> Result<Vec<MailAlias>> {
        let mut stmt = self.conn.prepare("SELECT from_domain, company_key, app_id, kind, created_ms FROM mail_alias WHERE from_domain = ?1 ORDER BY created_ms DESC")?;
        let rows = stmt.query_map([from_domain], |r| Ok(MailAlias { from_domain: r.get(0)?, company_key: r.get(1)?, app_id: r.get(2)?, kind: r.get(3)?, created_ms: r.get(4)? }))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Forget every choice for this sender and mission (an Undo took it back).
    pub fn forget_alias(&self, from_domain: &str, app_id: &str) -> Result<()> {
        self.conn.execute("DELETE FROM mail_alias WHERE from_domain = ?1 AND app_id = ?2", params![from_domain, app_id])?;
        Ok(())
    }

    // ------------------------------------------------------------ gmail-agent-pipeline

    /// Store an email's row: a new one, or the existing row for its Message-ID (a waiting email, or
    /// an old one the 30-day read takes again) written over in place, so its log entries stay
    /// linked. The agent's fields start clean; the caller sets them.
    pub fn put(&self, m: &NewAppMail) -> Result<i64> {
        let existing: Option<i64> = self.conn.query_row("SELECT id FROM app_mail WHERE message_id = ?1", [&m.message_id], |r| r.get(0)).optional()?;
        let Some(id) = existing else { return self.insert(m) };
        let read = (!NOTIFY_STATES.contains(&m.state.as_str())).then_some(m.at_ms);
        self.conn.execute(
            "UPDATE app_mail SET from_domain = ?2, subject = ?3, received_ms = ?4, kind = ?5, cues_json = ?6, snippet = ?7, by_claude = ?8, app_id = ?9,
                 candidates_json = ?10, state = ?11, from_status = ?12, to_status = ?13, updated_ms = max(?14, updated_ms + 1), read_ms = ?15,
                 ai_state = NULL, ai_app_id = NULL, ai_confidence = NULL, ai_reason = '', ai_company = '', ai_title = '', assigned = 0, ai_pending = 0, dates_json = NULL
             WHERE id = ?1",
            params![
                id,
                m.from_domain,
                m.subject,
                m.received_ms,
                m.kind,
                to_json(&m.cues)?,
                m.snippet,
                m.by_claude as i64,
                m.app_id,
                to_json(&m.candidates)?,
                m.state,
                m.from_status,
                m.to_status,
                m.at_ms,
                read
            ],
        )?;
        Ok(id)
    }

    /// The agent's sentiment, its invalid tries and why the email waits (None: it does not).
    pub fn set_agent(&self, id: i64, sentiment: Option<&str>, agent_tries: u32, wait_cause: Option<&str>) -> Result<()> {
        self.conn.execute(
            "UPDATE app_mail SET sentiment = ?2, agent_tries = ?3, wait_cause = ?4, updated_ms = updated_ms + 1 WHERE id = ?1",
            params![id, sentiment, agent_tries, wait_cause],
        )?;
        Ok(())
    }

    /// The dates read from an email (pipeline-card-details); an empty list means read, none found.
    pub fn set_dates(&self, id: i64, dates: &[MailDate]) -> Result<()> {
        self.conn.execute("UPDATE app_mail SET dates_json = ?2 WHERE id = ?1", params![id, to_json(&dates)?])?;
        Ok(())
    }

    /// Emails stored before dates were read that may name one, newest first (at most `limit`).
    pub fn undated(&self, since_ms: u64, limit: usize) -> Result<Vec<AppMailRow>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {COLUMNS} FROM app_mail WHERE dates_json IS NULL AND state IN ('moved', 'suggested', 'confirmed', 'unmatched', 'info')
                AND kind IN ('interview', 'assessment', 'offer', 'other') AND received_ms >= ?1 ORDER BY received_ms DESC, id DESC LIMIT ?2"
        ))?;
        let rows = stmt.query_map(params![since_ms, limit as i64], from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Every listed email linked to a mission, newest first.
    pub fn linked(&self) -> Result<Vec<AppMailRow>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {COLUMNS} FROM app_mail WHERE app_id IS NOT NULL AND state NOT IN ('skipped', 'waiting') ORDER BY received_ms DESC, id DESC"))?;
        let rows = stmt.query_map([], from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Emails waiting for the agent, oldest first (at most `limit`).
    pub fn waiting_rows(&self, limit: usize) -> Result<Vec<AppMailRow>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {COLUMNS} FROM app_mail WHERE state = 'waiting' ORDER BY received_ms ASC, id ASC LIMIT ?1"))?;
        let rows = stmt.query_map([limit as i64], from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Emails from `since_ms` on that wait for a later check's reads (`wait_cause` budget): while
    /// any is left, the one-time 30-day read is not done (gmail-agent-pipeline D8).
    pub fn budget_waiting_since(&self, since_ms: u64) -> Result<usize> {
        Ok(self.conn.query_row("SELECT count(*) FROM app_mail WHERE state = 'waiting' AND wait_cause = 'budget' AND received_ms >= ?1", [since_ms], |r| r.get(0))?)
    }

    pub fn waiting_count(&self) -> Result<usize> {
        Ok(self.conn.query_row("SELECT count(*) FROM app_mail WHERE state = 'waiting'", [], |r| r.get(0))?)
    }

    /// Why emails wait now: the cause of the most recently updated waiting email that has one.
    pub fn wait_cause(&self) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT wait_cause FROM app_mail WHERE state = 'waiting' AND wait_cause IS NOT NULL ORDER BY updated_ms DESC, id DESC LIMIT 1", [], |r| r.get(0))
            .optional()?)
    }

    /// Emails that wait for the user: Needs you, and old rule-made suggestions (also listed under
    /// Needs you in the decision log).
    pub fn needs_you_count(&self) -> Result<usize> {
        Ok(self.conn.query_row("SELECT count(*) FROM app_mail WHERE state IN ('unmatched', 'suggested')", [], |r| r.get(0))?)
    }

    /// Privacy (gmail-agent-pipeline review 5.2): rows nobody waits on (skipped, info, undone,
    /// dismissed) lose their subject, snippet, phrase evidence and the agent's reason and names
    /// once untouched for [`crate::store::mail_decisions::KEEP_MS`], like the log. The Message-ID
    /// (de-duplication) and the sender's domain stay. Returns how many rows were blanked.
    pub fn prune_text(&self, now_ms: u64) -> Result<usize> {
        Ok(self.conn.execute(
            "UPDATE app_mail SET subject = '', snippet = '', cues_json = '[]', ai_reason = '', ai_company = '', ai_title = '', dates_json = '[]'
              WHERE state IN ('skipped', 'info', 'undone', 'dismissed') AND updated_ms < ?1
                AND (subject != '' OR snippet != '' OR cues_json != '[]' OR ai_reason != '' OR ai_company != '' OR ai_title != '' OR coalesce(dates_json, '[]') != '[]')",
            [now_ms.saturating_sub(crate::store::mail_decisions::KEEP_MS)],
        )?)
    }

    /// The one-time 30-day read (gmail-agent-pipeline D8): Message-IDs that only the old rules
    /// handled (skipped, or info and unmatched the rules alone decided) and nobody decided since:
    /// never one the user dismissed, assigned, confirmed or called not a job email, and never one an
    /// AI read.
    pub fn backfill_ids(&self) -> Result<HashSet<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT message_id FROM app_mail WHERE assigned = 0 AND ai_state IS NULL AND (state = 'skipped' OR (state IN ('info', 'unmatched') AND by_claude = 0))",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Unread notifications.
    pub fn unread(&self) -> Result<usize> {
        Ok(self.conn.query_row("SELECT count(*) FROM app_mail WHERE read_ms IS NULL AND state IN ('moved', 'suggested', 'unmatched', 'undone')", [], |r| r.get(0))?)
    }
}
