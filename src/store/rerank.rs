//! The optional rerank's per-listing judgment cache (D20) and its daily call counter.
//!
//! Judgments live in the `rerank_cache` table (`picks` holds one judgment's JSON) under the key
//! `"j2:" + profile_version + ":" + listing_key` ([`crate::matching::rerank::judgment_key`]).
//! Rows from the whole-set cache before D20 ("rerank-v1") are never read as judgments: their keys
//! have no "j2:" prefix and their JSON is not a judgment. They age out under the row cap.

use crate::ai::RerankJudgment;
use crate::tracker::now_ms;
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};

/// Cached judgments kept at most (oldest dropped first). Each row is one listing's grade and
/// reason (under 400 bytes for a 200-character ASCII reason).
pub const MAX_CACHED: usize = 5_000;

pub struct RerankRepo<'a> {
    conn: &'a Connection,
}

impl<'a> RerankRepo<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        RerankRepo { conn }
    }

    /// The cached judgment for `key`, if any (an unreadable row, such as an old whole-set answer,
    /// reads as a miss). The caller guards its reason again before use.
    pub fn judgment(&self, key: &str) -> Result<Option<RerankJudgment>> {
        let raw: Option<String> = self.conn.query_row("SELECT picks FROM rerank_cache WHERE key = ?1", [key], |r| r.get(0)).optional()?;
        Ok(raw.and_then(|s| serde_json::from_str(&s).ok()))
    }

    /// Cache guarded judgments (key, judgment) in one transaction, keeping the newest
    /// [`MAX_CACHED`] rows.
    pub fn put_judgments(&self, rows: &[(String, RerankJudgment)]) -> Result<()> {
        if rows.is_empty() {
            return Ok(());
        }
        // Its own transaction, unless the caller already holds one.
        let tx = if self.conn.is_autocommit() { Some(self.conn.unchecked_transaction()?) } else { None };
        let now = now_ms();
        {
            let mut put = self.conn.prepare_cached(
                "INSERT INTO rerank_cache (key, picks, created_ms) VALUES (?1, ?2, ?3)
                 ON CONFLICT (key) DO UPDATE SET picks = excluded.picks, created_ms = excluded.created_ms",
            )?;
            for (key, j) in rows {
                put.execute(params![key, serde_json::to_string(j)?, now])?;
            }
        }
        self.conn.execute(
            "DELETE FROM rerank_cache WHERE key NOT IN (SELECT key FROM rerank_cache ORDER BY created_ms DESC, key DESC LIMIT ?1)",
            [MAX_CACHED as i64],
        )?;
        if let Some(tx) = tx {
            tx.commit()?;
        }
        Ok(())
    }

    /// Rows in the cache.
    pub fn count(&self) -> Result<usize> {
        Ok(self.conn.query_row("SELECT COUNT(*) FROM rerank_cache", [], |r| r.get::<_, i64>(0))? as usize)
    }

    /// Provider calls made on `day` (YYYY-MM-DD).
    pub fn used(&self, day: &str) -> Result<u32> {
        Ok(self.conn.query_row("SELECT calls FROM rerank_usage WHERE day = ?1", [day], |r| r.get(0)).optional()?.unwrap_or(0))
    }

    /// Count one call on `day` if fewer than `cap` were made; false (nothing counted) at the cap.
    /// One statement, so two callers can't both take the last call.
    pub fn try_use(&self, day: &str, cap: u32) -> Result<bool> {
        let n = self.conn.execute(
            "INSERT INTO rerank_usage (day, calls) SELECT ?1, 1 WHERE ?2 > 0
             ON CONFLICT (day) DO UPDATE SET calls = calls + 1 WHERE calls < ?2",
            params![day, cap],
        )?;
        Ok(n > 0)
    }
}
