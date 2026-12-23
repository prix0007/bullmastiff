//! Model calls through the user's own signed-in Claude Code CLI (their Claude subscription):
//! headless, tool-less runs that answer in the request's JSON schema.

use super::{Provider, Request};
use crate::assist::ChatMsg;
use anyhow::{anyhow, bail, Context, Result};
use serde_json::Value;
use std::time::Duration;

const CLAUDE_CODE_TIMEOUT: Duration = Duration::from_secs(240);

/// Removed from the CLI's environment so it always uses the signed-in subscription, never an API
/// key, another provider or a proxy.
pub const SCRUBBED_ENV: &[&str] = &[
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_CUSTOM_HEADERS",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
];
const MAX_CLI_OUTPUT: usize = 4 * 1024 * 1024;

/// Arguments for a headless, tool-less Claude Code run that answers in `schema`.
/// No tools, MCP servers, settings or saved session: it can only read the prompt and answer.
pub fn args(system: &str, schema: &Value) -> Vec<String> {
    [
        "-p",
        "--output-format",
        "json",
        "--json-schema",
        &schema.to_string(),
        "--tools",
        "",
        "--strict-mcp-config",
        "--setting-sources",
        "",
        "--no-session-persistence",
        "--system-prompt",
        system,
    ]
    .iter()
    .map(|s| s.to_string())
    .collect()
}

/// [`args`] for `req`, plus `--model` when the settings chose one (Settings → AI); without it
/// Claude Code uses its own default.
pub fn request_args(req: &Request) -> Vec<String> {
    with_model(args(&req.system, &req.schema), req)
}

fn with_model(mut a: Vec<String>, req: &Request) -> Vec<String> {
    if let Some(m) = req.model.as_deref().filter(|m| !m.trim().is_empty()) {
        a.push("--model".into());
        a.push(m.to_string());
    }
    a
}

/// The conversation as a labelled transcript (sent on stdin).
pub fn transcript(messages: &[ChatMsg]) -> String {
    let mut s = String::from("Conversation so far (answer the last User message):\n\n");
    for m in messages {
        let who = if m.role == "assistant" { "Assistant" } else { "User" };
        s += &format!("{who}: {}\n\n", m.content.trim());
    }
    s
}

/// Arguments for a headless run with web access (add-assistant D9): the same isolation as
/// [`args`] (no MCP servers, settings or saved session), stream-json output so every web call is
/// visible, and only WebSearch and WebFetch on the allowed sites (see [`crate::ai::web::cli_web_args`]).
pub fn web_args(system: &str, schema: &Value, policy: &crate::ai::web::WebPolicy) -> Vec<String> {
    let mut a: Vec<String> = ["-p", "--output-format", "stream-json", "--verbose", "--json-schema", &schema.to_string()].iter().map(|s| s.to_string()).collect();
    a.extend(crate::ai::web::cli_web_args(policy));
    a.extend(["--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--system-prompt", system].iter().map(|s| s.to_string()));
    a
}

/// The structured answer from `claude -p --output-format json`.
pub fn parse_output(stdout: &str) -> Result<Value> {
    let v: Value = serde_json::from_str(stdout.trim()).context("Claude Code returned unreadable output")?;
    if v.get("is_error").and_then(Value::as_bool).unwrap_or(false) {
        let msg = v.get("result").and_then(Value::as_str).unwrap_or("unknown error");
        bail!("Claude Code: {}", msg.chars().take(300).collect::<String>());
    }
    let out = v.get("structured_output").cloned().or_else(|| {
        v.get("result").and_then(Value::as_str).and_then(|r| serde_json::from_str::<Value>(r).ok())
    });
    out.ok_or_else(|| anyhow!("Claude Code returned no structured reply"))
}

/// The oldest Claude Code with every flag [`args`] and [`web_args`] pass (`--json-schema`,
/// `--tools`, `--strict-mcp-config`, `--setting-sources`, `--no-session-persistence`).
pub const MIN_VERSION: (u32, u32, u32) = (2, 0, 0);

/// Whether a `claude --version` line is new enough.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CliVersion {
    Ok,
    Outdated,
    /// No readable version: not blocked (the run itself reports a real failure).
    Unknown,
}

/// The first `major.minor.patch` in a version line.
pub fn parse_version(line: &str) -> Option<(u32, u32, u32)> {
    line.split(|c: char| !(c.is_ascii_digit() || c == '.')).find_map(|w| {
        let mut it = w.split('.').map(|n| n.parse::<u32>().ok());
        match (it.next(), it.next(), it.next()) {
            (Some(Some(a)), Some(Some(b)), Some(Some(c))) => Some((a, b, c)),
            _ => None,
        }
    })
}

/// [`CliVersion`] of `claude --version`'s line, against [`MIN_VERSION`].
pub fn version_status(line: Option<&str>) -> CliVersion {
    match line.and_then(parse_version) {
        Some(v) if v >= MIN_VERSION => CliVersion::Ok,
        Some(_) => CliVersion::Outdated,
        None => CliVersion::Unknown,
    }
}

/// What a CLI run used (desktop-ai-provider D5): `usage` and `total_cost_usd` from the JSON
/// result, or from the last `result` line of stream-json. None when the CLI reported neither.
pub fn usage_from_output(stdout: &str) -> Option<super::usage::Usage> {
    let whole = serde_json::from_str::<Value>(stdout.trim()).ok();
    let result = whole.or_else(|| {
        stdout.lines().rev().filter_map(|l| serde_json::from_str::<Value>(l.trim()).ok()).find(|v| v.get("type").and_then(Value::as_str) == Some("result"))
    })?;
    let cost = result.get("total_cost_usd").and_then(Value::as_f64).filter(|c| c.is_finite() && *c >= 0.0);
    if result.get("usage").is_none() && cost.is_none() {
        return None;
    }
    let mut u = super::usage::Usage::from_api(&result);
    // The CLI names the models it used as `modelUsage` keys; the first one stands for the call.
    u.model = result.get("modelUsage").and_then(Value::as_object).and_then(|m| m.keys().next().cloned()).unwrap_or_else(|| "claude-code".into());
    u.cli_cost_usd = cost;
    Some(u)
}

/// Only what the HUD needs from `claude auth status`; the account email and org are never kept.
#[derive(Clone, Debug, Default)]
pub struct CliStatus {
    pub logged_in: bool,
    pub plan: Option<String>,
}

pub fn parse_status(stdout: &str) -> Result<CliStatus> {
    let v: Value = serde_json::from_str(stdout.trim()).context("unreadable `claude auth status` output")?;
    Ok(CliStatus {
        logged_in: v.get("loggedIn").and_then(Value::as_bool).unwrap_or(false),
        plan: v
            .get("subscriptionType")
            .and_then(Value::as_str)
            .filter(|p| p.len() <= 40 && p.chars().all(|c| c.is_ascii_alphanumeric() || "_-".contains(c)))
            .map(str::to_string),
    })
}

/// A web run stopped because it started more than [`crate::ai::web::MAX_WEB_USES`] searches or
/// page reads (harden-assistant H3: the API path's `max_uses`): which tool, and what it searched
/// and read before the stop.
#[derive(Debug)]
pub struct WebLimit {
    pub tool: &'static str,
    pub events: Vec<crate::ai::web::WebEvent>,
}

impl std::fmt::Display for WebLimit {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let what = if self.tool == "WebFetch" { "read pages" } else { "searched the web" };
        write!(f, "Claude {what} more than {} times in one answer, so the app stopped it", crate::ai::web::MAX_WEB_USES)
    }
}

impl std::error::Error for WebLimit {}

/// Run the CLI with stdin, a timeout and an output cap, in an empty temporary directory, without
/// ANTHROPIC_API_KEY (so Claude Code uses the signed-in subscription).
fn run_cli(bin: &std::path::Path, args: &[String], stdin: &str, timeout: Duration) -> Result<String> {
    run_cli_limited(bin, args, stdin, timeout, false)
}

/// [`run_cli`]; with `web_limit`, the stream-json output is watched line by line and the process
/// is killed as soon as it starts a fourth WebSearch or WebFetch ([`WebLimit`]).
fn run_cli_limited(bin: &std::path::Path, args: &[String], stdin: &str, timeout: Duration, web_limit: bool) -> Result<String> {
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};
    struct TempDir(std::path::PathBuf);
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let cwd = TempDir(std::env::temp_dir().join(format!(
        "resume-chat-{}-{}-{}",
        std::process::id(),
        crate::tracker::now_ms(),
        SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    )));
    std::fs::create_dir_all(&cwd.0)?;
    let mut cmd = Command::new(bin);
    for k in SCRUBBED_ENV {
        cmd.env_remove(k);
        cmd.env_remove(k.to_ascii_lowercase());
    }
    let mut child = cmd
        .args(args)
        .current_dir(&cwd.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("could not start {}", bin.display()))?;
    let mut si = child.stdin.take().unwrap();
    let input = stdin.to_string();
    let writer = std::thread::spawn(move || {
        let _ = si.write_all(input.as_bytes());
    });
    let so = child.stdout.take().unwrap();
    // 0: within the limit; 1: a fourth search; 2: a fourth page read.
    let over = std::sync::Arc::new(std::sync::atomic::AtomicU8::new(0));
    let over_r = over.clone();
    // What was read so far, also for a run stopped at the web limit (whose reader may still wait
    // on a pipe a grandchild holds open).
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
    let seen_r = seen.clone();
    let reader = std::thread::spawn(move || {
        use std::io::BufRead;
        let mut buf = Vec::new();
        let mut line = Vec::new();
        let mut r = std::io::BufReader::new(so.take(MAX_CLI_OUTPUT as u64));
        let (mut searches, mut fetches) = (0u32, 0u32);
        loop {
            line.clear();
            match r.read_until(b'\n', &mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
            buf.extend_from_slice(&line);
            // Kept up to the line that passed the limit: what came before the stop is reported.
            if web_limit && over_r.load(std::sync::atomic::Ordering::SeqCst) == 0 {
                crate::server::lock(&seen_r).extend_from_slice(&line);
                let (s, f) = crate::ai::web::cli_web_uses(&String::from_utf8_lossy(&line));
                searches += s;
                fetches += f;
                let max = crate::ai::web::MAX_WEB_USES;
                if searches > max || fetches > max {
                    over_r.store(if searches > max { 1 } else { 2 }, std::sync::atomic::Ordering::SeqCst);
                }
            }
        }
        buf
    });
    let mut se = child.stderr.take().unwrap();
    let err_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = se.by_ref().take(64 * 1024).read_to_end(&mut buf);
        buf
    });
    let start = std::time::Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait()? {
            break s;
        }
        let stop = over.load(std::sync::atomic::Ordering::SeqCst);
        if stop != 0 {
            let _ = child.kill();
            let _ = child.wait();
            let out = String::from_utf8_lossy(&crate::server::lock(&seen)).to_string();
            let (events, _) = crate::ai::web::parse_cli_events(&out);
            return Err(WebLimit { tool: if stop == 1 { "WebSearch" } else { "WebFetch" }, events }.into());
        }
        if start.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            bail!("Claude Code took longer than {}s", timeout.as_secs());
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    let _ = writer.join();
    let out = String::from_utf8_lossy(&reader.join().unwrap_or_default()).to_string();
    // The run may have ended before the loop saw it pass the limit: the answer is still refused.
    let stop = over.load(std::sync::atomic::Ordering::SeqCst);
    if stop != 0 {
        let (events, _) = crate::ai::web::parse_cli_events(&String::from_utf8_lossy(&crate::server::lock(&seen)));
        return Err(WebLimit { tool: if stop == 1 { "WebSearch" } else { "WebFetch" }, events }.into());
    }
    let err = String::from_utf8_lossy(&err_reader.join().unwrap_or_default()).to_string();
    if !status.success() && out.trim().is_empty() {
        bail!("Claude Code failed: {}", err.trim().chars().take(300).collect::<String>());
    }
    Ok(out)
}

pub fn status(bin: &std::path::Path) -> Result<CliStatus> {
    let out = run_cli(bin, &["auth".into(), "status".into(), "--json".into()], "", Duration::from_secs(30))?;
    parse_status(&out)
}

/// Model calls through the user's own signed-in Claude Code (their Claude subscription).
pub struct ClaudeCode {
    pub bin: std::path::PathBuf,
}

impl Provider for ClaudeCode {
    fn complete(&self, req: &Request) -> Result<Value> {
        let out = run_cli(&self.bin, &request_args(req), &transcript(&req.messages), CLAUDE_CODE_TIMEOUT)?;
        parse_output(&out)
    }

    fn complete_web(&self, req: &Request) -> Result<(Value, Vec<crate::ai::web::WebEvent>)> {
        self.complete_usage(req, &mut || Ok(())).map(|(v, e, _)| (v, e))
    }

    fn complete_usage(&self, req: &Request, _count: &mut dyn FnMut() -> Result<()>) -> Result<(Value, Vec<crate::ai::web::WebEvent>, Option<super::usage::Usage>)> {
        let Some(policy) = req.web.as_ref().filter(|p| p.search || !p.fetch_hosts.is_empty()) else {
            let out = run_cli(&self.bin, &request_args(req), &transcript(&req.messages), CLAUDE_CODE_TIMEOUT)?;
            return Ok((parse_output(&out)?, vec![], usage_from_output(&out)));
        };
        let out = run_cli_limited(&self.bin, &with_model(web_args(&req.system, &req.schema, policy), req), &transcript(&req.messages), CLAUDE_CODE_TIMEOUT, true)?;
        let (v, events) = crate::ai::web::parse_cli_stream(&out)?;
        Ok((v, events, usage_from_output(&out)))
    }
}
