//! Applications and their event history (was `data/tracker.json`).

use super::{atomically, json_col, path_text, snapshot, to_json};
use crate::tracker::{Application, Event, Status, MAX_EVENTS};
use anyhow::{bail, Result};
use rusqlite::types::Type;
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::HashMap;
use std::path::PathBuf;
use std::str::FromStr;

const COLUMNS: &str =
    "id, job, slug, status, notes, created_ms, updated_ms, builds, downloads, last_download_ms, jd_file, pdf, tex, report_json, company, company_by, company_ai, role, role_by, role_ai";

pub struct Applications<'a> {
    conn: &'a Connection,
}

/// An application row without its events (they are loaded separately).
fn from_row(r: &Row) -> rusqlite::Result<Application> {
    let status: String = r.get(3)?;
    let status = Status::from_str(&status).map_err(|e| rusqlite::Error::FromSqlConversionFailure(3, Type::Text, e.into()))?;
    Ok(Application {
        id: r.get(0)?,
        job: r.get(1)?,
        slug: r.get(2)?,
        status,
        notes: r.get(4)?,
        created_ms: r.get(5)?,
        updated_ms: r.get(6)?,
        builds: r.get(7)?,
        downloads: r.get(8)?,
        last_download_ms: r.get(9)?,
        jd_file: PathBuf::from(r.get::<_, String>(10)?),
        pdf: PathBuf::from(r.get::<_, String>(11)?),
        tex: PathBuf::from(r.get::<_, String>(12)?),
        report: json_col(r, 13)?,
        events: vec![],
        company: r.get(14)?,
        company_by: r.get(15)?,
        company_ai: r.get::<_, i64>(16)? != 0,
        role: r.get(17)?,
        role_by: r.get(18)?,
        role_ai: r.get::<_, i64>(19)? != 0,
    })
}

fn event_from_row(r: &Row) -> rusqlite::Result<Event> {
    Ok(Event { at_ms: r.get(0)?, kind: r.get(1)?, detail: r.get(2)? })
}

/// The first ("built") event plus the most recent ones, `MAX_EVENTS` in all (the tracker's rule).
fn capped(events: &[Event]) -> impl Iterator<Item = &Event> {
    let keep_recent = events.len().saturating_sub(1).min(MAX_EVENTS - 1);
    events.first().into_iter().chain(&events[events.len() - keep_recent..])
}

impl<'a> Applications<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        Applications { conn }
    }

    /// Insert or fully replace an application, events included (capped like `push_event`).
    pub fn upsert(&self, a: &Application) -> Result<()> {
        let report = to_json(&a.report)?;
        let (jd, pdf, tex) = (path_text(&a.jd_file)?, path_text(&a.pdf)?, path_text(&a.tex)?);
        atomically(self.conn, || {
            self.conn.execute(
                &format!(
                    "INSERT INTO applications ({COLUMNS}, match_pct)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)
                     ON CONFLICT (id) DO UPDATE SET
                         job = excluded.job, slug = excluded.slug, status = excluded.status, notes = excluded.notes,
                         created_ms = excluded.created_ms, updated_ms = excluded.updated_ms, builds = excluded.builds,
                         downloads = excluded.downloads, last_download_ms = excluded.last_download_ms,
                         jd_file = excluded.jd_file, pdf = excluded.pdf, tex = excluded.tex,
                         report_json = excluded.report_json, company = excluded.company, company_by = excluded.company_by,
                         company_ai = excluded.company_ai, role = excluded.role, role_by = excluded.role_by,
                         role_ai = excluded.role_ai, match_pct = excluded.match_pct"
                ),
                params![
                    a.id,
                    a.job,
                    a.slug,
                    a.status.as_str(),
                    a.notes,
                    a.created_ms,
                    a.updated_ms,
                    a.builds,
                    a.downloads,
                    a.last_download_ms,
                    jd,
                    pdf,
                    tex,
                    report,
                    a.company,
                    a.company_by,
                    a.company_ai as i64,
                    a.role,
                    a.role_by,
                    a.role_ai as i64,
                    a.report.match_pct
                ],
            )?;
            self.conn.execute("DELETE FROM application_events WHERE app_id = ?1", [&a.id])?;
            let mut ins = self.conn.prepare_cached(
                "INSERT INTO application_events (app_id, seq, at_ms, kind, detail) VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;
            for (seq, e) in (1i64..).zip(capped(&a.events)) {
                ins.execute(params![a.id, seq, e.at_ms, e.kind, e.detail])?;
            }
            Ok(())
        })
    }

    pub fn get(&self, id: &str) -> Result<Option<Application>> {
        snapshot(self.conn, || {
            let app = self
                .conn
                .query_row(&format!("SELECT {COLUMNS} FROM applications WHERE id = ?1"), [id], from_row)
                .optional()?;
            let Some(mut app) = app else { return Ok(None) };
            let mut stmt =
                self.conn.prepare_cached("SELECT at_ms, kind, detail FROM application_events WHERE app_id = ?1 ORDER BY seq")?;
            app.events = stmt.query_map([id], event_from_row)?.collect::<rusqlite::Result<_>>()?;
            Ok(Some(app))
        })
    }

    /// Every application, most recently updated first (the tracker's order).
    pub fn list(&self) -> Result<Vec<Application>> {
        snapshot(self.conn, || {
            let mut events: HashMap<String, Vec<Event>> = HashMap::new();
            let mut stmt = self.conn.prepare("SELECT app_id, at_ms, kind, detail FROM application_events ORDER BY app_id, seq")?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, Event { at_ms: r.get(1)?, kind: r.get(2)?, detail: r.get(3)? })))?;
            for row in rows {
                let (app_id, e) = row?;
                events.entry(app_id).or_default().push(e);
            }
            let mut stmt =
                self.conn.prepare(&format!("SELECT {COLUMNS} FROM applications ORDER BY updated_ms DESC, created_ms DESC, id"))?;
            let apps = stmt.query_map([], from_row)?;
            apps.map(|a| {
                let mut a = a?;
                a.events = events.remove(&a.id).unwrap_or_default();
                Ok(a)
            })
            .collect()
        })
    }

    pub fn count(&self) -> Result<usize> {
        Ok(self.conn.query_row("SELECT count(*) FROM applications", [], |r| r.get(0))?)
    }

    /// Delete an application (its events and chat thread go with it). False when there was none.
    pub fn delete(&self, id: &str) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM applications WHERE id = ?1", [id])? > 0)
    }

    /// Append an event, keeping the first ("built") one and the most recent, `MAX_EVENTS` in all.
    pub fn push_event(&self, id: &str, e: &Event) -> Result<()> {
        atomically(self.conn, || {
            let exists: bool = self.conn.query_row("SELECT EXISTS (SELECT 1 FROM applications WHERE id = ?1)", [id], |r| r.get(0))?;
            if !exists {
                bail!("no application {id:?}");
            }
            self.conn.execute(
                "INSERT INTO application_events (app_id, seq, at_ms, kind, detail)
                 SELECT ?1, COALESCE(MAX(seq), 0) + 1, ?2, ?3, ?4 FROM application_events WHERE app_id = ?1",
                params![id, e.at_ms, e.kind, e.detail],
            )?;
            let n: usize = self.conn.query_row("SELECT count(*) FROM application_events WHERE app_id = ?1", [id], |r| r.get(0))?;
            if n > MAX_EVENTS {
                self.conn.execute(
                    "DELETE FROM application_events WHERE app_id = ?1 AND seq IN (
                         SELECT seq FROM application_events WHERE app_id = ?1 ORDER BY seq LIMIT ?2 OFFSET 1)",
                    params![id, n - MAX_EVENTS],
                )?;
            }
            Ok(())
        })
    }
}
