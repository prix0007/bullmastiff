//! Export everything, back up, and delete everything (P6 T1).
//!
//! The export is one JSON bundle: every store table (rows as objects, read in one snapshot,
//! `apply_attempts` included: states and field summaries, never values or screenshots),
//! `profile.toml` and, through the API, each application's built PDF (`documents`, base64). Secrets never live in the store (the Gmail app password is in the system keychain,
//! API keys in the environment); as a second line of defence, settings and columns whose name
//! looks like a secret are left out.
//!
//! Delete everything takes a backup first (`<data dir>/backups/<ts>/`: a consistent copy of the
//! database, the export bundle and `profile.toml`, verified against the live row counts), and only
//! then clears every table in one transaction. A failed backup deletes nothing.

use super::Store;
use crate::tracker::now_ms;
use anyhow::{bail, Context, Result};
use base64::Engine as _;
use rusqlite::types::ValueRef;
use rusqlite::Connection;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The bundle's format tag.
pub const EXPORT_FORMAT: &str = "resume-export/1";
/// What the user types to confirm deleting everything (exactly, case included).
pub const DELETE_PHRASE: &str = "delete everything";
/// Backups go under `<data dir>/backups/`.
pub const BACKUPS_DIR: &str = "backups";

/// Name fragments of settings keys and columns that are never exported.
const SECRET_HINTS: &[&str] = &["api_key", "apikey", "token", "password", "secret", "credential"];

pub(super) fn looks_secret(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    // `has_secret`-style flags say whether a secret exists, not what it is.
    !n.starts_with("has_") && SECRET_HINTS.iter().any(|h| n.contains(h))
}

/// The store's own tables, sorted (not SQLite's internal ones, the migration ledger, or a virtual
/// table such as the job index's FTS5 table and its shadow tables: derived data the app rebuilds).
pub fn user_tables(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' ORDER BY name",
    )?;
    let names = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(names)
}

fn quoted(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn cell(v: ValueRef<'_>) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => json!(i),
        ValueRef::Real(f) => json!(f),
        ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => json!({ "base64": base64::engine::general_purpose::STANDARD.encode(b) }),
    }
}

/// Every row of `table` as a JSON object (secret-looking columns and settings left out).
fn dump(conn: &Connection, table: &str) -> Result<Vec<Value>> {
    let mut stmt = conn.prepare(&format!("SELECT * FROM {}", quoted(table)))?;
    let cols: Vec<String> = stmt.column_names().map(String::from).collect();
    let mut rows = stmt.query([])?;
    let mut out = vec![];
    while let Some(r) = rows.next()? {
        let mut obj = Map::new();
        for (i, c) in cols.iter().enumerate() {
            if !looks_secret(c) {
                obj.insert(c.clone(), cell(r.get_ref(i)?));
            }
        }
        if table == "settings" && obj.get("key").and_then(Value::as_str).is_some_and(looks_secret) {
            continue;
        }
        out.push(Value::Object(obj));
    }
    Ok(out)
}

/// The export bundle: format, time, schema version, every table and `profile.toml`.
pub fn export_bundle(store: &Store, profile: &Path) -> Result<Value> {
    let profile_toml = match std::fs::read_to_string(profile) {
        Ok(t) => Value::String(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Value::Null,
        Err(e) => return Err(e).with_context(|| format!("reading {}", profile.display())),
    };
    let conn = store.conn();
    let tables = super::snapshot(conn, || {
        let mut tables = Map::new();
        for t in user_tables(conn)? {
            let rows = dump(conn, &t).with_context(|| format!("exporting table {t}"))?;
            tables.insert(t, Value::Array(rows));
        }
        Ok(tables)
    })?;
    Ok(json!({
        "format": EXPORT_FORMAT,
        "exported_ms": now_ms(),
        "schema_version": store.schema_version()?,
        "tables": tables,
        "profile_toml": profile_toml,
    }))
}

/// The built documents for the export: `{app_id, file, base64}` per application PDF.
pub fn documents_json(docs: &[(String, PathBuf)]) -> Result<Value> {
    let mut out = vec![];
    for (app_id, path) in docs {
        let bytes = std::fs::read(path).with_context(|| format!("reading {}", path.display()))?;
        let file = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        out.push(json!({ "app_id": app_id, "file": file, "base64": base64::engine::general_purpose::STANDARD.encode(bytes) }));
    }
    Ok(Value::Array(out))
}

/// Row counts per user table.
pub fn counts(conn: &Connection) -> Result<BTreeMap<String, u64>> {
    user_tables(conn)?
        .into_iter()
        .map(|t| {
            let n: u64 = conn.query_row(&format!("SELECT count(*) FROM {}", quoted(&t)), [], |r| r.get(0))?;
            Ok((t, n))
        })
        .collect()
}

/// UTC "YYYYMMDD-HHMMSS-mmm" for a time in ms since the epoch.
pub fn stamp(ms: u64) -> String {
    let (secs, milli) = (ms / 1000, ms % 1000);
    let (days, rem) = ((secs / 86_400) as i64, secs % 86_400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}{m:02}{d:02}-{:02}{:02}{:02}-{milli:03}", rem / 3600, rem % 3600 / 60, rem % 60)
}

/// A new, empty backup directory under `<data dir>/backups/` (never an existing one).
pub(crate) fn new_backup_dir(data_dir: &Path) -> Result<PathBuf> {
    let root = data_dir.join(BACKUPS_DIR);
    super::perms::create_private_dir_all(&root).with_context(|| format!("creating {}", root.display()))?;
    let base = stamp(now_ms());
    for n in 1..1000 {
        let dir = if n == 1 { root.join(&base) } else { root.join(format!("{base}-{n}")) };
        match std::fs::create_dir(&dir) {
            Ok(()) => return Ok(dir),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e).with_context(|| format!("creating {}", dir.display())),
        }
    }
    bail!("could not find a free backup directory name in {}", root.display())
}

fn write_synced(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    let mut f = std::fs::File::create(path).with_context(|| format!("writing {}", path.display()))?;
    f.write_all(bytes).with_context(|| format!("writing {}", path.display()))?;
    f.sync_all().with_context(|| format!("writing {}", path.display()))
}

/// A consistent copy of `conn`'s database at `dst` (`VACUUM INTO`, one read transaction), then
/// every user table's row count compared between the two. `tamper` runs on the copy before the
/// comparison (tests simulate a bad copy with it). Returns the counts; on a difference, the error
/// names the first table that differs (the caller removes the copy).
pub fn vacuum_verified(conn: &Connection, dst: &Path, tamper: &dyn Fn(&Path)) -> Result<BTreeMap<String, u64>> {
    let dst_text = super::path_text(dst)?;
    conn.execute("VACUUM INTO ?1", [dst_text]).context("copying the database")?;
    tamper(dst);
    let live = counts(conn)?;
    let copy = Connection::open_with_flags(dst, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let copied = counts(&copy)?;
    drop(copy);
    for (t, n) in &live {
        let got = copied.get(t).copied().unwrap_or(0);
        if got != *n {
            bail!("row counts differ in table {t} (source {n}, copy {got})");
        }
    }
    if let Some(t) = copied.keys().find(|t| !live.contains_key(*t)) {
        bail!("the copy has a table the source lacks: {t}");
    }
    Ok(live)
}

/// Back up the store and the profile into a new `<data dir>/backups/<ts>/`: `resume.db` (a
/// consistent copy), `export.json` (the bundle) and `profile.toml`. The copy is verified against
/// the live row counts; on any failure the partial backup is removed and an error returned.
pub fn backup(store: &Store, data_dir: &Path, profile: &Path) -> Result<PathBuf> {
    let dir = new_backup_dir(data_dir).map_err(|e| e.context("could not create the backup folder, so nothing was deleted; make sure the data folder's backups/ is a writable folder"))?;
    let made = (|| -> Result<()> {
        let db = dir.join(super::import::DB_FILE);
        if let Err(e) = vacuum_verified(store.conn(), &db, &|_| {}) {
            bail!("the database copy does not match the live data ({e:#})");
        }
        let bundle = export_bundle(store, profile)?;
        write_synced(&dir.join("export.json"), &serde_json::to_vec_pretty(&bundle)?)?;
        if profile.exists() {
            let text = std::fs::read(profile).with_context(|| format!("reading {}", profile.display()))?;
            write_synced(&dir.join("profile.toml"), &text)?;
        }
        Ok(())
    })();
    match made {
        Ok(()) => Ok(dir),
        Err(e) => {
            let _ = std::fs::remove_dir_all(&dir);
            Err(e.context(format!("backing up to {} failed; nothing was deleted", dir.display())))
        }
    }
}

/// Delete every row of every store table, atomically. Returns the rows removed per table.
pub fn wipe(store: &Store) -> Result<BTreeMap<String, u64>> {
    let conn = store.conn();
    store.transaction(|_| {
        // Parents and children go together; checked once, at commit.
        conn.execute_batch("PRAGMA defer_foreign_keys = ON")?;
        let mut removed = BTreeMap::new();
        for (t, n) in counts(conn)? {
            conn.execute(&format!("DELETE FROM {}", quoted(&t)), [])?;
            removed.insert(t, n);
        }
        // The job index's FTS rows go with the listings (job-index phase B).
        let has_fts: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE name = 'jobs_fts')", [], |r| r.get(0))?;
        if has_fts {
            conn.execute("INSERT INTO jobs_fts (jobs_fts) VALUES ('delete-all')", [])?;
        }
        let has_seq: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence')", [], |r| r.get(0))?;
        if has_seq {
            conn.execute("DELETE FROM sqlite_sequence", [])?;
        }
        Ok(removed)
    })
}
