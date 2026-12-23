//! Retrain decisions of the learning loop (Phase 3 T2): each E4 gate outcome with its model.

use crate::learning::gate::Decision;
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

/// Decisions kept (oldest dropped first).
pub const MAX_KEPT: usize = 50;

/// A recorded decision.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct StoredDecision {
    pub id: i64,
    pub trained_ms: u64,
    #[serde(flatten)]
    pub decision: Decision,
}

pub struct LearningRepo<'a> {
    conn: &'a Connection,
}

impl<'a> LearningRepo<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        LearningRepo { conn }
    }

    /// Record a decision, keeping the newest [`MAX_KEPT`]. Returns its id.
    pub fn record(&self, d: &Decision, at_ms: u64) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO learned_models (trained_ms, used, auc_learned, auc_hand, n_events, decision) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![at_ms, d.used, d.auc_learned, d.auc_hand, d.n_events as i64, serde_json::to_string(d)?],
        )?;
        let id = self.conn.last_insert_rowid();
        self.conn.execute(
            "DELETE FROM learned_models WHERE id NOT IN (SELECT id FROM learned_models ORDER BY trained_ms DESC, id DESC LIMIT ?1)",
            [MAX_KEPT as i64],
        )?;
        Ok(id)
    }

    /// The newest decision (an unreadable row reads as none).
    pub fn latest(&self) -> Result<Option<StoredDecision>> {
        let row: Option<(i64, u64, String)> = self
            .conn
            .query_row("SELECT id, trained_ms, decision FROM learned_models ORDER BY trained_ms DESC, id DESC LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .optional()?;
        Ok(row.and_then(|(id, trained_ms, raw)| serde_json::from_str(&raw).ok().map(|decision| StoredDecision { id, trained_ms, decision })))
    }

    /// How many decisions are kept.
    pub fn count(&self) -> Result<usize> {
        let n: i64 = self.conn.query_row("SELECT COUNT(*) FROM learned_models", [], |r| r.get(0))?;
        Ok(n as usize)
    }
}
