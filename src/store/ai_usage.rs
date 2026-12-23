//! The `ai_usage` table (desktop-ai-provider D5): one row per AI call, token counts only.

use crate::ai::usage::Usage;
use anyhow::Result;
use rusqlite::{params, Connection};

/// One recorded call.
#[derive(Clone, Debug, PartialEq)]
pub struct AiUsageRow {
    pub ts_ms: u64,
    pub purpose: String,
    /// `api` or `claude-code`.
    pub provider: String,
    pub usage: Usage,
}

pub struct AiUsageRepo<'a> {
    conn: &'a Connection,
}

/// The bell notice kind for the monthly limit (V21).
const LIMIT_KIND: &str = "ai_limit";

impl<'a> AiUsageRepo<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        AiUsageRepo { conn }
    }

    pub fn insert(&self, r: &AiUsageRow) -> Result<i64> {
        let u = &r.usage;
        let n = |v: u64| i64::try_from(v).unwrap_or(i64::MAX);
        self.conn.execute(
            "INSERT INTO ai_usage (ts_ms, purpose, provider, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, web_searches, cli_cost_usd)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                n(r.ts_ms),
                r.purpose,
                r.provider,
                u.model,
                n(u.input_tokens),
                n(u.output_tokens),
                n(u.cache_read_input_tokens),
                n(u.cache_creation_input_tokens),
                n(u.web_search_requests),
                u.cli_cost_usd.filter(|c| c.is_finite() && *c >= 0.0),
            ],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Every call at or after `since_ms`, oldest first.
    pub fn since(&self, since_ms: u64) -> Result<Vec<AiUsageRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT ts_ms, purpose, provider, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, web_searches, cli_cost_usd
             FROM ai_usage WHERE ts_ms >= ?1 ORDER BY ts_ms, id",
        )?;
        let since = i64::try_from(since_ms).unwrap_or(i64::MAX);
        let rows = stmt.query_map([since], |r| {
            let n = |i: usize| r.get::<_, i64>(i).map(|v| u64::try_from(v).unwrap_or(0));
            Ok(AiUsageRow {
                ts_ms: n(0)?,
                purpose: r.get(1)?,
                provider: r.get(2)?,
                usage: Usage {
                    model: r.get(3)?,
                    input_tokens: n(4)?,
                    output_tokens: n(5)?,
                    cache_read_input_tokens: n(6)?,
                    cache_creation_input_tokens: n(7)?,
                    web_search_requests: n(8)?,
                    cli_cost_usd: r.get(9)?,
                },
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Add the monthly-limit notice to the bell unless one was added at or after `since_ms` (the
    /// start of this month). True when it was added.
    pub fn notify_limit_once(&self, text: &str, since_ms: u64, now_ms: u64) -> Result<bool> {
        let since = i64::try_from(since_ms).unwrap_or(i64::MAX);
        let exists: bool = self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM notifications WHERE kind = ?1 AND created_ms >= ?2)",
            params![LIMIT_KIND, since],
            |r| r.get(0),
        )?;
        if exists {
            return Ok(false);
        }
        self.conn.execute(
            "INSERT INTO notifications (kind, query_text, count, top_title, top_company, top_score, created_ms) VALUES (?1, ?2, 1, '', '', 0, ?3)",
            params![LIMIT_KIND, text, i64::try_from(now_ms).unwrap_or(i64::MAX)],
        )?;
        Ok(true)
    }
}
