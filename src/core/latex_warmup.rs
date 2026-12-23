//! The PDF engine warm-up (desktop-first-run D7).
//!
//! tectonic downloads the TeX files a resume needs on its first build: tens of megabytes, with no
//! feedback. The warm-up compiles a small sample resume once, in the background, so the first real
//! build is quick, and reports progress from tectonic's "downloading" lines.
//!
//! - `start` is idempotent: a second call joins the running job, and a ready engine does nothing.
//! - `cancel` kills the child and keeps the partial cache (the next run continues from it).
//! - A build that starts during the warm-up waits for it and logs [`FIRST_TIME`] (`wait`).
//! - `status` is what `GET /api/tools/status` reports as `latex`.
//!
//! **Where tectonic caches** ([`WarmupConfig`], recorded in design.md "Owner compatibility"):
//! 1. `TECTONIC_CACHE_DIR` set by the user: passed through untouched.
//! 2. No app cache folder (`cache_root` None): tectonic's own default cache, as before this
//!    change. `resume serve` passes one only for the OS per-user dirs (an installed app); a source
//!    checkout, `--data-dir`, `--workspace` and `RESUME_DATA_DIR` keep sharing tectonic's cache.
//! 3. `<cache>/tectonic` when it already exists (this install warmed up before).
//! 4. tectonic's own default cache (`~/Library/Caches/TectonicProject.Tectonic`, `~/.cache/Tectonic`)
//!    when it is not empty: an install that predates this change has built with it, so it keeps
//!    using it, with no second download, and reads as ready.
//! 5. Otherwise `<cache>/tectonic` (a new install), set as `TECTONIC_CACHE_DIR`.

use crate::core::tools::{self, Tool, ToolError};
use serde::Serialize;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::Duration;

/// A build's step while it waits for the warm-up.
pub const FIRST_TIME: &str = "Setting up the PDF engine (first time only)…";
/// The engine needed the network and had none.
pub const OFFLINE: &str = "The PDF engine needs the internet once to download fonts.";
/// tectonic is not where the app looks (the desktop app ships it).
pub const MISSING: &str = "PDF engine missing. Reinstall Bullmastiff.";
/// Any other warm-up failure.
pub const FAILED: &str = "The PDF engine couldn't finish setting up. Try again.";

/// About how many files the sample resume makes tectonic download (fonts, classes, packages).
/// Progress is measured against it and stays below 100 % until the engine is ready.
pub const ESTIMATED_FILES: u64 = 180;

/// Written into a managed cache once a warm-up or a build succeeded with it.
const READY_MARKER: &str = ".bullmastiff-ready";

const PREAMBLE: &str = include_str!("../../templates/preamble.tex");

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LatexState {
    /// Not set up yet: the first build (or the warm-up) downloads what it needs.
    Idle,
    Downloading,
    Ready,
    /// No tectonic to run.
    Missing,
    /// The last warm-up failed (`code`: `offline` or `failed`).
    Error,
}

#[derive(Clone, Debug, Serialize)]
pub struct LatexStatus {
    pub state: LatexState,
    /// Files downloaded by the running (or last) warm-up.
    pub files: u64,
    /// What `files` is measured against ([`ESTIMATED_FILES`], or more once passed); 0 when idle.
    pub total: u64,
    /// The cache's size while downloading.
    pub bytes: u64,
    pub code: Option<String>,
    pub message: Option<String>,
}

/// Where tectonic runs from and caches.
#[derive(Clone, Debug, Default)]
pub struct WarmupConfig {
    /// The app's cache folder (`AppDirs::cache`); None: tectonic's own default cache.
    pub cache_root: Option<PathBuf>,
    /// The tectonic to run; None resolves it through the tools module (tests pass a fake).
    pub tectonic: Option<PathBuf>,
    /// tectonic's own default cache folder (an existing install's).
    pub legacy_cache: Option<PathBuf>,
    /// `TECTONIC_CACHE_DIR` from the environment.
    pub env_cache: Option<PathBuf>,
}

impl WarmupConfig {
    /// The real process's config for the app cache `cache_root`.
    pub fn from_env(cache_root: Option<PathBuf>) -> WarmupConfig {
        let var = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
        // tectonic's own cache: `TectonicProject.Tectonic` since 0.12 on macOS, `Tectonic` before.
        let candidates: Vec<PathBuf> = if cfg!(target_os = "macos") {
            var("HOME").map(|h| vec![h.join("Library/Caches/TectonicProject.Tectonic"), h.join("Library/Caches/Tectonic")]).unwrap_or_default()
        } else if cfg!(windows) {
            var("LOCALAPPDATA").map(|h| vec![h.join("TectonicProject/Tectonic/cache"), h.join("TectonicProject/Tectonic")]).unwrap_or_default()
        } else {
            var("XDG_CACHE_HOME").or_else(|| var("HOME").map(|h| h.join(".cache"))).map(|c| vec![c.join("Tectonic")]).unwrap_or_default()
        };
        let legacy = candidates.iter().find(|p| non_empty(p)).or(candidates.first()).cloned();
        WarmupConfig { cache_root, tectonic: None, legacy_cache: legacy, env_cache: var("TECTONIC_CACHE_DIR") }
    }
}

/// Which cache tectonic uses (module docs).
enum Cache {
    /// The user's `TECTONIC_CACHE_DIR`.
    External(PathBuf),
    /// `<cache>/tectonic`, set by the app.
    Managed(PathBuf),
    /// tectonic's default cache, already filled.
    Legacy,
    /// tectonic's default cache, nothing known about it.
    Default,
}

#[derive(Default)]
struct Job {
    running: bool,
    cancel: bool,
    files: u64,
    /// Ready in this process (a warm-up or build succeeded).
    ready: bool,
    error: Option<(&'static str, &'static str)>,
}

pub struct Warmup {
    cfg: WarmupConfig,
    job: Mutex<Job>,
    done: Condvar,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn non_empty(dir: &Path) -> bool {
    std::fs::read_dir(dir).map(|mut d| d.next().is_some()).unwrap_or(false)
}

/// The size of the files under `dir` (a few levels deep; symlinks not followed).
fn dir_bytes(dir: &Path, depth: u32) -> u64 {
    let Ok(rd) = std::fs::read_dir(dir) else { return 0 };
    rd.flatten()
        .map(|e| match e.file_type() {
            Ok(t) if t.is_file() => e.metadata().map(|m| m.len()).unwrap_or(0),
            Ok(t) if t.is_dir() && depth > 0 => dir_bytes(&e.path(), depth - 1),
            _ => 0,
        })
        .sum()
}

/// Whether tectonic's output says it could not reach its bundle server.
pub fn is_offline(output: &str) -> bool {
    let t = output.to_ascii_lowercase();
    [
        "failed to lookup address",
        "nodename nor servname",
        "name or service not known",
        "temporary failure in name resolution",
        "dns error",
        "network is unreachable",
        "no route to host",
        "connection refused",
        "error sending request",
        "error trying to connect",
        "could not resolve host",
    ]
    .iter()
    .any(|n| t.contains(n))
}

/// The sample resume the warm-up compiles: the real preamble, so the same fonts and packages are
/// fetched, with fictional content.
fn sample_tex() -> String {
    let pre = PREAMBLE.replace("@@PDF_TITLE@@", "Warm-up").replace("@@PDF_AUTHOR@@", "Jordan Sample").replace("@@PDF_KEYWORDS@@", "warm-up");
    format!(
        "{pre}\n\\begin{{document}}\n\\begin{{center}}\\textbf{{\\Huge Jordan Sample}}\\\\ \\small jordan.sample@example.com\\end{{center}}\n\\section{{Experience}}\n\\textbf{{Data Analyst}} \\hfill \\textit{{2024 -- Present}}\\\\\n\\begin{{itemize}}\\item Built dashboards in \\emph{{SQL}} and Python.\\end{{itemize}}\n\\end{{document}}\n"
    )
}

impl Warmup {
    pub fn new(cfg: WarmupConfig) -> Arc<Warmup> {
        Arc::new(Warmup { cfg, job: Mutex::new(Job::default()), done: Condvar::new() })
    }

    fn cache(&self) -> Cache {
        if let Some(e) = &self.cfg.env_cache {
            return Cache::External(e.clone());
        }
        let legacy_filled = self.cfg.legacy_cache.as_deref().is_some_and(non_empty);
        let Some(root) = &self.cfg.cache_root else {
            return if legacy_filled { Cache::Legacy } else { Cache::Default };
        };
        let managed = root.join("tectonic");
        if managed.exists() || !legacy_filled {
            Cache::Managed(managed)
        } else {
            Cache::Legacy
        }
    }

    /// What to set `TECTONIC_CACHE_DIR` to (None: leave the environment as it is).
    pub fn cache_dir(&self) -> Option<PathBuf> {
        match self.cache() {
            Cache::Managed(p) => Some(p),
            _ => None,
        }
    }

    /// Whether the cache already holds what a build needs (from an earlier run of the app).
    fn ready_on_disk(&self) -> bool {
        match self.cache() {
            Cache::Managed(p) => p.join(READY_MARKER).is_file(),
            Cache::External(p) => non_empty(&p),
            Cache::Legacy => true,
            Cache::Default => false,
        }
    }

    fn tectonic(&self) -> Result<PathBuf, ToolError> {
        match &self.cfg.tectonic {
            Some(p) if p.is_file() => Ok(p.clone()),
            Some(_) => Err(ToolError::Missing(Tool::Tectonic)),
            None => tools::path(Tool::Tectonic),
        }
    }

    /// tectonic, with `TECTONIC_CACHE_DIR` set when the app manages the cache. A missing engine is
    /// [`MISSING`]; a refused one keeps the tools module's reason.
    pub fn command(&self) -> anyhow::Result<Command> {
        let path = self.tectonic().map_err(|e| match e {
            ToolError::Missing(_) => anyhow::anyhow!(MISSING),
            other => anyhow::Error::new(other),
        })?;
        let mut c = Command::new(path);
        if let Some(dir) = self.cache_dir() {
            crate::store::perms::create_private_dir_all(&dir)?;
            c.env("TECTONIC_CACHE_DIR", dir);
        }
        Ok(c)
    }

    pub fn status(&self) -> LatexStatus {
        let job = lock(&self.job);
        let base = |state, code: Option<&str>, message: Option<&str>| LatexStatus {
            state,
            files: job.files,
            total: if job.files > 0 || state == LatexState::Downloading { job.files.max(ESTIMATED_FILES) } else { 0 },
            bytes: 0,
            code: code.map(str::to_string),
            message: message.map(str::to_string),
        };
        if job.running {
            let mut s = base(LatexState::Downloading, None, None);
            drop(job);
            s.bytes = match self.cache() {
                Cache::Managed(p) | Cache::External(p) => dir_bytes(&p, 6),
                _ => 0,
            };
            return s;
        }
        if let Err(ToolError::Missing(_)) = self.tectonic() {
            return base(LatexState::Missing, Some("missing"), Some(MISSING));
        }
        if let Some((code, msg)) = job.error {
            return base(LatexState::Error, Some(code), Some(msg));
        }
        if job.ready || self.ready_on_disk() {
            return base(LatexState::Ready, None, None);
        }
        base(LatexState::Idle, None, None)
    }

    /// Start the warm-up, or join the running one. A ready or missing engine starts nothing.
    pub fn start(self: &Arc<Self>) -> LatexStatus {
        {
            let mut job = lock(&self.job);
            if job.running {
                drop(job);
                return self.status();
            }
            if matches!(self.tectonic(), Err(ToolError::Missing(_))) || job.ready || self.ready_on_disk() {
                drop(job);
                return self.status();
            }
            *job = Job { running: true, ..Job::default() };
        }
        let me = self.clone();
        std::thread::Builder::new()
            .name("latex-warmup".into())
            .spawn(move || {
                let outcome = me.run();
                let mut job = lock(&me.job);
                job.running = false;
                match outcome {
                    Outcome::Ready => job.ready = true,
                    Outcome::Cancelled => {}
                    Outcome::Failed(code, msg) => job.error = Some((code, msg)),
                }
                me.done.notify_all();
            })
            .map(|_| ())
            .unwrap_or_else(|_| {
                let mut job = lock(&self.job);
                job.running = false;
                job.error = Some(("failed", FAILED));
            });
        self.status()
    }

    /// Cancel the running warm-up (the child is killed; the cache keeps what it downloaded).
    pub fn cancel(&self) -> bool {
        let mut job = lock(&self.job);
        if !job.running || job.cancel {
            return false;
        }
        job.cancel = true;
        true
    }

    /// Block while a warm-up runs, logging [`FIRST_TIME`] once. Returns whether it waited.
    pub fn wait(&self, log: &mut dyn FnMut(String)) -> bool {
        let mut job = lock(&self.job);
        if !job.running {
            return false;
        }
        log(FIRST_TIME.to_string());
        while job.running {
            job = self.done.wait(job).unwrap_or_else(|e| e.into_inner());
        }
        true
    }

    /// A build succeeded with this cache: it is ready from now on (and after a restart).
    pub fn mark_ready(&self) {
        let mut job = lock(&self.job);
        if job.ready {
            return;
        }
        job.ready = true;
        job.error = None;
        drop(job);
        if let Some(dir) = self.cache_dir() {
            let _ = std::fs::write(dir.join(READY_MARKER), "");
        }
    }

    fn run(self: &Arc<Self>) -> Outcome {
        let work = match &self.cfg.cache_root {
            Some(root) => root.join("warmup"),
            None => std::env::temp_dir().join(format!("bullmastiff-warmup-{}", std::process::id())),
        };
        let prepared = crate::store::perms::create_private_dir_all(&work).and_then(|_| std::fs::write(work.join("warmup.tex"), sample_tex()));
        if prepared.is_err() {
            return Outcome::Failed("failed", FAILED);
        }
        let mut cmd = match self.command() {
            Ok(c) => c,
            Err(e) if e.to_string() == MISSING => return Outcome::Failed("missing", MISSING),
            Err(_) => return Outcome::Failed("failed", FAILED),
        };
        // Normal chatter: tectonic's "note: downloading <file>" lines are the progress.
        cmd.args(["--outdir", ".", "warmup.tex"]).current_dir(&work).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(_) => return Outcome::Failed("missing", MISSING),
        };
        let output = Arc::new(Mutex::new(String::new()));
        let reader = child.stderr.take().map(|err| {
            let output = output.clone();
            let me = self.clone();
            std::thread::spawn(move || {
                for line in BufReader::new(err).lines().map_while(Result::ok) {
                    if line.contains("downloading") {
                        lock(&me.job).files += 1;
                    }
                    let mut o = lock(&output);
                    if o.len() < 64 * 1024 {
                        o.push_str(&line);
                        o.push('\n');
                    }
                }
            })
        });
        let status = loop {
            if lock(&self.job).cancel {
                let _ = child.kill();
                let _ = child.wait();
                // The reader ends when the pipe closes; not joined (a grandchild could hold it).
                drop(reader);
                return Outcome::Cancelled;
            }
            match child.try_wait() {
                Ok(Some(s)) => break s,
                Ok(None) => std::thread::sleep(Duration::from_millis(50)),
                Err(_) => return Outcome::Failed("failed", FAILED),
            }
        };
        if let Some(r) = reader {
            let _ = r.join();
        }
        if status.success() {
            if let Some(dir) = self.cache_dir() {
                let _ = std::fs::write(dir.join(READY_MARKER), "");
            }
            return Outcome::Ready;
        }
        let out = lock(&output).clone();
        if is_offline(&out) {
            Outcome::Failed("offline", OFFLINE)
        } else {
            Outcome::Failed("failed", FAILED)
        }
    }
}

enum Outcome {
    Ready,
    Cancelled,
    Failed(&'static str, &'static str),
}

static GLOBAL: RwLock<Option<Arc<Warmup>>> = RwLock::new(None);

/// The process's warm-up: the one `install`ed at start, or one on tectonic's own cache.
pub fn global() -> Arc<Warmup> {
    if let Some(w) = GLOBAL.read().unwrap_or_else(|e| e.into_inner()).as_ref() {
        return w.clone();
    }
    let mut g = GLOBAL.write().unwrap_or_else(|e| e.into_inner());
    g.get_or_insert_with(|| Warmup::new(WarmupConfig::from_env(None))).clone()
}

/// Use `w` for this process (at start, with the app's cache folder; tests with a fake tectonic).
pub fn install(w: Arc<Warmup>) {
    *GLOBAL.write().unwrap_or_else(|e| e.into_inner()) = Some(w);
}

/// Install a warm-up on `cache_root` unless one is installed already (the desktop shell's start).
pub fn install_default(cache_root: PathBuf) {
    let mut g = GLOBAL.write().unwrap_or_else(|e| e.into_inner());
    if g.is_none() {
        *g = Some(Warmup::new(WarmupConfig::from_env(Some(cache_root))));
    }
}
