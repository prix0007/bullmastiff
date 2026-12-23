//! The assistant's saved threads (harden-assistant H1, migration V12): one row per thread and one
//! per message, so a turn writes two messages instead of rewriting every thread. Each message is
//! the JSON the assistant API returns (`role`, `content`, `at`, `session`, `actions`, …); the
//! caps are those of add-assistant: 20 threads, 200 messages each (oldest dropped first).

use super::{atomically, to_json};
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

/// Most threads kept (the least recently updated goes first).
pub const MAX_THREADS: usize = 20;
/// Most messages a thread keeps (the oldest go first).
pub const MAX_THREAD_MESSAGES: usize = 200;

/// A thread as the list shows it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ThreadSummary {
    pub id: String,
    pub title: String,
    pub updated_ms: u64,
    pub count: usize,
}

/// A thread with its messages, oldest first.
#[derive(Clone, Debug, PartialEq)]
pub struct SavedThread {
    pub title: String,
    pub updated_ms: u64,
    pub messages: Vec<Value>,
}

pub struct AssistantThreads<'a> {
    conn: &'a Connection,
}

impl<'a> AssistantThreads<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        AssistantThreads { conn }
    }

    /// Every thread, most recently updated first.
    pub fn list(&self) -> Result<Vec<ThreadSummary>> {
        let mut stmt = self.conn.prepare(
            "SELECT t.id, t.title, t.updated_ms, (SELECT count(*) FROM assistant_messages m WHERE m.thread_id = t.id)
             FROM assistant_threads t ORDER BY t.updated_ms DESC, t.id",
        )?;
        let rows = stmt.query_map([], |r| Ok(ThreadSummary { id: r.get(0)?, title: r.get(1)?, updated_ms: r.get(2)?, count: r.get::<_, i64>(3)? as usize }))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn get(&self, id: &str) -> Result<Option<SavedThread>> {
        let head: Option<(String, u64)> = self.conn.query_row("SELECT title, updated_ms FROM assistant_threads WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
        let Some((title, updated_ms)) = head else { return Ok(None) };
        let mut stmt = self.conn.prepare("SELECT message_json FROM assistant_messages WHERE thread_id = ?1 ORDER BY seq")?;
        let rows = stmt.query_map([id], |r| r.get::<_, String>(0))?;
        let mut messages = vec![];
        for raw in rows {
            // A message that no longer reads as JSON is skipped, never a reason the thread can't open.
            if let Ok(v) = serde_json::from_str::<Value>(&raw?) {
                messages.push(v);
            }
        }
        Ok(Some(SavedThread { title, updated_ms, messages }))
    }

    /// Add `messages` to thread `id` (created with `title` when new), mark it updated at `now`, and
    /// keep the caps, in one transaction.
    pub fn append(&self, id: &str, title: &str, now: u64, messages: &[Value]) -> Result<()> {
        atomically(self.conn, || {
            self.conn.execute(
                "INSERT INTO assistant_threads (id, title, updated_ms) VALUES (?1, ?2, ?3)
                 ON CONFLICT (id) DO UPDATE SET updated_ms = excluded.updated_ms",
                params![id, title, now],
            )?;
            let next: i64 = self.conn.query_row("SELECT COALESCE(MAX(seq) + 1, 0) FROM assistant_messages WHERE thread_id = ?1", [id], |r| r.get(0))?;
            for (i, m) in messages.iter().enumerate() {
                let role = if m["role"] == "assistant" { "assistant" } else { "user" };
                self.conn.execute(
                    "INSERT INTO assistant_messages (thread_id, seq, role, session, message_json) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![id, next + i as i64, role, m["session"].as_str(), to_json(m)?],
                )?;
            }
            self.conn.execute(
                "DELETE FROM assistant_messages WHERE thread_id = ?1 AND seq NOT IN
                     (SELECT seq FROM assistant_messages WHERE thread_id = ?1 ORDER BY seq DESC LIMIT ?2)",
                params![id, MAX_THREAD_MESSAGES as i64],
            )?;
            self.conn.execute(
                "DELETE FROM assistant_threads WHERE id NOT IN
                     (SELECT id FROM assistant_threads ORDER BY updated_ms DESC, id LIMIT ?1)",
                [MAX_THREADS as i64],
            )?;
            // Foreign keys may be off on this connection: the dropped threads' messages go too.
            self.conn.execute("DELETE FROM assistant_messages WHERE thread_id NOT IN (SELECT id FROM assistant_threads)", [])?;
            Ok(())
        })
    }

    /// Save `actions` (the cards as they are now) into the latest message of `session` in `thread`.
    /// False when there is no such message.
    pub fn set_actions(&self, thread: &str, session: &str, actions: &Value) -> Result<bool> {
        atomically(self.conn, || {
            let row: Option<(i64, String)> = self
                .conn
                .query_row(
                    "SELECT seq, message_json FROM assistant_messages WHERE thread_id = ?1 AND session = ?2 ORDER BY seq DESC LIMIT 1",
                    params![thread, session],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let Some((seq, raw)) = row else { return Ok(false) };
            let mut m: Value = serde_json::from_str(&raw)?;
            m["actions"] = actions.clone();
            self.conn.execute("UPDATE assistant_messages SET message_json = ?3 WHERE thread_id = ?1 AND seq = ?2", params![thread, seq, to_json(&m)?])?;
            Ok(true)
        })
    }

    /// Delete a thread and its messages. False when there was none.
    pub fn delete(&self, id: &str) -> Result<bool> {
        atomically(self.conn, || {
            self.conn.execute("DELETE FROM assistant_messages WHERE thread_id = ?1", [id])?;
            Ok(self.conn.execute("DELETE FROM assistant_threads WHERE id = ?1", [id])? > 0)
        })
    }
}

/// Every id of the app's own records the assistant may see and name (harden-assistant H10): the
/// masker lets them through as they are, even when they hold a long run of digits.
pub fn known_ids(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT id FROM applications UNION SELECT id FROM jobs UNION SELECT id FROM contacts UNION SELECT id FROM emails
         UNION SELECT id FROM replies UNION SELECT id FROM recommenders UNION SELECT id FROM letters
         UNION SELECT id FROM generated_documents UNION SELECT id FROM job_shortlist",
    )?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
