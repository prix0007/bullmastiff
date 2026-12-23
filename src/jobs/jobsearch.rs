//! Job search: query free, key-less public job sources (Remotive, Arbeitnow, Hacker News "Who is
//! hiring?") plus the user's company watchlist (Greenhouse / Lever / Ashby boards), de-duplicate, and
//! rank through the matching pipeline ([`crate::matching`]: hard filters, semantic similarity, the
//! 8-feature score and its explanation).

use crate::fetch::{rich_text, Sources};
use crate::jobs::salary::{parse_salary_field, salary_in_text, Salary};
use crate::keywords::Lexicon;
use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use crate::matching::explain::Explanation;
use crate::matching::features::{Context as MatchContext, ProfileSignals};
use crate::matching::filter::{self, FilterKind, Filtered};
use crate::matching::preferences::Preferences;
use crate::matching::score::{score_listings, score_listings_with, Scorer};
use crate::matching::query::ParsedQuery;
use std::collections::{BTreeMap, HashMap, HashSet};

const PER_SOURCE: usize = 100;
const MAX_RESULTS: usize = 300;
const MAX_DESCRIPTION: usize = 20_000;
const MAX_WATCHLIST: usize = 50;
/// Parallel source requests per search.
const WORKERS: usize = 8;
/// Greenhouse lists come without descriptions (big boards exceed the size cap with them); details are
/// fetched for the most promising titles, within these limits.
const GH_DETAILS_PER_BOARD: usize = 20;
const MAX_DETAILS: usize = 120;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Listing {
    pub id: String,
    pub title: String,
    pub company: String,
    pub location: String,
    pub remote: bool,
    pub url: String,
    pub source: String,
    /// ISO date (YYYY-MM-DD...) when known.
    pub posted: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    /// Plain text.
    pub description: String,
    /// The match score (0-100) from the matching pipeline ([`crate::matching::score`]).
    #[serde(default)]
    pub fit: f64,
    /// Profile skills the listing asks for, strongest first.
    #[serde(default)]
    pub matched: Vec<String>,
    /// How many known skills/keywords the listing names (the fit's evidence).
    #[serde(default)]
    pub signals: usize,
    /// The annual salary the listing states, when it states one clearly (see [`crate::jobs::salary`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub salary: Option<Salary>,
    /// What the hard filters could not check (e.g. "salary not stated"); never a reason to hide it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
    /// Why it ranks where it does (set by the pipeline; never taken from a client).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub explanation: Option<Explanation>,
    /// Set when the optional rerank (stage 4) moved or kept it, with its guarded reason (never
    /// taken from a client).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rerank: Option<crate::matching::rerank::RerankNote>,
    /// The same role on other portals (D12), folded into this listing.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub also_on: Vec<AlsoOn>,
    /// Where candidates must be (D1-D3), when the listing says so with medium or high confidence.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub eligibility: Option<crate::matching::eligibility::Eligibility>,
    /// Work mode, employment type, visa and age (D6); left out when none could be read (stored
    /// listings from before facets).
    #[serde(default, skip_serializing_if = "crate::matching::facets::Facets::is_unknown")]
    pub facets: crate::matching::facets::Facets,
    /// The source's own employment field (Remotive `job_type`, Lever `commitment`), read into
    /// the facets; not sent.
    #[serde(skip)]
    pub job_type: String,
    /// Eligibility and facets were read ([`enrich`]); not sent.
    #[serde(skip)]
    pub enriched: bool,
    /// Set by stage 1 on each run: the listing needs a move and doesn't mention visa sponsorship
    /// (its note says so), so the score loses [`crate::matching::filter::VISA_UNCLEAR_POINTS`].
    /// Never taken from a client.
    #[serde(skip)]
    pub visa_unclear: bool,
}

/// Another portal's copy of a grouped listing.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct AlsoOn {
    pub source: String,
    pub url: String,
    pub id: String,
}

/// Whether a HUD search may run the Claude ranking step (D14).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchRerank {
    #[default]
    Auto,
    /// "Show without Claude" and the tutorials' plain searches.
    Skip,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Query {
    pub q: String,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub remote_only: bool,
    /// Per-search quick filters (D8).
    #[serde(default)]
    pub filters: crate::matching::preferences::SearchFilters,
    #[serde(default)]
    pub rerank: SearchRerank,
    /// Where the listings come from (job-index D8): the local index (the default when it has
    /// listings) or the boards live.
    #[serde(default)]
    pub mode: SearchMode,
}

/// `index`: the stored listings (instant, refreshed in the background); `live`: today's per-query
/// fan-out to the boards; `auto`: the index when it has open listings, else live.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchMode {
    #[default]
    Auto,
    Index,
    Live,
}

/// `POST /api/jobs/refilter` body (D8).
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RefilterRequest {
    pub search_id: String,
    #[serde(default)]
    pub filters: crate::matching::preferences::SearchFilters,
}

/// `POST /api/jobs/search/more` body (D25): the search to continue.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct MoreRequest {
    pub search_id: String,
}

/// A "Did you mean" suggestion kind (D13).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SuggestionKind {
    Spelling,
    Broaden,
    DropFilter,
}

/// A "Did you mean" suggestion, sent only when a search has no results.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Suggestion {
    pub kind: SuggestionKind,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub q: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filters_patch: Option<crate::matching::preferences::SearchFilters>,
    /// How many fetched listings it would show, when that can be computed locally.
    pub shows: Option<usize>,
}

#[derive(Clone, Debug, Serialize)]
pub struct SourceError {
    pub source: String,
    pub error: String,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct SearchResult {
    pub results: Vec<Listing>,
    pub errors: Vec<SourceError>,
    pub searched: Vec<String>,
    /// Listings removed by the hard filters (stage 1), with the reasons; not scored.
    pub filtered: Vec<Filtered>,
    /// How many listings each hard filter removed.
    pub filtered_counts: BTreeMap<FilterKind, usize>,
    /// Sources not asked (in backoff for a saved search).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub skipped: Vec<String>,
    /// Sources held back by the app's own rate limit ([`crate::portals::RateLimited`]): not
    /// asked, so neither searched nor failed; each says when to try again.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub waiting: Vec<SourceError>,
    /// Listings each source returned (before de-duplication and filters).
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub fetched: BTreeMap<String, usize>,
    /// The de-duplicated, query-matched listings before stage 1 (at most 300), kept for
    /// [`refilter`]; never serialised.
    #[serde(skip)]
    pub pool: Vec<Listing>,
    /// How the query was read.
    pub query: crate::matching::query::ParsedQuery,
    /// Listings folded into another portal's copy (D12).
    pub grouped: usize,
    /// Suggestions when there are no results (D13).
    pub did_you_mean: Vec<Suggestion>,
    /// Every active filter with its origin and hidden count (D7).
    pub active_filters: Vec<crate::matching::filter::ActiveFilter>,
    /// Another page can be fetched from at least one source ("Load more", D25).
    pub has_more: bool,
    /// Per source: no further page.
    pub exhausted: BTreeMap<String, bool>,
    /// Listings shown and hidden by the filters so far in this search (every page).
    pub totals: Totals,
    /// Where "Load more" continues; never serialised.
    #[serde(skip)]
    pub cursor: SearchCursor,
    /// The listings came from the local index only (no source was asked); never serialised.
    #[serde(skip)]
    pub from_index: bool,
}

/// Listings shown and hidden across a search's pages.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Totals {
    pub shown: usize,
    pub hidden: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Board {
    Greenhouse(String),
    GreenhouseEu(String),
    Lever(String),
    LeverEu(String),
    Ashby(String),
}

impl Board {
    /// The board's company name, e.g. "nova-labs".
    pub fn name(&self) -> &str {
        match self {
            Board::Greenhouse(n) | Board::GreenhouseEu(n) | Board::Lever(n) | Board::LeverEu(n) | Board::Ashby(n) => n,
        }
    }
    pub fn label(&self) -> String {
        match self {
            Board::Greenhouse(b) => format!("greenhouse:{b}"),
            Board::GreenhouseEu(b) => format!("greenhouse-eu:{b}"),
            Board::Lever(b) => format!("lever:{b}"),
            Board::LeverEu(b) => format!("lever-eu:{b}"),
            Board::Ashby(b) => format!("ashby:{b}"),
        }
    }
}

/// Where each source lives. `with_base` points every source at one test server.
#[derive(Clone, Debug, Default)]
pub struct Endpoints {
    base: Option<String>,
}

fn enc(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

impl Endpoints {
    pub fn real() -> Self {
        Endpoints { base: None }
    }
    /// Test-only: `RESUME_JOBSEARCH_BASE` points every source at one fixture server; unset, the real hosts.
    pub fn from_env() -> Self {
        match std::env::var("RESUME_JOBSEARCH_BASE") {
            Ok(b) if !b.trim().is_empty() => Endpoints::with_base(b.trim()),
            _ => Endpoints::real(),
        }
    }
    pub fn with_base(base: &str) -> Self {
        Endpoints { base: Some(base.trim_end_matches('/').to_string()) }
    }
    /// The test server every source points at, if any.
    pub fn base(&self) -> Option<&str> {
        self.base.as_deref()
    }
    pub(crate) fn remotive(&self, q: &str) -> String {
        match &self.base {
            Some(b) => format!("{b}/remotive.json?search={}", enc(q)),
            None => format!("https://remotive.com/api/remote-jobs?search={}&limit={PER_SOURCE}", enc(q)),
        }
    }
    pub(crate) fn arbeitnow(&self) -> String {
        match &self.base {
            Some(b) => format!("{b}/arbeitnow.json"),
            None => "https://www.arbeitnow.com/api/job-board-api".into(),
        }
    }
    /// Arbeitnow page `page` (1-based; page 1 is [`Endpoints::arbeitnow`]).
    pub(crate) fn arbeitnow_page(&self, page: u32) -> String {
        match (&self.base, page) {
            (_, 0 | 1) => self.arbeitnow(),
            (Some(b), p) => format!("{b}/arbeitnow-p{p}.json"),
            (None, p) => format!("https://www.arbeitnow.com/api/job-board-api?page={p}"),
        }
    }
    /// Himalayas search page `page` (1-based).
    pub(crate) fn himalayas(&self, q: &str, page: u32) -> String {
        match (&self.base, page) {
            (Some(b), 0 | 1) => format!("{b}/himalayas.json?search={}", enc(q)),
            (Some(b), p) => format!("{b}/himalayas-p{p}.json?search={}", enc(q)),
            (None, 0 | 1) => format!("https://himalayas.app/jobs/api/search?q={}", enc(q)),
            (None, p) => format!("https://himalayas.app/jobs/api/search?q={}&page={p}", enc(q)),
        }
    }
    /// Hacker News comments page `page` (1-based; Algolia counts from 0).
    fn hn_comments_page(&self, story: &str, q: &str, page: u32) -> String {
        match (&self.base, page) {
            (_, 0 | 1) => self.hn_comments(story, q),
            (Some(b), p) => format!("{b}/hn-comments-p{p}.json?story={story}&query={}", enc(q)),
            (None, p) => format!("https://hn.algolia.com/api/v1/search?tags=comment,story_{story}&query={}&hitsPerPage={PER_SOURCE}&page={}", enc(q), p - 1),
        }
    }
    pub(crate) fn hn_stories(&self) -> String {
        match &self.base {
            Some(b) => format!("{b}/hn-stories.json"),
            None => "https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&hitsPerPage=6".into(),
        }
    }
    fn hn_comments(&self, story: &str, q: &str) -> String {
        match &self.base {
            Some(b) => format!("{b}/hn-comments.json?story={story}&query={}", enc(q)),
            None => format!("https://hn.algolia.com/api/v1/search?tags=comment,story_{story}&query={}&hitsPerPage={PER_SOURCE}", enc(q)),
        }
    }
    pub(crate) fn board(&self, b: &Board) -> String {
        match (&self.base, b) {
            (Some(base), Board::Greenhouse(n)) => format!("{base}/greenhouse-{n}.json"),
            (Some(base), Board::GreenhouseEu(n)) => format!("{base}/greenhouse-eu-{n}.json"),
            (Some(base), Board::Lever(n)) => format!("{base}/lever-{n}.json"),
            (Some(base), Board::LeverEu(n)) => format!("{base}/lever-eu-{n}.json"),
            (Some(base), Board::Ashby(n)) => format!("{base}/ashby-{n}.json"),
            (None, Board::Greenhouse(n)) => format!("https://boards-api.greenhouse.io/v1/boards/{n}/jobs"),
            (None, Board::GreenhouseEu(n)) => format!("https://boards-api.eu.greenhouse.io/v1/boards/{n}/jobs"),
            (None, Board::Lever(n)) => format!("https://api.lever.co/v0/postings/{n}?mode=json"),
            (None, Board::LeverEu(n)) => format!("https://api.eu.lever.co/v0/postings/{n}?mode=json"),
            (None, Board::Ashby(n)) => format!("https://api.ashbyhq.com/posting-api/job-board/{n}"),
        }
    }
    fn greenhouse_job(&self, eu: bool, board: &str, id: u64) -> String {
        match (&self.base, eu) {
            (Some(base), false) => format!("{base}/greenhouse-{board}-{id}.json"),
            (Some(base), true) => format!("{base}/greenhouse-eu-{board}-{id}.json"),
            (None, false) => format!("https://boards-api.greenhouse.io/v1/boards/{board}/jobs/{id}"),
            (None, true) => format!("https://boards-api.eu.greenhouse.io/v1/boards/{board}/jobs/{id}"),
        }
    }
}

// ---------------------------------------------------------------- helpers

pub(crate) fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).map(|x| x.trim().to_string()).unwrap_or_default()
}

/// HTML (possibly entity-escaped HTML) to capped plain text.
pub(crate) fn plain(html: &str) -> String {
    let mut t = rich_text(html);
    if t.contains('<') && t.contains('>') {
        t = rich_text(&t);
    }
    t.chars().take(MAX_DESCRIPTION).collect()
}

/// The id the search gives a listing at `url` (also its `jobs` row id): stable across case, a
/// trailing slash and a fragment.
pub fn listing_id(url: &str) -> String {
    id_of(url)
}

/// The second de-duplication key after the URL: normalised company, title and location.
pub fn dedup_key(company: &str, title: &str, location: &str) -> String {
    let norm = |s: &str| {
        s.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
    };
    format!("{}|{}|{}", norm(company), norm(title), norm(location))
}

fn id_of(url: &str) -> String {
    // FNV-1a: stable, short, URL-derived id for the DOM and the shortlist.
    let mut h: u64 = 0xcbf29ce484222325;
    for b in norm_url(url).bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

fn norm_url(u: &str) -> String {
    let u = u.trim().split('#').next().unwrap_or_default().trim_end_matches('/');
    u.to_ascii_lowercase()
}

fn is_http(u: &str) -> bool {
    u.starts_with("https://") || u.starts_with("http://")
}

/// Days since 1970-01-01 to (y, m, d) (proleptic Gregorian).
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

pub(crate) fn date_from_secs(secs: i64) -> Option<String> {
    (secs > 0).then(|| {
        let (y, m, d) = civil(secs.div_euclid(86_400));
        format!("{y:04}-{m:02}-{d:02}")
    })
}

pub(crate) fn str_list(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).take(20).collect(),
        _ => vec![],
    }
}

pub(crate) fn finish(mut l: Listing) -> Option<Listing> {
    if l.title.is_empty() || !is_http(&l.url) {
        return None;
    }
    l.title = l.title.chars().take(200).collect();
    l.company = l.company.chars().take(120).collect();
    l.location = l.location.chars().take(120).collect();
    l.id = id_of(&l.url);
    if l.salary.is_none() {
        l.salary = salary_in_text(&l.description);
    }
    Some(l)
}

// ---------------------------------------------------------------- parsers

pub fn parse_remotive(body: &str) -> Result<Vec<Listing>> {
    let v: Value = serde_json::from_str(body).context("Remotive response is not JSON")?;
    let jobs = v.get("jobs").and_then(Value::as_array).ok_or_else(|| anyhow!("Remotive response has no jobs"))?;
    Ok(jobs
        .iter()
        .take(PER_SOURCE)
        .filter_map(|j| {
            finish(Listing {
                title: s(j, "title"),
                company: s(j, "company_name"),
                location: s(j, "candidate_required_location"),
                remote: true,
                url: s(j, "url"),
                source: "remotive".into(),
                posted: Some(s(j, "publication_date")).filter(|d| !d.is_empty()),
                tags: str_list(j.get("tags")),
                description: plain(&s(j, "description")),
                salary: parse_salary_field(&s(j, "salary")),
                job_type: s(j, "job_type"),
                ..Default::default()
            })
        })
        .collect())
}

pub fn parse_arbeitnow(body: &str) -> Result<Vec<Listing>> {
    let v: Value = serde_json::from_str(body).context("Arbeitnow response is not JSON")?;
    let jobs = v.get("data").and_then(Value::as_array).ok_or_else(|| anyhow!("Arbeitnow response has no data"))?;
    Ok(jobs
        .iter()
        .take(PER_SOURCE)
        .filter_map(|j| {
            let remote = match j.get("remote") {
                Some(Value::Bool(b)) => *b,
                Some(Value::String(x)) => x.eq_ignore_ascii_case("true"),
                _ => false,
            };
            finish(Listing {
                title: s(j, "title"),
                company: s(j, "company_name"),
                location: s(j, "location"),
                remote,
                url: s(j, "url"),
                source: "arbeitnow".into(),
                posted: j.get("created_at").and_then(|x| x.as_i64().or_else(|| x.as_str().and_then(|t| t.parse().ok()))).and_then(date_from_secs),
                tags: str_list(j.get("tags")),
                description: plain(&s(j, "description")),
                job_type: str_list(j.get("job_types")).into_iter().next().unwrap_or_default(),
                ..Default::default()
            })
        })
        .collect())
}

/// The current "Ask HN: Who is hiring?" story id.
pub fn hn_hiring_story(body: &str) -> Option<String> {
    let v: Value = serde_json::from_str(body).ok()?;
    v.get("hits")?
        .as_array()?
        .iter()
        .find(|h| s(h, "title").starts_with("Ask HN: Who is hiring?"))
        .map(|h| s(h, "objectID"))
        .filter(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_digit()))
}

const ROLE_WORDS: &[&str] = &[
    "engineer", "developer", "designer", "manager", "scientist", "lead", "architect", "sre", "devops", "frontend", "backend",
    "full stack", "fullstack", "full-stack", "analyst", "researcher", "head of", "director", "intern", "staff", "principal",
];

/// A title naming a role the live search and the index's details fetch care about.
pub fn is_role_title(title: &str) -> bool {
    let t = title.to_lowercase();
    ROLE_WORDS.iter().any(|w| t.contains(w))
}

/// Top-level postings in a "Who is hiring?" thread ("Company | Role | Location | ...").
pub fn parse_hn_comments(body: &str, story: &str) -> Result<Vec<Listing>> {
    let v: Value = serde_json::from_str(body).context("HN response is not JSON")?;
    let hits = v.get("hits").and_then(Value::as_array).ok_or_else(|| anyhow!("HN response has no hits"))?;
    Ok(hits
        .iter()
        .filter(|h| s(h, "parent_id") == story || h.get("parent_id").and_then(Value::as_i64).map(|p| p.to_string()).as_deref() == Some(story))
        .take(PER_SOURCE)
        .filter_map(|h| {
            let id = s(h, "objectID");
            if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            let text = plain(&s(h, "comment_text"));
            let first = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default().to_string();
            let segs: Vec<String> = first.split('|').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect();
            if segs.len() < 2 {
                return None;
            }
            let is_link = |x: &str| {
                let l = x.to_lowercase();
                l.starts_with("http") || l.starts_with("www.") || (!l.contains(' ') && l.contains('.') && l.contains('/'))
            };
            let role_at = segs
                .iter()
                .enumerate()
                .skip(1)
                .find(|(_, x)| !is_link(x) && ROLE_WORDS.iter().any(|w| x.to_lowercase().contains(w)))
                .map(|(i, _)| i);
            let title = role_at.map(|i| segs[i].clone()).unwrap_or_else(|| "Open roles".to_string());
            let location = segs
                .iter()
                .enumerate()
                .filter(|(i, _)| *i != 0 && Some(*i) != role_at)
                .map(|(_, x)| x)
                .filter(|x| !is_link(x))
                .find(|x| {
                    let l = x.to_lowercase();
                    !l.contains("full-time") && !l.contains("full time") && !l.contains("part-time") && !l.contains("contract") && !l.starts_with("http") && !l.contains('$')
                })
                .cloned()
                .unwrap_or_default();
            finish(Listing {
                title,
                company: segs[0].clone(),
                remote: first.to_lowercase().contains("remote"),
                location,
                url: format!("https://news.ycombinator.com/item?id={id}"),
                source: "hn-who-is-hiring".into(),
                posted: Some(s(h, "created_at")).filter(|d| !d.is_empty()),
                description: text,
                ..Default::default()
            })
        })
        .collect())
}

pub fn parse_greenhouse_list(body: &str, board: &str) -> Result<Vec<Listing>> {
    Ok(greenhouse_entries(body, board)?.into_iter().map(|(_, l)| l).collect())
}

/// (Greenhouse job id, listing) pairs; descriptions are filled only when the list carried content.
fn greenhouse_entries(body: &str, board: &str) -> Result<Vec<(u64, Listing)>> {
    let v: Value = serde_json::from_str(body).context("Greenhouse response is not JSON")?;
    let jobs = v.get("jobs").and_then(Value::as_array).ok_or_else(|| anyhow!("Greenhouse board has no jobs"))?;
    Ok(jobs
        .iter()
        .take(PER_SOURCE * 5)
        .filter_map(|j| {
            let location = j.get("location").map(|l| s(l, "name")).unwrap_or_default();
            let id = j.get("id").and_then(Value::as_u64)?;
            finish(Listing {
                title: s(j, "title"),
                company: s(j, "company_name").chars().next().map(|_| s(j, "company_name")).unwrap_or_else(|| board.to_string()),
                remote: location.to_lowercase().contains("remote"),
                location,
                url: s(j, "absolute_url"),
                source: format!("greenhouse:{board}"),
                posted: Some(s(j, "updated_at")).filter(|d| !d.is_empty()),
                description: plain(&s(j, "content")),
                ..Default::default()
            })
            .map(|l| (id, l))
        })
        .collect())
}

/// Light Greenhouse list, then descriptions for the titles most likely to match the query.
fn search_greenhouse(sources: &(dyn Sources + Sync), ep: &Endpoints, eu: bool, board: &str, terms: &[String], budget: &std::sync::atomic::AtomicUsize) -> Result<Vec<Listing>> {
    let body = sources.get(&ep.board(&if eu { Board::GreenhouseEu(board.into()) } else { Board::Greenhouse(board.into()) }))?;
    let mut entries = greenhouse_entries(&body, board)?;
    let label = if eu { format!("greenhouse-eu:{board}") } else { format!("greenhouse:{board}") };
    let rank = |l: &Listing| {
        let t = l.title.to_lowercase();
        let hits = terms.iter().filter(|q| t.contains(q.as_str())).count();
        let role = ROLE_WORDS.iter().any(|w| t.contains(w));
        (std::cmp::Reverse(hits), !role)
    };
    entries.sort_by_key(|(_, l)| rank(l));
    let mut out = vec![];
    for (id, mut l) in entries.into_iter().take(GH_DETAILS_PER_BOARD) {
        l.source = label.clone();
        if l.description.is_empty() {
            if budget.fetch_add(1, std::sync::atomic::Ordering::SeqCst) >= MAX_DETAILS {
                break;
            }
            let Ok(detail) = sources.get(&ep.greenhouse_job(eu, board, id)) else { continue };
            let Ok(v) = serde_json::from_str::<Value>(&detail) else { continue };
            l.description = plain(&s(&v, "content"));
        }
        out.push(l);
    }
    Ok(out)
}

pub fn parse_lever_list(body: &str, company: &str) -> Result<Vec<Listing>> {
    let v: Value = serde_json::from_str(body).context("Lever response is not JSON")?;
    let jobs = v.as_array().ok_or_else(|| anyhow!("Lever board is not a list"))?;
    Ok(jobs
        .iter()
        .take(PER_SOURCE)
        .filter_map(|j| {
            let cats = j.get("categories").cloned().unwrap_or(Value::Null);
            let location = s(&cats, "location");
            let mut desc = s(j, "descriptionPlain");
            if let Some(lists) = j.get("lists").and_then(Value::as_array) {
                for l in lists {
                    desc += &format!("\n\n{}\n{}", s(l, "text"), plain(&s(l, "content")));
                }
            }
            finish(Listing {
                title: s(j, "text"),
                company: company.to_string(),
                remote: s(j, "workplaceType") == "remote" || location.to_lowercase().contains("remote"),
                location,
                url: s(j, "hostedUrl"),
                source: format!("lever:{company}"),
                posted: j.get("createdAt").and_then(Value::as_i64).and_then(|ms| date_from_secs(ms / 1000)),
                description: desc.chars().take(MAX_DESCRIPTION).collect(),
                job_type: s(&cats, "commitment"),
                ..Default::default()
            })
        })
        .collect())
}

pub fn parse_ashby_list(body: &str, org: &str) -> Result<Vec<Listing>> {
    let v: Value = serde_json::from_str(body).context("Ashby response is not JSON")?;
    let jobs = v.get("jobs").and_then(Value::as_array).ok_or_else(|| anyhow!("Ashby board has no jobs"))?;
    Ok(jobs
        .iter()
        .take(PER_SOURCE)
        .filter_map(|j| {
            let location = s(j, "location");
            finish(Listing {
                title: s(j, "title"),
                company: org.to_string(),
                remote: j.get("isRemote").and_then(Value::as_bool).unwrap_or(false) || location.to_lowercase().contains("remote"),
                location,
                url: s(j, "jobUrl"),
                source: format!("ashby:{org}"),
                posted: Some(s(j, "publishedAt")).filter(|d| !d.is_empty()),
                description: {
                    let p = s(j, "descriptionPlain");
                    if p.is_empty() {
                        plain(&s(j, "descriptionHtml"))
                    } else {
                        p.chars().take(MAX_DESCRIPTION).collect()
                    }
                },
                ..Default::default()
            })
        })
        .collect())
}

// ---------------------------------------------------------------- watchlist

#[derive(Clone, Debug, Default, Serialize)]
pub struct Watchlist {
    pub boards: Vec<Board>,
    pub invalid: Vec<String>,
}

fn board_name_ok(n: &str) -> bool {
    !n.is_empty() && n.len() <= 80 && n.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) && !n.starts_with('.')
}

/// Lines like `greenhouse:acme`, `lever:acme`, `ashby:acme`, or board URLs
/// (boards.greenhouse.io/acme, jobs.lever.co/acme, jobs.ashbyhq.com/acme). `#` starts a comment.
pub fn parse_watchlist(text: &str) -> Watchlist {
    let mut w = Watchlist::default();
    for raw in text.lines() {
        let line = raw.split('#').next().unwrap_or_default().trim();
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        let is_url = lower.starts_with("http://") || lower.starts_with("https://") || (lower.contains('/') && lower.contains('.'));
        let board = if let Some((kind, name)) = lower.split_once(':').filter(|_| !is_url) {
            let name = name.trim().to_string();
            match kind.trim() {
                "greenhouse" if board_name_ok(&name) => Some(Board::Greenhouse(name)),
                "greenhouse-eu" if board_name_ok(&name) => Some(Board::GreenhouseEu(name)),
                "lever" if board_name_ok(&name) => Some(Board::Lever(name)),
                "lever-eu" if board_name_ok(&name) => Some(Board::LeverEu(name)),
                "ashby" if board_name_ok(&name) => Some(Board::Ashby(name)),
                _ => None,
            }
        } else {
            let full = if lower.starts_with("http") { lower.clone() } else { format!("https://{lower}") };
            url::Url::parse(&full).ok().and_then(|u| {
                let host = u.host_str()?.to_ascii_lowercase();
                let first = u.path_segments()?.find(|x| !x.is_empty())?.to_ascii_lowercase();
                if !board_name_ok(&first) {
                    return None;
                }
                match host.as_str() {
                    "boards.greenhouse.io" | "job-boards.greenhouse.io" => Some(Board::Greenhouse(first)),
                    "boards.eu.greenhouse.io" | "job-boards.eu.greenhouse.io" => Some(Board::GreenhouseEu(first)),
                    "jobs.lever.co" => Some(Board::Lever(first)),
                    "jobs.eu.lever.co" => Some(Board::LeverEu(first)),
                    "jobs.ashbyhq.com" => Some(Board::Ashby(first)),
                    _ => None,
                }
            })
        };
        match board {
            Some(b) if !w.boards.contains(&b) && w.boards.len() < MAX_WATCHLIST => w.boards.push(b),
            Some(_) => {}
            None => w.invalid.push(line.chars().take(200).collect()),
        }
    }
    w
}

// ---------------------------------------------------------------- search

/// Results a first search aims for after the filters before it stops paging (D25).
pub const TARGET_RESULTS: usize = 60;
/// Pages a first search may fetch from one source.
pub const MAX_FIRST_PAGES: u32 = 3;
/// Time a first search may spend paging (it never starts a new round after this).
pub const FIRST_SEARCH_BUDGET: std::time::Duration = std::time::Duration::from_secs(8);
/// Pages one source may give a search session in all (first search plus "Load more").
pub const MAX_SESSION_PAGES: u32 = 10;
/// Fetched titles kept for "Did you mean" (D13).
const MAX_VOCAB_LISTINGS: usize = 1_000;

/// How far a first search pages through its sources (D25).
#[derive(Clone, Copy, Debug)]
pub struct PageLimits {
    pub target: usize,
    pub max_pages: u32,
    pub budget: std::time::Duration,
}

impl Default for PageLimits {
    fn default() -> Self {
        PageLimits { target: TARGET_RESULTS, max_pages: MAX_FIRST_PAGES, budget: FIRST_SEARCH_BUDGET }
    }
}

/// One source's place in its result pages.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SourceCursor {
    /// Pages fetched so far.
    pub pages: u32,
    /// No further page (the source said so, or it can't page).
    pub exhausted: bool,
    /// What the next page needs besides its number (Hacker News: the thread id).
    pub token: Option<String>,
}

/// Where a search is in every source's pages and what it has already shown (D25). Kept by the
/// server for "Load more".
#[derive(Clone, Debug, Default)]
pub struct SearchCursor {
    pub sources: BTreeMap<String, SourceCursor>,
    /// Normalised URLs and grouping keys already returned (shown or hidden).
    pub seen_urls: HashSet<String>,
    pub seen_groups: HashSet<String>,
    /// Hidden counts per filter, across every page.
    pub counts: BTreeMap<FilterKind, usize>,
    pub shown: usize,
    pub hidden: usize,
    /// The index had more matching listings than one page showed.
    pub index_more: bool,
}

impl SearchCursor {
    /// A source (or the index) that can still give another page.
    pub fn has_more(&self) -> bool {
        self.index_more || self.sources.values().any(|c| !c.exhausted && c.pages < MAX_SESSION_PAGES)
    }

    /// Per source: no further page.
    pub fn exhausted(&self) -> BTreeMap<String, bool> {
        self.sources.iter().map(|(k, c)| (k.clone(), c.exhausted || c.pages >= MAX_SESSION_PAGES)).collect()
    }
}

/// One fetched page of a source.
struct Page {
    listings: Vec<Listing>,
    more: bool,
    token: Option<String>,
}

fn single(listings: Vec<Listing>) -> Page {
    Page { listings, more: false, token: None }
}

/// Arbeitnow: the listings and whether `links.next` names another page.
pub fn parse_arbeitnow_page(body: &str) -> Result<(Vec<Listing>, bool)> {
    let list = parse_arbeitnow(body)?;
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let more = v.get("links").and_then(|l| l.get("next")).and_then(Value::as_str).is_some_and(|n| !n.trim().is_empty());
    let more = more && !list.is_empty();
    Ok((list, more))
}

/// Himalayas: whether `offset + limit` is below `totalCount`.
fn himalayas_more(body: &str, n: usize) -> bool {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let num = |k: &str| v.get(k).and_then(Value::as_u64);
    match (num("offset"), num("limit"), num("totalCount")) {
        (Some(o), Some(l), Some(t)) => n > 0 && o.saturating_add(l.max(n as u64)) < t,
        _ => false,
    }
}

/// Hacker News comments: whether `page + 1 < nbPages`.
fn hn_more(body: &str) -> bool {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    match (v.get("page").and_then(Value::as_u64), v.get("nbPages").and_then(Value::as_u64)) {
        (Some(p), Some(n)) => p + 1 < n,
        _ => false,
    }
}

/// Page `page` (1-based) of a feed. On page 1 a query-capable feed also gets the extra source
/// queries (D11), one after another (never in parallel against one host); later pages follow the
/// first query only. Single-page feeds are exhausted after page 1.
fn fetch_feed_page(f: crate::portals::Feed, sources: &(dyn Sources + Sync), ep: &Endpoints, queries: &[String], page: u32, token: Option<&str>) -> Result<Page> {
    use crate::portals::Feed;
    let q = queries.first().map(String::as_str).unwrap_or_default();
    let extra = |mut first: Page, get: &dyn Fn(&str) -> Result<Vec<Listing>>| -> Page {
        if page == 1 {
            for x in queries.iter().skip(1) {
                if let Ok(more) = get(x) {
                    first.listings.extend(more);
                }
            }
        }
        first
    };
    Ok(match f {
        Feed::Remotive => {
            let get = |q: &str| sources.feed(f.id(), &ep.remotive(q)).and_then(|b| parse_remotive(&b));
            extra(single(get(q)?), &get)
        }
        Feed::Arbeitnow => {
            let (listings, more) = sources.feed(f.id(), &ep.arbeitnow_page(page)).and_then(|b| parse_arbeitnow_page(&b))?;
            Page { listings, more, token: None }
        }
        Feed::Himalayas => {
            let get_page = |q: &str, p: u32| -> Result<(Vec<Listing>, bool)> {
                let body = sources.feed(f.id(), &ep.himalayas(q, p))?;
                let list = crate::portals::parse_himalayas(&body)?;
                let more = himalayas_more(&body, list.len());
                Ok((list, more))
            };
            let (listings, more) = get_page(q, page)?;
            extra(Page { listings, more, token: None }, &|x: &str| get_page(x, 1).map(|(l, _)| l))
        }
        Feed::HnWhoIsHiring => {
            let story = match token {
                Some(t) => t.to_string(),
                None => {
                    let b = sources.feed(f.id(), &ep.hn_stories())?;
                    hn_hiring_story(&b).ok_or_else(|| anyhow!("no current Who is hiring? thread"))?
                }
            };
            let get_page = |q: &str, p: u32| -> Result<(Vec<Listing>, bool)> {
                let body = sources.feed(f.id(), &ep.hn_comments_page(&story, q, p))?;
                Ok((parse_hn_comments(&body, &story)?, hn_more(&body)))
            };
            let (listings, more) = get_page(q, page)?;
            let p = extra(Page { listings, more, token: None }, &|x: &str| get_page(x, 1).map(|(l, _)| l));
            Page { token: Some(story), ..p }
        }
        _ => single(crate::portals::fetch_feed(f, sources, ep, q)?),
    })
}

/// Page 1 of a feed for `queries` (the index refresh's board pass, D9): the same requests a
/// search's first page sends.
pub fn fetch_feed_listings(f: crate::portals::Feed, sources: &(dyn Sources + Sync), ep: &Endpoints, queries: &[String]) -> Result<Vec<Listing>> {
    fetch_feed_page(f, sources, ep, queries, 1, None).map(|p| p.listings)
}

/// The anywhere-remote locations that group as one place ("Worldwide", "Remote, Worldwide").
fn location_norm(l: &Listing) -> String {
    let ws = crate::matching::synonyms::words(&l.location);
    const ANY: &[&str] = &["remote", "worldwide", "anywhere", "global", "in", "the", "world", "fully", "100"];
    if (l.remote || ws.iter().any(|w| w == "remote")) && ws.iter().all(|w| ANY.contains(&w.as_str())) {
        "remote".into()
    } else {
        ws.join(" ")
    }
}

/// The cross-portal grouping key (D12): normalised company (no legal suffix), normalised title
/// (abbreviations and title synonyms) and location (anywhere-remote as "remote").
pub fn group_key(l: &Listing) -> String {
    format!("{}|{}|{}", crate::matching::synonyms::company_norm(&l.company), crate::matching::synonyms::normalise_title(&l.title), location_norm(l))
}

/// Of two copies of one role, the better primary: the longer description, then the source the
/// ranking trusts more; on a tie the earlier one.
fn better(a: &Listing, b: &Listing) -> bool {
    // job-index phase E: an aggregator's copy never wins over another copy of the role (a company
    // board's listing has the real apply link and the full description).
    let agg = |l: &Listing| crate::jobs::aggregators::Provider::parse(&l.source).is_some();
    if agg(a) != agg(b) {
        return agg(b);
    }
    let len = |l: &Listing| l.description.trim().chars().count();
    (len(a), crate::matching::features::source_quality(a)).partial_cmp(&(len(b), crate::matching::features::source_quality(b))) == Some(std::cmp::Ordering::Greater)
}

fn also_of(l: &Listing) -> AlsoOn {
    AlsoOn { source: l.source.clone(), url: l.url.clone(), id: l.id.clone() }
}

/// Fold the same role on several portals into one listing (D12): the primary keeps its place and
/// names the others in `also_on`; the others are not scored. Returns the listings left and how
/// many were folded.
pub fn group(listings: Vec<Listing>) -> (Vec<Listing>, usize) {
    let mut out: Vec<Listing> = Vec::with_capacity(listings.len());
    let mut at: HashMap<String, usize> = HashMap::new();
    let mut folded = 0;
    for mut l in listings {
        let key = group_key(&l);
        match at.get(&key) {
            Some(&i) => {
                folded += 1;
                let primary = &mut out[i];
                if better(&l, primary) {
                    let mut old = std::mem::take(primary);
                    let mut also = std::mem::take(&mut old.also_on);
                    also.insert(0, also_of(&old));
                    also.append(&mut l.also_on);
                    l.also_on = also;
                    *primary = l;
                } else {
                    let a = also_of(&l);
                    primary.also_on.push(a);
                    primary.also_on.append(&mut l.also_on);
                }
            }
            None => {
                at.insert(key, out.len());
                out.push(l);
            }
        }
    }
    (out, folded)
}

/// The listing passes the query and the request's remote and location options.
fn query_matches(l: &Listing, q: &Query, pq: &ParsedQuery) -> bool {
    if q.remote_only && !l.remote {
        return false;
    }
    if let Some(loc) = q.location.as_deref().map(str::trim).filter(|x| !x.is_empty()) {
        let loc = loc.to_lowercase();
        if !(l.location.to_lowercase().contains(&loc) || (loc == "remote" && l.remote)) {
            return false;
        }
    }
    pq.matches(l)
}

/// Score one listing against the profile with no preferences (the full pipeline on one listing;
/// sets `fit`, `matched`, `signals` and `explanation`).
pub fn score(l: &mut Listing, lex: &Lexicon, profile_text: &str) {
    let profile = ProfileSignals::new(profile_text, lex);
    let prefs = Preferences::default();
    let ctx = MatchContext { lex, profile: &profile, prefs: &prefs, watch: &[], today: today() };
    if let Some(scored) = score_listings(vec![std::mem::take(l)], &ctx).pop() {
        *l = scored;
    }
}

/// Today in days since 1970-01-01 (for recency).
fn today() -> Option<i64> {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok().map(|d| (d.as_secs() / 86_400) as i64)
}

type Fetched = (String, Result<Page>);
/// One source's fetch for a round, with its label.
type Task<'a> = (String, Box<dyn FnOnce() -> Result<Page> + Send + 'a>);

/// [`search_with`] and no preferences (nothing is filtered).
pub fn search(q: &Query, sources: &(dyn Sources + Sync), ep: &Endpoints, watch: &[Board], lex: &Lexicon, profile_text: &str) -> SearchResult {
    search_with(q, sources, ep, watch, lex, profile_text, &Preferences::default())
}

/// Query every source, de-duplicate, drop what breaks a hard filter in `prefs` (stage 1, before
/// any scoring; the removed listings and their reasons are returned too), then rank the rest.
pub fn search_with(q: &Query, sources: &(dyn Sources + Sync), ep: &Endpoints, watch: &[Board], lex: &Lexicon, profile_text: &str, prefs: &Preferences) -> SearchResult {
    search_scored(q, sources, ep, watch, lex, profile_text, prefs, &Scorer::in_use(prefs, None))
}

/// [`search_with`] with the given weights in use (the hand weights or a learned model).
#[allow(clippy::too_many_arguments)]
pub fn search_scored(q: &Query, sources: &(dyn Sources + Sync), ep: &Endpoints, watch: &[Board], lex: &Lexicon, profile_text: &str, prefs: &Preferences, scorer: &Scorer) -> SearchResult {
    search_skipping(q, sources, ep, watch, lex, profile_text, prefs, scorer, &HashSet::new())
}

/// [`search_scored`] without the sources labelled in `skip` (a saved search's sources in
/// backoff); they are listed in `skipped` and nothing is fetched from them.
#[allow(clippy::too_many_arguments)]
pub fn search_skipping(q: &Query, sources: &(dyn Sources + Sync), ep: &Endpoints, watch: &[Board], lex: &Lexicon, profile_text: &str, prefs: &Preferences, scorer: &Scorer, skip: &HashSet<String>) -> SearchResult {
    search_selected(q, sources, ep, watch, lex, profile_text, prefs, scorer, skip, &crate::portals::Selection::builtin())
}

/// [`search_skipping`] over the feeds in `sel` (the enabled catalogue portals) instead of the
/// built-in three. Pages through the sources within [`PageLimits::default`]; the returned
/// `cursor` is where "Load more" continues ([`search_more`]).
#[allow(clippy::too_many_arguments)]
pub fn search_selected(q: &Query, sources: &(dyn Sources + Sync), ep: &Endpoints, watch: &[Board], lex: &Lexicon, profile_text: &str, prefs: &Preferences, scorer: &Scorer, skip: &HashSet<String>, sel: &crate::portals::Selection) -> SearchResult {
    search_with_index(q, sources, ep, watch, lex, profile_text, prefs, scorer, skip, sel, &[])
}

/// [`search_selected`] plus `index`: stored company-board listings (job-index phase A) that join
/// the first page like a source's, query-matched, de-duplicated and ranked with the rest. A live
/// copy of the same URL wins.
#[allow(clippy::too_many_arguments)]
pub fn search_with_index(q: &Query, sources: &(dyn Sources + Sync), ep: &Endpoints, watch: &[Board], lex: &Lexicon, profile_text: &str, prefs: &Preferences, scorer: &Scorer, skip: &HashSet<String>, sel: &crate::portals::Selection, index: &[Listing]) -> SearchResult {
    let mut cursor = SearchCursor::default();
    let mut r = search_paged_with_index(q, sources, ep, watch, lex, profile_text, prefs, scorer, skip, sel, &PageLimits::default(), &mut cursor, index);
    r.cursor = cursor;
    r
}

/// "Load more" (D25): the next page of every source that isn't exhausted, de-duplicated against
/// what the search already returned, filtered and ranked; only the new listings come back.
#[allow(clippy::too_many_arguments)]
pub fn search_more(q: &Query, sources: &(dyn Sources + Sync), ep: &Endpoints, watch: &[Board], lex: &Lexicon, profile_text: &str, prefs: &Preferences, scorer: &Scorer, sel: &crate::portals::Selection, cursor: &mut SearchCursor) -> SearchResult {
    let limits = PageLimits { target: usize::MAX, max_pages: 1, budget: FIRST_SEARCH_BUDGET };
    search_paged(q, sources, ep, watch, lex, profile_text, prefs, scorer, &HashSet::new(), sel, &limits, cursor)
}

/// Run fetch tasks on a fixed pool of workers; a task that panics fails only its own source.
fn run_tasks(tasks: Vec<Task<'_>>) -> Vec<Fetched> {
    let n = tasks.len();
    let (labels, tasks): (Vec<String>, Vec<_>) = tasks.into_iter().unzip();
    let queue = std::sync::Mutex::new(tasks.into_iter().enumerate().collect::<Vec<_>>());
    let done = std::sync::Mutex::new(Vec::<(usize, Result<Page>)>::with_capacity(n));
    std::thread::scope(|scope| {
        for _ in 0..WORKERS.min(n) {
            scope.spawn(|| loop {
                let next = queue.lock().unwrap_or_else(|p| p.into_inner()).pop();
                let Some((i, task)) = next else { break };
                let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(task))
                    .unwrap_or_else(|_| Err(anyhow!("this source sent something the app couldn't read; the other sources still searched")));
                done.lock().unwrap_or_else(|p| p.into_inner()).push((i, r));
            });
        }
    });
    let mut done = done.into_inner().unwrap_or_else(|p| p.into_inner());
    done.sort_by_key(|(i, _)| *i);
    done.into_iter().map(|(i, r)| (labels[i].clone(), r)).collect()
}

/// The paging search behind [`search_selected`] and [`search_more`]: rounds of one page per
/// source (sources in parallel, one request at a time per source), until the target number of
/// listings passes the filters, every source is exhausted, the page cap is reached or the time
/// budget is spent.
#[allow(clippy::too_many_arguments)]
pub fn search_paged(
    q: &Query,
    sources: &(dyn Sources + Sync),
    ep: &Endpoints,
    watch: &[Board],
    lex: &Lexicon,
    profile_text: &str,
    prefs: &Preferences,
    scorer: &Scorer,
    skip: &HashSet<String>,
    sel: &crate::portals::Selection,
    limits: &PageLimits,
    cursor: &mut SearchCursor,
) -> SearchResult {
    search_paged_with_index(q, sources, ep, watch, lex, profile_text, prefs, scorer, skip, sel, limits, cursor, &[])
}

/// [`search_paged`] with stored company listings joining the first round ([`search_with_index`]).
#[allow(clippy::too_many_arguments)]
pub fn search_paged_with_index(
    q: &Query,
    sources: &(dyn Sources + Sync),
    ep: &Endpoints,
    watch: &[Board],
    lex: &Lexicon,
    profile_text: &str,
    prefs: &Preferences,
    scorer: &Scorer,
    skip: &HashSet<String>,
    sel: &crate::portals::Selection,
    limits: &PageLimits,
    cursor: &mut SearchCursor,
    index: &[Listing],
) -> SearchResult {
    search_core(q, sources, ep, watch, true, lex, profile_text, prefs, scorer, skip, sel, limits, cursor, index)
}

/// Sources for an index-only search: none is ever asked.
struct NoSources;

impl Sources for NoSources {
    fn get(&self, _: &str) -> Result<String> {
        Err(anyhow!("an index search asks no source"))
    }
    fn browser(&self, _: &str) -> Result<String> {
        Err(anyhow!("an index search asks no source"))
    }
}

/// An index search (job-index D8): the stored candidates (an FTS superset of the query, read by
/// [`crate::jobs::index::candidates`]) through the same query match, de-duplication, grouping,
/// filters, eligibility, facets and ranking as a live search, with the same result shape. No
/// source is asked; the watchlist only feeds the ranking. Pass the same `cursor` again for the
/// next page ("Load more" over the stored candidates).
#[allow(clippy::too_many_arguments)]
pub fn search_index(q: &Query, watch: &[Board], lex: &Lexicon, profile_text: &str, prefs: &Preferences, scorer: &Scorer, cursor: &mut SearchCursor, index: &[Listing]) -> SearchResult {
    let limits = PageLimits { target: usize::MAX, max_pages: 1, budget: FIRST_SEARCH_BUDGET };
    let ep = Endpoints::real();
    let mut r = search_core(q, &NoSources, &ep, watch, false, lex, profile_text, prefs, scorer, &HashSet::new(), &crate::portals::Selection { feeds: vec![] }, &limits, cursor, index);
    r.from_index = true;
    r.searched = vec![];
    r
}

#[allow(clippy::too_many_arguments)]
fn search_core(
    q: &Query,
    sources: &(dyn Sources + Sync),
    ep: &Endpoints,
    watch: &[Board],
    fetch_watch: bool,
    lex: &Lexicon,
    profile_text: &str,
    prefs: &Preferences,
    scorer: &Scorer,
    skip: &HashSet<String>,
    sel: &crate::portals::Selection,
    limits: &PageLimits,
    cursor: &mut SearchCursor,
    index: &[Listing],
) -> SearchResult {
    let started = std::time::Instant::now();
    let pq = match crate::matching::query::parse(&q.q) {
        Ok(p) => p,
        Err(e) => {
            return SearchResult { query: ParsedQuery { raw: q.q.trim().chars().take(200).collect(), notes: vec![e.to_string()], ..Default::default() }, ..Default::default() };
        }
    };
    // Quick filters override the saved preferences for this search (the API has validated them;
    // an invalid set is ignored here).
    let (prefs, origins) = prefs.with_quick(&q.filters).unwrap_or_else(|_| (prefs.clone(), Default::default()));
    let fctx = filter::FilterContext::new(&prefs);
    let today = today();
    let first_terms: Vec<String> = pq.groups.iter().filter_map(|g| g.any.first()).map(|t| t.text.clone()).collect();
    let budget = std::sync::atomic::AtomicUsize::new(0);
    let fresh = cursor.sources.is_empty();
    let mut out = SearchResult { query: pq.clone(), ..Default::default() };
    let mut found: Vec<Listing> = vec![];
    // URLs taken in this call; the cursor learns them only for the listings actually returned.
    let mut round_urls: HashSet<String> = HashSet::new();
    let mut vocab: Vec<Listing> = vec![];
    let mut kept_estimate = 0;
    for round in 0..limits.max_pages.max(1) {
        // The tasks of this round: page 1 of every source on a fresh search, then the next page
        // of each source that has one.
        let mut tasks: Vec<Task<'_>> = vec![];
        for &f in &sel.feeds {
            let label = f.id().to_string();
            if fresh && round == 0 && skip.contains(&label) {
                out.skipped.push(label);
                continue;
            }
            let c = cursor.sources.get(&label).cloned().unwrap_or_default();
            if (!fresh || round > 0) && (c.exhausted || c.pages >= MAX_SESSION_PAGES || !cursor.sources.contains_key(&label)) {
                continue;
            }
            let queries = pq.source_queries.clone();
            let page = c.pages + 1;
            tasks.push((label, Box::new(move || fetch_feed_page(f, sources, ep, &queries, page, c.token.as_deref()))));
        }
        if fresh && round == 0 && fetch_watch {
            for b in watch.iter().take(MAX_WATCHLIST) {
                let label = b.label();
                if skip.contains(&label) {
                    out.skipped.push(label);
                    continue;
                }
                let (ts, budget) = (&first_terms, &budget);
                tasks.push((
                    label,
                    Box::new(move || {
                        let r = match b {
                            Board::Greenhouse(n) => search_greenhouse(sources, ep, false, n, ts, budget),
                            Board::GreenhouseEu(n) => search_greenhouse(sources, ep, true, n, ts, budget),
                            Board::Lever(n) | Board::LeverEu(n) => sources.get(&ep.board(b)).and_then(|body| parse_lever_list(&body, n)),
                            Board::Ashby(n) => sources.get(&ep.board(b)).and_then(|body| parse_ashby_list(&body, n)),
                        };
                        r.map(single)
                    }),
                ));
            }
        }
        if tasks.is_empty() && (index.is_empty() || !fresh || round > 0) {
            break;
        }
        for (source, r) in run_tasks(tasks) {
            let c = cursor.sources.entry(source.clone()).or_default();
            if let Err(e) = &r {
                if let Some(rl) = e.downcast_ref::<crate::portals::RateLimited>() {
                    // Held back by the app's own rate limit: not asked, so it may be asked again.
                    if !out.waiting.iter().any(|w| w.source == source) {
                        out.waiting.push(SourceError { source, error: rl.to_string() });
                    }
                    continue;
                }
            }
            if !out.searched.contains(&source) {
                out.searched.push(source.clone());
            }
            match r {
                Ok(page) => {
                    c.pages += 1;
                    c.exhausted = !page.more;
                    if page.token.is_some() {
                        c.token = page.token;
                    }
                    *out.fetched.entry(source.clone()).or_default() += page.listings.len();
                    for l in page.listings {
                        if vocab.len() < MAX_VOCAB_LISTINGS {
                            vocab.push(Listing { title: l.title.clone(), company: l.company.clone(), tags: l.tags.clone(), description: l.description.chars().take(2_000).collect(), location: l.location.clone(), remote: l.remote, ..Default::default() });
                        }
                        let u = norm_url(&l.url);
                        if !query_matches(&l, q, &pq) || cursor.seen_urls.contains(&u) || !round_urls.insert(u) {
                            continue;
                        }
                        found.push(l);
                    }
                }
                Err(e) => {
                    // A failed page ends that source for this session.
                    c.exhausted = true;
                    out.errors.push(SourceError { source, error: format!("{e:#}").chars().take(300).collect() });
                }
            }
        }
        // The stored company listings join the first round (no request: they are already local).
        if fresh && round == 0 && !index.is_empty() {
            let mut n = 0;
            for l in index {
                let u = norm_url(&l.url);
                if !query_matches(l, q, &pq) || cursor.seen_urls.contains(&u) || !round_urls.insert(u) {
                    continue;
                }
                n += 1;
                found.push(l.clone());
            }
            if n > 0 {
                *out.fetched.entry(if fetch_watch { "company boards" } else { "index" }.into()).or_default() += n;
            }
        }
        // Enough after the filters, nothing left, or out of time: stop paging.
        let (grouped, _) = group(found.clone());
        kept_estimate = grouped
            .into_iter()
            .filter(|l| !cursor.seen_groups.contains(&group_key(l)))
            .map(|mut l| {
                enrich(&mut l, today);
                l
            })
            .filter(|l| filter::check_with(l, &prefs, &fctx).pass)
            .count();
        if kept_estimate >= limits.target || !cursor.has_more() || started.elapsed() >= limits.budget {
            break;
        }
    }
    let _ = kept_estimate;
    // Cross-portal grouping; a role already returned earlier in the session is not repeated.
    let (grouped, folded) = group(found);
    let mut pool = vec![];
    for l in grouped {
        if cursor.seen_groups.contains(&group_key(&l)) {
            out.grouped += 1;
        } else {
            pool.push(l);
        }
    }
    out.grouped += folded;
    // At most MAX_RESULTS per page; what is cut stays unseen, so a later page can bring it.
    cursor.index_more = !index.is_empty() && pool.len() > MAX_RESULTS;
    if cursor.index_more {
        // job-index D8: more stored matches than one page holds: the page takes the best ones
        // (ranked over the whole pool), not just the newest.
        for l in pool.iter_mut().filter(|l| !l.enriched) {
            enrich(l, today);
        }
        let watch_names: Vec<String> = watch.iter().map(Board::name).map(str::to_string).collect();
        let ranked = rank_origins(pool.clone(), lex, profile_text, &prefs, &origins, &watch_names, today, scorer);
        let order: HashMap<String, usize> = ranked.results.iter().map(|l| l.id.clone()).chain(ranked.filtered.iter().map(|f| f.listing.id.clone())).enumerate().map(|(i, id)| (id, i)).collect();
        pool.sort_by_key(|l| order.get(&l.id).copied().unwrap_or(usize::MAX));
    }
    pool.truncate(MAX_RESULTS);
    for l in pool.iter_mut() {
        cursor.seen_groups.insert(group_key(l));
        cursor.seen_urls.insert(norm_url(&l.url));
        for a in &l.also_on {
            cursor.seen_urls.insert(norm_url(&a.url));
        }
        if !l.enriched {
            enrich(l, today);
        }
    }
    let watch_names: Vec<String> = watch.iter().map(Board::name).map(str::to_string).collect();
    let ranked = rank_origins(pool.clone(), lex, profile_text, &prefs, &origins, &watch_names, today, scorer);
    out.pool = pool;
    out.results = ranked.results;
    out.filtered = ranked.filtered;
    out.filtered_counts = ranked.counts;
    out.active_filters = ranked.active;
    // Hidden counts accumulate across pages: the response carries the search's totals.
    for (k, n) in &out.filtered_counts {
        *cursor.counts.entry(*k).or_default() += n;
    }
    out.filtered_counts = cursor.counts.clone();
    for a in &mut out.active_filters {
        a.hidden = cursor.counts.get(&a.kind).copied().unwrap_or(0);
    }
    cursor.shown += out.results.len();
    cursor.hidden += out.filtered.len();
    out.has_more = cursor.has_more();
    out.exhausted = cursor.exhausted();
    out.totals = Totals { shown: cursor.shown, hidden: cursor.hidden };
    if out.results.is_empty() {
        out.did_you_mean = did_you_mean(&pq, q, &vocab, &out.filtered, &out.filtered_counts, &prefs, lex);
    }
    out
}

/// Re-run stages 1-3 on a stored search pool with `q`'s quick filters (D8): no portal request,
/// no model call. Eligibility and facets read during the search are reused.
#[allow(clippy::too_many_arguments)]
pub fn refilter(pool: &[Listing], q: &Query, prefs: &Preferences, lex: &Lexicon, profile_text: &str, watch: &[String], today: Option<i64>, scorer: &Scorer) -> SearchResult {
    let (prefs, origins) = prefs.with_quick(&q.filters).unwrap_or_else(|_| (prefs.clone(), Default::default()));
    let ranked = rank_origins(pool.to_vec(), lex, profile_text, &prefs, &origins, watch, today, scorer);
    let mut out = SearchResult { results: ranked.results, filtered: ranked.filtered, filtered_counts: ranked.counts, active_filters: ranked.active, pool: pool.to_vec(), ..Default::default() };
    if out.results.is_empty() {
        let pq = crate::matching::query::parse(&q.q).unwrap_or_default();
        out.did_you_mean = did_you_mean(&pq, q, &[], &out.filtered, &out.filtered_counts, &prefs, lex);
        out.query = pq;
    }
    out
}

// ---------------------------------------------------------------- did you mean (D13)

/// Damerau-Levenshtein distance (optimal string alignment), stopping early above `max`.
fn edit_distance(a: &str, b: &str, max: usize) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    if a.len().abs_diff(b.len()) > max {
        return max + 1;
    }
    let mut d = vec![vec![0usize; b.len() + 1]; a.len() + 1];
    for (i, row) in d.iter_mut().enumerate() {
        row[0] = i;
    }
    for (j, cell) in d[0].iter_mut().enumerate() {
        *cell = j;
    }
    for i in 1..=a.len() {
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            d[i][j] = (d[i - 1][j] + 1).min(d[i][j - 1] + 1).min(d[i - 1][j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                d[i][j] = d[i][j].min(d[i - 2][j - 2] + 1);
            }
        }
    }
    d[a.len()][b.len()]
}

/// The quick-filter patch that turns one filter off for a search, and its chip label.
fn drop_patch(kind: FilterKind, p: &Preferences) -> Option<(crate::matching::preferences::SearchFilters, String)> {
    use crate::matching::preferences::SearchFilters as F;
    let label = |s: &str| format!("Clear “{s}”");
    Some(match kind {
        FilterKind::Posted => (F { posted_within: Some(crate::matching::preferences::PostedWithin::Any), ..F::default() }, label(&format!("Posted: {}", p.posted_within.phrase().trim_start_matches("the ")))),
        FilterKind::Salary => (F { salary_floor: Some(None), ..F::default() }, label("Salary minimum")),
        FilterKind::SalaryMissing => (F { salary_required: Some(false), ..F::default() }, label("Only with salary")),
        FilterKind::WorkMode => (F { work_modes: Some(vec![]), ..F::default() }, label("Work mode")),
        FilterKind::EmploymentType => (F { employment_types: Some(vec![]), ..F::default() }, label("Employment type")),
        FilterKind::Seniority => (F { seniority_min: Some(None), seniority_max: Some(None), ..F::default() }, label("Seniority")),
        FilterKind::Visa => (F { visa_sponsorship: Some(false), ..F::default() }, label("Visa sponsorship")),
        FilterKind::MustHave => (F { must_have_keywords: Some(vec![]), ..F::default() }, label("Must-have keywords")),
        FilterKind::ExcludedKeyword => (F { exclude_keywords: Some(vec![]), ..F::default() }, label("Excluded keywords")),
        FilterKind::Source => (F { sources: Some(vec![]), ..F::default() }, label("Sources")),
        FilterKind::Eligibility => (F { hide_ineligible: Some(false), ..F::default() }, label("Hide listings I can't apply to")),
        _ => return None,
    })
}

/// Up to three suggestions for a search with no results (D13): a spelling correction, a
/// broader query, and clearing the filter that hid the most listings. `vocab` holds the fetched
/// listings before the query matched (for the spelling words and the broader query's count).
fn did_you_mean(pq: &ParsedQuery, q: &Query, vocab: &[Listing], filtered: &[Filtered], counts: &BTreeMap<FilterKind, usize>, prefs: &Preferences, lex: &Lexicon) -> Vec<Suggestion> {
    let mut out = vec![];
    // Spelling: words the synonym map, the lexicon and the fetched titles know.
    let mut known: HashSet<String> = HashSet::new();
    for f in crate::matching::synonyms::families() {
        for p in f.phrases.iter().chain(std::iter::once(&f.head)) {
            known.extend(crate::matching::synonyms::words(p));
        }
    }
    for t in &lex.terms {
        known.extend(crate::matching::synonyms::words(&t.canonical));
        for a in &t.aliases {
            known.extend(crate::matching::synonyms::words(&a.text));
        }
    }
    for l in vocab {
        known.extend(crate::matching::synonyms::words(&l.title));
    }
    let words: Vec<String> = pq.groups.iter().flat_map(|g| &g.any).flat_map(|t| crate::matching::synonyms::words(&t.text)).collect();
    let mut changed = false;
    let fixed: Vec<String> = words
        .iter()
        .map(|w| {
            let n = w.chars().count();
            if n < 4 || known.contains(w) {
                return w.clone();
            }
            let max = if n <= 6 { 1 } else { 2 };
            let best = known.iter().filter(|k| k.chars().count() >= 3).map(|k| (edit_distance(w, k, max), k)).filter(|(d, _)| *d <= max).min_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(b.1)));
            match best {
                Some((_, k)) => {
                    changed = true;
                    k.clone()
                }
                None => w.clone(),
            }
        })
        .collect();
    if changed {
        let text = fixed.join(" ");
        out.push(Suggestion { kind: SuggestionKind::Spelling, label: format!("Search for “{text}”"), q: Some(text), filters_patch: None, shows: None });
    }
    // Broaden: drop the quotes, an exclusion or one word; the one that matches the most wins.
    if !vocab.is_empty() {
        let count = |text: &str| -> usize {
            match crate::matching::query::parse(text) {
                Ok(p) => vocab.iter().filter(|l| query_matches(l, q, &p)).count(),
                Err(_) => 0,
            }
        };
        let quote = |t: &crate::matching::query::QueryTerm| if t.phrase { format!("\"{}\"", t.text) } else { t.text.clone() };
        let render = |groups: &[Vec<String>], excluded: &[String]| -> String {
            let mut parts: Vec<String> = groups.iter().map(|g| g.join(" OR ")).collect();
            parts.extend(excluded.iter().map(|x| if x.contains(' ') { format!("-\"{x}\"") } else { format!("-{x}") }));
            parts.join(" ")
        };
        let groups: Vec<Vec<String>> = pq.groups.iter().map(|g| g.any.iter().map(quote).collect()).collect();
        let mut candidates: Vec<String> = vec![];
        if pq.groups.iter().any(|g| g.any.iter().any(|t| t.phrase)) {
            let plain: Vec<Vec<String>> = pq.groups.iter().map(|g| g.any.iter().map(|t| t.text.clone()).collect()).collect();
            candidates.push(render(&plain, &pq.excluded));
        }
        for i in 0..pq.excluded.len() {
            let mut ex = pq.excluded.clone();
            ex.remove(i);
            candidates.push(render(&groups, &ex));
        }
        if groups.len() > 1 {
            for i in 0..groups.len() {
                if groups[i].len() == 1 {
                    let mut g = groups.clone();
                    g.remove(i);
                    candidates.push(render(&g, &pq.excluded));
                }
            }
        }
        let best = candidates.into_iter().map(|c| (count(&c), c)).filter(|(n, _)| *n > 0).max_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)));
        if let Some((n, c)) = best {
            out.push(Suggestion { kind: SuggestionKind::Broaden, label: format!("Search for “{c}”"), q: Some(c), filters_patch: None, shows: Some(n) });
        }
    }
    // The filter that hid the most listings, with exactly how many it alone hid.
    let mut kinds: Vec<(&FilterKind, &usize)> = counts.iter().collect();
    kinds.sort_by(|a, b| b.1.cmp(a.1).then(a.0.cmp(b.0)));
    if let Some((kind, (patch, label))) = kinds.into_iter().find_map(|(k, _)| drop_patch(*k, prefs).map(|p| (*k, p))) {
        let shows = filtered.iter().filter(|f| f.reasons.iter().all(|r| r.filter == kind)).count();
        out.push(Suggestion { kind: SuggestionKind::DropFilter, label, q: None, filters_patch: Some(patch), shows: Some(shows) });
    }
    out.truncate(3);
    out
}

/// Read a listing's eligibility (D1) and facets (D6). The pipeline does this once per listing
/// (`enriched`), so a re-filter reuses them.
pub fn enrich(l: &mut Listing, today: Option<i64>) {
    let e = crate::matching::eligibility::extract(&l.title, &l.location, l.remote, &l.description);
    l.eligibility = (e.confidence >= crate::matching::eligibility::Confidence::Medium).then_some(e);
    l.facets = crate::matching::facets::detect(l, today);
    l.enriched = true;
}

/// Ranked listings: the kept ones best first, and what the hard filters removed.
#[derive(Clone, Debug, Default)]
pub struct Ranked {
    pub results: Vec<Listing>,
    pub filtered: Vec<Filtered>,
    pub counts: BTreeMap<FilterKind, usize>,
    /// Every active filter with its origin and hidden count.
    pub active: Vec<crate::matching::filter::ActiveFilter>,
}

/// [`rank_with`] with no watchlist and today's date.
pub fn rank(listings: Vec<Listing>, lex: &Lexicon, profile_text: &str, prefs: &Preferences) -> Ranked {
    rank_with(listings, lex, profile_text, prefs, &[], today())
}

/// The ranking pipeline on fetched listings: stage 1 hard filters (removed listings are not
/// scored), stage 2 semantic similarity, stage 3 features and the 0-100 score with an
/// explanation, best first. `watch` holds the watched board names; `today` (days since
/// 1970-01-01) drives recency, `None` makes it neutral. Both lists are capped.
pub fn rank_with(listings: Vec<Listing>, lex: &Lexicon, profile_text: &str, prefs: &Preferences, watch: &[String], today: Option<i64>) -> Ranked {
    rank_scored(listings, lex, profile_text, prefs, watch, today, &Scorer::in_use(prefs, None))
}

/// [`rank_with`] with the given weights in use. Stage 1 runs first and is the same whatever the
/// weights: a learned model only reorders listings that passed it.
pub fn rank_scored(listings: Vec<Listing>, lex: &Lexicon, profile_text: &str, prefs: &Preferences, watch: &[String], today: Option<i64>, scorer: &Scorer) -> Ranked {
    rank_origins(listings, lex, profile_text, prefs, &crate::matching::preferences::Origins::default(), watch, today, scorer)
}

/// [`rank_scored`] with the filters' origins (quick filters merged in by
/// [`Preferences::with_quick`]). Each listing's eligibility and facets are read once.
#[allow(clippy::too_many_arguments)]
pub fn rank_origins(mut listings: Vec<Listing>, lex: &Lexicon, profile_text: &str, prefs: &Preferences, origins: &crate::matching::preferences::Origins, watch: &[String], today: Option<i64>, scorer: &Scorer) -> Ranked {
    for l in listings.iter_mut().filter(|l| !l.enriched) {
        enrich(l, today);
    }
    let split = filter::apply_with(listings, prefs, origins);
    let profile = ProfileSignals::new(profile_text, lex);
    let ctx = MatchContext { lex, profile: &profile, prefs, watch, today };
    let mut results = score_listings_with(split.kept, &ctx, scorer);
    results.truncate(MAX_RESULTS);
    let mut filtered = split.filtered;
    filtered.truncate(MAX_RESULTS);
    Ranked { results, filtered, counts: split.counts, active: split.active }
}
