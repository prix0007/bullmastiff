//! Saved searches, their runs (rows in `search_runs`), per-source backoff and in-app
//! notifications (Phase 3 T3, migration V4).

use super::jobs::{JobMatch, JobRecord};
use super::{atomically, enum_col, enum_name, json_col, to_json};
use anyhow::{bail, Result};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// What a saved search asks the job sources: the same three fields as a manual Jobs search.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedQuery {
    pub q: String,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub remote_only: bool,
}

impl SavedQuery {
    /// The normalised query: one saved search per key (case, spacing and an empty location ignored).
    pub fn key(&self) -> String {
        let norm = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
        format!("{}|{}|{}", norm(&self.q), norm(self.location.as_deref().unwrap_or("")), self.remote_only)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SavedSearch {
    pub id: i64,
    pub query: SavedQuery,
    pub interval_hours: u32,
    pub min_score: u32,
    pub enabled: bool,
    pub created_ms: u64,
    pub updated_ms: u64,
    /// When the last run started.
    pub last_run_ms: Option<u64>,
    pub last_run_id: Option<i64>,
}

impl SavedSearch {
    pub fn interval_ms(&self) -> u64 {
        u64::from(self.interval_hours) * 3_600_000
    }
    /// When it is due next: one interval after the last run, or right away when it never ran.
    pub fn next_run_ms(&self) -> u64 {
        self.last_run_ms.map_or(self.created_ms, |t| t + self.interval_ms())
    }
    /// Enabled and due at `now_ms`.
    pub fn is_due(&self, now_ms: u64) -> bool {
        self.enabled && now_ms >= self.next_run_ms()
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NewSavedSearch {
    pub query: SavedQuery,
    pub interval_hours: u32,
    pub min_score: u32,
    pub enabled: bool,
}

/// A source skipped for one saved search until `retry_at_ms`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SourceBackoff {
    pub source: String,
    pub failures: u32,
    pub retry_at_ms: u64,
    pub error: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    Running,
    Ok,
    Cancelled,
    Failed,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SourceFailure {
    pub source: String,
    pub error: String,
}

/// The details of a saved search's run.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct RunDetail {
    /// Ids of the listings that were new matches, best first.
    #[serde(default)]
    pub new: Vec<String>,
    /// Sources skipped because they were in backoff.
    #[serde(default)]
    pub skipped: Vec<String>,
    #[serde(default)]
    pub errors: Vec<SourceFailure>,
    /// Why it was cancelled or failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ScheduledRun {
    pub id: i64,
    pub saved_search_id: Option<i64>,
    pub query: Value,
    pub status: RunStatus,
    pub started_ms: u64,
    pub finished_ms: Option<u64>,
    pub result_count: usize,
    pub new_count: usize,
    pub detail: RunDetail,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NewNotification {
    pub saved_search_id: Option<i64>,
    pub search_run_id: Option<i64>,
    pub query_text: String,
    pub count: usize,
    pub top_job_id: Option<String>,
    pub top_title: String,
    pub top_company: String,
    pub top_score: f64,
    pub created_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Notification {
    pub id: i64,
    pub kind: String,
    pub saved_search_id: Option<i64>,
    pub search_run_id: Option<i64>,
    pub query_text: String,
    pub count: usize,
    pub top_job_id: Option<String>,
    pub top_title: String,
    pub top_company: String,
    pub top_score: f64,
    pub created_ms: u64,
    pub read_ms: Option<u64>,
}

pub struct SchedulerRepo<'a> {
    conn: &'a Connection,
}

const SAVED_COLUMNS: &str = "id, query_json, interval_hours, min_score, enabled, created_ms, updated_ms, last_run_ms, last_run_id";
const RUN_COLUMNS: &str = "id, saved_search_id, query_json, status, started_ms, finished_ms, result_count, new_count, detail_json";
const NOTE_COLUMNS: &str =
    "id, kind, saved_search_id, search_run_id, query_text, count, top_job_id, top_title, top_company, top_score, created_ms, read_ms";

fn saved_from_row(r: &Row) -> rusqlite::Result<SavedSearch> {
    Ok(SavedSearch {
        id: r.get(0)?,
        query: json_col(r, 1)?,
        interval_hours: r.get(2)?,
        min_score: r.get(3)?,
        enabled: r.get(4)?,
        created_ms: r.get(5)?,
        updated_ms: r.get(6)?,
        last_run_ms: r.get(7)?,
        last_run_id: r.get(8)?,
    })
}

fn run_from_row(r: &Row) -> rusqlite::Result<ScheduledRun> {
    Ok(ScheduledRun {
        id: r.get(0)?,
        saved_search_id: r.get(1)?,
        query: json_col(r, 2)?,
        status: enum_col(r, 3)?,
        started_ms: r.get(4)?,
        finished_ms: r.get(5)?,
        result_count: r.get(6)?,
        new_count: r.get(7)?,
        detail: json_col(r, 8)?,
    })
}

fn note_from_row(r: &Row) -> rusqlite::Result<Notification> {
    Ok(Notification {
        id: r.get(0)?,
        kind: r.get(1)?,
        saved_search_id: r.get(2)?,
        search_run_id: r.get(3)?,
        query_text: r.get(4)?,
        count: r.get(5)?,
        top_job_id: r.get(6)?,
        top_title: r.get(7)?,
        top_company: r.get(8)?,
        top_score: r.get(9)?,
        created_ms: r.get(10)?,
        read_ms: r.get(11)?,
    })
}

impl<'a> SchedulerRepo<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        SchedulerRepo { conn }
    }

    // ------------------------------------------------------------- saved searches

    /// Store a saved search; returns its id. Fails when its query is already saved.
    pub fn create(&self, s: &NewSavedSearch, now_ms: u64) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO saved_searches (query_json, query_key, interval_hours, min_score, enabled, created_ms, updated_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
            params![to_json(&s.query)?, s.query.key(), s.interval_hours, s.min_score, s.enabled, now_ms],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn get(&self, id: i64) -> Result<Option<SavedSearch>> {
        Ok(self.conn.query_row(&format!("SELECT {SAVED_COLUMNS} FROM saved_searches WHERE id = ?1"), [id], saved_from_row).optional()?)
    }

    pub fn find_by_key(&self, key: &str) -> Result<Option<SavedSearch>> {
        Ok(self.conn.query_row(&format!("SELECT {SAVED_COLUMNS} FROM saved_searches WHERE query_key = ?1"), [key], saved_from_row).optional()?)
    }

    /// Oldest first.
    pub fn list(&self) -> Result<Vec<SavedSearch>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {SAVED_COLUMNS} FROM saved_searches ORDER BY id"))?;
        let rows = stmt.query_map([], saved_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn count(&self) -> Result<usize> {
        Ok(self.conn.query_row("SELECT count(*) FROM saved_searches", [], |r| r.get(0))?)
    }

    /// Replace a saved search's settings. False when there is none.
    pub fn update(&self, id: i64, s: &NewSavedSearch, now_ms: u64) -> Result<bool> {
        let n = self.conn.execute(
            "UPDATE saved_searches SET query_json = ?2, query_key = ?3, interval_hours = ?4, min_score = ?5, enabled = ?6, updated_ms = ?7 WHERE id = ?1",
            params![id, to_json(&s.query)?, s.query.key(), s.interval_hours, s.min_score, s.enabled, now_ms],
        )?;
        Ok(n > 0)
    }

    /// Delete it with its backoff; its runs and notifications stay, unlinked. False when there was none.
    pub fn delete(&self, id: i64) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM saved_searches WHERE id = ?1", [id])? > 0)
    }

    // ------------------------------------------------------------- runs

    /// Record the start of a run (status running) and stamp the saved search's last run.
    pub fn start_run(&self, saved_search_id: i64, query: &Value, started_ms: u64) -> Result<i64> {
        atomically(self.conn, || {
            self.conn.execute(
                "INSERT INTO search_runs (query_json, started_ms, saved_search_id, status) VALUES (?1, ?2, ?3, 'running')",
                params![to_json(query)?, started_ms, saved_search_id],
            )?;
            let run = self.conn.last_insert_rowid();
            let n = self.conn.execute("UPDATE saved_searches SET last_run_ms = ?2, last_run_id = ?3 WHERE id = ?1", params![saved_search_id, started_ms, run])?;
            if n == 0 {
                bail!("no saved search {saved_search_id}");
            }
            Ok(run)
        })
    }

    pub fn finish_run(&self, run_id: i64, status: RunStatus, finished_ms: u64, result_count: usize, detail: &RunDetail) -> Result<()> {
        // Plain strings in errors_json, like a manual search's.
        let errors: Vec<String> = detail.errors.iter().map(|e| format!("{}: {}", e.source, e.error)).collect();
        let n = self.conn.execute(
            "UPDATE search_runs SET status = ?2, finished_ms = ?3, result_count = ?4, new_count = ?5, detail_json = ?6, errors_json = ?7 WHERE id = ?1",
            params![run_id, enum_name(&status)?, finished_ms, result_count, detail.new.len(), to_json(detail)?, to_json(&errors)?],
        )?;
        if n == 0 {
            bail!("no search run {run_id}");
        }
        Ok(())
    }

    pub fn run(&self, run_id: i64) -> Result<Option<ScheduledRun>> {
        Ok(self
            .conn
            .query_row(&format!("SELECT {RUN_COLUMNS} FROM search_runs WHERE id = ?1 AND status IS NOT NULL"), [run_id], run_from_row)
            .optional()?)
    }

    /// A saved search's runs, newest first.
    pub fn runs_of(&self, saved_search_id: i64, limit: usize) -> Result<Vec<ScheduledRun>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {RUN_COLUMNS} FROM search_runs WHERE saved_search_id = ?1 AND status IS NOT NULL ORDER BY started_ms DESC, id DESC LIMIT ?2"
        ))?;
        let rows = stmt.query_map(params![saved_search_id, limit], run_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Runs left "running" by a process that stopped are marked failed. Returns how many.
    pub fn interrupt_running(&self, now_ms: u64) -> Result<usize> {
        let detail = RunDetail { note: Some("the app stopped during this run".into()), ..Default::default() };
        Ok(self.conn.execute(
            "UPDATE search_runs SET status = 'failed', finished_ms = ?1, detail_json = ?2 WHERE status = 'running'",
            params![now_ms, to_json(&detail)?],
        )?)
    }

    /// Keep a saved search's newest `keep` runs (and any a notification links to); the matches of
    /// older runs go, except each job's latest match (the feedback snapshot reads it).
    pub fn prune_runs(&self, saved_search_id: i64, keep: usize) -> Result<usize> {
        atomically(self.conn, || {
            let old = "SELECT id FROM search_runs WHERE saved_search_id = ?1 AND status IS NOT NULL
                         AND id NOT IN (SELECT id FROM search_runs WHERE saved_search_id = ?1 AND status IS NOT NULL ORDER BY started_ms DESC, id DESC LIMIT ?2)
                         AND id NOT IN (SELECT search_run_id FROM notifications WHERE search_run_id IS NOT NULL)";
            self.conn.execute(
                &format!(
                    "DELETE FROM job_matches WHERE search_run_id IN ({old})
                     AND id NOT IN (SELECT (SELECT m.id FROM job_matches m WHERE m.job_id = j.job_id ORDER BY m.scored_ms DESC, m.id DESC LIMIT 1)
                                    FROM (SELECT DISTINCT job_id FROM job_matches) j)"
                ),
                params![saved_search_id, keep],
            )?;
            Ok(self.conn.execute(&format!("DELETE FROM search_runs WHERE id IN ({old})"), params![saved_search_id, keep])?)
        })
    }

    /// The jobs a run scored with their match, best first.
    pub fn run_matches(&self, run_id: i64) -> Result<Vec<(JobRecord, JobMatch)>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {} FROM job_matches WHERE search_run_id = ?1 ORDER BY score DESC, id",
            super::jobs::MATCH_COLUMNS
        ))?;
        let matches: Vec<JobMatch> = stmt.query_map([run_id], super::jobs::match_from_row)?.collect::<rusqlite::Result<_>>()?;
        let jobs = super::jobs::Jobs::new(self.conn);
        let mut out = Vec::with_capacity(matches.len());
        for m in matches {
            if let Some(job) = jobs.get(&m.job_id)? {
                out.push((job, m));
            }
        }
        Ok(out)
    }

    // ------------------------------------------------------------- backoff

    pub fn backoffs(&self, saved_search_id: i64) -> Result<Vec<SourceBackoff>> {
        let mut stmt = self.conn.prepare(
            "SELECT source, failures, retry_at_ms, last_error FROM source_backoff WHERE saved_search_id = ?1 ORDER BY source",
        )?;
        let rows = stmt.query_map([saved_search_id], |r| Ok(SourceBackoff { source: r.get(0)?, failures: r.get(1)?, retry_at_ms: r.get(2)?, error: r.get(3)? }))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn set_backoff(&self, saved_search_id: i64, b: &SourceBackoff) -> Result<()> {
        self.conn.execute(
            "INSERT INTO source_backoff (saved_search_id, source, failures, retry_at_ms, last_error) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (saved_search_id, source) DO UPDATE SET failures = excluded.failures, retry_at_ms = excluded.retry_at_ms, last_error = excluded.last_error",
            params![saved_search_id, b.source, b.failures, b.retry_at_ms, b.error],
        )?;
        Ok(())
    }

    pub fn clear_backoff(&self, saved_search_id: i64, source: &str) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM source_backoff WHERE saved_search_id = ?1 AND source = ?2", params![saved_search_id, source])? > 0)
    }

    // ------------------------------------------------------------- notifications

    pub fn notify(&self, n: &NewNotification) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO notifications (kind, saved_search_id, search_run_id, query_text, count, top_job_id, top_title, top_company, top_score, created_ms)
             VALUES ('new_matches', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![n.saved_search_id, n.search_run_id, n.query_text, n.count, n.top_job_id, n.top_title, n.top_company, n.top_score, n.created_ms],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Newest first.
    pub fn notifications(&self, limit: usize) -> Result<Vec<Notification>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {NOTE_COLUMNS} FROM notifications ORDER BY created_ms DESC, id DESC LIMIT ?1"))?;
        let rows = stmt.query_map([limit], note_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn notification(&self, id: i64) -> Result<Option<Notification>> {
        Ok(self.conn.query_row(&format!("SELECT {NOTE_COLUMNS} FROM notifications WHERE id = ?1"), [id], note_from_row).optional()?)
    }

    pub fn unread_count(&self) -> Result<usize> {
        Ok(self.conn.query_row("SELECT count(*) FROM notifications WHERE read_ms IS NULL", [], |r| r.get(0))?)
    }

    /// False when there is no such notification (marking one twice is fine).
    pub fn mark_read(&self, id: i64, at_ms: u64) -> Result<bool> {
        self.conn.execute("UPDATE notifications SET read_ms = ?2 WHERE id = ?1 AND read_ms IS NULL", params![id, at_ms])?;
        Ok(self.conn.query_row("SELECT EXISTS (SELECT 1 FROM notifications WHERE id = ?1)", [id], |r| r.get(0))?)
    }

    /// Returns how many were unread.
    pub fn mark_all_read(&self, at_ms: u64) -> Result<usize> {
        Ok(self.conn.execute("UPDATE notifications SET read_ms = ?1 WHERE read_ms IS NULL", [at_ms])?)
    }

    /// Keep the newest `keep` notifications.
    pub fn prune_notifications(&self, keep: usize) -> Result<usize> {
        Ok(self.conn.execute(
            "DELETE FROM notifications WHERE id NOT IN (SELECT id FROM notifications ORDER BY created_ms DESC, id DESC LIMIT ?1)",
            [keep],
        )?)
    }
}
