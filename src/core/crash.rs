//! Local crash records and logs (desktop-shell-macos D11). Nothing here sends anything.
//!
//! - [`redact`] strips emails, key shapes, session tokens, home paths and app-password shapes. It
//!   is applied to every crash file, to Diagnostics → Copy report and to the issue link.
//! - [`install_panic_hook`] writes `crash-<ms>.txt` (version, OS, the panic and a backtrace,
//!   redacted) into the logs folder, then calls the previous hook.
//! - [`supervise`] runs a background task under a panic boundary and restarts it after a panic,
//!   so one failing poller never takes the app down.
//! - [`issue_url`] is the prefilled GitHub issue the user opens and submits themselves.
//! - With the `desktop` feature, [`redirect_stderr`] sends fd 2 to `<logs>/hud-YYYY-MM-DD.log`
//!   (0600), switching files at local midnight and keeping [`LOGS_KEPT`].

use regex::Regex;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};
use std::time::Duration;

/// Daily logs kept.
pub const LOGS_KEPT: usize = 7;
/// The issue link's encoded body is cut to this many bytes.
pub const ISSUE_BODY_LIMIT: usize = 6 * 1024;
/// Crash files kept (the newest).
pub const CRASHES_KEPT: usize = 20;
/// Lines of the newest log in a Diagnostics report.
const REPORT_LOG_LINES: usize = 200;

struct Rule {
    re: Regex,
    with: &'static str,
}

fn rules() -> &'static [Rule] {
    static RULES: OnceLock<Vec<Rule>> = OnceLock::new();
    RULES.get_or_init(|| {
        let r = |p: &str, with: &'static str| Rule { re: Regex::new(p).expect("a valid redaction pattern"), with };
        vec![
            // Session tokens keep their label: `__session?t=<token>`, `bm_session=<token>`, `Bearer <token>`.
            r(r"(?i)(__session\?t=|bm_session=|\bbearer\s+)[A-Za-z0-9._~+/=\-]+", "${1}<token>"),
            // Key shapes: Anthropic and OpenAI-style, GitHub, AWS, Slack.
            r(r"\bsk-ant-[A-Za-z0-9_\-]+", "<key>"),
            r(r"\bsk-[A-Za-z0-9_\-]{20,}", "<key>"),
            r(r"\bgh[pousr]_[A-Za-z0-9]{20,}", "<key>"),
            r(r"\bAKIA[0-9A-Z]{16}\b", "<key>"),
            r(r"\bxox[abprs]-[A-Za-z0-9\-]{10,}", "<key>"),
            // A bare 64-hex session token.
            r(r"\b[0-9a-f]{64}\b", "<token>"),
            r(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}", "<email>"),
            // Home folders: /Users/<name> (macOS), /home/<name> (Linux).
            r(r"/(?:Users|home)/[^/\s:]+", "~"),
            // Google app passwords: 16 lowercase letters, often in groups of four.
            r(r"\b[a-z]{4} [a-z]{4} [a-z]{4} [a-z]{4}\b", "<secret>"),
            r(r"\b[a-z]{16}\b", "<secret>"),
        ]
    })
}

/// `text` without emails, keys, tokens, home paths or app-password shapes.
pub fn redact(text: &str) -> String {
    let mut out = text.to_string();
    for rule in rules() {
        if rule.re.is_match(&out) {
            out = rule.re.replace_all(&out, rule.with).into_owned();
        }
    }
    out
}

/// The app's version, OS and architecture (the head of every crash file and report).
fn header() -> String {
    format!("Version: {}\nOS: {} ({})\n", env!("CARGO_PKG_VERSION"), std::env::consts::OS, std::env::consts::ARCH)
}

static LOGS_DIR: RwLock<Option<PathBuf>> = RwLock::new(None);

/// Where crash files and logs go (the desktop app sets it at start; `resume serve` leaves it unset).
pub fn set_logs_dir(dir: Option<PathBuf>) {
    *LOGS_DIR.write().unwrap_or_else(|e| e.into_inner()) = dir;
}

pub fn logs_dir() -> Option<PathBuf> {
    LOGS_DIR.read().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Write a redacted `crash-<ms>.txt` into `dir` on every panic, then run the previous hook.
pub fn install_panic_hook(dir: &Path) {
    let dir = dir.to_path_buf();
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let bt = std::backtrace::Backtrace::force_capture();
        let thread = std::thread::current().name().unwrap_or("unnamed").to_string();
        let text = format!(
            "Bullmastiff crash report\n{}Time (ms since epoch): {}\nThread: {thread}\nPanic: {info}\n\nBacktrace:\n{bt}\n",
            header(),
            crate::tracker::now_ms()
        );
        let _ = write_crash(&dir, &redact(&text));
        previous(info);
    }));
}

fn write_crash(dir: &Path, text: &str) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let mut ms = crate::tracker::now_ms();
    loop {
        let path = dir.join(format!("crash-{ms}.txt"));
        let mut o = std::fs::OpenOptions::new();
        o.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            o.mode(0o600);
        }
        match o.open(&path) {
            Ok(mut f) => {
                use std::io::Write;
                f.write_all(text.as_bytes())?;
                // A task that keeps panicking must not fill the disk: keep the newest crash files.
                for old in crash_files(dir).into_iter().skip(CRASHES_KEPT) {
                    let _ = std::fs::remove_file(reviewed_marker(&old));
                    let _ = std::fs::remove_file(old);
                }
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => ms += 1,
            Err(e) => return Err(e),
        }
    }
}

fn crash_files(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<(u64, PathBuf)> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter_map(|e| {
                    let name = e.file_name().to_string_lossy().into_owned();
                    let ms = name.strip_prefix("crash-")?.strip_suffix(".txt")?.parse().ok()?;
                    Some((ms, e.path()))
                })
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v.into_iter().rev().map(|(_, p)| p).collect()
}

/// The newest crash file not yet reviewed (shown once on the next launch).
pub fn unreviewed(dir: &Path) -> Option<PathBuf> {
    crash_files(dir).into_iter().find(|p| !reviewed_marker(p).exists())
}

fn reviewed_marker(crash: &Path) -> PathBuf {
    crash.with_extension("reviewed")
}

/// Mark a crash file as seen (Not now, Review & report).
pub fn mark_reviewed(crash: &Path) {
    let _ = std::fs::write(reviewed_marker(crash), b"");
}

/// Run `fut` behind a panic boundary: None when it panicked (or was cancelled). Dropping the
/// returned future stops `fut` too.
pub async fn catch<T: Send + 'static>(fut: impl Future<Output = T> + Send + 'static) -> Option<T> {
    let inner = tokio::spawn(fut);
    let _guard = AbortOnDrop(inner.abort_handle());
    inner.await.ok()
}

struct AbortOnDrop(tokio::task::AbortHandle);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Run `make()`'s task; if it panics, log it and start a fresh one after a short, growing pause.
/// Ends when a run returns. Aborting the returned handle also stops the running task.
pub fn supervise<F, Fut>(name: &'static str, mut make: F) -> tokio::task::JoinHandle<()>
where
    F: FnMut() -> Fut + Send + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    tokio::spawn(async move {
        let mut pause = Duration::from_millis(100);
        loop {
            let inner = tokio::spawn(make());
            let guard = AbortOnDrop(inner.abort_handle());
            let result = inner.await;
            drop(guard);
            match result {
                Ok(()) => return,
                Err(e) if e.is_panic() => {
                    eprintln!("{name} panicked; restarting it in {:.1}s", pause.as_secs_f32());
                    tokio::time::sleep(pause).await;
                    pause = (pause * 2).min(Duration::from_secs(60));
                }
                Err(_) => return,
            }
        }
    })
}

/// Percent-encode everything but RFC 3986's unreserved characters.
fn encode_component(text: &str, limit: usize) -> String {
    let mut out = String::new();
    for c in text.chars() {
        let piece = if c.is_ascii_alphanumeric() || "-_.~".contains(c) {
            c.to_string()
        } else {
            let mut buf = [0u8; 4];
            c.encode_utf8(&mut buf).bytes().map(|b| format!("%{b:02X}")).collect()
        };
        if out.len() + piece.len() > limit {
            break;
        }
        out.push_str(&piece);
    }
    out
}

/// The prefilled issue for `repo` (`https://github.com/<org>/<repo>`): the crash template and the
/// redacted `body`, its encoded form cut to [`ISSUE_BODY_LIMIT`] bytes.
pub fn issue_url(repo: &str, body: &str) -> String {
    format!("{}/issues/new?template=crash.yml&body={}", repo.trim_end_matches('/'), encode_component(&redact(body), ISSUE_BODY_LIMIT))
}

/// `hud-YYYY-MM-DD.log`.
pub fn log_name(year: i32, month: u32, day: u32) -> String {
    format!("hud-{year:04}-{month:02}-{day:02}.log")
}

fn daily_logs(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .map(|e| e.path())
                .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("hud-") && n.ends_with(".log") && n.len() == "hud-2026-01-01.log".len()))
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v
}

/// Keep the `keep` newest daily logs (crash files are left alone).
pub fn prune_logs(dir: &Path, keep: usize) {
    let logs = daily_logs(dir);
    let n = logs.len().saturating_sub(keep);
    for old in &logs[..n] {
        let _ = std::fs::remove_file(old);
    }
}

fn tail(text: &str, lines: usize) -> String {
    let all: Vec<&str> = text.lines().collect();
    all[all.len().saturating_sub(lines)..].join("\n")
}

/// Diagnostics → Copy report: the version, the newest crash file and the end of the newest log,
/// all redacted.
pub fn report(logs: Option<&Path>) -> String {
    let mut out = format!("Bullmastiff diagnostics\n{}", header());
    if let Some(dir) = logs {
        if let Some(crash) = crash_files(dir).into_iter().next() {
            if let Ok(text) = std::fs::read_to_string(&crash) {
                out.push_str(&format!("\n--- Last crash ({}) ---\n{}\n", crash.file_name().unwrap_or_default().to_string_lossy(), tail(&text, 80)));
            }
        }
        let newest = daily_logs(dir).pop().or_else(|| Some(dir.join("hud.log")).filter(|p| p.exists()));
        if let Some(log) = newest {
            if let Ok(text) = std::fs::read_to_string(&log) {
                out.push_str(&format!("\n--- Log ({}) ---\n{}\n", log.file_name().unwrap_or_default().to_string_lossy(), tail(&text, REPORT_LOG_LINES)));
            }
        }
    } else {
        out.push_str("\nNo log folder (started from the command line: the log is the terminal).\n");
    }
    redact(&out)
}

/// Send fd 2 (every `eprintln!`) to `<logs>/hud-YYYY-MM-DD.log`, switching at local midnight and
/// keeping [`LOGS_KEPT`] days. Skipped when stderr is a terminal.
#[cfg(feature = "desktop")]
pub fn redirect_stderr(logs: &Path) {
    if unsafe { libc::isatty(2) } == 1 {
        return;
    }
    if std::fs::create_dir_all(logs).is_err() {
        return;
    }
    let today = local_date();
    if !point_stderr_at(logs, today) {
        return;
    }
    prune_logs(logs, LOGS_KEPT);
    let logs = logs.to_path_buf();
    let _ = std::thread::Builder::new().name("log-rotation".into()).spawn(move || {
        let mut current = today;
        loop {
            std::thread::sleep(Duration::from_secs(30));
            let now = local_date();
            if now != current && point_stderr_at(&logs, now) {
                current = now;
                prune_logs(&logs, LOGS_KEPT);
            }
        }
    });
}

#[cfg(feature = "desktop")]
fn point_stderr_at(logs: &Path, (y, m, d): (i32, u32, u32)) -> bool {
    use std::os::unix::fs::OpenOptionsExt;
    use std::os::unix::io::AsRawFd;
    let Ok(f) = std::fs::OpenOptions::new().create(true).append(true).mode(0o600).open(logs.join(log_name(y, m, d))) else { return false };
    unsafe { libc::dup2(f.as_raw_fd(), 2) != -1 }
}

/// Today's local date.
#[cfg(feature = "desktop")]
fn local_date() -> (i32, u32, u32) {
    let now = unsafe { libc::time(std::ptr::null_mut()) };
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::localtime_r(&now, &mut tm) };
    (tm.tm_year + 1900, (tm.tm_mon + 1) as u32, tm.tm_mday as u32)
}
