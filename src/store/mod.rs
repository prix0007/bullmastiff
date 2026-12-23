//! Local SQLite store (`data/resume.db`): WAL, foreign keys on, schema managed by numbered
//! migrations (see [`migrations`]), and one typed repository per aggregate.
//!
//! A [`Store`] owns one connection. Open one per thread (or guard it with a mutex); WAL lets many
//! readers run alongside one writer, and `busy_timeout` makes concurrent writers wait their turn.
//!
//! Every multi-statement write runs inside [`Store::transaction`]-style atomic blocks, which nest:
//! repository calls made inside `store.transaction(|s| ...)` join the outer transaction.
//!
//! [`tracker`] is the in-memory application tracker written through to [`Applications`].
//!
//! Names to watch: the repositories `store::jobs`, `store::outreach` and `store::overrides` are
//! not the domain modules `crate::jobs`, `crate::outreach` (mail) and `crate::overrides` (core).
//! Inside `store/`, a bare or `super::` path to one of these means the repository.

pub mod ai_usage;
pub mod app_mail;
pub mod applications;
pub mod apply;
pub mod assistant;
pub mod audit;
pub mod backup_zip;
pub mod chats;
pub mod companies;
pub mod documents;
pub mod import;
pub mod jobs;
pub mod learning;
pub mod letters;
pub mod lock;
pub mod library;
pub mod mail_decisions;
pub mod migrations;
pub mod missions;
pub mod outreach;
pub mod perms;
pub mod overrides;
pub mod pre_update;
pub mod privacy;
pub mod rerank;
pub mod restore;
pub mod scheduler;
pub mod settings;
pub mod tracker;

pub use applications::Applications;
pub use apply::ApplyAttempts;
pub use assistant::{AssistantThreads, SavedThread, ThreadSummary};
pub use audit::AuditRepo;
pub use chats::Chats;
pub use documents::Documents;
pub use jobs::{Jobs, Shortlist};
pub use learning::LearningRepo;
pub use letters::Letters;
pub use library::Library;
pub use outreach::OutreachRepo;
pub use overrides::{OverridesRepo, ProfileBackup, ProfileBackups};
pub use rerank::RerankRepo;
pub use scheduler::SchedulerRepo;
pub use settings::{AccountRepo, PreferencesRepo, Settings, Watchlist};

use anyhow::{Context, Result};
use rusqlite::types::Type;
use rusqlite::{Connection, Row};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// How long a writer waits for another connection's write lock before giving up.
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

pub struct Store {
    conn: Connection,
}

impl Store {
    /// Open (creating the file and its directory if needed), configure and migrate.
    pub fn open(path: &Path) -> Result<Store> {
        Self::open_with(path, migrations::MIGRATIONS)
    }

    /// [`Store::open`] with a given migration list (tests simulate a newer build with it).
    pub fn open_with(path: &Path, list: &[migrations::Migration]) -> Result<Store> {
        if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
            perms::create_private_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
        }
        let conn = Connection::open(path).with_context(|| format!("opening {}", path.display()))?;
        Self::init_with(conn, list).with_context(|| format!("preparing {}", path.display()))
    }

    /// A private, fully migrated in-memory database (tests and dry runs).
    pub fn open_in_memory() -> Result<Store> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Store> {
        Self::init_with(conn, migrations::MIGRATIONS)
    }

    fn init_with(mut conn: Connection, list: &[migrations::Migration]) -> Result<Store> {
        // The timeout comes first so switching to WAL also waits for other connections.
        conn.busy_timeout(BUSY_TIMEOUT)?;
        let mode: String = conn.pragma_update_and_check(None, "journal_mode", "WAL", |r| r.get(0))?;
        // In-memory databases report "memory"; a file that can't use WAL would make readers wait on writers.
        if !mode.eq_ignore_ascii_case("wal") && !mode.eq_ignore_ascii_case("memory") {
            anyhow::bail!("SQLite could not switch to WAL (journal_mode is {mode:?}); keep the data directory on a local disk");
        }
        // FULL keeps the durability the JSON files had (fsync on every commit); writes are rare.
        conn.pragma_update(None, "synchronous", "FULL")?;
        // Migrations run with foreign keys off (see migrations::apply); they are enforced from here on.
        migrations::apply(&mut conn, list)?;
        conn.pragma_update(None, "foreign_keys", true)?;
        Ok(Store { conn })
    }

    /// The raw connection, for queries no repository covers yet (and tests).
    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    /// Highest applied migration version (0 for an empty database).
    pub fn schema_version(&self) -> Result<u32> {
        Ok(self.conn.query_row("SELECT COALESCE(MAX(version), 0) FROM schema_migrations", [], |r| r.get(0))?)
    }

    /// Applied migrations as (version, name), oldest first.
    pub fn applied_migrations(&self) -> Result<Vec<(u32, String)>> {
        let mut stmt = self.conn.prepare("SELECT version, name FROM schema_migrations ORDER BY version")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Run `f` without waiting for another connection's write lock: a busy database fails at
    /// once (see [`is_busy`]) instead of after the usual timeout.
    pub fn without_waiting<T>(&self, f: impl FnOnce(&Store) -> Result<T>) -> Result<T> {
        self.conn.busy_timeout(Duration::ZERO)?;
        let out = f(self);
        self.conn.busy_timeout(BUSY_TIMEOUT)?;
        out
    }

    /// Run `f` atomically: everything it writes commits together, or nothing does (on `Err` or panic).
    pub fn transaction<T>(&self, f: impl FnOnce(&Store) -> Result<T>) -> Result<T> {
        atomically(&self.conn, || f(self))
    }

    pub fn applications(&self) -> Applications<'_> {
        Applications::new(&self.conn)
    }
    pub fn documents(&self) -> Documents<'_> {
        Documents::new(&self.conn)
    }
    pub fn account(&self) -> AccountRepo<'_> {
        AccountRepo::new(&self.conn)
    }
    pub fn ai_usage(&self) -> ai_usage::AiUsageRepo<'_> {
        ai_usage::AiUsageRepo::new(&self.conn)
    }
    pub fn settings(&self) -> Settings<'_> {
        Settings::new(&self.conn)
    }
    pub fn assistant_threads(&self) -> AssistantThreads<'_> {
        AssistantThreads::new(&self.conn)
    }
    pub fn preferences(&self) -> PreferencesRepo<'_> {
        PreferencesRepo::new(&self.conn)
    }
    pub fn watchlist(&self) -> Watchlist<'_> {
        Watchlist::new(&self.conn)
    }
    pub fn outreach(&self) -> OutreachRepo<'_> {
        OutreachRepo::new(&self.conn)
    }
    pub fn letters(&self) -> Letters<'_> {
        Letters::new(&self.conn)
    }
    /// The read-only documents library (generated documents, letters and emails in one list).
    pub fn library(&self) -> Library<'_> {
        Library::new(&self.conn)
    }
    pub fn chats(&self) -> Chats<'_> {
        Chats::new(&self.conn)
    }
    pub fn overrides(&self) -> OverridesRepo<'_> {
        OverridesRepo::new(&self.conn)
    }
    pub fn backups(&self) -> ProfileBackups<'_> {
        ProfileBackups::new(&self.conn)
    }
    pub fn shortlist(&self) -> Shortlist<'_> {
        Shortlist::new(&self.conn)
    }
    pub fn jobs(&self) -> Jobs<'_> {
        Jobs::new(&self.conn)
    }
    pub fn learning(&self) -> LearningRepo<'_> {
        LearningRepo::new(&self.conn)
    }
    pub fn rerank(&self) -> RerankRepo<'_> {
        RerankRepo::new(&self.conn)
    }
    pub fn scheduler(&self) -> SchedulerRepo<'_> {
        SchedulerRepo::new(&self.conn)
    }
    pub fn audit(&self) -> AuditRepo<'_> {
        AuditRepo::new(&self.conn)
    }
    pub fn app_mail(&self) -> app_mail::AppMailRepo<'_> {
        app_mail::AppMailRepo::new(&self.conn)
    }
    pub fn mail_decisions(&self) -> mail_decisions::MailDecisionsRepo<'_> {
        mail_decisions::MailDecisionsRepo::new(&self.conn)
    }
    pub fn apply_attempts(&self) -> ApplyAttempts<'_> {
        ApplyAttempts::new(&self.conn)
    }
    pub fn companies(&self) -> companies::Companies<'_> {
        companies::Companies::new(&self.conn)
    }
    pub fn index_sources(&self) -> companies::IndexSources<'_> {
        companies::IndexSources::new(&self.conn)
    }
    pub fn index_runs(&self) -> companies::IndexRuns<'_> {
        companies::IndexRuns::new(&self.conn)
    }
}

/// The error is another connection holding the write lock.
pub fn is_busy(e: &anyhow::Error) -> bool {
    e.chain().any(|c| {
        c.downcast_ref::<rusqlite::Error>()
            .is_some_and(|r| matches!(r.sqlite_error_code(), Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked)))
    })
}

/// One [`Store`] shared by the server's stages and the build engine: a single connection behind a
/// mutex. The lock is held for one repository call or transaction at a time and never while
/// taking another lock, so it can't deadlock with the stages' own locks.
#[derive(Clone)]
pub struct SharedStore(Arc<Mutex<Store>>);

impl SharedStore {
    pub fn new(store: Store) -> Self {
        SharedStore(Arc::new(Mutex::new(store)))
    }

    /// Open (creating and migrating) the database at `path`.
    pub fn open(path: &Path) -> Result<Self> {
        Ok(Self::new(Store::open(path)?))
    }

    /// [`SharedStore::open`] with a given migration list.
    pub fn open_with(path: &Path, list: &[migrations::Migration]) -> Result<Self> {
        Ok(Self::new(Store::open_with(path, list)?))
    }

    /// A private in-memory database (tests).
    pub fn in_memory() -> Result<Self> {
        Ok(Self::new(Store::open_in_memory()?))
    }

    /// Run `f` with the store. A panic inside an earlier call rolled its transaction back while
    /// unwinding, so a poisoned lock still guards a consistent connection and is recovered.
    pub fn with<T>(&self, f: impl FnOnce(&Store) -> Result<T>) -> Result<T> {
        let store = self.0.lock().unwrap_or_else(|e| e.into_inner());
        f(&store)
    }
}

impl std::fmt::Debug for SharedStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SharedStore")
    }
}

/// Rolls back an unfinished transaction or savepoint when dropped (error paths and panics).
struct TxGuard<'a> {
    conn: &'a Connection,
    nested: bool,
    done: bool,
}

impl TxGuard<'_> {
    fn finish(mut self) -> Result<()> {
        let sql = if self.nested { "RELEASE store_sp" } else { "COMMIT" };
        self.conn.execute_batch(sql)?;
        self.done = true;
        Ok(())
    }
}

impl Drop for TxGuard<'_> {
    fn drop(&mut self) {
        if !self.done {
            let sql = if self.nested { "ROLLBACK TO store_sp; RELEASE store_sp" } else { "ROLLBACK" };
            let _ = self.conn.execute_batch(sql);
        }
    }
}

/// Run `f` in a write transaction (`BEGIN IMMEDIATE`, so it never deadlocks upgrading a read lock),
/// or in a savepoint when a transaction is already open on this connection.
pub(crate) fn atomically<T>(conn: &Connection, f: impl FnOnce() -> Result<T>) -> Result<T> {
    let nested = !conn.is_autocommit();
    conn.execute_batch(if nested { "SAVEPOINT store_sp" } else { "BEGIN IMMEDIATE" })?;
    let guard = TxGuard { conn, nested, done: false };
    let out = f()?;
    guard.finish()?;
    Ok(out)
}

/// Run a multi-query read against one consistent snapshot (a deferred read transaction, which
/// takes no write lock), or inside the transaction already open on this connection.
pub(crate) fn snapshot<T>(conn: &Connection, f: impl FnOnce() -> Result<T>) -> Result<T> {
    if !conn.is_autocommit() {
        return f();
    }
    conn.execute_batch("BEGIN DEFERRED")?;
    let guard = TxGuard { conn, nested: false, done: false };
    let out = f()?;
    guard.finish()?;
    Ok(out)
}

// ------------------------------------------------------------------ write-through helpers

/// What changed in a list of records between two in-memory states, matched by id: the records to
/// insert (in list order), the ones to update, and the ids that are gone.
pub(crate) struct Changes<'a, T> {
    pub added: Vec<&'a T>,
    pub changed: Vec<&'a T>,
    pub removed: Vec<&'a str>,
}

/// Compare `before` and `after` by id; a record counts as changed when its JSON form differs.
pub(crate) fn changes<'a, T: Serialize>(before: &'a [T], after: &'a [T], id: impl Fn(&T) -> &str) -> Result<Changes<'a, T>> {
    let old: std::collections::HashMap<&str, &T> = before.iter().map(|x| (id(x), x)).collect();
    let new: std::collections::HashSet<&str> = after.iter().map(&id).collect();
    let mut c = Changes { added: vec![], changed: vec![], removed: vec![] };
    for x in after {
        match old.get(id(x)) {
            None => c.added.push(x),
            Some(prev) if serde_json::to_value(prev)? != serde_json::to_value(x)? => c.changed.push(x),
            Some(_) => {}
        }
    }
    c.removed = before.iter().map(&id).filter(|k| !new.contains(k)).collect();
    Ok(c)
}

// ------------------------------------------------------------------ column helpers

fn conversion_error(idx: usize, e: impl std::error::Error + Send + Sync + 'static) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(idx, Type::Text, Box::new(e))
}

/// Read a JSON text column into `T`.
pub(crate) fn json_col<T: DeserializeOwned>(row: &Row, idx: usize) -> rusqlite::Result<T> {
    let raw: String = row.get(idx)?;
    serde_json::from_str(&raw).map_err(|e| conversion_error(idx, e))
}

/// Read a text column holding a serde enum's name (e.g. "follow_up") into the enum.
pub(crate) fn enum_col<T: DeserializeOwned>(row: &Row, idx: usize) -> rusqlite::Result<T> {
    let raw: String = row.get(idx)?;
    serde_json::from_value(Value::String(raw)).map_err(|e| conversion_error(idx, e))
}

/// A serde enum's name as stored in text columns.
pub(crate) fn enum_name<T: Serialize>(v: &T) -> Result<String> {
    match serde_json::to_value(v)? {
        Value::String(s) => Ok(s),
        other => anyhow::bail!("expected a unit enum, got {other}"),
    }
}

pub(crate) fn to_json<T: Serialize + ?Sized>(v: &T) -> Result<String> {
    Ok(serde_json::to_string(v)?)
}

/// Paths are stored as text; the JSON files had the same UTF-8 requirement.
pub(crate) fn path_text(p: &Path) -> Result<&str> {
    p.to_str().with_context(|| format!("path is not valid UTF-8: {}", p.display()))
}
