//! The job shortlist (was `data/job_search.json`) and, for the matching and learning phases,
//! jobs, scored matches, feedback events and search runs.

use super::{atomically, enum_col, enum_name, json_col, to_json};
use crate::jobsearch::Listing;
use crate::tracker::now_ms;
use anyhow::{bail, Result};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;

// ------------------------------------------------------------------ shortlist

pub struct Shortlist<'a> {
    conn: &'a Connection,
}

impl<'a> Shortlist<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        Shortlist { conn }
    }

    /// Add a listing. False (and nothing changes) when its id is already shortlisted.
    pub fn add(&self, l: &Listing) -> Result<bool> {
        let n = self.conn.execute(
            "INSERT INTO job_shortlist (id, url, listing_json, added_ms) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (id) DO NOTHING",
            params![l.id, l.url, to_json(l)?, now_ms()],
        )?;
        Ok(n > 0)
    }

    /// False when it wasn't shortlisted.
    pub fn remove(&self, id: &str) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM job_shortlist WHERE id = ?1", [id])? > 0)
    }

    /// Most recently added first.
    pub fn list(&self) -> Result<Vec<Listing>> {
        let mut stmt = self.conn.prepare("SELECT listing_json FROM job_shortlist ORDER BY seq DESC")?;
        let rows = stmt.query_map([], |r| json_col(r, 0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn count(&self) -> Result<usize> {
        Ok(self.conn.query_row("SELECT count(*) FROM job_shortlist", [], |r| r.get(0))?)
    }

    pub fn contains(&self, id: &str) -> Result<bool> {
        Ok(self.conn.query_row("SELECT EXISTS (SELECT 1 FROM job_shortlist WHERE id = ?1)", [id], |r| r.get(0))?)
    }
}

// ------------------------------------------------------------------ jobs and matching

/// A job posting seen by a search. One row per URL; `dedup_key` (normalised company, title and
/// location) catches the same role posted under different URLs.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct JobRecord {
    pub id: String,
    pub url: String,
    pub title: String,
    pub company: String,
    pub location: String,
    pub remote: bool,
    pub source: String,
    pub posted: Option<String>,
    pub description: String,
    pub tags: Vec<String>,
    pub dedup_key: String,
    pub first_seen_ms: u64,
    pub last_seen_ms: u64,
}

impl JobRecord {
    /// The row for a listing seen at `now_ms` (first and last seen then).
    pub fn from_listing(l: &Listing, now_ms: u64) -> JobRecord {
        JobRecord {
            id: l.id.clone(),
            url: l.url.clone(),
            title: l.title.clone(),
            company: l.company.clone(),
            location: l.location.clone(),
            remote: l.remote,
            source: l.source.clone(),
            posted: l.posted.clone(),
            description: l.description.clone(),
            tags: l.tags.clone(),
            dedup_key: crate::jobsearch::dedup_key(&l.company, &l.title, &l.location),
            first_seen_ms: now_ms,
            last_seen_ms: now_ms,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SearchRun {
    pub id: i64,
    pub query: Value,
    pub started_ms: u64,
    pub finished_ms: Option<u64>,
    pub result_count: usize,
    pub errors: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NewMatch {
    pub job_id: String,
    pub search_run_id: Option<i64>,
    pub score: f64,
    /// Feature name -> value, kept so a learned ranker can be trained and every score explained.
    pub features: Value,
    pub explanation: Value,
    pub scored_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct JobMatch {
    pub id: i64,
    pub job_id: String,
    pub search_run_id: Option<i64>,
    pub score: f64,
    pub features: Value,
    pub explanation: Value,
    pub scored_ms: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeedbackKind {
    Save,
    Dismiss,
    Build,
    Apply,
    Interview,
    Offer,
    Reject,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NewFeedback {
    pub job_id: Option<String>,
    pub app_id: Option<String>,
    pub kind: FeedbackKind,
    /// The job's features when the feedback was given.
    pub features: Value,
    pub at_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FeedbackEvent {
    pub id: i64,
    /// None once the job itself was deleted (the feedback is kept as training data).
    pub job_id: Option<String>,
    pub app_id: Option<String>,
    pub kind: FeedbackKind,
    pub features: Value,
    pub at_ms: u64,
}

const JOB_COLUMNS: &str =
    "id, url, title, company, location, remote, source, posted, description, tags_json, dedup_key, first_seen_ms, last_seen_ms";
pub(super) const MATCH_COLUMNS: &str = "id, job_id, search_run_id, score, features_json, explanation_json, scored_ms";

const FEEDBACK_COLUMNS: &str = "id, job_id, app_id, kind, features_json, at_ms";

fn feedback_from_row(r: &Row) -> rusqlite::Result<FeedbackEvent> {
    Ok(FeedbackEvent {
        id: r.get(0)?,
        job_id: r.get(1)?,
        app_id: r.get(2)?,
        kind: enum_col(r, 3)?,
        features: json_col(r, 4)?,
        at_ms: r.get(5)?,
    })
}

fn job_from_row(r: &Row) -> rusqlite::Result<JobRecord> {
    Ok(JobRecord {
        id: r.get(0)?,
        url: r.get(1)?,
        title: r.get(2)?,
        company: r.get(3)?,
        location: r.get(4)?,
        remote: r.get(5)?,
        source: r.get(6)?,
        posted: r.get(7)?,
        description: r.get(8)?,
        tags: json_col(r, 9)?,
        dedup_key: r.get(10)?,
        first_seen_ms: r.get(11)?,
        last_seen_ms: r.get(12)?,
    })
}

pub(super) fn match_from_row(r: &Row) -> rusqlite::Result<JobMatch> {
    Ok(JobMatch {
        id: r.get(0)?,
        job_id: r.get(1)?,
        search_run_id: r.get(2)?,
        score: r.get(3)?,
        features: json_col(r, 4)?,
        explanation: json_col(r, 5)?,
        scored_ms: r.get(6)?,
    })
}

fn run_from_row(r: &Row) -> rusqlite::Result<SearchRun> {
    Ok(SearchRun {
        id: r.get(0)?,
        query: json_col(r, 1)?,
        started_ms: r.get(2)?,
        finished_ms: r.get(3)?,
        result_count: r.get(4)?,
        errors: json_col(r, 5)?,
    })
}

pub struct Jobs<'a> {
    conn: &'a Connection,
}

impl<'a> Jobs<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        Jobs { conn }
    }

    /// Insert a job, or refresh one seen before (its first_seen_ms is kept). Returns true when new.
    /// Fails when another job already has this URL.
    pub fn upsert(&self, j: &JobRecord) -> Result<bool> {
        atomically(self.conn, || {
            let existed: bool = self.conn.query_row("SELECT EXISTS (SELECT 1 FROM jobs WHERE id = ?1)", [&j.id], |r| r.get(0))?;
            self.conn.execute(
                &format!(
                    "INSERT INTO jobs ({JOB_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
                     ON CONFLICT (id) DO UPDATE SET
                         url = excluded.url, title = excluded.title, company = excluded.company, location = excluded.location,
                         remote = excluded.remote, source = excluded.source, posted = excluded.posted,
                         description = excluded.description, tags_json = excluded.tags_json, dedup_key = excluded.dedup_key,
                         last_seen_ms = MAX(jobs.last_seen_ms, excluded.last_seen_ms)"
                ),
                params![
                    j.id,
                    j.url,
                    j.title,
                    j.company,
                    j.location,
                    j.remote,
                    j.source,
                    j.posted,
                    j.description,
                    to_json(&j.tags)?,
                    j.dedup_key,
                    j.first_seen_ms,
                    j.last_seen_ms
                ],
            )?;
            Ok(!existed)
        })
    }

    pub fn get(&self, id: &str) -> Result<Option<JobRecord>> {
        Ok(self.conn.query_row(&format!("SELECT {JOB_COLUMNS} FROM jobs WHERE id = ?1"), [id], job_from_row).optional()?)
    }

    /// Most recently seen first.
    pub fn list(&self) -> Result<Vec<JobRecord>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {JOB_COLUMNS} FROM jobs ORDER BY last_seen_ms DESC, id"))?;
        let rows = stmt.query_map([], job_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The jobs a search run scored, best score first (one row per job: its best match in that run).
    pub fn for_run(&self, run_id: i64) -> Result<Vec<JobRecord>> {
        let cols = JOB_COLUMNS.split(", ").map(|c| format!("j.{c}")).collect::<Vec<_>>().join(", ");
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {cols} FROM jobs j JOIN job_matches m ON m.job_id = j.id
             WHERE m.search_run_id = ?1 GROUP BY j.id ORDER BY MAX(m.score) DESC, j.id"
        ))?;
        let rows = stmt.query_map([run_id], job_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The most recently seen job with this dedup key.
    pub fn find_by_dedup_key(&self, key: &str) -> Result<Option<JobRecord>> {
        Ok(self
            .conn
            .query_row(
                &format!("SELECT {JOB_COLUMNS} FROM jobs WHERE dedup_key = ?1 ORDER BY last_seen_ms DESC LIMIT 1"),
                [key],
                job_from_row,
            )
            .optional()?)
    }

    /// Delete a job and its matches; its feedback is kept, unlinked. False when there was none.
    pub fn delete(&self, id: &str) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM jobs WHERE id = ?1", [id])? > 0)
    }

    // ------------------------------------------------------------- search runs

    /// Record the start of a search; returns its id.
    pub fn start_run(&self, query: &Value, started_ms: u64) -> Result<i64> {
        self.conn.execute("INSERT INTO search_runs (query_json, started_ms) VALUES (?1, ?2)", params![to_json(query)?, started_ms])?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn finish_run(&self, id: i64, finished_ms: u64, result_count: usize, errors: &[String]) -> Result<()> {
        let n = self.conn.execute(
            "UPDATE search_runs SET finished_ms = ?2, result_count = ?3, errors_json = ?4 WHERE id = ?1",
            params![id, finished_ms, result_count, to_json(errors)?],
        )?;
        if n == 0 {
            bail!("no search run {id}");
        }
        Ok(())
    }

    /// The `limit` most recent runs, newest first.
    pub fn runs(&self, limit: usize) -> Result<Vec<SearchRun>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, query_json, started_ms, finished_ms, result_count, errors_json FROM search_runs
             ORDER BY started_ms DESC, id DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map([limit], run_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    // ------------------------------------------------------------- matches

    /// Record a score for a job; returns the match id. Fails when the job doesn't exist.
    pub fn record_match(&self, m: &NewMatch) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO job_matches (job_id, search_run_id, score, features_json, explanation_json, scored_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![m.job_id, m.search_run_id, m.score, to_json(&m.features)?, to_json(&m.explanation)?, m.scored_ms],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// A job's matches, newest first.
    pub fn matches_for(&self, job_id: &str) -> Result<Vec<JobMatch>> {
        let mut stmt =
            self.conn.prepare(&format!("SELECT {MATCH_COLUMNS} FROM job_matches WHERE job_id = ?1 ORDER BY scored_ms DESC, id DESC"))?;
        let rows = stmt.query_map([job_id], match_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn latest_match(&self, job_id: &str) -> Result<Option<JobMatch>> {
        Ok(self
            .conn
            .query_row(
                &format!("SELECT {MATCH_COLUMNS} FROM job_matches WHERE job_id = ?1 ORDER BY scored_ms DESC, id DESC LIMIT 1"),
                [job_id],
                match_from_row,
            )
            .optional()?)
    }

    // ------------------------------------------------------------- feedback

    /// Record feedback; returns its id.
    pub fn record_feedback(&self, f: &NewFeedback) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO feedback_events (job_id, app_id, kind, features_json, at_ms) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![f.job_id, f.app_id, enum_name(&f.kind)?, to_json(&f.features)?, f.at_ms],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// The event recorded for this job and kind or, when there is no job, for this application
    /// and kind (the identity that makes feedback idempotent).
    pub fn find_feedback(&self, job_id: Option<&str>, app_id: Option<&str>, kind: FeedbackKind) -> Result<Option<FeedbackEvent>> {
        let kind = enum_name(&kind)?;
        let row = match (job_id, app_id) {
            (Some(j), _) => self
                .conn
                .query_row(&format!("SELECT {FEEDBACK_COLUMNS} FROM feedback_events WHERE job_id = ?1 AND kind = ?2 ORDER BY id LIMIT 1"), params![j, kind], feedback_from_row)
                .optional()?,
            (None, Some(a)) => self
                .conn
                .query_row(
                    &format!("SELECT {FEEDBACK_COLUMNS} FROM feedback_events WHERE job_id IS NULL AND app_id = ?1 AND kind = ?2 ORDER BY id LIMIT 1"),
                    params![a, kind],
                    feedback_from_row,
                )
                .optional()?,
            (None, None) => None,
        };
        Ok(row)
    }

    pub fn feedback_by_id(&self, id: i64) -> Result<Option<FeedbackEvent>> {
        Ok(self.conn.query_row(&format!("SELECT {FEEDBACK_COLUMNS} FROM feedback_events WHERE id = ?1"), [id], feedback_from_row).optional()?)
    }

    /// False when there was no such event.
    pub fn delete_feedback(&self, id: i64) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM feedback_events WHERE id = ?1", [id])? > 0)
    }

    /// Delete a job's events of one kind; returns how many went.
    pub fn delete_feedback_for(&self, job_id: &str, kind: FeedbackKind) -> Result<usize> {
        Ok(self.conn.execute("DELETE FROM feedback_events WHERE job_id = ?1 AND kind = ?2", params![job_id, enum_name(&kind)?])?)
    }

    /// All feedback, oldest first.
    pub fn feedback(&self) -> Result<Vec<FeedbackEvent>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {FEEDBACK_COLUMNS} FROM feedback_events ORDER BY at_ms, id"))?;
        let rows = stmt.query_map([], feedback_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}
