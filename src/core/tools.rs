//! External programs the app runs, and where they are found (desktop-shell-macos D6,
//! desktop-security-hardening D6).
//!
//! Every tool is resolved once per process to a vetted absolute path. Lookup order:
//! 1. the override (`RESUME_TECTONIC`, `RESUME_PDFTOTEXT`, `RESUME_CLAUDE_BIN`): it wins, and an
//!    override that fails the checks is refused, never skipped;
//! 2. the sidecar shipped beside the running binary (tectonic in the desktop app's `Contents/MacOS`);
//! 3. fixed install folders (Homebrew, `/usr/local/bin`, `/usr/bin`; for claude also
//!    `~/.claude/local` and `~/.local/bin`). An app opened from Finder gets a bare `PATH`, so these
//!    matter;
//! 4. `PATH`;
//! 5. for claude only, the login shell's `PATH` (`$SHELL -ilc`, read once per process with a
//!    3-second limit, desktop-ai-provider D3): an app opened from Finder doesn't get the folders a
//!    user's shell profile adds. Only the marked `PATH` line of its output is read.
//!
//! `osascript` and `open` come only from `/usr/bin`. A candidate is refused when it is a relative
//! path, when it or its folder is group- or world-writable, or when it is owned by someone other
//! than the current user or root. The one exception is a folder (never a program) writable by macOS's `admin` group
//! (Homebrew's default; see [`ADMIN_GID`]). No code outside this module spawns a program by bare name.
//!
//! poppler's `pdftotext` is GPL and is never bundled. A clean Mac without it reads PDFs through
//! the Pdfium backend instead (`pdf_text.rs`, desktop-core-portable D6), whose library is vetted
//! with [`vet_path`].

use serde::Serialize;
use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Tool {
    Tectonic,
    Pdftotext,
    Claude,
    Osascript,
    Open,
}

impl Tool {
    pub const ALL: [Tool; 5] = [Tool::Tectonic, Tool::Pdftotext, Tool::Claude, Tool::Osascript, Tool::Open];

    pub fn name(self) -> &'static str {
        match self {
            Tool::Tectonic => "tectonic",
            Tool::Pdftotext => "pdftotext",
            Tool::Claude => "claude",
            Tool::Osascript => "osascript",
            Tool::Open => "open",
        }
    }

    /// What the tool is for, as Settings shows it.
    pub fn label(self) -> &'static str {
        match self {
            Tool::Tectonic => "PDF engine (tectonic)",
            Tool::Pdftotext => "PDF text reader (pdftotext)",
            Tool::Claude => "Claude Code (claude)",
            Tool::Osascript => "AppleScript (osascript)",
            Tool::Open => "Open in browser (open)",
        }
    }

    /// Shipped inside the desktop app (`bundle.externalBin`).
    pub fn bundled(self) -> bool {
        matches!(self, Tool::Tectonic)
    }

    /// The environment variable that names an explicit path, if the tool takes one.
    pub fn env_override(self) -> Option<&'static str> {
        match self {
            Tool::Tectonic => Some("RESUME_TECTONIC"),
            Tool::Pdftotext => Some("RESUME_PDFTOTEXT"),
            Tool::Claude => Some("RESUME_CLAUDE_BIN"),
            Tool::Osascript | Tool::Open => None,
        }
    }

    /// macOS system tools: `/usr/bin` only, never `PATH`.
    fn system_only(self) -> bool {
        matches!(self, Tool::Osascript | Tool::Open)
    }
}

/// Where a resolved tool came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Override,
    Bundled,
    Known,
    Path,
    /// The login shell's `PATH`.
    Shell,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Resolved {
    pub path: PathBuf,
    pub source: Source,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ToolError {
    /// Not installed (or the override names no executable file).
    Missing(Tool),
    /// Found, but refused: it could have been planted by another program or user.
    Unsafe { tool: Tool, path: PathBuf, reason: &'static str },
}

impl std::fmt::Display for ToolError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ToolError::Missing(t) => write!(f, "{} isn't installed (looked in the usual install folders and PATH)", t.name()),
            ToolError::Unsafe { tool, path, reason } => write!(f, "refused to run {} at {}: {reason}", tool.name(), path.display()),
        }
    }
}

impl std::error::Error for ToolError {}

/// Everything a lookup depends on (tests build their own).
#[derive(Clone, Debug)]
pub struct Lookup {
    pub override_path: Option<PathBuf>,
    /// The running binary's folder (bundled sidecars).
    pub exe_dir: Option<PathBuf>,
    pub known: Vec<PathBuf>,
    /// The `PATH` value; None never searches `PATH`.
    pub path: Option<OsString>,
    /// The current user: candidates must be owned by this uid or root.
    pub uid: u32,
    /// The user's login shell, asked for its `PATH` when nothing else is found (claude only).
    pub shell: Option<PathBuf>,
}

impl Lookup {
    /// The real process's lookup for `tool`.
    pub fn from_env(tool: Tool) -> Lookup {
        if tool.system_only() {
            return Lookup { override_path: None, exe_dir: None, known: vec![PathBuf::from("/usr/bin")], path: None, uid: current_uid(), shell: None };
        }
        let override_path = tool.env_override().and_then(std::env::var_os).filter(|v| !v.is_empty()).map(PathBuf::from);
        let exe_dir = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf));
        let mut known = well_known_dirs();
        let mut shell = None;
        if tool == Tool::Claude {
            if let Some(home) = std::env::var_os("HOME").map(PathBuf::from).filter(|h| h.is_absolute()) {
                known.push(home.join(".claude/local"));
                known.push(home.join(".local/bin"));
            }
            shell = std::env::var_os("SHELL").map(PathBuf::from).filter(|s| s.is_absolute());
        }
        Lookup { override_path, exe_dir, known, path: std::env::var_os("PATH"), uid: current_uid(), shell }
    }
}

/// Fixed install folders, searched before `PATH` (Homebrew on Apple silicon, then Intel,
/// MacPorts, the system).
pub fn well_known_dirs() -> Vec<PathBuf> {
    ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin"].iter().map(PathBuf::from).collect()
}

/// The current user's uid (0 off Unix).
pub fn current_uid() -> u32 {
    #[cfg(unix)]
    {
        // SAFETY: getuid has no preconditions and cannot fail.
        unsafe { libc::getuid() }
    }
    #[cfg(not(unix))]
    {
        0
    }
}

fn is_executable(p: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(p) else { return false };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// macOS's `admin` group. Homebrew makes its folders group-writable for it (`drwxrwxr-x
/// user:admin`); its members can already become root, so that write access opens no new way in.
/// It applies to folders only: a group-writable program file is refused whatever its group.
#[cfg(unix)]
const ADMIN_GID: Option<u32> = if cfg!(target_os = "macos") { Some(80) } else { None };

/// Why `p` (an existing executable) must not be run, if it must not.
fn vet(p: &Path, uid: u32) -> Result<(), &'static str> {
    if !p.is_absolute() {
        return Err("a relative path");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // `folder`: only a folder may be group-writable by the admin group, never the program itself.
        let check = |q: &Path, folder: bool, what_writable: &'static str, what_owned: &'static str| -> Result<(), &'static str> {
            let m = std::fs::metadata(q).map_err(|_| "unreadable")?;
            if m.uid() != uid && m.uid() != 0 {
                return Err(what_owned);
            }
            let group_ok = m.mode() & 0o020 == 0 || (folder && ADMIN_GID.is_some_and(|g| m.gid() == g));
            if m.mode() & 0o002 != 0 || !group_ok {
                return Err(what_writable);
            }
            Ok(())
        };
        // The name as found, and (through a symlink, as Homebrew links into its Cellar) the real file.
        let real = std::fs::canonicalize(p).map_err(|_| "unreadable")?;
        for f in [p, real.as_path()] {
            check(f, false, "the program is writable by other users", "the program is owned by another user")?;
            if let Some(dir) = f.parent() {
                check(dir, true, "its folder is writable by other users", "its folder is owned by another user")?;
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = uid;
    }
    Ok(())
}

/// Why the existing file `p` must not be loaded or run, if it must not: [`vet`] for other modules
/// (the Pdfium library).
pub fn vet_path(p: &Path, uid: u32) -> Result<(), &'static str> {
    vet(p, uid)
}

/// Resolve `tool` with every input given. See the module docs for the order and the checks.
pub fn resolve_with(tool: Tool, l: &Lookup) -> Result<Resolved, ToolError> {
    if let Some(p) = &l.override_path {
        if !p.is_absolute() {
            return Err(ToolError::Unsafe { tool, path: p.clone(), reason: "a relative path" });
        }
        if !is_executable(p) {
            return Err(ToolError::Missing(tool));
        }
        return vet(p, l.uid).map(|()| Resolved { path: p.clone(), source: Source::Override }).map_err(|reason| ToolError::Unsafe { tool, path: p.clone(), reason });
    }
    let name = tool.name();
    let mut candidates: Vec<(PathBuf, Source)> = vec![];
    if tool.bundled() {
        if let Some(d) = &l.exe_dir {
            candidates.push((d.join(name), Source::Bundled));
        }
    }
    candidates.extend(l.known.iter().map(|d| (d.join(name), Source::Known)));
    if let Some(path) = &l.path {
        // A relative PATH entry ("." or "") would make the result depend on the working folder.
        candidates.extend(std::env::split_paths(path).filter(|d| d.is_absolute()).map(|d| (d.join(name), Source::Path)));
    }
    let mut refused = None;
    if let Some(r) = first_vetted(tool, candidates, l.uid, &mut refused) {
        return Ok(r);
    }
    // Last, the login shell's PATH (asked only now: it runs the user's shell profile).
    if let Some(shell) = &l.shell {
        if let Some(path) = login_path_cached(shell) {
            let dirs = std::env::split_paths(&path).filter(|d| d.is_absolute()).map(|d| (d.join(name), Source::Shell)).collect();
            if let Some(r) = first_vetted(tool, dirs, l.uid, &mut refused) {
                return Ok(r);
            }
        }
    }
    Err(refused.unwrap_or(ToolError::Missing(tool)))
}

/// The first executable, vetted candidate; the first refusal is kept in `refused`.
fn first_vetted(tool: Tool, candidates: Vec<(PathBuf, Source)>, uid: u32, refused: &mut Option<ToolError>) -> Option<Resolved> {
    for (p, source) in candidates {
        if !is_executable(&p) {
            continue;
        }
        match vet(&p, uid) {
            Ok(()) => return Some(Resolved { path: p, source }),
            Err(reason) => {
                refused.get_or_insert(ToolError::Unsafe { tool, path: p, reason });
            }
        }
    }
    None
}

/// How long the login shell may take to print its `PATH`.
pub const LOGIN_SHELL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);
/// Marks the `PATH` line in the login shell's output (a profile may print anything before it).
const PATH_MARK: &str = "__BULLMASTIFF_PATH__=";

/// The `PATH` a login shell sets up: `<shell> -ilc 'printf …'`, stdin closed, within `timeout`.
/// None when it fails, prints no marked line or takes too long (it is killed with its children).
pub fn login_shell_path(shell: &Path, timeout: std::time::Duration) -> Option<OsString> {
    use std::io::Read;
    use std::process::Stdio;
    let mut cmd = Command::new(shell);
    cmd.arg("-ilc").arg(format!("printf '\\n{PATH_MARK}%s\\n' \"$PATH\"")).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.spawn().ok()?;
    let mut out = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = out.by_ref().take(256 * 1024).read_to_end(&mut buf);
        let _ = tx.send(buf);
    });
    let deadline = std::time::Instant::now() + timeout;
    let text = loop {
        if let Ok(buf) = rx.try_recv() {
            break String::from_utf8_lossy(&buf).to_string();
        }
        if std::time::Instant::now() >= deadline {
            kill_group(&mut child);
            return None;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    };
    // The output is complete; the shell is done or about to be.
    kill_group(&mut child);
    let line = text.lines().rev().find_map(|l| l.strip_prefix(PATH_MARK))?.trim();
    (!line.is_empty() && line.len() < 64 * 1024).then(|| OsString::from(line))
}

/// Kill `child` and everything it started (its own process group), then reap it.
fn kill_group(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        if let Ok(pid) = i32::try_from(child.id()) {
            // SAFETY: kill(2) with a negative pid signals that process group; no memory is touched.
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Login-shell results per shell, for this process; [`rescan`] clears them.
static LOGIN_PATHS: Mutex<Option<HashMap<PathBuf, Option<OsString>>>> = Mutex::new(None);
/// The last login-shell read timed out (shown in the tool status).
static LOGIN_TIMED_OUT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn login_path_cached(shell: &Path) -> Option<OsString> {
    if let Some(hit) = LOGIN_PATHS.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(shell).cloned()) {
        return hit;
    }
    let start = std::time::Instant::now();
    let got = login_shell_path(shell, LOGIN_SHELL_TIMEOUT);
    LOGIN_TIMED_OUT.store(got.is_none() && start.elapsed() >= LOGIN_SHELL_TIMEOUT, std::sync::atomic::Ordering::SeqCst);
    LOGIN_PATHS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(shell.to_path_buf(), got.clone());
    got
}

/// The login shell didn't print its `PATH` within [`LOGIN_SHELL_TIMEOUT`] (for `doctor`).
pub fn login_shell_timed_out() -> bool {
    LOGIN_TIMED_OUT.load(std::sync::atomic::Ordering::SeqCst)
}

/// [`resolve_with`] for the desktop sidecar tests: the running binary's folder, the `PATH` value
/// and the extra (known) folders. None when missing or refused.
pub fn resolve_in(tool: Tool, exe_dir: Option<&Path>, path: Option<&OsStr>, extra: &[PathBuf]) -> Option<PathBuf> {
    let l = Lookup { override_path: None, exe_dir: exe_dir.map(Path::to_path_buf), known: extra.to_vec(), path: path.map(OsStr::to_os_string), uid: current_uid(), shell: None };
    resolve_with(tool, &l).ok().map(|r| r.path)
}

/// Process-wide results; [`rescan`] clears them.
static CACHE: Mutex<Option<HashMap<Tool, Result<Resolved, ToolError>>>> = Mutex::new(None);

/// Where `tool` is, resolved once per process.
pub fn resolve(tool: Tool) -> Result<Resolved, ToolError> {
    let mut g = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    g.get_or_insert_with(HashMap::new).entry(tool).or_insert_with(|| resolve_with(tool, &Lookup::from_env(tool))).clone()
}

/// The vetted absolute path of `tool`.
pub fn path(tool: Tool) -> Result<PathBuf, ToolError> {
    resolve(tool).map(|r| r.path)
}

/// Forget every result (Settings → Rescan, after installing a tool).
pub fn rescan() {
    *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = None;
    *LOGIN_PATHS.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// A `Command` for `tool`'s vetted absolute path.
pub fn command(tool: Tool) -> Result<Command, ToolError> {
    path(tool).map(Command::new)
}

/// One row of `GET /api/tools/status`.
#[derive(Clone, Debug, Serialize)]
pub struct Status {
    pub tool: &'static str,
    pub label: &'static str,
    /// `found`, `missing` or `unsafe`.
    pub status: &'static str,
    pub path: Option<PathBuf>,
    pub source: Option<Source>,
    pub version: Option<String>,
    /// Why it is missing or refused.
    pub detail: Option<String>,
}

/// Every tool's status. Runs `--version` for the found ones that have it (a few seconds at most).
pub fn status() -> Vec<Status> {
    Tool::ALL
        .iter()
        .map(|&tool| {
            let base = Status { tool: tool.name(), label: tool.label(), status: "found", path: None, source: None, version: None, detail: None };
            match resolve(tool) {
                Ok(r) => Status { version: version_of(tool, &r.path), path: Some(r.path), source: Some(r.source), ..base },
                Err(e @ ToolError::Missing(_)) => {
                    let mut detail = e.to_string();
                    if tool == Tool::Claude && login_shell_timed_out() {
                        detail.push_str("; your login shell took too long to report its PATH, so it was skipped");
                    }
                    Status { status: "missing", detail: Some(detail), ..base }
                }
                Err(ToolError::Unsafe { path, reason, .. }) => Status { status: "unsafe", path: Some(path), detail: Some(format!("Not used: {reason}.")), ..base },
            }
        })
        .collect()
}

/// The first line of `<tool> --version` (pdftotext prints it on stderr), within 3 seconds.
pub fn version_of(tool: Tool, path: &Path) -> Option<String> {
    use std::io::Read;
    use std::process::Stdio;
    let flag = match tool {
        Tool::Tectonic | Tool::Claude => "--version",
        Tool::Pdftotext => "-v",
        Tool::Osascript | Tool::Open => return None,
    };
    let mut child = Command::new(path).arg(flag).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().ok()?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(std::time::Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let mut text = String::new();
    child.stdout.take()?.read_to_string(&mut text).ok()?;
    if text.trim().is_empty() {
        child.stderr.take()?.read_to_string(&mut text).ok()?;
    }
    text.lines().map(str::trim).find(|l| looks_like_version(l)).map(|l| l.chars().take(60).collect())
}

/// A short line with a dotted number in it ("Tectonic 0.17.0", "2.1.3 (Claude Code)"), not
/// arbitrary output from a program that ignores the flag.
fn looks_like_version(line: &str) -> bool {
    let b = line.as_bytes();
    line.len() <= 80
        && !line.starts_with(['{', '[', '<'])
        && b.windows(3).any(|w| w[0].is_ascii_digit() && w[1] == b'.' && w[2].is_ascii_digit())
}
