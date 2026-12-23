//! Web access for the assistant (add-assistant D9): which sites Claude may read, and what it
//! searched and read, parsed from each provider's own record of its tool use.
//!
//! - Claude Code: only `WebSearch` and `WebFetch` (one `WebFetch(domain:…)` rule per allowed
//!   site), parsed from `--output-format stream-json` events ([`parse_cli_stream`]).
//! - API key: the server `web_search` and `web_fetch` tools ([`api_tools`]), parsed from
//!   `server_tool_use` / `*_tool_result` blocks ([`parse_api_blocks`]).
//!
//! Every page and result is untrusted data: callers fence it, and it can only lead to proposals
//! the user accepts. A read outside [`WebPolicy::fetch_hosts`] is never used as a source.

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::OnceLock;

/// Most sites a turn may read.
pub const MAX_FETCH_HOSTS: usize = 16;
/// Longest page text kept from one read (characters).
pub const MAX_PAGE_CHARS: usize = 20_000;
/// Most searches and reads per turn (API `max_uses`; the CLI is stopped past it, harden-assistant H3).
pub const MAX_WEB_USES: u32 = 3;

/// What one model call may do on the web.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebPolicy {
    /// Hosts (lowercase, no `www.`) whose pages may be read.
    pub fetch_hosts: Vec<String>,
    /// Whether web search is on.
    pub search: bool,
    /// Hosts of the URLs in the user's message: any page there may back an action.
    #[serde(default)]
    pub message_hosts: Vec<String>,
    /// The profile's own links (host and path, no scheme): only pages at or under them may back
    /// an action, so a profile link to github.com doesn't make every github.com page a source.
    #[serde(default)]
    pub link_prefixes: Vec<String>,
}

/// `host/path` of a URL, lowercase host, no `www.`, no trailing slash, no query.
fn host_path(url: &str) -> Option<String> {
    let u = url::Url::parse(url.trim()).ok()?;
    let host = host_of(url)?;
    Some(format!("{host}{}", u.path().trim_end_matches('/')))
}

impl WebPolicy {
    /// The policy for a turn: pages on the sites of the URLs in `messages` and of `profile_links`.
    pub fn new(messages: &[&str], profile_links: &[String], search: bool) -> Self {
        let message_hosts = allowed_hosts(messages.iter().copied(), &[]);
        WebPolicy {
            fetch_hosts: allowed_hosts(messages.iter().copied(), profile_links),
            search,
            message_hosts,
            link_prefixes: profile_links.iter().filter_map(|l| host_path(l)).collect(),
        }
    }

    /// Whether a page read at `url` may back an action: on a message's site, or at or under one
    /// of the profile's links. (A policy without that detail falls back to [`allows`](Self::allows).)
    pub fn source_ok(&self, url: &str) -> bool {
        if self.message_hosts.is_empty() && self.link_prefixes.is_empty() {
            return self.allows(url);
        }
        let on_message_site = host_of(url).is_some_and(|h| self.message_hosts.iter().any(|a| h == *a || h.ends_with(&format!(".{a}"))));
        let under_link = host_path(url).is_some_and(|hp| self.link_prefixes.iter().any(|p| hp == *p || hp.starts_with(&format!("{p}/"))));
        on_message_site || under_link
    }

    /// Whether `url` is on an allowed site (the host or a subdomain of it).
    pub fn allows(&self, url: &str) -> bool {
        host_of(url).is_some_and(|h| self.fetch_hosts.iter().any(|a| h == *a || h.ends_with(&format!(".{a}"))))
    }
}

/// One search result (title may be empty).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchHit {
    pub title: String,
    pub url: String,
}

/// Something Claude did on the web during a call.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WebEvent {
    Searched { query: String, results: Vec<SearchHit> },
    /// `text` is set when the page was read; `error` when it wasn't.
    Read { url: String, text: Option<String>, error: Option<String> },
}

/// The host of an http(s) URL, lowercase, without `www.`.
pub fn host_of(url: &str) -> Option<String> {
    let u = url::Url::parse(url.trim()).ok()?;
    if !matches!(u.scheme(), "http" | "https") {
        return None;
    }
    let h = u.host_str()?.trim_end_matches('.').to_ascii_lowercase();
    // Plain host names only: a comma or other odd character would split the CLI's permission
    // rules (`WebFetch(domain:a,b)`) or make the API refuse the request.
    if h.is_empty() || !h.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') {
        return None;
    }
    // No IP addresses or single-label names (localhost, intranet hosts): Claude Code fetches from
    // this computer without the safe fetcher's checks. Tests reach the loopback fixture server
    // with RESUME_ALLOW_PRIVATE_FETCH=1.
    let private = h.parse::<std::net::IpAddr>().is_ok() || !h.contains('.');
    if private && !crate::core::release::private_fetch_from_env() {
        return None;
    }
    Some(h.strip_prefix("www.").map(str::to_string).unwrap_or(h))
}

/// The http(s) URLs written in `text`, trailing punctuation removed.
pub fn urls_in(text: &str) -> Vec<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r#"(?i)https?://[^\s<>()\[\]"'`]+"#).unwrap());
    let mut out: Vec<String> = vec![];
    for m in re.find_iter(text) {
        let u = m.as_str().trim_end_matches(['.', ',', ';', ':', '!', '?']).to_string();
        if host_of(&u).is_some() && !out.contains(&u) {
            out.push(u);
        }
    }
    out
}

/// The sites a turn may read: the hosts of the URLs in the user's messages, then the profile's
/// own links, at most [`MAX_FETCH_HOSTS`].
pub fn allowed_hosts<'a>(user_messages: impl IntoIterator<Item = &'a str>, profile_links: &[String]) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    let urls = user_messages.into_iter().flat_map(urls_in).chain(profile_links.iter().cloned());
    for u in urls {
        if let Some(h) = host_of(&u) {
            if !out.contains(&h) && out.len() < MAX_FETCH_HOSTS {
                out.push(h);
            }
        }
    }
    out
}

fn clip(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

// ------------------------------------------------------------------ Claude Code

/// The Claude Code tools besides WebSearch and WebFetch, all denied (D9): no shell, files,
/// notebooks, agents or todo lists.
pub const CLI_DENIED: &str = "Bash,Read,Write,Edit,MultiEdit,NotebookEdit,Glob,Grep,LS,Task,TodoWrite,KillShell,BashOutput";

/// The CLI flags that give a run web access under `policy` (and nothing else).
pub fn cli_web_args(policy: &WebPolicy) -> Vec<String> {
    let mut tools: Vec<&str> = vec![];
    let mut allowed: Vec<String> = vec![];
    if policy.search {
        tools.push("WebSearch");
        allowed.push("WebSearch".into());
    }
    if !policy.fetch_hosts.is_empty() {
        tools.push("WebFetch");
        allowed.extend(policy.fetch_hosts.iter().map(|h| format!("WebFetch(domain:{h})")));
    }
    let mut a = vec!["--tools".to_string(), tools.join(",")];
    if !allowed.is_empty() {
        a.extend(["--allowedTools".to_string(), allowed.join(",")]);
    }
    a.extend(
        ["--disallowedTools", CLI_DENIED, "--permission-mode", "dontAsk", "--permission-prompts", "none"]
            .iter()
            .map(|s| s.to_string()),
    );
    a
}

/// The text of a tool_result's `content` (a string or a list of text blocks).
fn result_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().filter_map(|b| b.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

/// WebSearch and WebFetch calls started in one stream-json line (an `assistant` event's
/// `tool_use` blocks): (searches, fetches). Anything else counts nothing (harden-assistant H3).
pub fn cli_web_uses(line: &str) -> (u32, u32) {
    let Ok(v) = serde_json::from_str::<Value>(line.trim()) else { return (0, 0) };
    if v.get("type").and_then(Value::as_str) != Some("assistant") {
        return (0, 0);
    }
    let mut n = (0, 0);
    for b in v["message"]["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "tool_use") {
        match b["name"].as_str() {
            Some("WebSearch") => n.0 += 1,
            Some("WebFetch") => n.1 += 1,
            _ => {}
        }
    }
    n
}

/// The WebSearch / WebFetch calls with their results in `claude -p --output-format stream-json
/// --verbose` output (complete or cut short), and the final `result` event if there is one.
pub fn parse_cli_events(stdout: &str) -> (Vec<WebEvent>, Option<Value>) {
    let mut calls: Vec<(String, String, Value)> = vec![];
    let mut events: Vec<WebEvent> = vec![];
    let mut result: Option<Value> = None;
    for line in stdout.lines().map(str::trim).filter(|l| l.starts_with('{')) {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        match v.get("type").and_then(Value::as_str) {
            Some("assistant") => {
                for b in v["message"]["content"].as_array().into_iter().flatten() {
                    if b["type"] == "tool_use" {
                        calls.push((b["id"].as_str().unwrap_or_default().into(), b["name"].as_str().unwrap_or_default().into(), b["input"].clone()));
                    }
                }
            }
            Some("user") => {
                for b in v["message"]["content"].as_array().into_iter().flatten() {
                    if b["type"] != "tool_result" {
                        continue;
                    }
                    let id = b["tool_use_id"].as_str().unwrap_or_default();
                    let Some((_, name, input)) = calls.iter().find(|c| c.0 == id) else { continue };
                    let text = result_text(&b["content"]);
                    let failed = b["is_error"].as_bool().unwrap_or(false);
                    match name.as_str() {
                        "WebSearch" => {
                            let results = urls_in(&text).into_iter().take(10).map(|url| SearchHit { title: String::new(), url }).collect();
                            events.push(WebEvent::Searched { query: clip(input["query"].as_str().unwrap_or_default(), 200), results });
                        }
                        "WebFetch" => {
                            let url = clip(input["url"].as_str().unwrap_or_default(), 500);
                            events.push(if failed {
                                WebEvent::Read { url, text: None, error: Some(clip(text.trim(), 200)) }
                            } else {
                                WebEvent::Read { url, text: Some(clip(&text, MAX_PAGE_CHARS)), error: None }
                            });
                        }
                        _ => {}
                    }
                }
            }
            Some("result") => result = Some(v),
            _ => {}
        }
    }
    (events, result)
}

/// Parse `claude -p --output-format stream-json --verbose`: the final `result` event (as
/// `parse_output` reads it) and the WebSearch / WebFetch calls with their results.
pub fn parse_cli_stream(stdout: &str) -> anyhow::Result<(Value, Vec<WebEvent>)> {
    let (events, result) = parse_cli_events(stdout);
    let r = result.ok_or_else(|| anyhow::anyhow!("Claude Code returned no result"))?;
    let out = crate::ai::claude_code::parse_output(&r.to_string())?;
    Ok((out, events))
}

// ------------------------------------------------------------------ API

/// The server tools for `policy` (no `web_fetch` without an allowed site).
pub fn api_tools(policy: &WebPolicy) -> Vec<Value> {
    let mut t = vec![];
    if policy.search {
        t.push(json!({ "type": "web_search_20260209", "name": "web_search", "max_uses": MAX_WEB_USES }));
    }
    // The API takes 1-64 plain host names: no IP addresses or single-label names (it would refuse
    // the whole request).
    let domains: Vec<&String> = policy.fetch_hosts.iter().filter(|h| h.contains('.') && h.parse::<std::net::IpAddr>().is_err() && !h.starts_with('[')).take(64).collect();
    if !domains.is_empty() {
        t.push(json!({ "type": "web_fetch_20260209", "name": "web_fetch", "max_uses": MAX_WEB_USES, "allowed_domains": domains }));
    }
    t
}

/// The web events in a Messages API response's content blocks.
pub fn parse_api_blocks(content: &[Value]) -> Vec<WebEvent> {
    let mut out = vec![];
    for b in content {
        let ty = b["type"].as_str().unwrap_or_default();
        if ty != "web_search_tool_result" && ty != "web_fetch_tool_result" {
            continue;
        }
        let id = b["tool_use_id"].as_str().unwrap_or_default();
        let input = content.iter().find(|x| x["type"] == "server_tool_use" && x["id"] == id).map(|x| x["input"].clone()).unwrap_or(Value::Null);
        if ty == "web_search_tool_result" {
            let results = b["content"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter(|r| r["type"] == "web_search_result")
                        .take(10)
                        .map(|r| SearchHit { title: clip(r["title"].as_str().unwrap_or_default(), 200), url: clip(r["url"].as_str().unwrap_or_default(), 500) })
                        .collect()
                })
                .unwrap_or_default();
            out.push(WebEvent::Searched { query: clip(input["query"].as_str().unwrap_or_default(), 200), results });
        } else {
            let c = &b["content"];
            let url = clip(c["url"].as_str().or(input["url"].as_str()).unwrap_or_default(), 500);
            if c["type"] == "web_fetch_result" {
                let doc = &c["content"]["source"];
                let text = doc["data"].as_str().filter(|_| doc["type"] == "text").map(|t| clip(t, MAX_PAGE_CHARS));
                let error = text.is_none().then(|| "the page isn't text".to_string());
                out.push(WebEvent::Read { url, text, error });
            } else {
                out.push(WebEvent::Read { url, text: None, error: Some(clip(c["error_code"].as_str().unwrap_or("the page couldn't be read"), 100)) });
            }
        }
    }
    out
}
