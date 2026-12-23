//! Company job boards (`companies`), each index source's fetch state (`index_sources`) and the
//! index refresh runs (`index_runs`), job-index phase A.

use super::{json_col, to_json};
use anyhow::{bail, Result};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

/// A company board in the list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Company {
    pub id: i64,
    pub ats: String,
    pub slug: String,
    pub name: String,
    pub category: String,
    pub region: String,
    /// "seed" (the starter list) or "user".
    pub origin: String,
    pub enabled: bool,
    pub removed: bool,
    pub watched: bool,
    pub added_ms: u64,
}

impl Company {
    /// "greenhouse:acme".
    pub fn source_key(&self) -> String {
        format!("{}:{}", self.ats, self.slug)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewCompany {
    pub ats: String,
    pub slug: String,
    pub name: String,
    pub category: String,
    pub region: String,
    pub origin: String,
}

const COMPANY_COLUMNS: &str = "id, ats, slug, name, category, region, origin, enabled, removed, watched, added_ms";

fn company_from_row(r: &Row) -> rusqlite::Result<Company> {
    Ok(Company {
        id: r.get(0)?,
        ats: r.get(1)?,
        slug: r.get(2)?,
        name: r.get(3)?,
        category: r.get(4)?,
        region: r.get(5)?,
        origin: r.get(6)?,
        enabled: r.get(7)?,
        removed: r.get(8)?,
        watched: r.get(9)?,
        added_ms: r.get(10)?,
    })
}

pub struct Companies<'a> {
    conn: &'a Connection,
}

impl<'a> Companies<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        Companies { conn }
    }

    /// Every company, removed ones too, by name.
    pub fn all(&self) -> Result<Vec<Company>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {COMPANY_COLUMNS} FROM companies ORDER BY name COLLATE NOCASE, id"))?;
        let rows = stmt.query_map([], company_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The companies in the list (not removed), by name.
    pub fn list(&self) -> Result<Vec<Company>> {
        Ok(self.all()?.into_iter().filter(|c| !c.removed).collect())
    }

    /// The companies whose boards are fetched: in the list and not paused.
    pub fn enabled(&self) -> Result<Vec<Company>> {
        Ok(self.all()?.into_iter().filter(|c| c.enabled && !c.removed).collect())
    }

    pub fn get(&self, id: i64) -> Result<Option<Company>> {
        Ok(self.conn.query_row(&format!("SELECT {COMPANY_COLUMNS} FROM companies WHERE id = ?1"), [id], company_from_row).optional()?)
    }

    /// By board (the slug without case: SmartRecruiters identifiers keep theirs).
    pub fn find(&self, ats: &str, slug: &str) -> Result<Option<Company>> {
        Ok(self
            .conn
            .query_row(&format!("SELECT {COMPANY_COLUMNS} FROM companies WHERE ats = ?1 AND slug = ?2 COLLATE NOCASE"), params![ats, slug], company_from_row)
            .optional()?)
    }

    /// Add a company; fails when its board is already in the table (removed or not).
    pub fn insert(&self, c: &NewCompany, now_ms: u64) -> Result<Company> {
        if self.find(&c.ats, &c.slug)?.is_some() {
            bail!("{}:{} is already in the company list", c.ats, c.slug);
        }
        self.conn.execute(
            "INSERT INTO companies (ats, slug, name, category, region, origin, added_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![c.ats, c.slug, c.name, c.category, c.region, c.origin, now_ms],
        )?;
        let id = self.conn.last_insert_rowid();
        Ok(self.get(id)?.expect("just inserted"))
    }

    /// Insert a row unless its board is already in the table. True when inserted.
    pub fn insert_if_missing(&self, c: &NewCompany, now_ms: u64) -> Result<bool> {
        let n = self.conn.execute(
            "INSERT INTO companies (ats, slug, name, category, region, origin, added_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT DO NOTHING",
            params![c.ats, c.slug, c.name, c.category, c.region, c.origin, now_ms],
        )?;
        Ok(n > 0)
    }

    /// Pause (false) or resume (true). False when there is no such company.
    pub fn set_enabled(&self, id: i64, enabled: bool) -> Result<bool> {
        Ok(self.conn.execute("UPDATE companies SET enabled = ?2 WHERE id = ?1", params![id, enabled])? > 0)
    }

    /// Remove (kept as removed and paused, so a starter entry is never added back) or restore
    /// (back in the list and fetched). False when there is no such company.
    pub fn set_removed(&self, id: i64, removed: bool) -> Result<bool> {
        Ok(self.conn.execute("UPDATE companies SET removed = ?2, enabled = ?3 WHERE id = ?1", params![id, removed, !removed])? > 0)
    }

    /// Undo a remove: back in the list, switched on or paused as it was.
    pub fn restore(&self, id: i64, enabled: bool) -> Result<bool> {
        Ok(self.conn.execute("UPDATE companies SET removed = 0, enabled = ?2 WHERE id = ?1", params![id, enabled])? > 0)
    }

    /// Put every removed starter company back in the list.
    pub fn restore_seed(&self) -> Result<usize> {
        Ok(self.conn.execute("UPDATE companies SET removed = 0, enabled = 1 WHERE origin = 'seed' AND removed = 1", [])?)
    }

    /// Mark exactly these boards watched (the watchlist): missing ones are added as the user's.
    pub fn sync_watched(&self, boards: &[(String, String)], now_ms: u64) -> Result<()> {
        for (ats, slug) in boards {
            self.insert_if_missing(&NewCompany { ats: ats.clone(), slug: slug.clone(), name: slug.clone(), category: "other".into(), region: String::new(), origin: "user".into() }, now_ms)?;
        }
        let watched: Vec<i64> = boards.iter().filter_map(|(a, s)| self.find(a, s).ok().flatten().map(|c| c.id)).collect();
        self.conn.execute("UPDATE companies SET watched = 0 WHERE watched = 1", [])?;
        for id in watched {
            // Watching a removed company puts it back in the list (switched on).
            self.conn.execute("UPDATE companies SET watched = 1, enabled = CASE WHEN removed = 1 THEN 1 ELSE enabled END, removed = 0 WHERE id = ?1", [id])?;
        }
        Ok(())
    }
}

// ------------------------------------------------------------------ index_sources

/// One source's fetch state.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceState {
    pub source_key: String,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub last_attempt_ms: Option<u64>,
    pub last_ok_ms: Option<u64>,
    /// '200', '304', 'error', 'gone' or 'suspect'.
    pub last_status: Option<String>,
    pub last_error: Option<String>,
    pub failures: u32,
    pub not_found_runs: u32,
    pub retry_at_ms: Option<u64>,
    pub open_count: usize,
    pub list_size: usize,
}

const SOURCE_COLUMNS: &str = "source_key, etag, last_modified, last_attempt_ms, last_ok_ms, last_status, last_error, failures, not_found_runs, retry_at_ms, open_count, list_size";

fn source_from_row(r: &Row) -> rusqlite::Result<SourceState> {
    Ok(SourceState {
        source_key: r.get(0)?,
        etag: r.get(1)?,
        last_modified: r.get(2)?,
        last_attempt_ms: r.get(3)?,
        last_ok_ms: r.get(4)?,
        last_status: r.get(5)?,
        last_error: r.get(6)?,
        failures: r.get(7)?,
        not_found_runs: r.get(8)?,
        retry_at_ms: r.get(9)?,
        open_count: r.get(10)?,
        list_size: r.get(11)?,
    })
}

pub struct IndexSources<'a> {
    conn: &'a Connection,
}

impl<'a> IndexSources<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        IndexSources { conn }
    }

    pub fn get(&self, key: &str) -> Result<Option<SourceState>> {
        Ok(self.conn.query_row(&format!("SELECT {SOURCE_COLUMNS} FROM index_sources WHERE source_key = ?1"), [key], source_from_row).optional()?)
    }

    /// Every source's state by key.
    pub fn all(&self) -> Result<HashMap<String, SourceState>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {SOURCE_COLUMNS} FROM index_sources"))?;
        let rows = stmt.query_map([], source_from_row)?;
        Ok(rows.map(|r| r.map(|s| (s.source_key.clone(), s))).collect::<rusqlite::Result<_>>()?)
    }

    /// Write a source's whole state.
    pub fn put(&self, s: &SourceState) -> Result<()> {
        self.conn.execute(
            &format!(
                "INSERT INTO index_sources ({SOURCE_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                 ON CONFLICT (source_key) DO UPDATE SET etag = excluded.etag, last_modified = excluded.last_modified,
                     last_attempt_ms = excluded.last_attempt_ms, last_ok_ms = excluded.last_ok_ms, last_status = excluded.last_status,
                     last_error = excluded.last_error, failures = excluded.failures, not_found_runs = excluded.not_found_runs,
                     retry_at_ms = excluded.retry_at_ms, open_count = excluded.open_count, list_size = excluded.list_size"
            ),
            params![
                s.source_key,
                s.etag,
                s.last_modified,
                s.last_attempt_ms,
                s.last_ok_ms,
                s.last_status,
                s.last_error,
                s.failures,
                s.not_found_runs,
                s.retry_at_ms,
                s.open_count,
                s.list_size
            ],
        )?;
        Ok(())
    }
}

// ------------------------------------------------------------------ index_runs

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct IndexRun {
    pub id: i64,
    /// 'scheduled', 'manual' or 'first'.
    pub trigger: String,
    pub started_ms: u64,
    pub finished_ms: Option<u64>,
    /// 'running', 'ok', 'partial', 'cancelled' or 'failed'.
    pub status: String,
    pub boards: usize,
    pub requests: usize,
    pub not_modified: usize,
    pub new_count: usize,
    pub closed_count: usize,
    /// Source key -> error message.
    pub errors: Value,
}

const RUN_COLUMNS: &str = "id, trigger, started_ms, finished_ms, status, boards, requests, not_modified, new_count, closed_count, errors_json";

fn run_from_row(r: &Row) -> rusqlite::Result<IndexRun> {
    Ok(IndexRun {
        id: r.get(0)?,
        trigger: r.get(1)?,
        started_ms: r.get(2)?,
        finished_ms: r.get(3)?,
        status: r.get(4)?,
        boards: r.get(5)?,
        requests: r.get(6)?,
        not_modified: r.get(7)?,
        new_count: r.get(8)?,
        closed_count: r.get(9)?,
        errors: json_col(r, 10)?,
    })
}

pub struct IndexRuns<'a> {
    conn: &'a Connection,
}

impl<'a> IndexRuns<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        IndexRuns { conn }
    }

    /// Record a run's start; returns its id.
    pub fn start(&self, trigger: &str, started_ms: u64) -> Result<i64> {
        self.conn.execute("INSERT INTO index_runs (trigger, started_ms, status) VALUES (?1, ?2, 'running')", params![trigger, started_ms])?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Record how a run ended.
    pub fn finish(&self, run: &IndexRun) -> Result<()> {
        let n = self.conn.execute(
            "UPDATE index_runs SET finished_ms = ?2, status = ?3, boards = ?4, requests = ?5, not_modified = ?6, new_count = ?7, closed_count = ?8, errors_json = ?9 WHERE id = ?1",
            params![run.id, run.finished_ms, run.status, run.boards, run.requests, run.not_modified, run.new_count, run.closed_count, to_json(&run.errors)?],
        )?;
        if n == 0 {
            bail!("no index run {}", run.id);
        }
        Ok(())
    }

    /// The latest run, if any.
    pub fn last(&self) -> Result<Option<IndexRun>> {
        Ok(self.conn.query_row(&format!("SELECT {RUN_COLUMNS} FROM index_runs ORDER BY id DESC LIMIT 1"), [], run_from_row).optional()?)
    }

    /// The latest run that stored anything ('ok' or 'partial').
    pub fn last_ok(&self) -> Result<Option<IndexRun>> {
        Ok(self.conn.query_row(&format!("SELECT {RUN_COLUMNS} FROM index_runs WHERE status IN ('ok', 'partial') ORDER BY id DESC LIMIT 1"), [], run_from_row).optional()?)
    }

    /// Failed runs since the last run that did not fail (the refresh's backoff).
    pub fn failures_in_a_row(&self) -> Result<u32> {
        Ok(self.conn.query_row(
            "SELECT count(*) FROM index_runs WHERE status = 'failed' AND id > COALESCE((SELECT max(id) FROM index_runs WHERE status NOT IN ('failed', 'running')), 0)",
            [],
            |r| r.get(0),
        )?)
    }

    /// The latest runs, newest first.
    pub fn recent(&self, limit: usize) -> Result<Vec<IndexRun>> {
        let mut st = self.conn.prepare(&format!("SELECT {RUN_COLUMNS} FROM index_runs ORDER BY id DESC LIMIT ?1"))?;
        let rows = st.query_map([limit as i64], run_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// A run left 'running' by a crash or a restart is marked failed.
    pub fn close_stale(&self, now_ms: u64) -> Result<usize> {
        Ok(self.conn.execute("UPDATE index_runs SET status = 'failed', finished_ms = ?1 WHERE status = 'running'", [now_ms])?)
    }
}
