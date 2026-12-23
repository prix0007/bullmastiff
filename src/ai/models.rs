//! The Anthropic models (desktop-ai-provider): which model each purpose uses (D4), and checking
//! an API key without spending tokens (D2).
//!
//! **Model choice (D4).** Claude Opus 5.5 is the default for every purpose. The user may choose
//! Claude Sonnet 5.5 or Claude Haiku 5.5 in Settings, and opt into a background model that applies
//! only to the four background purposes ([`Purpose::background`]). The app never picks a cheaper
//! model on its own: a stored value this build does not offer reads as the default.
//!
//! **Key check (D2).** `GET /v1/models`. The key goes only into the `x-api-key` header of this one
//! request. Nothing here logs it, and no error text carries it (the codes are fixed words).

use super::{Purpose, Request};
use crate::store::SharedStore;
use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::time::Duration;

// ------------------------------------------------------------------ model choice (D4)
pub const OPUS: &str = "claude-opus-5-5";
pub const SONNET: &str = "claude-sonnet-5-5";
pub const HAIKU: &str = "claude-haiku-5-5";
/// The models Settings offers, the default first.
pub const OFFERED: [&str; 3] = [OPUS, SONNET, HAIKU];
/// Settings keys: the main model, and the background model (`"none"` or absent: the same model).
pub const MODEL_KEY: &str = "ai.model";
pub const BACKGROUND_KEY: &str = "ai.background_model";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AiModels {
    pub model: String,
    /// None: background work uses [`AiModels::model`].
    pub background_model: Option<String>,
}

impl Default for AiModels {
    fn default() -> Self {
        AiModels { model: OPUS.into(), background_model: None }
    }
}

impl AiModels {
    /// The model a call for `p` uses.
    pub fn for_purpose(&self, p: Purpose) -> &str {
        match &self.background_model {
            Some(b) if p.background() => b,
            _ => &self.model,
        }
    }
}

fn offered(m: &str) -> bool {
    OFFERED.contains(&m)
}

/// The `fallbacks` value for `model`, or None when it has no server-side fallback. Opus 5.5 keeps
/// today's `"default"` form (Anthropic routes by refusal category); Sonnet 5.5 takes `"default"`
/// (its array form may only name `claude-sonnet-5`); Haiku 5.5 has none, and a list is a 400.
pub fn fallbacks(model: &str) -> Option<Value> {
    match model {
        OPUS | SONNET => Some(json!("default")),
        _ => None,
    }
}

/// The stored choice; anything not offered reads as the default.
pub fn load(store: &SharedStore) -> Result<AiModels> {
    let (model, background) = store.with(|s| Ok((s.settings().get(MODEL_KEY)?, s.settings().get(BACKGROUND_KEY)?)))?;
    let pick = |v: Option<Value>| v.as_ref().and_then(Value::as_str).filter(|m| offered(m)).map(str::to_string);
    Ok(AiModels { model: pick(model).unwrap_or_else(|| OPUS.into()), background_model: pick(background) })
}

/// Save the choice. Only the offered models are accepted; a refused save changes nothing.
pub fn save(store: &SharedStore, m: &AiModels) -> Result<()> {
    for v in std::iter::once(&m.model).chain(m.background_model.as_ref()) {
        if !offered(v) {
            bail!("{v} is not one of the offered models ({})", OFFERED.join(", "));
        }
    }
    let background = m.background_model.clone().map_or(json!("none"), Value::String);
    store.with(|s| {
        s.transaction(|s| {
            s.settings().set(MODEL_KEY, &json!(m.model))?;
            s.settings().set(BACKGROUND_KEY, &background)
        })
    })
}

/// `req` with the model the settings choose for its purpose; a request that already names one
/// keeps it. A store error leaves the default.
pub fn apply(store: &SharedStore, req: Request) -> Request {
    if req.model.is_some() {
        return req;
    }
    let m = load(store).unwrap_or_default();
    let model = m.for_purpose(req.purpose).to_string();
    req.with_model(model)
}

// ------------------------------------------------------------------ key check (D2)

/// How long a check may take.
pub const CHECK_TIMEOUT: Duration = Duration::from_secs(15);

/// The result of a check: a code, and (for `ok`) the offered models the key can use.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeyCheck {
    /// `ok`, `invalid_key`, `no_credit`, `rate_limited`, `offline`, `timeout`, or `unavailable`
    /// (Anthropic answered with a server error).
    pub code: &'static str,
    pub models: Vec<String>,
}

impl KeyCheck {
    fn code(code: &'static str) -> KeyCheck {
        KeyCheck { code, models: vec![] }
    }

    /// Anthropic accepted the key (it may still be out of credit or busy).
    pub fn key_accepted(&self) -> bool {
        matches!(self.code, "ok" | "no_credit" | "rate_limited")
    }

    /// The check couldn't reach a verdict on the key (the network or Anthropic failed).
    pub fn unchecked(&self) -> bool {
        matches!(self.code, "offline" | "timeout" | "unavailable")
    }
}

/// Check `key` against `<base>/v1/models` within `timeout`.
pub fn check_key(base: &str, key: &str, timeout: Duration) -> KeyCheck {
    let agent = ureq::AgentBuilder::new().timeout(timeout).redirects(0).build();
    let url = format!("{}/v1/models?limit=100", base.trim_end_matches('/'));
    let res = agent.get(&url).set("x-api-key", key.trim()).set("anthropic-version", super::claude_api::API_VERSION).call();
    match res {
        Ok(r) => {
            let body: Value = r.into_string().ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
            let ids: Vec<&str> = body["data"].as_array().map(|a| a.iter().filter_map(|m| m["id"].as_str()).collect()).unwrap_or_default();
            KeyCheck { code: "ok", models: OFFERED.iter().filter(|m| ids.contains(m)).map(|m| m.to_string()).collect() }
        }
        Err(ureq::Error::Status(status, r)) => {
            let body: Value = r.into_string().ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
            KeyCheck::code(status_code(status, body["error"]["type"].as_str().unwrap_or("")))
        }
        Err(ureq::Error::Transport(t)) => KeyCheck::code(transport_code(&t)),
    }
}

/// The code for an HTTP error status and the error's `type`.
pub fn status_code(status: u16, error_type: &str) -> &'static str {
    match (status, error_type) {
        (_, "billing_error") | (402, _) => "no_credit",
        (401 | 403, _) => "invalid_key",
        (429, _) => "rate_limited",
        _ => "unavailable",
    }
}

fn transport_code(t: &ureq::Transport) -> &'static str {
    use std::error::Error;
    let mut src: Option<&(dyn Error + 'static)> = t.source();
    while let Some(e) = src {
        if let Some(io) = e.downcast_ref::<std::io::Error>() {
            if matches!(io.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) {
                return "timeout";
            }
        }
        src = e.source();
    }
    if t.to_string().contains("timed out") {
        "timeout"
    } else {
        "offline"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statuses() {
        assert_eq!(status_code(401, "authentication_error"), "invalid_key");
        assert_eq!(status_code(403, "billing_error"), "no_credit");
        assert_eq!(status_code(400, "billing_error"), "no_credit");
        assert_eq!(status_code(403, "permission_error"), "invalid_key");
        assert_eq!(status_code(429, "rate_limit_error"), "rate_limited");
        assert_eq!(status_code(529, "overloaded_error"), "unavailable");
        assert!(KeyCheck::code("no_credit").key_accepted());
        assert!(KeyCheck::code("unavailable").unchecked());
        assert!(!KeyCheck::code("invalid_key").key_accepted() && !KeyCheck::code("invalid_key").unchecked());
    }
}
