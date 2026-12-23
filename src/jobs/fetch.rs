//! Fetch a job listing from a URL and extract the job description.
//!
//! Strategies, most reliable first: the Greenhouse / Lever / Ashby public APIs, schema.org
//! `JobPosting` JSON-LD embedded in the page, readable page text, then the separate auto-apply browser (Read hard pages, off by default) for
//! bot-protected pages. Every extraction is scored by `evals::extraction_quality`, and the first one
//! that clears the bar wins.

use crate::evals::Quality;
use crate::jobsearch::Endpoints;
use anyhow::{anyhow, bail, Context, Result};
use scraper::{ElementRef, Html, Node, Selector};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::Read;
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::time::Duration;
use url::Url;

pub const MAX_BYTES: u64 = 4 * 1024 * 1024;
/// Arbeitnow's API returns 300 listings a page (about 4.4 MB) and has no page-size parameter.
const ARBEITNOW_MAX_BYTES: u64 = 16 * 1024 * 1024;

/// The most a portal's feed body may be (fix-job-search-visa D4): 16 MB for Arbeitnow, 4 MB for
/// every other feed. Page fetches keep [`MAX_BYTES`].
pub fn feed_max_bytes(portal: &str) -> u64 {
    match portal {
        "arbeitnow" => ARBEITNOW_MAX_BYTES,
        _ => MAX_BYTES,
    }
}
const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_REDIRECTS: usize = 5;
const UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum Strategy {
    GreenhouseApi,
    LeverApi,
    AshbyApi,
    WorkableApi,
    #[serde(rename = "smartrecruiters-api")]
    SmartRecruitersApi,
    HimalayasApi,
    JsonLd,
    EmbeddedJson,
    #[default]
    Readable,
    Browser,
}

impl Strategy {
    pub fn as_str(self) -> &'static str {
        match self {
            Strategy::GreenhouseApi => "greenhouse-api",
            Strategy::LeverApi => "lever-api",
            Strategy::AshbyApi => "ashby-api",
            Strategy::WorkableApi => "workable-api",
            Strategy::SmartRecruitersApi => "smartrecruiters-api",
            Strategy::HimalayasApi => "himalayas-api",
            Strategy::JsonLd => "json-ld",
            Strategy::EmbeddedJson => "embedded-json",
            Strategy::Readable => "readable",
            Strategy::Browser => "browser",
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct JobPosting {
    pub title: Option<String>,
    pub company: Option<String>,
    pub text: String,
    pub url: String,
    pub strategy: Strategy,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Board {
    Greenhouse { board: String, id: String },
    Lever { company: String, id: String },
    Ashby { org: String, id: String },
    /// `apply.workable.com/{account}/j/{shortcode}` (its board is [`detect_company_board`]'s).
    Workable { account: String, id: String },
    /// `jobs.smartrecruiters.com/{company}/{id}-{title words}`.
    SmartRecruiters { company: String, id: String },
    /// `himalayas.app/companies/{company}/jobs/{job}`: read from the public search API, as the
    /// page is behind a challenge (himalayas-api-intake).
    Himalayas { company: String, job: String },
    Generic,
}

pub fn detect_board(url: &str) -> Board {
    let Ok(u) = Url::parse(url) else { return Board::Generic };
    let host = u.host_str().unwrap_or("").to_ascii_lowercase();
    let segs: Vec<&str> = u.path_segments().map(|s| s.filter(|x| !x.is_empty()).collect()).unwrap_or_default();
    match host.as_str() {
        "boards.greenhouse.io" | "job-boards.greenhouse.io" if segs.len() >= 3 && segs[1] == "jobs" => {
            Board::Greenhouse { board: segs[0].into(), id: segs[2].into() }
        }
        "jobs.lever.co" if segs.len() >= 2 => Board::Lever { company: segs[0].into(), id: segs[1].into() },
        "jobs.ashbyhq.com" if segs.len() >= 2 => Board::Ashby { org: segs[0].into(), id: segs[1].into() },
        "apply.workable.com" if segs.len() >= 3 && segs[1] == "j" && segs[0] != "j" => Board::Workable { account: segs[0].into(), id: segs[2].into() },
        "himalayas.app" | "www.himalayas.app"
            if matches!(u.scheme(), "http" | "https")
                && segs.len() == 4
                && segs[0] == "companies"
                && segs[2] == "jobs"
                && board_slug_ok(segs[1])
                && board_slug_ok(segs[3]) =>
        {
            Board::Himalayas { company: segs[1].into(), job: segs[3].into() }
        }
        "jobs.smartrecruiters.com" if segs.len() >= 2 => {
            let id: String = segs[1].chars().take_while(char::is_ascii_digit).collect();
            if id.is_empty() {
                Board::Generic
            } else {
                Board::SmartRecruiters { company: segs[0].into(), id }
            }
        }
        _ => Board::Generic,
    }
}

/// A company board name in a link: letters, digits, `-`, `_`, `.`, not starting with a dot.
fn board_slug_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 80 && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

/// The company job board (ATS id, board name) a link belongs to: a board's root page or one of its
/// postings on Greenhouse, Lever, Ashby, Workable or SmartRecruiters (job-index, one-click Add).
/// Greenhouse, Lever, Ashby and Workable board names are lowercased; a SmartRecruiters identifier
/// keeps its case. None for any other site.
pub fn detect_company_board(url: &str) -> Option<(String, String)> {
    let u = Url::parse(url.trim()).ok()?;
    if !matches!(u.scheme(), "http" | "https") {
        return None;
    }
    let host = u.host_str()?.to_ascii_lowercase();
    let segs: Vec<&str> = u.path_segments().map(|s| s.filter(|x| !x.is_empty()).collect()).unwrap_or_default();
    let first = segs.first().copied().unwrap_or_default();
    let lower = || first.to_ascii_lowercase();
    let (ats, slug) = match host.as_str() {
        "boards.greenhouse.io" | "job-boards.greenhouse.io" | "boards.eu.greenhouse.io" | "job-boards.eu.greenhouse.io" => {
            let eu = host.contains(".eu.");
            let slug = if first == "embed" {
                u.query_pairs().find(|(k, _)| k == "for").map(|(_, v)| v.to_ascii_lowercase())?
            } else {
                lower()
            };
            (if eu { "greenhouse-eu" } else { "greenhouse" }, slug)
        }
        "jobs.lever.co" => ("lever", lower()),
        "jobs.eu.lever.co" => ("lever-eu", lower()),
        "jobs.ashbyhq.com" => ("ashby", lower()),
        "apply.workable.com" if first != "j" && first != "api" => ("workable", lower()),
        "jobs.smartrecruiters.com" | "careers.smartrecruiters.com" => ("smartrecruiters", first.to_string()),
        _ => return None,
    };
    board_slug_ok(&slug).then(|| (ats.to_string(), slug))
}

// ------------------------------------------------------------------ HTML → text

const SKIP: &[&str] =
    &["script", "style", "noscript", "svg", "nav", "header", "footer", "aside", "form", "button", "iframe", "template", "select"];
const BLOCK: &[&str] = &[
    "p", "div", "section", "article", "main", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "br", "tr", "table",
    "dd", "dt", "dl", "blockquote", "pre", "hr",
];

/// Render an element's text with block breaks. Iterative (no recursion), so hostile nesting can't
/// overflow the stack.
fn collect(el: ElementRef, out: &mut String) {
    use ego_tree::iter::Edge;
    let mut skip_depth = 0usize;
    for edge in el.traverse() {
        match edge {
            Edge::Open(node) => match node.value() {
                Node::Element(e) if node.id() != el.id() => {
                    let name = e.name();
                    if skip_depth > 0 || SKIP.contains(&name) {
                        skip_depth += 1;
                        continue;
                    }
                    if BLOCK.contains(&name) {
                        out.push('\n');
                    }
                    if name == "li" {
                        out.push_str("- ");
                    }
                }
                Node::Text(t) if skip_depth == 0 => out.push_str(t),
                _ => {}
            },
            Edge::Close(node) => {
                if let Node::Element(e) = node.value() {
                    if node.id() == el.id() {
                        continue;
                    }
                    if skip_depth > 0 {
                        skip_depth -= 1;
                        continue;
                    }
                    if BLOCK.contains(&e.name()) {
                        out.push('\n');
                    }
                }
            }
        }
    }
}

/// Pages nested deeper than this are rejected before parsing (parsing cost grows with depth).
pub const MAX_NESTING: usize = 512;

/// Cheap upper-bound estimate of element nesting depth, without parsing.
pub fn nesting_depth(html: &str) -> usize {
    const VOID_OR_IMPLIED: &[&str] = &[
        "br", "img", "hr", "meta", "link", "input", "source", "area", "base", "col", "embed", "param", "track", "wbr",
        "p", "li", "dt", "dd", "tr", "td", "th", "option",
    ];
    let b = html.as_bytes();
    let (mut depth, mut max, mut i) = (0usize, 0usize, 0usize);
    while i < b.len() {
        if b[i] != b'<' {
            i += 1;
            continue;
        }
        let rest = &b[i + 1..];
        if rest.first() == Some(&b'/') {
            depth = depth.saturating_sub(1);
        } else if rest.first().is_some_and(|c| c.is_ascii_alphabetic()) {
            let name_len = rest.iter().take_while(|c| c.is_ascii_alphanumeric()).count();
            let name = String::from_utf8_lossy(&rest[..name_len]).to_ascii_lowercase();
            let end = rest.iter().position(|&c| c == b'>').unwrap_or(rest.len());
            let self_closing = end > 0 && rest[end - 1] == b'/';
            if !self_closing && !VOID_OR_IMPLIED.contains(&name.as_str()) {
                depth += 1;
                max = max.max(depth);
            }
        }
        i += 1;
    }
    max
}

/// Collapse whitespace inside lines and drop empty lines.
fn normalize(s: &str) -> String {
    s.lines()
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|l| !l.is_empty() && l != "-")
        .collect::<Vec<_>>()
        .join("\n")
}

fn fragment_text(html: &str) -> String {
    if nesting_depth(html) > MAX_NESTING {
        return String::new();
    }
    let frag = Html::parse_fragment(html);
    let mut out = String::new();
    collect(frag.root_element(), &mut out);
    normalize(&out)
}

/// HTML (possibly entity-escaped, as Greenhouse and some JSON-LD ship it) to plain text.
pub fn rich_text(s: &str) -> String {
    if s.contains("&lt;") {
        // First pass decodes entities into real markup, second pass renders it.
        let decoded: String = Html::parse_fragment(s).root_element().text().collect();
        fragment_text(&decoded)
    } else {
        fragment_text(s)
    }
}

fn sel(s: &str) -> Selector {
    Selector::parse(s).expect("static selector")
}

fn meta(doc: &Html, prop: &str) -> Option<String> {
    let s = sel(&format!(r#"meta[property="{prop}"], meta[name="{prop}"]"#));
    doc.select(&s).find_map(|m| m.value().attr("content")).map(|c| c.trim().to_string()).filter(|c| !c.is_empty())
}

fn first_text(doc: &Html, selector: &str) -> Option<String> {
    doc.select(&sel(selector))
        .map(|e| e.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "))
        .find(|t| !t.is_empty())
}

/// Readable text of a whole page: prefers <main>/<article>, drops scripts, nav, header, footer.
pub fn readable_page(html: &str) -> JobPosting {
    if nesting_depth(html) > MAX_NESTING {
        return JobPosting::default();
    }
    let doc = Html::parse_document(html);
    let title = meta(&doc, "og:title").or_else(|| first_text(&doc, "h1")).or_else(|| first_text(&doc, "title"));
    // Company: og:site_name, else the brand suffix of <title> ("Frontend Engineer | Quanta").
    let company = meta(&doc, "og:site_name").or_else(|| {
        let full = first_text(&doc, "title")?;
        let (head, brand) = full.rsplit_once(" | ").or_else(|| full.rsplit_once(" - "))?;
        let brand = brand.trim();
        (!brand.is_empty() && brand.split_whitespace().count() <= 4 && !head.trim().eq_ignore_ascii_case(brand)).then(|| brand.to_string())
    });
    let mut text = String::new();
    for candidate in ["main", "article", "[role=main]"] {
        if let Some(el) = doc.select(&sel(candidate)).next() {
            let mut t = String::new();
            collect(el, &mut t);
            let t = normalize(&t);
            if t.len() > 200 {
                text = t;
                break;
            }
        }
    }
    if text.is_empty() {
        if let Some(body) = doc.select(&sel("body")).next() {
            collect(body, &mut text);
            text = normalize(&text);
        }
    }
    JobPosting { title, company, text, url: String::new(), strategy: Strategy::Readable }
}

fn find_job_posting(v: &Value) -> Option<&Value> {
    match v {
        Value::Array(a) => a.iter().find_map(find_job_posting),
        Value::Object(o) => {
            let is_job = match o.get("@type") {
                Some(Value::String(t)) => t == "JobPosting",
                Some(Value::Array(ts)) => ts.iter().any(|t| t == "JobPosting"),
                _ => false,
            };
            if is_job {
                Some(v)
            } else {
                o.get("@graph").and_then(find_job_posting)
            }
        }
        _ => None,
    }
}

fn str_field(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// schema.org JobPosting embedded as JSON-LD, which many career sites publish for Google Jobs.
pub fn extract_jsonld(html: &str) -> Option<JobPosting> {
    if nesting_depth(html) > MAX_NESTING {
        return None;
    }
    let doc = Html::parse_document(html);
    for script in doc.select(&sel(r#"script[type="application/ld+json"]"#)) {
        let raw: String = script.text().collect();
        let Ok(v) = serde_json::from_str::<Value>(raw.trim()) else { continue };
        if let Some(job) = find_job_posting(&v) {
            let text = rich_text(&str_field(job, "description").unwrap_or_default());
            let company = match job.get("hiringOrganization") {
                Some(Value::String(s)) => Some(s.clone()),
                Some(o) => str_field(o, "name"),
                None => None,
            }
            .or_else(|| meta(&doc, "og:site_name"));
            let title = str_field(job, "title").map(|t| rich_text(&t));
            return Some(JobPosting { title, company, text, url: String::new(), strategy: Strategy::JsonLd });
        }
    }
    None
}

fn title_case(slug: &str) -> String {
    slug.split(['-', '_'])
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut c = w.chars();
            c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn parse_greenhouse(json: &str) -> Result<JobPosting> {
    let v: Value = serde_json::from_str(json).context("Greenhouse response is not JSON")?;
    let text = rich_text(&str_field(&v, "content").ok_or_else(|| anyhow!("Greenhouse job has no content"))?);
    Ok(JobPosting {
        title: str_field(&v, "title"),
        company: str_field(&v, "company_name"),
        text,
        url: str_field(&v, "absolute_url").unwrap_or_default(),
        strategy: Strategy::GreenhouseApi,
    })
}

pub fn parse_lever(json: &str, company: &str) -> Result<JobPosting> {
    let v: Value = serde_json::from_str(json).context("Lever response is not JSON")?;
    let mut text = str_field(&v, "descriptionPlain").unwrap_or_default();
    for list in v.get("lists").and_then(Value::as_array).into_iter().flatten() {
        text.push_str(&format!("\n{}\n", str_field(list, "text").unwrap_or_default()));
        text.push_str(&rich_text(&format!("<ul>{}</ul>", str_field(list, "content").unwrap_or_default())));
        text.push('\n');
    }
    if let Some(extra) = str_field(&v, "additionalPlain") {
        text.push_str(&format!("\n{extra}"));
    }
    let text = normalize(&text);
    if text.is_empty() {
        bail!("Lever job has no description");
    }
    Ok(JobPosting {
        title: str_field(&v, "text"),
        company: Some(title_case(company)),
        text,
        url: str_field(&v, "hostedUrl").unwrap_or_default(),
        strategy: Strategy::LeverApi,
    })
}

pub fn parse_ashby(json: &str, org: &str, id: &str) -> Result<JobPosting> {
    let v: Value = serde_json::from_str(json).context("Ashby response is not JSON")?;
    let job = v
        .get("jobs")
        .and_then(Value::as_array)
        .and_then(|jobs| jobs.iter().find(|j| j.get("id").and_then(Value::as_str) == Some(id)))
        .ok_or_else(|| anyhow!("job {id} not found on the {org} Ashby board"))?;
    let text = str_field(job, "descriptionPlain")
        .map(|t| normalize(&t))
        .or_else(|| str_field(job, "descriptionHtml").map(|h| rich_text(&h)))
        .ok_or_else(|| anyhow!("Ashby job has no description"))?;
    Ok(JobPosting {
        title: str_field(job, "title"),
        company: Some(title_case(org)),
        text,
        url: str_field(job, "jobUrl").unwrap_or_default(),
        strategy: Strategy::AshbyApi,
    })
}

/// One trimmed, non-empty string field.
fn nonempty(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// "Lisbon, Portugal · Spain · Remote · Full-time · Engineering": a Workable posting's facts on one line.
fn workable_facts(v: &Value) -> String {
    let place = |l: &Value| {
        let mut parts: Vec<String> = vec![];
        for k in ["city", "region", "country"] {
            if let Some(x) = nonempty(l, k) {
                if !parts.contains(&x) {
                    parts.push(x);
                }
            }
        }
        parts.join(", ")
    };
    let mut places: Vec<String> = v
        .get("locations")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|l| l.get("hidden").and_then(Value::as_bool) != Some(true))
        .map(place)
        .filter(|p| !p.is_empty())
        .collect();
    if places.is_empty() {
        places.extend(v.get("location").map(place).filter(|p| !p.is_empty()));
    }
    places.dedup();
    let mut facts = places;
    let workplace = match nonempty(v, "workplace").as_deref() {
        Some("remote") => Some("Remote".to_string()),
        Some("hybrid") => Some("Hybrid".to_string()),
        Some("on_site") | Some("onsite") => Some("On site".to_string()),
        Some(other) => Some(title_case(other)),
        None => (v.get("remote").and_then(Value::as_bool) == Some(true)).then(|| "Remote".to_string()),
    };
    facts.extend(workplace);
    facts.extend(nonempty(v, "type").map(|t| match t.as_str() {
        "full" => "Full-time".to_string(),
        "part" => "Part-time".to_string(),
        "contract" => "Contract".to_string(),
        "temporary" => "Temporary".to_string(),
        "internship" => "Internship".to_string(),
        other => title_case(other),
    }));
    let dept = match v.get("department") {
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).map(str::trim).filter(|d| !d.is_empty()).collect::<Vec<_>>().join(", "),
        Some(Value::String(d)) => d.trim().to_string(),
        _ => String::new(),
    };
    if !dept.is_empty() {
        facts.push(dept);
    }
    clean_line(&facts.join(" · "))
}

/// A posting from the Workable API (`/api/v2/accounts/{account}/jobs/{shortcode}`): one facts line,
/// then the description, requirements and benefits as text. The company is the account's `name`
/// (`/api/v1/accounts/{account}`, when that call answered), else the account slug humanised.
pub fn parse_workable(json: &str, account: Option<&str>, slug: &str) -> Result<JobPosting> {
    let v: Value = serde_json::from_str(json).context("Workable response is not JSON")?;
    let mut sections = vec![];
    if let Some(d) = nonempty(&v, "description") {
        sections.push(rich_text(&d));
    }
    for (key, heading) in [("requirements", "Requirements"), ("benefits", "Benefits")] {
        if let Some(h) = nonempty(&v, key) {
            let body = rich_text(&h);
            if !body.is_empty() {
                sections.push(format!("{heading}\n{body}"));
            }
        }
    }
    sections.retain(|s| !s.trim().is_empty());
    if sections.is_empty() {
        bail!("Workable job has no description");
    }
    let facts = workable_facts(&v);
    let text = normalize(&format!("{facts}\n{}", sections.join("\n\n")));
    let company = account.and_then(workable_account_name).unwrap_or_else(|| title_case(slug));
    let url = nonempty(&v, "shortcode").map(|c| format!("https://apply.workable.com/{slug}/j/{c}/")).unwrap_or_default();
    Ok(JobPosting { title: nonempty(&v, "title").map(|t| clean_line(&t)), company: Some(company), text, url, strategy: Strategy::WorkableApi })
}

/// The company name in a Workable account answer (`/api/v1/accounts/{account}`).
fn workable_account_name(json: &str) -> Option<String> {
    serde_json::from_str::<Value>(json).ok().and_then(|a| nonempty(&a, "name")).map(|n| clean_line(&n)).filter(|n| !n.is_empty())
}

/// A posting from the SmartRecruiters API (`/v1/companies/{company}/postings/{id}`): the job ad's
/// sections, the job first and the company description last.
pub fn parse_smartrecruiters(json: &str, company: &str) -> Result<JobPosting> {
    let v: Value = serde_json::from_str(json).context("SmartRecruiters response is not JSON")?;
    let sections = v.get("jobAd").and_then(|a| a.get("sections"));
    let mut parts = vec![];
    for (key, heading) in [
        ("jobDescription", "Job Description"),
        ("qualifications", "Qualifications"),
        ("additionalInformation", "Additional Information"),
        ("companyDescription", "Company Description"),
    ] {
        let Some(sec) = sections.and_then(|s| s.get(key)) else { continue };
        let body = nonempty(sec, "text").map(|t| rich_text(&t)).unwrap_or_default();
        if !body.is_empty() {
            parts.push(format!("{}\n{body}", nonempty(sec, "title").unwrap_or_else(|| heading.to_string())));
        }
    }
    if parts.is_empty() {
        bail!("SmartRecruiters job has no description");
    }
    let name = v.get("company").and_then(|c| nonempty(c, "name")).map(|n| clean_line(&n)).unwrap_or_else(|| title_case(company));
    Ok(JobPosting {
        title: nonempty(&v, "name").map(|t| clean_line(&t)),
        company: Some(name),
        text: normalize(&parts.join("\n\n")),
        url: nonempty(&v, "postingUrl").unwrap_or_default(),
        strategy: Strategy::SmartRecruitersApi,
    })
}

/// The Himalayas search words for a job link: the company slug's words, then the job slug's,
/// then both (at most 3, no repeats).
pub fn himalayas_queries(company: &str, job: &str) -> Vec<String> {
    let words = |s: &str| s.split(['-', '_', '.']).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    let (c, j) = (words(company), words(job));
    let both = if c.is_empty() || j.is_empty() || c == j { String::new() } else { format!("{c} {j}") };
    let mut out: Vec<String> = vec![];
    for q in [c, j, both] {
        if !q.is_empty() && !out.contains(&q) {
            out.push(q);
        }
    }
    out
}

/// True when `link` is a Himalayas URL whose path is exactly `want` (a trailing slash aside).
fn himalayas_link_is(link: &str, want: &str) -> bool {
    Url::parse(link.trim()).is_ok_and(|u| {
        matches!(u.scheme(), "http" | "https")
            && matches!(u.host_str(), Some("himalayas.app" | "www.himalayas.app"))
            && u.path().trim_end_matches('/') == want
    })
}

/// The job at `/companies/{company}/jobs/{job}` in a Himalayas search answer, chosen only by its
/// `applicationLink` or `guid` path (never by a similar title): one facts line (location
/// restrictions, else Worldwide; seniority; employment type), then the description as text.
pub fn parse_himalayas_job(json: &str, company: &str, job: &str) -> Result<JobPosting> {
    let v: Value = serde_json::from_str(json).context("Himalayas response is not JSON")?;
    let jobs = v.get("jobs").and_then(Value::as_array).ok_or_else(|| anyhow!("Himalayas response has no jobs"))?;
    let want = format!("/companies/{company}/jobs/{job}");
    let j = jobs
        .iter()
        .find(|j| ["applicationLink", "guid"].iter().any(|k| nonempty(j, k).is_some_and(|l| himalayas_link_is(&l, &want))))
        .ok_or_else(|| anyhow!("no job with this exact link in the Himalayas search results"))?;
    let text = nonempty(j, "description").map(|d| rich_text(&d)).filter(|t| !t.trim().is_empty());
    let text = text.ok_or_else(|| anyhow!("Himalayas job has no description"))?;
    let names = |k: &str| -> Vec<String> {
        match j.get(k) {
            Some(Value::Array(a)) => a
                .iter()
                .filter_map(|x| x.as_str().map(str::to_string).or_else(|| x.get("name").and_then(Value::as_str).map(str::to_string)))
                .map(|x| clean_line(&x))
                .filter(|x| !x.is_empty())
                .take(10)
                .collect(),
            Some(Value::String(x)) if !x.trim().is_empty() => vec![clean_line(x)],
            _ => vec![],
        }
    };
    let places = names("locationRestrictions");
    let mut facts = vec![if places.is_empty() { "Worldwide".to_string() } else { places.join(", ") }];
    facts.extend(names("seniority"));
    facts.extend(nonempty(j, "employmentType").map(|t| clean_line(&t)));
    let company_name = nonempty(j, "companyName").map(|n| clean_line(&n)).filter(|n| !n.is_empty()).unwrap_or_else(|| title_case(company));
    Ok(JobPosting {
        title: nonempty(j, "title").map(|t| clean_line(&t)),
        company: Some(company_name),
        text: normalize(&format!("{}\n{text}", clean_line(&facts.join(" · ")))),
        url: nonempty(j, "guid").unwrap_or_default(),
        strategy: Strategy::HimalayasApi,
    })
}

/// Search the Himalayas API ([`himalayas_queries`], first exact match wins) through the feed
/// fetcher job search uses: the app's feed User-Agent, the public-address checks, the size cap.
fn himalayas_lookup(sources: &dyn Sources, ep: &Endpoints, company: &str, job: &str, log: &mut dyn FnMut(String)) -> Result<JobPosting> {
    let mut last = anyhow!("the link has no search words");
    for q in himalayas_queries(company, job) {
        match sources.feed("himalayas", &ep.himalayas(&q, 1)).and_then(|body| parse_himalayas_job(&body, company, job)) {
            Ok(p) => return Ok(p),
            Err(e) => {
                log(format!("  Himalayas search \"{q}\": {e}"));
                last = e;
            }
        }
    }
    Err(last)
}

/// "Nova Labs Senior Frontend Engineer" from a title and company, de-duplicating "Title | Company" forms.
/// Collapse all whitespace (including newlines/tabs) and drop other control characters.
fn clean_line(s: &str) -> String {
    s.chars().filter(|c| !c.is_control() || c.is_whitespace()).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")
}

/// "jobs.fabrikam.example" -> "Fabrikam". None for job-board platforms that host many companies.
fn brand_from_url(url: &str) -> Option<String> {
    const PLATFORMS: &[&str] = &[
        "greenhouse", "lever", "ashbyhq", "workable", "myworkdayjobs", "workday", "smartrecruiters", "icims", "bamboohr",
        "recruitee", "jobvite", "breezy", "teamtailor", "personio", "linkedin", "indeed", "wellfound", "notion", "builtin",
        "glassdoor", "ziprecruiter", "monster", "dice", "simplyhired", "remotive", "arbeitnow", "weworkremotely",
        "ycombinator", "otta", "welcometothejungle", "angel", "hired", "remoteok", "jobstreet", "naukri", "seek",
    ];
    const SECOND_LEVEL: &[&str] = &["co", "com", "org", "net", "ac", "gov", "edu", "ltd", "plc"];
    const PREFIXES: &[&str] = &["www", "jobs", "careers", "career", "boards", "job-boards", "apply", "work", "join"];
    let parsed = Url::parse(url).ok()?;
    if !matches!(parsed.host(), Some(url::Host::Domain(_))) {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() < 2 {
        return None;
    }
    // Drop the public suffix (one label, or two for things like co.uk), then generic prefixes.
    let two_part_suffix = labels.len() >= 3 && SECOND_LEVEL.contains(&labels[labels.len() - 2]) && labels[labels.len() - 1].len() == 2;
    let end = labels.len() - if two_part_suffix { 2 } else { 1 };
    let name = labels[..end].iter().rev().find(|l| !PREFIXES.contains(l))?;
    if name.len() < 3 || PLATFORMS.contains(name) {
        return None;
    }
    let mut c = name.chars();
    Some(c.next()?.to_uppercase().chain(c).collect())
}

pub fn job_name(p: &JobPosting) -> String {
    let raw = clean_line(&p.title.clone().unwrap_or_else(|| "Job".into()));
    let mut parts: Vec<String> = raw
        .split([' ', '\u{a0}'])
        .collect::<Vec<_>>()
        .join(" ")
        .split(" | ")
        .flat_map(|s| s.split(" - ").map(str::to_string).collect::<Vec<_>>())
        .flat_map(|s| s.split(" — ").map(str::to_string).collect::<Vec<_>>())
        .flat_map(|s| s.split(" – ").map(str::to_string).collect::<Vec<_>>())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    // "Tagline | Brand" site names: the brand is the segment with the fewest words (ties: the last one).
    let mut company = p.company.as_deref().map(clean_line).filter(|c| !c.is_empty()).map(|c| {
        let segs: Vec<&str> = c.split(['|', '\u{2014}', '\u{2013}']).flat_map(|x| x.split(" - ")).map(str::trim).filter(|x| !x.is_empty()).collect();
        segs.iter().rev().min_by_key(|x| x.split_whitespace().count()).map(|x| x.to_string()).unwrap_or(c)
    });
    if company.is_none() && parts.len() <= 1 {
        company = brand_from_url(&p.url);
    }
    if let Some(c) = &company {
        if parts.len() > 1 {
            parts.retain(|x| !x.eq_ignore_ascii_case(c));
        }
    } else if parts.len() > 1 {
        company = parts.pop();
    }
    let title = parts.first().cloned().unwrap_or(raw);
    let name = match company {
        Some(c) if !title.to_lowercase().starts_with(&c.to_lowercase()) => format!("{c} {title}"),
        _ => title,
    };
    name.chars().take(120).collect::<String>().trim().to_string()
}

// ------------------------------------------------------------------ SSRF guard

pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            !(v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                || o[0] == 0
                || (o[0] == 100 && (64..128).contains(&o[1])) // CGNAT
                || (o[0] == 192 && o[1] == 0 && o[2] == 0)
                || (o[0] == 198 && (18..20).contains(&o[1])) // benchmarking
                || o[0] >= 240)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public_ip(IpAddr::V4(v4));
            }
            let s = v6.segments();
            // Only global unicast (2000::/3). This excludes ::/8 (incl. IPv4-compatible),
            // 64:ff9b::/96 NAT64, fc00::/7, fe80::/10, fec0::/10, 100::/64 and multicast.
            if (s[0] & 0xe000) != 0x2000 {
                return false;
            }
            if s[0] == 0x2002 {
                // 6to4 embeds an IPv4 address: judge that.
                let v4 = std::net::Ipv4Addr::new((s[1] >> 8) as u8, s[1] as u8, (s[2] >> 8) as u8, s[2] as u8);
                return is_public_ip(IpAddr::V4(v4));
            }
            !((s[0] == 0x2001 && s[1] == 0x0db8) // documentation
                || (s[0] == 0x2001 && s[1] == 0x0000)) // Teredo (obfuscated IPv4)
        }
    }
}

/// Allow only http(s) URLs whose host resolves exclusively to public addresses.
pub fn validate_url(raw: &str, allow_private: bool) -> Result<Url> {
    let u = Url::parse(raw.trim()).map_err(|_| anyhow!("not a valid URL"))?;
    if !matches!(u.scheme(), "http" | "https") {
        bail!("only http(s) links are supported");
    }
    let host = u.host_str().ok_or_else(|| anyhow!("URL has no host"))?.to_string();
    if allow_private {
        return Ok(u);
    }
    let port = u.port_or_known_default().unwrap_or(443);
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    let addrs: Vec<SocketAddr> = match bare.parse::<IpAddr>() {
        Ok(ip) => vec![SocketAddr::new(ip, port)],
        Err(_) => (bare, port).to_socket_addrs().map_err(|e| anyhow!("cannot resolve {host}: {e}"))?.collect(),
    };
    if addrs.is_empty() || !addrs.iter().all(|a| is_public_ip(a.ip())) {
        bail!("refusing to fetch {host}: it points at a private or local network address");
    }
    Ok(u)
}

/// A redirect the direct fetch refused because its target is not a public http(s) address.
/// The browser fallback is never tried after one: the browser follows redirects itself, before its
/// final URL can be checked.
#[derive(Debug)]
pub struct BlockedRedirect {
    pub target: String,
    pub reason: String,
}

impl std::fmt::Display for BlockedRedirect {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "the link redirects to a private or non-public address ({}): {}", self.target, self.reason)
    }
}

impl std::error::Error for BlockedRedirect {}

/// Where a redirect from `current` to `location` leads, validated like the original link. A
/// target that is not a public http(s) address is a [`BlockedRedirect`].
pub fn redirect_target(current: &Url, location: &str, allow_private: bool) -> Result<Url> {
    let blocked = |target: &str, reason: String| anyhow::Error::new(BlockedRedirect { target: target.chars().take(200).collect(), reason });
    let next = current.join(location).map_err(|e| blocked(location, e.to_string()))?;
    validate_url(next.as_str(), allow_private).map_err(|e| blocked(next.as_str(), e.to_string()))
}

// ------------------------------------------------------------------ sources

/// A conditional GET of a company job board (job-index D2): the stored validators go out as
/// `If-None-Match` / `If-Modified-Since`; a body larger than `max_bytes` is an error.
#[derive(Clone, Copy, Debug)]
pub struct ConditionalGet<'a> {
    pub url: &'a str,
    pub etag: Option<&'a str>,
    pub last_modified: Option<&'a str>,
    pub max_bytes: u64,
}

/// A board's answer: a fresh body with its validators, or 304 Not Modified.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FeedReply {
    Fresh { body: String, etag: Option<String>, last_modified: Option<String> },
    NotModified,
}

/// An HTTP error status from a company board, with `Retry-After` (seconds) when sent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FeedStatus {
    pub code: u16,
    pub retry_after_s: Option<u64>,
}

impl std::fmt::Display for FeedStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "HTTP {}", self.code)?;
        if let Some(s) = self.retry_after_s {
            write!(f, " (retry after {s} s)")?;
        }
        Ok(())
    }
}

impl std::error::Error for FeedStatus {}

/// Where page bodies come from. The real implementation does HTTP and, when Read hard pages is on,
/// reads the page in the separate auto-apply browser (never the user's own); tests fake it.
pub trait Sources {
    fn get(&self, url: &str) -> Result<String>;
    /// One rendered snapshot of the page from a real browser.
    fn browser(&self, url: &str) -> Result<String>;
    /// Open the page in a browser tab that stays open for repeated snapshots (wait-for-jd-content).
    /// The default wraps [`Sources::browser`]: one snapshot, no waiting.
    fn open_tab(&self, url: &str) -> Result<Box<dyn BrowserTab + '_>> {
        Ok(Box::new(OneShotTab(self.browser(url)?)))
    }
    /// A job portal's public API or RSS feed (`portal` is its catalogue id). The real
    /// implementation sends the app's generic feed User-Agent; [`crate::portals::Polite`] adds
    /// a cache and rate limits.
    fn feed(&self, portal: &str, url: &str) -> Result<String> {
        let _ = portal;
        self.get(url)
    }
    /// A company job board's list (job-index): conditional, size-capped, never cached. The real
    /// implementation fetches only the ATS board APIs, with the feed User-Agent, no cookies, no
    /// referrer and no redirects. The default (test fakes) is a plain [`Sources::feed`].
    fn feed_conditional(&self, req: &ConditionalGet<'_>) -> Result<FeedReply> {
        self.feed("company-board", req.url).map(|body| FeedReply::Fresh { body, etag: None, last_modified: None })
    }
    /// A job aggregator's official API (job-index phase E): a GET, or a POST of a JSON body. The
    /// real implementation reaches only the aggregator API hosts, with the feed User-Agent, no
    /// cookies, no redirects, and errors that never repeat the URL (it may carry the user's key).
    /// The default (test fakes) refuses.
    fn aggregator(&self, req: &AggregatorRequest<'_>) -> Result<String> {
        let _ = req;
        bail!("job aggregators are not available here")
    }
}

/// A browser tab kept open while a client-rendered page fetches and draws its content.
pub trait BrowserTab {
    /// The page as rendered now (the DOM, not the network response), size-capped, with its final
    /// URL checked.
    fn snapshot(&mut self) -> Result<String>;
    /// Close the tab. Safe to call more than once.
    fn close(&mut self);
    /// False when a later snapshot cannot differ from the first (a one-shot capture).
    fn live(&self) -> bool {
        true
    }
}

/// [`Sources::open_tab`]'s default: the single snapshot [`Sources::browser`] took.
struct OneShotTab(String);

impl BrowserTab for OneShotTab {
    fn snapshot(&mut self) -> Result<String> {
        Ok(self.0.clone())
    }
    fn close(&mut self) {}
    fn live(&self) -> bool {
        false
    }
}

/// Closes the tab however the wait ends: a result, an error, or a panic.
struct CloseOnDrop<'a>(Box<dyn BrowserTab + 'a>);

impl Drop for CloseOnDrop<'_> {
    fn drop(&mut self) {
        self.0.close();
    }
}

/// Time for the content wait; tests use a fake one.
pub trait Clock {
    /// Time since some fixed start.
    fn now(&self) -> Duration;
    fn sleep(&self, d: Duration);
}

pub struct SystemClock(std::time::Instant);

impl Default for SystemClock {
    fn default() -> Self {
        SystemClock(std::time::Instant::now())
    }
}

impl Clock for SystemClock {
    fn now(&self) -> Duration {
        self.0.elapsed()
    }
    fn sleep(&self, d: Duration) {
        std::thread::sleep(d)
    }
}

/// How long the browser fallback waits for a client-rendered job description.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WaitPolicy {
    /// Total time for snapshots after the page's load event.
    pub budget: Duration,
    /// The first wait between snapshots; each next one is ×1.5, up to `max_delay`.
    pub first_delay: Duration,
    pub max_delay: Duration,
    /// Stop once this many snapshots in a row have the same (weak) text...
    pub stable_snapshots: usize,
    /// ...and at least this long has passed (a loading skeleton can sit still for a few seconds).
    pub min_wait: Duration,
}

const DEFAULT_WAIT_SECS: u64 = 30;
const MAX_WAIT_SECS: u64 = 120;

impl Default for WaitPolicy {
    fn default() -> Self {
        WaitPolicy {
            budget: Duration::from_secs(DEFAULT_WAIT_SECS),
            first_delay: Duration::from_millis(1500),
            max_delay: Duration::from_secs(3),
            stable_snapshots: 3,
            min_wait: Duration::from_secs(10),
        }
    }
}

impl WaitPolicy {
    /// The default policy with a budget in whole seconds (0-120; unset or unreadable: 30).
    pub fn with_budget_secs(secs: Option<&str>) -> Self {
        let secs = secs.and_then(|s| s.trim().parse::<u64>().ok()).unwrap_or(DEFAULT_WAIT_SECS).min(MAX_WAIT_SECS);
        WaitPolicy { budget: Duration::from_secs(secs), ..WaitPolicy::default() }
    }

    /// `RESUME_JD_WAIT_SECS`.
    pub fn from_env() -> Self {
        Self::with_budget_secs(std::env::var("RESUME_JD_WAIT_SECS").ok().as_deref())
    }
}

/// Words a bot check or captcha page uses (compared lowercase).
const BOT_CHECK_MARKERS: &[&str] = &[
    "just a moment",
    "verify you are human",
    "verify you are a human",
    "verifying you are human",
    "checking your browser",
    "attention required",
    "are you a robot",
    "are you a human",
    "complete the captcha",
    "solve the captcha",
    "captcha challenge",
    "press & hold",
    "press and hold",
    "human verification",
];

/// Whether a page is a bot check (Cloudflare's "Just a moment", "Verify you are human", a
/// captcha): by its title or heading, or by a short page that names one. Never solved or bypassed.
pub fn is_bot_check(html: &str) -> bool {
    if nesting_depth(html) > MAX_NESTING {
        return false;
    }
    let doc = Html::parse_document(html);
    let hit = |s: &str| {
        let s = s.to_lowercase();
        BOT_CHECK_MARKERS.iter().any(|m| s.contains(m))
    };
    if first_text(&doc, "title").is_some_and(|t| hit(&t)) || first_text(&doc, "h1").is_some_and(|t| hit(&t)) {
        return true;
    }
    let text = body_text(&doc);
    text.chars().count() < 1500 && hit(&text)
}

/// The visible text of a page's body (scripts, styles and noscript left out).
fn body_text(doc: &Html) -> String {
    let mut out = String::new();
    if let Some(body) = doc.select(&sel("body")).next() {
        collect(body, &mut out);
    }
    normalize(&out)
}

/// Whether a directly fetched page is an app shell that draws its content with JavaScript: an
/// empty mount point (`#root`, `#app`, `#__next`, ...) or an "enable JavaScript" notice with little
/// text, or almost no text next to a script bundle.
pub fn looks_like_app_shell(html: &str) -> bool {
    if nesting_depth(html) > MAX_NESTING {
        return false;
    }
    let doc = Html::parse_document(html);
    let text_len = body_text(&doc).chars().count();
    if text_len >= 1500 {
        return false;
    }
    let empty_mount = doc
        .select(&sel("#root, #app, #__next, #___gatsby, #__nuxt, [data-reactroot], app-root"))
        .any(|e| e.text().collect::<String>().trim().len() < 200);
    let js_notice = doc
        .select(&sel("noscript"))
        .any(|n| n.text().collect::<String>().to_lowercase().contains("javascript"));
    let bundle = doc.select(&sel("script[src]")).next().is_some();
    ((empty_mount || js_notice) && text_len < 1000) || (bundle && text_len < 300)
}

/// Scores an extraction (logging the eval) and returns it when it passes the bar.
type Judge<'a> = dyn FnMut(JobPosting, &mut dyn FnMut(String)) -> Option<JobPosting> + 'a;

/// What the content wait ended with.
enum WaitOutcome {
    Found(JobPosting),
    /// Still a bot check when the budget ran out.
    HumanCheck,
    NotFound,
}

/// Snapshot the tab, extract and judge, and repeat with a backoff until an extraction passes, the
/// text stops changing (`stable_snapshots` in a row), or the budget runs out. A bot-check page is
/// waited on for the whole budget, never cut short and never bypassed.
fn wait_for_content(
    tab: &mut dyn BrowserTab,
    policy: &WaitPolicy,
    clock: &dyn Clock,
    judge: &mut Judge<'_>,
    log: &mut dyn FnMut(String),
) -> Result<WaitOutcome> {
    use std::hash::{Hash, Hasher};
    let start = clock.now();
    let mut delay = policy.first_delay;
    let mut last: Option<u64> = None;
    let mut same = 0usize;
    loop {
        let html = tab.snapshot()?;
        let bot = is_bot_check(&html);
        let mut p = extract_jsonld(&html).or_else(|| extract_embedded(&html)).unwrap_or_else(|| readable_page(&html));
        p.strategy = Strategy::Browser;
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (&p.title, &p.text).hash(&mut h);
        let sig = h.finish();
        // Judged even when it looks like a check: a real posting that mentions one still counts.
        if let Some(p) = judge(p, log) {
            return Ok(WaitOutcome::Found(p));
        }
        same = if last == Some(sig) { same + 1 } else { 1 };
        last = Some(sig);
        let give_up = if bot { WaitOutcome::HumanCheck } else { WaitOutcome::NotFound };
        if !tab.live() {
            return Ok(give_up);
        }
        let elapsed = clock.now().saturating_sub(start);
        if !bot && same >= policy.stable_snapshots && elapsed >= policy.min_wait {
            log("  The page stopped changing without a job description.".into());
            return Ok(WaitOutcome::NotFound);
        }
        if elapsed + delay > policy.budget {
            log(format!("  Gave up waiting after {} s.", elapsed.as_secs()));
            return Ok(give_up);
        }
        let secs = elapsed.as_secs().max(1);
        log(if bot {
            format!("Waiting for the site's human check to clear… ({secs} s)")
        } else {
            format!("Waiting for the page to finish loading… ({secs} s)")
        });
        clock.sleep(delay);
        delay = (delay * 3 / 2).min(policy.max_delay);
    }
}

/// One aggregator API request (job-index phase E). Its Debug form hides the URL and body (they
/// carry the user's key).
#[derive(Clone, Copy)]
pub struct AggregatorRequest<'a> {
    pub url: &'a str,
    /// A JSON body to POST (Jooble); None for a GET (Adzuna).
    pub json_body: Option<&'a str>,
    pub max_bytes: u64,
}

impl std::fmt::Debug for AggregatorRequest<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let host = Url::parse(self.url).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
        f.debug_struct("AggregatorRequest").field("host", &host).field("post", &self.json_body.is_some()).field("max_bytes", &self.max_bytes).finish()
    }
}

/// The only hosts an aggregator request may go to (outside the test fixture server).
pub const AGGREGATOR_HOSTS: &[&str] = &["api.adzuna.com", "jooble.org"];

#[derive(Clone, Copy, Debug, Default)]
pub struct HttpSources {
    /// Test-only: allow loopback/private targets (set RESUME_ALLOW_PRIVATE_FETCH=1).
    pub allow_private: bool,
    /// Read hard pages (desktop-security-hardening D5): the last-resort fetcher is the separate
    /// auto-apply browser. Off by default.
    pub use_browser: bool,
}

/// The browser fallback was not tried because Read hard pages is off.
#[derive(Debug)]
pub struct BrowserFallbackOff;

impl std::fmt::Display for BrowserFallbackOff {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Read hard pages is off")
    }
}

impl std::error::Error for BrowserFallbackOff {}

impl HttpSources {
    /// The browser fallback only when the user turned Read hard pages on (and
    /// `RESUME_NO_BROWSER_FETCH=1` is not set).
    pub fn from_env() -> Self {
        HttpSources {
            allow_private: crate::core::release::private_fetch_from_env(),
            use_browser: crate::apply::snapshot::enabled() && !std::env::var("RESUME_NO_BROWSER_FETCH").is_ok_and(|v| v == "1"),
        }
    }

    fn agent(&self) -> ureq::Agent {
        let allow = self.allow_private;
        ureq::AgentBuilder::new()
            .timeout(TIMEOUT)
            .redirects(0)
            // Filter at connect time too, so DNS rebinding between validation and connect can't reach private IPs.
            .resolver(move |netloc: &str| -> std::io::Result<Vec<SocketAddr>> {
                let addrs: Vec<SocketAddr> = netloc.to_socket_addrs()?.filter(|a| allow || is_public_ip(a.ip())).collect();
                if addrs.is_empty() {
                    Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "blocked non-public address"))
                } else {
                    Ok(addrs)
                }
            })
            .build()
    }
}

impl HttpSources {
    /// GET with redirects re-validated, the size cap `max` and the given User-Agent and Accept.
    fn fetch(&self, url: &str, user_agent: &str, accept: &str, max: u64) -> Result<String> {
        let agent = self.agent();
        let mut current = validate_url(url, self.allow_private)?;
        for _ in 0..=MAX_REDIRECTS {
            let res = match agent
                .get(current.as_str())
                .set("User-Agent", user_agent)
                .set("Accept", accept)
                .set("Accept-Language", "en-US,en;q=0.9")
                .call()
            {
                Ok(r) => r,
                Err(ureq::Error::Status(code, _)) => bail!("HTTP {code} from {}", current.host_str().unwrap_or("")),
                Err(e) => bail!("request failed: {e}"),
            };
            if (300..400).contains(&res.status()) {
                let loc = res.header("location").ok_or_else(|| anyhow!("redirect without Location"))?;
                current = redirect_target(&current, loc, self.allow_private)?;
                continue;
            }
            let mut buf = Vec::new();
            res.into_reader().take(max + 1).read_to_end(&mut buf)?;
            if buf.len() as u64 > max {
                bail!("page larger than {} MB", max / 1024 / 1024);
            }
            // One copy of a large feed, not two (lossy only for invalid UTF-8).
            return Ok(String::from_utf8(buf).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()));
        }
        bail!("too many redirects")
    }
}

impl HttpSources {
    /// [`Sources::feed_conditional`]: an ATS board API host only (unless private fetches are on
    /// for the test fixture server), no redirects, the stored validators, the size cap.
    fn board_get(&self, req: &ConditionalGet<'_>) -> Result<FeedReply> {
        let u = Url::parse(req.url.trim()).map_err(|_| anyhow!("not a valid URL"))?;
        let host = u.host_str().unwrap_or_default().to_ascii_lowercase();
        if !self.allow_private && (u.scheme() != "https" || !crate::jobs::feeds::API_HOSTS.contains(&host.as_str())) {
            bail!("{host} is not a company job-board API this app reads");
        }
        let u = validate_url(u.as_str(), self.allow_private)?;
        // A fresh agent per request: nothing (no cookie a board set) carries to the next one.
        let mut r = self
            .agent()
            .get(u.as_str())
            .set("User-Agent", crate::portals::FEED_USER_AGENT)
            .set("Accept", "application/json");
        if let Some(e) = req.etag.filter(|e| !e.is_empty() && e.len() < 200) {
            r = r.set("If-None-Match", e);
        }
        if let Some(m) = req.last_modified.filter(|m| !m.is_empty() && m.len() < 100) {
            r = r.set("If-Modified-Since", m);
        }
        let res = match r.call() {
            Ok(r) => r,
            Err(ureq::Error::Status(code, res)) => {
                let retry_after_s = res.header("retry-after").and_then(|v| v.trim().parse::<u64>().ok());
                return Err(FeedStatus { code, retry_after_s }.into());
            }
            Err(e) => bail!("request failed: {e}"),
        };
        if res.status() == 304 {
            return Ok(FeedReply::NotModified);
        }
        if (300..400).contains(&res.status()) {
            bail!("the board answered with a redirect (HTTP {}); not followed", res.status());
        }
        let etag = res.header("etag").map(str::to_string);
        let last_modified = res.header("last-modified").map(str::to_string);
        let mut buf = Vec::new();
        res.into_reader().take(req.max_bytes + 1).read_to_end(&mut buf)?;
        if buf.len() as u64 > req.max_bytes {
            bail!("board larger than {} MB", req.max_bytes.div_ceil(1024 * 1024));
        }
        let body = String::from_utf8(buf).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
        Ok(FeedReply::Fresh { body, etag, last_modified })
    }
}

impl HttpSources {
    /// [`Sources::aggregator`]: an aggregator API host only (unless private fetches are on for the
    /// test fixture server), HTTPS, no redirects, a fresh agent, the size cap. Error messages name
    /// the status or the kind of failure, never the URL (it may carry the key).
    fn aggregator_call(&self, req: &AggregatorRequest<'_>) -> Result<String> {
        let u = Url::parse(req.url.trim()).map_err(|_| anyhow!("not a valid aggregator URL"))?;
        let host = u.host_str().unwrap_or_default().to_ascii_lowercase();
        if !self.allow_private && (u.scheme() != "https" || !AGGREGATOR_HOSTS.contains(&host.as_str())) {
            bail!("{host} is not a job aggregator API this app reads");
        }
        let u = validate_url(u.as_str(), self.allow_private).map_err(|_| anyhow!("{host} could not be reached safely"))?;
        let agent = self.agent();
        let r = match req.json_body {
            Some(_) => agent.post(u.as_str()).set("Content-Type", "application/json"),
            None => agent.get(u.as_str()),
        }
        .set("User-Agent", crate::portals::FEED_USER_AGENT)
        .set("Accept", "application/json");
        let res = match req.json_body {
            Some(b) => r.send_string(b),
            None => r.call(),
        };
        let res = match res {
            Ok(r) => r,
            Err(ureq::Error::Status(code, res)) => {
                let retry_after_s = res.header("retry-after").and_then(|v| v.trim().parse::<u64>().ok());
                return Err(FeedStatus { code, retry_after_s }.into());
            }
            Err(ureq::Error::Transport(t)) => bail!("{host} did not answer ({})", t.kind()),
        };
        if (300..400).contains(&res.status()) {
            bail!("{host} answered with a redirect (HTTP {}); not followed", res.status());
        }
        let mut buf = Vec::new();
        res.into_reader().take(req.max_bytes + 1).read_to_end(&mut buf).map_err(|_| anyhow!("{host}: the answer was cut off"))?;
        if buf.len() as u64 > req.max_bytes {
            bail!("{host}: answer larger than {} MB", req.max_bytes.div_ceil(1024 * 1024));
        }
        Ok(String::from_utf8(buf).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
    }
}

impl Sources for HttpSources {
    fn aggregator(&self, req: &AggregatorRequest<'_>) -> Result<String> {
        self.aggregator_call(req)
    }
    fn feed_conditional(&self, req: &ConditionalGet<'_>) -> Result<FeedReply> {
        self.board_get(req)
    }

    fn get(&self, url: &str) -> Result<String> {
        self.fetch(url, UA, "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8", MAX_BYTES)
    }

    /// A job portal's public feed: the app's generic User-Agent (nothing about the user).
    fn feed(&self, portal: &str, url: &str) -> Result<String> {
        self.fetch(url, crate::portals::FEED_USER_AGENT, "application/json, application/rss+xml, application/xml;q=0.9, */*;q=0.5", feed_max_bytes(portal))
    }

    /// One rendered snapshot from the auto-apply browser; the tab is then closed.
    fn browser(&self, url: &str) -> Result<String> {
        let mut tab = self.open_tab(url)?;
        let html = tab.snapshot();
        tab.close();
        html
    }

    /// Read hard pages (D5): open the page in the separate auto-apply browser profile over CDP (a
    /// real browser passes the checks a plain HTTP client fails; it is never told to hide that it
    /// is automated). Never the user's everyday browser. The tab stays open for snapshots until
    /// dropped.
    fn open_tab(&self, url: &str) -> Result<Box<dyn BrowserTab + '_>> {
        if !self.use_browser {
            return Err(BrowserFallbackOff.into());
        }
        Ok(Box::new(crate::apply::snapshot::open_installed(url, self.allow_private)?))
    }
}

// ------------------------------------------------------------------ orchestrator

/// Try strategies in order of reliability; return the first extraction that passes the quality bar.
/// Posting fields client-rendered career sites embed, in reading order (keys compared lowercase,
/// without `_`/`-`).
const EMBEDDED_FIELDS: &[&str] = &[
    "jobsummary", "summary", "overview", "description", "jobdescription", "aboutthejob", "abouttherole", "aboutyou",
    "responsibilities", "keyresponsibilities", "duties", "whatyoulldo", "minimumqualifications", "basicqualifications",
    "requiredqualifications", "requirements", "qualifications", "keyqualifications", "preferredqualifications",
    "additionalrequirements", "niceTohave",
];
const EMBEDDED_TITLE_KEYS: &[&str] = &["postingtitle", "jobtitle", "title", "name"];
const MAX_EMBEDDED_BLOBS: usize = 32;
const MAX_EMBEDDED_NODES: usize = 400_000;

fn norm_key(k: &str) -> String {
    k.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase()
}

/// "minimumQualifications" -> "Minimum Qualifications"
fn humanize_key(k: &str) -> String {
    let mut out = String::new();
    for (i, c) in k.chars().enumerate() {
        if c == '_' || c == '-' {
            out.push(' ');
            continue;
        }
        if i > 0 && c.is_uppercase() && !out.ends_with(' ') {
            out.push(' ');
        }
        out.push(if i == 0 || out.ends_with(' ') { c.to_ascii_uppercase() } else { c });
    }
    out
}

/// JSON values embedded in a page: `<script type="application/json">` bodies and
/// `window.X = JSON.parse("...")` / `window.X = {...}` assignments.
fn embedded_json_values(html: &str) -> Vec<Value> {
    use std::sync::OnceLock;
    static PARSE: OnceLock<regex::Regex> = OnceLock::new();
    static ASSIGN: OnceLock<regex::Regex> = OnceLock::new();
    let parse_re = PARSE.get_or_init(|| regex::Regex::new(r#"=\s*JSON\.parse\(\s*("(?:[^"\\]|\\.)*")\s*\)"#).unwrap());
    let assign_re = ASSIGN.get_or_init(|| regex::Regex::new(r#"window\.[A-Za-z_$][\w$]*\s*=\s*\{"#).unwrap());
    let mut out = vec![];
    let doc = Html::parse_document(html);
    for s in doc.select(&sel(r#"script[type="application/json"]"#)) {
        let raw: String = s.text().collect();
        if let Ok(v) = serde_json::from_str::<Value>(raw.trim()) {
            out.push(v);
        }
    }
    for s in doc.select(&sel("script:not([src])")) {
        let code: String = s.text().collect();
        for c in parse_re.captures_iter(&code).take(MAX_EMBEDDED_BLOBS) {
            // The JS string literal is (almost always) a valid JSON string literal.
            if let Ok(inner) = serde_json::from_str::<String>(&c[1]) {
                if let Ok(v) = serde_json::from_str::<Value>(&inner) {
                    out.push(v);
                }
            }
        }
        for m in assign_re.find_iter(&code).take(MAX_EMBEDDED_BLOBS) {
            let start = m.end() - 1;
            if let Some(Ok(v)) = serde_json::Deserializer::from_str(&code[start..]).into_iter::<Value>().next() {
                out.push(v);
            }
        }
        if out.len() >= MAX_EMBEDDED_BLOBS {
            break;
        }
    }
    out
}

/// Ranking of a candidate posting: its title matches the page title, it is not inside a list
/// (lists hold "similar jobs"), then the amount of posting text.
type Rank = (bool, bool, usize);
type Candidate = (Rank, Option<String>, Vec<(String, String)>);

/// The object that looks most like the page's job posting.
fn best_posting_object(v: &Value, page_title: &str) -> Option<Candidate> {
    let page_title = page_title.to_lowercase();
    let mut best: Option<Candidate> = None;
    let mut stack: Vec<(&Value, usize, bool)> = vec![(v, 0, false)];
    let mut nodes = 0;
    while let Some((v, depth, in_array)) = stack.pop() {
        nodes += 1;
        if nodes > MAX_EMBEDDED_NODES {
            break;
        }
        if depth > 64 {
            continue;
        }
        match v {
            Value::Object(o) => {
                let mut fields: Vec<(usize, String, String)> = vec![];
                for (k, val) in o {
                    if let Some(rank) = EMBEDDED_FIELDS.iter().position(|f| f.to_lowercase() == norm_key(k)) {
                        if let Some(t) = val.as_str().map(str::trim).filter(|t| t.chars().count() >= 40) {
                            fields.push((rank, k.clone(), t.to_string()));
                        }
                    }
                }
                let score: usize = fields.iter().map(|f| f.2.chars().count()).sum();
                let has_description = fields.iter().any(|f| f.1.to_lowercase().contains("description") && f.2.chars().count() >= 400);
                if (fields.len() >= 2 || has_description) && score >= 300 {
                    fields.sort_by_key(|f| f.0);
                    let title: Option<String> = o
                        .iter()
                        .filter_map(|(k, val)| EMBEDDED_TITLE_KEYS.iter().position(|t| *t == norm_key(k)).map(|r| (r, val)))
                        .filter_map(|(r, val)| val.as_str().map(str::trim).filter(|t| !t.is_empty() && t.chars().count() <= 200).map(|t| (r, t.to_string())))
                        .min_by_key(|(r, _)| *r)
                        .map(|(_, t)| t);
                    let titled = title.as_ref().is_some_and(|t| t.len() >= 3 && page_title.contains(&t.to_lowercase()));
                    let rank = (titled, !in_array, score);
                    if best.as_ref().is_none_or(|b| rank > b.0) {
                        best = Some((rank, title, fields.into_iter().map(|f| (f.1, f.2)).collect()));
                    }
                }
                for val in o.values() {
                    if val.is_object() || val.is_array() {
                        stack.push((val, depth + 1, in_array));
                    }
                }
            }
            Value::Array(a) => {
                for val in a {
                    if val.is_object() || val.is_array() {
                        stack.push((val, depth + 1, true));
                    }
                }
            }
            _ => {}
        }
    }
    best
}

/// Job postings that client-rendered career sites (React Router, Next.js, ...) ship as embedded
/// JSON instead of HTML.
pub fn extract_embedded(html: &str) -> Option<JobPosting> {
    if nesting_depth(html) > MAX_NESTING {
        return None;
    }
    let doc = Html::parse_document(html);
    let page_title = doc
        .select(&sel("title"))
        .next()
        .map(|t| t.text().collect::<String>())
        .or_else(|| meta(&doc, "og:title"))
        .unwrap_or_default();
    let (_, title, sections) = embedded_json_values(html).iter().filter_map(|v| best_posting_object(v, &page_title)).max_by_key(|b| b.0)?;
    let title = title.map(|t| rich_text(&t)).or_else(|| {
        doc.select(&sel("title")).next().map(|t| t.text().collect::<String>()).and_then(|t| {
            t.split(['|', '–']).next().and_then(|s| s.split(" - ").next()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
        })
    });
    let text = sections.iter().map(|(k, v)| format!("{}\n{}", humanize_key(k), rich_text(v))).collect::<Vec<_>>().join("\n\n");
    Some(JobPosting { title, company: meta(&doc, "og:site_name"), text, url: String::new(), strategy: Strategy::EmbeddedJson })
}

pub fn fetch_job(
    url: &str,
    sources: &dyn Sources,
    quality: &dyn Fn(&JobPosting) -> Quality,
    log: &mut dyn FnMut(String),
) -> Result<JobPosting> {
    fetch_job_on(url, sources, quality, log, &WaitPolicy::from_env(), &SystemClock::default(), &Endpoints::from_env())
}

/// The final failure when a bot check never cleared within the content budget.
pub const HUMAN_CHECK_MESSAGE: &str = "The site asked for a human check: open it in your browser, then paste the JD.";

/// [`fetch_job`] with the browser fallback's wait policy and clock given (tests use a fake clock).
pub fn fetch_job_with(
    url: &str,
    sources: &dyn Sources,
    quality: &dyn Fn(&JobPosting) -> Quality,
    log: &mut dyn FnMut(String),
    wait: &WaitPolicy,
    clock: &dyn Clock,
) -> Result<JobPosting> {
    fetch_job_on(url, sources, quality, log, wait, clock, &Endpoints::real())
}

/// A board API call for a posting link: where to read it and how to parse the answer.
enum BoardApi {
    Greenhouse,
    Lever { company: String },
    Ashby { org: String, id: String },
    /// The posting, then (for the company name) the account, which may fail.
    Workable { account: String, account_url: String },
    SmartRecruiters { company: String },
}

/// The board API for a posting link (real hosts, or the fixture server under a test base, named
/// as the company-board fixtures are). None for any other link.
fn board_api(board: Board, ep: &Endpoints) -> Option<(String, Strategy, BoardApi)> {
    let base = ep.base();
    Some(match board {
        Board::Greenhouse { board, id } => {
            (format!("https://boards-api.greenhouse.io/v1/boards/{board}/jobs/{id}"), Strategy::GreenhouseApi, BoardApi::Greenhouse)
        }
        Board::Lever { company, id } => (format!("https://api.lever.co/v0/postings/{company}/{id}"), Strategy::LeverApi, BoardApi::Lever { company }),
        Board::Ashby { org, id } => (format!("https://api.ashbyhq.com/posting-api/job-board/{org}"), Strategy::AshbyApi, BoardApi::Ashby { org, id }),
        Board::Workable { account, id } => {
            if !board_slug_ok(&account) || !board_slug_ok(&id) {
                return None;
            }
            let (job, acct) = match base {
                Some(b) => (format!("{b}/workable-{account}-job-{id}.json"), format!("{b}/workable-{account}-account.json")),
                None => (
                    format!("https://apply.workable.com/api/v2/accounts/{account}/jobs/{id}"),
                    format!("https://apply.workable.com/api/v1/accounts/{account}"),
                ),
            };
            (job, Strategy::WorkableApi, BoardApi::Workable { account, account_url: acct })
        }
        Board::SmartRecruiters { company, id } => {
            if !board_slug_ok(&company) {
                return None;
            }
            let u = match base {
                Some(b) => format!("{b}/smartrecruiters-{company}-posting-{id}.json"),
                None => format!("https://api.smartrecruiters.com/v1/companies/{company}/postings/{id}"),
            };
            (u, Strategy::SmartRecruitersApi, BoardApi::SmartRecruiters { company })
        }
        Board::Himalayas { .. } | Board::Generic => return None,
    })
}

/// [`fetch_job_with`] with the board API endpoints given (a test base reads the fixture server).
pub fn fetch_job_on(
    url: &str,
    sources: &dyn Sources,
    quality: &dyn Fn(&JobPosting) -> Quality,
    log: &mut dyn FnMut(String),
    wait: &WaitPolicy,
    clock: &dyn Clock,
    endpoints: &Endpoints,
) -> Result<JobPosting> {
    let mut best: Option<(f64, Strategy)> = None;
    let mut judge = |mut p: JobPosting, log: &mut dyn FnMut(String)| -> Option<JobPosting> {
        p.url = url.to_string();
        let q = quality(&p);
        let failed: Vec<&str> = q.checks.iter().filter(|c| !c.pass).map(|c| c.name.as_str()).collect();
        log(format!(
            "Extraction eval [{}]: quality {:.2} {}{}",
            p.strategy.as_str(),
            q.score,
            if q.pass { "PASS" } else { "FAIL" },
            if failed.is_empty() { String::new() } else { format!(" (weak: {})", failed.join(", ")) }
        ));
        if best.is_none_or(|(s, _)| q.score > s) {
            best = Some((q.score, p.strategy));
        }
        q.pass.then_some(p)
    };

    let board = detect_board(url);
    if let Board::Himalayas { company, job } = &board {
        // The page is behind a challenge (never bypassed): the job comes from the public API.
        let strategy = Strategy::HimalayasApi;
        log(format!("Fetching via {} ...", strategy.as_str()));
        match himalayas_lookup(sources, endpoints, company, job, log) {
            Ok(p) => {
                if let Some(p) = judge(p, log) {
                    return Ok(p);
                }
            }
            Err(e) => log(format!("  {} failed: {e}", strategy.as_str())),
        }
    }
    if let Some((api_url, strategy, api)) = board_api(board, endpoints) {
        log(format!("Fetching via {} ...", strategy.as_str()));
        let parsed = sources.get(&api_url).and_then(|body| match &api {
            BoardApi::Greenhouse => parse_greenhouse(&body),
            BoardApi::Lever { company } => parse_lever(&body, company),
            BoardApi::Ashby { org, id } => parse_ashby(&body, org, id),
            BoardApi::Workable { account, account_url } => {
                // Parsed first: a removed or empty posting costs no second request.
                let mut p = parse_workable(&body, None, account)?;
                match sources.get(account_url) {
                    Ok(a) => p.company = workable_account_name(&a).or(p.company),
                    Err(e) => log(format!("  Workable account lookup failed ({e}); naming the company from the link")),
                }
                Ok(p)
            }
            BoardApi::SmartRecruiters { company } => parse_smartrecruiters(&body, company),
        });
        match parsed {
            Ok(p) => {
                if let Some(p) = judge(p, log) {
                    return Ok(p);
                }
            }
            Err(e) => log(format!("  {} failed: {e}", strategy.as_str())),
        }
    }

    log("Fetching the page ...".into());
    match sources.get(url) {
        Ok(html) => {
            if let Some(p) = extract_jsonld(&html) {
                if let Some(p) = judge(p, log) {
                    return Ok(p);
                }
            }
            if let Some(p) = extract_embedded(&html) {
                if let Some(p) = judge(p, log) {
                    return Ok(p);
                }
            }
            if let Some(p) = judge(readable_page(&html), log) {
                return Ok(p);
            }
            if looks_like_app_shell(&html) {
                // Its text is drawn by JavaScript: only the rendered page can have the posting.
                log("  The page is an app shell; it needs the browser to render.".into());
            }
        }
        Err(e) => {
            log(format!("  page fetch failed: {e}"));
            // The browser would follow the same redirect before its final URL could be checked.
            if let Some(b) = e.chain().find_map(|c| c.downcast_ref::<BlockedRedirect>()) {
                log("  not falling back to the browser: the link redirects to a non-public address".into());
                bail!("{b}, so it was not opened. Paste the JD text instead.");
            }
        }
    }

    let mut browser_off = false;
    log("Falling back to the browser ...".into());
    let outcome = sources.open_tab(url).and_then(|tab| {
        // Closed on every way out of the wait, a panic included.
        let mut tab = CloseOnDrop(tab);
        wait_for_content(tab.0.as_mut(), wait, clock, &mut judge, log)
    });
    match outcome {
        Ok(WaitOutcome::Found(p)) => return Ok(p),
        Ok(WaitOutcome::HumanCheck) => bail!(HUMAN_CHECK_MESSAGE),
        Ok(WaitOutcome::NotFound) => {}
        Err(e) if e.downcast_ref::<BrowserFallbackOff>().is_some() => {
            browser_off = true;
            log("  Read hard pages is off: no browser was opened.".into());
        }
        Err(e) => log(format!("  browser fetch failed: {e}")),
    }

    let detail = best.map(|(s, st)| format!(" (best extraction: {} at quality {s:.2})", st.as_str())).unwrap_or_default();
    if browser_off {
        bail!("Could not extract a usable job description from this link{detail}. Paste the JD text instead, or turn on Read hard pages in Settings → Job sources.")
    }
    bail!("Could not extract a usable job description from this link{detail}. Paste the JD text instead.")
}
