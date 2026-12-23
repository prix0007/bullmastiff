//! Listing facets (D6): work mode, employment type, visa sponsorship and age, read once per
//! search from the listing's own fields and text. A facet that can't be read is `None` and never
//! hides a listing (except under the visa filter, D7).

use crate::jobsearch::Listing;
use crate::matching::features::days_from_iso;
use crate::matching::preferences::{EmploymentType, WorkMode};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

/// Description characters read for work mode and employment type.
const HEAD: usize = 1_500;

/// What a listing says about visa sponsorship.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Visa {
    Offered,
    NotOffered,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Facets {
    pub work_mode: Option<WorkMode>,
    pub employment_type: Option<EmploymentType>,
    pub visa: Option<Visa>,
    /// Days since it was posted (UTC), when the date is known.
    pub posted_days: Option<i64>,
}

impl Facets {
    /// Nothing could be read.
    pub fn is_unknown(&self) -> bool {
        *self == Facets::default()
    }
}

struct Res {
    hybrid: Regex,
    remote_loc: Regex,
    remote_text: Regex,
    title_type: Regex,
    text_type: Regex,
    visa_no: Regex,
    visa_yes: Regex,
}

fn res() -> &'static Res {
    static R: OnceLock<Res> = OnceLock::new();
    R.get_or_init(|| {
        let r = |s: &str| Regex::new(s).expect("valid facet pattern");
        Res {
            hybrid: r(r"(?i)\bhybrid\b"),
            remote_loc: r(r"(?i)\b(?:remote|anywhere|worldwide|distributed|wfh|work from home)\b"),
            remote_text: r(r"(?i)\b(?:fully|100%|100 %)\s+remote\b|\bremote[- ]first\b|\bwork from anywhere\b"),
            title_type: r(r"(?i)\b(?P<c>contract|contractor|freelance|freelancer)\b|\b(?P<p>part[- ]time)\b|\b(?P<i>intern|internship|interns)\b|\b(?P<f>full[- ]time|permanent)\b"),
            text_type: r(r"(?i)\b(?P<c>contract\s+(?:role|position|job|basis|engagement|opportunity)|(?:\d+|six|three|twelve)[- ]month\s+contract|fixed[- ]term\s+contract|contractor\s+(?:role|position|basis)|freelance\s+(?:role|position|basis|contract))\b|\b(?P<p>part[- ]time)\b|\b(?P<i>internship)\b|\b(?P<f>full[- ]time|permanent\s+(?:role|position|contract))\b"),
            visa_no: r(r"(?i)\bno\s+(?:visa\s+)?sponsorship\b|\b(?:unable|not able|cannot|can't|can not|won't|will not|do not|don't|does not|doesn't)\s+(?:currently\s+|presently\s+)?(?:to\s+)?(?:offer\s+|provide\s+)?(?:visa\s+)?sponsor|\bmust\s+not\s+require\s+(?:visa\s+)?sponsorship|\bwithout\s+(?:the\s+need\s+for\s+)?(?:visa\s+)?sponsorship|\bnot\s+(?:offer|provide)\w*\s+(?:visa\s+)?sponsorship"),
            visa_yes: r(r"(?i)\bvisa\s+sponsorship\s+(?:is\s+)?(?:available|offered|provided|possible)|\bwe\s+(?:can\s+|will\s+|do\s+)?sponsor\s+(?:work\s+)?visas?\b|\bsponsorship\s+(?:is\s+)?(?:available|provided|offered)\b|\b(?:offer|provide)s?\s+visa\s+(?:sponsorship|support)|\bvisa\s+support\b|\bwill\s+sponsor\b"),
        }
    })
}

fn head(s: &str) -> &str {
    s.char_indices().nth(HEAD).map_or(s, |(i, _)| &s[..i])
}

fn type_of(caps: &regex::Captures) -> EmploymentType {
    if caps.name("c").is_some() {
        EmploymentType::Contract
    } else if caps.name("p").is_some() {
        EmploymentType::PartTime
    } else if caps.name("i").is_some() {
        EmploymentType::Internship
    } else {
        EmploymentType::FullTime
    }
}

/// A source's own employment field (Remotive `job_type`, Lever `commitment`).
pub fn employment_from_field(v: &str) -> Option<EmploymentType> {
    let v = v.trim().to_lowercase().replace(['-', ' '], "_");
    match v.as_str() {
        "full_time" | "fulltime" | "permanent" => Some(EmploymentType::FullTime),
        "contract" | "contractor" | "freelance" | "temporary" => Some(EmploymentType::Contract),
        "part_time" | "parttime" => Some(EmploymentType::PartTime),
        "intern" | "internship" => Some(EmploymentType::Internship),
        _ => None,
    }
}

/// The facets of one listing. `today` is days since 1970-01-01.
pub fn detect(l: &Listing, today: Option<i64>) -> Facets {
    let r = res();
    let desc = head(&l.description);
    let work_mode = if r.hybrid.is_match(&l.title) || r.hybrid.is_match(&l.location) {
        Some(WorkMode::Hybrid)
    } else if l.remote || r.remote_loc.is_match(&l.location) {
        Some(WorkMode::Remote)
    } else if r.hybrid.is_match(desc) {
        Some(WorkMode::Hybrid)
    } else if r.remote_text.is_match(desc) {
        Some(WorkMode::Remote)
    } else if !l.location.trim().is_empty() {
        Some(WorkMode::Onsite)
    } else {
        None
    };
    let smart = |s: &str, at: usize| s[..at].to_lowercase().trim_end().ends_with("smart");
    let employment_type = employment_from_field(&l.job_type)
        .or_else(|| r.title_type.captures(&l.title).map(|c| type_of(&c)))
        .or_else(|| l.tags.iter().find_map(|t| r.title_type.captures(t).map(|c| type_of(&c))))
        .or_else(|| r.text_type.captures_iter(desc).find(|c| !smart(desc, c.get(0).map_or(0, |m| m.start()))).map(|c| type_of(&c)));
    let text = l.description.replace('’', "'");
    let visa = if r.visa_no.is_match(&text) {
        Some(Visa::NotOffered)
    } else if r.visa_yes.is_match(&text) {
        Some(Visa::Offered)
    } else {
        None
    };
    let posted_days = match (l.posted.as_deref().and_then(days_from_iso), today) {
        (Some(p), Some(t)) => Some((t - p).max(0)),
        _ => None,
    };
    Facets { work_mode, employment_type, visa, posted_days }
}
