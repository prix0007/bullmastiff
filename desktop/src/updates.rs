//! Automatic updates: what the HUD shows about them, the on/off choice and the downloaded file.
//! The network, the signature check and the install are the updater plugin's (`lib.rs` drives it).
//!
//! An update is looked for soon after launch and every few hours, downloaded in the background, and
//! installed only when the user restarts to update or quits the app. The signature is checked twice:
//! when the file arrives and again just before it is installed, since it waits on disk in between.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

/// The HUD hears of a change as this window event.
pub const EVENT: &str = "bullmastiff:update";
/// Time for the app to start before the first check.
pub const FIRST_CHECK: Duration = Duration::from_secs(15);
/// The app can stay in the menu bar for weeks: look again this often.
pub const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/// In the data folder while automatic updates are off (they are on without it).
const OFF_MARK: &str = ".auto-update-off";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Phase {
    /// This build has no updater key.
    Unavailable,
    #[default]
    Idle,
    Checking,
    UpToDate,
    Downloading,
    /// Downloaded and verified; a restart installs it.
    Ready,
    Installing,
    Failed(String),
}

impl Phase {
    fn as_str(&self) -> &'static str {
        match self {
            Phase::Unavailable => "unavailable",
            Phase::Idle => "idle",
            Phase::Checking => "checking",
            Phase::UpToDate => "up_to_date",
            Phase::Downloading => "downloading",
            Phase::Ready => "ready",
            Phase::Installing => "installing",
            Phase::Failed(_) => "failed",
        }
    }

    /// A check may start: nothing is running, and nothing waits to be installed.
    pub fn may_check(&self) -> bool {
        matches!(self, Phase::Idle | Phase::UpToDate | Phase::Failed(_))
    }
}

#[derive(Default)]
struct Inner {
    phase: Phase,
    version: Option<String>,
    percent: Option<u8>,
}

pub struct Updates {
    inner: Mutex<Inner>,
    data_dir: PathBuf,
    current: String,
}

impl Updates {
    pub fn new(data_dir: &Path, current: &str, has_key: bool) -> Updates {
        let phase = if has_key { Phase::Idle } else { Phase::Unavailable };
        Updates { inner: Mutex::new(Inner { phase, ..Default::default() }), data_dir: data_dir.to_path_buf(), current: current.to_string() }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn phase(&self) -> Phase {
        self.lock().phase.clone()
    }

    pub fn version(&self) -> Option<String> {
        self.lock().version.clone()
    }

    /// Claim the one check that may run. False while one runs or an update waits.
    pub fn begin_check(&self) -> bool {
        let mut g = self.lock();
        let ok = g.phase.may_check();
        if ok {
            *g = Inner { phase: Phase::Checking, ..Default::default() };
        }
        ok
    }

    pub fn set(&self, phase: Phase) {
        let mut g = self.lock();
        g.percent = None;
        g.phase = phase;
    }

    pub fn downloading(&self, version: &str) {
        *self.lock() = Inner { phase: Phase::Downloading, version: Some(version.into()), percent: Some(0) };
    }

    /// True when the whole percent changed (so the HUD isn't told of every chunk).
    pub fn progress(&self, got: u64, total: Option<u64>) -> bool {
        let Some(p) = total.filter(|t| *t > 0).map(|t| (got.saturating_mul(100) / t).min(100) as u8) else { return false };
        let mut g = self.lock();
        let changed = g.percent != Some(p);
        g.percent = Some(p);
        changed
    }

    /// Claim the install. False unless a downloaded update waits.
    pub fn begin_install(&self) -> bool {
        let mut g = self.lock();
        let ok = g.phase == Phase::Ready;
        if ok {
            g.phase = Phase::Installing;
        }
        ok
    }

    pub fn auto(&self) -> bool {
        !self.data_dir.join(OFF_MARK).exists()
    }

    pub fn set_auto(&self, on: bool) -> std::io::Result<()> {
        let mark = self.data_dir.join(OFF_MARK);
        if !on {
            std::fs::create_dir_all(&self.data_dir)?;
            return std::fs::write(mark, b"");
        }
        match std::fs::remove_file(mark) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }

    /// Where the downloaded update waits.
    pub fn file(&self) -> PathBuf {
        self.data_dir.join("updates").join("pending.app.tar.gz")
    }

    /// What `GET /api/desktop/update` answers and [`EVENT`] carries.
    pub fn view(&self) -> Value {
        let g = self.lock();
        let error = match &g.phase {
            Phase::Failed(m) => Some(m.clone()),
            _ => None,
        };
        json!({ "state": g.phase.as_str(), "current": self.current, "version": g.version, "percent": g.percent, "auto": self.auto(), "error": error })
    }
}

/// The `.app` a running executable belongs to, when this user can replace it without a password
/// (an update on quit never asks for one).
pub fn replaceable_bundle(exe: &Path) -> bool {
    let Some(app) = exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app")) else { return false };
    let writable = |p: &Path| {
        use std::os::unix::ffi::OsStrExt;
        std::ffi::CString::new(p.as_os_str().as_bytes()).is_ok_and(|c| unsafe { libc::access(c.as_ptr(), libc::W_OK) } == 0)
    };
    writable(app) && app.parent().is_some_and(writable)
}
