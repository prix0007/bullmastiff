//! Query understanding (D9): quoted phrases, `-exclusions`, `OR` groups, and synonym expansion
//! (D10) for local matching; the queries sent to query-capable feeds (D11).
//!
//! Grammar: `"phrase"`; `-word` or `-"phrase"` (exclude); `a OR b` (upper-case `OR`, or `|`)
//! joins its neighbours into one any-of group; everything else is a word. `remote` is a location
//! word and is dropped (the remote switch is its control). A listing matches when every group has
//! an alternative (or one of its synonym expansions) in its title, company, tags or description,
//! and no excluded term is present. Words match as whole words, or by prefix from 4 characters
//! ("react" matches "reactjs"); phrases match as contiguous whole words.

use crate::jobsearch::Listing;
use crate::matching::synonyms;
use serde::{Deserialize, Serialize};

pub const MAX_QUERY_CHARS: usize = 200;
pub const MAX_GROUPS: usize = 12;
pub const MAX_ALTERNATIVES: usize = 8;
pub const MAX_EXCLUDED: usize = 8;
/// Queries one query-capable feed receives per search: the query and at most 2 extra (D11).
pub const MAX_SOURCE_QUERIES: usize = 3;
/// A word this long or longer also matches as a prefix ("react" -> "reactjs").
const PREFIX_FROM: usize = 4;

/// One alternative of a group: a word or a phrase, with its synonym expansions.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueryTerm {
    pub text: String,
    pub phrase: bool,
    pub expanded: Vec<String>,
}

/// Any one of its alternatives must be present.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueryGroup {
    pub any: Vec<QueryTerm>,
}

/// How a query was read (sent back as `query` in the search response).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedQuery {
    pub raw: String,
    pub groups: Vec<QueryGroup>,
    pub excluded: Vec<String>,
    /// Exactly what query-capable feeds were sent.
    pub source_queries: Vec<String>,
    /// e.g. "closing quote added", "sr read as senior".
    pub notes: Vec<String>,
}

/// A query that can't run ("add at least one word to search for").
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QueryError(pub String);

impl std::fmt::Display for QueryError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for QueryError {}

#[derive(Debug, PartialEq)]
enum Tok {
    Word(String),
    Phrase(String),
    Not(String, bool),
    Or,
}

/// Split the raw query into words, phrases, exclusions and ORs.
fn lex(raw: &str, notes: &mut Vec<String>) -> Vec<Tok> {
    let chars: Vec<char> = raw.chars().collect();
    let mut out = vec![];
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_whitespace() || c == ',' {
            i += 1;
            continue;
        }
        let negate = c == '-' && chars.get(i + 1).is_some_and(|n| !n.is_whitespace());
        if negate {
            i += 1;
        }
        if chars[i] == '"' {
            let start = i + 1;
            let end = chars[start..].iter().position(|&x| x == '"').map(|p| start + p);
            if end.is_none() && !notes.iter().any(|n| n == "closing quote added") {
                notes.push("closing quote added".into());
            }
            let stop = end.unwrap_or(chars.len());
            let text: String = synonyms::words(&chars[start..stop].iter().collect::<String>()).join(" ");
            i = stop + 1;
            if !text.is_empty() {
                out.push(if negate { Tok::Not(text, true) } else { Tok::Phrase(text) });
            }
            continue;
        }
        let start = i;
        while i < chars.len() && !chars[i].is_whitespace() && chars[i] != ',' && chars[i] != '"' {
            i += 1;
        }
        let w: String = chars[start..i].iter().collect();
        if w == "|" || (w == "OR" && !negate) {
            out.push(Tok::Or);
            continue;
        }
        let ws = synonyms::words(&w);
        if ws.is_empty() {
            continue;
        }
        let text = ws.join(" ");
        out.push(match (negate, ws.len() > 1) {
            (true, many) => Tok::Not(text, many),
            (false, true) => Tok::Phrase(text),
            (false, false) => Tok::Word(text),
        });
    }
    out
}

/// Role nouns that name the same job (fix-job-search-visa D6): "frontend developer" is also
/// written "frontend engineer".
const ROLE_NOUNS: &[&[&str]] = &[&["engineer", "developer", "programmer"], &["engineers", "developers", "programmers"]];

/// The text with its last word swapped for each other role noun ("developer" -> "engineer").
fn role_variants(text: &str) -> Vec<String> {
    let ws = synonyms::words(text);
    let Some((last, head)) = ws.split_last() else { return vec![] };
    let Some(group) = ROLE_NOUNS.iter().find(|g| g.contains(&last.as_str())) else { return vec![] };
    group.iter().filter(|n| **n != last.as_str()).map(|n| head.iter().map(String::as_str).chain(std::iter::once(*n)).collect::<Vec<_>>().join(" ")).collect()
}

fn term(text: String, phrase: bool) -> QueryTerm {
    let mut expanded = synonyms::expansions(&text);
    // A quoted phrase stays exact.
    for v in if phrase { vec![] } else { role_variants(&text) } {
        if !expanded.contains(&v) {
            expanded.push(v);
        }
    }
    QueryTerm { text, phrase, expanded }
}

/// Read a query (see the module docs).
pub fn parse(q: &str) -> Result<ParsedQuery, QueryError> {
    let raw: String = q.trim().chars().take(MAX_QUERY_CHARS).collect();
    let mut notes = vec![];
    let toks = lex(&raw, &mut notes);
    let mut excluded: Vec<String> = vec![];
    // Positive items in order: (text, phrase), with OR joins between neighbours.
    let mut items: Vec<Vec<(String, bool)>> = vec![];
    let mut join_next = false;
    let mut plain_run: Vec<String> = vec![];
    let flush = |run: &mut Vec<String>, items: &mut Vec<Vec<(String, bool)>>, notes: &mut Vec<String>| {
        if run.is_empty() {
            return;
        }
        // Abbreviations ("sr" -> "senior"), then consecutive words that form a family phrase
        // ("ui engineer") become one term.
        let (ws, read) = synonyms::expand_abbreviations(run);
        for n in read {
            if !notes.contains(&n) {
                notes.push(n);
            }
        }
        let mut i = 0;
        while i < ws.len() {
            match synonyms::phrase_at(&ws, i).filter(|(n, _)| *n > 1) {
                Some((n, _)) => {
                    items.push(vec![(ws[i..i + n].join(" "), false)]);
                    i += n;
                }
                None => {
                    items.push(vec![(ws[i].clone(), false)]);
                    i += 1;
                }
            }
        }
        run.clear();
    };
    for t in toks {
        match t {
            Tok::Not(text, _) => {
                if excluded.len() < MAX_EXCLUDED && !excluded.contains(&text) {
                    excluded.push(text);
                }
            }
            Tok::Or => {
                flush(&mut plain_run, &mut items, &mut notes);
                join_next = !items.is_empty();
            }
            Tok::Word(w) if w == "remote" => {}
            Tok::Word(w) | Tok::Phrase(w) if join_next => {
                join_next = false;
                if let Some(last) = items.last_mut() {
                    let phrase = w.contains(' ');
                    if last.len() < MAX_ALTERNATIVES {
                        last.push((w, phrase));
                    }
                }
            }
            Tok::Word(w) => plain_run.push(w),
            Tok::Phrase(p) => {
                flush(&mut plain_run, &mut items, &mut notes);
                items.push(vec![(p, true)]);
            }
        }
    }
    flush(&mut plain_run, &mut items, &mut notes);
    // An OR right after a word joins the word that came before it: words were flushed as single
    // groups, so "react OR vue" is [react] then vue joined into it above.
    if items.is_empty() {
        return Err(QueryError("add at least one word to search for".into()));
    }
    if items.len() > MAX_GROUPS {
        items.truncate(MAX_GROUPS);
        notes.push(format!("only the first {MAX_GROUPS} terms were used"));
    }
    let groups: Vec<QueryGroup> = items.into_iter().map(|alts| QueryGroup { any: alts.into_iter().map(|(t, p)| term(t, p)).collect() }).collect();
    let source_queries = source_queries(&groups);
    Ok(ParsedQuery { raw, groups, excluded, source_queries, notes })
}

/// D11: the positive non-OR words and phrases, plus at most 2 extra queries: the family head of a
/// term that differs from what was typed, or for an OR-only query its first two alternatives.
fn source_queries(groups: &[QueryGroup]) -> Vec<String> {
    let base: Vec<&str> = groups.iter().filter(|g| g.any.len() == 1).map(|g| g.any[0].text.as_str()).collect();
    let mut out: Vec<String> = vec![];
    if base.is_empty() {
        if let Some(g) = groups.first() {
            out.extend(g.any.iter().take(2).map(|t| t.text.clone()));
        }
        return out;
    }
    out.push(base.join(" "));
    for t in groups.iter().filter(|g| g.any.len() == 1).map(|g| &g.any[0]) {
        if let Some(head) = synonyms::head_of(&t.text) {
            if out.len() < MAX_SOURCE_QUERIES && !out.contains(&head) {
                out.push(head);
            }
        }
    }
    out
}

/// The searchable words of a listing. The title is also read with its abbreviations written out
/// ("Sr. Front-End Dev" -> "senior front end developer"), after its own words.
pub fn haystack(l: &Listing) -> Vec<String> {
    let mut v = synonyms::words(&l.title);
    let (full, read) = synonyms::expand_abbreviations(&v);
    if !read.is_empty() {
        v.extend(full);
    }
    v.extend(synonyms::words(&l.company));
    for t in &l.tags {
        v.extend(synonyms::words(t));
    }
    v.extend(synonyms::words(&l.description));
    v
}

/// `needle` (words) appears in `hay` contiguously; the last word may match by prefix when it has
/// at least [`PREFIX_FROM`] characters.
fn has(hay: &[String], needle: &[String]) -> bool {
    let Some((last, head)) = needle.split_last() else { return false };
    if hay.len() < needle.len() {
        return false;
    }
    let prefix = last.chars().count() >= PREFIX_FROM;
    hay.windows(needle.len()).any(|w| {
        let (w_last, w_head) = w.split_last().expect("windows are non-empty");
        w_head == head && (w_last == last || (prefix && w_last.starts_with(last.as_str())))
    })
}

/// `needle` appears in `hay` as contiguous whole words (no prefix): an exclusion is exact, so
/// `-java` never hides JavaScript.
fn has_exact(hay: &[String], needle: &[String]) -> bool {
    !needle.is_empty() && hay.windows(needle.len()).any(|w| w == needle)
}

impl QueryTerm {
    fn found_in(&self, hay: &[String]) -> bool {
        // A role-noun variant matches as whole words only: "engineer" is not "engineering".
        let roles = role_variants(&self.text);
        has(hay, &synonyms::words(&self.text))
            || self.expanded.iter().any(|t| if roles.contains(t) { has_exact(hay, &synonyms::words(t)) } else { has(hay, &synonyms::words(t)) })
    }
}

impl ParsedQuery {
    /// Whether a listing matches (see the module docs).
    pub fn matches(&self, l: &Listing) -> bool {
        self.matches_words(&haystack(l))
    }

    /// [`ParsedQuery::matches`] on a listing's [`haystack`].
    pub fn matches_words(&self, hay: &[String]) -> bool {
        self.groups.iter().all(|g| g.any.iter().any(|t| t.found_in(hay))) && !self.excluded.iter().any(|x| has_exact(hay, &synonyms::words(x)))
    }
}
