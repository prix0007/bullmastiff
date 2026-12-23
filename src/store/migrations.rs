//! Numbered schema migrations (`migrations/V<n>__<name>.sql`), embedded at compile time.
//!
//! Each migration runs in its own `BEGIN IMMEDIATE` transaction together with its row in
//! `schema_migrations`, so a failure leaves no partial schema and two processes opening the same
//! database never apply one twice.

use crate::tracker::now_ms;
use anyhow::{bail, Context, Result};
use rusqlite::{Connection, TransactionBehavior};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug)]
pub struct Migration {
    pub version: u32,
    pub name: &'static str,
    pub sql: &'static str,
}

/// Every migration, in order. A new one is a new file plus a line here (a test checks both agree).
pub const MIGRATIONS: &[Migration] = &[
    Migration { version: 1, name: "init", sql: include_str!("../../migrations/V1__init.sql") },
    Migration { version: 2, name: "rerank", sql: include_str!("../../migrations/V2__rerank.sql") },
    Migration { version: 3, name: "learning", sql: include_str!("../../migrations/V3__learning.sql") },
    Migration { version: 4, name: "scheduler", sql: include_str!("../../migrations/V4__scheduler.sql") },
    Migration { version: 5, name: "generated_documents", sql: include_str!("../../migrations/V5__generated_documents.sql") },
    Migration { version: 6, name: "generated_documents_edited", sql: include_str!("../../migrations/V6__generated_documents_edited.sql") },
    Migration { version: 7, name: "audit_log", sql: include_str!("../../migrations/V7__audit_log.sql") },
    Migration { version: 8, name: "auto_apply", sql: include_str!("../../migrations/V8__auto_apply.sql") },
    Migration { version: 9, name: "audit_web", sql: include_str!("../../migrations/V9__audit_web.sql") },
    Migration { version: 10, name: "contacts_company", sql: include_str!("../../migrations/V10__contacts_company.sql") },
    Migration { version: 11, name: "audit_auto", sql: include_str!("../../migrations/V11__audit_auto.sql") },
    Migration { version: 12, name: "assistant_threads", sql: include_str!("../../migrations/V12__assistant_threads.sql") },
    Migration { version: 13, name: "job_index", sql: include_str!("../../migrations/V13__job_index.sql") },
    Migration { version: 14, name: "apply_generic", sql: include_str!("../../migrations/V14__apply_generic.sql") },
    Migration { version: 15, name: "job_index_search", sql: include_str!("../../migrations/V15__job_index_search.sql") },
    Migration { version: 16, name: "app_mail", sql: include_str!("../../migrations/V16__app_mail.sql") },
    Migration { version: 17, name: "app_mail_ai", sql: include_str!("../../migrations/V17__app_mail_ai.sql") },
    Migration { version: 18, name: "mission_company", sql: include_str!("../../migrations/V18__mission_company.sql") },
    Migration { version: 19, name: "app_mail_ask", sql: include_str!("../../migrations/V19__app_mail_ask.sql") },
    Migration { version: 20, name: "ai_usage", sql: include_str!("../../migrations/V20__ai_usage.sql") },
    Migration { version: 21, name: "notifications_ai_limit", sql: include_str!("../../migrations/V21__notifications_ai_limit.sql") },
    Migration { version: 22, name: "mail_agent", sql: include_str!("../../migrations/V22__mail_agent.sql") },
    Migration { version: 23, name: "mission_role", sql: include_str!("../../migrations/V23__mission_role.sql") },
    Migration { version: 24, name: "app_mail_dates", sql: include_str!("../../migrations/V24__app_mail_dates.sql") },
];

/// Apply the migrations in `list` that the database hasn't recorded yet. Returns the versions applied.
///
/// Refuses a list that isn't numbered 1, 2, 3 ... and a database that has recorded a version this
/// list doesn't know (it was written by a newer build).
///
/// An up-to-date database is only read (no write lock). Otherwise foreign keys are off while
/// migrations run (SQLite ignores the pragma inside a transaction, and a table rebuild would
/// otherwise cascade-delete child rows); instead each migration must not add foreign key
/// violations (counted per child and parent table with `PRAGMA foreign_key_check`) before it
/// commits. The connection's setting is restored afterwards.
pub fn apply(conn: &mut Connection, list: &[Migration]) -> Result<Vec<u32>> {
    for (i, m) in list.iter().enumerate() {
        let expected = u32::try_from(i + 1).context("too many migrations")?;
        if m.version != expected {
            bail!("migrations must be numbered 1, 2, 3 ... in order; found V{} at position {}", m.version, i + 1);
        }
    }
    let recorded = recorded(conn)?;
    check_recorded(&recorded, list)?;
    if list.iter().all(|m| recorded.contains_key(&m.version)) {
        return Ok(vec![]);
    }
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
             version    INTEGER PRIMARY KEY,
             name       TEXT NOT NULL,
             applied_ms INTEGER NOT NULL
         )",
    )?;
    let fk_was_on: bool = conn.query_row("PRAGMA foreign_keys", [], |r| r.get(0))?;
    conn.pragma_update(None, "foreign_keys", false)?;
    let result = apply_pending(conn, list);
    let restored = if fk_was_on { conn.pragma_update(None, "foreign_keys", true) } else { Ok(()) };
    let applied = result?;
    restored?;
    Ok(applied)
}

/// Recorded migrations (version -> name); empty when the table doesn't exist yet.
fn recorded(conn: &Connection) -> Result<BTreeMap<u32, String>> {
    let exists: bool =
        conn.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations')", [], |r| r.get(0))?;
    if !exists {
        return Ok(BTreeMap::new());
    }
    let mut stmt = conn.prepare("SELECT version, name FROM schema_migrations")?;
    let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The database must not hold versions this list doesn't know, nor know a version by another name.
fn check_recorded(recorded: &BTreeMap<u32, String>, list: &[Migration]) -> Result<()> {
    let newest_known = list.last().map_or(0, |m| m.version);
    if let Some((&v, _)) = recorded.iter().next_back().filter(|(&v, _)| v > newest_known) {
        bail!("the database is at schema version {v}, newer than this build supports ({newest_known}); update the app");
    }
    for m in list {
        if let Some(name) = recorded.get(&m.version).filter(|n| n.as_str() != m.name) {
            bail!("schema version {} is recorded as {name:?} but this build calls it {:?}", m.version, m.name);
        }
    }
    Ok(())
}

fn apply_pending(conn: &mut Connection, list: &[Migration]) -> Result<Vec<u32>> {
    let mut applied = vec![];
    for m in list {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // Re-checked under the write lock: another process may have migrated meanwhile.
        let recorded = recorded(&tx)?;
        check_recorded(&recorded, list)?;
        if recorded.contains_key(&m.version) {
            continue;
        }
        let before = foreign_key_violations(&tx)?;
        tx.execute_batch(m.sql).with_context(|| format!("migration V{}__{} failed", m.version, m.name))?;
        let added: Vec<String> = foreign_key_violations(&tx)?
            .into_iter()
            .filter_map(|((table, parent), n)| {
                let was = before.get(&(table.clone(), parent.clone())).copied().unwrap_or(0);
                (n > was).then(|| format!("{table} -> {parent}: {} new", n - was))
            })
            .collect();
        if !added.is_empty() {
            bail!("migration V{}__{} leaves foreign key violations: {}", m.version, m.name, added.join(", "));
        }
        tx.execute(
            "INSERT INTO schema_migrations (version, name, applied_ms) VALUES (?1, ?2, ?3)",
            rusqlite::params![m.version, m.name, now_ms()],
        )?;
        tx.commit().with_context(|| format!("committing migration V{}__{}", m.version, m.name))?;
        applied.push(m.version);
    }
    Ok(applied)
}

/// How many rows break a foreign key, per (child table, parent table). Counted rather than listed
/// by rowid, so a table rebuild that renumbers rows doesn't make old damage look new, and rows
/// without a rowid (WITHOUT ROWID tables) are each counted.
fn foreign_key_violations(conn: &Connection) -> Result<BTreeMap<(String, String), usize>> {
    let mut stmt = conn.prepare("PRAGMA foreign_key_check")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(2)?)))?;
    let mut counts = BTreeMap::new();
    for row in rows {
        *counts.entry(row?).or_insert(0) += 1;
    }
    Ok(counts)
}
