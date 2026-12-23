//! Stage 3 of the matching pipeline: 8 features per listing, each in [0, 1].
//!
//! | Feature | 1.0 means | Missing data |
//! |---|---|---|
//! | skill coverage | the profile has every skill the listing names (more named skills, more confident) | no known skills named |
//! | must-have coverage | the profile has every skill the title or a requirement sentence names | nothing required |
//! | seniority fit | the title's level is in the preferred range (or the profile's level) | no level in the title or no target |
//! | title similarity | the title matches one of the profile's titles (TF-IDF cosine) | no title or no profile titles |
//! | location / remote fit | remote and remote is welcome, or on site in a chosen place | place not stated, no places chosen |
//! | recency | posted within the last week; halves every 30 days after that | no date, or no clock |
//! | watchlist / company | the company is on the watchlist | not on the watchlist |
//! | source quality | a company's own ATS board with a full description | no source and no description |
//!
//! Missing data always gives [`NEUTRAL`] (0.5) and never panics. Everything is computed from the
//! listing, the profile and the preferences only.

use crate::jobsearch::Listing;
use crate::keywords::{term_in, JdAnalysis, Lexicon};
use crate::matching::eligibility::{self, UserRegions, Verdict};
use crate::matching::filter::{location_says_remote, place_matches, seniority_of, tokens};
use crate::matching::synonyms::normalise_title;
use crate::matching::preferences::{Level, Preferences};
use crate::matching::semantic::{cosine, Tfidf};
use serde::Serialize;
use std::collections::HashSet;

/// The value of a feature that has no data to go on.
pub const NEUTRAL: f64 = 0.5;

/// Evidence (in keyword weight) needed before skill coverage is trusted at face value; less pulls
/// the coverage toward [`NEUTRAL`].
const SKILL_PRIOR: f64 = 4.0;
/// Recency: listings this fresh (days) are fully fresh; after that the value halves every
/// `RECENCY_HALF_LIFE` days.
const RECENCY_FRESH_DAYS: f64 = 7.0;
const RECENCY_HALF_LIFE: f64 = 30.0;
/// A description this long (characters) counts as complete for source quality.
const FULL_DESCRIPTION: f64 = 400.0;
/// Profile lines longer than this (words) are prose, not titles.
const MAX_TITLE_WORDS: usize = 10;

/// Words that make a short profile line a job title.
const TITLE_WORDS: &[&str] = &[
    "engineer", "developer", "designer", "manager", "scientist", "lead", "architect", "sre", "devops", "analyst", "researcher", "director", "intern",
    "programmer", "consultant",
];

/// The 8 features of one listing, each in [0, 1].
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Features {
    pub skill_coverage: f64,
    pub must_have_coverage: f64,
    pub seniority_fit: f64,
    pub title_similarity: f64,
    pub location_fit: f64,
    pub recency: f64,
    pub company_preference: f64,
    pub source_quality: f64,
}

impl Features {
    /// (field name, value) for every feature, in the same order as
    /// [`crate::matching::preferences::Weights::as_array`].
    pub fn as_array(&self) -> [(&'static str, f64); 8] {
        [
            ("skill_coverage", self.skill_coverage),
            ("must_have_coverage", self.must_have_coverage),
            ("seniority_fit", self.seniority_fit),
            ("title_similarity", self.title_similarity),
            ("location_fit", self.location_fit),
            ("recency", self.recency),
            ("company_preference", self.company_preference),
            ("source_quality", self.source_quality),
        ]
    }
}

/// What the profile brings to matching, read once per search.
#[derive(Clone, Debug, Default)]
pub struct ProfileSignals {
    /// All text the profile could print (a JD keyword missing here is a true gap).
    pub text: String,
    /// Headlines and role titles (short lines that name a role).
    pub titles: Vec<String>,
    /// The titles in canonical form ([`crate::matching::synonyms::normalise_title`]).
    pub norm_titles: Vec<String>,
    /// Lexicon terms the profile can claim.
    pub skills: HashSet<usize>,
    /// The highest level the profile's titles name.
    pub level: Option<Level>,
}

impl ProfileSignals {
    pub fn new(text: &str, lex: &Lexicon) -> Self {
        let mut titles: Vec<String> = vec![];
        for line in text.lines().map(str::trim) {
            let words = tokens(line);
            let is_title = !line.is_empty() && !line.contains(':') && words.len() <= MAX_TITLE_WORDS && words.iter().any(|w| TITLE_WORDS.contains(&w.as_str()));
            if is_title && !titles.iter().any(|t| t.eq_ignore_ascii_case(line)) {
                titles.push(line.to_string());
            }
        }
        let skills = lex.terms.iter().enumerate().filter(|(_, t)| term_in(text, t)).map(|(i, _)| i).collect();
        let level = titles.iter().filter_map(|t| seniority_of(t)).max();
        let norm_titles = titles.iter().map(|t| normalise_title(t)).collect();
        ProfileSignals { text: text.to_string(), titles, norm_titles, skills, level }
    }
}

/// Everything the features need besides the listing.
pub struct Context<'a> {
    pub lex: &'a Lexicon,
    pub profile: &'a ProfileSignals,
    pub prefs: &'a Preferences,
    /// Watched company boards (names as on the watchlist, e.g. "nova-labs").
    pub watch: &'a [String],
    /// Today, in days since 1970-01-01; `None` makes recency neutral.
    pub today: Option<i64>,
}

/// The features of one listing plus the facts behind them (for the explanation).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Extracted {
    pub features: Features,
    /// Profile skills the listing names, strongest first (canonical names).
    pub matched: Vec<String>,
    /// Must-haves the profile cannot claim.
    pub gaps: Vec<String>,
    /// Other skills the listing names that the profile cannot claim.
    pub missing: Vec<String>,
    /// How many known skills the listing names.
    pub signals: usize,
}

// ------------------------------------------------------------------ skills

/// Share of the listing's skill weight the profile covers, shrunk toward [`NEUTRAL`] when the
/// listing names few skills: `(covered + prior * 0.5) / (total + prior)`. Adding a covered skill
/// never lowers it.
pub fn skill_coverage(jd: &JdAnalysis, have: &HashSet<usize>) -> f64 {
    let total = jd.total_weight();
    if total <= 0.0 {
        return NEUTRAL;
    }
    let covered: f64 = jd.terms.iter().filter(|t| have.contains(&t.term)).map(|t| t.weight).sum();
    ((covered + SKILL_PRIOR * NEUTRAL) / (total + SKILL_PRIOR)).clamp(0.0, 1.0)
}

/// Words that make a sentence a requirement, and words that make it optional.
const REQUIRED: &[&str] = &[
    "must", "required", "require", "requires", "requirement", "requirements", "need", "needs", "proficient", "proficiency", "expert", "expertise",
    "qualifications", "mandatory", "essential",
];
const REQUIRED_PHRASES: &[&str] = &["experience with", "experience in", "years of", "you have", "you bring", "you'll bring", "what you'll bring", "what you'll need", "must have", "must-have", "who you are", "what we're looking for", "what we are looking for", "what you need"];
const OPTIONAL: &[&str] = &["nice", "bonus", "plus", "preferred", "ideally", "optional", "advantage", "benefits", "perks", "offer"];

fn says_any(words: &[String], lower: &str, single: &[&str], phrases: &[&str]) -> bool {
    words.iter().any(|w| single.contains(&w.as_str())) || phrases.iter().any(|p| lower.contains(p))
}

/// Exact heading phrases written without a colon that open a requirements section even without a
/// REQUIRED word ("Who you are", "What you'll bring", "Your profile").
const REQUIREMENT_HEADINGS: &[&str] = &[
    "requirements", "required skills", "required qualifications", "qualifications", "minimum qualifications", "basic qualifications",
    "what you'll need", "what you need", "what we're looking for", "what we are looking for", "who you are", "you bring", "what you bring",
    "you'll bring", "what you'll bring", "must have", "must haves", "must-have", "must-haves", "your profile",
];

/// Requirement nouns that make a short line a requirements heading wherever they stand ("Key
/// Requirements", "Minimum Qualifications"), and words that do so only as the first word
/// ("Required skills", but not "Degree required").
const HEADING_NOUNS: &[&str] = &["requirements", "qualifications", "essentials", "haves"];
const HEADING_FIRST_WORDS: &[&str] = &["required", "requirement", "requirements", "qualifications", "must"];
/// Starts of a short line that make it a requirements heading ("You need to know", "You should have").
const HEADING_STARTS: &[&str] = &[
    "what you'll bring", "what you'll need", "what you need", "what you bring", "what we're looking for", "what we are looking for", "who you are",
    "you have", "you bring", "you'll bring", "you need", "you'll need", "you should have", "you must", "must have", "must-have",
];
/// Words that turn a requirement word around ("No degree required", "Sponsorship is not required").
const NEGATIONS: &[&str] = &["no", "not", "without", "never", "don", "doesn", "isn", "aren", "nor", "none"];
/// A line led by one of these is prose about the company ("We need help scaling"), not a heading.
const SUBJECT_PRONOUNS: &[&str] = &["we", "us", "i", "our"];

/// Words a sub-heading inside a requirements block may use besides skill names ("Technical
/// skills:", "Frontend:", "Languages & tools:"): such a line keeps the current mode.
const CATEGORY_WORDS: &[&str] = &[
    "skills", "skill", "technical", "experience", "tools", "tooling", "technologies", "technology", "languages", "language", "frameworks",
    "core", "general", "soft", "hard", "backend", "frontend", "infrastructure", "data", "mobile", "web", "platform", "testing", "knowledge",
    "education", "background", "and", "or", "of", "in", "with", "strong", "solid", "proven", "hands", "on", "other", "devops", "databases",
    "database", "programming", "stack", "tech", "certifications", "certification", "cloud", "security", "ml", "ai",
];

/// Starts of a short line that make it a neutral section heading ("About Acme", "Our mission",
/// "The opportunity", "What we do", "Why join", "Who we are", "How we work", "What you'll be doing").
const NEUTRAL_PREFIXES: &[&[&str]] = &[
    &["about"], &["our"], &["the"], &["what", "we"], &["why"], &["who", "we"], &["company"], &["life", "at"], &["how", "we"], &["what", "you", "ll"],
    &["what", "you", "will"], &["your", "role"], &["join", "us"],
];
/// Words that make a short line a neutral section heading wherever they stand ("Responsibilities",
/// "Company description", "Salary"); none of them names a requirement.
const NEUTRAL_WORDS: &[&str] = &["responsibilities", "responsibility", "duties", "compensation", "salary", "overview", "description", "interview", "mission", "location", "equal"];
/// Small words a Title Case heading leaves lowercase ("Life at Acme", "Meet the Team").
const SMALL_WORDS: &[&str] = &["a", "an", "and", "or", "of", "the", "at", "in", "on", "for", "to", "with", "&", "our", "we", "us", "you"];

/// The kind of a line, for must-have section tracking.
#[derive(Clone, Copy, Debug, PartialEq)]
enum LineKind {
    /// Opens a requirements section ("Requirements", "Key Requirements", "What you'll bring").
    Required,
    /// Nice-to-haves or benefits ("Preferred", "Benefits & Perks"): ends it, its text is skipped.
    Optional,
    /// Any other section heading ("About Acme", "Our mission"): ends it.
    Neutral,
    /// A sub-heading inside a section ("Frontend:", "Technical skills:", "Tech stack:"): keeps the mode.
    Category,
    /// Not a heading.
    Text,
}

/// The line without bullet-free markdown decoration ("## About us", "**Requirements**") and with
/// curly apostrophes straightened, lowercased; `None` for a bullet ("- React", "* React", "• React",
/// "◦ React", "+ React", "o React").
fn heading_text(line: &str) -> Option<String> {
    let line = line.trim();
    if line.starts_with(['-', '•', '·', '–', '◦', '▪', '●', '■', '○', '►', '▸', '✓', '✔']) || ["* ", "*\t", "+ ", "+\t", "o ", "o\t"].iter().any(|b| line.starts_with(b)) {
        return None;
    }
    let s = line.trim_start_matches(['#', '*', '_', ' ']).trim_end_matches(['*', '_', ' ']);
    Some(s.replace(['\u{2019}', '\u{2018}'], "'").to_lowercase())
}

fn starts_with_words(words: &[String], prefix: &[&str]) -> bool {
    words.len() >= prefix.len() && prefix.iter().zip(words).all(|(p, w)| *p == w.as_str())
}

fn starts_with_phrase(words: &[String], phrase: &str) -> bool {
    let p = tokens(phrase);
    words.len() >= p.len() && p.iter().zip(words).all(|(a, b)| a == b)
}

/// A line that reads as a short list item or heading (not a bullet, 5 words or fewer, no closing
/// sentence punctuation): the next line of a run like this is part of the same list.
fn is_short_bare(line: &str) -> bool {
    heading_text(line).is_some_and(|t| {
        let body = t.trim_end_matches([':', ' ']);
        let n = tokens(body).len();
        n > 0 && n <= 5 && !body.ends_with(['.', ';', '!', '?', ','])
    })
}

/// Title Case: at least 2 words and every word but the small ones capitalised ("Meet the Team").
fn is_title_case(line: &str) -> bool {
    let words: Vec<&str> = line.trim().trim_matches(['#', '*', '_', ' ']).split_whitespace().collect();
    words.len() >= 2
        && words.iter().all(|w| SMALL_WORDS.contains(&w.to_lowercase().as_str()) || w.chars().next().is_some_and(|c| c.is_uppercase() || !c.is_alphabetic()))
}

/// Where a line stands: after a blank line, and what comes next.
#[derive(Clone, Copy, Default)]
struct Around<'a> {
    prev_blank: bool,
    next: Option<&'a str>,
}

/// Classifies one description line. A heading is a short line (5 words or fewer, not a bullet,
/// no closing sentence punctuation).
///
/// Opening a requirements section is strict: a known heading, a requirement noun ("Key
/// Requirements"), a first word such as "Required", a start such as "You need", or a colon line with
/// a requirement word; never a negated line ("No degree required"), one led by a pronoun ("We need
/// help scaling"), one with a digit, or a colon-less line that names a skill.
///
/// Ending it is strict too, because a wrong end hides real gaps: a colon sub-heading keeps the
/// section unless it is optional or neutral ("About us:", "Responsibilities:"), and a colon-less
/// line ends it only when it looks like a section heading (a neutral word, a neutral prefix or
/// Title Case) and stands as one: after a blank line or before a bullet or prose, not inside a run
/// of short list items ("Team player", "The ability to learn fast"), or marked as a markdown
/// heading ("## About us"). An inline "About us: ..." also
/// ends it.
fn classify(line: &str, around: Around, lex: &Lexicon) -> LineKind {
    let Some(text) = heading_text(line) else { return LineKind::Text };
    let names_skill = |s: &str| lex.terms.iter().any(|t| term_in(s, t));
    let colon = text.ends_with(':');
    let body = text.trim_end_matches([':', ' ']);
    let words = tokens(body);
    if words.is_empty() {
        return LineKind::Text;
    }
    if !colon {
        // An inline heading: "About us: we run Kubernetes." ends the section, never opens one.
        if let Some((head, _)) = body.split_once(':') {
            let hw = tokens(head);
            let neutral = !hw.is_empty() && hw.len() <= 5 && NEUTRAL_PREFIXES.iter().any(|p| starts_with_words(&hw, p));
            let optional = !hw.is_empty() && hw.len() <= 5 && says_any(&hw, head, OPTIONAL, &[]) && !names_skill(head);
            return if optional {
                LineKind::Optional
            } else if neutral && !says_any(&hw, head, REQUIRED, REQUIRED_PHRASES) {
                LineKind::Neutral
            } else {
                LineKind::Text
            };
        }
    }
    if words.len() > 5 || body.ends_with(['.', ';', '!', '?', ',']) {
        return LineKind::Text;
    }
    let skill = names_skill(body);
    if says_any(&words, body, OPTIONAL, &[]) && (colon || !skill) {
        return LineKind::Optional;
    }
    let digit = body.chars().any(|c| c.is_ascii_digit());
    let negated = words.iter().any(|w| NEGATIONS.contains(&w.as_str()));
    let pronoun = SUBJECT_PRONOUNS.contains(&words[0].as_str());
    let required = says_any(&words, body, REQUIRED, REQUIRED_PHRASES);
    let heading_position = REQUIREMENT_HEADINGS.iter().any(|p| tokens(p) == words)
        || words.iter().any(|w| HEADING_NOUNS.contains(&w.as_str()))
        || HEADING_FIRST_WORDS.contains(&words[0].as_str())
        || HEADING_STARTS.iter().any(|p| starts_with_phrase(&words, p))
        || (colon && required && !pronoun);
    if heading_position && !negated && !digit && !matches!(words[0].as_str(), "we" | "us" | "i") && (colon || !skill) {
        return LineKind::Required;
    }
    let prefixed = NEUTRAL_PREFIXES.iter().any(|p| starts_with_words(&words, p));
    let neutral_word = words.iter().any(|w| NEUTRAL_WORDS.contains(&w.as_str()));
    if colon {
        return if prefixed || neutral_word { LineKind::Neutral } else { LineKind::Category };
    }
    if words.iter().all(|w| CATEGORY_WORDS.contains(&w.as_str()) || names_skill(w)) {
        return LineKind::Category;
    }
    if neutral_word && !required {
        return LineKind::Neutral;
    }
    // A heading stands apart from a list: markdown heading marks, a blank line before it, or a
    // bullet or prose after it.
    let marked = line.trim_start().starts_with('#') || (line.trim().starts_with("**") && line.trim().ends_with("**"));
    let stands_alone = marked || around.prev_blank || around.next.is_none_or(|n| !is_short_bare(n));
    let looks_like_heading = prefixed || (!skill && !required && is_title_case(line));
    if looks_like_heading && stands_alone && !required && !digit {
        return LineKind::Neutral;
    }
    LineKind::Text
}

/// Lexicon terms the listing requires: those in the title, in requirement sentences ("must",
/// "required", "experience with", ...) and under a requirements heading. Nice-to-haves are not
/// must-haves. Sorted, without duplicates.
///
/// A requirements heading turns on "required" mode; an optional or neutral heading turns it off
/// ("About Acme", "Our mission", "Benefits & Perks"); a sub-heading ("Frontend:", "Technical
/// skills:", "Tech stack:") keeps the current mode. See [`classify`].
pub fn must_haves(title: &str, description: &str, lex: &Lexicon) -> Vec<usize> {
    let mut text = String::from(title);
    text.push('\n');
    let mut in_required = false;
    let lines: Vec<&str> = description.lines().collect();
    for (i, line) in lines.iter().enumerate() {
        let around = Around {
            prev_blank: i > 0 && lines[i - 1].trim().is_empty(),
            next: lines[i + 1..].iter().find(|l| !l.trim().is_empty()).copied(),
        };
        match classify(line, around, lex) {
            LineKind::Required => in_required = true,
            LineKind::Optional => {
                in_required = false;
                continue;
            }
            LineKind::Neutral => in_required = false,
            LineKind::Category | LineKind::Text => {}
        }
        for sentence in line.split(['.', ';', '!', '?', '•']) {
            let lower = sentence.to_lowercase();
            let words = tokens(&lower);
            if says_any(&words, &lower, OPTIONAL, &[]) {
                continue;
            }
            if in_required || says_any(&words, &lower, REQUIRED, REQUIRED_PHRASES) {
                text.push_str(sentence);
                text.push('\n');
            }
        }
    }
    let mut out: Vec<usize> = lex.terms.iter().enumerate().filter(|(_, t)| term_in(&text, t)).map(|(i, _)| i).collect();
    out.sort_unstable();
    out
}

/// Share of the must-haves the profile can claim; [`NEUTRAL`] when nothing is required.
pub fn must_have_coverage(must: &[usize], have: &HashSet<usize>) -> f64 {
    if must.is_empty() {
        return NEUTRAL;
    }
    must.iter().filter(|t| have.contains(t)).count() as f64 / must.len() as f64
}

// ------------------------------------------------------------------ seniority and title

fn level_index(l: Level) -> i32 {
    l as i32
}

/// How far the title's level is from the preferred range (or, with no range, the profile's
/// level): inside 1.0, one level out 0.6, two 0.25, further 0. [`NEUTRAL`] when either is unknown.
pub fn seniority_fit(title: &str, prefs: &Preferences, profile_level: Option<Level>) -> f64 {
    let Some(level) = seniority_of(title) else { return NEUTRAL };
    let (lo, hi) = match (prefs.seniority_min, prefs.seniority_max) {
        (None, None) => match profile_level {
            Some(p) => (p, p),
            None => return NEUTRAL,
        },
        (lo, hi) => (lo.unwrap_or(Level::Intern), hi.unwrap_or(Level::Principal)),
    };
    let i = level_index(level);
    let distance = if i < level_index(lo) {
        level_index(lo) - i
    } else if i > level_index(hi) {
        i - level_index(hi)
    } else {
        0
    };
    match distance {
        0 => 1.0,
        1 => 0.6,
        2 => 0.25,
        _ => 0.0,
    }
}

/// The best TF-IDF cosine between the title and one of the profile's titles (IDF over the
/// profile's titles, so a word they all share counts less). [`NEUTRAL`] when either side is empty.
/// Both sides are normalised first, so "UI Engineer" and "Frontend Engineer" are the same title.
pub fn title_similarity(title: &str, profile_titles: &[String]) -> f64 {
    let refs: Vec<&str> = profile_titles.iter().map(String::as_str).collect();
    let norm: Vec<String> = profile_titles.iter().map(|t| normalise_title(t)).collect();
    title_similarity_with(&Tfidf::fit(&refs), title, &norm)
}

/// `profile_titles` are already normalised; the listing's title is normalised here.
fn title_similarity_with(idf: &Tfidf, title: &str, profile_titles: &[String]) -> f64 {
    let t = idf.vector(&normalise_title(title));
    if t.is_empty() || profile_titles.is_empty() {
        return NEUTRAL;
    }
    profile_titles.iter().map(|p| cosine(&t, &idf.vector(p))).fold(0.0, f64::max)
}

// ------------------------------------------------------------------ location, time, company, source

/// Soft location fit: remote and remote is welcome, or on site in a chosen place, is 1.0; what a
/// hard filter would remove is 0. With known regions (saved, or the profile fallback: the same
/// [`UserRegions::resolve`] the eligibility filter uses), a remote listing restricted elsewhere and
/// an on-site listing in another country are 0, an on-site listing in the user's country is 1.0.
/// [`NEUTRAL`] when the place is unknown or unclear.
pub fn location_fit(l: &Listing, prefs: &Preferences) -> f64 {
    location_fit_with(l, prefs, &UserRegions::resolve(prefs))
}

/// [`location_fit`] with the user's regions already resolved from `prefs`.
pub(crate) fn location_fit_with(l: &Listing, prefs: &Preferences, user: &UserRegions) -> f64 {
    let loc = tokens(&l.location);
    if l.remote || location_says_remote(&loc) {
        if !(prefs.remote_ok || prefs.locations.iter().any(|w| place_matches(&loc, w))) {
            return 0.0;
        }
        return match l.eligibility.as_ref().filter(|_| !user.is_empty()).map(|e| eligibility::decide(e, user, true).0) {
            Some(Verdict::Excluded) => 0.0,
            Some(Verdict::Check) => NEUTRAL,
            _ => 1.0,
        };
    }
    if l.location.trim().is_empty() {
        return NEUTRAL;
    }
    if prefs.remote_only {
        return 0.0;
    }
    if !prefs.locations.is_empty() {
        return if prefs.locations.iter().any(|w| place_matches(&loc, w)) { 1.0 } else { 0.0 };
    }
    match eligibility::onsite_regions(&l.location, l.remote) {
        Some(codes) if !user.is_empty() => {
            if user.region_included(&codes) {
                1.0
            } else {
                0.0
            }
        }
        _ => NEUTRAL,
    }
}

/// Days since 1970-01-01 of an ISO date ("2026-12-05", or a timestamp starting with one).
pub fn days_from_iso(s: &str) -> Option<i64> {
    let d = s.trim().get(..10)?;
    let mut parts = d.split('-');
    let y: i64 = parts.next()?.parse().ok()?;
    let m: i64 = parts.next()?.parse().ok()?;
    let day: i64 = parts.next()?.parse().ok()?;
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let month_len = [31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if !(1..=12).contains(&m) || day < 1 || day > month_len[(m - 1) as usize] || d.as_bytes()[4] != b'-' || d.as_bytes()[7] != b'-' {
        return None;
    }
    // Days from civil (proleptic Gregorian).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

/// 1.0 within the first week (or in the future), then halving every 30 days. [`NEUTRAL`] with no
/// readable date or no clock.
pub fn recency(posted: Option<&str>, today: Option<i64>) -> f64 {
    let (Some(posted), Some(today)) = (posted.and_then(days_from_iso), today) else { return NEUTRAL };
    let age = (today - posted) as f64;
    if age <= RECENCY_FRESH_DAYS {
        return 1.0;
    }
    0.5f64.powf((age - RECENCY_FRESH_DAYS) / RECENCY_HALF_LIFE).clamp(0.0, 1.0)
}

/// Lower-case letters and digits only ("Nova Labs" and "nova-labs" are the same board).
fn squash(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// 1.0 when the company is on the watchlist (by name, or found on a watched board), otherwise
/// [`NEUTRAL`]: not being watched is no reason to rank lower.
pub fn company_preference(l: &Listing, watch: &[String]) -> f64 {
    let company = squash(&l.company);
    let board = l.source.split_once(':').map(|(_, b)| squash(b)).unwrap_or_default();
    let watched = watch.iter().map(|w| squash(w)).filter(|w| !w.is_empty()).any(|w| w == company || w == board);
    if watched {
        1.0
    } else {
        NEUTRAL
    }
}

/// How far a listing can be trusted: the source (a company's own ATS board is best, a forum post
/// least) and how complete its description is. [`NEUTRAL`] with neither.
pub fn source_quality(l: &Listing) -> f64 {
    let source = l.source.split(':').next().unwrap_or_default().trim().to_lowercase();
    let len = l.description.trim().chars().count() as f64;
    if source.is_empty() && len == 0.0 {
        return NEUTRAL;
    }
    let base = match source.as_str() {
        "greenhouse" | "greenhouse-eu" | "lever" | "lever-eu" | "ashby" => 1.0,
        "remotive" => 0.8,
        "arbeitnow" => 0.7,
        "hn-who-is-hiring" => 0.6,
        _ => NEUTRAL,
    };
    (0.6 * base + 0.4 * (len / FULL_DESCRIPTION).min(1.0)).clamp(0.0, 1.0)
}

// ------------------------------------------------------------------ all together

/// All 8 features of one listing, plus the matched skills and the gaps.
pub fn extract(l: &Listing, ctx: &Context) -> Extracted {
    let refs: Vec<&str> = ctx.profile.titles.iter().map(String::as_str).collect();
    extract_with(l, ctx, &Tfidf::fit(&refs), &UserRegions::resolve(ctx.prefs))
}

/// [`extract`] with the title IDF and the user's regions worked out once per search.
pub(crate) fn extract_with(l: &Listing, ctx: &Context, title_idf: &Tfidf, user: &UserRegions) -> Extracted {
    let jd = JdAnalysis::new(&format!("{}\n{}", l.title, l.description), ctx.lex);
    let have = &ctx.profile.skills;
    let must = must_haves(&l.title, &l.description, ctx.lex);
    let mut hit: Vec<_> = jd.terms.iter().filter(|t| have.contains(&t.term)).collect();
    hit.sort_by(|a, b| b.weight.partial_cmp(&a.weight).unwrap_or(std::cmp::Ordering::Equal).then(a.term.cmp(&b.term)));
    let name = |i: usize| ctx.lex.terms[i].canonical.clone();
    let gaps: Vec<String> = must.iter().filter(|t| !have.contains(t)).map(|t| name(*t)).collect();
    let mut miss: Vec<_> = jd.terms.iter().filter(|t| !have.contains(&t.term) && !must.contains(&t.term)).collect();
    miss.sort_by(|a, b| b.weight.partial_cmp(&a.weight).unwrap_or(std::cmp::Ordering::Equal).then(a.term.cmp(&b.term)));
    let features = Features {
        skill_coverage: skill_coverage(&jd, have),
        must_have_coverage: must_have_coverage(&must, have),
        seniority_fit: seniority_fit(&l.title, ctx.prefs, ctx.profile.level),
        title_similarity: title_similarity_with(title_idf, &l.title, &ctx.profile.norm_titles),
        location_fit: location_fit_with(l, ctx.prefs, user),
        recency: recency(l.posted.as_deref(), ctx.today),
        company_preference: company_preference(l, ctx.watch),
        source_quality: source_quality(l),
    };
    Extracted {
        features,
        matched: hit.iter().take(8).map(|t| name(t.term)).collect(),
        gaps: gaps.into_iter().take(8).collect(),
        missing: miss.iter().take(8).map(|t| name(t.term)).collect(),
        signals: jd.terms.len(),
    }
}
