//! Usage capture, the cost estimate and the optional monthly cap (desktop-ai-provider D5, D6).
//!
//! [`Metered`] wraps any provider: it fills the request's model from the settings
//! ([`super::models::apply`]), checks the monthly cap, makes the call through
//! [`Provider::complete_usage`] and records what the call used in `ai_usage` (token counts only,
//! never text). [`Pricing`] turns the rows into an estimate from the embedded
//! `resources/pricing.toml`. Day and month windows are UTC, like Anthropic's billing.

use super::{Provider, Purpose, Request};
use crate::store::ai_usage::AiUsageRow;
use crate::store::SharedStore;
use anyhow::{bail, Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, OnceLock};

/// What one call used, summed over its rounds. `model` is the model that answered.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Usage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_input_tokens: u64,
    pub cache_creation_input_tokens: u64,
    pub web_search_requests: u64,
    pub model: String,
    /// The Claude Code CLI's own `total_cost_usd`, when it reports one.
    pub cli_cost_usd: Option<f64>,
}

impl Usage {
    /// The `usage` and `model` of a Messages API response; missing fields read as zero.
    pub fn from_api(v: &Value) -> Usage {
        let u = &v["usage"];
        let n = |x: &Value| x.as_u64().unwrap_or(0);
        Usage {
            input_tokens: n(&u["input_tokens"]),
            output_tokens: n(&u["output_tokens"]),
            cache_read_input_tokens: n(&u["cache_read_input_tokens"]),
            cache_creation_input_tokens: n(&u["cache_creation_input_tokens"]),
            web_search_requests: n(&u["server_tool_use"]["web_search_requests"]),
            model: v["model"].as_str().unwrap_or_default().to_string(),
            cli_cost_usd: None,
        }
    }

    /// Add another round's usage; the last round's model wins (it gave the answer).
    pub fn add(&mut self, o: &Usage) {
        self.input_tokens += o.input_tokens;
        self.output_tokens += o.output_tokens;
        self.cache_read_input_tokens += o.cache_read_input_tokens;
        self.cache_creation_input_tokens += o.cache_creation_input_tokens;
        self.web_search_requests += o.web_search_requests;
        if !o.model.is_empty() {
            self.model.clone_from(&o.model);
        }
        self.cli_cost_usd = match (self.cli_cost_usd, o.cli_cost_usd) {
            (Some(a), Some(b)) => Some(a + b),
            (a, b) => a.or(b),
        };
    }

    /// Every token of the call (input, output, cache reads and writes).
    pub fn tokens(&self) -> u64 {
        self.input_tokens + self.output_tokens + self.cache_read_input_tokens + self.cache_creation_input_tokens
    }
}

// ------------------------------------------------------------------ pricing

#[derive(Clone, Debug, Default, Deserialize)]
struct Rates {
    input: f64,
    output: f64,
    cache_read: f64,
    cache_write: f64,
    #[serde(default)]
    long_threshold: Option<u64>,
    #[serde(default)]
    long_input: Option<f64>,
    #[serde(default)]
    long_output: Option<f64>,
    #[serde(default)]
    long_cache_read: Option<f64>,
    #[serde(default)]
    long_cache_write: Option<f64>,
}

#[derive(Deserialize)]
struct PricingFile {
    as_of: String,
    source: String,
    web_search_per_1000: f64,
    models: BTreeMap<String, Rates>,
}

/// The embedded price table (USD per million tokens).
#[derive(Debug)]
pub struct Pricing {
    pub as_of: String,
    pub source: String,
    web_search_per_1000: f64,
    models: BTreeMap<String, Rates>,
    /// Every category at its most expensive known rate (unknown models).
    max: Rates,
}

/// An estimate for one call.
#[derive(Clone, Debug)]
pub struct Cost {
    pub usd: f64,
    /// False when the model is not in the table (estimated at the most expensive known rate).
    pub known: bool,
    pub model: String,
}

impl Cost {
    pub fn note(&self) -> Option<String> {
        (!self.known).then(|| format!("estimate unavailable for {}", self.model))
    }
}

const PRICING_TOML: &str = include_str!("../../resources/pricing.toml");

impl Pricing {
    pub fn parse(text: &str) -> Result<Pricing> {
        let f: PricingFile = toml::from_str(text).context("reading the price table")?;
        let top = |g: fn(&Rates) -> f64| f.models.values().map(g).fold(0.0, f64::max);
        let max = Rates {
            input: top(|r| r.long_input.unwrap_or(r.input).max(r.input)),
            output: top(|r| r.long_output.unwrap_or(r.output).max(r.output)),
            cache_read: top(|r| r.long_cache_read.unwrap_or(r.cache_read).max(r.cache_read)),
            cache_write: top(|r| r.long_cache_write.unwrap_or(r.cache_write).max(r.cache_write)),
            ..Rates::default()
        };
        Ok(Pricing { as_of: f.as_of, source: f.source, web_search_per_1000: f.web_search_per_1000, models: f.models, max })
    }

    /// The table built into this app.
    pub fn embedded() -> &'static Pricing {
        static P: OnceLock<Pricing> = OnceLock::new();
        P.get_or_init(|| Pricing::parse(PRICING_TOML).expect("resources/pricing.toml is valid"))
    }

    pub fn cost(&self, u: &Usage) -> Cost {
        let (r, known) = match self.models.get(&u.model) {
            Some(r) => (r, true),
            None => (&self.max, false),
        };
        let prompt = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens;
        let long = r.long_threshold.is_some_and(|t| prompt > t);
        let pick = |base: f64, longer: Option<f64>| if long { longer.unwrap_or(base) } else { base };
        let per_m = |tokens: u64, rate: f64| tokens as f64 * rate / 1_000_000.0;
        let usd = per_m(u.input_tokens, pick(r.input, r.long_input))
            + per_m(u.output_tokens, pick(r.output, r.long_output))
            + per_m(u.cache_read_input_tokens, pick(r.cache_read, r.long_cache_read))
            + per_m(u.cache_creation_input_tokens, pick(r.cache_write, r.long_cache_write))
            + u.web_search_requests as f64 * self.web_search_per_1000 / 1000.0;
        Cost { usd, known, model: u.model.clone() }
    }
}

// ------------------------------------------------------------------ dates (UTC)

const DAY_MS: u64 = 86_400_000;

/// (year, month, day) of a day number since 1970-01-01.
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// Day number of (year, month, day).
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = i64::from(if m > 2 { m - 3 } else { m + 9 });
    let doy = (153 * mp + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn day_start(now_ms: u64) -> u64 {
    now_ms - now_ms % DAY_MS
}

fn month_start(now_ms: u64) -> u64 {
    let (y, m, _) = civil((now_ms / DAY_MS) as i64);
    days_from_civil(y, m, 1).max(0) as u64 * DAY_MS
}

/// The first day of next month: ("YYYY-MM-01", "January 1").
fn next_month(now_ms: u64) -> (String, String) {
    const NAMES: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    let (y, m, _) = civil((now_ms / DAY_MS) as i64);
    let (y, m) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
    (format!("{y:04}-{m:02}-01"), format!("{} 1", NAMES[(m - 1) as usize]))
}

// ------------------------------------------------------------------ recording and the cap

/// Settings key of the optional monthly cap (USD).
pub const CAP_KEY: &str = "ai.monthly_cap_usd";
/// The largest cap accepted (a typo guard).
pub const MAX_CAP_USD: f64 = 100_000.0;

/// Record one call. Only `api` and `claude-code` calls are recorded.
pub fn record(store: &SharedStore, purpose: Purpose, provider: &str, u: &Usage) -> Result<()> {
    let model = if u.model.trim().is_empty() { provider.to_string() } else { u.model.chars().take(100).collect() };
    let row = AiUsageRow { ts_ms: crate::tracker::now_ms(), purpose: purpose.name().into(), provider: provider.into(), usage: Usage { model, ..u.clone() } };
    store.with(|s| s.ai_usage().insert(&row)).map(drop)
}

pub fn cap(store: &SharedStore) -> Result<Option<f64>> {
    Ok(store.with(|s| s.settings().get(CAP_KEY))?.as_ref().and_then(Value::as_f64).filter(|c| c.is_finite() && *c > 0.0))
}

/// Set or clear the cap. A cap must be a positive amount up to [`MAX_CAP_USD`].
pub fn set_cap(store: &SharedStore, usd: Option<f64>) -> Result<()> {
    match usd {
        None => store.with(|s| s.settings().remove(CAP_KEY)).map(drop),
        Some(c) if c.is_finite() && c > 0.0 && c <= MAX_CAP_USD => store.with(|s| s.settings().set(CAP_KEY, &json!(c))),
        Some(c) => bail!("the monthly limit must be between $0.01 and ${MAX_CAP_USD:.0} (got {c})"),
    }
}

#[derive(Default)]
struct Totals {
    api_usd: f64,
    cli_usd: f64,
    calls: u64,
    tokens: u64,
}

impl Totals {
    fn json(&self) -> Value {
        let cents = |v: f64| (v * 10_000.0).round() / 10_000.0;
        json!({ "api_usd_estimate": cents(self.api_usd), "cli_equivalent_usd": cents(self.cli_usd), "calls": self.calls, "tokens": self.tokens })
    }
}

/// Today's and this month's totals, and the models the table does not know.
fn totals(store: &SharedStore, now_ms: u64) -> Result<(Totals, Totals, BTreeSet<String>)> {
    let p = Pricing::embedded();
    let today = day_start(now_ms);
    let rows = store.with(|s| s.ai_usage().since(month_start(now_ms)))?;
    let (mut d, mut m, mut unknown) = (Totals::default(), Totals::default(), BTreeSet::new());
    for r in rows.iter().filter(|r| r.ts_ms <= now_ms + DAY_MS) {
        let (api, cli) = if r.provider == "api" {
            let c = p.cost(&r.usage);
            if !c.known {
                unknown.insert(c.model);
            }
            (c.usd, 0.0)
        } else {
            (0.0, r.usage.cli_cost_usd.unwrap_or(0.0))
        };
        for t in std::iter::once(&mut m).chain((r.ts_ms >= today).then_some(&mut d)) {
            t.api_usd += api;
            t.cli_usd += cli;
            t.calls += 1;
            t.tokens += r.usage.tokens();
        }
    }
    Ok((d, m, unknown))
}

/// `GET /api/ai/usage`: today, this month, the prices' date, the cap and the models without a
/// price.
pub fn summary(store: &SharedStore, now_ms: u64) -> Result<Value> {
    let (d, m, unknown) = totals(store, now_ms)?;
    let cap = cap(store)?;
    let (resumes, _) = next_month(now_ms);
    let notes: Vec<String> = unknown.iter().map(|u| format!("estimate unavailable for {u}")).collect();
    Ok(json!({
        "today": d.json(),
        "month": m.json(),
        "as_of": Pricing::embedded().as_of,
        "source": Pricing::embedded().source,
        "cap": { "usd": cap, "reached": cap.is_some_and(|c| m.api_usd >= c), "resumes": resumes },
        "unknown_models": unknown,
        "notes": notes,
    }))
}

/// The bell text and error when the cap pauses background work.
fn limit_text(now_ms: u64) -> String {
    format!("Monthly AI limit reached. Background AI paused until {}.", next_month(now_ms).1)
}

/// Whether `req` may run. With the month's API estimate at or over the cap, unattended work
/// ([`Request::is_unattended`]) is refused and interactive work (a Jobs-search rerank included)
/// runs; either way the bell gets one notice a month. Only API calls count against (and are held
/// by) the cap.
fn admit(store: &SharedStore, provider: &str, req: &Request) -> Result<()> {
    if provider != "api" {
        return Ok(());
    }
    let Some(cap) = cap(store)? else { return Ok(()) };
    let now = crate::tracker::now_ms();
    let (_, month, _) = totals(store, now)?;
    if month.api_usd < cap {
        return Ok(());
    }
    let text = limit_text(now);
    store.with(|s| s.ai_usage().notify_limit_once(&text, month_start(now), now))?;
    if req.is_unattended() {
        bail!(text);
    }
    Ok(())
}

// ------------------------------------------------------------------ the wrapper

/// A provider that records what each call used (see the module docs).
pub struct Metered {
    inner: Arc<dyn Provider>,
    /// `api` or `claude-code` (what `ai_usage.provider` records).
    provider: &'static str,
    store: SharedStore,
}

impl Metered {
    pub fn wrap(inner: Arc<dyn Provider>, provider: &'static str, store: SharedStore) -> Arc<dyn Provider> {
        Arc::new(Metered { inner, provider, store })
    }

    fn run(&self, req: &Request, count: &mut dyn FnMut() -> Result<()>) -> Result<(Value, Vec<super::web::WebEvent>, Option<Usage>)> {
        let req = super::models::apply(&self.store, req.clone());
        admit(&self.store, self.provider, &req)?;
        let (v, events, usage) = self.inner.complete_usage(&req, count)?;
        if let Some(u) = &usage {
            // A failed write never fails the call the user is waiting for.
            if let Err(e) = record(&self.store, req.purpose, self.provider, u) {
                eprintln!("could not record AI usage: {e:#}");
            }
        }
        Ok((v, events, usage))
    }
}

impl Provider for Metered {
    fn complete(&self, req: &Request) -> Result<Value> {
        // Like every provider's `complete`: no web access.
        let plain = Request { web: None, ..req.clone() };
        Ok(self.run(&plain, &mut || Ok(()))?.0)
    }

    fn complete_web(&self, req: &Request) -> Result<(Value, Vec<super::web::WebEvent>)> {
        self.run(req, &mut || Ok(())).map(|(v, e, _)| (v, e))
    }

    fn complete_web_counted(&self, req: &Request, count: &mut dyn FnMut() -> Result<()>) -> Result<(Value, Vec<super::web::WebEvent>)> {
        self.run(req, count).map(|(v, e, _)| (v, e))
    }

    fn complete_usage(&self, req: &Request, count: &mut dyn FnMut() -> Result<()>) -> Result<(Value, Vec<super::web::WebEvent>, Option<Usage>)> {
        self.run(req, count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utc_month_windows() {
        // 2026-12-13T12:00:00Z
        let now = 1_797_163_200_000;
        assert_eq!(civil((now / DAY_MS) as i64), (2026, 12, 13));
        assert_eq!(civil((month_start(now) / DAY_MS) as i64), (2026, 12, 1));
        assert_eq!(next_month(now), ("2027-01-01".into(), "January 1".into()));
        assert_eq!(next_month(month_start(now) - 1).0, "2026-12-01");
        assert_eq!(days_from_civil(1970, 1, 1), 0);
    }
}
