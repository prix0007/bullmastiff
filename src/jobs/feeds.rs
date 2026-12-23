//! Company job boards (job-index phase A, D2): the public board APIs of Greenhouse, Lever, Ashby,
//! Workable and SmartRecruiters, read whole (one request per board; SmartRecruiters pages of 100).
//! A request names only the board: no query, no place, nothing about the user. Fetches are
//! conditional (`If-None-Match` / `If-Modified-Since`), size-capped, and paced per ATS host by a
//! [`HostGate`] (at least one second apart in the app).

use crate::fetch::{ConditionalGet, FeedReply, FeedStatus, Sources};
use crate::jobs::salary::{parse_salary_field, Salary};
use crate::jobsearch::{finish, plain, s, Endpoints, Listing};
use anyhow::{anyhow, bail, Context, Result};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The only hosts a company feed request may go to (outside the test fixture server).
pub const API_HOSTS: &[&str] = &[
    "boards-api.greenhouse.io",
    "boards-api.eu.greenhouse.io",
    "api.lever.co",
    "api.eu.lever.co",
    "api.ashbyhq.com",
    "apply.workable.com",
    "api.smartrecruiters.com",
];

/// A board with more jobs than this is cut and its list counts as incomplete (closes nothing).
pub const MAX_BOARD_JOBS: usize = 5_000;
/// SmartRecruiters pages of 100; at most this many per board and refresh.
pub const SR_PAGE: usize = 100;
pub const SR_MAX_PAGES: usize = 10;
/// Greenhouse boards with at most this many jobs are fetched with descriptions (D3).
pub const GH_CONTENT_MAX_JOBS: usize = 150;
const MB: u64 = 1024 * 1024;
const MAX_DESCRIPTION: usize = 20_000;

/// The applicant tracking systems whose public board APIs are read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Ats {
    Greenhouse,
    GreenhouseEu,
    Lever,
    LeverEu,
    Ashby,
    Workable,
    SmartRecruiters,
}

impl Ats {
    pub const ALL: [Ats; 7] = [Ats::Greenhouse, Ats::GreenhouseEu, Ats::Lever, Ats::LeverEu, Ats::Ashby, Ats::Workable, Ats::SmartRecruiters];

    /// The id stored in `companies.ats` and used in source keys ("greenhouse:acme").
    pub fn id(self) -> &'static str {
        match self {
            Ats::Greenhouse => "greenhouse",
            Ats::GreenhouseEu => "greenhouse-eu",
            Ats::Lever => "lever",
            Ats::LeverEu => "lever-eu",
            Ats::Ashby => "ashby",
            Ats::Workable => "workable",
            Ats::SmartRecruiters => "smartrecruiters",
        }
    }

    pub fn parse(s: &str) -> Option<Ats> {
        Ats::ALL.into_iter().find(|a| a.id() == s.trim().to_ascii_lowercase())
    }

    /// The name people know it by.
    pub fn label(self) -> &'static str {
        match self {
            Ats::Greenhouse => "Greenhouse",
            Ats::GreenhouseEu => "Greenhouse (EU)",
            Ats::Lever => "Lever",
            Ats::LeverEu => "Lever (EU)",
            Ats::Ashby => "Ashby",
            Ats::Workable => "Workable",
            Ats::SmartRecruiters => "SmartRecruiters",
        }
    }

    /// The API host: requests to one host go one at a time, spaced by the [`HostGate`].
    pub fn host(self) -> &'static str {
        match self {
            Ats::Greenhouse => "boards-api.greenhouse.io",
            Ats::GreenhouseEu => "boards-api.eu.greenhouse.io",
            Ats::Lever => "api.lever.co",
            Ats::LeverEu => "api.eu.lever.co",
            Ats::Ashby => "api.ashbyhq.com",
            Ats::Workable => "apply.workable.com",
            Ats::SmartRecruiters => "api.smartrecruiters.com",
        }
    }

    /// The board's page for people (Settings links to it).
    pub fn board_url(self, slug: &str) -> String {
        match self {
            Ats::Greenhouse => format!("https://job-boards.greenhouse.io/{slug}"),
            Ats::GreenhouseEu => format!("https://job-boards.eu.greenhouse.io/{slug}"),
            Ats::Lever => format!("https://jobs.lever.co/{slug}"),
            Ats::LeverEu => format!("https://jobs.eu.lever.co/{slug}"),
            Ats::Ashby => format!("https://jobs.ashbyhq.com/{slug}"),
            Ats::Workable => format!("https://apply.workable.com/{slug}/"),
            Ats::SmartRecruiters => format!("https://careers.smartrecruiters.com/{slug}"),
        }
    }

    /// Whether the API names the company (so a name can confirm a guessed board).
    pub fn names_company(self) -> bool {
        matches!(self, Ats::Greenhouse | Ats::GreenhouseEu | Ats::Workable | Ats::SmartRecruiters)
    }
}

/// One company's board.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CompanyBoard {
    pub ats: Ats,
    pub slug: String,
    /// The company's display name (listings carry it).
    pub name: String,
}

impl CompanyBoard {
    pub fn new(ats: Ats, slug: &str, name: &str) -> Self {
        CompanyBoard { ats, slug: slug.to_string(), name: name.to_string() }
    }

    /// "greenhouse:acme": the listings' `source` and the index's `source_key`.
    pub fn source_key(&self) -> String {
        format!("{}:{}", self.ats.id(), self.slug)
    }
}

/// A board's job and its id on the ATS.
#[derive(Clone, Debug, PartialEq)]
pub struct BoardJob {
    pub external_id: String,
    pub listing: Listing,
}

/// A parsed board page.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct BoardList {
    pub jobs: Vec<BoardJob>,
    /// The company name the API reports (Greenhouse, Workable, SmartRecruiters).
    pub board_name: Option<String>,
    /// Jobs on the whole board when the API says (SmartRecruiters `totalFound`).
    pub total: Option<usize>,
    /// Every job of the board is in `jobs` (closed detection may use the absent ones).
    pub complete: bool,
    /// A Greenhouse list fetched without descriptions because they were over the size cap.
    pub light: bool,
}

/// The list URL of a board: the documented public endpoint, with only the documented flags.
/// `content` asks Greenhouse for descriptions; `offset` is SmartRecruiters' page start. With a
/// test base, `{base}/{ats}-{slug}.json` (`-o{offset}` for a later SmartRecruiters page).
pub fn list_url(ep: &Endpoints, b: &CompanyBoard, content: bool, offset: usize) -> String {
    let slug = &b.slug;
    if let Some(base) = ep.base() {
        let ats = b.ats.id();
        return match (b.ats, content, offset) {
            (Ats::Greenhouse | Ats::GreenhouseEu, true, _) => format!("{base}/{ats}-{slug}.json?content=true"),
            (Ats::SmartRecruiters, _, o) if o > 0 => format!("{base}/{ats}-{slug}-o{o}.json"),
            _ => format!("{base}/{ats}-{slug}.json"),
        };
    }
    let host = b.ats.host();
    match b.ats {
        Ats::Greenhouse | Ats::GreenhouseEu => format!("https://{host}/v1/boards/{slug}/jobs{}", if content { "?content=true" } else { "" }),
        Ats::Lever | Ats::LeverEu => format!("https://{host}/v0/postings/{slug}?mode=json"),
        Ats::Ashby => format!("https://{host}/posting-api/job-board/{slug}?includeCompensation=true"),
        Ats::Workable => format!("https://{host}/api/v1/widget/accounts/{slug}?details=true"),
        Ats::SmartRecruiters => format!("https://{host}/v1/companies/{slug}/postings?limit={SR_PAGE}&offset={offset}"),
    }
}

/// The size cap of a board body: lists with descriptions can be large.
pub fn max_bytes(ats: Ats, content: bool) -> u64 {
    match ats {
        Ats::Greenhouse | Ats::GreenhouseEu if !content => 4 * MB,
        Ats::SmartRecruiters => 4 * MB,
        // Lever, Ashby and Workable lists carry every description (a big board is ~20 MB).
        Ats::Greenhouse | Ats::GreenhouseEu => 12 * MB,
        _ => 32 * MB,
    }
}

// ------------------------------------------------------------------ parsers

fn facts(parts: &[&str]) -> String {
    let p: Vec<&str> = parts.iter().map(|x| x.trim()).filter(|x| !x.is_empty()).collect();
    if p.is_empty() {
        String::new()
    } else {
        format!("{}.\n\n", p.join(" · "))
    }
}

fn join_places(places: impl IntoIterator<Item = String>) -> String {
    let mut seen: Vec<String> = vec![];
    for p in places.into_iter().map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) {
        if !seen.iter().any(|x| x.eq_ignore_ascii_case(&p)) {
            seen.push(p);
        }
    }
    let mut out = String::new();
    for p in seen {
        let next = if out.is_empty() { p } else { format!("{out} / {p}") };
        if next.chars().count() > 120 {
            break;
        }
        out = next;
    }
    out
}

fn cap(text: String) -> String {
    text.chars().take(MAX_DESCRIPTION).collect()
}

fn job(external_id: String, l: Listing) -> Option<BoardJob> {
    (!external_id.is_empty()).then_some(())?;
    finish(l).map(|listing| BoardJob { external_id, listing })
}

fn array<'a>(v: &'a Value, key: Option<&str>, what: &str) -> Result<&'a Vec<Value>> {
    let a = match key {
        Some(k) => v.get(k),
        None => Some(v),
    };
    a.and_then(Value::as_array).ok_or_else(|| anyhow!("{what} response is not a job list"))
}

/// Parse one board page (the whole board, or one SmartRecruiters page).
pub fn parse_board(b: &CompanyBoard, body: &str) -> Result<BoardList> {
    let what = b.ats.label();
    let v: Value = serde_json::from_str(body).with_context(|| format!("{what} response is not JSON"))?;
    let source = b.source_key();
    let mut out = BoardList { complete: true, ..Default::default() };
    match b.ats {
        Ats::Greenhouse | Ats::GreenhouseEu => {
            for j in array(&v, Some("jobs"), what)? {
                let id = j.get("id").and_then(Value::as_u64).map(|n| n.to_string()).unwrap_or_default();
                let location = j.get("location").map(|l| s(l, "name")).unwrap_or_default();
                let company = Some(s(j, "company_name")).filter(|c| !c.is_empty()).unwrap_or_else(|| b.name.clone());
                if out.board_name.is_none() && !s(j, "company_name").is_empty() {
                    out.board_name = Some(s(j, "company_name"));
                }
                let posted = Some(s(j, "first_published")).filter(|d| !d.is_empty()).or_else(|| Some(s(j, "updated_at")).filter(|d| !d.is_empty()));
                out.jobs.extend(job(
                    id,
                    Listing {
                        title: s(j, "title"),
                        company,
                        remote: location.to_lowercase().contains("remote"),
                        location,
                        url: s(j, "absolute_url"),
                        source: source.clone(),
                        posted,
                        description: plain(&s(j, "content")),
                        ..Default::default()
                    },
                ));
            }
        }
        Ats::Lever | Ats::LeverEu => {
            for j in array(&v, None, what)? {
                let cats = j.get("categories").cloned().unwrap_or(Value::Null);
                let all = crate::jobsearch::str_list(cats.get("allLocations"));
                let location = if all.is_empty() { s(&cats, "location") } else { join_places(all) };
                let workplace = s(j, "workplaceType");
                let mut desc = facts(&[&workplace, &s(&cats, "commitment"), &s(&cats, "team")]);
                desc += &s(j, "descriptionPlain");
                if let Some(lists) = j.get("lists").and_then(Value::as_array) {
                    for l in lists {
                        desc += &format!("\n\n{}\n{}", s(l, "text"), plain(&s(l, "content")));
                    }
                }
                let extra = s(j, "additionalPlain");
                if !extra.is_empty() {
                    desc += &format!("\n\n{extra}");
                }
                out.jobs.extend(job(
                    s(j, "id"),
                    Listing {
                        title: s(j, "text"),
                        company: b.name.clone(),
                        remote: workplace == "remote" || location.to_lowercase().contains("remote"),
                        location,
                        url: s(j, "hostedUrl"),
                        source: source.clone(),
                        posted: j.get("createdAt").and_then(Value::as_i64).and_then(|ms| crate::jobsearch::date_from_secs(ms / 1000)),
                        description: cap(desc),
                        job_type: s(&cats, "commitment"),
                        ..Default::default()
                    },
                ));
            }
        }
        Ats::Ashby => {
            for j in array(&v, Some("jobs"), what)? {
                if j.get("isListed").and_then(Value::as_bool) == Some(false) {
                    continue;
                }
                let secondary = j.get("secondaryLocations").and_then(Value::as_array).map(|a| a.iter().map(|x| s(x, "location")).collect::<Vec<_>>()).unwrap_or_default();
                let location = join_places(std::iter::once(s(j, "location")).chain(secondary));
                let workplace = s(j, "workplaceType");
                let body = Some(s(j, "descriptionPlain")).filter(|p| !p.is_empty()).unwrap_or_else(|| plain(&s(j, "descriptionHtml")));
                let employment = s(j, "employmentType");
                out.jobs.extend(job(
                    s(j, "id"),
                    Listing {
                        title: s(j, "title"),
                        company: b.name.clone(),
                        remote: j.get("isRemote").and_then(Value::as_bool).unwrap_or(false) || workplace.eq_ignore_ascii_case("remote"),
                        location,
                        url: s(j, "jobUrl"),
                        source: source.clone(),
                        posted: Some(s(j, "publishedAt")).filter(|d| !d.is_empty()),
                        description: cap(facts(&[&workplace, &employment, &s(j, "team")]) + &body),
                        salary: ashby_salary(j.get("compensation")),
                        job_type: employment,
                        ..Default::default()
                    },
                ));
            }
        }
        Ats::Workable => {
            if !v.is_object() {
                bail!("{what} response is not a job list");
            }
            out.board_name = Some(s(&v, "name")).filter(|n| !n.is_empty());
            for j in array(&v, Some("jobs"), what)? {
                let code = s(j, "shortcode");
                let place = |x: &Value| [s(x, "city"), s(x, "state"), s(x, "region"), s(x, "country")].into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join(", ");
                let mut places = vec![place(j)];
                if let Some(ls) = j.get("locations").and_then(Value::as_array) {
                    places.extend(ls.iter().filter(|l| l.get("hidden").and_then(Value::as_bool) != Some(true)).map(place));
                }
                let url = if crate::jobs::companies::slug_ok(Ats::Workable, &code) { format!("https://apply.workable.com/{}/j/{code}/", b.slug) } else { s(j, "url") };
                out.jobs.extend(job(
                    code,
                    Listing {
                        title: s(j, "title"),
                        company: out.board_name.clone().unwrap_or_else(|| b.name.clone()),
                        remote: j.get("telecommuting").and_then(Value::as_bool).unwrap_or(false),
                        location: join_places(places),
                        url,
                        source: source.clone(),
                        posted: Some(s(j, "published_on")).filter(|d| !d.is_empty()),
                        description: cap(facts(&[&s(j, "employment_type"), &s(j, "experience"), &s(j, "department")]) + &plain(&s(j, "description"))),
                        job_type: s(j, "employment_type"),
                        ..Default::default()
                    },
                ));
            }
        }
        Ats::SmartRecruiters => {
            let content = array(&v, Some("content"), what)?;
            out.total = Some(v.get("totalFound").and_then(Value::as_u64).ok_or_else(|| anyhow!("{what} response has no totalFound"))? as usize);
            for j in content {
                let company = j.get("company").cloned().unwrap_or(Value::Null);
                if out.board_name.is_none() {
                    out.board_name = Some(s(&company, "name")).filter(|n| !n.is_empty());
                }
                let ident = Some(s(&company, "identifier")).filter(|i| crate::jobs::companies::slug_ok(Ats::SmartRecruiters, i)).unwrap_or_else(|| b.slug.clone());
                let id = s(j, "id");
                let loc = j.get("location").cloned().unwrap_or(Value::Null);
                let mode = if loc.get("remote").and_then(Value::as_bool) == Some(true) {
                    "Remote"
                } else if loc.get("hybrid").and_then(Value::as_bool) == Some(true) {
                    "Hybrid"
                } else {
                    ""
                };
                let label = |k: &str| j.get(k).map(|x| s(x, "label")).unwrap_or_default();
                let location = Some(s(&loc, "fullLocation")).filter(|l| !l.is_empty()).unwrap_or_else(|| [s(&loc, "city"), s(&loc, "country").to_uppercase()].into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join(", "));
                let id_ok = !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
                out.jobs.extend(job(
                    if id_ok { id.clone() } else { String::new() },
                    Listing {
                        title: s(j, "name"),
                        company: out.board_name.clone().unwrap_or_else(|| b.name.clone()),
                        remote: mode == "Remote",
                        location,
                        url: format!("https://jobs.smartrecruiters.com/{ident}/{id}"),
                        source: source.clone(),
                        posted: Some(s(j, "releasedDate")).filter(|d| !d.is_empty()),
                        description: facts(&[mode, &label("typeOfEmployment"), &label("experienceLevel"), &label("function"), &label("industry")]).trim_end().to_string(),
                        job_type: label("typeOfEmployment"),
                        ..Default::default()
                    },
                ));
            }
        }
    }
    if out.jobs.len() > MAX_BOARD_JOBS {
        out.jobs.truncate(MAX_BOARD_JOBS);
        out.complete = false;
    }
    Ok(out)
}

/// Ashby's `compensation`: a yearly salary component, else the tier summary ("$150K – $190K").
fn ashby_salary(c: Option<&Value>) -> Option<Salary> {
    let c = c?;
    if let Some(parts) = c.get("summaryComponents").and_then(Value::as_array) {
        for p in parts {
            if s(p, "compensationType") == "Salary" && s(p, "interval") == "1 YEAR" {
                let cur = s(p, "currencyCode").to_ascii_uppercase();
                let (Some(min), Some(max)) = (p.get("minValue").and_then(Value::as_f64), p.get("maxValue").and_then(Value::as_f64)) else { continue };
                if crate::jobs::salary::CURRENCIES.contains(&cur.as_str()) && min > 0.0 && min <= max {
                    return Some(Salary { min: min as u64, max: max as u64, currency: cur });
                }
            }
        }
    }
    let summary = s(c, "compensationTierSummary");
    (!summary.is_empty()).then(|| parse_salary_field(&summary)).flatten()
}

// ------------------------------------------------------------------ fetching

/// Requests to one ATS host go one at a time, at least `gap` apart; hosts run in parallel. A
/// host that answered 429 or 503 is blocked until its `Retry-After` (D7).
pub struct HostGate {
    gap: Duration,
    next: Mutex<HashMap<String, Instant>>,
    blocked: Mutex<HashMap<String, u64>>,
}

impl HostGate {
    pub fn new(gap: Duration) -> Self {
        HostGate { gap, next: Mutex::new(HashMap::new()), blocked: Mutex::new(HashMap::new()) }
    }

    /// Wait for this host's next slot (reserved at once, so concurrent callers queue up).
    pub fn wait(&self, host: &str) {
        let at = {
            let mut next = self.next.lock().unwrap_or_else(|p| p.into_inner());
            let now = Instant::now();
            let at = next.get(host).copied().filter(|t| *t > now).unwrap_or(now);
            next.insert(host.to_string(), at + self.gap);
            at
        };
        let now = Instant::now();
        if at > now {
            std::thread::sleep(at - now);
        }
    }

    /// Hold every request to `host` back until `until_ms`.
    pub fn block(&self, host: &str, until_ms: u64) {
        let mut b = self.blocked.lock().unwrap_or_else(|p| p.into_inner());
        let e = b.entry(host.to_string()).or_insert(0);
        *e = (*e).max(until_ms);
    }

    /// When `host` may be asked again, if it is blocked at `now_ms`.
    pub fn blocked_until(&self, host: &str, now_ms: u64) -> Option<u64> {
        self.blocked.lock().unwrap_or_else(|p| p.into_inner()).get(host).copied().filter(|t| *t > now_ms)
    }
}

/// What a board's last list was: the validators to send and its size (the Greenhouse content
/// threshold, and whether a SmartRecruiters board has one page).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Validators {
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub list_size: usize,
}

/// Why a fetch failed: the message, the HTTP status when there was one, and `Retry-After`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FetchFailure {
    pub message: String,
    pub status: Option<u16>,
    pub retry_after_s: Option<u64>,
}

impl FetchFailure {
    pub fn of(e: &anyhow::Error) -> Self {
        let status = e.chain().find_map(|c| c.downcast_ref::<FeedStatus>()).cloned();
        FetchFailure {
            message: format!("{e:#}").chars().take(300).collect(),
            status: status.as_ref().map(|s| s.code),
            // A host is never left alone for more than a day, whatever it asks.
            retry_after_s: status.and_then(|s| s.retry_after_s).map(|s| s.min(86_400)),
        }
    }

    /// A 429 or 503: the whole host backs off.
    pub fn rate_limited(&self) -> bool {
        matches!(self.status, Some(429 | 503))
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum FetchOutcome {
    Fresh { list: BoardList, etag: Option<String>, last_modified: Option<String> },
    NotModified,
    Failed(FetchFailure),
}

/// A fresh list with its ETag and Last-Modified.
type FreshList = (BoardList, Option<String>, Option<String>);

/// Fetch a whole board (every SmartRecruiters page, up to [`SR_MAX_PAGES`]), waiting for the
/// host's slot before each request. Returns the outcome and how many requests were sent.
pub fn fetch_board(sources: &(dyn Sources + Sync), ep: &Endpoints, b: &CompanyBoard, prev: &Validators, gate: &HostGate) -> (FetchOutcome, u32) {
    let mut requests = 0u32;
    let mut get = |url: &str, validators: bool, max: u64| -> Result<FeedReply> {
        gate.wait(b.ats.host());
        requests += 1;
        let (etag, lm) = if validators { (prev.etag.as_deref(), prev.last_modified.as_deref()) } else { (None, None) };
        sources.feed_conditional(&ConditionalGet { url, etag, last_modified: lm, max_bytes: max })
    };
    let fresh = |reply: FeedReply| -> Result<Option<FreshList>> {
        match reply {
            FeedReply::NotModified => Ok(None),
            FeedReply::Fresh { body, etag, last_modified } => Ok(Some((parse_board(b, &body)?, etag, last_modified))),
        }
    };
    let out = match b.ats {
        Ats::Greenhouse | Ats::GreenhouseEu => {
            let content = prev.list_size <= GH_CONTENT_MAX_JOBS;
            let first = get(&list_url(ep, b, content, 0), true, max_bytes(b.ats, content));
            match first {
                // Too big with descriptions: the light list instead (one more request).
                Err(e) if content && format!("{e:#}").contains("larger than") => get(&list_url(ep, b, false, 0), false, max_bytes(b.ats, false)).and_then(fresh).map(|o| {
                    o.map(|(mut list, etag, lm)| {
                        list.light = true;
                        (list, etag, lm)
                    })
                }),
                // A list asked without descriptions is light too (its details come per job, D3).
                r => r.and_then(fresh).map(|o| {
                    o.map(|(mut list, etag, lm)| {
                        list.light = !content;
                        (list, etag, lm)
                    })
                }),
            }
        }
        Ats::SmartRecruiters => (|| {
            // Validators only for a one-page board: page 1 unchanged says nothing about page 2.
            let one_page = prev.list_size > 0 && prev.list_size <= SR_PAGE;
            let Some((mut list, etag, lm)) = fresh(get(&list_url(ep, b, false, 0), one_page, max_bytes(b.ats, false))?)? else { return Ok(None) };
            let total = list.total.unwrap_or(list.jobs.len());
            let mut offset = list.jobs.len();
            let mut pages = 1;
            while offset < total && pages < SR_MAX_PAGES {
                let Some((more, _, _)) = fresh(get(&list_url(ep, b, false, offset), false, max_bytes(b.ats, false))?)? else { bail!("SmartRecruiters page {} answered 304", pages + 1) };
                if more.jobs.is_empty() {
                    break;
                }
                offset += more.jobs.len();
                list.jobs.extend(more.jobs);
                pages += 1;
            }
            list.complete = list.complete && list.jobs.len() >= total;
            Ok(Some((list, etag, lm)))
        })(),
        _ => get(&list_url(ep, b, false, 0), true, max_bytes(b.ats, false)).and_then(fresh),
    };
    let outcome = match out {
        Ok(Some((list, etag, last_modified))) => FetchOutcome::Fresh { list, etag, last_modified },
        Ok(None) => FetchOutcome::NotModified,
        Err(e) => FetchOutcome::Failed(FetchFailure::of(&e)),
    };
    (outcome, requests)
}

// ------------------------------------------------------------------ details (phase B, D3)

/// The detail URL of one job on a list-only board (Greenhouse, SmartRecruiters). With a test base,
/// `{base}/greenhouse-{slug}-job-{id}.json` or `{base}/smartrecruiters-{slug}-posting-{id}.json`.
pub fn detail_url(ep: &Endpoints, b: &CompanyBoard, external_id: &str) -> Option<String> {
    let ok = !external_id.is_empty() && external_id.len() <= 64 && external_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if !ok {
        return None;
    }
    let slug = &b.slug;
    if let Some(base) = ep.base() {
        return match b.ats {
            Ats::Greenhouse | Ats::GreenhouseEu | Ats::SmartRecruiters => Some(format!("{base}/{}-{slug}-{}-{external_id}.json", b.ats.id(), if b.ats == Ats::SmartRecruiters { "posting" } else { "job" })),
            _ => None,
        };
    }
    let host = b.ats.host();
    match b.ats {
        Ats::Greenhouse | Ats::GreenhouseEu => Some(format!("https://{host}/v1/boards/{slug}/jobs/{external_id}")),
        Ats::SmartRecruiters => Some(format!("https://{host}/v1/companies/{slug}/postings/{external_id}")),
        _ => None,
    }
}

/// The size cap of one job's details.
pub const DETAIL_MAX_BYTES: u64 = 2 * MB;

/// A job's description from its details: Greenhouse `content`; SmartRecruiters `jobAd.sections`
/// (company, job, qualifications, additional information), after the list's facts line.
pub fn parse_detail(ats: Ats, body: &str, list_description: &str) -> Result<String> {
    let v: Value = serde_json::from_str(body).with_context(|| format!("{} details are not JSON", ats.label()))?;
    let text = match ats {
        Ats::Greenhouse | Ats::GreenhouseEu => plain(&s(&v, "content")),
        Ats::SmartRecruiters => {
            let sections = v.get("jobAd").and_then(|a| a.get("sections")).ok_or_else(|| anyhow!("SmartRecruiters details have no jobAd"))?;
            let mut parts = vec![];
            for k in ["jobDescription", "qualifications", "additionalInformation", "companyDescription"] {
                if let Some(sec) = sections.get(k) {
                    let body = plain(&s(sec, "text"));
                    if !body.trim().is_empty() {
                        let title = s(sec, "title");
                        parts.push(if title.is_empty() { body } else { format!("{title}\n{body}") });
                    }
                }
            }
            let head = list_description.trim();
            let joined = parts.join("\n\n");
            if head.is_empty() {
                joined
            } else {
                format!("{head}\n\n{joined}")
            }
        }
        _ => bail!("{} lists carry their descriptions", ats.label()),
    };
    if text.trim().is_empty() {
        bail!("the details have no description");
    }
    Ok(cap(text))
}
