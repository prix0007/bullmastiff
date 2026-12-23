//! Restore a backup into a new data folder (desktop-first-run D3): unpack a zip safely into a
//! private staging folder, dry-run it (open a copy of its database, or the first-start import of
//! its JSON files), then copy its rows into the live store in one transaction and its profile and
//! uploaded resumes into the data folder.
//!
//! The zip is untrusted:
//! - an entry that is absolute, climbs out with `..`, holds a NUL or a backslash, or is a symlink
//!   refuses the whole file ([`RestoreError::Unsafe`]); nothing is written outside the staging folder;
//! - the bytes unpacked are counted as they are written (never trusted from the headers) and stop
//!   at the cap ([`RestoreError::TooLarge`]), as do more than [`MAX_ENTRIES`] entries;
//! - only `resume.db`, `profile.toml`, the JSON data files and `sources/` are used; anything else
//!   is ignored.
//!
//! The caller removes the staging folder whatever happens, and checks that the data folder is new
//! (no applications, no finished setup) before [`apply`].

use super::import::DB_FILE;
use super::privacy::{counts, user_tables};
use super::Store;
use anyhow::{Context, Result};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

/// Staging folders inside the data folder start with this (removed after every attempt).
pub const STAGING_PREFIX: &str = ".restore-";
/// More entries than any real backup has.
pub const MAX_ENTRIES: usize = 10_000;
/// Derived tables the store rebuilds itself (the job index's FTS map, refilled by triggers).
const DERIVED: &[&str] = &["jobs_fts_map"];

#[derive(Debug)]
pub enum RestoreError {
    /// Not a zip, not a Bullmastiff backup, or its database can't be read.
    BadZip(String),
    /// An entry that would leave the folder, or a symlink.
    Unsafe(String),
    /// Over the size cap.
    TooLarge,
    Other(anyhow::Error),
}

impl std::fmt::Display for RestoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RestoreError::BadZip(m) | RestoreError::Unsafe(m) => f.write_str(m),
            RestoreError::TooLarge => f.write_str("the backup is larger than the restore limit"),
            RestoreError::Other(e) => write!(f, "{e:#}"),
        }
    }
}

impl From<anyhow::Error> for RestoreError {
    fn from(e: anyhow::Error) -> Self {
        RestoreError::Other(e)
    }
}

impl From<std::io::Error> for RestoreError {
    fn from(e: std::io::Error) -> Self {
        RestoreError::Other(e.into())
    }
}

/// A new, private (0700) staging folder inside `data_dir`.
pub fn staging_dir(data_dir: &Path) -> Result<PathBuf> {
    let base = format!("{STAGING_PREFIX}{}", super::privacy::stamp(crate::tracker::now_ms()));
    for n in 1..1000 {
        let dir = data_dir.join(if n == 1 { base.clone() } else { format!("{base}-{n}") });
        match std::fs::create_dir(&dir) {
            Ok(()) => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
                }
                return Ok(dir);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e).with_context(|| format!("creating {}", dir.display())),
        }
    }
    anyhow::bail!("could not find a free staging folder name in {}", data_dir.display())
}

/// Remove every staging folder left in `data_dir` (a crash mid-restore).
pub fn sweep(data_dir: &Path) {
    let Ok(rd) = std::fs::read_dir(data_dir) else { return };
    for e in rd.flatten() {
        if e.file_name().to_string_lossy().starts_with(STAGING_PREFIX) {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

/// The entry's path inside the folder, or why it is unsafe.
fn safe_name(raw: &str) -> Result<PathBuf, RestoreError> {
    let unsafe_entry = || RestoreError::Unsafe(format!("This backup has a file that points outside its folder ({}), so nothing was restored.", raw.chars().take(80).collect::<String>()));
    if raw.is_empty() || raw.contains('\0') || raw.contains('\\') || raw.starts_with('/') {
        return Err(unsafe_entry());
    }
    let p = Path::new(raw);
    if p.components().any(|c| !matches!(c, Component::Normal(_) | Component::CurDir)) {
        return Err(unsafe_entry());
    }
    Ok(p.components().filter(|c| matches!(c, Component::Normal(_))).collect())
}

/// Changes whenever another connection commits (not this one).
pub fn version(conn: &rusqlite::Connection) -> Result<i64> {
    Ok(conn.query_row("PRAGMA data_version", [], |r| r.get(0))?)
}

/// A backup this app wrote must pass its own import limits, or it is no way back.
pub fn check_importable(zip: &Path, max_bytes: u64) -> Result<()> {
    let mut z = zip::ZipArchive::new(std::io::BufReader::new(std::fs::File::open(zip)?))?;
    anyhow::ensure!(z.len() <= MAX_ENTRIES, "there are more than {MAX_ENTRIES} files to back up");
    let mut total = std::fs::metadata(zip)?.len();
    anyhow::ensure!(total <= max_bytes, "the backup is over the import size limit");
    total = 0;
    for i in 0..z.len() {
        let f = z.by_index_raw(i)?;
        safe_name(&f.name()?).map_err(|e| anyhow::anyhow!("{e}"))?;
        total += f.size();
    }
    anyhow::ensure!(total <= max_bytes, "the data is over the import size limit");
    Ok(())
}

/// Unpack the zip at `zip` into `dest` (an empty staging folder), at most `max_bytes` unpacked.
pub fn extract(zip: &Path, dest: &Path, max_bytes: u64) -> Result<(), RestoreError> {
    let bad = |e: zip::result::ZipError| RestoreError::BadZip(format!("This file isn't a backup zip ({e})."));
    let file = std::fs::File::open(zip)?;
    let mut z = zip::ZipArchive::new(std::io::BufReader::new(file)).map_err(bad)?;
    if z.len() > MAX_ENTRIES {
        return Err(RestoreError::BadZip("This zip has too many files to be a backup.".into()));
    }
    // Every name is checked before anything is written.
    let mut names = Vec::with_capacity(z.len());
    for i in 0..z.len() {
        let f = z.by_index_raw(i).map_err(bad)?;
        let raw = f.name().map_err(bad)?.into_owned();
        let rel = safe_name(&raw)?;
        if f.enclosed_name().is_none() || f.is_symlink() {
            return Err(RestoreError::Unsafe(format!("This backup has a link or a path outside its folder ({}), so nothing was restored.", raw.chars().take(80).collect::<String>())));
        }
        names.push((rel, f.is_dir()));
    }
    let mut left = max_bytes;
    for (i, (rel, is_dir)) in names.into_iter().enumerate() {
        let out = dest.join(&rel);
        if is_dir || rel.as_os_str().is_empty() {
            super::perms::create_private_dir_all(&out)?;
            continue;
        }
        if let Some(parent) = out.parent() {
            super::perms::create_private_dir_all(parent)?;
        }
        let mut f = z.by_index(i).map_err(bad)?;
        let mut w = std::fs::OpenOptions::new().write(true).create_new(true).open(&out).map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                RestoreError::BadZip("This zip names the same file twice.".into())
            } else {
                e.into()
            }
        })?;
        super::perms::make_private(&out)?;
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = f.read(&mut buf).map_err(|e| RestoreError::BadZip(format!("This backup zip is damaged ({e}).")))?;
            if n == 0 {
                break;
            }
            if n as u64 > left {
                return Err(RestoreError::TooLarge);
            }
            left -= n as u64;
            w.write_all(&buf[..n])?;
        }
        w.sync_all()?;
    }
    Ok(())
}

/// Does `dir` hold Bullmastiff data (a database, a profile or the JSON data files)?
fn holds_data(dir: &Path) -> bool {
    dir.join(DB_FILE).is_file() || dir.join("profile.toml").is_file() || ["tracker.json", "account.json", "outreach.json"].iter().any(|f| dir.join(f).is_file())
}

/// The data folder inside the unpacked zip: its root, or its only top-level folder.
pub fn locate(staged: &Path) -> Result<PathBuf, RestoreError> {
    if holds_data(staged) {
        return Ok(staged.to_path_buf());
    }
    let dirs: Vec<PathBuf> = std::fs::read_dir(staged)?.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    if let [only] = dirs.as_slice() {
        if holds_data(only) {
            return Ok(only.clone());
        }
        if holds_data(&only.join("data")) {
            return Ok(only.join("data"));
        }
    }
    if holds_data(&staged.join("data")) {
        return Ok(staged.join("data"));
    }
    Err(RestoreError::BadZip("This zip has no Bullmastiff data in it (no resume.db or profile).".into()))
}

/// What the dry run found: rows per table in the backup (after its schema was brought up to date).
pub type DryRun = BTreeMap<String, u64>;

/// Check the staged data folder and bring its database up to this build's schema: open its
/// database (a copy, never the user's file), or import its JSON data files first, exactly as a
/// start would. Returns the rows per table.
pub fn dry_run(data: &Path) -> Result<DryRun, RestoreError> {
    let db = data.join(DB_FILE);
    if db.exists() {
        let mut head = [0u8; 16];
        let ok = std::fs::File::open(&db).and_then(|mut f| f.read_exact(&mut head)).is_ok() && &head == b"SQLite format 3\0";
        if !ok {
            return Err(RestoreError::BadZip("The backup's database is damaged or isn't a database.".into()));
        }
    } else if !data.join("profile.toml").is_file() {
        let report = super::import::dry_run(data).map_err(|e| RestoreError::BadZip(format!("The backup's data files can't be read ({e:#}).")))?;
        if !report.would_import {
            return Err(RestoreError::BadZip(format!("The backup's data files can't be imported: {}", report.note)));
        }
    }
    let opened = super::import::open_data_dir(data).map_err(|e| RestoreError::BadZip(format!("The backup's database can't be opened ({e:#}).")))?;
    let tables = opened.store.with(|s| counts(s.conn())).map_err(|e| RestoreError::BadZip(format!("The backup's database can't be read ({e:#}).")))?;
    drop(opened);
    Ok(tables)
}

fn quoted(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn columns(conn: &rusqlite::Connection, schema: &str, table: &str) -> Result<Vec<String>> {
    let mut st = conn.prepare(&format!("SELECT name FROM pragma_table_info({}, {})", quoted_lit(table), quoted_lit(schema)))?;
    let cols = st.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    drop(st);
    Ok(cols)
}

fn quoted_lit(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// Replace every row of the live store with the staged database's rows, in one transaction
/// (the job index's search rows are rebuilt by the store's triggers). Returns the rows per table.
///
/// `unchanged_since` ([`version`]) refuses when another process wrote since then.
pub fn apply(store: &Store, staged_db: &Path, unchanged_since: Option<i64>) -> Result<BTreeMap<String, u64>> {
    let conn = store.conn();
    let path = super::path_text(staged_db)?;
    conn.execute("ATTACH DATABASE ?1 AS staged", [path]).context("opening the backup's database")?;
    let copied = (|| {
        let staged_tables: Vec<String> = {
            let mut st = conn.prepare("SELECT name FROM staged.sqlite_master WHERE type = 'table'")?;
            let names = st.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            names
        };
        store.transaction(|_| {
            conn.execute_batch("PRAGMA defer_foreign_keys = ON")?;
            // The first read pins the snapshot: a later writer makes the writes below fail instead.
            conn.query_row("SELECT count(*) FROM main.sqlite_master", [], |_| Ok(()))?;
            if let Some(v) = unchanged_since {
                anyhow::ensure!(version(conn)? == v, "another Bullmastiff process changed your data meanwhile; try again");
            }
            let has_fts: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM main.sqlite_master WHERE name = 'jobs_fts')", [], |r| r.get(0))?;
            if has_fts {
                conn.execute("INSERT INTO main.jobs_fts (jobs_fts) VALUES ('delete-all')", [])?;
            }
            let tables = user_tables(conn)?;
            for t in &tables {
                conn.execute(&format!("DELETE FROM main.{}", quoted(t)), [])?;
            }
            for t in tables.iter().filter(|t| !DERIVED.contains(&t.as_str()) && staged_tables.contains(t)) {
                let staged_cols = columns(conn, "staged", t)?;
                let cols: Vec<String> = columns(conn, "main", t)?.into_iter().filter(|c| staged_cols.contains(c)).map(|c| quoted(&c)).collect();
                if cols.is_empty() {
                    continue;
                }
                let list = cols.join(", ");
                conn.execute(&format!("INSERT INTO main.{t} ({list}) SELECT {list} FROM staged.{t}", t = quoted(t)), []).with_context(|| format!("restoring table {t}"))?;
            }
            counts(conn)
        })
    })();
    let detached = conn.execute("DETACH DATABASE staged", []);
    // Once the rows are committed the restore happened, whatever closing the file says.
    if let Err(e) = detached {
        eprintln!("closing the backup's database: {e}");
    }
    copied
}

/// Write `bytes` to `dst` through a temporary file and a rename (0600).
pub fn write_private(dst: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = dst.with_extension("restoring");
    {
        let mut f = std::fs::File::create(&tmp).with_context(|| format!("writing {}", tmp.display()))?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    super::perms::make_private(&tmp)?;
    std::fs::rename(&tmp, dst).with_context(|| format!("writing {}", dst.display()))
}
