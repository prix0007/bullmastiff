//! JD cleaning (jd-cleaning): one pure, idempotent stage every intake runs before a job description
//! is analysed and saved (a fetched link through any strategy, a pasted JD, the CLI, the MCP tool).
//!
//! 1. Normalise: unicode spaces, bullet glyphs to "- ", blank runs, line-end hyphenation, repeated
//!    lines and paragraphs, tracking parameters in links.
//! 2. Page chrome: a line goes only when it is short AND matches a chrome pattern (share, apply,
//!    cookies, similar jobs, trending, navigation, footer); a bullet never does. A trailing
//!    location/meta block goes too. Every removed line is kept ([`Removed`]).
//! 3. Sections: headings are recognised ([`SectionKind`]); the analysis reads only the role text
//!    ([`analysis_text`]), not the company preamble, benefits or legal boilerplate.
//! 4. Metadata ([`JdMeta`]): title, company (never an ATS host, see [`valid_company`]), location,
//!    workplace, employment type, salary and years of experience.
//!
//! The raw text is kept beside the cleaned file ([`save_original`]).

use crate::fetch::JobPosting;
use crate::jobs::salary::{salary_in_text, Salary};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// How much of the JD the company cues read (characters).
const JD_SCAN: usize = 12_000;
/// A line with more words than this is never page chrome.
const CHROME_MAX_WORDS: usize = 12;
/// A repeated line shorter than this is kept unless it repeats the line right before it.
const DUP_MIN_CHARS: usize = 25;

fn re(cell: &'static OnceLock<Regex>, pat: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pat).expect("static regex"))
}

// ------------------------------------------------------------------ types

/// What a JD section is about. Only [`SectionKind::counts`] sections feed the keyword analysis.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SectionKind {
    /// Text before the first recognised heading (usually the title and an opening paragraph).
    Intro,
    /// About the company: marketing, mission, "who we are".
    Company,
    Role,
    Responsibilities,
    Requirements,
    NiceToHave,
    Benefits,
    /// Equal opportunity, diversity statements, privacy notices, accommodation, disclaimers.
    Legal,
    Compensation,
    Location,
}

impl SectionKind {
    /// Whether the keyword analysis reads this section.
    pub fn counts(self) -> bool {
        self.weight() > 0.0
    }

    /// How much a term's count in this section weighs in the keyword analysis: the role text 1,
    /// the company preamble and the intro 0.5 (domain terms there are real, but secondary), the
    /// benefits, compensation, location and legal sections 0.
    pub fn weight(self) -> f64 {
        match self {
            SectionKind::Role | SectionKind::Responsibilities | SectionKind::Requirements | SectionKind::NiceToHave => 1.0,
            SectionKind::Intro | SectionKind::Company => 0.5,
            SectionKind::Benefits | SectionKind::Legal | SectionKind::Compensation | SectionKind::Location => 0.0,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Section {
    pub kind: SectionKind,
    pub heading: Option<String>,
    pub text: String,
}

/// A line the cleaner removed, and why: "chrome", "duplicate" or "meta".
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Removed {
    pub line: String,
    pub why: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Cleaned {
    pub text: String,
    pub removed: Vec<Removed>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct JdMeta {
    pub title: Option<String>,
    pub company: Option<String>,
    pub location: Option<String>,
    /// "remote", "hybrid" or "onsite".
    pub workplace: Option<String>,
    /// "full-time", "part-time", "contract", "internship", "temporary" or "freelance".
    pub employment_type: Option<String>,
    pub salary: Option<Salary>,
    /// The line that states the salary, as written (currency and LPA kept).
    pub salary_text: Option<String>,
    /// "5+ years", "3-5 years".
    pub years: Option<String>,
}

/// One intake's cleaning: the raw text, the cleaned one and the metadata.
#[derive(Clone, Debug, Default)]
pub struct Intake {
    pub raw: String,
    pub cleaned: Cleaned,
    pub meta: JdMeta,
}

impl Intake {
    /// Whether cleaning changed the text (only then is the original kept).
    pub fn changed(&self) -> bool {
        self.raw.trim() != self.cleaned.text.trim()
    }
}

/// The sidecar stored beside a cleaned JD (`.raw/<stem>.json`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Stored {
    pub meta: JdMeta,
    pub sections: Vec<Section>,
    pub removed: Vec<Removed>,
}

// ------------------------------------------------------------------ normalise

const BULLET_GLYPHS: &[char] = &['•', '·', '▪', '▫', '●', '◦', '‣', '∙', '►', '▸', '▹', '➢', '➤', '■', '□', '○', '⁃', '✓', '✔', '★', '◆', '◇', '→'];

fn is_space_like(c: char) -> bool {
    matches!(c, '\t' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{202f}' | '\u{205f}' | '\u{3000}')
}

fn is_invisible(c: char) -> bool {
    matches!(c, '\u{200b}' | '\u{200c}' | '\u{200d}' | '\u{2060}' | '\u{feff}' | '\u{ad}') || (c.is_control() && c != '\n')
}

/// Spaces collapsed, invisible characters dropped, a leading bullet glyph turned into "- ".
fn normalise_line(l: &str) -> String {
    let mapped: String = l.chars().filter(|c| !is_invisible(*c)).map(|c| if is_space_like(c) { ' ' } else { c }).collect();
    let line = mapped.split(' ').filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    let mut rest = line.as_str();
    let mut bullet = false;
    loop {
        let mut cs = rest.chars();
        match cs.next() {
            Some(c) if BULLET_GLYPHS.contains(&c) => {
                bullet = true;
                rest = cs.as_str().trim_start();
            }
            // ASCII and dash bullets need a space after them ("-5%" and "*args" are not bullets).
            Some('-' | '*' | '–' | '—') if cs.as_str().starts_with(' ') => {
                bullet = true;
                rest = cs.as_str().trim_start();
            }
            _ => break,
        }
    }
    if bullet && !rest.is_empty() {
        format!("- {}", strip_tracking(rest))
    } else if bullet {
        String::new()
    } else {
        strip_tracking(&line)
    }
}

const TRACKING_KEYS: &[&str] = &[
    "ref", "referrer", "source", "src", "gh_src", "lever-source", "lever-origin", "trk", "trackingid", "refid", "fbclid", "gclid", "dclid", "msclkid",
    "mc_cid", "mc_eid", "_hsenc", "_hsmi", "igshid", "li_fat_id", "mkt_tok", "yclid", "share", "shared_from", "rcm", "ccuid", "ccid",
];

/// Tracking parameters (utm_*, ref, gclid ...) dropped from every link in a line.
fn strip_tracking(line: &str) -> String {
    static URL: OnceLock<Regex> = OnceLock::new();
    let rx = re(&URL, r#"https?://[^\s<>()"']+"#);
    if !line.contains('?') {
        return line.to_string();
    }
    rx.replace_all(line, |c: &regex::Captures| {
        let full = &c[0];
        let trimmed = full.trim_end_matches(['.', ',', ';', ':', '!', '?']);
        let tail = &full[trimmed.len()..];
        let (body, frag) = match trimmed.split_once('#') {
            Some((b, f)) => (b, format!("#{f}")),
            None => (trimmed, String::new()),
        };
        let Some((base, query)) = body.split_once('?') else { return full.to_string() };
        let kept: Vec<&str> = query
            .split('&')
            .filter(|kv| {
                let k = kv.split('=').next().unwrap_or("").to_ascii_lowercase();
                !k.is_empty() && !k.starts_with("utm_") && !TRACKING_KEYS.contains(&k.as_str())
            })
            .collect();
        let q = if kept.is_empty() { String::new() } else { format!("?{}", kept.join("&")) };
        format!("{base}{q}{frag}{tail}")
    })
    .into_owned()
}

fn is_bullet(l: &str) -> bool {
    l.starts_with("- ")
}

fn words(l: &str) -> usize {
    l.split_whitespace().count()
}

/// "develop-" + "ment ..." joined: a lowercase word broken at a line end.
fn mend_hyphens(lines: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    for l in lines {
        if let Some(prev) = out.last_mut() {
            let broken = prev.len() > 2 && prev.ends_with('-') && !prev.ends_with(" -") && prev[..prev.len() - 1].chars().last().is_some_and(|c| c.is_lowercase());
            if broken && l.chars().next().is_some_and(|c| c.is_lowercase()) {
                prev.pop();
                prev.push_str(&l);
                continue;
            }
        }
        out.push(l);
    }
    out
}

// ------------------------------------------------------------------ page chrome

/// A line as the chrome patterns read it: lowercase, decoration and end punctuation trimmed.
fn chrome_key(l: &str) -> String {
    l.trim_matches(|c: char| c.is_whitespace() || ":|·•-–—>»›<«‹/!.…".contains(c)).to_lowercase().replace('’', "'")
}

const CHROME_EXACT: &[&str] = &[
    "share", "share on", "share this", "share job", "share this job", "share this role", "share this position", "tweet", "email", "copy link", "print",
    "apply", "apply now", "apply today", "apply here", "apply online", "easy apply", "quick apply", "i'm interested", "im interested", "save", "save job",
    "save this job", "saved", "unsave", "trending", "trending jobs", "popular", "popular jobs", "recently viewed", "show more", "show less", "read more",
    "see more", "load more", "view more", "skip to content", "skip to main content", "skip navigation", "menu", "toggle navigation", "open menu",
    "close", "close menu", "home", "careers home", "search", "search jobs", "sign in", "log in", "login", "sign up", "register", "create account",
    "create an account", "job alert", "job alerts", "create job alert", "create a job alert", "get job alerts", "get notified", "report this job",
    "report job", "follow us", "back", "jobs", "careers", "all jobs", "open roles", "view job", "view all", "accept", "accept all", "reject all",
    "cookie settings", "manage cookies", "cookie preferences", "privacy policy", "terms", "terms of use", "terms of service", "cookie policy", "imprint",
    "sitemap", "accessibility statement", "linkedin", "facebook", "twitter", "x (twitter)", "instagram", "youtube", "whatsapp", "copied", "link copied",
];

fn is_chrome(line: &str) -> bool {
    if is_bullet(line) || words(line) > CHROME_MAX_WORDS {
        return false;
    }
    let k = chrome_key(line);
    if k.is_empty() {
        return false;
    }
    if CHROME_EXACT.contains(&k.as_str()) {
        return true;
    }
    static PATS: OnceLock<Regex> = OnceLock::new();
    let rx = re(
        &PATS,
        r"(?x)^(?:
            share\ (?:this\ |the\ )?(?:job|role|position|opening|posting|page|link)?\ ?(?:on|via|with)(?:\ \w+)?
          | apply\ (?:for\ this\ (?:job|role|position)|on\ (?:the\ )?company\ (?:site|website)|with\ (?:linkedin|indeed|seek))
          | (?:back|return)\ to(?:\ all|\ the)?\ (?:jobs|search|results|careers|openings|job\ listings|list|job\ board)
          | (?:view|see|browse|show|explore)(?:\ all|\ more|\ other)?\ (?:jobs|openings|positions|roles|opportunities|open\ roles|vacancies)
          | (?:similar|related|recommended|more|other|recent|trending|popular|latest)(?:\ \w+)?\ (?:jobs|roles|positions|openings|searches|opportunities|vacancies)
          | posted\b.{0,30}\b(?:ago|today|yesterday|\d{4})
          | (?:over\ )?\d[\d,]*\+?\ (?:applicants?|applications|views|clicks)
          | (?:©|\(c\)|copyright)\b.*
          | .*\ball\ rights\ reserved\b.*
          | powered\ by\ [\w.]+(?:\ [\w.]+)?
          | (?:privacy\ policy|terms\ of\ (?:use|service)|cookie\ policy)(?:\ [|·]\ .*)?
        )$",
    );
    if rx.is_match(&k) {
        return true;
    }
    // A cookie banner: short, about cookies, asking to accept or set preferences.
    k.contains("cookie") && words(line) <= 15 && ["accept", "we use", "settings", "preferences", "consent", "allow"].iter().any(|w| k.contains(w))
}

// ------------------------------------------------------------------ trailing meta

fn workplace_of(l: &str) -> Option<&'static str> {
    static HY: OnceLock<Regex> = OnceLock::new();
    static RE_: OnceLock<Regex> = OnceLock::new();
    static ON: OnceLock<Regex> = OnceLock::new();
    let l = l.to_lowercase();
    if re(&HY, r"\bhybrid\b").is_match(&l) {
        Some("hybrid")
    } else if re(&ON, r"\b(?:on[- ]?site|in[- ]office|work from office|wfo|office[- ]based)\b").is_match(&l) {
        Some("onsite")
    } else if re(&RE_, r"\b(?:remote|work from home|wfh|anywhere)\b").is_match(&l) {
        Some("remote")
    } else {
        None
    }
}

fn employment_of(l: &str) -> Option<(usize, &'static str)> {
    static EMP: OnceLock<Regex> = OnceLock::new();
    let rx = re(&EMP, r"(?i)\b(full[- ]?time|part[- ]?time|contract(?:or)?(?:[- ]to[- ]hire)?|internship|intern|temporary|freelance)\b");
    rx.captures(l).map(|c| {
        let w = c[1].to_lowercase();
        let t = if w.starts_with("full") {
            "full-time"
        } else if w.starts_with("part") {
            "part-time"
        } else if w.starts_with("contract") {
            "contract"
        } else if w.starts_with("intern") {
            "internship"
        } else if w == "temporary" {
            "temporary"
        } else {
            "freelance"
        };
        (c.get(0).map_or(0, |m| m.start()), t)
    })
}

const PLACES: &[&str] = &[
    "india", "united states", "usa", "u.s.", "united kingdom", "uk", "canada", "germany", "france", "netherlands", "spain", "portugal", "ireland",
    "poland", "singapore", "australia", "japan", "brazil", "mexico", "europe", "emea", "apac", "latam", "north america", "worldwide", "global",
    "bengaluru", "bangalore", "delhi", "new delhi", "mumbai", "pune", "hyderabad", "chennai", "gurugram", "gurgaon", "noida", "kolkata", "london",
    "berlin", "amsterdam", "dublin", "paris", "toronto", "new york", "san francisco", "seattle", "austin",
];

/// "Pune, India", "Austin, TX", "Hybrid (Pune, Maharashtra, IN)": a place line.
fn is_place(l: &str) -> bool {
    static CSV: OnceLock<Regex> = OnceLock::new();
    let rx = re(&CSV, r"^[\p{Lu}][\p{L}.' -]*(?:,\s*[\p{Lu}][\p{L}.' ()-]*){1,3}$");
    let lower = l.to_lowercase();
    rx.is_match(l.trim_end_matches(')')) || PLACES.iter().any(|p| contains_phrase(&lower, p))
}

const META_WORDS: &[&str] = &[
    "work schedule", "schedule", "standard (mon-fri)", "mon-fri", "monday to friday", "environmental conditions", "office", "shift", "job type",
    "job id", "req id", "requisition", "employment type", "department", "location", "locations", "work location", "travel", "workplace type",
    "location type", "job category", "category", "seniority level", "experience level", "job function", "industries", "posted",
];

fn is_meta_line(l: &str) -> bool {
    let lower = l.to_lowercase();
    workplace_of(l).is_some() || employment_of(l).is_some() || is_place(l) || META_WORDS.iter().any(|w| contains_phrase(&lower, w))
}

/// A short, unpunctuated line in a run at the very end (a facts or location block).
fn tail_candidate(l: &str) -> bool {
    !is_bullet(l) && words(l) <= 8 && l.chars().count() <= 70 && !l.ends_with('.') && !l.ends_with(':')
}

/// The index from which the trailing location/meta block starts, if there is one: every line of it
/// is meta-like, except at most one leading label line (a department) when two or more are.
fn trailing_meta_start(lines: &[String]) -> Option<usize> {
    let content: Vec<usize> = (0..lines.len()).filter(|&i| !lines[i].is_empty()).collect();
    let mut start = None;
    let mut meta = 0;
    for (n, &i) in content.iter().rev().enumerate() {
        let l = &lines[i];
        if n >= 10 || !tail_candidate(l) {
            break;
        }
        if is_meta_line(l) {
            meta += 1;
            start = Some(i);
        } else {
            // One label line on top of a real meta block ("Enterprise Services").
            if meta >= 2 && l.split_whitespace().all(|w| w.chars().next().is_some_and(|c| c.is_uppercase() || !c.is_alphabetic())) {
                start = Some(i);
            }
            break;
        }
    }
    let s = start?;
    // Something must stay above it, and a heading right above means it is that section's content.
    let above = content.iter().rev().find(|&&i| i < s)?;
    if heading_kind(&lines[*above]).is_some_and(SectionKind::counts) {
        return None;
    }
    Some(s)
}

// ------------------------------------------------------------------ clean

/// Clean a job description. Pure and idempotent: cleaning the result again changes nothing.
pub fn clean(raw: &str) -> Cleaned {
    let lines: Vec<String> = raw.split(['\n', '\r', '\u{2028}', '\u{2029}']).map(normalise_line).collect();
    let lines = mend_hyphens(lines);
    let mut removed = vec![];
    let mut kept: Vec<String> = vec![];
    let mut seen: HashSet<String> = HashSet::new();
    for l in lines {
        if l.is_empty() {
            kept.push(l);
            continue;
        }
        if is_chrome(&l) {
            removed.push(Removed { line: l, why: "chrome".into() });
            continue;
        }
        let key = l.trim_start_matches("- ").to_lowercase();
        let prev = kept.iter().rev().find(|x| !x.is_empty()).map(|x| x.trim_start_matches("- ").to_lowercase());
        let repeat = if key.chars().count() >= DUP_MIN_CHARS { seen.contains(&key) } else { prev.as_deref() == Some(key.as_str()) };
        if repeat {
            removed.push(Removed { line: l, why: "duplicate".into() });
            continue;
        }
        seen.insert(key);
        kept.push(l);
    }
    if let Some(s) = trailing_meta_start(&kept) {
        for l in kept.drain(s..).filter(|l| !l.is_empty()) {
            removed.push(Removed { line: l, why: "meta".into() });
        }
    }
    let mut out: Vec<String> = vec![];
    for l in kept {
        if l.is_empty() && out.last().is_none_or(|p: &String| p.is_empty()) {
            continue;
        }
        out.push(l);
    }
    while out.last().is_some_and(|l| l.is_empty()) {
        out.pop();
    }
    Cleaned { text: out.join("\n"), removed }
}

// ------------------------------------------------------------------ sections

/// Whole-word (or whole-phrase) containment in lowercase text.
fn contains_phrase(hay: &str, phrase: &str) -> bool {
    let mut from = 0;
    while let Some(p) = hay[from..].find(phrase) {
        let s = from + p;
        let e = s + phrase.len();
        let before = hay[..s].chars().last().is_none_or(|c| !c.is_alphanumeric());
        let after = hay[e..].chars().next().is_none_or(|c| !c.is_alphanumeric());
        if before && after {
            return true;
        }
        from = s + phrase.len().max(1);
        while from < hay.len() && !hay.is_char_boundary(from) {
            from += 1;
        }
    }
    false
}

const H_NICE: &[&str] = &[
    "nice to have", "nice-to-have", "nice to haves", "preferred", "bonus", "bonus points", "good to have", "pluses", "plus", "extra credit", "desirable",
    "great to have", "it would be great", "would be a plus", "brownie points", "even better",
];
const H_RESP: &[&str] = &[
    "responsibilities", "responsibility", "what you'll do", "what you will do", "what you'd do", "what you'll be doing", "what you will be doing",
    "your impact", "impact you'll have", "day to day", "day-to-day", "duties", "key duties", "key accountabilities", "accountabilities",
    "what the job involves", "your tasks", "tasks", "in this role you will", "in this role, you will", "the work", "your mission", "you will",
];
const H_REQ: &[&str] = &[
    "requirements", "requirement", "qualifications", "qualification", "what you bring", "what you'll bring", "what you will bring",
    "what we're looking for", "what we are looking for", "what we look for", "who you are", "you have", "you'll have", "you will have", "must have",
    "must-have", "must haves", "skills", "skill set", "skillset", "experience", "about you", "your profile", "you might be", "you are",
    "ideal candidate", "the ideal candidate", "is this you", "what you need", "what you'll need", "competencies", "eligibility", "tech stack",
    "technologies", "required", "minimum", "basic",
];
const H_COMPANY: &[&str] = &[
    "about us", "about the company", "who we are", "who are we", "our story", "our mission", "company description", "company overview",
    "the company", "our company", "about company", "company profile", "our vision", "mission",
];
const H_ROLE: &[&str] = &[
    "about the role", "about the job", "about the position", "about the opportunity", "about this role", "about this job", "about this position",
    "about the team", "the role", "the opportunity", "role overview", "job description", "position summary", "job summary", "role description",
    "overview", "your role", "the job", "the position", "position overview", "job overview", "role summary", "the team", "description",
    "about the work", "position description", "the challenge",
];
const H_BENEFITS: &[&str] = &["benefits", "benefit", "perks", "what we offer", "we offer", "what's in it for you", "what you get", "what you'll get", "rewards", "what we provide"];
/// "Why work at Contoso", "Life at Contoso", "Our culture": the company selling itself (company
/// preamble, half weight), not the benefits list.
const H_WHY_US: &[&str] = &["why join", "why work", "our culture", "culture", "life at", "working at", "why us", "why you'll love", "like to work at", "work at"];
const H_PAY: &[&str] = &["salary", "salary range", "compensation", "pay range", "pay transparency", "ctc", "remuneration", "base pay", "pay"];
const H_LEGAL: &[&str] = &[
    "equal opportunity", "equal employment", "eeo", "eeo statement", "diversity", "inclusion", "privacy", "accommodation", "accommodations", "legal",
    "disclaimer", "e-verify", "data protection", "gdpr", "fraud", "recruitment fraud", "non-discrimination", "affirmative action", "dei",
    "notice", "our commitment",
];
const H_LOCATION: &[&str] = &[
    "location", "locations", "work location", "where you'll work", "work schedule", "environmental conditions", "workplace", "office location",
    "job location", "schedule",
];
/// Words after "About" that are not a company name.
const ABOUT_NOT_COMPANY: &[&str] = &["the", "this", "you", "us", "our", "your", "role", "job", "position", "team", "opportunity", "company", "me"];

/// The heading's own words, normalised for matching.
fn heading_key(line: &str) -> Option<String> {
    if is_bullet(line) || words(line) > 8 || line.chars().count() > 70 || line.ends_with('.') || line.ends_with(',') || line.ends_with(';') {
        return None;
    }
    let k = line.trim_matches(|c: char| c.is_whitespace() || "#*:?!|-–—".contains(c)).to_lowercase().replace('’', "'");
    (!k.is_empty()).then_some(k)
}

fn any_phrase(k: &str, set: &[&str]) -> bool {
    set.iter().any(|p| contains_phrase(k, p))
}

/// The section a heading line starts, if the line is a heading.
pub fn heading_kind(line: &str) -> Option<SectionKind> {
    let k = heading_key(line)?;
    let n = words(&k);
    // Long headings must say it outright; a short one may be one cue word ("Skills").
    let by = |set: &[&str]| any_phrase(&k, set);
    if by(H_NICE) && n <= 6 {
        return Some(SectionKind::NiceToHave);
    }
    if by(H_BENEFITS) && n <= 6 && !by(&["experience", "skills"]) {
        return Some(SectionKind::Benefits);
    }
    if by(H_WHY_US) && n <= 8 {
        return Some(SectionKind::Company);
    }
    if by(H_RESP) {
        return Some(SectionKind::Responsibilities);
    }
    if by(H_REQ) && n <= 6 {
        return Some(SectionKind::Requirements);
    }
    if by(H_COMPANY) && n <= 5 {
        return Some(SectionKind::Company);
    }
    if by(H_ROLE) && n <= 6 {
        return Some(SectionKind::Role);
    }
    if by(H_PAY) && n <= 5 {
        return Some(SectionKind::Compensation);
    }
    if by(H_LEGAL) && n <= 5 {
        return Some(SectionKind::Legal);
    }
    if by(H_LOCATION) && n <= 4 {
        return Some(SectionKind::Location);
    }
    // "About Northwind Labs", "Why Contoso?", "Life at Acme".
    if let Some(rest) = k.strip_prefix("about ") {
        let first = rest.split_whitespace().next().unwrap_or("");
        if n <= 6 && !ABOUT_NOT_COMPANY.contains(&first) {
            return Some(SectionKind::Company);
        }
    }
    if k.starts_with("why ") && n <= 4 {
        return Some(SectionKind::Company);
    }
    None
}

/// An equal-opportunity, privacy or accommodation paragraph, whatever section it sits in.
fn is_legal_paragraph(l: &str) -> bool {
    const MARKERS: &[&str] = &[
        "equal opportunity employer", "equal employment opportunit", "without regard to", "regardless of race", "protected veteran",
        "veteran status", "sexual orientation", "gender identity", "national origin", "reasonable accommodation", "privacy notice",
        "privacy statement", "privacy policy", "e-verify", "affirmative action", "does not discriminate", "do not discriminate",
        "applicant privacy", "candidate privacy", "personal data", "we celebrate diversity", "committed to diversity", "diverse and inclusive",
        "inclusive workplace", "welcomes veterans",
    ];
    if is_bullet(l) && words(l) < 12 {
        return false;
    }
    let lower = l.to_lowercase().replace('’', "'");
    MARKERS.iter().any(|m| lower.contains(m))
}

/// A line in the company preamble that is about the role ("We are looking for a UI Developer").
fn is_role_line(l: &str) -> bool {
    const CUES: &[&str] = &[
        "we are looking for", "we're looking for", "looking for a", "looking for an", "you will", "you'll", "the ideal candidate", "this role",
        "the role", "join our team as", "in this position", "we are seeking", "we're seeking", "is hiring", "are hiring", "as a ", "as an ",
    ];
    let lower = l.to_lowercase().replace('’', "'");
    CUES.iter().any(|c| lower.contains(c))
}

/// The JD split into sections at its recognised headings. Text before the first heading is
/// [`SectionKind::Intro`]; a legal paragraph anywhere is [`SectionKind::Legal`]; a role line in the
/// intro or the company preamble is [`SectionKind::Role`]; a short unknown heading ending in ":" starts an Intro.
pub fn sections(text: &str) -> Vec<Section> {
    let mut out: Vec<Section> = vec![];
    let mut current = SectionKind::Intro;
    let push = |out: &mut Vec<Section>, kind: SectionKind, heading: Option<String>, line: Option<&str>| {
        let same = heading.is_none() && out.last().is_some_and(|s| s.kind == kind);
        if !same {
            out.push(Section { kind, heading, text: String::new() });
        }
        if let (Some(l), Some(s)) = (line, out.last_mut()) {
            if !s.text.is_empty() {
                s.text.push('\n');
            }
            s.text.push_str(l);
        }
    };
    for raw in text.lines() {
        let l = raw.trim();
        if l.is_empty() {
            continue;
        }
        if let Some(k) = heading_kind(l) {
            current = k;
            push(&mut out, k, Some(l.trim_end_matches(':').trim().to_string()), None);
            continue;
        }
        if words(l) <= 5 && l.ends_with(':') && !is_bullet(l) && !current.counts() {
            current = SectionKind::Intro;
            push(&mut out, current, Some(l.trim_end_matches(':').trim().to_string()), None);
            continue;
        }
        let kind = if is_legal_paragraph(l) {
            SectionKind::Legal
        } else if matches!(current, SectionKind::Company | SectionKind::Intro) && is_role_line(l) {
            SectionKind::Role
        } else {
            current
        };
        push(&mut out, kind, None, Some(l));
    }
    out.retain(|s| s.heading.is_some() || !s.text.is_empty());
    out
}

/// The text the keyword analysis reads, as (text, weight) parts: the role sections at 1, the company
/// preamble and the intro at 0.5 ([`SectionKind::weight`]); benefits, compensation, location and
/// legal text left out. With no role section, the preamble is the description and weighs 1. None
/// when there is nothing to weigh or leave out (the whole text is read as it is).
pub fn analysis_parts(text: &str) -> Option<Vec<(String, f64)>> {
    let secs = sections(text);
    let has_full = secs.iter().any(|s| s.kind.weight() == 1.0);
    let has_excluded = secs.iter().any(|s| s.kind.weight() == 0.0);
    if !has_excluded && (!has_full || secs.iter().all(|s| s.kind.weight() == 1.0)) {
        return None;
    }
    let parts: Vec<(String, f64)> = secs
        .iter()
        .filter(|s| s.kind.counts())
        .map(|s| {
            let body = s.heading.iter().chain(std::iter::once(&s.text)).filter(|p| !p.is_empty()).cloned().collect::<Vec<_>>().join("\n");
            (body, if has_full { s.kind.weight() } else { 1.0 })
        })
        .filter(|(t, _)| !t.is_empty())
        .collect();
    Some(parts)
}

/// Every text the keyword analysis reads ([`analysis_parts`]), joined. None as there.
pub fn analysis_text(text: &str) -> Option<String> {
    analysis_parts(text).map(|p| p.into_iter().map(|(t, _)| t).collect::<Vec<_>>().join("\n"))
}

// ------------------------------------------------------------------ company

/// Job boards and applicant-tracking systems: never the company that is hiring.
const ATS: &[&str] = &[
    "greenhouse", "lever", "ashby", "ashbyhq", "workable", "smartrecruiters", "rippling", "workday", "myworkdayjobs", "myworkday", "icims", "bamboohr",
    "recruitee", "jobvite", "breezy", "breezyhr", "teamtailor", "personio", "linkedin", "indeed", "wellfound", "glassdoor", "ziprecruiter", "monster",
    "naukri", "instahyre", "cutshort", "hirist", "foundit", "iimjobs", "taleo", "successfactors", "jazzhr", "jobscore", "pinpoint", "comeet",
    "dover", "polymer", "homerun", "recruiterbox", "zohorecruit", "freshteam", "keka", "darwinbox", "eightfold", "phenom", "avature", "applytojob",
    "paylocity", "ultipro", "workforcenow", "paycom", "clearcompany", "bullhorn", "jobdiva", "ceipal", "otta", "welcometothejungle", "builtin",
    "angellist", "remoteok", "weworkremotely", "remotive", "arbeitnow", "simplyhired", "dice", "jobstreet", "timesjobs", "ycombinator",
    "workatastartup", "oraclecloud", "gupy", "join.com", "hrmos", "jobylon", "softgarden", "ashbyprd", "trakstar", "hireology",
];
/// Path and site words: a careers page, not a company.
const SITE_WORDS: &[&str] = &["sites", "site"];
const PAGE_WORDS: &[&str] = &["careers", "career", "jobs", "job", "openings", "vacancies", "hiring", "recruiting", "recruitment", "talent", "portal", "board"];
const GENERIC: &[&str] = &[
    "us", "we", "our", "the", "company", "team", "home", "apply", "about", "join", "opportunities", "opportunity", "role", "position", "the company",
    "this", "you", "your", "it", "they", "here", "today", "salesforce sites",
];
/// Hosts that are never the employer's own domain.
const NOT_EMPLOYER_HOSTS: &[&str] = &[
    "gmail", "googlemail", "yahoo", "outlook", "hotmail", "live", "icloud", "proton", "protonmail", "aol", "zoho", "mail", "example", "google",
    "facebook", "twitter", "x", "instagram", "youtube", "github", "medium", "bit", "t", "lnkd", "forms", "docs", "notion", "typeform", "calendly",
    "w3", "schema", "wikipedia", "apple", "microsoft",
];
/// Labels before a domain's name that say nothing ("jobs.acme.com", "www.acme.com").
const HOST_PREFIXES: &[&str] = &["www", "jobs", "careers", "career", "apply", "boards", "job-boards", "work", "join", "talent", "hr", "recruiting", "mail"];
const SECOND_LEVEL: &[&str] = &["co", "com", "org", "net", "ac", "gov", "edu", "ltd", "plc"];

fn squash(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase()
}

fn is_ats_word(w: &str) -> bool {
    let s = squash(w);
    !s.is_empty() && ATS.iter().any(|a| squash(a) == s)
}

/// Role nouns: a candidate ending in one is a job title, not a company.
const ROLE_NOUNS: &[&str] = &[
    "engineer", "developer", "designer", "manager", "lead", "architect", "analyst", "scientist", "intern", "specialist", "consultant", "director",
    "role", "position", "team", "candidate", "opportunity", "head", "officer", "administrator", "associate",
];

fn collapse(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A company name as given by a source or a cue, or None when it is an ATS or job board, a
/// careers/sites page word, a generic word or a role. "Contoso | Careers" gives "Contoso".
pub fn valid_company(s: &str) -> Option<String> {
    let s = collapse(s);
    let parts: Vec<&str> = s.split(['|', '—', '–', '·']).flat_map(|p| p.split(" - ")).map(str::trim).filter(|p| !p.is_empty()).collect();
    parts.into_iter().filter_map(one_company).min_by_key(|c| words(c))
}

fn one_company(s: &str) -> Option<String> {
    let s = s.trim().trim_matches(|c: char| !c.is_alphanumeric() && c != '&' && c != ')' && c != '(').trim();
    let s = s.strip_suffix("'s").or_else(|| s.strip_suffix("’s")).unwrap_or(s);
    if s.is_empty() || s.chars().count() > 80 || s.contains('@') || s.contains("://") || s.contains('/') {
        return None;
    }
    let lower = s.to_lowercase();
    let ws: Vec<&str> = lower.split_whitespace().collect();
    if ws.iter().any(|w| is_ats_word(w) || SITE_WORDS.contains(w)) || GENERIC.contains(&lower.as_str()) {
        return None;
    }
    // A heading or a facts label ("Work Schedule", "Benefits") is not a name.
    let all_headings = [H_NICE, H_RESP, H_REQ, H_COMPANY, H_ROLE, H_BENEFITS, H_WHY_US, H_PAY, H_LEGAL, H_LOCATION, META_WORDS];
    if all_headings.iter().any(|set| set.contains(&lower.as_str())) {
        return None;
    }
    // "Contoso Careers", "Careers at Contoso": the page words go.
    let orig: Vec<&str> = s.split_whitespace().collect();
    let mut a = 0;
    let mut b = orig.len();
    while a < b && (PAGE_WORDS.contains(&ws[a]) || (a > 0 || ws[a] == "at") && ["at", "@"].contains(&ws[a])) {
        a += 1;
        if a < b && ws[a] == "at" {
            a += 1;
        }
    }
    while b > a && PAGE_WORDS.contains(&ws[b - 1]) {
        b -= 1;
    }
    if a >= b {
        return None;
    }
    let name = orig[a..b].join(" ");
    let last = ws[b - 1];
    if ROLE_NOUNS.contains(&last) || ws[a..b].iter().all(|w| GENERIC.contains(w) || PAGE_WORDS.contains(w)) {
        return None;
    }
    if !name.chars().any(|c| c.is_alphabetic()) || name.chars().count() < 2 {
        return None;
    }
    Some(name)
}

/// First words that never start a company name in "X is hiring" / "At X, we" cues.
const NOT_NAME_START: &[&str] = &[
    "we", "you", "our", "the", "this", "it", "they", "he", "she", "who", "what", "why", "your", "as", "in", "if", "at", "join", "about", "here",
    "today", "every", "each", "all", "there", "that", "these", "those", "a", "an", "and", "or", "but", "so", "how", "when", "where", "one", "i",
];

/// A capitalised name at the start of `s`: up to five capitalised (or numeric) words, with "&",
/// "and", "of" allowed between them.
fn name_at_start(s: &str) -> Option<String> {
    let mut out: Vec<&str> = vec![];
    for w in s.split_whitespace() {
        let core = w.trim_end_matches([',', '.', ':', ';', '!', '?', ')']);
        let first = core.chars().next()?;
        let connector = ["&", "and", "of", "de", "+"].contains(&core);
        if first.is_uppercase() || first.is_ascii_digit() || (connector && !out.is_empty()) {
            out.push(core);
        } else {
            break;
        }
        if out.len() >= 5 || core.len() != w.len() {
            break;
        }
    }
    while out.last().is_some_and(|w| ["&", "and", "of", "de", "+"].contains(w)) {
        out.pop();
    }
    let name = out.join(" ");
    let name = name.strip_suffix("'s").or_else(|| name.strip_suffix("’s")).unwrap_or(&name).to_string();
    let first = name.split_whitespace().next()?.to_lowercase();
    (!NOT_NAME_START.contains(&first.as_str())).then_some(name)
}

/// The employer's name in a domain ("talent@fabrikam.example.com", "www.tailspin.io").
fn name_from_host(host: &str) -> Option<String> {
    let host = host.to_ascii_lowercase();
    let labels: Vec<&str> = host.split('.').filter(|l| !l.is_empty()).collect();
    if labels.len() < 2 {
        return None;
    }
    let two = labels.len() >= 3 && SECOND_LEVEL.contains(&labels[labels.len() - 2]) && labels[labels.len() - 1].len() == 2;
    let end = labels.len() - if two { 2 } else { 1 };
    let name = labels[..end].iter().rev().find(|l| !HOST_PREFIXES.contains(l) && **l != "example")?;
    if name.len() < 3 || NOT_EMPLOYER_HOSTS.contains(name) || is_ats_word(name) || labels.iter().any(|l| is_ats_word(l)) {
        return None;
    }
    let mut c = name.chars();
    Some(c.next()?.to_uppercase().chain(c).collect())
}

/// The company a JD names: the one JD-cue scorer (`mail::company::from_jd`, shared with the
/// mission company of gmail-match-company: "About X", "Join X", "At X", "X is hiring", "X is a ...",
/// its own website or mail domain), best first, keeping the first strong or repeated candidate that is a real company
/// ([`valid_company`]: never an ATS host, a careers/sites word or a role). When no cue names one,
/// the employer's mail or website domain ("talent@fabrikam.com", "www.tailspin.io"). Pure.
pub fn company_from_jd(text: &str) -> Option<String> {
    company_hinted(text, &[])
}

/// A slogan headline as a JD's first line ("Secure Every Widget, from Edge to Cloud"): four to ten
/// mostly capitalised words, no sentence end, no company cue, not a job title.
fn slogan_like(l: &str) -> bool {
    let ws: Vec<&str> = l.split_whitespace().collect();
    let alpha: Vec<&&str> = ws.iter().filter(|w| w.chars().next().is_some_and(char::is_alphabetic)).collect();
    let caps = alpha.iter().filter(|w| w.chars().next().is_some_and(char::is_uppercase)).count();
    let lower = l.to_lowercase();
    (4..=10).contains(&ws.len())
        && !is_bullet(l)
        && !l.ends_with(['.', ':'])
        && caps * 5 >= alpha.len() * 3
        && heading_kind(l).is_none()
        && !looks_like_title(l)
        && ![" is ", " are ", "about ", "join ", " at ", "hiring", "@", "://"].iter().any(|c| lower.contains(c) || lower.starts_with(c.trim_start()))
}

/// "Fabrikam X3" -> "Fabrikam" when the tail is a product code (it has a digit: "X3", "365") and
/// "Fabrikam" also stands alone in the text.
fn trim_product(name: &str, text: &str) -> String {
    let ws: Vec<&str> = name.split_whitespace().collect();
    let code = |w: &str| w.chars().any(|c| c.is_ascii_digit());
    for k in 1..ws.len() {
        if !ws[k..].iter().all(|w| code(w)) {
            continue;
        }
        let short = ws[..k].join(" ");
        let next = ws[k];
        let Ok(rx) = Regex::new(&format!(r"\b{}\b(\s+\S+)?", regex::escape(&short))) else { continue };
        let alone = rx.captures_iter(text).any(|c| c.get(1).is_none_or(|m| m.as_str().trim() != next));
        if alone {
            return short;
        }
    }
    name.to_string()
}

/// Squashed keys a hint names: a URL's host labels and first path segments (not ATS, not generic),
/// or a job or file name as a whole.
fn hint_keys(hint: &str) -> Vec<String> {
    let mut keys = vec![];
    if let Ok(u) = url::Url::parse(hint.trim()) {
        if let Some(h) = u.host_str() {
            keys.extend(name_from_host(h).map(|n| squash(&n)));
        }
        for seg in u.path_segments().into_iter().flatten().filter(|s| !s.is_empty()).take(2) {
            let k = squash(seg);
            if k.len() >= 3 && !PAGE_WORDS.contains(&seg.to_lowercase().as_str()) && !k.chars().all(|c| c.is_ascii_digit()) {
                keys.push(k);
            }
        }
    } else {
        let k = squash(hint);
        if k.len() >= 3 {
            keys.push(k);
        }
    }
    keys
}

/// How often a name occurs as written (case-sensitive, whole words).
fn written_count(text: &str, name: &str) -> usize {
    Regex::new(&format!(r"\b{}\b", regex::escape(name))).map_or(0, |rx| rx.find_iter(text).count())
}

/// Words that start a job name but never name a company.
const HINT_NOT_NAME: &[&str] = &[
    "senior", "junior", "staff", "principal", "lead", "head", "chief", "software", "frontend", "front", "backend", "back", "fullstack", "full",
    "web", "mobile", "data", "platform", "product", "engineer", "engineering", "developer", "design", "designer", "remote", "india", "sde",
    "example", "sample", "job", "jobs",
];

/// Whether a squashed candidate matches a squashed key (either starts the other, 3+ characters).
fn key_match(cand: &str, key: &str) -> bool {
    cand.len() >= 3 && key.len() >= 3 && (key.starts_with(cand) || cand.starts_with(key))
}

/// [`company_from_jd`] with hints (the listing URL, the job or file name). Candidates come from the
/// shared cue scorer (`mail::company::from_jd`, the slogan first line left out), product suffixes
/// trimmed. First a candidate the hints name, then an "About X"/"At X, we" one, then a trusted one (strong, repeated, "About X"/"At X,
/// we", or the first linked domain's) that matches a domain the JD links to, then any trusted one,
/// then the domain itself; the earliest in the text wins a tie.
pub fn company_hinted(text: &str, hints: &[&str]) -> Option<String> {
    let mut end = text.len().min(JD_SCAN);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let full = &text[..end];
    // A slogan headline's words are not the employer: its line is left out.
    let first = full.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    let owned;
    let text = if slogan_like(first) {
        owned = full.replacen(first, "", 1);
        owned.as_str()
    } else {
        full
    };
    // An "About Northwind Labs" heading says it outright; so does "At Contoso, we ...".
    let mut headed: Vec<String> = text
        .lines()
        .map(str::trim)
        .filter(|l| heading_kind(l) == Some(SectionKind::Company))
        .filter_map(|l| l.strip_prefix("About "))
        .map(squash)
        .collect();
    static AT_WE: OnceLock<Regex> = OnceLock::new();
    for c in re(&AT_WE, r"(?m)(?:^|[.!?]\s+)At ([^\n,]{2,60}?),? we\b").captures_iter(text) {
        headed.extend(name_at_start(&c[1]).map(|n| squash(&n)));
    }
    // (name, trusted) in the scorer's order.
    let mut cands: Vec<(String, bool)> = vec![];
    for c in crate::mail::company::from_jd(text) {
        // A capitalised common noun ("Identity is the key ...") repeats in lowercase, so a repeat
        // counts only as written.
        let trusted = c.score >= 3 || (c.score >= 2 && written_count(text, &c.company) >= 2) || headed.contains(&squash(&c.company));
        if let Some(n) = valid_company(&trim_product(&c.company, text)) {
            if !cands.iter().any(|(x, _)| squash(x) == squash(&n)) {
                cands.push((n, trusted));
            }
        }
    }
    // The domains the JD links to (email and website), in order.
    static MAIL: OnceLock<Regex> = OnceLock::new();
    static WEB: OnceLock<Regex> = OnceLock::new();
    let mut hosts: Vec<(usize, String)> = re(&MAIL, r"(?i)\b[\w.+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)").captures_iter(text).map(|c| (c.get(0).map_or(0, |m| m.start()), c[1].to_string())).collect();
    hosts.extend(re(&WEB, r"(?i)(?:https?://|\bwww\.)([a-z0-9-]+(?:\.[a-z0-9-]+)+)").captures_iter(text).map(|c| {
        let h = if c[0].to_ascii_lowercase().starts_with("www.") { format!("www.{}", &c[1]) } else { c[1].to_string() };
        (c.get(0).map_or(0, |m| m.start()), h)
    }));
    hosts.sort();
    let domain_names: Vec<String> = hosts.iter().filter_map(|(_, h)| name_from_host(h).and_then(|n| valid_company(&n))).collect();
    let domain_keys: Vec<String> = domain_names.iter().map(|n| squash(n)).collect();
    // A hint's or a linked domain's own name, as the text writes it (capitalised), is a candidate
    // too: "Contoso.fi" for contoso.fi or "Contoso-fi-Senior-Frontend-Engineer".
    let add_named = |cands: &mut Vec<(String, bool)>, k: &str, trusted: bool| {
        let found = text
            .split(|c: char| c.is_whitespace() || ",;:()\"'".contains(c))
            .map(|w| w.trim_end_matches(['.', '!', '?']))
            .find(|w| {
                let q = squash(w);
                // The name starts the key, never a role word.
                w.chars().next().is_some_and(char::is_uppercase) && q.len() >= 3 && key_match(&q, k) && !HINT_NOT_NAME.contains(&q.as_str())
            });
        if let Some(n) = found.and_then(valid_company) {
            match cands.iter_mut().find(|(x, _)| squash(x) == squash(&n)) {
                Some(c) => c.1 |= trusted,
                None => cands.push((n, trusted)),
            }
        }
    };
    let hint_keys_all: Vec<String> = hints.iter().filter(|h| !h.trim().is_empty()).flat_map(|h| hint_keys(h)).collect();
    for k in &hint_keys_all {
        add_named(&mut cands, k, false);
    }
    // The first domain the JD links to is usually the employer's own, unless a heading or an
    // "At X, we" already names the employer.
    for (i, k) in domain_keys.iter().enumerate() {
        add_named(&mut cands, k, i == 0 && headed.is_empty());
    }
    let pos = |n: &str| text.find(n).unwrap_or(usize::MAX);
    // Earliest in the text; at the same place, the longer name ("Zenith Global" over "Zeta").
    let earliest = |v: Vec<&(String, bool)>| v.into_iter().min_by_key(|(n, _)| (pos(n), std::cmp::Reverse(n.len()))).map(|(n, _)| n.clone());
    let named = |keys: &[String], n: &str| keys.iter().any(|k| key_match(&squash(n), k));
    // The hint that names the most of a candidate wins ("Zenith Global" over "Zeta" for
    // "Zeta-Global-Senior-Software-Engineer"), then the earliest.
    if let Some((n, _)) = cands.iter().filter(|(n, _)| named(&hint_keys_all, n)).min_by_key(|(n, _)| (std::cmp::Reverse(squash(n).len()), pos(n))) {
        return Some(n.clone());
    }
    // A heading ("About Northwind Labs") or "At Northwind Labs, we" names the employer outright.
    if let Some(n) = earliest(cands.iter().filter(|(n, _)| headed.contains(&squash(n))).collect()) {
        return Some(n);
    }
    if let Some(n) = earliest(cands.iter().filter(|(n, t)| *t && named(&domain_keys, n)).collect()) {
        return Some(n);
    }
    if let Some((n, _)) = cands.iter().find(|(_, t)| *t) {
        return Some(n.clone());
    }
    let mut votes: Vec<(String, usize)> = vec![];
    for n in domain_names {
        match votes.iter_mut().find(|v| v.0 == n) {
            Some(v) => v.1 += 1,
            None => votes.push((n, 1)),
        }
    }
    votes.into_iter().max_by_key(|v| v.1).map(|v| v.0)
}

/// Whether a word or name is an applicant-tracking system or job board ("Rippling", "Greenhouse").
pub fn is_ats_name(s: &str) -> bool {
    s.split_whitespace().any(is_ats_word)
}

// ------------------------------------------------------------------ metadata

const TITLE_NOUNS: &[&str] = &[
    "engineer", "developer", "designer", "manager", "lead", "architect", "analyst", "scientist", "intern", "specialist", "consultant", "director",
    "programmer", "sde", "swe", "administrator", "tester", "researcher",
];

fn looks_like_title(l: &str) -> bool {
    let lower = l.to_lowercase();
    words(l) <= 10 && !is_bullet(l) && !l.ends_with('.') && TITLE_NOUNS.iter().any(|n| contains_phrase(&lower, n) || contains_phrase(&lower, &format!("{n}s")))
}

/// A page or API title without the board's decoration: "Job Application for X at Y" gives
/// ("X", Some("Y")); "X | LinkedIn" gives ("X", None).
fn split_title(t: &str) -> (String, Option<String>) {
    let mut t = collapse(t);
    for p in ["job application for ", "application for ", "apply for ", "job: ", "careers - "] {
        if t.to_lowercase().starts_with(p) {
            t = t[p.len()..].to_string();
        }
    }
    let parts: Vec<String> = t
        .split(" | ")
        .flat_map(|s| s.split(" — "))
        .flat_map(|s| s.split(" – "))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .filter(|s| !s.split_whitespace().any(is_ats_word) && !PAGE_WORDS.contains(&s.to_lowercase().as_str()))
        .collect();
    let mut head = parts.first().cloned().unwrap_or(t.clone());
    let mut company = parts.get(1).cloned();
    if let Some(i) = head.rfind(" at ") {
        let right = head[i + 4..].trim();
        if words(right) <= 5 && right.chars().next().is_some_and(|c| c.is_uppercase()) {
            company = Some(right.to_string());
            head = head[..i].trim().to_string();
        }
    }
    (head, company)
}

fn label_value(raw: &str, labels: &str) -> Option<String> {
    let rx = Regex::new(&format!(r"(?im)^\s*(?:{labels})\s*[:\-–]\s*(.{{2,80}})$")).ok()?;
    rx.captures(raw).map(|c| collapse(&c[1])).filter(|v| !v.is_empty())
}

fn years_in(text: &str) -> Option<String> {
    static YRS: OnceLock<Regex> = OnceLock::new();
    let rx = re(&YRS, r"(?i)\b(\d{1,2})\s*(\+|plus)?\s*(?:(?:-|–|to)\s*(\d{1,2})\s*\+?\s*)?(?:years?|yrs?)\b");
    for line in text.lines() {
        let lower = line.to_lowercase();
        if !(lower.contains("experience") || lower.contains(" exp") || lower.contains("background") || lower.contains("track record")) {
            continue;
        }
        if let Some(c) = rx.captures(line) {
            let a: u32 = c[1].parse().ok()?;
            if a == 0 || a > 30 {
                continue;
            }
            return Some(match (c.get(3), c.get(2)) {
                (Some(b), _) => format!("{a}-{} years", b.as_str()),
                (None, Some(_)) => format!("{a}+ years"),
                (None, None) => format!("{a} years"),
            });
        }
    }
    None
}

/// "₹25-35 LPA", "INR 18 to 24 lakhs": an Indian range the salary reader may leave unread.
fn lpa_salary(line: &str) -> Option<Salary> {
    static LPA: OnceLock<Regex> = OnceLock::new();
    let rx = re(&LPA, r"(?i)(?:₹|inr|rs\.?)?\s*(\d{1,3}(?:\.\d+)?)\s*(?:lpa|l)?\s*(?:-|–|to)\s*(?:₹|inr|rs\.?)?\s*(\d{1,3}(?:\.\d+)?)\s*(?:lpa|lakhs?|lacs?|l\b)");
    let c = rx.captures(line)?;
    let a: f64 = c[1].parse().ok()?;
    let b: f64 = c[2].parse().ok()?;
    (a > 0.0 && b >= a).then(|| Salary { min: (a * 100_000.0).round() as u64, max: (b * 100_000.0).round() as u64, currency: "INR".into() })
}

fn salary_of(raw: &str) -> (Option<Salary>, Option<String>) {
    for line in raw.lines() {
        let l = collapse(line);
        if !l.chars().any(|c| c.is_ascii_digit()) {
            continue;
        }
        if let Some(s) = salary_in_text(&l).or_else(|| lpa_salary(&l)) {
            return (Some(s), Some(l.chars().take(160).collect()));
        }
    }
    (None, None)
}

fn workplace_in(raw: &str) -> Option<String> {
    // Short label lines first ("Hybrid (Pune, IN)", "Full-time · Remote", "Workplace: On-site").
    for line in raw.lines().map(collapse) {
        let lower = line.to_lowercase();
        if !is_bullet(&line) && (words(&line) <= 5 || lower.starts_with("location") || lower.starts_with("workplace")) {
            if let Some(w) = workplace_of(&line) {
                return Some(w.into());
            }
        }
    }
    static PH: OnceLock<Regex> = OnceLock::new();
    let rx = re(
        &PH,
        r"(?i)\b(hybrid)\b|\b(fully remote|remote[- ]first|100% remote|remote role|remote position|remote job|work from home|work remotely|remote \()|\b(on[- ]?site|in[- ]office|work from office)\b",
    );
    rx.captures(raw).map(|c| if c.get(1).is_some() { "hybrid" } else if c.get(2).is_some() { "remote" } else { "onsite" }.to_string())
}

fn location_in(raw: &str) -> Option<String> {
    if let Some(v) = label_value(raw, r"(?:job |work |office )?locations?") {
        return Some(v);
    }
    let lines: Vec<String> = raw.lines().map(collapse).filter(|l| !l.is_empty()).collect();
    let tail = lines.len().saturating_sub(12);
    let near_top = lines.iter().take(15);
    let near_end = lines.iter().skip(tail);
    near_end.chain(near_top).find(|l| tail_candidate(l) && is_place(l) && workplace_of(l).is_none()).cloned().or_else(|| {
        // "Hybrid (Pune, Maharashtra, IN)": the place inside.
        lines.iter().filter(|l| tail_candidate(l)).find_map(|l| {
            let inner = l.split_once('(')?.1.trim_end_matches(')').trim();
            is_place(inner).then(|| inner.to_string())
        })
    })
}

/// The JD's metadata. `title` and `company` are the source's (an API or the page), used first
/// when they are real; the text fills in the rest.
pub fn metadata(raw: &str, title: Option<&str>, company: Option<&str>) -> JdMeta {
    metadata_hinted(raw, title, company, &[])
}

/// [`metadata`] with company hints (the listing URL, the job or file name; see [`company_hinted`]).
pub fn metadata_hinted(raw: &str, title: Option<&str>, company: Option<&str>, hints: &[&str]) -> JdMeta {
    let cleaned = clean(raw).text;
    let (title, title_company) = match title.map(split_title).filter(|(t, _)| !t.is_empty()) {
        Some((t, c)) => (Some(t), c),
        None => match cleaned.lines().take(5).map(str::trim).find(|l| looks_like_title(l)).map(split_title) {
            Some((t, c)) => (Some(t), c),
            None => (None, None),
        },
    };
    let company = company.and_then(valid_company).or_else(|| title_company.as_deref().and_then(valid_company)).or_else(|| company_hinted(&cleaned, hints));
    let employment_type = employment_of(raw).map(|(_, t)| t.to_string());
    let (salary, salary_text) = salary_of(raw);
    JdMeta {
        title,
        company,
        location: location_in(raw),
        workplace: workplace_in(raw),
        employment_type,
        salary,
        salary_text,
        years: years_in(raw),
    }
}

/// The clean role title of a listing or JD title (jd-title-headline D2): the job's own role words
/// with the company (`company`, and its legal suffixes), job-board and recruiter prefixes, location
/// and region tails, req ids and team or product tails removed. Role words keep their casing and
/// order, levels included ("II", "SDE3", "Sr."). Board names come from this module's own list.
/// None when the result is empty, longer than 80 characters, or still contains the company.
///
/// Owner: the `clean` stream (contract.md).
pub fn role_title(title: &str, company: Option<&str>) -> Option<String> {
    let core = company.map(company_core).filter(|c| c.chars().count() >= 2);
    let core = core.as_deref();
    // Invisible format characters (soft hyphen, zero-width) would hide a rank from the headline.
    let title: String = title.chars().filter(|c| !crate::ai::assist::is_format_char(*c)).collect();
    let mut s = tidy_role(&strip_req_ids(&collapse(&title)));
    s = strip_board_prefix(&s);
    if let Some(c) = core {
        s = strip_company_prefix(&s, c);
    }
    s = strip_recruiter_prefix(&s);
    s = strip_at_company(&s, core);
    // Tails first, so a separator inside a place parenthetical ("(Remote - India)") never splits segments.
    s = strip_place_brackets(&s);
    s = keep_role_segment(&s, core);
    s = tidy_role(&strip_role_tails(&s));
    let named = core.is_some_and(|c| contains_word_ci(&s, c));
    // A phrase with no role noun or level ("The world's first AI-native EOS") is a tagline, not a role.
    let names_a_role = has_role_noun(&s) || s.split_whitespace().any(|w| is_level(w) || crate::core::headline::is_role_noun(w.trim_matches(|c: char| !c.is_alphanumeric())));
    (!s.is_empty() && names_a_role && s.chars().count() <= 80 && !named).then_some(s)
}

/// Nouns that make a phrase a role ("Engineer", "Developer" …); plurals and German compounds count.
const ROLE_TITLE_NOUNS: &[&str] = &[
    "engineer", "developer", "designer", "architect", "manager", "lead", "scientist", "analyst", "consultant", "specialist", "administrator",
    "admin", "programmer", "researcher", "director", "head", "officer", "intern", "associate", "coordinator", "representative", "writer",
    "editor", "owner", "strategist", "technician", "tester", "advocate", "evangelist", "recruiter", "accountant", "marketer", "advisor",
    "adviser", "partner", "executive", "agent", "assistant", "producer", "artist", "animator", "instructor", "teacher", "trainer", "expert",
    "generalist", "operator", "planner", "president", "vp", "chief", "cto", "ceo", "cfo", "coo", "cpo", "ciso", "sre", "swe", "sdet", "member",
    "fellow", "maintainer", "auditor", "counsel", "attorney", "lawyer", "ingenieur", "berater", "leiter", "entwickler", "entwicklerin",
];
/// Words that, before "Recruiting"/"Careers", make it part of the role ("Senior Recruiting Coordinator").
const ROLE_MODIFIERS: &[&str] = &[
    "senior", "sr", "junior", "jr", "staff", "principal", "lead", "head", "chief", "campus", "university", "technical", "tech", "executive",
    "talent", "global", "regional", "corporate", "it", "graduate",
];
/// Job boards whose name can lead a listing title (from [`crate::mail::tracking`]'s generic domains,
/// without mail hosts and names that are also ordinary words).
const ROLE_BOARDS: &[&str] = &[
    "linkedin", "indeed", "glassdoor", "naukri", "naukri.com", "wellfound", "angellist", "angel.co", "himalayas", "ziprecruiter", "simplyhired",
    "otta", "instahyre", "cutshort", "iimjobs", "foundit", "remotive", "remoteok", "remote ok", "weworkremotely", "we work remotely",
    "builtin", "built in", "careerbuilder", "jobright", "jobright.ai", "jooble", "adzuna", "workatastartup", "work at a startup",
    "y combinator", "ycombinator", "toptal", "upwork", "stackoverflow", "stack overflow",
];
/// Words a recruiter or board puts after its name ("LinkedIn Jobs", "Tallowbrook Recruiting").
const RECRUITER_WORDS: &[&str] = &["jobs", "job", "careers", "career", "recruiting", "hiring"];
/// A segment made only of these words is a "we are hiring" banner.
const HIRING_WORDS: &[&str] = &[
    "we", "re", "are", "is", "now", "hiring", "urgent", "urgently", "jobs", "job", "careers", "career", "opening", "openings", "apply",
    "recruiting", "vacancy",
];
/// Legal suffixes of a company name.
const LEGAL_WORDS: &[&str] = &[
    "pvt", "private", "ltd", "limited", "inc", "incorporated", "llc", "llp", "gmbh", "plc", "pte", "corp", "corporation", "co", "ag", "bv",
    "sas", "srl", "oy", "ab",
];
/// Place and region words (only ever stripped in tail position, a separated segment or parentheses).
const PLACE_WORDS: &[&str] = &[
    "remote", "hybrid", "onsite", "on", "site", "office", "wfh", "worldwide", "anywhere", "global", "international", "apac", "emea", "latam",
    "na", "eu", "us", "usa", "uk", "in", "amer", "americas", "namer", "europe", "asia", "africa", "anz", "mena", "dach", "nordics", "benelux",
    "north", "south", "east", "west", "central", "america", "pacific", "india", "germany", "canada", "australia", "singapore", "netherlands",
    "france", "spain", "ireland", "poland", "portugal", "brazil", "mexico", "japan", "israel", "uae", "sweden", "switzerland", "austria",
    "italy", "belgium", "denmark", "norway", "finland", "argentina", "colombia", "chile", "philippines", "indonesia", "vietnam", "malaysia",
    "thailand", "korea", "china", "hong", "kong", "taiwan", "nigeria", "kenya", "egypt", "united", "states", "kingdom", "emirates", "arab",
    "new", "zealand", "czech", "romania", "ukraine", "turkey", "pakistan", "bangladesh", "sri", "lanka", "bengaluru", "bangalore", "mumbai",
    "delhi", "ncr", "gurgaon", "gurugram", "noida", "pune", "hyderabad", "chennai", "kolkata", "ahmedabad", "jaipur", "kochi", "chandigarh",
    "indore", "london", "berlin", "munich", "hamburg", "frankfurt", "amsterdam", "paris", "dublin", "toronto", "vancouver", "montreal",
    "york", "nyc", "san", "francisco", "sf", "bay", "area", "seattle", "austin", "boston", "chicago", "los", "angeles", "denver", "atlanta",
    "miami", "dallas", "sydney", "melbourne", "tokyo", "tel", "aviv", "lisbon", "madrid", "barcelona", "warsaw", "krakow", "zurich",
    "stockholm", "copenhagen", "oslo", "helsinki", "vienna", "prague", "dubai", "abu", "dhabi", "riyadh", "cairo", "lagos", "nairobi",
    "sao", "paulo", "buenos", "aires", "bogota", "city", "jakarta", "manila", "seoul", "shanghai", "beijing", "ca", "ny", "tx", "wa", "ma",
];
/// Words that may sit beside places ("Remote, US only", "EU time zone").
const PLACE_FILLER: &[&str] = &["and", "or", "only", "based", "first", "time", "zone", "timezone", "friendly", "from", "work", "home", "the", "est", "pst", "cet", "ist", "utc", "gmt"];
/// Gender markers ("(m/w/d)", "(all genders)").
const GENDER_WORDS: &[&str] = &["m", "w", "d", "f", "x", "h", "div", "all", "genders", "gender", "gn", "mwd", "fmd", "mfd", "wmd"];

fn lc_words(s: &str) -> Vec<String> {
    s.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect()
}

fn is_role_noun(w: &str) -> bool {
    let w = w.to_lowercase();
    let w = w.trim_matches(|c: char| !c.is_alphanumeric());
    let one = w.strip_suffix('s').unwrap_or(w);
    ROLE_TITLE_NOUNS.contains(&w) || ROLE_TITLE_NOUNS.contains(&one) || ["entwickler", "entwicklerin", "ingenieur", "ingenieurin"].iter().any(|g| w.ends_with(g))
}

fn has_role_noun(s: &str) -> bool {
    lc_words(s).iter().any(|w| is_role_noun(w))
}

/// Every word is in `set` (with optional `filler` words), and at least one is from `set`.
fn only_words(s: &str, set: &[&str], filler: &[&str]) -> bool {
    let ws = lc_words(s);
    ws.iter().any(|w| set.contains(&w.as_str())) && ws.iter().all(|w| set.contains(&w.as_str()) || filler.contains(&w.as_str()))
}

fn is_place_words(s: &str) -> bool {
    only_words(s, PLACE_WORDS, PLACE_FILLER)
}

fn is_gender(s: &str) -> bool {
    only_words(s, GENDER_WORDS, &[])
}

fn is_level(s: &str) -> bool {
    static LEVEL: OnceLock<Regex> = OnceLock::new();
    re(&LEVEL, r"^(?:[IV]{1,4}|(?i:L|E|IC|P|M|T|SDE|SWE|Level|Grade|Band)\s?-?\d{1,2})$").is_match(s.trim())
}

/// `s` starts with `p` (ASCII case-insensitive) at a word boundary: the rest.
fn strip_prefix_ci<'a>(s: &'a str, p: &str) -> Option<&'a str> {
    let head = s.get(..p.len())?;
    let rest = &s[p.len()..];
    (head.eq_ignore_ascii_case(p) && !rest.starts_with(|c: char| c.is_alphanumeric())).then_some(rest)
}

fn contains_word_ci(s: &str, w: &str) -> bool {
    let (s, w) = (s.to_lowercase(), w.to_lowercase());
    s.match_indices(&w).any(|(i, _)| {
        let before = s[..i].chars().next_back().is_none_or(|c| !c.is_alphanumeric());
        let after = s[i + w.len()..].chars().next().is_none_or(|c| !c.is_alphanumeric());
        before && after
    })
}

/// The company without its legal suffixes ("Northwind Technologies India Pvt Ltd" -> "Northwind Technologies India").
fn company_core(c: &str) -> String {
    let mut ws: Vec<&str> = c.split_whitespace().collect();
    while ws.len() > 1 && ws.last().is_some_and(|w| LEGAL_WORDS.contains(&w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase().as_str())) {
        ws.pop();
    }
    ws.join(" ").trim_end_matches(|c: char| c == ',' || c == '.' || c == '&' || c.is_whitespace()).to_string()
}

fn trim_seps(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || "-|:,\u{2014}\u{2013}\u{00b7}\u{2022}/".contains(c))
}

fn tidy_role(s: &str) -> String {
    static EMPTY: OnceLock<Regex> = OnceLock::new();
    let s = re(&EMPTY, r"\(\s*\)|\[\s*\]").replace_all(s, "");
    trim_seps(&collapse(&s)).to_string()
}

/// Drop leading words in `set` (and separators) while something is left.
fn strip_lead_words(s: &str, set: &[&str]) -> String {
    let mut s = trim_seps(s).to_string();
    loop {
        let Some((first, rest)) = s.split_once(' ') else { return s };
        let w = first.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
        if !set.contains(&w.as_str()) || trim_seps(rest).is_empty() {
            return s;
        }
        s = trim_seps(rest).to_string();
    }
}

fn strip_req_ids(s: &str) -> String {
    static REQ: OnceLock<Regex> = OnceLock::new();
    let r = re(
        &REQ,
        r"(?i)\b(?:req(?:uisition)?|job)\s*(?:id|#|no\.?|number)?\s*[:#]?\s*[a-z]{0,4}[-_]?\d{3,}\b|#\d+\b|\b(?:r|jr|req|job)[-_]?\d{4,}\b|\b\d{5,}\b",
    );
    r.replace_all(s, "").into_owned()
}

fn strip_board_prefix(s: &str) -> String {
    for b in ROLE_BOARDS {
        if let Some(rest) = strip_prefix_ci(s, b) {
            let rest = strip_lead_words(rest, RECRUITER_WORDS);
            if has_role_noun(&rest) {
                return rest;
            }
        }
    }
    s.to_string()
}

/// "<Company> [legal suffix, place …] [-|:] <role>" -> "<role>".
fn strip_company_prefix(s: &str, core: &str) -> String {
    let Some(rest) = strip_prefix_ci(s, core) else { return s.to_string() };
    let rest = match sep_re().find(rest) {
        Some(m) if !has_role_noun(&rest[..m.start()]) => &rest[m.end()..],
        _ => rest,
    };
    let rest = strip_lead_words(&strip_lead_words(rest, LEGAL_WORDS), RECRUITER_WORDS);
    if has_role_noun(&rest) || (!rest.is_empty() && !rest.eq_ignore_ascii_case(s)) { rest } else { s.to_string() }
}

/// "Tallowbrook Recruiting SDE3 …" -> "SDE3 …": a short capitalised name, then a recruiter word, then the role.
fn strip_recruiter_prefix(s: &str) -> String {
    let ws: Vec<&str> = s.split(' ').collect();
    let bare = |w: &str| w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
    for k in 1..ws.len().saturating_sub(1).min(5) {
        if !["recruiting", "careers", "jobs", "hiring"].contains(&bare(ws[k]).as_str()) {
            continue;
        }
        let next = bare(ws[k + 1]);
        let name_ok = ws[..k].iter().all(|w| {
            w.starts_with(|c: char| c.is_uppercase() || c.is_ascii_digit()) && !is_role_noun(w) && !ROLE_MODIFIERS.contains(&bare(w).as_str())
        });
        if name_ok && !is_role_noun(&next) && !ROLE_MODIFIERS.contains(&next.as_str()) {
            return trim_seps(&ws[k + 1..].join(" ")).to_string();
        }
        break;
    }
    s.to_string()
}

/// "<role> at <Company>" -> "<role>".
fn strip_at_company(s: &str, core: Option<&str>) -> String {
    let lower = s.to_ascii_lowercase();
    let Some(i) = lower.rfind(" at ").or_else(|| lower.rfind(" @ ")) else { return s.to_string() };
    let (before, after) = (&s[..i], s[i + 4..].trim());
    let company_like = core.is_some_and(|c| strip_prefix_ci(after, c).is_some())
        || after.split_whitespace().all(|w| w.starts_with(|c: char| c.is_uppercase() || c.is_ascii_digit()));
    if has_role_noun(before) && company_like && !after.is_empty() { before.to_string() } else { s.to_string() }
}

fn sep_re() -> &'static Regex {
    static SEP: OnceLock<Regex> = OnceLock::new();
    re(&SEP, r"\s+-\s+|\s*[|\u{2014}\u{2013}\u{00b7}\u{2022}]\s*|:\s+")
}

/// Split on " - ", "|", "—", ":" …; drop company, board, banner and place segments, keep the first
/// segment with a role noun (and a level after it), or every segment left when none has one.
fn keep_role_segment(s: &str, core: Option<&str>) -> String {
    let mut parts: Vec<(&str, &str)> = vec![];
    let mut last = 0;
    let mut sep = "";
    for m in sep_re().find_iter(s) {
        parts.push((sep, &s[last..m.start()]));
        sep = m.as_str();
        last = m.end();
    }
    parts.push((sep, &s[last..]));
    let keep: Vec<(&str, &str)> = parts
        .into_iter()
        .filter(|(_, t)| {
            let t = t.trim();
            let lw = lc_words(t);
            let noun = has_role_noun(t);
            let company = core.is_some_and(|c| strip_prefix_ci(t, c).is_some()) || lw.iter().any(|w| LEGAL_WORDS.contains(&w.as_str()) && w != "co");
            let board = ROLE_BOARDS.iter().any(|b| strip_prefix_ci(t, b).is_some_and(|r| only_words(r, RECRUITER_WORDS, &[]) || r.trim().is_empty()));
            !t.is_empty() && !is_place_words(t) && !is_gender(t) && !board && !only_words(t, HIRING_WORDS, &[]) && !(company && !noun)
        })
        .collect();
    let Some(first) = keep.iter().position(|(_, t)| has_role_noun(t)) else {
        return keep.iter().map(|(sep, t)| format!("{sep}{t}")).collect::<String>();
    };
    let mut out = keep[first].1.to_string();
    for (sep, t) in &keep[first + 1..] {
        if !is_level(t) {
            break;
        }
        out.push_str(sep);
        out.push_str(t);
    }
    out
}

/// The trailing "(…)" or "[…]": (base, inner).
fn bracket_tail(s: &str) -> Option<(&str, &str)> {
    let close = s.chars().next_back().filter(|c| *c == ')' || *c == ']')?;
    let open = if close == ')' { '(' } else { '[' };
    let mut depth = 0;
    for (i, c) in s.char_indices().rev() {
        if c == close {
            depth += 1;
        } else if c == open {
            depth -= 1;
            if depth == 0 {
                return Some((s[..i].trim_end(), &s[i + 1..s.len() - 1]));
            }
        }
    }
    None
}

/// The last ", " tail outside brackets: (base, tail).
fn comma_tail(s: &str) -> Option<(&str, &str)> {
    let mut depth = 0i32;
    for (i, c) in s.char_indices().rev() {
        match c {
            ')' | ']' => depth += 1,
            '(' | '[' => depth -= 1,
            ',' if depth == 0 => return Some((s[..i].trim_end(), s[i + 1..].trim())),
            _ => {}
        }
    }
    None
}

/// Location, gender and "Role in <place>" tails (repeatedly), then one team or product tail, kept
/// when it is a level or stripping it would leave no role noun.
/// Trailing parentheticals that hold only places or a gender marker ("(Remote - India)", "(m/w/d)").
fn strip_place_brackets(s: &str) -> String {
    let mut s = s.trim().to_string();
    while let Some((base, inner)) = bracket_tail(&s) {
        if base.is_empty() || !(is_place_words(inner) || is_gender(inner)) {
            break;
        }
        s = base.trim().to_string();
    }
    s
}

fn strip_role_tails(s: &str) -> String {
    let mut s = s.trim().to_string();
    loop {
        if let Some((base, inner)) = bracket_tail(&s) {
            if !base.is_empty() && (is_place_words(inner) || is_gender(inner) || inner.trim().is_empty()) {
                s = base.to_string();
                continue;
            }
        }
        if let Some((base, tail)) = comma_tail(&s) {
            if !base.is_empty() && is_place_words(tail) {
                s = base.to_string();
                continue;
            }
        }
        if let Some(base) = strip_in_place(&s) {
            s = base;
            continue;
        }
        if let Some((base, last)) = s.rsplit_once(' ') {
            let prev = base.rsplit(' ').next().unwrap_or(base);
            if is_place_words(last) && (is_role_noun(prev) || is_level(prev)) {
                s = base.to_string();
                continue;
            }
        }
        break;
    }
    if let Some((base, inner)) = bracket_tail(&s) {
        if !is_level(inner) && has_role_noun(base) {
            return base.to_string();
        }
    } else if let Some((base, tail)) = comma_tail(&s) {
        if !is_level(tail) && !has_role_noun(tail) && has_role_noun(base) {
            return base.to_string();
        }
    }
    s
}

/// "… Role in Bengaluru" / "… Engineer in London" -> the role ("in Test" stays).
fn strip_in_place(s: &str) -> Option<String> {
    let i = s.to_ascii_lowercase().rfind(" in ")?;
    let (before, after) = (s[..i].trim_end(), s[i + 4..].trim());
    let (head, last) = before.rsplit_once(' ').unwrap_or(("", before));
    let role_word = ["role", "position", "opening", "vacancy", "job"].contains(&last.to_lowercase().as_str());
    let named = !after.is_empty()
        && after.split_whitespace().count() <= 3
        && after.split_whitespace().all(|w| w.starts_with(|c: char| c.is_uppercase()));
    if role_word && has_role_noun(head) && (is_place_words(after) || named) {
        return Some(head.to_string());
    }
    (is_place_words(after) && has_role_noun(before)).then(|| before.to_string())
}

/// The default mission name: "<role> · <company>" when both are known (jd-title-headline D6), else
/// "<Company> <Title>" (or the title alone).
pub fn default_name(m: &JdMeta) -> Option<String> {
    let title = m.title.as_deref()?;
    if let Some(n) = role_company_name(Some(title), m.company.as_deref()) {
        return Some(n);
    }
    let p = JobPosting { title: Some(title.to_string()), company: m.company.clone(), ..Default::default() };
    Some(crate::fetch::job_name(&p)).filter(|n| !n.is_empty())
}

/// "<role> · <company>" (jd-title-headline D6) when the title cleans into a role and the company is
/// known; None otherwise (the caller keeps its own naming).
pub fn role_company_name(title: Option<&str>, company: Option<&str>) -> Option<String> {
    let company = company.map(collapse).filter(|c| !c.is_empty())?;
    let role = role_title(title?, Some(&company))?;
    Some(format!("{role} · {company}").chars().take(120).collect::<String>().trim().to_string())
}

/// Clean a JD and read its metadata.
pub fn intake(raw: &str, title: Option<&str>, company: Option<&str>) -> Intake {
    intake_hinted(raw, title, company, &[])
}

/// [`intake`] with company hints (the listing URL, the job or file name).
pub fn intake_hinted(raw: &str, title: Option<&str>, company: Option<&str>, hints: &[&str]) -> Intake {
    let mut cleaned = clean(raw);
    if cleaned.text.trim().is_empty() {
        // Nothing but chrome: keep the text as it was rather than lose it.
        cleaned = Cleaned { text: raw.trim().to_string(), removed: vec![] };
    }
    Intake { raw: raw.to_string(), meta: metadata_hinted(raw, title, company, hints), cleaned }
}

/// Clean a fetched posting in place: the text cleaned, the title without board decoration, the
/// company real (the API's or the page's when it is not an ATS, else the JD's). Returns the intake
/// (the raw text and what was removed) for [`save_original`].
pub fn polish_posting(p: &mut JobPosting) -> Intake {
    let url = p.url.clone();
    let i = intake_hinted(&p.text, p.title.as_deref(), p.company.as_deref(), &[url.as_str()]);
    p.text = i.cleaned.text.clone();
    if i.meta.title.is_some() {
        p.title = i.meta.title.clone();
    }
    p.company = i.meta.company.clone();
    i
}

// ------------------------------------------------------------------ storage

fn beside(jd_file: &Path, ext: Option<&str>) -> Option<PathBuf> {
    let dir = jd_file.parent()?.join(".raw");
    Some(match ext {
        None => dir.join(jd_file.file_name()?),
        Some(e) => dir.join(format!("{}.{e}", jd_file.file_stem()?.to_string_lossy())),
    })
}

/// Where the original of `jobs/<name>.txt` is kept: `jobs/.raw/<name>.txt`.
pub fn raw_path(jd_file: &Path) -> Option<PathBuf> {
    beside(jd_file, None)
}

/// The sidecar of `jobs/<name>.txt`: `jobs/.raw/<name>.json`.
pub fn sidecar_path(jd_file: &Path) -> Option<PathBuf> {
    beside(jd_file, Some("json"))
}

/// Keep the original beside the cleaned JD (only when cleaning changed it; a stale copy from an
/// earlier build of the same name is removed) and the sections, metadata and removed lines.
pub fn save_original(jd_file: &Path, i: &Intake) -> std::io::Result<()> {
    let (Some(raw), Some(side)) = (raw_path(jd_file), sidecar_path(jd_file)) else { return Ok(()) };
    if let Some(dir) = raw.parent() {
        std::fs::create_dir_all(dir)?;
    }
    if i.changed() {
        std::fs::write(&raw, &i.raw)?;
    } else if raw.exists() {
        std::fs::remove_file(&raw)?;
    }
    let stored = Stored { meta: i.meta.clone(), sections: sections(&i.cleaned.text), removed: i.cleaned.removed.clone() };
    std::fs::write(side, serde_json::to_vec_pretty(&stored).map_err(std::io::Error::other)?)
}

/// The sidecar saved with a JD, if any.
pub fn load_stored(jd_file: &Path) -> Option<Stored> {
    serde_json::from_slice(&std::fs::read(sidecar_path(jd_file)?).ok()?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phrases_match_whole_words() {
        assert!(contains_phrase("perks & benefits", "benefits"));
        assert!(!contains_phrase("benefitsx", "benefits"));
        assert!(contains_phrase("why join us", "why join"));
    }

    #[test]
    fn hosts_name_the_employer() {
        assert_eq!(name_from_host("careers.northwind.co.uk").as_deref(), Some("Northwind"));
        assert_eq!(name_from_host("boards.greenhouse.io"), None);
        assert_eq!(name_from_host("ats.rippling.com"), None);
    }
}
