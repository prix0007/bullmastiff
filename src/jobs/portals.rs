//! The job portals catalogue (`resources/portals.toml`, curated by
//! hand) and the feed adapters for the portals that publish an official public
//! API or RSS feed.
//!
//! Each portal has an access mode:
//! - **feed**: fetched by an adapter here, sending only the search words, politely (a generic
//!   User-Agent, per-portal rate limits and a cache; see [`Polite`]);
//! - **search**: a deep link with the query filled in, opened in the user's browser;
//! - **link**: the portal's home page only.
//!
//! Portals whose terms forbid automated access (LinkedIn, Indeed, Glassdoor, Naukri and similar)
//! are never fetched: they are links only.

use crate::fetch::Sources;
use crate::jobs::salary::Salary;
use crate::jobsearch::{date_from_secs, finish, plain, s, str_list, Endpoints, Listing, SearchResult};
use crate::matching::preferences::Preferences;
use crate::store::Store;
use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};

/// Listings taken from one feed.
const PER_FEED: usize = 100;

/// The committed catalogue.
pub const CATALOGUE_TOML: &str = include_str!("../../resources/portals.toml");

/// Every category a portal can be in, in the order Settings groups them.
pub const CATEGORIES: &[&str] = &["remote", "startup", "india", "web3", "ai-data", "language", "general", "security", "design", "regional", "freelance", "aggregator"];

/// The User-Agent feed requests carry: the app, generically, and nothing about the user.
pub const FEED_USER_AGENT: &str = "resume-hud/0.1 (local job search tool; feed reader)";

/// How long a fetched feed body is reused.
pub const CACHE_TTL_MS: u64 = 10 * 60_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    Feed,
    Search,
    Link,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Portal {
    pub id: String,
    pub name: String,
    pub url: String,
    pub region: String,
    pub categories: Vec<String>,
    pub access: Access,
    /// Deep-link template: `{q}`, `{location}` (URL-encoded) and `{q_slug}` (words-joined-by-dashes).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search: Option<String>,
    /// The feed adapter's id, for `access = "feed"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feed: Option<String>,
    /// One of the sources searched before the catalogue existed.
    #[serde(default)]
    pub builtin: bool,
    #[serde(default)]
    pub default_on: bool,
    /// Its terms forbid scraping or automated access: never fetched.
    #[serde(default)]
    pub no_automation: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub docs: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terms: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skills: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub places: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// Parse and validate a catalogue.
pub fn parse_catalogue(text: &str) -> Result<Vec<Portal>> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct File {
        portal: Vec<Portal>,
    }
    let f: File = toml::from_str(text).context("the portals catalogue is not valid TOML")?;
    let mut ids = HashSet::new();
    let mut feeds = HashSet::new();
    for p in &f.portal {
        let id = &p.id;
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
            bail!("portal {id:?}: the id must be lowercase letters, digits and dashes");
        }
        if !ids.insert(id.as_str()) {
            bail!("portal {id}: the id is used twice");
        }
        if p.name.trim().is_empty() || p.region.trim().is_empty() {
            bail!("portal {id}: name and region are required");
        }
        if !p.url.starts_with("https://") || url::Url::parse(&p.url).is_err() {
            bail!("portal {id}: the URL must be https");
        }
        if p.categories.is_empty() {
            bail!("portal {id}: no category");
        }
        if let Some(c) = p.categories.iter().find(|c| !CATEGORIES.contains(&c.as_str())) {
            bail!("portal {id}: unknown category {c}");
        }
        if let Some(t) = &p.search {
            if !t.starts_with("https://") || !(t.contains("{q}") || t.contains("{q_slug}")) {
                bail!("portal {id}: a search template is an https link with {{q}} or {{q_slug}}");
            }
        }
        match p.access {
            Access::Feed => {
                let f = p.feed.as_deref().and_then(Feed::from_id).ok_or_else(|| anyhow!("portal {id}: a feed portal needs a known feed adapter"))?;
                if !feeds.insert(f) {
                    bail!("portal {id}: the {} adapter is used twice", f.id());
                }
                if p.no_automation {
                    bail!("portal {id}: its terms forbid automated access, so it cannot be a feed");
                }
                if !p.docs.as_deref().is_some_and(|d| d.starts_with("https://")) || p.terms.is_none() {
                    bail!("portal {id}: a feed names the docs that allow it and its terms");
                }
            }
            Access::Search if p.search.is_none() => bail!("portal {id}: search access needs a search template"),
            Access::Search | Access::Link if p.feed.is_some() => bail!("portal {id}: only a feed portal has a feed adapter"),
            _ => {}
        }
    }
    Ok(f.portal)
}

/// The committed catalogue, parsed once.
pub fn catalogue() -> &'static [Portal] {
    static CAT: OnceLock<Vec<Portal>> = OnceLock::new();
    CAT.get_or_init(|| parse_catalogue(CATALOGUE_TOML).expect("resources/portals.toml is valid (tests/portals.rs checks it)"))
}

pub fn portal(id: &str) -> Option<&'static Portal> {
    catalogue().iter().find(|p| p.id == id)
}

/// A feed adapter.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Feed {
    Remotive,
    Arbeitnow,
    HnWhoIsHiring,
    RemoteOk,
    WeWorkRemotely,
    Himalayas,
    PythonJobs,
}

impl Feed {
    pub const ALL: [Feed; 7] = [Feed::Remotive, Feed::Arbeitnow, Feed::HnWhoIsHiring, Feed::RemoteOk, Feed::WeWorkRemotely, Feed::Himalayas, Feed::PythonJobs];

    /// The portal id and source label.
    pub fn id(self) -> &'static str {
        match self {
            Feed::Remotive => "remotive",
            Feed::Arbeitnow => "arbeitnow",
            Feed::HnWhoIsHiring => "hn-who-is-hiring",
            Feed::RemoteOk => "remoteok",
            Feed::WeWorkRemotely => "weworkremotely",
            Feed::Himalayas => "himalayas",
            Feed::PythonJobs => "python-jobs",
        }
    }

    pub fn from_id(id: &str) -> Option<Feed> {
        Feed::ALL.into_iter().find(|f| f.id() == id)
    }
}

/// Which feeds a search fetches.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Selection {
    pub feeds: Vec<Feed>,
}

impl Selection {
    /// The sources searched before the catalogue: Remotive, Arbeitnow, Hacker News.
    pub fn builtin() -> Self {
        Selection { feeds: vec![Feed::Remotive, Feed::Arbeitnow, Feed::HnWhoIsHiring] }
    }

    /// The enabled feed portals among `enabled` (portal ids).
    pub fn from_enabled(enabled: &BTreeSet<String>) -> Self {
        Selection { feeds: Feed::ALL.into_iter().filter(|f| enabled.contains(f.id())).collect() }
    }

    pub fn has(&self, f: Feed) -> bool {
        self.feeds.contains(&f)
    }
}

/// The portal's search link for a query, or None when it has no search template.
pub fn search_link(p: &Portal, q: &str, location: Option<&str>) -> Option<String> {
    let enc = |x: &str| url::form_urlencoded::byte_serialize(x.trim().as_bytes()).collect::<String>();
    let slug = q.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join("-");
    let t = p.search.as_ref()?;
    Some(t.replace("{q_slug}", &enc(&slug)).replace("{q}", &enc(q)).replace("{location}", &enc(location.unwrap_or_default())))
}

/// Places in India, matched inside a preferred location.
const INDIA: &[&str] = &[
    "india", "bengaluru", "bangalore", "mumbai", "delhi", "gurgaon", "gurugram", "noida", "pune", "hyderabad", "chennai", "kolkata",
    "ahmedabad", "jaipur", "kochi", "chandigarh", "indore", "coimbatore", "thiruvananthapuram", "ncr",
];

/// The profile names `skill` as a word (case ignored).
fn names_skill(profile_lower: &str, skill: &str) -> bool {
    let skill = skill.to_lowercase();
    let word = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric());
    profile_lower.match_indices(&skill).any(|(i, _)| !word(profile_lower[..i].chars().next_back()) && !word(profile_lower[i + skill.len()..].chars().next()))
}

/// On by default: a built-in source, a curated pick, a remote portal when remote work is welcome,
/// a startup or web3 portal, an India portal when a preferred location is in India, a regional
/// portal when a preferred location is one of its places, a language portal when the profile
/// names one of its skills.
pub fn default_enabled(p: &Portal, prefs: &Preferences, profile_text: &str) -> bool {
    if p.builtin || p.default_on {
        return true;
    }
    let has = |c: &str| p.categories.iter().any(|x| x == c);
    let locations: Vec<String> = prefs.locations.iter().map(|l| l.to_lowercase()).collect();
    let near = |places: &[&str]| locations.iter().any(|l| places.iter().any(|p| l.contains(p)));
    // Restrictions first: a place-bound portal needs a preferred location there, a language board
    // a skill the profile names.
    if !p.places.is_empty() {
        let places: Vec<&str> = p.places.iter().map(String::as_str).collect();
        return near(&places);
    }
    if has("india") {
        return near(INDIA);
    }
    if !p.skills.is_empty() {
        let profile = profile_text.to_lowercase();
        return p.skills.iter().any(|s| names_skill(&profile, s));
    }
    (has("remote") && (prefs.remote_ok || prefs.remote_only)) || has("startup") || has("web3")
}

/// The enabled portal ids: the user's switches over the defaults.
pub fn enabled_ids(overrides: &BTreeMap<String, bool>, prefs: &Preferences, profile_text: &str) -> BTreeSet<String> {
    catalogue()
        .iter()
        .filter(|p| overrides.get(&p.id).copied().unwrap_or_else(|| default_enabled(p, prefs, profile_text)))
        .map(|p| p.id.clone())
        .collect()
}

/// A one-click link to a portal that is not fetched.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct AlsoLink {
    pub id: String,
    pub name: String,
    pub url: String,
    pub access: Access,
}

/// "Also search on…": the enabled portals that are not fetched, search links (query filled in)
/// first, then link-only portals.
pub fn also_links(enabled: &BTreeSet<String>, q: &str, location: Option<&str>) -> Vec<AlsoLink> {
    let on = || catalogue().iter().filter(|p| p.access != Access::Feed && enabled.contains(&p.id));
    let searches = on().filter_map(|p| Some(AlsoLink { id: p.id.clone(), name: p.name.clone(), url: search_link(p, q, location)?, access: Access::Search }));
    let links = on().filter(|p| p.search.is_none()).map(|p| AlsoLink { id: p.id.clone(), name: p.name.clone(), url: p.url.clone(), access: Access::Link });
    searches.chain(links).collect()
}

// ---------------------------------------------------------------- feed adapters

/// The URL a feed is fetched from (only the query leaves the machine, and only for feeds that
/// search on their side).
pub fn feed_url(f: Feed, ep: &Endpoints, q: &str) -> String {
    match (ep.base(), f) {
        (_, Feed::Remotive) => ep.remotive(q),
        (_, Feed::Arbeitnow) => ep.arbeitnow(),
        (_, Feed::HnWhoIsHiring) => ep.hn_stories(),
        (Some(b), Feed::RemoteOk) => format!("{b}/remoteok.json"),
        (Some(b), Feed::WeWorkRemotely) => format!("{b}/weworkremotely.rss"),
        (_, Feed::Himalayas) => ep.himalayas(q, 1),
        (Some(b), Feed::PythonJobs) => format!("{b}/python-jobs.rss"),
        (None, Feed::RemoteOk) => "https://remoteok.com/api".into(),
        (None, Feed::WeWorkRemotely) => "https://weworkremotely.com/categories/remote-programming-jobs.rss".into(),
        (None, Feed::PythonJobs) => "https://www.python.org/jobs/feed/rss/".into(),
    }
}

/// An annual salary from a feed's numbers, when both are stated and sensible.
fn salary(min: Option<&Value>, max: Option<&Value>, currency: &str) -> Option<Salary> {
    let n = |v: Option<&Value>| v.and_then(Value::as_f64).filter(|x| x.is_finite() && *x > 0.0).map(|x| x as u64);
    let (min, max) = (n(min)?, n(max)?);
    let currency = if currency.is_empty() { "USD".to_string() } else { currency.to_ascii_uppercase() };
    (min <= max && currency.len() == 3 && crate::jobs::salary::CURRENCIES.contains(&currency.as_str())).then_some(Salary { min, max, currency })
}

pub fn parse_remoteok(body: &str) -> Result<Vec<Listing>> {
    let v: Value = serde_json::from_str(body).context("Remote OK response is not JSON")?;
    let jobs = v.as_array().ok_or_else(|| anyhow!("Remote OK response is not a list"))?;
    Ok(jobs
        .iter()
        // The first element is the API's legal notice, not a job.
        .filter(|j| j.get("legal").is_none())
        .filter_map(|j| {
            finish(Listing {
                title: s(j, "position"),
                company: s(j, "company"),
                location: s(j, "location"),
                remote: true,
                url: s(j, "url"),
                source: Feed::RemoteOk.id().into(),
                posted: Some(s(j, "date")).filter(|d| !d.is_empty()),
                tags: str_list(j.get("tags")),
                description: plain(&s(j, "description")),
                salary: salary(j.get("salary_min"), j.get("salary_max"), "USD"),
                ..Default::default()
            })
        })
        .take(PER_FEED)
        .collect())
}

/// XML text: CDATA as is, otherwise with the XML entities decoded.
fn xml_text(raw: &str) -> String {
    let t = raw.trim();
    if let Some(inner) = t.strip_prefix("<![CDATA[").and_then(|x| x.strip_suffix("]]>")) {
        return inner.to_string();
    }
    let mut out = String::with_capacity(t.len());
    let mut rest = t;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let Some(end) = rest.find(';').filter(|e| *e <= 10) else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let ent = &rest[1..end];
        let ch = match ent {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ => ent
                .strip_prefix("#x")
                .or_else(|| ent.strip_prefix("#X"))
                .and_then(|h| u32::from_str_radix(h, 16).ok())
                .or_else(|| ent.strip_prefix('#').and_then(|d| d.parse().ok()))
                .and_then(char::from_u32),
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The text of `<name>…</name>` inside one item.
fn rss_tag(item: &str, name: &str) -> Option<String> {
    let open = format!("<{name}");
    let mut from = 0;
    while let Some(i) = item[from..].find(&open).map(|i| i + from) {
        let after = &item[i + open.len()..];
        match after.chars().next() {
            Some('>') | Some(' ') | Some('\t') | Some('\n') | Some('\r') => {
                let start = i + open.len() + after.find('>')? + 1;
                if item[..start].ends_with("/>") {
                    return Some(String::new());
                }
                let end = item[start..].find(&format!("</{name}>"))? + start;
                return Some(xml_text(&item[start..end]));
            }
            _ => from = i + open.len(),
        }
    }
    None
}

/// The `<item>`s of an RSS 2.0 feed, each as its raw XML.
fn rss_items(body: &str) -> Result<Vec<&str>> {
    if !body.contains("<rss") && !body.contains("<channel") {
        bail!("not an RSS feed");
    }
    let mut out = vec![];
    let mut rest = body;
    while let Some(i) = rest.find("<item>").or_else(|| rest.find("<item ")) {
        let Some(end) = rest[i..].find("</item>") else { break };
        out.push(&rest[i..i + end]);
        rest = &rest[i + end + "</item>".len()..];
        if out.len() >= PER_FEED {
            break;
        }
    }
    Ok(out)
}

/// "Wed, 02 Dec 2026 08:00:00 +0000" (RFC 822) to "2026-12-02".
fn rfc822_date(d: &str) -> Option<String> {
    let parts: Vec<&str> = d.split_whitespace().collect();
    let (day, mon, year) = match parts.as_slice() {
        [_, d, m, y, ..] if d.chars().all(|c| c.is_ascii_digit()) => (*d, *m, *y),
        [d, m, y, ..] => (*d, *m, *y),
        _ => return None,
    };
    let m = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].iter().position(|x| mon.to_lowercase().starts_with(x))? + 1;
    let (day, year): (u32, u32) = (day.parse().ok()?, year.parse().ok()?);
    ((1..=31).contains(&day) && (1970..=9999).contains(&year)).then(|| format!("{year:04}-{m:02}-{day:02}"))
}

pub fn parse_weworkremotely(body: &str) -> Result<Vec<Listing>> {
    Ok(rss_items(body)?
        .into_iter()
        .filter_map(|it| {
            let full = rss_tag(it, "title").unwrap_or_default();
            // "Company: Role"
            let (company, title) = full.split_once(": ").map(|(c, t)| (c.trim().to_string(), t.trim().to_string())).unwrap_or((String::new(), full.trim().to_string()));
            let mut tags: Vec<String> = rss_tag(it, "skills").unwrap_or_default().split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect();
            tags.extend(rss_tag(it, "category").filter(|c| !c.trim().is_empty()));
            tags.truncate(20);
            finish(Listing {
                title,
                company,
                location: rss_tag(it, "region").unwrap_or_default().trim().to_string(),
                remote: true,
                url: rss_tag(it, "link").or_else(|| rss_tag(it, "guid")).unwrap_or_default().trim().to_string(),
                source: Feed::WeWorkRemotely.id().into(),
                posted: rss_tag(it, "pubDate").and_then(|d| rfc822_date(&d)),
                tags,
                description: plain(&rss_tag(it, "description").unwrap_or_default()),
                ..Default::default()
            })
        })
        .collect())
}

pub fn parse_himalayas(body: &str) -> Result<Vec<Listing>> {
    let v: Value = serde_json::from_str(body).context("Himalayas response is not JSON")?;
    let jobs = v.get("jobs").and_then(Value::as_array).ok_or_else(|| anyhow!("Himalayas response has no jobs"))?;
    Ok(jobs
        .iter()
        .take(PER_FEED)
        .filter_map(|j| {
            let places: Vec<String> = match j.get("locationRestrictions") {
                Some(Value::Array(a)) => a.iter().filter_map(|x| x.as_str().map(str::to_string).or_else(|| x.get("name").and_then(Value::as_str).map(str::to_string))).take(10).collect(),
                _ => vec![],
            };
            // The apply link is used unchanged (the API's terms).
            let link = Some(s(j, "applicationLink")).filter(|l| !l.is_empty()).unwrap_or_else(|| s(j, "guid"));
            finish(Listing {
                title: s(j, "title"),
                company: s(j, "companyName"),
                location: if places.is_empty() { "Worldwide".into() } else { places.join(", ") },
                remote: true,
                url: link,
                source: Feed::Himalayas.id().into(),
                posted: j.get("pubDate").and_then(Value::as_i64).and_then(date_from_secs),
                tags: str_list(j.get("categories")),
                description: plain(&s(j, "description")),
                salary: if matches!(s(j, "salaryPeriod").as_str(), "" | "annual" | "year" | "yearly") { salary(j.get("minSalary"), j.get("maxSalary"), &s(j, "currency")) } else { None },
                job_type: s(j, "employmentType"),
                ..Default::default()
            })
        })
        .collect())
}

pub fn parse_python_jobs(body: &str) -> Result<Vec<Listing>> {
    Ok(rss_items(body)?
        .into_iter()
        .filter_map(|it| {
            let full = rss_tag(it, "title").unwrap_or_default();
            // "Role, Company"
            let (title, company) = full.rsplit_once(", ").map(|(t, c)| (t.trim().to_string(), c.trim().to_string())).unwrap_or((full.trim().to_string(), String::new()));
            let description = plain(&rss_tag(it, "description").unwrap_or_default());
            // The description starts with the place: "Bengaluru, Karnataka, India. ..."
            let location = description.split_once(". ").map(|(p, _)| p.trim()).filter(|p| p.chars().count() <= 80 && !p.is_empty()).unwrap_or_default().to_string();
            finish(Listing {
                title,
                company,
                remote: description.to_lowercase().contains("remote"),
                location,
                url: rss_tag(it, "link").or_else(|| rss_tag(it, "guid")).unwrap_or_default().trim().to_string(),
                source: Feed::PythonJobs.id().into(),
                posted: rss_tag(it, "pubDate").and_then(|d| rfc822_date(&d)),
                description,
                ..Default::default()
            })
        })
        .collect())
}

/// Fetch and parse one of the catalogue's feeds (the built-in three are fetched by `jobsearch`).
pub fn fetch_feed(f: Feed, sources: &(dyn Sources + Sync), ep: &Endpoints, q: &str) -> Result<Vec<Listing>> {
    let body = sources.feed(f.id(), &feed_url(f, ep, q))?;
    match f {
        Feed::RemoteOk => parse_remoteok(&body),
        Feed::WeWorkRemotely => parse_weworkremotely(&body),
        Feed::Himalayas => parse_himalayas(&body),
        Feed::PythonJobs => parse_python_jobs(&body),
        Feed::Remotive => crate::jobsearch::parse_remotive(&body),
        Feed::Arbeitnow => crate::jobsearch::parse_arbeitnow(&body),
        Feed::HnWhoIsHiring => bail!("Hacker News is searched in two steps by jobsearch"),
    }
}

// ---------------------------------------------------------------- politeness

/// How many requests a minute a portal's feed gets.
pub fn per_minute(portal: &str) -> usize {
    match portal {
        // "More than 2x per minute will be blocked" (Remotive's API docs).
        "remotive" => 2,
        // One fixed feed each, cached: a couple a minute is plenty.
        "remoteok" | "weworkremotely" | "python-jobs" | "arbeitnow" => 2,
        // Without a key Himalayas has lower limits than its 60 a minute with one.
        "himalayas" => 6,
        // Two requests a search (the thread, then its comments).
        "hn-who-is-hiring" => 10,
        _ => 2,
    }
}

/// The app's own per-portal limit ([`per_minute`]) held a request back: nothing was asked, so
/// this is not the portal failing. Searches list it as waiting; saved searches do not back off.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RateLimited {
    pub portal: String,
    pub limit: usize,
    pub wait_s: u64,
}

impl std::fmt::Display for RateLimited {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: rate limit of {} requests a minute reached; try again in {} s", self.portal, self.limit, self.wait_s)
    }
}

impl std::error::Error for RateLimited {}

/// Bodies kept in the cache at most (oldest dropped first, ties by fetch order; each is capped by
/// the fetcher at 4 MB, Arbeitnow's at 16 MB: [`crate::fetch::feed_max_bytes`]).
const CACHE_MAX: usize = 16;

#[derive(Default)]
struct PoliteState {
    /// url -> (fetched at, fetch sequence number, body).
    cache: HashMap<String, (u64, u64, Arc<String>)>,
    /// The next fetch sequence number: breaks ties between bodies fetched at the same time.
    next_seq: u64,
    asked: HashMap<String, VecDeque<u64>>,
}

/// Wraps the sources: feed requests are cached for [`CACHE_TTL_MS`] and limited per portal
/// ([`per_minute`]); page fetches pass through unchanged.
pub struct Polite {
    inner: Arc<dyn Sources + Send + Sync>,
    clock: Arc<dyn Fn() -> u64 + Send + Sync>,
    limits: bool,
    state: Mutex<PoliteState>,
}

impl Polite {
    /// Real limits and the system clock.
    pub fn new(inner: Arc<dyn Sources + Send + Sync>) -> Self {
        Polite::with_clock(inner, Arc::new(crate::tracker::now_ms), true)
    }

    /// `limits`: false turns the rate limits off (the test fixture server); the cache stays.
    pub fn with_clock(inner: Arc<dyn Sources + Send + Sync>, clock: Arc<dyn Fn() -> u64 + Send + Sync>, limits: bool) -> Self {
        Polite { inner, clock, limits, state: Mutex::new(PoliteState::default()) }
    }

    fn state(&self) -> std::sync::MutexGuard<'_, PoliteState> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }
}

impl Sources for Polite {
    fn get(&self, url: &str) -> Result<String> {
        self.inner.get(url)
    }
    /// Company boards are neither cached nor counted here: the index refresh paces them per ATS
    /// host ([`crate::jobs::feeds::HostGate`]) and sends conditional requests.
    fn feed_conditional(&self, req: &crate::fetch::ConditionalGet<'_>) -> Result<crate::fetch::FeedReply> {
        self.inner.feed_conditional(req)
    }
    fn browser(&self, url: &str) -> Result<String> {
        self.inner.browser(url)
    }
    fn open_tab(&self, url: &str) -> Result<Box<dyn crate::fetch::BrowserTab + '_>> {
        self.inner.open_tab(url)
    }
    /// Aggregators are paced, cached and budgeted by [`crate::jobs::aggregators`] itself.
    fn aggregator(&self, req: &crate::fetch::AggregatorRequest<'_>) -> Result<String> {
        self.inner.aggregator(req)
    }
    fn feed(&self, portal: &str, url: &str) -> Result<String> {
        let now = (self.clock)();
        {
            let mut st = self.state();
            if let Some((at, _, body)) = st.cache.get(url) {
                if now.saturating_sub(*at) < CACHE_TTL_MS {
                    return Ok(body.as_str().to_string());
                }
            }
            if self.limits {
                let limit = per_minute(portal);
                let q = st.asked.entry(portal.to_string()).or_default();
                while q.front().is_some_and(|t| now.saturating_sub(*t) >= 60_000) {
                    q.pop_front();
                }
                if q.len() >= limit {
                    let wait_s = 60_000u64.saturating_sub(now.saturating_sub(*q.front().unwrap_or(&now))).div_ceil(1000);
                    return Err(RateLimited { portal: portal.to_string(), limit, wait_s }.into());
                }
                q.push_back(now);
            }
        }
        // No lock is held across the network call.
        let body = self.inner.feed(portal, url)?;
        let mut st = self.state();
        if st.cache.len() >= CACHE_MAX && !st.cache.contains_key(url) {
            if let Some(oldest) = st.cache.iter().min_by_key(|(_, (at, seq, _))| (*at, *seq)).map(|(k, _)| k.clone()) {
                st.cache.remove(&oldest);
            }
        }
        let seq = st.next_seq;
        st.next_seq += 1;
        st.cache.insert(url.to_string(), (now, seq, Arc::new(body.clone())));
        Ok(body)
    }
}

// ---------------------------------------------------------------- settings and status

/// A portal's last fetch.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FetchStatus {
    pub ok: bool,
    pub at_ms: u64,
    pub count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub const ENABLED_KEY: &str = "portals.enabled";
pub const STATUS_KEY: &str = "portals.status";

/// The user's switches (portal id → on).
pub fn overrides(db: &Store) -> Result<BTreeMap<String, bool>> {
    Ok(db.settings().get_as::<BTreeMap<String, bool>>(ENABLED_KEY)?.unwrap_or_default())
}

/// Switch a known portal on or off. False when the id is unknown.
pub fn set_enabled(db: &Store, id: &str, on: bool) -> Result<bool> {
    if portal(id).is_none() {
        return Ok(false);
    }
    let mut o = overrides(db)?;
    // Only known ids are kept.
    o.retain(|k, _| portal(k).is_some());
    o.insert(id.to_string(), on);
    db.settings().set_as(ENABLED_KEY, &o)?;
    Ok(true)
}

/// The last fetch of each feed portal.
pub fn statuses(db: &Store) -> Result<BTreeMap<String, FetchStatus>> {
    Ok(db.settings().get_as::<BTreeMap<String, FetchStatus>>(STATUS_KEY)?.unwrap_or_default())
}

/// Record each feed portal a search asked: ok with its listing count, or its error.
pub fn record_status(db: &Store, r: &SearchResult, now: u64) -> Result<()> {
    let mut all = statuses(db)?;
    let mut changed = false;
    for src in r.searched.iter().filter(|s| Feed::from_id(s).is_some()) {
        let st = match r.errors.iter().find(|e| &e.source == src) {
            Some(e) => FetchStatus { ok: false, at_ms: now, count: 0, error: Some(e.error.chars().take(300).collect()) },
            None => FetchStatus { ok: true, at_ms: now, count: r.fetched.get(src).copied().unwrap_or(0), error: None },
        };
        all.insert(src.clone(), st);
        changed = true;
    }
    if changed {
        db.settings().set_as(STATUS_KEY, &all)?;
    }
    Ok(())
}

/// The feeds to fetch and the enabled portal ids, from the store and the defaults.
pub fn selection_for(db: &Store, prefs: &Preferences, profile_text: &str) -> Result<(Selection, BTreeSet<String>)> {
    let enabled = enabled_ids(&overrides(db)?, prefs, profile_text);
    Ok((Selection::from_enabled(&enabled), enabled))
}
