//! Job aggregators with official APIs (job-index phase E): Adzuna and Jooble. Careerjet is left
//! out: its partner API requires the end user's IP address and User-Agent on every call, a
//! declared fixed server IP and a publisher website, and forbids building a job index.
//!
//! - Keys live only in your system keychain (service [`KEYCHAIN_SERVICE`]), never in a file, the
//!   database, a log or git. A provider without a key is off.
//! - A request carries only the search words and the place the user set (default: the profile's
//!   location, India), plus the key and the documented paging flag. Nothing else about the user.
//! - Polite: one request at a time per provider at least [`GAP`] apart, a daily budget well under
//!   the providers' limits, a one-hour cache per (query, place), backoff on errors, the feed
//!   User-Agent, no cookies, no redirects. A rejected key stops the provider until it changes.
//! - Results are stored as board listings (`board:adzuna`, `board:jooble`): never closed by
//!   absence, hidden after 21 days unseen, and a company board's copy of the same role wins.
//!   Apply links are the providers' own redirect links, as their terms require.

use crate::fetch::{AggregatorRequest, Sources};
use crate::jobs::feeds::{BoardJob, FetchFailure};
use crate::jobs::index::{self, Progress, Refresh};
use crate::jobs::salary::{parse_salary_field, Salary};
use crate::jobsearch::{plain, s, Endpoints, Listing};
use crate::mail::SecretStore;
use crate::store::companies::SourceState;
use crate::store::{SharedStore, Store};
use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The keyring service the aggregator keys are stored under (unchanged, so saved keys are found).
pub const KEYCHAIN_SERVICE: &str = crate::core::secrets::AGGREGATORS_SERVICE;
/// Between two requests to one provider.
pub const GAP: Duration = Duration::from_secs(2);
/// A (query, place) asked less than this long ago is not asked again.
pub const CACHE_MS: u64 = 3_600_000;
/// The settings key of the place aggregator searches name.
pub const CONFIG_KEY: &str = "jobs.aggregators";
/// The settings key of each provider's requests today.
const USAGE_KEY: &str = "jobs.aggregators.usage";
const MAX_BYTES: u64 = 4 * 1024 * 1024;
const MAX_KEY: usize = 200;
/// Results asked per request.
pub const PAGE_SIZE: usize = 50;

/// The aggregators this app reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Provider {
    Adzuna,
    Jooble,
}

/// One field of a provider's key.
#[derive(Clone, Copy, Debug, Serialize)]
pub struct KeyField {
    pub name: &'static str,
    pub label: &'static str,
}

impl Provider {
    pub const ALL: [Provider; 2] = [Provider::Adzuna, Provider::Jooble];

    pub fn id(self) -> &'static str {
        match self {
            Provider::Adzuna => "adzuna",
            Provider::Jooble => "jooble",
        }
    }

    pub fn parse(s: &str) -> Option<Provider> {
        Provider::ALL.into_iter().find(|p| p.id() == s)
    }

    pub fn label(self) -> &'static str {
        match self {
            Provider::Adzuna => "Adzuna",
            Provider::Jooble => "Jooble",
        }
    }

    /// Where the user gets a key.
    pub fn signup_url(self) -> &'static str {
        match self {
            Provider::Adzuna => "https://developer.adzuna.com/signup",
            Provider::Jooble => "https://in.jooble.org/api/about",
        }
    }

    /// What the key is made of (Adzuna: an application id and key; Jooble: one key).
    pub fn fields(self) -> &'static [KeyField] {
        match self {
            Provider::Adzuna => &[KeyField { name: "app_id", label: "Application ID" }, KeyField { name: "app_key", label: "Application key" }],
            Provider::Jooble => &[KeyField { name: "api_key", label: "API key" }],
        }
    }

    /// Requests a day this app sends at most (well under the providers' published limits:
    /// Jooble's is 100 a day per key).
    pub fn daily_budget(self) -> u32 {
        match self {
            Provider::Adzuna => 100,
            Provider::Jooble => 50,
        }
    }

    /// The listings' source and source key.
    pub fn source_key(self) -> String {
        format!("board:{}", self.id())
    }

    /// Where its fetch state is kept.
    fn state_key(self) -> String {
        format!("aggregator:{}", self.id())
    }

    fn account(self, field: &str) -> String {
        format!("{}.{field}", self.id())
    }
}

/// Adzuna's countries (its API's own codes) and the local site its attribution links to.
pub const ADZUNA_COUNTRIES: &[(&str, &str)] = &[
    ("in", "https://www.adzuna.in"),
    ("gb", "https://www.adzuna.co.uk"),
    ("us", "https://www.adzuna.com"),
    ("au", "https://www.adzuna.com.au"),
    ("ca", "https://www.adzuna.ca"),
    ("de", "https://www.adzuna.de"),
    ("fr", "https://www.adzuna.fr"),
    ("nl", "https://www.adzuna.nl"),
    ("sg", "https://www.adzuna.sg"),
];

/// The currency of Adzuna salaries in a country.
fn currency_of(country: &str) -> &'static str {
    match country {
        "in" => "INR",
        "gb" => "GBP",
        "us" => "USD",
        "au" => "AUD",
        "ca" => "CAD",
        "sg" => "SGD",
        _ => "EUR",
    }
}

/// The place aggregator searches name: a city or region, and Adzuna's country.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AggConfig {
    #[serde(default)]
    pub location: String,
    #[serde(default)]
    pub country: String,
}

/// The saved place, or the profile's location in India when nothing is saved.
pub fn config(db: &Store, profile_location: Option<&str>) -> Result<AggConfig> {
    let saved: Option<AggConfig> = db.settings().get_as(CONFIG_KEY)?;
    let mut c = saved.unwrap_or_default();
    if c.location.trim().is_empty() {
        c.location = profile_location.and_then(|l| l.split(',').next()).map(|l| l.trim().to_string()).unwrap_or_default();
    }
    if !ADZUNA_COUNTRIES.iter().any(|(k, _)| *k == c.country) {
        c.country = "in".into();
    }
    Ok(c)
}

/// Check and save the place (a short plain text, and one of Adzuna's countries).
pub fn set_config(db: &Store, c: &AggConfig) -> std::result::Result<AggConfig, (&'static str, String)> {
    let location = c.location.split_whitespace().collect::<Vec<_>>().join(" ");
    if location.chars().count() > 80 || location.chars().any(|ch| ch.is_control() || "<>{}\"\\".contains(ch)) {
        return Err(("location", "A place is a city or region, at most 80 characters.".into()));
    }
    if !ADZUNA_COUNTRIES.iter().any(|(k, _)| *k == c.country) {
        return Err(("country", "Pick one of the listed countries.".into()));
    }
    let c = AggConfig { location, country: c.country.clone() };
    db.settings().set_as(CONFIG_KEY, &c).map_err(|e| ("location", format!("{e:#}")))?;
    Ok(c)
}

/// A key field's value: printable, no spaces, at most 200 characters.
pub fn key_ok(v: &str) -> bool {
    !v.is_empty() && v.len() <= MAX_KEY && v.chars().all(|c| c.is_ascii_graphic())
}

/// The URL and body of one search. With a test base: `{base}/adzuna/{country}/search/1?...` and
/// `{base}/jooble/api/{key}`.
pub fn request(p: Provider, ep: &Endpoints, keys: &[(String, String)], c: &AggConfig, query: &str) -> Result<(String, Option<String>)> {
    let key = |name: &str| keys.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str()).ok_or_else(|| anyhow!("{} has no {name}", p.label()));
    let enc = |s: &str| url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>();
    match p {
        Provider::Adzuna => {
            let base = match ep.base() {
                Some(b) => format!("{b}/adzuna/{}/search/1", c.country),
                None => format!("https://api.adzuna.com/v1/api/jobs/{}/search/1", c.country),
            };
            let mut url = format!("{base}?app_id={}&app_key={}&results_per_page={PAGE_SIZE}&what={}", enc(key("app_id")?), enc(key("app_key")?), enc(query));
            if !c.location.is_empty() {
                url += &format!("&where={}", enc(&c.location));
            }
            Ok((url, None))
        }
        Provider::Jooble => {
            let k = key("api_key")?;
            let url = match ep.base() {
                Some(b) => format!("{b}/jooble/api/{}", enc(k)),
                None => format!("https://jooble.org/api/{}", enc(k)),
            };
            Ok((url, Some(json!({ "keywords": query, "location": c.location }).to_string())))
        }
    }
}

fn job(p: Provider, ext: String, mut l: Listing) -> Option<BoardJob> {
    if ext.is_empty() || ext.len() > 64 {
        return None;
    }
    l.source = p.id().into();
    let mut l = crate::jobsearch::finish(l)?;
    // A stable id: the providers' links carry per-request tracking.
    l.id = crate::jobsearch::listing_id(&format!("https://{}.invalid/job/{ext}", p.id()));
    Some(BoardJob { external_id: ext, listing: l })
}

fn remote_in(text: &str) -> bool {
    let t = text.to_lowercase();
    t.contains("remote") || t.contains("work from home")
}

/// Adzuna's `{count, results[]}`: title, company, place, the 500-character description, the
/// redirect link (the apply link its terms require), the date, and a salary unless predicted.
pub fn parse_adzuna(body: &str, country: &str) -> Result<Vec<BoardJob>> {
    let v: Value = serde_json::from_str(body).context("Adzuna answer is not JSON")?;
    let list = v.get("results").and_then(Value::as_array).ok_or_else(|| anyhow!("Adzuna answer has no results"))?;
    let mut out = vec![];
    for j in list {
        let id = match j.get("id") {
            Some(Value::String(x)) => x.clone(),
            Some(Value::Number(n)) => n.to_string(),
            _ => String::new(),
        };
        let predicted = match j.get("salary_is_predicted") {
            Some(Value::String(x)) => x == "1",
            Some(Value::Number(n)) => n.as_u64() == Some(1),
            Some(Value::Bool(b)) => *b,
            _ => false,
        };
        let num = |k: &str| j.get(k).and_then(Value::as_f64).filter(|x| *x > 0.0);
        let salary = match (predicted, num("salary_min"), num("salary_max")) {
            (false, Some(a), Some(b)) if a <= b => Some(Salary { min: a as u64, max: b as u64, currency: currency_of(country).into() }),
            (false, Some(a), None) => Some(Salary { min: a as u64, max: a as u64, currency: currency_of(country).into() }),
            _ => None,
        };
        let title = plain(&s(j, "title"));
        let description = plain(&s(j, "description"));
        let location = j.get("location").map(|l| s(l, "display_name")).unwrap_or_default();
        let remote = remote_in(&title) || remote_in(&location);
        out.extend(job(
            Provider::Adzuna,
            id,
            Listing {
                title,
                company: j.get("company").map(|c| plain(&s(c, "display_name"))).unwrap_or_default(),
                location,
                remote,
                url: s(j, "redirect_url"),
                posted: Some(s(j, "created")).filter(|d| !d.is_empty()),
                description,
                salary,
                job_type: s(j, "contract_time"),
                ..Default::default()
            },
        ));
    }
    Ok(out)
}

/// Jooble's `{totalCount, jobs[]}`: title, company, place, the snippet, the Jooble link, the
/// update date and the salary text.
pub fn parse_jooble(body: &str) -> Result<Vec<BoardJob>> {
    let v: Value = serde_json::from_str(body).context("Jooble answer is not JSON")?;
    let list = v.get("jobs").and_then(Value::as_array).ok_or_else(|| anyhow!("Jooble answer has no jobs"))?;
    let mut out = vec![];
    for j in list {
        let id = match j.get("id") {
            Some(Value::Number(n)) => n.to_string(),
            Some(Value::String(x)) => x.clone(),
            _ => String::new(),
        };
        let title = plain(&s(j, "title"));
        let location = s(j, "location");
        let salary_text = s(j, "salary");
        let job_type = s(j, "type");
        out.extend(job(
            Provider::Jooble,
            id,
            Listing {
                remote: remote_in(&title) || remote_in(&location) || remote_in(&job_type),
                title,
                company: plain(&s(j, "company")),
                location,
                url: s(j, "link"),
                posted: Some(s(j, "updated")).filter(|d| !d.is_empty()),
                description: plain(&s(j, "snippet")),
                salary: if salary_text.is_empty() { None } else { parse_salary_field(&salary_text) },
                job_type,
                ..Default::default()
            },
        ));
    }
    Ok(out)
}

/// What a key test or a search found.
#[derive(Clone, Debug, Serialize)]
pub struct Found {
    pub listings: usize,
    pub new: usize,
}

/// A provider's state as Settings shows it.
#[derive(Clone, Debug, Serialize)]
pub struct ProviderView {
    pub id: &'static str,
    pub label: &'static str,
    pub signup_url: &'static str,
    pub fields: &'static [KeyField],
    /// Every key field is in the system keychain.
    pub configured: bool,
    /// off (no key), ready, ok, error, key_rejected, rate_limited.
    pub status: String,
    pub message: Option<String>,
    pub last_ok_ms: Option<u64>,
    pub retry_at_ms: Option<u64>,
    /// Open listings from it.
    pub listings: usize,
    pub used_today: u32,
    pub daily_budget: u32,
    pub attribution: Option<Value>,
}

/// The aggregators: their keys (in the secret store only), pacing and the requests.
pub struct Aggregators {
    secrets: Arc<dyn SecretStore>,
    next: Mutex<std::collections::HashMap<Provider, Instant>>,
    gap: Duration,
}

fn today(now_ms: u64) -> u64 {
    now_ms / 86_400_000
}

impl Aggregators {
    pub fn new(secrets: Arc<dyn SecretStore>, gap: Duration) -> Self {
        Aggregators { secrets, next: Mutex::new(Default::default()), gap }
    }

    /// The provider's key fields from the secret store; None unless every field is there.
    pub fn keys(&self, p: Provider) -> Result<Option<Vec<(String, String)>>> {
        let mut out = vec![];
        for f in p.fields() {
            match self.secrets.get(&p.account(f.name))? {
                Some(v) if !v.is_empty() => out.push((f.name.to_string(), v)),
                _ => return Ok(None),
            }
        }
        Ok(Some(out))
    }

    pub fn configured(&self, p: Provider) -> bool {
        self.keys(p).ok().flatten().is_some()
    }

    /// Save a provider's key fields (every field, checked) and clear its failures.
    pub fn save_key(&self, db: &Store, p: Provider, fields: &Map<String, Value>) -> std::result::Result<(), (String, String)> {
        let mut values = vec![];
        for f in p.fields() {
            let v = fields.get(f.name).and_then(Value::as_str).map(str::trim).unwrap_or_default();
            if !key_ok(v) {
                return Err((f.name.to_string(), format!("Paste the {} from your {} account (no spaces).", f.label.to_lowercase(), p.label())));
            }
            values.push((f.name, v.to_string()));
        }
        if fields.keys().any(|k| !p.fields().iter().any(|f| f.name == k)) {
            return Err(("body".into(), format!("{} takes only {}.", p.label(), p.fields().iter().map(|f| f.name).collect::<Vec<_>>().join(" and "))));
        }
        for (name, v) in values {
            self.secrets.set(&p.account(name), &v).map_err(|e| ("key".to_string(), crate::core::secrets::plain(&e).unwrap_or_else(|| format!("Couldn't save it in your system keychain: {e:#}"))))?;
        }
        let _ = db.conn().execute("DELETE FROM index_sources WHERE source_key = ?1 OR source_key LIKE ?2", rusqlite::params![p.state_key(), format!("{}:q:%", p.state_key())]);
        Ok(())
    }

    /// Remove a provider's key: it is off, and its listings leave the results (kept closed for
    /// the shortlist and the tracker).
    pub fn remove_key(&self, db: &Store, p: Provider, now_ms: u64) -> Result<usize> {
        for f in p.fields() {
            self.secrets.delete(&p.account(f.name))?;
        }
        db.conn().execute("DELETE FROM index_sources WHERE source_key = ?1 OR source_key LIKE ?2", rusqlite::params![p.state_key(), format!("{}:q:%", p.state_key())])?;
        Ok(db.conn().execute("UPDATE jobs SET status = 'closed', closed_ms = ?2 WHERE source_key = ?1 AND status = 'open'", rusqlite::params![p.source_key(), now_ms as i64])?)
    }

    /// Settings' view of a provider (never a key).
    pub fn view(&self, db: &Store, p: Provider, country: &str) -> Result<ProviderView> {
        let configured = self.configured(p);
        let st = db.index_sources().get(&p.state_key())?;
        let listings = db.conn().query_row("SELECT count(*) FROM jobs WHERE source_key = ?1 AND status = 'open'", [p.source_key()], |r| r.get(0))?;
        let (status, message) = match (&st, configured) {
            (_, false) => ("off".to_string(), None),
            (None, true) => ("ready".to_string(), None),
            (Some(s), true) => (s.last_status.clone().unwrap_or_else(|| "ready".into()), s.last_error.clone()),
        };
        let attribution = match p {
            Provider::Adzuna => Some(json!({ "text": "Jobs by Adzuna", "url": ADZUNA_COUNTRIES.iter().find(|(k, _)| *k == country).map(|(_, u)| *u).unwrap_or("https://www.adzuna.in") })),
            Provider::Jooble => Some(json!({ "text": "Jobs via Jooble", "url": "https://in.jooble.org" })),
        };
        Ok(ProviderView {
            id: p.id(),
            label: p.label(),
            signup_url: p.signup_url(),
            fields: p.fields(),
            configured,
            status,
            message,
            last_ok_ms: st.as_ref().and_then(|s| s.last_ok_ms),
            retry_at_ms: st.as_ref().and_then(|s| s.retry_at_ms),
            listings,
            used_today: used(db, p, crate::tracker::now_ms())?,
            daily_budget: p.daily_budget(),
            attribution,
        })
    }

    /// The refresh's aggregator work: each provider with a key, each refresh query.
    pub fn tasks(&self, queries: &[String]) -> Vec<(Provider, String)> {
        let on: Vec<Provider> = Provider::ALL.into_iter().filter(|p| self.configured(*p)).collect();
        on.into_iter().flat_map(|p| queries.iter().take(index::MAX_REFRESH_QUERIES).map(move |q| (p, q.clone()))).collect()
    }

    fn wait(&self, p: Provider) {
        let at = {
            let mut next = self.next.lock().unwrap_or_else(|e| e.into_inner());
            let now = Instant::now();
            let at = next.get(&p).copied().filter(|t| *t > now).unwrap_or(now);
            next.insert(p, at + self.gap);
            at
        };
        let now = Instant::now();
        if at > now {
            std::thread::sleep(at - now);
        }
    }

    /// One search: the provider's state (backoff, rejected key, daily budget) is checked, the
    /// request sent, and the listings stored as board listings. `force` skips the cache (a test).
    #[allow(clippy::too_many_arguments)]
    pub fn search(&self, store: &SharedStore, sources: &(dyn Sources + Sync), ep: &Endpoints, p: Provider, c: &AggConfig, query: &str, now_ms: u64, force: bool) -> Result<Option<Found>> {
        let keys = self.keys(p)?.ok_or_else(|| anyhow!("{} has no key: add one in Settings → Job sources", p.label()))?;
        let qkey = format!("{}:q:{:016x}", p.state_key(), fnv(&format!("{}|{}|{}", query.to_lowercase(), c.location.to_lowercase(), c.country)));
        let (state, qstate, used_today) = store.with(|db| Ok((db.index_sources().get(&p.state_key())?, db.index_sources().get(&qkey)?, used(db, p, now_ms)?)))?;
        if let Some(st) = &state {
            if st.last_status.as_deref() == Some("key_rejected") && !force {
                bail!("{} rejected the key: check it in Settings → Job sources", p.label());
            }
            if let Some(t) = st.retry_at_ms.filter(|t| *t > now_ms && !force) {
                bail!("{} is backing off until {}", p.label(), t);
            }
        }
        if !force && qstate.as_ref().and_then(|q| q.last_ok_ms).is_some_and(|t| now_ms.saturating_sub(t) < CACHE_MS) {
            return Ok(None);
        }
        if used_today >= p.daily_budget() {
            bail!("{}: today's {} requests are used; it continues tomorrow", p.label(), p.daily_budget());
        }
        let (url, body) = request(p, ep, &keys, c, query)?;
        self.wait(p);
        store.with(|db| count_use(db, p, now_ms))?;
        let reply = sources.aggregator(&AggregatorRequest { url: &url, json_body: body.as_deref(), max_bytes: MAX_BYTES });
        let parsed = reply.and_then(|b| match p {
            Provider::Adzuna => parse_adzuna(&b, &c.country),
            Provider::Jooble => parse_jooble(&b),
        });
        match parsed {
            Ok(jobs) => {
                let n = jobs.len();
                let out = store.with(|db| {
                    db.transaction(|db| {
                        let o = index::ingest(db, &p.source_key(), &jobs, false, now_ms)?;
                        let ok = |key: &str, prev: Option<SourceState>| SourceState {
                            source_key: key.into(),
                            last_attempt_ms: Some(now_ms),
                            last_ok_ms: Some(now_ms),
                            last_status: Some("ok".into()),
                            last_error: None,
                            failures: 0,
                            retry_at_ms: None,
                            list_size: n,
                            ..prev.unwrap_or_default()
                        };
                        db.index_sources().put(&ok(&p.state_key(), state.clone()))?;
                        db.index_sources().put(&ok(&qkey, qstate.clone()))?;
                        Ok(o)
                    })
                })?;
                Ok(Some(Found { listings: n, new: out.new }))
            }
            Err(e) => {
                let f = FetchFailure::of(&e);
                let (status, msg, retry) = match f.status {
                    Some(401 | 403 | 410) => ("key_rejected", format!("{} rejected the key (HTTP {}). Check it, or get a new one.", p.label(), f.status.unwrap_or(0)), None),
                    Some(429) => ("rate_limited", format!("{} asked to slow down; it waits and tries later.", p.label()), Some(now_ms + f.retry_after_s.map(|s| s * 1000).unwrap_or(3_600_000))),
                    _ => {
                        let n = state.as_ref().map(|s| s.failures).unwrap_or(0) + 1;
                        ("error", f.message.clone(), Some(now_ms + crate::scheduler::backoff::delay_ms(index::HOST_BACKOFF_MS * 3, n)))
                    }
                };
                store.with(|db| {
                    let prev = state.clone().unwrap_or_default();
                    db.index_sources().put(&SourceState {
                        source_key: p.state_key(),
                        last_attempt_ms: Some(now_ms),
                        last_status: Some(status.into()),
                        last_error: Some(msg.chars().take(300).collect()),
                        failures: prev.failures.saturating_add(1),
                        retry_at_ms: retry,
                        ..prev
                    })
                })?;
                Err(anyhow!(msg))
            }
        }
    }

    /// The refresh's aggregator pass: each task in turn, the progress and errors updated.
    #[allow(clippy::too_many_arguments)]
    pub fn refresh(&self, store: &SharedStore, sources: &(dyn Sources + Sync), ep: &Endpoints, c: &AggConfig, tasks: &[(Provider, String)], ctl: &Refresh, now: &(dyn Fn() -> u64 + Sync), errors: &Mutex<Map<String, Value>>) {
        let mut stopped: Vec<Provider> = vec![];
        for (p, q) in tasks {
            if ctl.cancelled() {
                return;
            }
            if stopped.contains(p) {
                ctl.update(|x: &mut Progress| x.skipped += 1);
                continue;
            }
            ctl.update(|x| {
                x.current.insert("aggregators".into(), format!("{} · {q}", p.label()));
            });
            match self.search(store, sources, ep, *p, c, q, now(), false) {
                Ok(Some(f)) => ctl.update(|x| {
                    x.done += 1;
                    x.requests += 1;
                    x.new += f.new;
                }),
                Ok(None) => ctl.update(|x| x.done += 1),
                Err(e) => {
                    stopped.push(*p);
                    errors.lock().unwrap_or_else(|e| e.into_inner()).insert(p.source_key(), json!(format!("{e:#}").chars().take(300).collect::<String>()));
                    ctl.update(|x| {
                        x.done += 1;
                        x.errors += 1;
                    });
                }
            }
        }
        ctl.update(|x| {
            x.current.remove("aggregators");
        });
    }
}

fn fnv(text: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in text.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// Requests to `p` today.
pub fn used(db: &Store, p: Provider, now_ms: u64) -> Result<u32> {
    let v = db.settings().get(USAGE_KEY)?.unwrap_or(Value::Null);
    if v.get("day").and_then(Value::as_u64) != Some(today(now_ms)) {
        return Ok(0);
    }
    Ok(v.get(p.id()).and_then(Value::as_u64).unwrap_or(0) as u32)
}

fn count_use(db: &Store, p: Provider, now_ms: u64) -> Result<()> {
    let mut v = db.settings().get(USAGE_KEY)?.unwrap_or(Value::Null);
    if v.get("day").and_then(Value::as_u64) != Some(today(now_ms)) {
        v = json!({ "day": today(now_ms) });
    }
    let n = v.get(p.id()).and_then(Value::as_u64).unwrap_or(0) + 1;
    v[p.id()] = json!(n);
    db.settings().set(USAGE_KEY, &v)
}

