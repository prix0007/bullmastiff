//! Recommenders and letters of recommendation (was `data/lor.json`).
//! Removing a recommender removes their letters; a letter outlives the application it names.

use super::{enum_col, enum_name, json_col, path_text, to_json};
use crate::lor::{Letter, Recommender};
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::path::PathBuf;

const RECOMMENDER_COLUMNS: &str = "id, name, title, org, email, relationship, known_since, notes, evidence_json";
const LETTER_COLUMNS: &str =
    "id, recommender_id, app_id, addressee, body, status, created_ms, updated_ms, sent_for_review_ms, approved_ms, polished, pdf";

fn recommender_from_row(r: &Row) -> rusqlite::Result<Recommender> {
    Ok(Recommender {
        id: r.get(0)?,
        name: r.get(1)?,
        title: r.get(2)?,
        org: r.get(3)?,
        email: r.get(4)?,
        relationship: r.get(5)?,
        known_since: r.get(6)?,
        notes: r.get(7)?,
        evidence: json_col(r, 8)?,
    })
}

fn letter_from_row(r: &Row) -> rusqlite::Result<Letter> {
    Ok(Letter {
        id: r.get(0)?,
        recommender_id: r.get(1)?,
        app_id: r.get(2)?,
        addressee: r.get(3)?,
        body: r.get(4)?,
        status: enum_col(r, 5)?,
        created_ms: r.get(6)?,
        updated_ms: r.get(7)?,
        sent_for_review_ms: r.get(8)?,
        approved_ms: r.get(9)?,
        polished: r.get(10)?,
        pdf: r.get::<_, Option<String>>(11)?.map(PathBuf::from),
    })
}

pub struct Letters<'a> {
    conn: &'a Connection,
}

impl<'a> Letters<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        Letters { conn }
    }

    // ------------------------------------------------------------- recommenders

    pub fn insert_recommender(&self, r: &Recommender) -> Result<()> {
        self.conn.execute(
            &format!("INSERT INTO recommenders ({RECOMMENDER_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)"),
            params![r.id, r.name, r.title, r.org, r.email, r.relationship, r.known_since, r.notes, to_json(&r.evidence)?],
        )?;
        Ok(())
    }

    /// Replace a recommender's fields by id. False when there is no such recommender.
    pub fn update_recommender(&self, r: &Recommender) -> Result<bool> {
        let n = self.conn.execute(
            "UPDATE recommenders SET name = ?2, title = ?3, org = ?4, email = ?5, relationship = ?6, known_since = ?7,
                 notes = ?8, evidence_json = ?9
             WHERE id = ?1",
            params![r.id, r.name, r.title, r.org, r.email, r.relationship, r.known_since, r.notes, to_json(&r.evidence)?],
        )?;
        Ok(n > 0)
    }

    pub fn recommender(&self, id: &str) -> Result<Option<Recommender>> {
        Ok(self
            .conn
            .query_row(&format!("SELECT {RECOMMENDER_COLUMNS} FROM recommenders WHERE id = ?1"), [id], recommender_from_row)
            .optional()?)
    }

    pub fn recommenders(&self) -> Result<Vec<Recommender>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {RECOMMENDER_COLUMNS} FROM recommenders ORDER BY rowid"))?;
        let rows = stmt.query_map([], recommender_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Remove a recommender and their letters. False when there was none.
    pub fn delete_recommender(&self, id: &str) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM recommenders WHERE id = ?1", [id])? > 0)
    }

    // ------------------------------------------------------------- letters

    /// Insert a letter. Fails when its recommender doesn't exist.
    pub fn insert_letter(&self, l: &Letter) -> Result<()> {
        let pdf = l.pdf.as_deref().map(path_text).transpose()?;
        self.conn.execute(
            &format!("INSERT INTO letters ({LETTER_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)"),
            params![
                l.id,
                l.recommender_id,
                l.app_id,
                l.addressee,
                l.body,
                enum_name(&l.status)?,
                l.created_ms,
                l.updated_ms,
                l.sent_for_review_ms,
                l.approved_ms,
                l.polished,
                pdf
            ],
        )?;
        Ok(())
    }

    /// Replace a letter's fields by id. False when there is no such letter.
    pub fn update_letter(&self, l: &Letter) -> Result<bool> {
        let pdf = l.pdf.as_deref().map(path_text).transpose()?;
        let n = self.conn.execute(
            "UPDATE letters SET recommender_id = ?2, app_id = ?3, addressee = ?4, body = ?5, status = ?6, created_ms = ?7,
                 updated_ms = ?8, sent_for_review_ms = ?9, approved_ms = ?10, polished = ?11, pdf = ?12
             WHERE id = ?1",
            params![
                l.id,
                l.recommender_id,
                l.app_id,
                l.addressee,
                l.body,
                enum_name(&l.status)?,
                l.created_ms,
                l.updated_ms,
                l.sent_for_review_ms,
                l.approved_ms,
                l.polished,
                pdf
            ],
        )?;
        Ok(n > 0)
    }

    pub fn letter(&self, id: &str) -> Result<Option<Letter>> {
        Ok(self.conn.query_row(&format!("SELECT {LETTER_COLUMNS} FROM letters WHERE id = ?1"), [id], letter_from_row).optional()?)
    }

    pub fn letters(&self) -> Result<Vec<Letter>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {LETTER_COLUMNS} FROM letters ORDER BY rowid"))?;
        let rows = stmt.query_map([], letter_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn delete_letter(&self, id: &str) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM letters WHERE id = ?1", [id])? > 0)
    }
}
