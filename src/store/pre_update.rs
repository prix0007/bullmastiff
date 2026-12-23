//! A verified backup before every schema migration (desktop-shell-macos D7), and restoring one.
//!
//! When a database has pending migrations and is not new, [`backup_if_pending`] copies it (with
//! `VACUUM INTO`, from a read-only connection, so nothing is migrated yet) and the profile into
//! `<data>/backups/pre-update-v<from>-to-v<to>-<ms>/`, checks the copy (integrity and every table's
//! row count) and writes `manifest.json`. If any step fails the migration is refused with
//! [`BACKUP_FAILED`]. The four newest pre-update backups are kept.
//!
//! A restore is staged ([`stage_restore`]) and applied by the next open of the folder
//! ([`apply_pending_restore`]), when no other connection is open (checked with an exclusive
//! SQLite lock, so a running `resume mcp` defers it): the current database moves to
//! `backups/replaced-<ms>/` and the backup's copy takes its place.

use super::import::DB_FILE;
use super::migrations::Migration;
use super::privacy::BACKUPS_DIR;
use anyhow::{bail, Context, Result};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The folder-name prefix of a pre-update backup.
pub const PREFIX: &str = "pre-update-";
/// How many pre-update backups are kept.
pub const KEEP: usize = 4;
/// Shown when the backup fails and the update's migration is refused.
pub const BACKUP_FAILED: &str = "Couldn't back up before updating. Free some disk space and reopen.";
/// Shown when another process kept the write lock past the wait, so the backup could not start.
pub const FOLDER_BUSY: &str = "Another Bullmastiff process is busy with this data folder; try again.";
/// The staged restore, inside the data folder.
const RESTORE_FILE: &str = "restore-pending.json";
const MANIFEST: &str = "manifest.json";

/// One pre-update backup.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackupInfo {
    pub name: String,
    pub from: u32,
    pub to: u32,
    pub created_ms: u64,
    /// The copy was checked when it was made.
    pub verified: bool,
    pub bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Manifest {
    from: u32,
    to: u32,
    created_ms: u64,
    verified: bool,
    counts: BTreeMap<String, u64>,
}

/// What [`verify`] found.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Verified {
    pub name: String,
    pub schema_version: u32,
    pub tables: usize,
    pub rows: u64,
}

/// The newest schema version recorded in `db` (None: a new or empty database).
fn recorded_version(conn: &Connection) -> Result<Option<u32>> {
    let exists: bool =
        conn.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations')", [], |r| r.get(0))?;
    if !exists {
        return Ok(None);
    }
    Ok(conn.query_row("SELECT max(version) FROM schema_migrations", [], |r| r.get::<_, Option<u32>>(0))?)
}

/// Every ordinary table's row count (not SQLite's own, not virtual or shadow tables).
fn counts(conn: &Connection) -> Result<BTreeMap<String, u64>> {
    let mut stmt = conn.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE 'CREATE VIRTUAL%' ORDER BY name",
    )?;
    let names: Vec<String> = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    let mut out = BTreeMap::new();
    for t in names {
        let n: u64 = conn.query_row(&format!("SELECT count(*) FROM \"{}\"", t.replace('"', "\"\"")), [], |r| r.get(0))?;
        out.insert(t, n);
    }
    Ok(out)
}

fn integrity_ok(conn: &Connection) -> Result<()> {
    let r: String = conn.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    anyhow::ensure!(r == "ok", "the integrity check failed: {r}");
    Ok(())
}

/// Before migrating `<dir>/resume.db` to `list`'s newest version: back it up, when it has data at
/// an older version. Returns the backup folder, or None when nothing was pending (or it is new).
pub fn backup_if_pending(dir: &Path, list: &[Migration]) -> Result<Option<PathBuf>> {
    let db = dir.join(DB_FILE);
    if !db.exists() {
        return Ok(None);
    }
    let to = list.last().map_or(0, |m| m.version);
    // Nothing pending: a plain read (WAL readers never wait for a writer), no lock taken.
    if !recorded_version(&read_only(&db)?)?.is_some_and(|v| v < to) {
        return Ok(None);
    }
    // Hold the write lock while re-reading the version and copying, so another process (a second
    // start, `resume mcp`) can't migrate halfway through the copy; it waits like any writer.
    let guard = Connection::open(&db).with_context(|| format!("opening {}", db.display()))?;
    guard.busy_timeout(std::time::Duration::from_secs(10))?;
    if let Err(e) = guard.execute_batch("BEGIN IMMEDIATE") {
        let busy = matches!(e.sqlite_error_code(), Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked));
        return Err(anyhow::Error::new(e).context(if busy { FOLDER_BUSY } else { BACKUP_FAILED }));
    }
    let pending = recorded_version(&guard)?.filter(|v| *v < to);
    let made = pending.map(|from| backup(dir, from, to));
    let _ = guard.execute_batch("ROLLBACK");
    match made {
        None => Ok(None),
        Some(Ok(made)) => {
            prune(dir, KEEP);
            Ok(Some(made))
        }
        Some(Err(e)) => Err(e.context(BACKUP_FAILED)),
    }
}

/// A read-only connection that waits for another process's write lock like the store does.
fn read_only(db: &Path) -> Result<Connection> {
    let conn = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY).with_context(|| format!("opening {}", db.display()))?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    Ok(conn)
}

fn backup(dir: &Path, from: u32, to: u32) -> Result<PathBuf> {
    let root = dir.join(BACKUPS_DIR);
    std::fs::create_dir_all(&root).with_context(|| format!("creating {}", root.display()))?;
    let mut ms = crate::tracker::now_ms();
    let folder = loop {
        let f = root.join(format!("{PREFIX}v{from}-to-v{to}-{ms:013}"));
        match std::fs::create_dir(&f) {
            Ok(()) => break f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => ms += 1,
            Err(e) => return Err(e).with_context(|| format!("creating {}", f.display())),
        }
    };
    let made = (|| -> Result<()> {
        let src = read_only(&dir.join(DB_FILE))?;
        let copy_path = folder.join(DB_FILE);
        let text = copy_path.to_str().context("the backup path is not valid UTF-8")?;
        src.execute("VACUUM INTO ?1", [text]).context("copying the database")?;
        let live = counts(&src)?;
        let copy = Connection::open_with_flags(&copy_path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        integrity_ok(&copy)?;
        let copied = counts(&copy)?;
        anyhow::ensure!(copied == live, "the database copy does not match the live data");
        anyhow::ensure!(recorded_version(&copy)? == Some(from), "the copy is not at schema version {from}");
        let profile = dir.join("profile.toml");
        if profile.exists() {
            std::fs::copy(&profile, folder.join("profile.toml")).context("copying the profile")?;
        }
        let manifest = Manifest { from, to, created_ms: ms, verified: true, counts: copied };
        std::fs::write(folder.join(MANIFEST), serde_json::to_vec_pretty(&manifest)?).context("writing the manifest")?;
        Ok(())
    })();
    match made {
        Ok(()) => Ok(folder),
        Err(e) => {
            let _ = std::fs::remove_dir_all(&folder);
            Err(e)
        }
    }
}

fn parse_name(name: &str) -> Option<(u32, u32, u64)> {
    let rest = name.strip_prefix(PREFIX)?.strip_prefix('v')?;
    let (from, rest) = rest.split_once("-to-v")?;
    let (to, ms) = rest.split_once('-')?;
    Some((from.parse().ok()?, to.parse().ok()?, ms.parse().ok()?))
}

/// The pre-update backups, newest first.
pub fn list(dir: &Path) -> Result<Vec<BackupInfo>> {
    let root = dir.join(BACKUPS_DIR);
    let Ok(rd) = std::fs::read_dir(&root) else { return Ok(vec![]) };
    let mut out = vec![];
    for e in rd.filter_map(|e| e.ok()) {
        let name = e.file_name().to_string_lossy().into_owned();
        let Some((from, to, ms)) = parse_name(&name) else { continue };
        let path = e.path();
        let manifest: Option<Manifest> = std::fs::read(path.join(MANIFEST)).ok().and_then(|b| serde_json::from_slice(&b).ok());
        let bytes = std::fs::metadata(path.join(DB_FILE)).map(|m| m.len()).unwrap_or(0);
        out.push(BackupInfo { name, from, to, created_ms: manifest.as_ref().map_or(ms, |m| m.created_ms), verified: manifest.is_some_and(|m| m.verified), bytes });
    }
    out.sort_by(|a, b| b.created_ms.cmp(&a.created_ms).then_with(|| b.to.cmp(&a.to)).then_with(|| b.name.cmp(&a.name)));
    Ok(out)
}

/// Keep the `keep` newest pre-update backups.
pub fn prune(dir: &Path, keep: usize) {
    if let Ok(all) = list(dir) {
        for old in all.into_iter().skip(keep) {
            let _ = std::fs::remove_dir_all(dir.join(BACKUPS_DIR).join(old.name));
        }
    }
}

/// The backup folder for `name`, refusing anything that is not a pre-update backup's name.
fn folder(dir: &Path, name: &str) -> Result<PathBuf> {
    if parse_name(name).is_none() || name.contains('/') || name.contains('\\') || name.contains("..") {
        bail!("{name:?} is not a pre-update backup");
    }
    let f = dir.join(BACKUPS_DIR).join(name);
    anyhow::ensure!(f.join(DB_FILE).is_file(), "the backup {name} has no database");
    Ok(f)
}

/// Check a backup now: it opens, passes SQLite's integrity check, and matches its manifest.
pub fn verify(dir: &Path, name: &str) -> Result<Verified> {
    let f = folder(dir, name)?;
    let conn = Connection::open_with_flags(f.join(DB_FILE), OpenFlags::SQLITE_OPEN_READ_ONLY).context("opening the backup")?;
    integrity_ok(&conn)?;
    let now = counts(&conn)?;
    if let Some(m) = std::fs::read(f.join(MANIFEST)).ok().and_then(|b| serde_json::from_slice::<Manifest>(&b).ok()) {
        anyhow::ensure!(m.counts == now, "the backup changed since it was made");
    }
    let schema_version = recorded_version(&conn)?.context("the backup has no schema version")?;
    Ok(Verified { name: name.to_string(), schema_version, tables: now.len(), rows: now.values().sum() })
}

/// Stage `name` to replace the database on the next open (after verifying it).
pub fn stage_restore(dir: &Path, name: &str) -> Result<Verified> {
    let v = verify(dir, name)?;
    std::fs::write(dir.join(RESTORE_FILE), serde_json::to_vec(&serde_json::json!({ "name": name }))?).context("staging the restore")?;
    Ok(v)
}

/// The staged restore's backup name, if any.
pub fn pending_restore(dir: &Path) -> Option<String> {
    let b = std::fs::read(dir.join(RESTORE_FILE)).ok()?;
    let v: serde_json::Value = serde_json::from_slice(&b).ok()?;
    v.get("name")?.as_str().map(str::to_string)
}

/// True when nothing else has `db` open: an exclusive lock is granted only then (an open WAL
/// connection, such as a long-lived `resume mcp`, holds a shared lock on the file). The test
/// connection checkpoints and closes before returning, so the files can be moved right after.
fn no_other_connection(db: &Path) -> bool {
    if !db.exists() {
        return true;
    }
    let Ok(conn) = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_WRITE) else { return false };
    let locked = conn.busy_timeout(std::time::Duration::from_millis(200)).is_ok()
        && conn.pragma_update(None, "locking_mode", "EXCLUSIVE").is_ok()
        && conn.execute_batch("BEGIN EXCLUSIVE; COMMIT;").is_ok();
    let _ = conn.close();
    locked
}

/// Apply a staged restore (no connection may be open): the current database and its WAL move to
/// `backups/replaced-<ms>/`, then the backup's copy becomes the database. Returns the name restored.
pub fn apply_pending_restore(dir: &Path) -> Result<Option<String>> {
    let Some(name) = pending_restore(dir) else { return Ok(None) };
    // Never under another process's running server (a `resume mcp` while `resume serve` waits
    // for its restart): only an unlocked folder or this process's own server swaps the database.
    if let Ok(Some(h)) = super::lock::holder(dir) {
        if h.pid != std::process::id() {
            eprintln!("A restore from {name} is staged; it runs when the server on this folder restarts");
            return Ok(None);
        }
    }
    if !no_other_connection(&dir.join(DB_FILE)) {
        eprintln!("A restore from {name} is staged; it runs once no other process (such as `resume mcp`) has the database open");
        return Ok(None);
    }
    let src = folder(dir, &name)?.join(DB_FILE);
    let kept = dir.join(BACKUPS_DIR).join(format!("replaced-{:013}", crate::tracker::now_ms()));
    std::fs::create_dir_all(&kept).with_context(|| format!("creating {}", kept.display()))?;
    for suffix in ["", "-wal", "-shm"] {
        let f = dir.join(format!("{DB_FILE}{suffix}"));
        if f.exists() {
            std::fs::rename(&f, kept.join(format!("{DB_FILE}{suffix}"))).with_context(|| format!("moving {} aside", f.display()))?;
        }
    }
    std::fs::copy(&src, dir.join(DB_FILE)).with_context(|| format!("restoring {name}"))?;
    std::fs::remove_file(dir.join(RESTORE_FILE)).context("clearing the staged restore")?;
    eprintln!("Restored the database from the pre-update backup {name}; the replaced one is in {}", kept.display());
    Ok(Some(name))
}
