//! Claude over HTTPS with the user's API key (Rust has no official SDK). The key comes from the
//! keychain or ANTHROPIC_API_KEY (`api::ai_api`); it is only ever sent in the request header.

use super::{Provider, Purpose, Request};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

pub const MODEL: &str = "claude-opus-5-5";
/// Where the Messages and Models APIs live (tests point a [`ClaudeApi`] at a loopback mock).
pub const API_BASE: &str = "https://api.anthropic.com";
pub const API_VERSION: &str = "2026-10-21";
const FALLBACK_BETA: &str = "server-side-fallback-2026-07-01";

/// Messages API request body (pure, so it can be tested offline): structured output in the
/// request's schema, the purpose's effort, and server-side fallbacks.
pub fn build_request(req: &Request) -> Value {
    let mut body = build_plain(req);
    if let Some(p) = &req.web {
        let tools = crate::ai::web::api_tools(p);
        if !tools.is_empty() {
            body["tools"] = Value::Array(tools);
        }
    }
    body
}

fn build_plain(req: &Request) -> Value {
    let model = req.model.as_deref().unwrap_or(MODEL);
    let mut body = json!({
        "model": model,
        "max_tokens": 16000,
        "output_config": {
            "effort": req.purpose.effort(),
            "format": { "type": "json_schema", "schema": req.schema }
        },
        "system": req.system,
        "messages": req.messages.iter().map(|m| json!({ "role": m.role, "content": m.content })).collect::<Vec<_>>()
    });
    // Server-side fallbacks only where the model has them (desktop-ai-provider D4).
    if let Some(f) = super::models::fallbacks(model) {
        body["fallbacks"] = f;
    }
    body
}

/// The structured answer from a Messages API response, rejecting refusals and truncation.
pub fn parse_response(v: &Value, purpose: Purpose) -> Result<Value> {
    let polish = purpose == Purpose::Polish;
    match v.get("stop_reason").and_then(Value::as_str) {
        Some("refusal") if polish => bail!("Claude declined to polish this email; kept the original"),
        Some("refusal") => bail!("Claude declined to answer that"),
        Some("max_tokens") if polish => bail!("polish was cut off; kept the original"),
        Some("max_tokens") => bail!("the answer was cut off; try a narrower question"),
        _ => {}
    }
    // With server tools the answer is the text after the last tool block (text before it is
    // between tool calls); citations can split it into several text blocks, joined here.
    let blocks: &[Value] = v.get("content").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let after = blocks.iter().rposition(|x| x.get("type").and_then(Value::as_str) != Some("text")).map_or(0, |i| i + 1);
    let text: String = blocks[after..].iter().filter_map(|b| b.get("text").and_then(Value::as_str)).collect();
    if text.is_empty() {
        bail!(if polish { "polish response had no text" } else { "no answer text" });
    }
    serde_json::from_str(&text).context(if polish { "polish response was not the expected JSON" } else { "answer was not the expected JSON" })
}

/// [`parse_response`] and what the response used (desktop-ai-provider D5).
pub fn parse_response_usage(v: &Value, purpose: Purpose) -> Result<(Value, super::usage::Usage)> {
    Ok((parse_response(v, purpose)?, super::usage::Usage::from_api(v)))
}

/// The API provider. No `Debug`: the key must never reach a log line.
pub struct ClaudeApi {
    api_key: String,
    base: String,
}

impl ClaudeApi {
    /// ANTHROPIC_API_KEY, when set (the CLI commands and the developer override).
    pub fn from_env() -> Option<Self> {
        env_key().map(|k| ClaudeApi::new(k, API_BASE))
    }

    /// A provider for `api_key` against `base` ([`API_BASE`] outside tests).
    pub fn new(api_key: impl Into<String>, base: impl Into<String>) -> Self {
        ClaudeApi { api_key: api_key.into().trim().to_string(), base: base.into().trim_end_matches('/').to_string() }
    }
}

/// ANTHROPIC_API_KEY, trimmed, when set and not blank.
pub fn env_key() -> Option<String> {
    std::env::var("ANTHROPIC_API_KEY").ok().map(|k| k.trim().to_string()).filter(|k| !k.is_empty())
}

/// Most times a paused server-tool turn is continued.
const MAX_PAUSES: usize = 3;

impl ClaudeApi {
    fn post(&self, req: &Request, body: &Value) -> Result<Value> {
        let agent = ureq::AgentBuilder::new().timeout(req.purpose.timeout()).build();
        let mut call = agent
            .post(&format!("{}/v1/messages", self.base))
            .set("x-api-key", &self.api_key)
            .set("anthropic-version", API_VERSION)
            .set("content-type", "application/json");
        // The fallback beta only goes with `fallbacks` (desktop-ai-provider D4).
        if body.get("fallbacks").is_some() {
            call = call.set("anthropic-beta", FALLBACK_BETA);
        }
        let res = call.send_string(&body.to_string());
        match res {
            Ok(r) => serde_json::from_str(&r.into_string().context("reading the Claude response")?).context("Claude response was not JSON"),
            Err(ureq::Error::Status(code, r)) => {
                let body = r.into_string().unwrap_or_default();
                let msg = serde_json::from_str::<Value>(&body).ok().and_then(|j| j["error"]["message"].as_str().map(str::to_string)).unwrap_or(body);
                bail!("Claude API error {code}: {}", msg.chars().take(200).collect::<String>());
            }
            Err(e) => bail!("could not reach the Claude API: {e}"),
        }
    }
}

/// Continue a `pause_turn` response: the paused assistant content goes back as the last turn.
pub fn continue_paused(body: &Value, paused: &Value) -> Value {
    let mut next = body.clone();
    if let Some(m) = next["messages"].as_array_mut() {
        m.push(json!({ "role": "assistant", "content": paused["content"].clone() }));
    }
    next
}

/// Send `body` with `post`, continuing `pause_turn` responses (at most [`MAX_PAUSES`] times).
/// `count` runs before every continuation (harden-assistant H2: each is a provider call against
/// the daily cap); its error ends the call before anything more is sent.
pub fn run_paused(
    body: &Value,
    purpose: Purpose,
    post: &mut dyn FnMut(&Value) -> Result<Value>,
    count: &mut dyn FnMut() -> Result<()>,
) -> Result<(Value, Vec<crate::ai::web::WebEvent>)> {
    run_paused_usage(body, purpose, post, count).map(|(v, e, _)| (v, e))
}

/// [`run_paused`], also returning the usage summed over every round (desktop-ai-provider D5).
pub fn run_paused_usage(
    body: &Value,
    purpose: Purpose,
    post: &mut dyn FnMut(&Value) -> Result<Value>,
    count: &mut dyn FnMut() -> Result<()>,
) -> Result<(Value, Vec<crate::ai::web::WebEvent>, super::usage::Usage)> {
    let mut body = body.clone();
    let mut events = vec![];
    let mut usage = super::usage::Usage::default();
    for i in 0..=MAX_PAUSES {
        if i > 0 {
            count()?;
        }
        let v = post(&body)?;
        usage.add(&super::usage::Usage::from_api(&v));
        if let Some(c) = v["content"].as_array() {
            events.extend(crate::ai::web::parse_api_blocks(c));
        }
        if v["stop_reason"] == "pause_turn" {
            body = continue_paused(&body, &v);
            continue;
        }
        return Ok((parse_response(&v, purpose)?, events, usage));
    }
    bail!("Claude kept searching; try a narrower question")
}

impl Provider for ClaudeApi {
    fn complete_web(&self, req: &Request) -> Result<(Value, Vec<crate::ai::web::WebEvent>)> {
        self.complete_web_counted(req, &mut || Ok(()))
    }

    fn complete_web_counted(&self, req: &Request, count: &mut dyn FnMut() -> Result<()>) -> Result<(Value, Vec<crate::ai::web::WebEvent>)> {
        run_paused(&build_request(req), req.purpose, &mut |b: &Value| self.post(req, b), count)
    }

    fn complete_usage(&self, req: &Request, count: &mut dyn FnMut() -> Result<()>) -> Result<(Value, Vec<crate::ai::web::WebEvent>, Option<super::usage::Usage>)> {
        let (v, events, usage) = run_paused_usage(&build_request(req), req.purpose, &mut |b: &Value| self.post(req, b), count)?;
        Ok((v, events, Some(usage)))
    }

    fn complete(&self, req: &Request) -> Result<Value> {
        // Without web access a request has no tools and never pauses.
        let plain = Request { web: None, ..req.clone() };
        let v = self.post(&plain, &build_request(&plain))?;
        parse_response(&v, req.purpose)
    }
}
