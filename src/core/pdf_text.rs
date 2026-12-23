//! PDF text through one backend interface (desktop-core-portable D6).
//!
//! The ATS check (`engine.rs`) and resume import (`resume_import.rs`) read a PDF's text layer
//! through [`PdfText`]. Two backends:
//! - [`Pdftotext`]: poppler's `pdftotext`, resolved through `tools` (never bundled: GPL). It runs
//!   with only `PATH` in its environment, a time limit, capped output and stderr discarded.
//! - [`Pdfium`]: `pdfium-render` over a prebuilt `libpdfium` (BSD-3-Clause / Apache-2.0), loaded
//!   once per process from a vetted path ([`find_pdfium`]); `scripts/fetch-pdfium.sh` fetches it.
//!
//! The setting `pdf_text.backend` is `auto`, `pdfium` or `pdftotext`. `auto` uses pdftotext where
//! it is installed (the check's text stays what it was), else Pdfium when its library loads, else
//! [`PdfTextError::Missing`] with [`MISSING_MESSAGE`]. An explicit choice never falls back. The
//! environment variable `RESUME_PDF_BACKEND` overrides the setting (the eval gate uses it).
//!
//! Both backends give UTF-8 text with `\n` line ends and one form feed (`\u{c}`) after each page.
//! Nothing here uses the network or writes to the process output.

use serde::{Deserialize, Serialize};
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

/// The settings key the choice is stored under.
pub const SETTING_KEY: &str = "pdf_text.backend";
/// Overrides the setting for this process (`auto`, `pdfium` or `pdftotext`).
pub const ENV_BACKEND: &str = "RESUME_PDF_BACKEND";
/// An absolute path to the Pdfium library; it wins over the lookup (and is refused if unsafe).
pub const ENV_PDFIUM_LIB: &str = "RESUME_PDFIUM_LIB";
/// What the user sees when no backend can read PDFs. No install command (D6).
pub const MISSING_MESSAGE: &str = "PDF reading isn't available. Upload a DOCX or TXT instead.";

/// The `pdf_text.backend` setting.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Backend {
    #[default]
    Auto,
    Pdfium,
    Pdftotext,
}

impl Backend {
    pub fn parse(s: &str) -> Option<Backend> {
        match s.trim() {
            "auto" => Some(Backend::Auto),
            "pdfium" => Some(Backend::Pdfium),
            "pdftotext" => Some(Backend::Pdftotext),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Backend::Auto => "auto",
            Backend::Pdfium => "pdfium",
            Backend::Pdftotext => "pdftotext",
        }
    }
}

/// Why no text came back. Callers map these to their own copy.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PdfTextError {
    /// No backend can read PDFs here ([`MISSING_MESSAGE`]).
    Missing,
    /// The reader took longer than [`Limits::timeout`].
    Timeout,
    /// More text than [`Limits::max_bytes`].
    TooLarge,
    /// Not a PDF the reader could open (damaged, encrypted, or the reader failed).
    Unreadable,
}

impl std::fmt::Display for PdfTextError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            PdfTextError::Missing => MISSING_MESSAGE,
            PdfTextError::Timeout => "reading the PDF took too long",
            PdfTextError::TooLarge => "the PDF has too much text",
            PdfTextError::Unreadable => "the PDF could not be read",
        })
    }
}

impl std::error::Error for PdfTextError {}

/// How much a backend reads, and for how long.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub max_pages: u32,
    pub max_bytes: u64,
    pub timeout: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Limits { max_pages: 10, max_bytes: 2 * 1024 * 1024, timeout: Duration::from_secs(20) }
    }
}

/// A PDF text reader.
pub trait PdfText: Send + Sync {
    /// `pdftotext` or `pdfium`, as Settings and the eval results name it.
    fn name(&self) -> &'static str;
    /// The text of the first `limits.max_pages` pages, `\n` line ends, a form feed after each page.
    fn extract(&self, pdf: &Path, limits: &Limits) -> Result<String, PdfTextError>;
}

// ------------------------------------------------------------------ selection

/// Which backend a selection resolved to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Choice {
    Pdftotext,
    Pdfium,
    Missing,
}

/// The selection rule: `auto` prefers pdftotext where installed, then Pdfium; an explicit choice
/// is that backend or nothing.
pub fn choose(pref: Backend, pdftotext_found: bool, pdfium_loads: bool) -> Choice {
    match pref {
        Backend::Auto if pdftotext_found => Choice::Pdftotext,
        Backend::Auto if pdfium_loads => Choice::Pdfium,
        Backend::Pdftotext if pdftotext_found => Choice::Pdftotext,
        Backend::Pdfium if pdfium_loads => Choice::Pdfium,
        _ => Choice::Missing,
    }
}

/// The stored setting for this process ([`set_preference`] at startup and on save).
static STORED: Mutex<Backend> = Mutex::new(Backend::Auto);

/// The environment's choice if it names one, else the stored one.
pub fn preference_from(env: Option<&str>, stored: Backend) -> Backend {
    env.and_then(Backend::parse).unwrap_or(stored)
}

/// The choice in effect: `RESUME_PDF_BACKEND`, else the saved setting.
pub fn preference() -> Backend {
    let stored = *STORED.lock().unwrap_or_else(|e| e.into_inner());
    preference_from(std::env::var(ENV_BACKEND).ok().as_deref(), stored)
}

/// The saved setting for this process (the store keeps it across restarts).
pub fn stored_preference() -> Backend {
    *STORED.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn set_preference(b: Backend) {
    *STORED.lock().unwrap_or_else(|e| e.into_inner()) = b;
}

/// The backend for `pref`. `search_path` replaces pdftotext's whole lookup (tests); None is the
/// process-wide vetted lookup.
pub fn select(pref: Backend, search_path: Option<&OsStr>) -> Result<Box<dyn PdfText>, PdfTextError> {
    // Probe only what the rule can use, so `pdftotext` never loads Pdfium.
    let pdftotext = if matches!(pref, Backend::Auto | Backend::Pdftotext) { Pdftotext::find(search_path).ok() } else { None };
    let pdfium = if pref == Backend::Pdfium || (pref == Backend::Auto && pdftotext.is_none()) { Pdfium::load().ok() } else { None };
    match choose(pref, pdftotext.is_some(), pdfium.is_some()) {
        Choice::Pdftotext => Ok(Box::new(pdftotext.ok_or(PdfTextError::Missing)?)),
        Choice::Pdfium => Ok(Box::new(pdfium.ok_or(PdfTextError::Missing)?)),
        Choice::Missing => Err(PdfTextError::Missing),
    }
}

/// The backend in effect for this process.
pub fn active() -> Result<Box<dyn PdfText>, PdfTextError> {
    select(preference(), None)
}

/// The name of the backend in effect, or None when PDF reading is unavailable.
pub fn active_name() -> Option<&'static str> {
    active().ok().map(|b| b.name())
}

// ------------------------------------------------------------------ pdftotext

/// poppler's `pdftotext` at a vetted absolute path.
#[derive(Clone, Debug)]
pub struct Pdftotext {
    bin: PathBuf,
    /// The only environment variable the child keeps.
    search_path: OsString,
}

impl Pdftotext {
    /// Find pdftotext. `search_path` replaces the whole lookup (tests); None is the process-wide
    /// vetted lookup (override, install folders, `PATH`).
    pub fn find(search_path: Option<&OsStr>) -> Result<Pdftotext, PdfTextError> {
        use crate::core::tools::{self, Lookup, Tool};
        let found = match search_path {
            Some(p) => tools::resolve_with(Tool::Pdftotext, &Lookup { override_path: None, exe_dir: None, known: vec![], path: Some(p.to_os_string()), ..Lookup::from_env(Tool::Pdftotext) }),
            None => tools::resolve(Tool::Pdftotext),
        };
        let bin = found.map_err(|_| PdfTextError::Missing)?.path;
        let search_path = search_path.map(OsStr::to_os_string).or_else(|| std::env::var_os("PATH")).unwrap_or_default();
        Ok(Pdftotext { bin, search_path })
    }
}

impl PdfText for Pdftotext {
    fn name(&self) -> &'static str {
        "pdftotext"
    }

    /// `pdftotext -enc UTF-8 -eol unix -q -l <pages> <file> -`, with only `PATH` in its
    /// environment, stderr discarded, stdout capped at `max_bytes`, and killed after `timeout`.
    fn extract(&self, pdf: &Path, limits: &Limits) -> Result<String, PdfTextError> {
        use std::io::Read;
        use std::process::{Command, Stdio};
        let bin = &self.bin;
        let mut child = Command::new(bin)
            .env_clear()
            .env("PATH", &self.search_path)
            .args(["-enc", "UTF-8", "-eol", "unix", "-q", "-l"])
            .arg(limits.max_pages.to_string())
            .arg(pdf)
            .arg("-")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { PdfTextError::Missing } else { PdfTextError::Unreadable })?;
        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            let _ = child.wait();
            return Err(PdfTextError::Unreadable);
        };
        // Read on another thread, so a stalled reader can be timed out; past the cap the pipe is
        // closed, which stops it.
        let cap = limits.max_bytes;
        let reader = std::thread::spawn(move || {
            let mut buf = Vec::new();
            let ok = stdout.take(cap + 1).read_to_end(&mut buf).is_ok();
            (buf, ok)
        });
        let deadline = std::time::Instant::now() + limits.timeout;
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
                Ok(None) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(PdfTextError::Timeout);
                }
                Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(PdfTextError::Unreadable);
                }
            }
        };
        let (buf, ok) = reader.join().map_err(|_| PdfTextError::Unreadable)?;
        if buf.len() as u64 > cap {
            return Err(PdfTextError::TooLarge);
        }
        if !status.success() || !ok {
            return Err(PdfTextError::Unreadable);
        }
        Ok(String::from_utf8_lossy(&buf).into_owned())
    }
}

// ------------------------------------------------------------------ Pdfium

/// `libpdfium.dylib`, `libpdfium.so` or `pdfium.dll`.
pub fn pdfium_library_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "libpdfium.dylib"
    } else if cfg!(windows) {
        "pdfium.dll"
    } else {
        "libpdfium.so"
    }
}

/// Everything the Pdfium library lookup depends on (tests build their own).
#[derive(Clone, Debug)]
pub struct PdfiumLookup {
    /// `RESUME_PDFIUM_LIB`: wins, and is refused (never skipped) when unsafe.
    pub override_path: Option<PathBuf>,
    /// The running binary's folder: the app's `Contents/Resources` (beside `Contents/MacOS`) is
    /// searched first, then the folder itself.
    pub exe_dir: Option<PathBuf>,
    /// Fixed library folders, searched last.
    pub known: Vec<PathBuf>,
    /// The current user: the library and its folder must be owned by this uid or root.
    pub uid: u32,
}

impl PdfiumLookup {
    /// The real process's lookup.
    pub fn from_env() -> PdfiumLookup {
        PdfiumLookup {
            override_path: std::env::var_os(ENV_PDFIUM_LIB).filter(|v| !v.is_empty()).map(PathBuf::from),
            exe_dir: std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)),
            known: ["/opt/homebrew/lib", "/usr/local/lib", "/usr/lib"].iter().map(PathBuf::from).collect(),
            uid: crate::core::tools::current_uid(),
        }
    }
}

/// The vetted absolute path of the Pdfium library, or why there is none. The same checks as the
/// tools: an absolute path, owned by this user or root, and neither it nor its folder writable
/// by other users.
pub fn find_pdfium(l: &PdfiumLookup) -> Result<PathBuf, String> {
    let name = pdfium_library_name();
    if let Some(p) = &l.override_path {
        if !p.is_absolute() {
            return Err(format!("{ENV_PDFIUM_LIB} is a relative path"));
        }
        if !p.is_file() {
            return Err(format!("{ENV_PDFIUM_LIB} names no file"));
        }
        return crate::core::tools::vet_path(p, l.uid).map(|()| p.clone()).map_err(|r| format!("refused the Pdfium library at {}: {r}", p.display()));
    }
    let mut candidates = vec![];
    if let Some(d) = &l.exe_dir {
        if let Some(contents) = d.parent() {
            candidates.push(contents.join("Resources").join(name));
        }
        candidates.push(d.join(name));
    }
    candidates.extend(l.known.iter().map(|d| d.join(name)));
    let mut refused = None;
    for p in candidates.into_iter().filter(|p| p.is_absolute() && p.is_file()) {
        match crate::core::tools::vet_path(&p, l.uid) {
            Ok(()) => return Ok(p),
            Err(r) => {
                refused.get_or_insert(format!("refused the Pdfium library at {}: {r}", p.display()));
            }
        }
    }
    Err(refused.unwrap_or_else(|| "the Pdfium library isn't installed".to_string()))
}

/// The process's one Pdfium binding: Pdfium initialises once per process, so the first library
/// that loads is kept, and a failure is remembered (until restart).
static PDFIUM: OnceLock<Result<(pdfium_render::prelude::Pdfium, PathBuf), String>> = OnceLock::new();

/// Text through `pdfium-render`. Cheap to copy: the library is process-wide.
#[derive(Clone, Copy, Debug)]
pub struct Pdfium {
    lib: &'static pdfium_render::prelude::Pdfium,
}

impl Pdfium {
    /// The process-wide library, found by [`PdfiumLookup::from_env`].
    pub fn load() -> Result<Pdfium, String> {
        Self::bind(|| find_pdfium(&PdfiumLookup::from_env()))
    }

    /// The process-wide library, loaded from `path` if none is loaded yet (tests, evals). The
    /// path is vetted like any other.
    pub fn load_from(path: &Path) -> Result<Pdfium, String> {
        let p = path.to_path_buf();
        Self::bind(move || {
            let l = PdfiumLookup { override_path: Some(p), exe_dir: None, known: vec![], uid: crate::core::tools::current_uid() };
            find_pdfium(&l)
        })
    }

    fn bind(find: impl FnOnce() -> Result<PathBuf, String>) -> Result<Pdfium, String> {
        let got = PDFIUM.get_or_init(|| {
            let path = find()?;
            let bindings = pdfium_render::prelude::Pdfium::bind_to_library(&path).map_err(|e| format!("the Pdfium library at {} did not load: {e}", path.display()))?;
            Ok((pdfium_render::prelude::Pdfium::new(bindings), path))
        });
        got.as_ref().map(|(lib, _)| Pdfium { lib }).map_err(Clone::clone)
    }

    /// Where the loaded library is, or why none loaded.
    pub fn status() -> Result<PathBuf, String> {
        Self::load()?;
        match PDFIUM.get() {
            Some(Ok((_, p))) => Ok(p.clone()),
            Some(Err(e)) => Err(e.clone()),
            None => Err("the Pdfium library isn't loaded".to_string()),
        }
    }

    fn read(self, pdf: &Path, limits: Limits) -> Result<String, PdfTextError> {
        let doc = self.lib.load_pdf_from_file(pdf, None).map_err(|_| PdfTextError::Unreadable)?;
        let mut out = String::new();
        for page in doc.pages().iter().take(limits.max_pages as usize) {
            let text = page.text().map_err(|_| PdfTextError::Unreadable)?.all();
            // Pdfium ends lines with CR LF; the backends agree on LF.
            out.push_str(&text.replace("\r\n", "\n").replace('\r', "\n"));
            out.push('\u{c}');
            if out.len() as u64 > limits.max_bytes {
                return Err(PdfTextError::TooLarge);
            }
        }
        Ok(out)
    }
}

impl PdfText for Pdfium {
    fn name(&self) -> &'static str {
        "pdfium"
    }

    /// In this process, on a worker thread ([`OneWorker`]): past the time limit the
    /// caller gets `Timeout` and the worker's result is dropped when it ends.
    fn extract(&self, pdf: &Path, limits: &Limits) -> Result<String, PdfTextError> {
        let (me, pdf, lim) = (*self, pdf.to_path_buf(), *limits);
        PDFIUM_WORKER.run(limits.timeout, move || me.read(&pdf, lim))
    }
}

/// The Pdfium readers. pdfium-render holds a global lock for every Pdfium call, so a reader hung
/// on a crafted PDF blocks every later one: a new thread would only wait on that lock.
static PDFIUM_WORKER: OneWorker = OneWorker::new();

/// Runs a reader on its own thread with a time limit. Readers within their limit may overlap (they
/// queue on Pdfium's lock). Once one overruns its limit it can't be stopped, so until it ends every
/// later call fails fast with `Timeout` instead of starting another thread that would only wait.
pub struct OneWorker {
    /// Readers that overran their limit and are still running.
    stuck: std::sync::atomic::AtomicUsize,
}

impl Default for OneWorker {
    fn default() -> Self {
        Self::new()
    }
}

/// One reader's state, shared by its thread and its caller.
#[derive(Default)]
struct Run {
    done: bool,
    overran: bool,
}

impl OneWorker {
    pub const fn new() -> Self {
        OneWorker { stuck: std::sync::atomic::AtomicUsize::new(0) }
    }

    /// Whether a reader that overran its limit is still running.
    pub fn busy(&self) -> bool {
        self.stuck.load(std::sync::atomic::Ordering::Acquire) > 0
    }

    pub fn run<T: Send + 'static>(&'static self, timeout: Duration, read: impl FnOnce() -> Result<T, PdfTextError> + Send + 'static) -> Result<T, PdfTextError> {
        use std::sync::atomic::Ordering;
        use std::sync::Arc;
        if self.busy() {
            return Err(PdfTextError::Timeout);
        }
        /// Marks the reader done when its thread ends, a panic included.
        struct Done(&'static OneWorker, Arc<Mutex<Run>>);
        impl Drop for Done {
            fn drop(&mut self) {
                let mut r = self.1.lock().unwrap_or_else(|e| e.into_inner());
                r.done = true;
                if r.overran {
                    self.0.stuck.fetch_sub(1, Ordering::AcqRel);
                }
            }
        }
        let state = Arc::new(Mutex::new(Run::default()));
        let done = Done(self, state.clone());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::Builder::new()
            .name("pdfium-text".into())
            .spawn(move || {
                let _done = done;
                let _ = tx.send(read());
            })
            .map_err(|_| PdfTextError::Unreadable)?;
        match rx.recv_timeout(timeout) {
            Ok(r) => r,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                let mut r = state.lock().unwrap_or_else(|e| e.into_inner());
                if !r.done {
                    r.overran = true;
                    self.stuck.fetch_add(1, Ordering::AcqRel);
                }
                Err(PdfTextError::Timeout)
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => Err(PdfTextError::Unreadable),
        }
    }
}

// ------------------------------------------------------------------ status (Settings, doctor)

/// One backend's row in `GET /api/tools/pdf-text`.
#[derive(Clone, Debug, Serialize)]
pub struct BackendStatus {
    pub name: &'static str,
    pub label: &'static str,
    /// `found`, `missing` or `unsafe`.
    pub status: &'static str,
    pub path: Option<PathBuf>,
    pub detail: Option<String>,
}

/// The setting, the backend in effect (None: PDF reading is unavailable) and each backend.
#[derive(Clone, Debug, Serialize)]
pub struct Status {
    pub setting: Backend,
    pub active: Option<&'static str>,
    /// [`MISSING_MESSAGE`] when no backend is in effect.
    pub message: Option<&'static str>,
    pub backends: Vec<BackendStatus>,
}

/// The current status. Loads the Pdfium library if it hasn't been (once per process).
pub fn status() -> Status {
    use crate::core::tools::{self, Tool, ToolError};
    let pdftotext = match tools::resolve(Tool::Pdftotext) {
        Ok(r) => BackendStatus { name: "pdftotext", label: "pdftotext (poppler)", status: "found", path: Some(r.path), detail: None },
        Err(e @ ToolError::Missing(_)) => BackendStatus { name: "pdftotext", label: "pdftotext (poppler)", status: "missing", path: None, detail: Some(e.to_string()) },
        Err(ToolError::Unsafe { path, reason, .. }) => BackendStatus { name: "pdftotext", label: "pdftotext (poppler)", status: "unsafe", path: Some(path), detail: Some(format!("Not used: {reason}.")) },
    };
    let pdfium = match Pdfium::status() {
        Ok(p) => BackendStatus { name: "pdfium", label: "Pdfium", status: "found", path: Some(p), detail: None },
        Err(e) => BackendStatus { name: "pdfium", label: "Pdfium", status: if e.starts_with("refused") { "unsafe" } else { "missing" }, path: None, detail: Some(e) },
    };
    let active = active_name();
    Status { setting: stored_preference(), active, message: active.is_none().then_some(MISSING_MESSAGE), backends: vec![pdftotext, pdfium] }
}
