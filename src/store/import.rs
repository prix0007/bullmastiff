//! First-start import of the JSON data directory (`tracker.json`, `outreach.json`, `lor.json`,
//! `account.json`, `settings.json`, `mail.json`, `job_search.json`, `watchlist.txt`, `chats/` and
//! `overrides/`) into `resume.db`.
//!
//! The import runs once: when the data directory has JSON data and no database yet. Everything is
//! written in one transaction into a temporary database, read back and compared with the sources
//! (counts per type and the records themselves), and only then renamed to `resume.db`, so a failed
//! or interrupted import never leaves a database that would stop the next start from importing.
//! The JSON files are only ever read: they stay behind, unchanged, as the backup.
//!
//! Records the app itself never used are skipped and listed with a reason in `import-report.json`:
//! a conversation for a deleted resume, files under names the app never read, empty files it would
//! have deleted, files it read as empty because they were broken (chats, settings.json,
//! job_search.json, watchlist.txt), and events beyond the tracker's history limit. Anything else
//! that doesn't import exactly refuses to start, as the app did with those files broken.
//!
//! One import runs at a time per data directory (the directory is locked). The database keeps a
//! copy of the report (written back if the file goes missing), and once the report exists a
//! missing database is an error, never a silent re-import of old data or an empty start.

use super::{SharedStore, Store};
use crate::account_api::Account;
use crate::jobsearch::Listing;
use crate::lor::{Letter, Recommender};
use crate::outreach::{Contact, Email, Reply};
use crate::outreach_api::{MailSettings, MAIL_SETTINGS_KEY};
use crate::overrides::{key as overrides_key, Overrides};
use crate::tracker::{now_ms, Application, Event, MAX_EVENTS};
use anyhow::{bail, Context, Result};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::path::Path;

/// The database file inside the data directory.
pub const DB_FILE: &str = "resume.db";
/// Written next to the database after an import.
pub const REPORT_FILE: &str = "import-report.json";
/// Where the import is built before it is renamed to [`DB_FILE`].
const IMPORTING: &str = "resume.db.importing";
/// The store setting that keeps a copy of the report, so a lost report file can be written again.
pub const IMPORT_REPORT_KEY: &str = "import_report";

/// Every JSON source the import reads (files, or directories of files).
const SOURCES: &[&str] =
    &["tracker.json", "outreach.json", "lor.json", "account.json", "settings.json", "mail.json", "job_search.json", "watchlist.txt", "chats", "overrides"];

/// Settings keys other types are stored under; settings.json must not overwrite them.
const RESERVED_SETTINGS: &[&str] = &[MAIL_SETTINGS_KEY, "watchlist", "outreach.inbox_cursor_ms", IMPORT_REPORT_KEY];

/// An opened data directory.
pub struct DataDir {
    pub store: SharedStore,
    /// The data lock (desktop-shell-macos D3), held by a server; None for read-only opens.
    pub lock: Option<super::lock::DataLock>,
    /// The import that ran on this start (None when the database already existed or there was no JSON).
    pub imported: Option<ImportReport>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ImportReport {
    pub imported_ms: u64,
    pub data_dir: String,
    pub database: String,
    /// Every type's records were read back from the database and matched the sources.
    pub verified: bool,
    /// Per type: where it came from and how many records were found, imported and skipped.
    pub types: BTreeMap<String, TypeReport>,
}

/// Counts that detail another type's records (events of applications, messages of chats).
const DETAIL_TYPES: &[&str] = &["application_events", "chat_messages"];

impl ImportReport {
    /// One line for the start-up message, e.g. "3 applications, 2 contacts, ... (1 skipped)".
    pub fn summary(&self) -> String {
        let parts: Vec<String> = self
            .types
            .iter()
            .filter(|(k, t)| t.imported > 0 && !DETAIL_TYPES.contains(&k.as_str()))
            .map(|(k, t)| format!("{} {k}", t.imported))
            .collect();
        let skipped: usize = self.types.values().map(|t| t.skipped.len()).sum();
        let list = if parts.is_empty() { "nothing".to_string() } else { parts.join(", ") };
        format!("{list} ({skipped} skipped)")
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TypeReport {
    /// File (or directory, ending in `/`) inside the data directory.
    pub source: String,
    pub found: usize,
    pub imported: usize,
    pub skipped: Vec<Skipped>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Skipped {
    pub item: String,
    pub reason: String,
}

/// Open the data directory's database, importing the JSON data first when there is no database yet.
///
/// Fails (and the server must not start) when a source can't be read or doesn't import exactly;
/// the error names the file or type, and no database or report is left behind. Also fails when the
/// database is missing after an earlier import, rather than bringing back the old JSON data.
pub fn open_data_dir(dir: &Path) -> Result<DataDir> {
    open_data_dir_migrating(dir, super::migrations::MIGRATIONS)
}

/// [`open_data_dir`] for a server: the data lock is taken first and kept in the returned
/// [`DataDir`]; a folder another server holds fails with [`super::lock::AlreadyRunning`].
pub fn open_data_dir_locked(dir: &Path, kind: super::lock::LockKind) -> Result<DataDir> {
    let lock = super::lock::DataLock::acquire(dir, kind)?;
    let mut data = open_data_dir(dir)?;
    data.lock = Some(lock);
    Ok(data)
}

/// [`open_data_dir`] with a given migration list (tests simulate the next version with it).
pub fn open_data_dir_migrating(dir: &Path, migrations: &[super::migrations::Migration]) -> Result<DataDir> {
    // A restore staged in Settings (desktop-shell-macos D7) runs before anything opens the database.
    super::pre_update::apply_pending_restore(dir)?;
    let db = dir.join(DB_FILE);
    if db.exists() {
        return opened(dir, None, migrations);
    }
    // No database: never create one in place of one that was lost, or next to a stray journal.
    let json = has_json(dir)?;
    refuse_lost_database(dir, json)?;
    refuse_stray_journal(dir)?;
    if !json {
        return opened(dir, None, migrations);
    }
    // One import at a time: another start on this directory waits here, then finds the database.
    let lock = std::fs::File::open(dir).with_context(|| format!("opening {}", dir.display()))?;
    lock.lock().with_context(|| format!("locking {} for the import", dir.display()))?;
    if db.exists() {
        return opened(dir, None, migrations);
    }
    refuse_lost_database(dir, true)?;
    refuse_stray_journal(dir)?;
    let report = import(dir).with_context(|| {
        format!(
            "importing the JSON data in {} failed; nothing was imported, the JSON files are unchanged and {DB_FILE} was not created",
            dir.display()
        )
    })?;
    let data = opened(dir, Some(report), migrations)?;
    if let Some(r) = &data.imported {
        // Counts only: the summary names types, never records.
        let summary = format!("Imported the JSON data directory: {}", r.summary());
        data.store.with(|s| s.audit().record(super::audit::AuditKind::Import, &summary, None))?;
    }
    Ok(data)
}

/// Open the database in place. A database made by an import keeps a copy of its report: if the
/// report file is missing (a crash right after the import, say) it is written again, so the
/// lost-database guard keeps working.
fn opened(dir: &Path, imported: Option<ImportReport>, migrations: &[super::migrations::Migration]) -> Result<DataDir> {
    // D7: pending migrations on an existing database wait for a verified backup (or are refused).
    super::pre_update::backup_if_pending(dir, migrations)?;
    let store = SharedStore::open_with(&dir.join(DB_FILE), migrations)?;
    if !dir.join(REPORT_FILE).exists() {
        // The stored copy is written back as it is (the guard only needs the file), naming
        // where the data dir is now.
        let stored = match &imported {
            Some(r) => Some(serde_json::to_value(r)?),
            None => store.with(|s| s.settings().get(IMPORT_REPORT_KEY))?,
        };
        if let Some(mut report) = stored {
            if let Some(o) = report.as_object_mut() {
                let (data_dir, database) = report_paths(dir);
                o.insert("data_dir".into(), Value::String(data_dir));
                o.insert("database".into(), Value::String(database));
            }
            write_report(dir, &report)
                .with_context(|| format!("{DB_FILE} was imported from JSON but its {REPORT_FILE} could not be written"))?;
        }
    }
    Ok(DataDir { store, imported, lock: None })
}

/// After an import (the report exists) the database is the only copy of every later change: a
/// missing one must never be replaced, by an empty database or by the old JSON.
fn refuse_lost_database(dir: &Path, json: bool) -> Result<()> {
    if !dir.join(REPORT_FILE).exists() {
        return Ok(());
    }
    let lost = format!(
        "{DB_FILE} is missing from {}, but {REPORT_FILE} shows its JSON data was already imported, so the database held \
         every change made since",
        dir.display()
    );
    if json {
        bail!(
            "{lost}: restore {DB_FILE} (with its -wal file, which holds its latest changes) from a backup; or, to start again \
             from the old JSON files and lose those changes, delete {REPORT_FILE} and any {DB_FILE}-wal or {DB_FILE}-journal file"
        );
    }
    bail!("{lost}, and no JSON files are left to import: restore {DB_FILE} (with its -wal or -journal file) from a backup");
}

/// A journal left by a lost database would be replayed onto a new one (a lone -shm holds no data).
fn refuse_stray_journal(dir: &Path) -> Result<()> {
    let stray: Vec<String> =
        ["-wal", "-journal"].iter().map(|suffix| format!("{DB_FILE}{suffix}")).filter(|name| dir.join(name).exists()).collect();
    let verb = match stray.len() {
        0 => return Ok(()),
        1 => "exists",
        _ => "exist",
    };
    bail!(
        "{} {verb} in {} without {DB_FILE}; restore {DB_FILE} from a backup, or remove {} to start",
        stray.join(" and "),
        dir.display(),
        if stray.len() == 1 { "it" } else { "them" }
    )
}

fn has_json(dir: &Path) -> Result<bool> {
    for name in SOURCES {
        let p = dir.join(name);
        if p.is_file() || (p.is_dir() && !json_files(&p)?.is_empty()) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// `*.json` file names in `dir`, sorted (none when it doesn't exist). Temporary files (`*.tmp`) are not data.
fn json_files(dir: &Path) -> Result<Vec<String>> {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e).with_context(|| format!("reading {}", dir.display())),
    };
    let mut names = vec![];
    for e in entries {
        let e = e?;
        let name = e.file_name().to_string_lossy().into_owned();
        if e.file_type()?.is_file() && name.ends_with(".json") {
            names.push(name);
        }
    }
    names.sort();
    Ok(names)
}

/// Drop guard for the temporary database: its files are removed when it goes out of scope.
struct TempDb<'a>(&'a Path);

impl Drop for TempDb<'_> {
    fn drop(&mut self) {
        let _ = remove_db_files(self.0);
    }
}

/// Build and verify the imported database (with a copy of its report), then move it into place.
/// On failure no database is left behind. The report file is written when the database opens.
fn import(dir: &Path) -> Result<ImportReport> {
    let tmp = dir.join(IMPORTING);
    remove_db_files(&tmp)?;
    // Removes the temporary database however this function ends: an error, a panic, or after the
    // rename (when only harmless side files of the temporary name can remain).
    let _cleanup = TempDb(&tmp);
    let report = build(dir, &tmp)?;
    std::fs::rename(&tmp, dir.join(DB_FILE)).with_context(|| format!("moving the imported database into place as {DB_FILE}"))?;
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(report)
}

/// Import into a fresh database at `tmp`, verified, and fully checkpointed so the main file alone
/// holds everything when it is renamed.
fn build(dir: &Path, tmp: &Path) -> Result<ImportReport> {
    let store = Store::open(tmp)?;
    let report = store.transaction(|s| {
        let mut run = Run { dir, s, types: BTreeMap::new() };
        for (_, step) in STEPS {
            step(&mut run)?;
        }
        let (data_dir, database) = report_paths(dir);
        let report = ImportReport { imported_ms: now_ms(), data_dir, database, verified: true, types: run.types };
        s.settings().set_as(IMPORT_REPORT_KEY, &report)?;
        Ok(report)
    })?;
    let (busy, _, _): (i64, i64, i64) =
        store.conn().query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    if busy != 0 {
        bail!("could not checkpoint the imported database");
    }
    drop(store);
    Ok(report)
}

/// Every import step with the source it reads, in order (chats need the applications first).
type Step = fn(&mut Run<'_>) -> Result<()>;
const STEPS: &[(&str, Step)] = &[
    ("tracker.json", |r| r.tracker()),
    ("outreach.json", |r| r.outreach()),
    ("lor.json", |r| r.lor()),
    ("account.json", |r| r.account()),
    ("settings.json", |r| r.settings()),
    ("mail.json", |r| r.mail()),
    ("job_search.json", |r| r.shortlist()),
    ("watchlist.txt", |r| r.watchlist()),
    ("chats/", |r| r.chats()),
    ("overrides/", |r| r.overrides()),
];

/// What the first-start import would do with a data directory ([`dry_run`]).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DryRun {
    /// A start would import (there is JSON data, no database yet, and every source imports).
    pub would_import: bool,
    /// One line on the outcome.
    pub note: String,
    /// Per type: what would be found, imported and skipped (None when nothing would be imported
    /// because the database exists or there is no JSON). A failed source has no counts.
    pub report: Option<ImportReport>,
    /// Sources the import would refuse, with the reason; any one stops the real import.
    pub failures: Vec<Failure>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Failure {
    pub source: String,
    pub error: String,
}

/// Report what [`open_data_dir`] would import from `dir`, writing nothing: no database, report,
/// lock or backup. Every source is tried (in a private in-memory database), so one broken file
/// doesn't hide the counts of the others.
pub fn dry_run(dir: &Path) -> Result<DryRun> {
    if !dir.is_dir() {
        bail!("{} is not a directory", dir.display());
    }
    let nothing = |note: String| DryRun { would_import: false, note, report: None, failures: vec![] };
    if dir.join(DB_FILE).exists() {
        return Ok(nothing(format!("{DB_FILE} already exists in {}, so a start opens it and imports nothing", dir.display())));
    }
    let json = has_json(dir)?;
    refuse_lost_database(dir, json)?;
    refuse_stray_journal(dir)?;
    if !json {
        return Ok(nothing(format!("No JSON data to import in {}; a start creates an empty {DB_FILE}", dir.display())));
    }
    let store = Store::open_in_memory()?;
    let mut run = Run { dir, s: &store, types: BTreeMap::new() };
    let mut failures = vec![];
    for (source, step) in STEPS {
        // Each source in its own transaction: a failed one leaves nothing behind for the next.
        if let Err(e) = store.transaction(|_| step(&mut run)) {
            run.types.retain(|_, t| t.source != *source);
            failures.push(Failure { source: source.to_string(), error: format!("{e:#}") });
        }
    }
    let (data_dir, database) = report_paths(dir);
    let ok = failures.is_empty();
    let report = ImportReport { imported_ms: now_ms(), data_dir, database, verified: ok, types: run.types };
    let note = if ok {
        format!("A start would import {}", report.summary())
    } else {
        format!("A start would refuse to import: {} of the sources cannot be imported", failures.len())
    };
    Ok(DryRun { would_import: ok, note, report: Some(report), failures })
}

fn remove_db_files(db: &Path) -> Result<()> {
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut p = db.as_os_str().to_owned();
        p.push(suffix);
        match std::fs::remove_file(&p) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e).with_context(|| format!("removing {}", Path::new(&p).display())),
        }
    }
    Ok(())
}

/// The data dir and database paths a report names: where they really are, when that can be told.
fn report_paths(dir: &Path) -> (String, String) {
    let real = dir.canonicalize().or_else(|_| std::path::absolute(dir)).unwrap_or_else(|_| dir.to_path_buf());
    (real.display().to_string(), real.join(DB_FILE).display().to_string())
}

/// Write the report atomically. Each writer uses its own temporary file, so starts that rewrite a
/// missing report at the same time can't remove each other's (the last rename wins; all are equal).
fn write_report(dir: &Path, report: &Value) -> Result<()> {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let path = dir.join(REPORT_FILE);
    let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = dir.join(format!(".{REPORT_FILE}.{}.{n}.tmp", std::process::id()));
    let written = std::fs::write(&tmp, serde_json::to_vec_pretty(report)?)
        .with_context(|| format!("writing {}", tmp.display()))
        .and_then(|()| std::fs::rename(&tmp, &path).with_context(|| format!("writing {}", path.display())));
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written
}

fn dropped_event(app: &str, e: &Event) -> Skipped {
    Skipped {
        item: format!("{app}: {} event at {} ({})", e.kind, e.at_ms, e.detail),
        reason: format!("beyond the tracker's {MAX_EVENTS}-event history (it keeps the first event and the latest ones)"),
    }
}

// ------------------------------------------------------------------ the legacy file formats

#[derive(Deserialize)]
struct TrackerFile {
    #[serde(rename = "version")]
    _version: u32,
    applications: Vec<Application>,
}

#[derive(Deserialize)]
struct OutreachFile {
    #[serde(rename = "version")]
    _version: u32,
    contacts: Vec<Contact>,
    emails: Vec<Email>,
    replies: Vec<Reply>,
    #[serde(default)]
    inbox_cursor_ms: u64,
    #[serde(default)]
    external_sends: Vec<u64>,
}

#[derive(Deserialize)]
struct LorFile {
    #[serde(rename = "version")]
    _version: u32,
    recommenders: Vec<Recommender>,
    letters: Vec<Letter>,
}

#[derive(Deserialize)]
struct ShortlistFile {
    items: Vec<Listing>,
}

#[derive(Deserialize)]
struct ChatFile {
    messages: Vec<Value>,
}

// ------------------------------------------------------------------ one import run

struct Run<'a> {
    dir: &'a Path,
    s: &'a Store,
    types: BTreeMap<String, TypeReport>,
}

fn json<T: Serialize + ?Sized>(v: &T) -> Result<Value> {
    Ok(serde_json::to_value(v)?)
}

fn keyed<T: Serialize>(items: &[T], key: impl Fn(&T) -> &str) -> Result<BTreeMap<String, Value>> {
    items.iter().map(|x| Ok((key(x).to_string(), json(x)?))).collect()
}

impl Run<'_> {
    /// Parse a JSON source (None when the file doesn't exist).
    fn read<T: DeserializeOwned>(&self, rel: &str) -> Result<Option<T>> {
        let p = self.dir.join(rel);
        match std::fs::read_to_string(&p) {
            Ok(raw) => serde_json::from_str(&raw).map(Some).with_context(|| format!("{rel} is not valid; fix or move it")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e).with_context(|| format!("reading {rel}")),
        }
    }

    /// Parse a source the app read as empty when it was broken: a broken file is skipped (with
    /// the reason) instead of refusing to start. Other I/O errors still fail.
    fn read_or_skip<T: DeserializeOwned>(&self, rel: &str) -> Result<(Option<T>, Option<Skipped>)> {
        let item = rel.rsplit('/').next().unwrap_or(rel).to_string();
        let raw = match std::fs::read_to_string(self.dir.join(rel)) {
            Ok(raw) => raw,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((None, None)),
            Err(e) if e.kind() == std::io::ErrorKind::InvalidData => {
                return Ok((None, Some(Skipped { item, reason: "not valid UTF-8 text; the app read it as empty".into() })))
            }
            Err(e) => return Err(e).with_context(|| format!("reading {rel}")),
        };
        Ok(match serde_json::from_str(&raw) {
            Ok(v) => (Some(v), None),
            Err(e) => (None, Some(Skipped { item, reason: format!("not valid ({e}); the app read it as empty") })),
        })
    }

    /// Record a type's counts; the database must hold every record found minus the skipped ones.
    fn counted(&mut self, kind: &str, source: &str, found: usize, skipped: Vec<Skipped>, imported: usize) -> Result<()> {
        let expected = found - skipped.len();
        if imported != expected {
            let note = if skipped.is_empty() { String::new() } else { format!(" ({} skipped)", skipped.len()) };
            bail!("verification failed for {kind}: {source} has {found}{note}, the database has {imported}");
        }
        self.types.insert(kind.into(), TypeReport { source: source.into(), found, imported, skipped });
        Ok(())
    }

    /// The records read back from the database must equal the source's.
    fn same(kind: &str, source: &str, expected: Value, actual: Value) -> Result<()> {
        if expected != actual {
            bail!("verification failed for {kind}: the records read back from the database differ from {source}");
        }
        Ok(())
    }

    fn tracker(&mut self) -> Result<()> {
        const SRC: &str = "tracker.json";
        let apps = self.read::<TrackerFile>(SRC)?.map(|f| f.applications).unwrap_or_default();
        for a in &apps {
            self.s.applications().upsert(a).with_context(|| format!("{SRC}: application {:?} could not be imported", a.id))?;
        }
        // The store keeps the tracker's history limit: the first event and the latest ones.
        let mut dropped = vec![];
        let capped: Vec<Application> = apps
            .iter()
            .map(|a| {
                let mut a = a.clone();
                // Only a list over the limit is trimmed (it then has at least one event to keep);
                // an empty or missing list is valid tracker data and is left as it is.
                if a.events.len() > MAX_EVENTS {
                    let excess = a.events.len() - MAX_EVENTS;
                    for e in a.events.drain(1..1 + excess) {
                        dropped.push(dropped_event(&a.id, &e));
                    }
                }
                a
            })
            .collect();
        let got = self.s.applications().list()?;
        self.counted("applications", SRC, apps.len(), vec![], got.len())?;
        let events = |v: &[Application]| v.iter().map(|a| a.events.len()).sum();
        self.counted("application_events", SRC, events(&apps), dropped, events(&got))?;
        Self::same("applications", SRC, json(&keyed(&capped, |a| &a.id)?)?, json(&keyed(&got, |a| &a.id)?)?)
    }

    fn outreach(&mut self) -> Result<()> {
        const SRC: &str = "outreach.json";
        let f = self.read::<OutreachFile>(SRC)?.unwrap_or(OutreachFile {
            _version: 1,
            contacts: vec![],
            emails: vec![],
            replies: vec![],
            inbox_cursor_ms: 0,
            external_sends: vec![],
        });
        let o = self.s.outreach();
        for c in &f.contacts {
            o.insert_contact(c).with_context(|| format!("{SRC}: contact {:?} ({}) could not be imported", c.id, c.email))?;
        }
        for e in &f.emails {
            o.insert_email(e).with_context(|| format!("{SRC}: email {:?} could not be imported", e.id))?;
        }
        for r in &f.replies {
            o.insert_reply(r).with_context(|| format!("{SRC}: reply {:?} could not be imported", r.id))?;
        }
        for t in &f.external_sends {
            self.s.conn().execute("INSERT INTO external_sends (at_ms) VALUES (?1)", [t]).with_context(|| format!("{SRC}: a send log entry"))?;
        }
        o.set_inbox_cursor(f.inbox_cursor_ms)?;

        let (contacts, emails, replies, sends) = (o.contacts()?, o.emails()?, o.replies()?, o.external_sends()?);
        self.counted("contacts", SRC, f.contacts.len(), vec![], contacts.len())?;
        self.counted("emails", SRC, f.emails.len(), vec![], emails.len())?;
        self.counted("replies", SRC, f.replies.len(), vec![], replies.len())?;
        self.counted("external_sends", SRC, f.external_sends.len(), vec![], sends.len())?;
        Self::same("contacts", SRC, json(&f.contacts)?, json(&contacts)?)?;
        Self::same("emails", SRC, json(&f.emails)?, json(&emails)?)?;
        Self::same("replies", SRC, json(&keyed(&f.replies, |r| &r.id)?)?, json(&keyed(&replies, |r| &r.id)?)?)?;
        let mut src_sends = f.external_sends.clone();
        src_sends.sort_unstable();
        Self::same("external_sends", SRC, json(&src_sends)?, json(&sends)?)?;
        Self::same("inbox cursor", SRC, json(&f.inbox_cursor_ms)?, json(&o.inbox_cursor_ms()?)?)
    }

    fn lor(&mut self) -> Result<()> {
        const SRC: &str = "lor.json";
        let (recs, letters) = self.read::<LorFile>(SRC)?.map(|f| (f.recommenders, f.letters)).unwrap_or_default();
        let l = self.s.letters();
        for r in &recs {
            l.insert_recommender(r).with_context(|| format!("{SRC}: recommender {:?} could not be imported", r.id))?;
        }
        for x in &letters {
            l.insert_letter(x).with_context(|| format!("{SRC}: letter {:?} could not be imported (is its recommender missing?)", x.id))?;
        }
        let (got_recs, got_letters) = (l.recommenders()?, l.letters()?);
        self.counted("recommenders", SRC, recs.len(), vec![], got_recs.len())?;
        self.counted("letters", SRC, letters.len(), vec![], got_letters.len())?;
        Self::same("recommenders", SRC, json(&recs)?, json(&got_recs)?)?;
        Self::same("letters", SRC, json(&letters)?, json(&got_letters)?)
    }

    fn account(&mut self) -> Result<()> {
        const SRC: &str = "account.json";
        let a = self.read::<Account>(SRC)?;
        if let Some(a) = &a {
            self.s.account().put(a).with_context(|| format!("{SRC} could not be imported"))?;
        }
        let got = self.s.account().get()?;
        self.counted("account", SRC, usize::from(a.is_some()), vec![], usize::from(got.is_some()))?;
        Self::same("account", SRC, json(&a)?, json(&got)?)
    }

    fn settings(&mut self) -> Result<()> {
        const SRC: &str = "settings.json";
        let (m, broken) = self.read_or_skip::<Map<String, Value>>(SRC)?;
        let m = m.unwrap_or_default();
        if let Some(k) = m.keys().find(|k| RESERVED_SETTINGS.contains(&k.as_str())) {
            bail!("{SRC} has a setting named {k:?}, which another type is stored under; remove it and start again");
        }
        let settings = self.s.settings();
        for (k, v) in &m {
            settings.set(k, v).with_context(|| format!("{SRC}: setting {k:?} could not be imported"))?;
        }
        let mut got = Map::new();
        for k in m.keys() {
            if let Some(v) = settings.get(k)? {
                got.insert(k.clone(), v);
            }
        }
        let found = m.len() + usize::from(broken.is_some());
        self.counted("settings", SRC, found, broken.into_iter().collect(), got.len())?;
        Self::same("settings", SRC, Value::Object(m), Value::Object(got))
    }

    fn mail(&mut self) -> Result<()> {
        const SRC: &str = "mail.json";
        let m = self.read::<MailSettings>(SRC)?;
        if let Some(m) = &m {
            self.s.settings().set_as(MAIL_SETTINGS_KEY, m).with_context(|| format!("{SRC} could not be imported"))?;
        }
        let got = self.s.settings().get_as::<MailSettings>(MAIL_SETTINGS_KEY)?;
        self.counted("mail_settings", SRC, usize::from(m.is_some()), vec![], usize::from(got.is_some()))?;
        Self::same("mail_settings", SRC, json(&m)?, json(&got)?)
    }

    fn shortlist(&mut self) -> Result<()> {
        const SRC: &str = "job_search.json";
        let (file, broken) = self.read_or_skip::<ShortlistFile>(SRC)?;
        let items = file.map(|f| f.items).unwrap_or_default();
        // The file is newest first; the oldest is added first so the order survives.
        for l in items.iter().rev() {
            self.s.shortlist().add(l).with_context(|| format!("{SRC}: listing {:?} could not be imported", l.id))?;
        }
        let got = self.s.shortlist().list()?;
        let found = items.len() + usize::from(broken.is_some());
        self.counted("shortlist", SRC, found, broken.into_iter().collect(), got.len())?;
        Self::same("shortlist", SRC, json(&items)?, json(&got)?)
    }

    fn watchlist(&mut self) -> Result<()> {
        const SRC: &str = "watchlist.txt";
        let (text, skipped) = match std::fs::read_to_string(self.dir.join(SRC)) {
            Ok(t) => (Some(t), vec![]),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (None, vec![]),
            Err(e) if e.kind() == std::io::ErrorKind::InvalidData => {
                (None, vec![Skipped { item: SRC.into(), reason: "not valid UTF-8 text; the app read it as empty".into() }])
            }
            Err(e) => return Err(e).with_context(|| format!("reading {SRC}")),
        };
        if let Some(t) = &text {
            self.s.watchlist().set(t)?;
        }
        let imported = usize::from(text.is_some());
        self.counted("watchlist", SRC, imported + skipped.len(), skipped, imported)?;
        Self::same("watchlist", SRC, json(&text.unwrap_or_default())?, json(&self.s.watchlist().get()?)?)
    }

    fn chats(&mut self) -> Result<()> {
        const SRC: &str = "chats/";
        let names = json_files(&self.dir.join("chats"))?;
        let (mut skipped, mut threads) = (vec![], vec![]);
        for name in &names {
            let id = name.strip_suffix(".json").unwrap_or(name);
            // The app only ever read conversations named after a resume id.
            let ok = !id.is_empty() && id.len() <= 200 && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
            if !ok {
                skipped.push(Skipped { item: name.clone(), reason: "not named after a resume id, so the app never read it".into() });
                continue;
            }
            let (file, broken) = self.read_or_skip::<ChatFile>(&format!("chats/{name}"))?;
            if let Some(b) = broken {
                skipped.push(b);
                continue;
            }
            let messages = file.map(|f| f.messages).unwrap_or_default();
            if messages.is_empty() {
                skipped.push(Skipped { item: name.clone(), reason: "an empty conversation (the app deletes these)".into() });
            } else if self.s.applications().get(id)?.is_none() {
                skipped.push(Skipped { item: name.clone(), reason: format!("its resume {id:?} no longer exists in tracker.json") });
            } else {
                self.s.chats().put(id, &messages).with_context(|| format!("chats/{name} could not be imported"))?;
                threads.push((id.to_string(), messages));
            }
        }
        let mut got = vec![];
        for (id, _) in &threads {
            got.push((id.clone(), self.s.chats().get(id)?));
        }
        let stored = self.s.chats().counts()?;
        self.counted("chat_threads", SRC, names.len(), skipped, stored.len())?;
        let messages = |v: &[(String, Vec<Value>)]| v.iter().map(|(_, m)| m.len()).sum();
        self.counted("chat_messages", SRC, messages(&threads), vec![], stored.values().sum())?;
        Self::same("chat_threads", SRC, json(&threads)?, json(&got)?)
    }

    fn overrides(&mut self) -> Result<()> {
        const SRC: &str = "overrides/";
        let names = json_files(&self.dir.join("overrides"))?;
        let (mut skipped, mut found) = (vec![], vec![]);
        for name in &names {
            let stem = name.strip_suffix(".json").unwrap_or(name);
            // Overrides are only ever looked up under a job's key.
            if overrides_key(stem).ok().as_deref() != Some(stem) {
                skipped.push(Skipped { item: name.clone(), reason: "not named after a job's key, so the app never read it".into() });
                continue;
            }
            let o = self.read::<Overrides>(&format!("overrides/{name}"))?.unwrap_or_default();
            if o.is_empty() {
                skipped.push(Skipped { item: name.clone(), reason: "no overrides (the app deletes these files)".into() });
                continue;
            }
            self.s.overrides().put(stem, &o).with_context(|| format!("overrides/{name} could not be imported"))?;
            found.push((stem.to_string(), o));
        }
        let got = self.s.overrides().all()?;
        self.counted("overrides", SRC, names.len(), skipped, got.len())?;
        found.sort_by(|a, b| a.0.cmp(&b.0));
        Self::same("overrides", SRC, json(&found)?, json(&got)?)
    }
}
