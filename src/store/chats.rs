//! Saved resume-chat conversations, one per application (was `data/chats/<app>.json`).
//! Messages are stored as the JSON the editor API already validates (`clean_thread`).

use super::to_json;
use crate::tracker::now_ms;
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::collections::BTreeMap;

pub struct Chats<'a> {
    conn: &'a Connection,
}

impl<'a> Chats<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        Chats { conn }
    }

    /// The conversation for `app_id` (empty when there is none).
    pub fn get(&self, app_id: &str) -> Result<Vec<Value>> {
        let raw: Option<String> =
            self.conn.query_row("SELECT messages_json FROM chat_threads WHERE app_id = ?1", [app_id], |r| r.get(0)).optional()?;
        Ok(raw.map(|s| serde_json::from_str(&s)).transpose()?.unwrap_or_default())
    }

    /// Save a conversation; an empty one is deleted. Fails when the application doesn't exist.
    pub fn put(&self, app_id: &str, messages: &[Value]) -> Result<()> {
        if messages.is_empty() {
            self.delete(app_id)?;
            return Ok(());
        }
        self.conn.execute(
            "INSERT INTO chat_threads (app_id, message_count, messages_json, updated_ms) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (app_id) DO UPDATE SET
                 message_count = excluded.message_count, messages_json = excluded.messages_json, updated_ms = excluded.updated_ms",
            params![app_id, messages.len(), to_json(messages)?, now_ms()],
        )?;
        Ok(())
    }

    /// False when there was no conversation.
    pub fn delete(&self, app_id: &str) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM chat_threads WHERE app_id = ?1", [app_id])? > 0)
    }

    /// Message count per application that has a conversation.
    pub fn counts(&self) -> Result<BTreeMap<String, usize>> {
        let mut stmt = self.conn.prepare("SELECT app_id, message_count FROM chat_threads WHERE message_count > 0")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}
