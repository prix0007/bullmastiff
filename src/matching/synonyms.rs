//! Title synonyms and normalisation (D10): role families (frontend / front-end / UI engineer /
//! React developer, ...) and title abbreviations (sr -> senior), from
//! `resources/title-synonyms.toml`. Used for query expansion (D9), the extra source queries (D11),
//! the title-similarity feature and the cross-portal grouping key (D12). Local data only: no model,
//! and skill names are never rewritten.

use serde::Deserialize;
use std::collections::HashMap;
use std::sync::OnceLock;

const SYNONYMS_TOML: &str = include_str!("../../resources/title-synonyms.toml");
/// Most synonym expansions one query term gains.
pub const MAX_EXPANSIONS: usize = 6;
/// Role nouns a family phrase may end in; normalisation keeps them ("ui engineer" -> "frontend engineer").
const ROLE_NOUNS: &[&str] = &["engineer", "developer", "engineers", "developers"];

/// Legal suffixes a company is also named without ("Lumen Demo Co Inc" is "Lumen Demo").
pub const LEGAL_SUFFIXES: &[&str] = &[
    "inc", "incorporated", "ltd", "limited", "llc", "llp", "gmbh", "sas", "sarl", "sa", "ag", "bv", "nv", "corp", "corporation", "co", "plc", "pvt", "private", "oy", "ab", "as", "srl",
    "spa", "ltda", "pty", "kk",
];

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Family {
    pub head: String,
    pub phrases: Vec<String>,
    /// Related roles, not the same role: used for query expansion only, never to rewrite a title.
    #[serde(default)]
    pub related: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Raw {
    family: Vec<Family>,
    abbreviations: HashMap<String, String>,
    role_only: HashMap<String, String>,
}

struct Map {
    families: Vec<Family>,
    /// Normalised phrase -> family index.
    phrases: HashMap<String, usize>,
    max_words: usize,
    abbreviations: HashMap<String, Vec<String>>,
    role_only: HashMap<String, Vec<String>>,
}

fn map() -> &'static Map {
    static M: OnceLock<Map> = OnceLock::new();
    M.get_or_init(|| {
        let raw: Raw = toml::from_str(SYNONYMS_TOML).expect("resources/title-synonyms.toml is valid (tests/synonyms.rs checks it)");
        let mut phrases = HashMap::new();
        let mut max_words = 1;
        for (i, f) in raw.family.iter().enumerate() {
            for p in f.phrases.iter().chain(std::iter::once(&f.head)) {
                let t = words(p);
                max_words = max_words.max(t.len());
                phrases.entry(t.join(" ")).or_insert(i);
            }
        }
        let split = |m: HashMap<String, String>| m.into_iter().map(|(k, v)| (k.to_lowercase(), words(&v))).collect();
        Map { families: raw.family, phrases, max_words, abbreviations: split(raw.abbreviations), role_only: split(raw.role_only) }
    })
}

/// Lower-case words; `+` and `#` stay part of a word ("c++", "c#").
pub fn words(s: &str) -> Vec<String> {
    s.split(|c: char| !(c.is_alphanumeric() || c == '+' || c == '#')).filter(|t| !t.is_empty()).map(str::to_lowercase).collect()
}

/// A phrase as normalised words joined by one space ("Front-End" -> "front end").
pub fn norm(s: &str) -> String {
    words(s).join(" ")
}

pub fn families() -> &'static [Family] {
    &map().families
}

/// Words with title abbreviations written out ("sr" -> "senior", "fe dev" -> "frontend developer").
/// Returns the words and each abbreviation that was read ("sr read as senior").
pub fn expand_abbreviations(ws: &[String]) -> (Vec<String>, Vec<String>) {
    let m = map();
    let mut out = vec![];
    let mut notes = vec![];
    for (i, w) in ws.iter().enumerate() {
        let before_role = ws.get(i + 1).is_some_and(|n| ["engineer", "developer", "dev", "eng", "engr", "engineers", "developers", "devs"].contains(&n.as_str()));
        let hit = m.abbreviations.get(w).or_else(|| before_role.then(|| m.role_only.get(w)).flatten());
        match hit {
            Some(full) => {
                notes.push(format!("{w} read as {}", full.join(" ")));
                out.extend(full.iter().cloned());
            }
            None => out.push(w.clone()),
        }
    }
    (out, notes)
}

/// The family a whole phrase belongs to.
fn family_of(phrase: &str) -> Option<&'static Family> {
    let m = map();
    m.phrases.get(phrase).map(|&i| &m.families[i])
}

/// Up to [`MAX_EXPANSIONS`] other phrases of `phrase`'s family (as written in the map), or none.
pub fn expansions(phrase: &str) -> Vec<String> {
    let key = norm(phrase);
    let Some(f) = family_of(&key) else { return vec![] };
    let mut out: Vec<String> = vec![];
    for p in std::iter::once(&f.head).chain(&f.phrases) {
        let p = p.to_lowercase();
        if norm(&p) != key && !out.contains(&p) && out.len() < MAX_EXPANSIONS {
            out.push(p);
        }
    }
    out
}

/// The canonical head of `phrase`'s family when it differs from the phrase ("ui engineer" -> "frontend").
pub fn head_of(phrase: &str) -> Option<String> {
    let key = norm(phrase);
    family_of(&key).map(|f| f.head.clone()).filter(|h| norm(h) != key)
}

/// The longest family phrase starting at `ws[i]`: (its length in words, the family).
pub fn phrase_at(ws: &[String], i: usize) -> Option<(usize, &'static Family)> {
    let m = map();
    (1..=m.max_words.min(ws.len() - i)).rev().find_map(|n| family_of(&ws[i..i + n].join(" ")).map(|f| (n, f)))
}

/// A title in canonical form: lower case, no punctuation, abbreviations written out, and each
/// family phrase replaced by its head ("Sr. Front-End Dev" -> "senior frontend developer",
/// "UI Engineer" -> "frontend engineer").
pub fn normalise_title(title: &str) -> String {
    let (ws, _) = expand_abbreviations(&words(title));
    let mut out: Vec<String> = vec![];
    let mut i = 0;
    while i < ws.len() {
        match phrase_at(&ws, i).filter(|(_, f)| !f.related) {
            Some((n, f)) => {
                let head = words(&f.head);
                let last = &ws[i + n - 1];
                out.extend(head.iter().cloned());
                // "ui engineer" keeps its role noun unless the head already ends in one.
                if n > 1 && ROLE_NOUNS.contains(&last.as_str()) && head.last() != Some(last) {
                    out.push(last.clone());
                }
                i += n;
            }
            None => {
                out.push(ws[i].clone());
                i += 1;
            }
        }
    }
    out.join(" ")
}

/// A company name for grouping: lower-case words without trailing legal suffixes.
pub fn company_norm(company: &str) -> String {
    let mut ws = words(company);
    while ws.len() > 1 && ws.last().is_some_and(|w| LEGAL_SUFFIXES.contains(&w.as_str())) {
        ws.pop();
    }
    ws.join(" ")
}
