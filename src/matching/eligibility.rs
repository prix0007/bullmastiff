//! Location eligibility (D1-D3): where a listing says its candidates must be, read locally from
//! the title, location and description with a gazetteer (`resources/regions.toml`) and phrase
//! patterns. No model, nothing leaves the machine, and the same text always gives the same answer.
//!
//! - Places and time-zone labels are found as whole words (longest alias first), so "Indiana" is
//!   not India, "Ukraine" is not the UK and "EUR" is not the EU. A few aliases match only as
//!   written ("US", "IN", "CA", "EU"), so "join us in" names no place.
//! - Each sentence is rewritten with markers for the places and time zones it names, and the
//!   phrase patterns run on that skeleton. A pattern yields a restriction at high or medium
//!   confidence; a sentence with an opener ("anywhere", "worldwide", "regardless of location",
//!   "we hire in 40 countries") yields none.
//! - A remote listing whose location field is only a place list ("USA", "Remote (US only)",
//!   "Remote - Canada", "EU") is a high-confidence restriction; a bare two-letter code that can
//!   mean two places ("CA", "IN") or a city is medium.
//! - Places named anywhere else ("offices in London") are low confidence: never acted on.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::OnceLock;

/// How sure the extractor is about a restriction. Only medium and high are acted on.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Confidence {
    #[default]
    Low,
    Medium,
    High,
}

/// The stage-1 decision on a listing's eligibility (set by the filter, D3).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    /// One of the user's regions or time zones is included: no chip.
    Ok,
    /// Unclear, or the user's regions are unknown, or hiding is off: a "Check eligibility" chip.
    #[default]
    Check,
    /// Restricted to places the user can't work in: hidden with "Only <label>".
    Excluded,
}

/// A required working-hours window, in minutes from UTC.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct TzWindow {
    /// e.g. "US time zones".
    pub label: String,
    pub min_utc: i32,
    pub max_utc: i32,
}

/// What a listing says about where its candidates must be (D2).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Eligibility {
    /// Eligible gazetteer codes ("US", "CA", "EU"); empty: no place restriction.
    pub regions: Vec<String>,
    pub timezones: Vec<TzWindow>,
    pub confidence: Confidence,
    /// Verbatim snippets (at most 3, each at most 80 characters) that produced it.
    pub evidence: Vec<String>,
    pub verdict: Verdict,
}

/// Longest description scanned in full; longer ones are scanned at the head and the tail.
pub const MAX_FULL_SCAN: usize = 20_000;
const HEAD_CHARS: usize = 12_000;
const TAIL_CHARS: usize = 4_000;
const MAX_EVIDENCE: usize = 3;
const MAX_EVIDENCE_CHARS: usize = 80;

// ------------------------------------------------------------------ gazetteer

const REGIONS_TOML: &str = include_str!("../../resources/regions.toml");

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Country {
    pub code: String,
    pub label: String,
    pub name: String,
    pub aliases: Vec<String>,
    /// Offset range in minutes from UTC.
    pub utc: [i32; 2],
    #[serde(default)]
    pub cities: Vec<String>,
    /// Its bare two-letter code can mean another place ("CA", "IN").
    #[serde(default)]
    pub ambiguous: bool,
    /// The other reading of an ambiguous name ("Georgia": the US state).
    #[serde(default)]
    pub alt: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Group {
    pub code: String,
    pub label: String,
    pub name: String,
    pub aliases: Vec<String>,
    /// Country codes; empty for WORLDWIDE (every country).
    pub members: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Tz {
    pub label: String,
    pub aliases: Vec<String>,
    pub min_utc: i32,
    pub max_utc: i32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawGazetteer {
    country: Vec<Country>,
    group: Vec<Group>,
    tz: Vec<Tz>,
}

#[derive(Clone, Debug)]
enum Hit {
    /// A place: its code, whether this name can mean another place, the other reading, a city.
    Place { code: String, ambiguous: bool, alt: Option<String>, city: bool },
    Tz(usize),
}

#[derive(Clone, Debug)]
struct Entry {
    hit: Hit,
    /// Matched only as written (the original tokens), e.g. ["U", "S"].
    exact: Option<Vec<String>>,
}

/// The parsed gazetteer with its whole-word alias index.
pub struct Gazetteer {
    countries: Vec<Country>,
    groups: Vec<Group>,
    tzs: Vec<Tz>,
    /// Lower-case tokens joined by one space -> entry.
    index: HashMap<String, Entry>,
    /// The first token of every alias (a cheap prefilter).
    first: HashSet<String>,
    max_tokens: usize,
    aliases: Vec<String>,
}

/// Whole-word tokens of `s` with their byte ranges.
fn token_spans(s: &str) -> Vec<(usize, usize)> {
    let mut out = vec![];
    let mut start = None;
    for (i, c) in s.char_indices() {
        if c.is_alphanumeric() {
            if start.is_none() {
                start = Some(i);
            }
        } else if let Some(st) = start.take() {
            out.push((st, i));
        }
    }
    if let Some(st) = start {
        out.push((st, s.len()));
    }
    out
}

fn norm_tokens(s: &str) -> Vec<String> {
    token_spans(s).into_iter().map(|(a, b)| s[a..b].to_lowercase()).collect()
}

impl Gazetteer {
    fn parse(text: &str) -> Result<Gazetteer, String> {
        let raw: RawGazetteer = toml::from_str(text).map_err(|e| e.to_string())?;
        let mut g = Gazetteer { countries: raw.country, groups: raw.group, tzs: raw.tz, index: HashMap::new(), first: HashSet::new(), max_tokens: 0, aliases: vec![] };
        let add = |g: &mut Gazetteer, alias: &str, hit: Hit| -> Result<(), String> {
            let (exact, text) = match alias.strip_prefix('=') {
                Some(t) => (Some(token_spans(t).into_iter().map(|(a, b)| t[a..b].to_string()).collect::<Vec<_>>()), t),
                None => (None, alias),
            };
            let toks = norm_tokens(text);
            if toks.is_empty() {
                return Err(format!("empty alias {alias:?}"));
            }
            let key = toks.join(" ");
            if g.index.contains_key(&key) {
                return Err(format!("alias {alias:?} is used twice"));
            }
            g.max_tokens = g.max_tokens.max(toks.len());
            g.first.insert(toks[0].clone());
            g.aliases.push(key.clone());
            g.index.insert(key, Entry { hit, exact });
            Ok(())
        };
        for c in g.countries.clone() {
            for a in &c.aliases {
                let two_letter = a.strip_prefix('=') == Some(c.code.as_str());
                let ambiguous = (c.ambiguous && two_letter) || c.alt.is_some();
                add(&mut g, a, Hit::Place { code: c.code.clone(), ambiguous, alt: c.alt.clone(), city: false })?;
            }
            for city in &c.cities {
                add(&mut g, city, Hit::Place { code: c.code.clone(), ambiguous: false, alt: None, city: true })?;
            }
        }
        for gr in g.groups.clone() {
            for a in &gr.aliases {
                add(&mut g, a, Hit::Place { code: gr.code.clone(), ambiguous: false, alt: None, city: false })?;
            }
        }
        for (i, t) in g.tzs.clone().iter().enumerate() {
            for a in &t.aliases {
                add(&mut g, a, Hit::Tz(i))?;
            }
        }
        Ok(g)
    }

    pub fn countries(&self) -> impl Iterator<Item = &Country> {
        self.countries.iter()
    }

    pub fn groups(&self) -> impl Iterator<Item = &Group> {
        self.groups.iter()
    }

    /// Every alias, normalised (lower-case words).
    pub fn all_aliases(&self) -> impl Iterator<Item = &String> {
        self.aliases.iter()
    }

    pub fn cities_count(&self) -> usize {
        self.countries.iter().map(|c| c.cities.len()).sum()
    }

    /// Whether `code` is a country or group code.
    pub fn is_known(&self, code: &str) -> bool {
        self.countries.iter().any(|c| c.code == code) || self.groups.iter().any(|g| g.code == code)
    }

    /// The short label of a code ("US", "UK", "Canada", "EU", "Asia-Pacific").
    pub fn label(&self, code: &str) -> Option<&str> {
        self.countries.iter().find(|c| c.code == code).map(|c| c.label.as_str()).or_else(|| self.groups.iter().find(|g| g.code == code).map(|g| g.label.as_str()))
    }

    /// The countries a code covers: itself, a group's members, or every country (WORLDWIDE).
    pub fn expand(&self, code: &str) -> BTreeSet<String> {
        if let Some(g) = self.groups.iter().find(|g| g.code == code) {
            if g.members.is_empty() {
                return self.countries.iter().map(|c| c.code.clone()).collect();
            }
            return g.members.iter().cloned().collect();
        }
        std::iter::once(code.to_string()).collect()
    }

    /// The groups that contain a country.
    pub fn groups_of(&self, country: &str) -> Vec<String> {
        self.groups.iter().filter(|g| g.members.is_empty() || g.members.iter().any(|m| m == country)).map(|g| g.code.clone()).collect()
    }

    /// The UTC offset range (minutes) of a code: a country's, or the span of a group's members.
    pub fn utc_of(&self, code: &str) -> Option<(i32, i32)> {
        let cs = self.expand(code);
        if self.groups.iter().any(|g| g.code == code && g.members.is_empty()) {
            // Anywhere: every working-hours window fits.
            return Some((-720, 840));
        }
        let ranges: Vec<[i32; 2]> = self.countries.iter().filter(|c| cs.contains(&c.code)).map(|c| c.utc).collect();
        if ranges.is_empty() {
            return None;
        }
        Some((ranges.iter().map(|r| r[0]).min()?, ranges.iter().map(|r| r[1]).max()?))
    }

    /// The country a free-text place names ("Bengaluru" -> IN, "Bangalore, India" -> IN, "Remote" -> None).
    pub fn place_code(&self, text: &str) -> Option<String> {
        let hits = self.scan(text);
        let mut codes = hits.iter().filter_map(|h| match &h.hit {
            Hit::Place { code, .. } => Some(code.clone()),
            Hit::Tz(_) => None,
        });
        codes.next()
    }

    /// Every place or time-zone mention in `text`, longest alias first, left to right.
    fn scan(&self, text: &str) -> Vec<Mention> {
        let spans = token_spans(text);
        let lower: Vec<String> = spans.iter().map(|&(a, b)| text[a..b].to_lowercase()).collect();
        let mut out = vec![];
        let mut i = 0;
        while i < spans.len() {
            if !self.first.contains(&lower[i]) {
                i += 1;
                continue;
            }
            let mut found = None;
            for n in (1..=self.max_tokens.min(spans.len() - i)).rev() {
                let key = lower[i..i + n].join(" ");
                let Some(e) = self.index.get(&key) else { continue };
                if let Some(exact) = &e.exact {
                    if !spans[i..i + n].iter().zip(exact).all(|(&(a, b), want)| &text[a..b] == want) {
                        continue;
                    }
                }
                found = Some((n, e.clone()));
                break;
            }
            match found {
                Some((n, e)) => {
                    out.push(Mention { start: spans[i].0, end: spans[i + n - 1].1, hit: e.hit });
                    i += n;
                }
                None => i += 1,
            }
        }
        out
    }
}

#[derive(Clone, Debug)]
struct Mention {
    start: usize,
    end: usize,
    hit: Hit,
}

/// The embedded gazetteer (parsed once; `tests/eligibility.rs` checks the file).
pub fn gazetteer() -> &'static Gazetteer {
    static G: OnceLock<Gazetteer> = OnceLock::new();
    G.get_or_init(|| Gazetteer::parse(REGIONS_TOML).expect("resources/regions.toml is valid (tests/eligibility.rs checks it)"))
}

// ------------------------------------------------------------------ patterns

const PLACE_MARK: char = '§';
const TZ_MARK: char = '¤';

struct Patterns {
    high_place: Vec<regex::Regex>,
    medium_place: Vec<regex::Regex>,
    high_tz: Vec<regex::Regex>,
    medium_tz: Vec<regex::Regex>,
    negation: regex::Regex,
    location_filler: regex::Regex,
}

fn patterns() -> &'static Patterns {
    static P: OnceLock<Patterns> = OnceLock::new();
    P.get_or_init(|| {
        let sep = r"\s*(?:,\s*(?:or\b|and\b)?|/|&|\bor\b|\band\b)\s*(?:the\s+)?";
        let list = format!(r"§\d+§(?:{sep}§\d+§)*");
        let tzlist = format!(r"¤\d+¤(?:{sep}¤\d+¤)*");
        let p = |s: &str| regex::Regex::new(&s.replace("LIST", &format!("(?P<l>{list})")).replace("TZL", &format!("(?P<l>{tzlist})"))).expect("valid eligibility pattern");
        let the = r"(?:the\s+)?";
        Patterns {
            high_place: [
                format!(r"\b(?:must|should|need to|needs to|required to|have to|will need to)\s+(?:be\s+)?(?:currently\s+|physically\s+|permanently\s+)?(?:based|located|living|residing|reside|live|resident)\s+(?:in|within)\s+{the}LIST"),
                format!(r"\b(?:authori[sz]ed|authori[sz]ation|eligible|eligibility|legally\s+(?:able|allowed|authori[sz]ed|entitled)|right|permitted|permission)\s+to\s+work\s+(?:in|for|within)\s+{the}LIST"),
                r"LIST\s+(?:residents?|citizens?|candidates?|applicants?|nationals|persons|people)\s+only\b".to_string(),
                format!(r"\bopen\s+(?:only\s+)?to\s+(?:candidates|applicants|people|residents|those|engineers)\s+(?:who\s+(?:are|live)\s+)?(?:in|from|based\s+in|located\s+in|residing\s+in)\s+{the}LIST"),
                format!(r"\b(?:can|are able to|will)\s+only\s+(?:hire|employ|consider|accept)\s+(?:candidates\s+|applicants\s+|people\s+)?(?:in|from|based\s+in|located\s+in|residing\s+in)\s+{the}LIST"),
                format!(r"\bonly\s+(?:hiring|accepting|considering|hire)\s+(?:candidates\s+|applicants\s+|people\s+)?(?:in|from|based\s+in|located\s+in|residing\s+in)\s+{the}LIST"),
                r"\b(?:must|need to)\s+be\s+(?:an?\s+)?LIST\s+(?:citizen|resident|national)".to_string(),
                r"LIST\s+work\s+(?:authori[sz]ation|permit)\s+(?:is\s+)?required".to_string(),
                format!(r"\b(?:residents?|citizens?)\s+of\s+{the}LIST\s+only"),
                r"LIST[- ]based\s+(?:candidates|applicants|people)\s+only".to_string(),
                format!(r"\banywhere\s+(?:in|within|across)\s+{the}LIST"),
            ]
            .iter()
            .map(|s| p(s))
            .collect(),
            medium_place: [
                // "US only" in running text can be about a benefit ("401(k) match: US only"); in
                // the location field it is a high-confidence restriction (location_restriction).
                r"LIST\s*[-(]?\s*only\b".to_string(),
                format!(r"\b(?:preferably|ideally)\s+(?:based\s+|located\s+|living\s+)?in\s+{the}LIST"),
                r"LIST[- ]based\s+(?:team|candidates|applicants|role|position|engineers?)".to_string(),
                format!(r"\bremote\s+(?:role|position|job|opportunity)?\s*(?:in|within|across)\s+{the}LIST"),
                format!(r"\b(?:hiring|recruiting)\s+(?:in|from|across)\s+{the}LIST"),
            ]
            .iter()
            .map(|s| p(s))
            .collect(),
            high_tz: [
                r"\b(?:must|should|need to|needs to|required to|have to|will need to|expected to)\s+(?:be\s+able\s+to\s+)?(?:work|be available|be online|overlap|be reachable)\b[^§¤.]{0,25}?TZL",
                r"TZL(?:\s+(?:hours|time\s*zones?|business hours|working hours))?\s+only\b",
                r"^\W*(?:work|working)\s+(?:in\s+|during\s+|within\s+)?(?:the\s+)?TZL",
            ]
            .iter()
            .map(|s| p(s))
            .collect(),
            medium_tz: [
                r"\boverlap\w*\s+(?:with\s+)?(?:at\s+least\s+)?(?:\d+|one|two|three|four|five|six)\s*\+?\s*(?:hours?|hrs?|h)\b\s*(?:of\s+|with\s+)?(?:the\s+)?TZL",
                r"\bwithin\s+(?:±|\+/-|\+-|\+)?\s*\d+\s*(?:hours?|hrs?|h)\s+of\s+TZL",
            ]
            .iter()
            .map(|s| p(s))
            .collect(),
            negation: regex::Regex::new(
                r"\banywhere\b(?:\s+(?:in|within|across)\s+(?:the\s+)?§)?|\bworldwide\b|\bglobally\b|\bglobal\s+team\b|\bany\s+(?:country|location|time\s*zone)\b|\bregardless\s+of\s+(?:location|where)|\blocation[- ]independent\b|\bhire\w*\s+(?:in|from|across)\s+(?:over\s+|more\s+than\s+)?\d+\+?\s+countries",
            )
            .expect("valid negation pattern"),
            location_filler: regex::Regex::new(r"\b(?:remote|only|fully|based|within|in|the|or|and|from|work|from home|wfh|candidates|residents|anywhere in)\b|[-(),/|&+.:;\s\d%]").expect("valid filler pattern"),
        }
    })
}

/// One sentence as a skeleton: lower-case text with each place written `§i§` and each time zone
/// `¤i¤`, and the original byte offset of every skeleton byte (plus one past the end).
struct Skeleton {
    text: String,
    orig: Vec<usize>,
    places: Vec<(String, bool, bool)>, // (code, still ambiguous, city)
    tzs: Vec<usize>,
}

fn skeleton(g: &Gazetteer, sentence: &str, base: usize) -> Option<Skeleton> {
    let mentions = g.scan(sentence);
    if mentions.is_empty() {
        return None;
    }
    // An ambiguous name takes its other reading when the sentence names that place plainly
    // ("Atlanta, Georgia" is the US state).
    let plain: HashSet<&str> = mentions
        .iter()
        .filter_map(|m| match &m.hit {
            Hit::Place { code, ambiguous: false, .. } => Some(code.as_str()),
            _ => None,
        })
        .collect();
    let mut sk = Skeleton { text: String::with_capacity(sentence.len()), orig: Vec::with_capacity(sentence.len() + 1), places: vec![], tzs: vec![] };
    let push = |sk: &mut Skeleton, s: &str, at: usize| {
        sk.orig.extend(std::iter::repeat_n(at, s.len()));
        sk.text.push_str(s);
    };
    let mut pos = 0;
    for m in &mentions {
        for (i, c) in sentence[pos..m.start].char_indices() {
            let lc: String = c.to_lowercase().collect();
            push(&mut sk, &lc, base + pos + i);
        }
        let marker = match &m.hit {
            Hit::Place { code, ambiguous, alt, city } => {
                let (code, ambiguous) = match alt {
                    Some(a) if plain.contains(a.as_str()) => (a.clone(), false),
                    _ => (code.clone(), *ambiguous),
                };
                sk.places.push((code, ambiguous, *city));
                format!("{PLACE_MARK}{}{PLACE_MARK}", sk.places.len() - 1)
            }
            Hit::Tz(t) => {
                sk.tzs.push(*t);
                format!("{TZ_MARK}{}{TZ_MARK}", sk.tzs.len() - 1)
            }
        };
        // The whole marker maps to the mention's start; its last byte to the mention's last byte.
        push(&mut sk, &marker, base + m.start);
        if let Some(last) = sk.orig.last_mut() {
            *last = base + m.end - 1;
        }
        pos = m.end;
    }
    for (i, c) in sentence[pos..].char_indices() {
        let lc: String = c.to_lowercase().collect();
        push(&mut sk, &lc, base + pos + i);
    }
    sk.orig.push(base + sentence.len());
    Some(sk)
}

/// The marker indices inside a matched list.
fn marked(list: &str, mark: char) -> Vec<usize> {
    list.split(mark).enumerate().filter(|(i, _)| i % 2 == 1).filter_map(|(_, n)| n.parse().ok()).collect()
}

#[derive(Debug)]
struct Restriction {
    confidence: Confidence,
    regions: Vec<String>,
    tzs: Vec<usize>,
    evidence: String,
}

/// The verbatim text of `src[a..b]`, trimmed and cut to [`MAX_EVIDENCE_CHARS`].
fn snippet(src: &str, a: usize, b: usize) -> String {
    let (mut a, mut b) = (a.min(src.len()), b.min(src.len()));
    while a > 0 && !src.is_char_boundary(a) {
        a -= 1;
    }
    while b < src.len() && !src.is_char_boundary(b) {
        b += 1;
    }
    let t = src.get(a..b).unwrap_or_default().trim().trim_end_matches([',', ';', ':']);
    t.chars().take(MAX_EVIDENCE_CHARS).collect()
}

/// Words just before a match that turn it around ("you do not need to be located in the US",
/// "not open to candidates in the US", "no need to be authorised to work in the US").
fn negated_before(text: &str, at: usize) -> bool {
    let mut from = at.saturating_sub(30);
    while from > 0 && !text.is_char_boundary(from) {
        from -= 1;
    }
    let before = text.get(from..at).unwrap_or_default().replace('’', "'");
    [" not ", "n't ", "no need", "without ", "never "].iter().any(|w| format!(" {before}").contains(w))
}

/// The restrictions one sentence states.
fn sentence_restrictions(g: &Gazetteer, src: &str, start: usize, end: usize, out: &mut Vec<Restriction>) {
    let Some(sk) = skeleton(g, &src[start..end], start) else { return };
    let p = patterns();
    if p.negation.find_iter(&sk.text).any(|m| !m.as_str().contains(PLACE_MARK)) {
        return;
    }
    let add = |re: &regex::Regex, conf: Confidence, tz: bool, out: &mut Vec<Restriction>| {
        for c in re.captures_iter(&sk.text) {
            let (Some(whole), Some(list)) = (c.get(0), c.name("l")) else { continue };
            if negated_before(&sk.text, whole.start()) {
                continue;
            }
            let evidence = snippet(src, sk.orig[whole.start()], sk.orig[whole.end().min(sk.orig.len() - 1)]);
            if tz {
                let tzs: Vec<usize> = marked(list.as_str(), TZ_MARK).into_iter().filter_map(|i| sk.tzs.get(i).copied()).collect();
                out.push(Restriction { confidence: conf, regions: vec![], tzs, evidence });
            } else {
                let places: Vec<&(String, bool, bool)> = marked(list.as_str(), PLACE_MARK).into_iter().filter_map(|i| sk.places.get(i)).collect();
                if places.is_empty() {
                    continue;
                }
                let conf = if places.iter().any(|p| p.1) { conf.min(Confidence::Medium) } else { conf };
                out.push(Restriction { confidence: conf, regions: places.iter().map(|p| p.0.clone()).collect(), tzs: vec![], evidence });
            }
        }
    };
    for re in &p.high_place {
        add(re, Confidence::High, false, out);
    }
    for re in &p.medium_place {
        add(re, Confidence::Medium, false, out);
    }
    for re in &p.high_tz {
        add(re, Confidence::High, true, out);
    }
    for re in &p.medium_tz {
        add(re, Confidence::Medium, true, out);
    }
}

/// Sentence ranges of `text`: a break at a line end, or at `.`, `!` or `?` followed by a space,
/// except after a one-letter abbreviation ("U.S. citizens").
fn sentences(text: &str) -> Vec<(usize, usize)> {
    let b = text.as_bytes();
    let mut out = vec![];
    let mut start = 0;
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        let brk = match c {
            b'\n' => true,
            b'.' | b'!' | b'?' => {
                let next_space = b.get(i + 1).is_none_or(|n| n.is_ascii_whitespace());
                // "U.S." / "e.g.": the letter before the dot stands alone.
                let one_letter = i >= 1 && b[i - 1].is_ascii_alphabetic() && (i < 2 || !b[i - 2].is_ascii_alphanumeric());
                next_space && !(c == b'.' && one_letter)
            }
            _ => false,
        };
        if brk {
            if i + 1 > start {
                out.push((start, i + 1));
            }
            start = i + 1;
        }
        i += 1;
    }
    if start < b.len() {
        out.push((start, b.len()));
    }
    out
}

/// A location field that is only a list of places (with "remote", "only" and punctuation).
fn location_restriction(g: &Gazetteer, location: &str) -> Option<Restriction> {
    let sk = skeleton(g, location, 0)?;
    let p = patterns();
    if p.negation.is_match(&sk.text) {
        return None;
    }
    let rest = p.location_filler.replace_all(&sk.text, "");
    let rest: String = rest.chars().filter(|c| *c != PLACE_MARK && *c != TZ_MARK && !c.is_ascii_digit()).collect();
    if !rest.trim().is_empty() {
        return None;
    }
    let evidence = snippet(location, 0, location.len());
    if !sk.places.is_empty() {
        let soft = sk.places.iter().any(|p| p.1 || p.2);
        let mut regions: Vec<String> = vec![];
        for (code, _, _) in &sk.places {
            if !regions.contains(code) {
                regions.push(code.clone());
            }
        }
        return Some(Restriction { confidence: if soft { Confidence::Medium } else { Confidence::High }, regions, tzs: sk.tzs.clone(), evidence });
    }
    (!sk.tzs.is_empty()).then(|| Restriction { confidence: Confidence::High, regions: vec![], tzs: sk.tzs.clone(), evidence })
}

fn says_remote(location: &str) -> bool {
    let l = location.to_lowercase();
    ["remote", "anywhere", "worldwide", "distributed", "wfh", "work from home"].iter().any(|w| l.contains(w))
}

/// The head and the tail of a long description (where eligibility text usually sits).
fn scan_window(d: &str) -> Vec<&str> {
    if d.len() <= MAX_FULL_SCAN {
        return vec![d];
    }
    let head_end = d.char_indices().nth(HEAD_CHARS).map_or(d.len(), |(i, _)| i);
    let n = d.chars().count();
    let tail_start = d.char_indices().nth(n.saturating_sub(TAIL_CHARS)).map_or(d.len(), |(i, _)| i).max(head_end);
    vec![&d[..head_end], &d[tail_start..]]
}

/// Read a listing's eligibility (D1). `confidence` is Low and the lists are empty when nothing
/// above low confidence was found; the verdict is left at `check` for the filter to set.
pub fn extract(title: &str, location: &str, remote: bool, description: &str) -> Eligibility {
    let g = gazetteer();
    let mut found: Vec<Restriction> = vec![];
    let from_location = if remote || says_remote(location) { location_restriction(g, location) } else { None };
    let location_text = if from_location.is_some() { "" } else { location };
    found.extend(from_location);
    for text in std::iter::once(title).chain(std::iter::once(location_text)).chain(scan_window(description)) {
        for (a, b) in sentences(text) {
            sentence_restrictions(g, text, a, b, &mut found);
        }
    }
    let Some(best) = found.iter().map(|r| r.confidence).max() else { return Eligibility::default() };
    let mut e = Eligibility { confidence: best, ..Default::default() };
    for r in found.iter().filter(|r| r.confidence == best) {
        for code in &r.regions {
            if !e.regions.contains(code) {
                e.regions.push(code.clone());
            }
        }
        for &t in &r.tzs {
            let tz = &g.tzs[t];
            if !e.timezones.iter().any(|w| w.label == tz.label) {
                e.timezones.push(TzWindow { label: tz.label.clone(), min_utc: tz.min_utc, max_utc: tz.max_utc });
            }
        }
        if e.evidence.len() < MAX_EVIDENCE && !r.evidence.is_empty() && !e.evidence.contains(&r.evidence) {
            e.evidence.push(r.evidence.clone());
        }
    }
    e
}

// ------------------------------------------------------------------ the user's side (D3)

/// Hours of slack around a listing's working-hours window.
pub const TZ_TOLERANCE_MIN: i32 = 120;

/// Where "where you can work" came from (shown to the user, never saved).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RegionBasis {
    /// Nothing names a known place: nothing is hidden for eligibility.
    #[default]
    Unknown,
    /// The saved "Where you can work".
    WorkRegions,
    /// Inferred from the saved locations.
    Locations,
    /// No saved regions or locations: inferred from the profile's location (basics.location).
    ProfileLocation,
    /// No saved regions, locations or profile location: from the most recent role's location.
    RecentRole,
}

/// The profile's places, the last fallback for where the user can work. Read from the profile
/// for each request, never saved with the preferences.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProfilePlaces {
    /// basics.location.
    pub location: Option<String>,
    /// The most recent role's location (the one dated "Present", else the first listed).
    pub recent_role: Option<String>,
}

impl ProfilePlaces {
    pub fn of(profile: &crate::profile::Profile) -> ProfilePlaces {
        let filled = |s: &str| Some(s.trim().to_string()).filter(|s| !s.is_empty());
        let roles = &profile.experience;
        let current = roles.iter().find(|r| {
            let d = r.dates.to_lowercase();
            ["present", "current", "now"].iter().any(|w| d.split(|c: char| !c.is_alphanumeric()).any(|t| t == *w))
        });
        ProfilePlaces {
            location: profile.basics.location.as_deref().and_then(filled),
            recent_role: current.or(roles.first()).and_then(|r| filled(&r.location)),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.location.is_none() && self.recent_role.is_none()
    }
}

/// Where the user can work: the codes (as set, or inferred from the locations), their country
/// expansion and their UTC ranges.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct UserRegions {
    pub codes: Vec<String>,
    pub inferred: bool,
    /// Where the codes came from.
    pub basis: RegionBasis,
    /// The profile place they were inferred from (profile bases only).
    pub place: Option<String>,
    countries: BTreeSet<String>,
    utc: Vec<(i32, i32)>,
}

impl UserRegions {
    /// From `work_regions`, or else from the places in `locations` (Bengaluru -> IN).
    pub fn new(work_regions: &[String], locations: &[String]) -> UserRegions {
        let g = gazetteer();
        let (codes, inferred) = if work_regions.is_empty() {
            let mut v: Vec<String> = vec![];
            for l in locations {
                if let Some(c) = g.place_code(l) {
                    if !v.contains(&c) {
                        v.push(c);
                    }
                }
            }
            (v, true)
        } else {
            (work_regions.iter().filter(|c| g.is_known(c)).cloned().collect(), false)
        };
        let countries = codes.iter().flat_map(|c| g.expand(c)).collect();
        let utc = codes.iter().filter_map(|c| g.utc_of(c)).collect();
        let basis = match (codes.is_empty(), inferred) {
            (true, _) => RegionBasis::Unknown,
            (false, false) => RegionBasis::WorkRegions,
            (false, true) => RegionBasis::Locations,
        };
        UserRegions { codes, inferred, basis, place: None, countries, utc }
    }

    /// The regions the filter and the score use for these preferences: the saved work regions,
    /// else the ones inferred from the saved locations. Only when both are empty, the profile's
    /// location, then the most recent role's (saved preferences always win).
    pub fn resolve(p: &crate::matching::preferences::Preferences) -> UserRegions {
        let saved = UserRegions::new(&p.work_regions, &p.locations);
        if !p.work_regions.is_empty() || !p.locations.is_empty() {
            return saved;
        }
        let pp = &p.profile_places;
        for (basis, place) in [(RegionBasis::ProfileLocation, &pp.location), (RegionBasis::RecentRole, &pp.recent_role)] {
            let Some(place) = place else { continue };
            let mut u = UserRegions::new(&[], std::slice::from_ref(place));
            if !u.is_empty() {
                u.basis = basis;
                u.place = Some(place.clone());
                return u;
            }
        }
        saved
    }

    pub fn is_empty(&self) -> bool {
        self.codes.is_empty()
    }

    /// One of the listing's regions covers a place the user can work in.
    pub fn region_included(&self, regions: &[String]) -> bool {
        let g = gazetteer();
        regions.iter().any(|r| g.expand(r).iter().any(|c| self.countries.contains(c)))
    }

    /// The user's offsets fall inside one of the windows, widened by [`TZ_TOLERANCE_MIN`].
    pub fn tz_included(&self, windows: &[TzWindow]) -> bool {
        windows.iter().any(|w| self.utc.iter().any(|&(a, b)| a <= w.max_utc + TZ_TOLERANCE_MIN && b >= w.min_utc - TZ_TOLERANCE_MIN))
    }
}

/// Words an on-site or hybrid location field adds around its places ("Berlin, on-site").
fn onsite_filler() -> &'static regex::Regex {
    static R: OnceLock<regex::Regex> = OnceLock::new();
    R.get_or_init(|| regex::Regex::new(r"(?i)\b(?:on[- ]?site|in[- ]office|office|hybrid)\b").expect("valid on-site pattern"))
}

/// The places an on-site (or hybrid) listing's location field names, when the field is only a
/// list of places with no doubt about any ("Berlin, Germany", "London (hybrid)"). None for anything
/// else (a remote listing, an ambiguous or unknown place, extra words): such a listing is never
/// hidden for where it is.
pub fn onsite_regions(location: &str, remote: bool) -> Option<Vec<String>> {
    if remote || says_remote(location) || location.trim().is_empty() {
        return None;
    }
    let cleaned = onsite_filler().replace_all(location, " ");
    let sk = skeleton(gazetteer(), &cleaned, 0)?;
    let p = patterns();
    if p.negation.is_match(&sk.text) {
        return None;
    }
    let rest = p.location_filler.replace_all(&sk.text, "");
    let rest: String = rest.chars().filter(|c| *c != PLACE_MARK && *c != TZ_MARK && !c.is_ascii_digit()).collect();
    // A city is where an on-site job is, so it counts in full here; an ambiguous name never does.
    if !rest.trim().is_empty() || sk.places.is_empty() || sk.places.iter().any(|(_, ambiguous, _)| *ambiguous) {
        return None;
    }
    let mut regions: Vec<String> = vec![];
    for (code, _, _) in &sk.places {
        if !regions.contains(code) {
            regions.push(code.clone());
        }
    }
    Some(regions)
}

/// "US", "US or Canada", "US, Canada or Mexico", "US time zones".
pub fn restriction_label(e: &Eligibility) -> String {
    let g = gazetteer();
    let mut parts: Vec<String> = e.regions.iter().map(|c| g.label(c).unwrap_or(c).to_string()).collect();
    parts.extend(e.timezones.iter().map(|t| t.label.clone()));
    match parts.as_slice() {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} or {last}", rest.join(", ")),
    }
}

/// The D3 decision for one listing's eligibility, and the reason label when it is hidden.
pub fn decide(e: &Eligibility, user: &UserRegions, hide_ineligible: bool) -> (Verdict, Option<String>) {
    if e.confidence < Confidence::Medium || user.is_empty() {
        return (Verdict::Check, None);
    }
    let restricted = !e.regions.is_empty() || !e.timezones.is_empty();
    if !restricted || user.region_included(&e.regions) || user.tz_included(&e.timezones) {
        return (Verdict::Ok, None);
    }
    if e.confidence == Confidence::High && hide_ineligible {
        return (Verdict::Excluded, Some(format!("Only {}", restriction_label(e))));
    }
    (Verdict::Check, None)
}
