//! The diagnostics report behind `resume doctor` and `GET /api/system` (desktop-core-portable D7).
//!
//! Each check answers `ok`, `warn` or `fail` with a short message and, unless it is `ok`, a fix
//! hint. The report is read-only: it never creates a folder, seeds a file, takes the data lock or
//! tries a Gmail login. It is redacted: no email address, key or token appears in it (the Gmail
//! check says "Connected", the AI check names the provider kind), and paths under the home folder
//! show as `~` ([`display_path`], then [`crate::core::crash::redact`] on every string).
//!
//! `deep` adds a 1-page LaTeX compile with the resolved tectonic.
// TODO(desktop-core-portable 7): the PDF text check reports pdftotext only; the PdfText backend
// (Pdfium) replaces it, with a round-trip on an embedded sample PDF.

use crate::core::crash::redact;
use crate::core::tools::{self, Tool};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// What the report looks at.
#[derive(Clone, Debug)]
pub struct SystemConfig {
    pub data_dir: PathBuf,
    pub out_dir: PathBuf,
    pub jobs_dir: PathBuf,
    /// Secrets are kept in memory (`RESUME_FAKE_KEYCHAIN=1`): the system keychain is not probed.
    pub fake_keychain: bool,
    /// The canned test assistant is on (`RESUME_FAKE_ASSISTANT=1`).
    pub fake_assistant: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Ok,
    Warn,
    Fail,
}

impl Status {
    pub fn as_str(self) -> &'static str {
        match self {
            Status::Ok => "ok",
            Status::Warn => "warn",
            Status::Fail => "fail",
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Check {
    pub id: String,
    /// `folders`, `data`, `tools`, `services`.
    pub group: &'static str,
    pub label: String,
    pub status: Status,
    pub message: String,
    /// How to fix it (None when `ok`).
    pub hint: Option<String>,
    /// The path the check is about, home shown as `~`.
    pub path: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct Summary {
    pub ok: usize,
    pub warn: usize,
    pub fail: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct SystemReport {
    pub version: &'static str,
    pub os: &'static str,
    pub arch: &'static str,
    pub deep: bool,
    pub summary: Summary,
    pub checks: Vec<Check>,
}

impl SystemReport {
    /// Any `fail` (doctor exits 1).
    pub fn failed(&self) -> bool {
        self.summary.fail > 0
    }
}

/// The current user's home folder (`HOME`), when it is an absolute path.
pub fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from).filter(|h| h.is_absolute() && h != Path::new("/"))
}

/// `path` for display: under `home` it starts with `~`, and the result is redacted.
pub fn display_path(path: &Path, home: Option<&Path>) -> String {
    let shown = match home.and_then(|h| path.strip_prefix(h).ok()) {
        Some(rest) if rest.as_os_str().is_empty() => "~".to_string(),
        Some(rest) => format!("~/{}", rest.display()),
        None => path.display().to_string(),
    };
    redact(&shown)
}

fn check(id: impl Into<String>, group: &'static str, label: impl Into<String>, status: Status, message: impl Into<String>, hint: Option<&str>) -> Check {
    Check { id: id.into(), group, label: label.into(), status, message: message.into(), hint: hint.map(str::to_string), path: None }
}

fn writable(dir: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let Ok(c) = std::ffi::CString::new(dir.as_os_str().as_bytes()) else { return false };
        // SAFETY: `c` is a valid NUL-terminated path; access(2) only reads it.
        unsafe { libc::access(c.as_ptr(), libc::W_OK) == 0 }
    }
    #[cfg(not(unix))]
    {
        std::fs::metadata(dir).is_ok_and(|m| !m.permissions().readonly())
    }
}

fn dir_check(id: &str, label: &str, dir: &Path, home: Option<&Path>) -> Check {
    let mut c = if !dir.exists() {
        check(id, "folders", label, Status::Warn, "Not created yet", Some("It is created when the app starts."))
    } else if !dir.is_dir() {
        check(id, "folders", label, Status::Fail, "Not a folder", Some("Move the file at this path away, then start the app again."))
    } else if !writable(dir) {
        check(id, "folders", label, Status::Fail, "Not writable", Some("Give your user account write access to this folder."))
    } else {
        check(id, "folders", label, Status::Ok, "Writable", None)
    };
    c.path = Some(display_path(dir, home));
    c
}

/// `file:` URI for `db`, percent-encoding the bytes SQLite's URI parser would read as syntax.
fn sqlite_uri(db: &str, query: &str) -> String {
    let mut uri = String::from("file:");
    for c in db.chars() {
        match c {
            '%' | '?' | '#' => uri.push_str(&format!("%{:02X}", c as u32)),
            _ => uri.push(c),
        }
    }
    uri.push('?');
    uri.push_str(query);
    uri
}

/// Open the database without writing anything beside it. A WAL database opened read-only still
/// creates `-wal` and `-shm` files; with no `-wal` file there is no writer and nothing to replay,
/// so the file is opened `immutable` (no side files, no locks). With a `-wal` file (a running
/// server, or one that stopped without a checkpoint) the side files already exist and are read.
fn read_only(db: &Path) -> rusqlite::Result<rusqlite::Connection> {
    let wal = db.with_file_name(format!("{}-wal", db.file_name().unwrap_or_default().to_string_lossy()));
    let query = if wal.exists() { "mode=ro" } else { "mode=ro&immutable=1" };
    let path = db.to_str().ok_or_else(|| rusqlite::Error::InvalidPath(db.to_path_buf()))?;
    rusqlite::Connection::open_with_flags(sqlite_uri(path, query), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_URI | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX)
}

fn database_check(data_dir: &Path, home: Option<&Path>) -> Check {
    let db = data_dir.join(crate::store::import::DB_FILE);
    let newest = crate::store::migrations::MIGRATIONS.iter().map(|m| m.version).max().unwrap_or(0);
    let mut c = if !db.is_file() {
        check("database", "data", "Database", Status::Warn, "Not created yet", Some("Start the app once to create it."))
    } else {
        match read_only(&db).and_then(|c| c.query_row("SELECT COALESCE(MAX(version), 0) FROM schema_migrations", [], |r| r.get::<_, u32>(0))) {
            Ok(v) if v == newest => check("database", "data", "Database", Status::Ok, format!("Schema version {v} (current)"), None),
            Ok(v) if v < newest => check(
                "database",
                "data",
                "Database",
                Status::Warn,
                format!("Schema version {v}; this build uses {newest}"),
                Some("Start the app once: it upgrades the database."),
            ),
            Ok(v) => check(
                "database",
                "data",
                "Database",
                Status::Fail,
                format!("Schema version {v} is newer than this build ({newest})"),
                Some("Update Bullmastiff, or restore a pre-update backup in Settings → Privacy & data."),
            ),
            Err(_) => check("database", "data", "Database", Status::Fail, "Can't be opened", Some("Restore a backup in Settings → Privacy & data.")),
        }
    };
    c.path = Some(display_path(&db, home));
    c
}

/// A setting's JSON value, read-only (None when the database or the key is missing).
fn setting(data_dir: &Path, key: &str) -> Option<serde_json::Value> {
    let db = data_dir.join(crate::store::import::DB_FILE);
    if !db.is_file() {
        return None;
    }
    let text: String = read_only(&db).ok()?.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0)).ok()?;
    serde_json::from_str(&text).ok()
}

fn tool_check(row: &tools::Status, tool: Tool, home: Option<&Path>) -> Check {
    let id = format!("tool:{}", tool.name());
    let required = tool == Tool::Tectonic;
    let env = tool.env_override();
    let mut c = match row.status {
        "found" => {
            let source = match row.source {
                Some(tools::Source::Override) => "your override",
                Some(tools::Source::Bundled) => "bundled",
                Some(tools::Source::Known) => "install folder",
                Some(tools::Source::Path) => "PATH",
                Some(tools::Source::Shell) => "your login shell's PATH",
                None => "",
            };
            let msg = [row.version.clone().unwrap_or_else(|| "Found".into()), source.to_string()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
            check(&id, "tools", tool.label(), Status::Ok, msg, None)
        }
        "unsafe" => {
            let hint = match env {
                Some(e) => format!("Make its folder writable only by you, or set {e} to a safe copy."),
                None => "Make its folder writable only by you.".into(),
            };
            check(&id, "tools", tool.label(), if required { Status::Fail } else { Status::Warn }, row.detail.clone().unwrap_or_else(|| "Blocked".into()), Some(&hint))
        }
        _ => {
            let hint = match tool {
                Tool::Tectonic => "Install tectonic, or set RESUME_TECTONIC to its full path. Resumes can't be built without it.".to_string(),
                Tool::Pdftotext => "Optional: it checks the PDF's text. Set RESUME_PDFTOTEXT to use one; without it, upload resumes as DOCX or TXT.".to_string(),
                Tool::Claude => "Optional: only for the Claude Code chat provider. Set RESUME_CLAUDE_BIN to use one.".to_string(),
                Tool::Osascript | Tool::Open => "Part of macOS: check that /usr/bin is intact.".to_string(),
            };
            check(&id, "tools", tool.label(), if required { Status::Fail } else { Status::Warn }, "Not installed", Some(&hint))
        }
    };
    c.path = row.path.as_deref().map(|p| display_path(p, home));
    c
}

fn keyring_check(fake: bool) -> Check {
    let label = "Keychain";
    if fake {
        return check("keyring", "services", label, Status::Ok, "Test keychain (in memory)", None);
    }
    // A read of an account that never exists: it reaches the keychain without touching an item.
    use crate::core::secrets::SecretStore;
    match crate::core::secrets::gmail_store(false).get("bullmastiff-doctor-probe") {
        Ok(_) => check("keyring", "services", label, Status::Ok, "Reachable", None),
        Err(_) if !cfg!(target_os = "macos") => check("keyring", "services", label, Status::Warn, "Not available on this system yet", Some("Gmail and job-board keys can't be saved here yet.")),
        Err(_) => check("keyring", "services", label, Status::Fail, "Bullmastiff couldn't use the system keychain", Some("Allow access and try again.")),
    }
}

fn browser_check(data_dir: &Path, home: Option<&Path>) -> Check {
    use crate::apply::browser::{self, ChromiumConfig, RealFs};
    let label = "Browser for auto-apply";
    if ChromiumConfig::from_env().disabled {
        return check("browser", "services", label, Status::Ok, "Auto-apply is off", None);
    }
    // The same order as the launcher (`BrowserPicker::selected`): the override, the choice saved
    // in Settings while it is still installed, else the first one found. Read-only.
    let saved = setting(data_dir, browser::SETTING_KEY).and_then(|v| v["path"].as_str().map(PathBuf::from)).filter(|p| p.is_absolute() && p.is_file());
    let path = browser::override_from_vars(|k| std::env::var(k).ok()).or(saved).or_else(|| browser::detect_browsers(&RealFs).into_iter().next().map(|c| c.path));
    let Some(path) = path.filter(|p| p.is_file()) else {
        return check("browser", "services", label, Status::Warn, "No supported browser found", Some("Install Brave, Chrome or Edge to use auto-apply. Everything else works without it."));
    };
    let name = path
        .ancestors()
        .find(|a| a.extension().is_some_and(|e| e == "app"))
        .and_then(|a| a.file_stem())
        .map(|s| s.to_string_lossy().into_owned())
        .and_then(|stem| browser::KNOWN_BROWSERS.iter().find(|k| k.app == stem).map(|k| k.name.to_string()).or(Some(stem)))
        .unwrap_or_else(|| "Custom browser".to_string());
    let mut c = check("browser", "services", label, Status::Ok, &name, None);
    c.path = Some(display_path(&path, home));
    c
}

fn ai_check(fake: bool, claude_found: bool) -> Check {
    let label = "AI provider";
    let mut kinds = vec![];
    if crate::ai::ClaudeApi::from_env().is_some() {
        kinds.push("API key (developer override)");
    }
    if claude_found {
        kinds.push("Claude Code");
    }
    if fake {
        kinds.push("test assistant");
    }
    if kinds.is_empty() {
        check("ai_provider", "services", label, Status::Warn, "Off", Some(crate::ai::copy::DOCTOR_AI_OFF))
    } else {
        check("ai_provider", "services", label, Status::Ok, kinds.join(" · "), None)
    }
}

fn gmail_check(data_dir: &Path) -> Check {
    let mail = setting(data_dir, crate::outreach_api::MAIL_SETTINGS_KEY);
    let connected = mail.as_ref().is_some_and(|m| m["email"].as_str().is_some_and(|e| !e.trim().is_empty()) && m["has_secret"].as_bool() == Some(true));
    // Never the address, and no login attempt.
    check("gmail", "services", "Gmail", Status::Ok, if connected { "Connected" } else { "Not connected (optional)" }, None)
}

/// A 1-page sample through tectonic (`deep` only).
fn latex_check() -> Check {
    let label = "Sample PDF build";
    let fail = |msg: String| check("latex", "tools", label, Status::Fail, msg, Some("Run the deep check again; on a first run tectonic downloads its files and needs the network."));
    let Ok(mut cmd) = tools::command(Tool::Tectonic) else {
        return check("latex", "tools", label, Status::Fail, "tectonic isn't available", Some("Install tectonic, or set RESUME_TECTONIC to its full path."));
    };
    let dir = std::env::temp_dir().join(format!("bullmastiff-doctor-{}-{}", std::process::id(), crate::tracker::now_ms()));
    if std::fs::create_dir_all(&dir).is_err() {
        return fail("Couldn't create a temporary folder".into());
    }
    let tex = "\\documentclass{article}\\begin{document}Bullmastiff sample.\\end{document}\n";
    let started = Instant::now();
    let result = std::fs::write(dir.join("sample.tex"), tex).map_err(|e| e.to_string()).and_then(|()| {
        let mut child = cmd
            .args(["--chatter", "minimal", "--outdir", "."])
            .arg("sample.tex")
            .current_dir(&dir)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let deadline = started + Duration::from_secs(180);
        loop {
            match child.try_wait() {
                Ok(Some(s)) if s.success() => return Ok(()),
                Ok(Some(_)) => return Err("tectonic reported an error".to_string()),
                Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(100)),
                Ok(None) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("timed out after 3 minutes".to_string());
                }
                Err(e) => return Err(e.to_string()),
            }
        }
    });
    let ok = result.is_ok() && dir.join("sample.pdf").is_file();
    let _ = std::fs::remove_dir_all(&dir);
    match result {
        Ok(()) if ok => check("latex", "tools", label, Status::Ok, format!("Built in {:.1} s", started.elapsed().as_secs_f32()), None),
        Ok(()) => fail("No PDF was produced".into()),
        Err(e) => fail(format!("Failed: {}", redact(&e))),
    }
}

/// The report. Runs each tool's `--version` (a few seconds at most) and, with `deep`, a sample
/// build (up to 3 minutes): call it off the async workers.
pub fn report(cfg: &SystemConfig, deep: bool) -> SystemReport {
    let home = home_dir();
    let home = home.as_deref();
    let mut checks = vec![
        dir_check("data_dir", "Data folder", &cfg.data_dir, home),
        dir_check("output_dir", "Output folder", &cfg.out_dir, home),
        dir_check("jobs_dir", "Saved jobs folder", &cfg.jobs_dir, home),
        database_check(&cfg.data_dir, home),
    ];
    let rows = tools::status();
    let wanted: &[Tool] = if cfg!(target_os = "macos") { &Tool::ALL } else { &[Tool::Tectonic, Tool::Pdftotext, Tool::Claude] };
    for &tool in wanted {
        if let Some(row) = rows.iter().find(|r| r.tool == tool.name()) {
            checks.push(tool_check(row, tool, home));
        }
    }
    let found = |t: Tool| rows.iter().any(|r| r.tool == t.name() && r.status == "found");
    checks.push(if found(Tool::Pdftotext) {
        check("pdf_text", "tools", "PDF text", Status::Ok, "Backend: pdftotext", None)
    } else {
        check("pdf_text", "tools", "PDF text", Status::Warn, "PDF reading isn't available", Some("Upload a DOCX or TXT instead."))
    });
    if deep {
        checks.push(latex_check());
    }
    checks.push(keyring_check(cfg.fake_keychain));
    checks.push(browser_check(&cfg.data_dir, home));
    checks.push(ai_check(cfg.fake_assistant, found(Tool::Claude)));
    checks.push(gmail_check(&cfg.data_dir));
    for c in &mut checks {
        c.message = redact(&c.message);
        c.label = redact(&c.label);
        c.hint = c.hint.as_deref().map(redact);
    }
    let mut summary = Summary::default();
    for c in &checks {
        match c.status {
            Status::Ok => summary.ok += 1,
            Status::Warn => summary.warn += 1,
            Status::Fail => summary.fail += 1,
        }
    }
    SystemReport { version: env!("CARGO_PKG_VERSION"), os: std::env::consts::OS, arch: std::env::consts::ARCH, deep, summary, checks }
}

fn plural(n: usize, word: &str) -> String {
    format!("{n} {word}{}", if n == 1 { "" } else { "s" })
}

/// "All 12 checks passed", or "1 problem, 2 warnings".
pub fn summary_text(s: &Summary) -> String {
    match (s.fail, s.warn) {
        (0, 0) => format!("All {} passed", plural(s.ok, "check")),
        (0, w) => plural(w, "warning"),
        (f, 0) => plural(f, "problem"),
        (f, w) => format!("{}, {}", plural(f, "problem"), plural(w, "warning")),
    }
}

/// `resume doctor`'s text output: one line per check, a fix line under each that needs one.
pub fn to_text(r: &SystemReport) -> String {
    let mut s = format!("Bullmastiff doctor {} ({} {}){}\n", r.version, r.os, r.arch, if r.deep { ", deep check" } else { "" });
    let width = r.checks.iter().map(|c| c.label.chars().count()).max().unwrap_or(0);
    for c in &r.checks {
        let detail = match &c.path {
            Some(p) => format!("{}  ({p})", c.message),
            None => c.message.clone(),
        };
        s.push_str(&format!("{:<5} {:<width$}  {detail}\n", c.status.as_str(), c.label));
        if let Some(h) = &c.hint {
            s.push_str(&format!("{:<5} {:<width$}  Fix: {h}\n", "", ""));
        }
    }
    s.push_str(&format!("\n{}\n", summary_text(&r.summary)));
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_database_uri_escapes_uri_syntax() {
        assert_eq!(sqlite_uri("/tmp/a b/50%?#/resume.db", "mode=ro"), "file:/tmp/a b/50%25%3F%23/resume.db?mode=ro");
    }

    #[test]
    fn home_paths_show_as_tilde() {
        let home = Path::new("/home/jordan");
        assert_eq!(display_path(Path::new("/home/jordan/Bullmastiff/data"), Some(home)), "~/Bullmastiff/data");
        assert_eq!(display_path(home, Some(home)), "~");
        assert_eq!(display_path(Path::new("/opt/homebrew/bin/tectonic"), Some(home)), "/opt/homebrew/bin/tectonic");
        // Another user's macOS home is still redacted.
        assert_eq!(display_path(Path::new("/Users/someone/x"), None), "~/x");
    }

    #[test]
    fn summaries_read_plainly() {
        assert_eq!(summary_text(&Summary { ok: 12, warn: 0, fail: 0 }), "All 12 checks passed");
        assert_eq!(summary_text(&Summary { ok: 3, warn: 1, fail: 2 }), "2 problems, 1 warning");
    }
}
