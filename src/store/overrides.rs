//! Per-resume overrides (was `data/overrides/<slug>.json`) and profile backup metadata
//! (the backup files in `data/profile.backups/` stay on disk).

use super::{atomically, json_col, to_json};
use crate::overrides::{key, Overrides, Reindex};
use crate::tracker::now_ms;
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub struct OverridesRepo<'a> {
    conn: &'a Connection,
}

impl<'a> OverridesRepo<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        OverridesRepo { conn }
    }

    /// A job's overrides (empty when it has none). Errors for a job name with no letters or digits.
    pub fn get(&self, job: &str) -> Result<Overrides> {
        let raw: Option<String> =
            self.conn.query_row("SELECT data_json FROM overrides WHERE job_slug = ?1", [key(job)?], |r| r.get(0)).optional()?;
        Ok(raw.map(|s| serde_json::from_str(&s)).transpose()?.unwrap_or_default())
    }

    /// Save a job's overrides; empty overrides are deleted (as the file version does).
    pub fn put(&self, job: &str, o: &Overrides) -> Result<()> {
        let slug = key(job)?;
        if o.is_empty() {
            self.conn.execute("DELETE FROM overrides WHERE job_slug = ?1", [slug])?;
            return Ok(());
        }
        self.conn.execute(
            "INSERT INTO overrides (job_slug, data_json, updated_ms) VALUES (?1, ?2, ?3)
             ON CONFLICT (job_slug) DO UPDATE SET data_json = excluded.data_json, updated_ms = excluded.updated_ms",
            params![slug, to_json(o)?, now_ms()],
        )?;
        Ok(())
    }

    /// False when the job had no overrides.
    pub fn delete(&self, job: &str) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM overrides WHERE job_slug = ?1", [key(job)?])? > 0)
    }

    /// Re-map every job's overrides after a profile edit shifted bullet ids, all in one transaction.
    pub fn reindex_all(&self, r: &Reindex) -> Result<()> {
        atomically(self.conn, || {
            for (slug, mut o) in self.all()? {
                o.reindex(r);
                self.put(&slug, &o)?;
            }
            Ok(())
        })
    }

    /// Every job's overrides as (slug, overrides), by slug.
    pub fn all(&self) -> Result<Vec<(String, Overrides)>> {
        let mut stmt = self.conn.prepare("SELECT job_slug, data_json FROM overrides ORDER BY job_slug")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, json_col(r, 1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

/// A profile.toml backup and the override files its edit changed (filename -> previous content,
/// or null for a file the edit created), so Undo can restore both.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ProfileBackup {
    /// Backup file name inside `data/profile.backups/`.
    pub name: String,
    pub created_ms: u64,
    pub overrides_snapshot: Value,
}

fn backup_from_row(r: &Row) -> rusqlite::Result<ProfileBackup> {
    Ok(ProfileBackup { name: r.get(0)?, created_ms: r.get(1)?, overrides_snapshot: json_col(r, 2)? })
}

pub struct ProfileBackups<'a> {
    conn: &'a Connection,
}

impl<'a> ProfileBackups<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        ProfileBackups { conn }
    }

    /// Record (or replace) a backup's metadata.
    pub fn record(&self, b: &ProfileBackup) -> Result<()> {
        self.conn.execute(
            "INSERT INTO profile_backups (name, created_ms, overrides_snapshot_json) VALUES (?1, ?2, ?3)
             ON CONFLICT (name) DO UPDATE SET created_ms = excluded.created_ms, overrides_snapshot_json = excluded.overrides_snapshot_json",
            params![b.name, b.created_ms, to_json(&b.overrides_snapshot)?],
        )?;
        Ok(())
    }

    pub fn get(&self, name: &str) -> Result<Option<ProfileBackup>> {
        Ok(self
            .conn
            .query_row("SELECT name, created_ms, overrides_snapshot_json FROM profile_backups WHERE name = ?1", [name], backup_from_row)
            .optional()?)
    }

    pub fn latest(&self) -> Result<Option<ProfileBackup>> {
        Ok(self
            .conn
            .query_row(
                "SELECT name, created_ms, overrides_snapshot_json FROM profile_backups ORDER BY created_ms DESC, name DESC LIMIT 1",
                [],
                backup_from_row,
            )
            .optional()?)
    }

    /// Newest first.
    pub fn list(&self) -> Result<Vec<ProfileBackup>> {
        let mut stmt =
            self.conn.prepare("SELECT name, created_ms, overrides_snapshot_json FROM profile_backups ORDER BY created_ms DESC, name DESC")?;
        let rows = stmt.query_map([], backup_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn delete(&self, name: &str) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM profile_backups WHERE name = ?1", [name])? > 0)
    }
}
