//! Generated application documents (`generated_documents`): cover letters, answers and
//! interview prep, DRAFT until approved.

use super::{enum_col, enum_name, json_col, to_json};
use crate::generate::document::{DocKind, GeneratedDocument};
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension, Row};

const COLUMNS: &str = "id, kind, app_id, job, inputs_hash, inputs, body, status, guard, covered, missing, notes, items, polished, \
                       created_ms, updated_ms, approved_ms, edited_ms";

fn from_row(r: &Row) -> rusqlite::Result<GeneratedDocument> {
    Ok(GeneratedDocument {
        id: r.get(0)?,
        kind: enum_col(r, 1)?,
        app_id: r.get(2)?,
        job: r.get(3)?,
        inputs_hash: r.get(4)?,
        inputs: json_col(r, 5)?,
        body: r.get(6)?,
        status: enum_col(r, 7)?,
        guard: json_col(r, 8)?,
        covered: json_col(r, 9)?,
        missing: json_col(r, 10)?,
        notes: json_col(r, 11)?,
        items: json_col(r, 12)?,
        polished: r.get(13)?,
        created_ms: r.get(14)?,
        updated_ms: r.get(15)?,
        approved_ms: r.get(16)?,
        edited_ms: r.get(17)?,
    })
}

pub struct Documents<'a> {
    conn: &'a Connection,
}

impl<'a> Documents<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        Documents { conn }
    }

    pub fn insert(&self, d: &GeneratedDocument) -> Result<()> {
        self.conn.execute(
            &format!("INSERT INTO generated_documents ({COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)"),
            params![
                d.id,
                enum_name(&d.kind)?,
                d.app_id,
                d.job,
                d.inputs_hash,
                to_json(&d.inputs)?,
                d.body,
                enum_name(&d.status)?,
                to_json(&d.guard)?,
                to_json(&d.covered)?,
                to_json(&d.missing)?,
                to_json(&d.notes)?,
                to_json(&d.items)?,
                d.polished,
                d.created_ms,
                d.updated_ms,
                d.approved_ms,
                d.edited_ms
            ],
        )?;
        Ok(())
    }

    /// Replace a document's fields by id. False when there is no such document.
    pub fn update(&self, d: &GeneratedDocument) -> Result<bool> {
        let n = self.conn.execute(
            "UPDATE generated_documents SET kind = ?2, app_id = ?3, job = ?4, inputs_hash = ?5, inputs = ?6, body = ?7, status = ?8,
                 guard = ?9, covered = ?10, missing = ?11, notes = ?12, items = ?13, polished = ?14, created_ms = ?15,
                 updated_ms = ?16, approved_ms = ?17, edited_ms = ?18
             WHERE id = ?1",
            params![
                d.id,
                enum_name(&d.kind)?,
                d.app_id,
                d.job,
                d.inputs_hash,
                to_json(&d.inputs)?,
                d.body,
                enum_name(&d.status)?,
                to_json(&d.guard)?,
                to_json(&d.covered)?,
                to_json(&d.missing)?,
                to_json(&d.notes)?,
                to_json(&d.items)?,
                d.polished,
                d.created_ms,
                d.updated_ms,
                d.approved_ms,
                d.edited_ms
            ],
        )?;
        Ok(n > 0)
    }

    pub fn get(&self, id: &str) -> Result<Option<GeneratedDocument>> {
        Ok(self.conn.query_row(&format!("SELECT {COLUMNS} FROM generated_documents WHERE id = ?1"), [id], from_row).optional()?)
    }

    /// Newest first, optionally only one kind and/or one application.
    pub fn list(&self, kind: Option<DocKind>, app_id: Option<&str>) -> Result<Vec<GeneratedDocument>> {
        let kind = kind.map(|k| enum_name(&k)).transpose()?;
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {COLUMNS} FROM generated_documents
             WHERE (?1 IS NULL OR kind = ?1) AND (?2 IS NULL OR app_id = ?2)
             ORDER BY updated_ms DESC, rowid DESC"
        ))?;
        let rows = stmt.query_map(params![kind, app_id], from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn delete(&self, id: &str) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM generated_documents WHERE id = ?1", [id])? > 0)
    }
}
