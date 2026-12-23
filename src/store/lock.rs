//! One server per data folder (desktop-shell-macos D3).
//!
//! A server takes an exclusive OS file lock on `<data>/.lock` and writes `{pid, started_at, kind}`
//! into it. The OS drops the lock when the file is closed, so a crashed or killed holder never
//! leaves the folder locked; the file's contents are only read while someone holds the lock.
//! Read-only commands (`resume mcp`, `resume doctor`) never take it.

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::fs::{File, TryLockError};
use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};

/// The lock file inside the data folder.
pub const LOCK_FILE: &str = ".lock";
/// `resume serve` exits with this code when the folder is locked.
pub const EXIT_ALREADY_RUNNING: i32 = 3;

/// Who holds the lock.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LockKind {
    Desktop,
    Serve,
}

impl LockKind {
    pub fn label(self) -> &'static str {
        match self {
            LockKind::Desktop => "desktop app",
            LockKind::Serve => "resume serve",
        }
    }
}

/// What the holder wrote into the lock file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Holder {
    pub pid: u32,
    /// Milliseconds since the epoch.
    pub started_at: u64,
    pub kind: LockKind,
}

/// The data folder is locked by another server.
#[derive(Clone, Debug)]
pub struct AlreadyRunning {
    pub data_dir: PathBuf,
    /// None when the holder had not written its info yet.
    pub holder: Option<Holder>,
}

impl std::fmt::Display for AlreadyRunning {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.holder {
            Some(h) => write!(f, "Bullmastiff is already running on this data folder ({}, pid {}).", h.kind.label(), h.pid),
            None => write!(f, "Bullmastiff is already running on this data folder."),
        }
    }
}

impl std::error::Error for AlreadyRunning {}

/// The `AlreadyRunning` inside an error chain, if that is what it is.
pub fn already_running(err: &anyhow::Error) -> Option<&AlreadyRunning> {
    err.chain().find_map(|e| e.downcast_ref::<AlreadyRunning>())
}

/// A held lock; dropping it releases the folder.
#[derive(Debug)]
pub struct DataLock {
    file: File,
    path: PathBuf,
    holder: Holder,
}

fn open(dir: &Path) -> Result<File> {
    std::fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    let path = dir.join(LOCK_FILE);
    let mut o = std::fs::OpenOptions::new();
    o.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    o.open(&path).with_context(|| format!("opening {}", path.display()))
}

fn read_holder(file: &mut File) -> Option<Holder> {
    let mut text = String::new();
    file.rewind().ok()?;
    file.read_to_string(&mut text).ok()?;
    serde_json::from_str(text.trim()).ok()
}

impl DataLock {
    /// Lock `dir` for a server of `kind`. Fails with [`AlreadyRunning`] when another holds it.
    pub fn acquire(dir: &Path, kind: LockKind) -> Result<DataLock> {
        let mut file = open(dir)?;
        match file.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => {
                return Err(AlreadyRunning { data_dir: dir.to_path_buf(), holder: read_holder(&mut file) }.into());
            }
            Err(TryLockError::Error(e)) => return Err(e).with_context(|| format!("locking {}", dir.join(LOCK_FILE).display())),
        }
        let holder = Holder { pid: std::process::id(), started_at: crate::tracker::now_ms(), kind };
        file.set_len(0)?;
        file.rewind()?;
        file.write_all(serde_json::to_string(&holder)?.as_bytes())?;
        file.sync_all()?;
        Ok(DataLock { file, path: dir.join(LOCK_FILE), holder })
    }

    pub fn holder(&self) -> &Holder {
        &self.holder
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for DataLock {
    fn drop(&mut self) {
        let _ = self.file.unlock();
    }
}

/// Who holds `dir`'s lock right now (None when it is free).
pub fn holder(dir: &Path) -> Result<Option<Holder>> {
    if !dir.join(LOCK_FILE).exists() {
        return Ok(None);
    }
    let mut file = open(dir)?;
    match file.try_lock_shared() {
        Ok(()) => {
            let _ = file.unlock();
            Ok(None)
        }
        Err(TryLockError::WouldBlock) => Ok(Some(read_holder(&mut file).unwrap_or(Holder { pid: 0, started_at: 0, kind: LockKind::Serve }))),
        Err(TryLockError::Error(e)) => Err(e.into()),
    }
}

/// Refuse a folder another server holds (`migrate-data` checks its source with this).
pub fn ensure_unlocked(dir: &Path) -> Result<()> {
    if !dir.join(LOCK_FILE).exists() {
        return Ok(());
    }
    let mut file = open(dir)?;
    match file.try_lock_shared() {
        Ok(()) => {
            let _ = file.unlock();
            Ok(())
        }
        Err(TryLockError::WouldBlock) => Err(AlreadyRunning { data_dir: dir.to_path_buf(), holder: read_holder(&mut file) }.into()),
        Err(TryLockError::Error(e)) => Err(e.into()),
    }
}
