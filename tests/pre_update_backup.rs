//! desktop-shell-macos 4.1 (design D7): a verified backup before every schema migration.
//!
//! A "next version" is simulated with synthetic migrations appended to the real list, so the test
//! build opens an older database exactly as an updated app would. Every test uses its own temp
//! data folder; nothing touches `data/`.

use resume::store::import::{self, open_data_dir, open_data_dir_migrating};
use resume::store::migrations::{Migration, MIGRATIONS};
use resume::store::pre_update;
use rusqlite::Connection;
use std::path::{Path, PathBuf};

/// The real migrations plus `extra` synthetic ones (V<n+1>, V<n+2>, ...).
fn next_list(extra: usize) -> &'static [Migration] {
    let mut list = MIGRATIONS.to_vec();
    let base = MIGRATIONS.len() as u32;
    for i in 1..=extra as u32 {
        let v = base + i;
        let name: &'static str = Box::leak(format!("synthetic_next_{v}").into_boxed_str());
        let sql: &'static str = Box::leak(format!("CREATE TABLE synthetic_next_{v} (x INTEGER)").into_boxed_str());
        list.push(Migration { version: v, name, sql });
    }
    Box::leak(list.into_boxed_slice())
}

fn newest() -> u32 {
    MIGRATIONS.last().unwrap().version
}

/// A data folder with a database at the current schema and one setting in it.
fn older_folder() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(data.join("profile.toml"), "# Jordan Sample\n").unwrap();
    let opened = open_data_dir(&data).unwrap();
    opened.store.with(|s| s.settings().set("probe", &serde_json::json!("before the update"))).unwrap();
    drop(opened);
    (dir, data)
}

fn pre_update_dirs(data: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(data.join("backups"))
        .map(|rd| rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.starts_with("pre-update-")).collect())
        .unwrap_or_default();
    v.sort();
    v
}

fn has_table(db: &Path, table: &str) -> bool {
    let c = Connection::open(db).unwrap();
    c.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)", [table], |r| r.get(0)).unwrap()
}

#[test]
fn opening_an_older_database_backs_it_up_verified_before_migrating() {
    let (_t, data) = older_folder();
    let next = newest() + 1;
    let opened = open_data_dir_migrating(&data, next_list(1)).unwrap();
    drop(opened);
    let dirs = pre_update_dirs(&data);
    assert_eq!(dirs.len(), 1, "{dirs:?}");
    let name = &dirs[0];
    assert!(name.starts_with(&format!("pre-update-v{}-to-v{next}-", newest())), "{name}");
    let backup = data.join("backups").join(name);
    // The copy is the database as it was before the migration, with its data.
    let copy = backup.join(import::DB_FILE);
    assert!(!has_table(&copy, &format!("synthetic_next_{next}")), "the backup was taken after migrating");
    let c = Connection::open(&copy).unwrap();
    let probe: String = c.query_row("SELECT value FROM settings WHERE key = 'probe'", [], |r| r.get(0)).unwrap();
    assert!(probe.contains("before the update"));
    assert!(backup.join("profile.toml").exists());
    // Verified, and recorded as such.
    let listed = pre_update::list(&data).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!((listed[0].from, listed[0].to), (newest(), next));
    assert!(listed[0].verified);
    pre_update::verify(&data, name).unwrap();
    // The live database was migrated.
    assert!(has_table(&data.join(import::DB_FILE), &format!("synthetic_next_{next}")));
}

#[cfg(unix)]
#[test]
fn a_failing_backup_refuses_to_migrate() {
    use std::os::unix::fs::PermissionsExt;
    let (_t, data) = older_folder();
    let backups = data.join("backups");
    std::fs::create_dir_all(&backups).unwrap();
    std::fs::set_permissions(&backups, std::fs::Permissions::from_mode(0o555)).unwrap();
    let result = open_data_dir_migrating(&data, next_list(1));
    std::fs::set_permissions(&backups, std::fs::Permissions::from_mode(0o755)).unwrap();
    let err = match result {
        Ok(_) => panic!("migrated without a backup"),
        Err(e) => e,
    };
    assert!(format!("{err:#}").contains(pre_update::BACKUP_FAILED), "{err:#}");
    assert_eq!(pre_update::BACKUP_FAILED, "Couldn't back up before updating. Free some disk space and reopen.");
    assert!(!has_table(&data.join(import::DB_FILE), &format!("synthetic_next_{}", newest() + 1)), "migrated anyway");
}

#[test]
fn retention_keeps_the_four_newest() {
    let (_t, data) = older_folder();
    for k in 1..=5 {
        drop(open_data_dir_migrating(&data, next_list(k)).unwrap());
    }
    let dirs = pre_update_dirs(&data);
    assert_eq!(dirs.len(), pre_update::KEEP, "{dirs:?}");
    assert_eq!(pre_update::KEEP, 4);
    // The oldest (from the current schema) went; the newest (to +5) stayed.
    let from_now = format!("pre-update-v{}-to-", newest());
    assert!(!dirs.iter().any(|d| d.starts_with(&from_now)), "{dirs:?}");
    let to_last = format!("-to-v{}-", newest() + 5);
    assert!(dirs.iter().any(|d| d.contains(&to_last)), "{dirs:?}");
}

#[test]
fn a_fresh_database_makes_no_backup() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    drop(open_data_dir_migrating(&data, next_list(1)).unwrap());
    assert!(pre_update_dirs(&data).is_empty());
    // And an up-to-date one makes none either.
    drop(open_data_dir_migrating(&data, next_list(1)).unwrap());
    assert!(pre_update_dirs(&data).is_empty());
}

#[test]
fn a_staged_restore_replaces_the_database_on_the_next_open() {
    let (_t, data) = older_folder();
    drop(open_data_dir_migrating(&data, next_list(1)).unwrap());
    let name = pre_update_dirs(&data).remove(0);
    // A change made after the update, which the restore rolls back.
    let opened = open_data_dir_migrating(&data, next_list(1)).unwrap();
    opened.store.with(|s| s.settings().set("probe", &serde_json::json!("after the update"))).unwrap();
    drop(opened);
    assert!(pre_update::stage_restore(&data, "../escape").is_err(), "names outside backups/ are refused");
    pre_update::stage_restore(&data, &name).unwrap();
    assert_eq!(pre_update::pending_restore(&data).as_deref(), Some(name.as_str()));
    let opened = open_data_dir(&data).unwrap();
    let probe = opened.store.with(|s| s.settings().get("probe")).unwrap().unwrap();
    assert_eq!(probe, serde_json::json!("before the update"));
    drop(opened);
    assert!(pre_update::pending_restore(&data).is_none());
    // The replaced database is kept, not deleted.
    let kept = std::fs::read_dir(data.join("backups")).unwrap().filter_map(|e| e.ok()).any(|e| e.file_name().to_string_lossy().starts_with("replaced-"));
    assert!(kept, "the replaced database was not kept");
}

/// A staged restore never swaps the database under another process's running server.
#[test]
fn a_staged_restore_waits_while_another_process_holds_the_folder() {
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};
    let (_t, data) = older_folder();
    drop(open_data_dir_migrating(&data, next_list(1)).unwrap());
    let name = pre_update_dirs(&data).remove(0);
    pre_update::stage_restore(&data, &name).unwrap();
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["restore_lock_child", "--exact", "--nocapture", "--test-threads=1"])
        .env("BM_RESTORE_LOCK_DIR", &data)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut line = String::new();
    let mut r = BufReader::new(child.stdout.take().unwrap());
    while !line.contains("HELD") {
        line.clear();
        if r.read_line(&mut line).unwrap() == 0 {
            break;
        }
    }
    assert_eq!(pre_update::apply_pending_restore(&data).unwrap(), None, "applied under another server");
    assert!(pre_update::pending_restore(&data).is_some());
    child.kill().unwrap();
    child.wait().unwrap();
    assert_eq!(pre_update::apply_pending_restore(&data).unwrap().as_deref(), Some(name.as_str()));
}

#[test]
fn restore_lock_child() {
    let Some(dir) = std::env::var_os("BM_RESTORE_LOCK_DIR") else { return };
    let _held = resume::store::lock::DataLock::acquire(Path::new(&dir), resume::store::lock::LockKind::Serve).unwrap();
    println!("HELD");
    std::thread::sleep(std::time::Duration::from_secs(60));
}

/// A staged restore never moves the database under an open connection (a running `resume mcp`
/// keeps one without the data lock); it waits for the next open with no other connection.
#[test]
fn a_staged_restore_waits_while_another_connection_is_open() {
    let (_t, data) = older_folder();
    drop(open_data_dir_migrating(&data, next_list(1)).unwrap());
    let name = pre_update_dirs(&data).remove(0);
    // A long-lived reader/writer like `resume mcp`, opened before the restore is staged.
    let other = open_data_dir_migrating(&data, next_list(1)).unwrap();
    other.store.with(|s| s.settings().set("probe", &serde_json::json!("from the other process"))).unwrap();
    pre_update::stage_restore(&data, &name).unwrap();
    assert_eq!(pre_update::apply_pending_restore(&data).unwrap(), None, "swapped under an open connection");
    assert!(pre_update::pending_restore(&data).is_some(), "the staged restore was lost");
    // The open connection still writes to the live database, not a moved-aside copy.
    other.store.with(|s| s.settings().set("probe", &serde_json::json!("still live"))).unwrap();
    let live = Connection::open(data.join("resume.db")).unwrap();
    let probe: String = live.query_row("SELECT value FROM settings WHERE key = 'probe'", [], |r| r.get(0)).unwrap();
    assert!(probe.contains("still live"), "the live database missed the write: {probe}");
    drop(live);
    drop(other);
    assert_eq!(pre_update::apply_pending_restore(&data).unwrap().as_deref(), Some(name.as_str()));
}

/// Another process holding a write transaction must not block (or fail) an open with no
/// migration pending: no lock is taken when nothing needs a backup.
#[test]
fn an_open_with_nothing_pending_does_not_wait_for_a_writer() {
    let (_t, data) = older_folder();
    let writer = Connection::open(data.join(import::DB_FILE)).unwrap();
    writer.execute_batch("BEGIN IMMEDIATE").unwrap();
    let started = std::time::Instant::now();
    let made = pre_update::backup_if_pending(&data, MIGRATIONS);
    let waited = started.elapsed();
    writer.execute_batch("ROLLBACK").unwrap();
    assert_eq!(made.unwrap(), None);
    assert!(waited < std::time::Duration::from_secs(2), "waited {waited:?} for a writer with nothing pending");
}

/// When a backup is pending but another process keeps the write lock, the message says the
/// folder is busy, not that the disk is full.
#[test]
fn a_busy_folder_is_not_reported_as_a_full_disk() {
    let (_t, data) = older_folder();
    let writer = Connection::open(data.join(import::DB_FILE)).unwrap();
    writer.execute_batch("BEGIN IMMEDIATE").unwrap();
    let err = pre_update::backup_if_pending(&data, next_list(1)).unwrap_err();
    writer.execute_batch("ROLLBACK").unwrap();
    let shown = err.to_string();
    assert!(shown.contains("busy"), "{err:#}");
    assert!(!shown.contains("disk space"));
    assert!(pre_update_dirs(&data).is_empty());
}
