//! Keyword extraction and ATS-style matching.

use anyhow::{Context, Result};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::OnceLock;

#[derive(Debug, Clone)]
pub struct Alias {
    pub text: String,
    pub case_sensitive: bool,
}

#[derive(Debug, Clone)]
pub struct Term {
    pub canonical: String,
    pub aliases: Vec<Alias>,
}

pub struct Lexicon {
    pub terms: Vec<Term>,
    /// Built on first use by [`JdAnalysis::new`] (see [`Prefilter`]).
    prefilter: OnceLock<Option<Prefilter>>,
}

/// A copy of the terms; the prefilter is built again on first use.
impl Clone for Lexicon {
    fn clone(&self) -> Self {
        Lexicon { terms: self.terms.clone(), prefilter: OnceLock::new() }
    }
}

/// One pass over a text that finds which aliases occur in it at all (ASCII case-insensitive, so
/// a superset of what [`find_all`] can match), so the whole-word search only runs for those.
/// Also holds the lowercased alias set used to spot unknown words. Matching a 300-listing set
/// spent most of its time searching every alias in every listing (E8, tests/evals_perf.rs).
struct Prefilter {
    ac: aho_corasick::AhoCorasick,
    /// Index of each term's first alias in the flat alias list.
    offsets: Vec<usize>,
    /// The alias count it was built for: a lexicon changed after the build is not prefiltered.
    aliases: usize,
    known: HashSet<String>,
}

impl Prefilter {
    fn build(terms: &[Term]) -> Option<Self> {
        let mut offsets = Vec::with_capacity(terms.len());
        let mut needles: Vec<&str> = vec![];
        for t in terms {
            offsets.push(needles.len());
            needles.extend(t.aliases.iter().map(|a| a.text.as_str()));
        }
        let ac = aho_corasick::AhoCorasick::builder().ascii_case_insensitive(true).build(&needles).ok()?;
        let known = terms.iter().flat_map(|t| t.aliases.iter().map(|a| a.text.to_lowercase())).collect();
        Some(Prefilter { ac, offsets, aliases: needles.len(), known })
    }

    /// Which aliases (flat index) occur anywhere in `text`.
    fn present(&self, text: &str) -> Vec<bool> {
        let mut seen = vec![false; self.aliases];
        for m in self.ac.find_overlapping_iter(text) {
            seen[m.pattern().as_usize()] = true;
        }
        seen
    }
}

impl Lexicon {
    pub fn load(path: &Path, extra_skills: &[String]) -> Result<Self> {
        let raw = std::fs::read_to_string(path)
            .with_context(|| format!("reading lexicon {}", path.display()))?;
        let mut lex = Lexicon { terms: Vec::new(), prefilter: OnceLock::new() };
        for line in raw.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            lex.add(line.split('|').map(str::trim).filter(|s| !s.is_empty()).collect());
        }
        // Profile skills: "React Query (TanStack Query)" contributes "React Query" and "TanStack Query".
        for item in extra_skills {
            let mut parts = vec![];
            if let Some((head, rest)) = item.split_once('(') {
                parts.push(head.trim());
                for p in rest.trim_end_matches(')').split(',') {
                    parts.push(p.trim());
                }
            } else {
                parts.push(item.trim());
            }
            for p in parts {
                if !p.is_empty() && !lex.matches_any(p) {
                    lex.add(vec![p]);
                }
            }
        }
        Ok(lex)
    }

    fn add(&mut self, names: Vec<&str>) {
        let aliases: Vec<Alias> = names
            .iter()
            .map(|n| match n.strip_prefix('=') {
                Some(t) => Alias { text: t.to_string(), case_sensitive: true },
                None => Alias { text: n.to_string(), case_sensitive: false },
            })
            .collect();
        let Some(first) = aliases.first() else { return };
        let canonical = first.text.clone();
        if let Some(t) = self.terms.iter_mut().find(|t| t.canonical.eq_ignore_ascii_case(&canonical)) {
            for a in aliases {
                if !t.aliases.iter().any(|x| x.text.eq_ignore_ascii_case(&a.text)) {
                    t.aliases.push(a);
                }
            }
        } else {
            self.terms.push(Term { canonical, aliases });
        }
    }

    /// The prefilter for the current terms, or `None` when it can't be built or the terms changed
    /// since it was built (then every alias is searched, as before).
    fn prefilter(&self) -> Option<&Prefilter> {
        let alias_count: usize = self.terms.iter().map(|t| t.aliases.len()).sum();
        let built = self.prefilter.get_or_init(|| Prefilter::build(&self.terms)).as_ref()?;
        (built.aliases == alias_count && built.offsets.len() == self.terms.len()).then_some(built)
    }

    /// True if `s` is exactly an alias of an existing term.
    fn matches_any(&self, s: &str) -> bool {
        self.terms.iter().any(|t| t.aliases.iter().any(|a| a.text.eq_ignore_ascii_case(s)))
    }

    /// Index of the term whose alias equals `s` exactly (case-insensitive).
    pub fn term_for_exact(&self, s: &str) -> Option<usize> {
        self.terms.iter().position(|t| t.aliases.iter().any(|a| a.text.eq_ignore_ascii_case(s)))
    }
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric()
}

/// Find whole-word occurrences of `needle`. Returns byte ranges into `hay`.
fn find_all(hay: &str, needle: &str, case_sensitive: bool) -> Vec<(usize, usize)> {
    if needle.is_empty() {
        return vec![];
    }
    // ASCII lowercasing keeps byte offsets identical, so ranges index the original text.
    let (h, n) = if case_sensitive {
        (hay.to_string(), needle.to_string())
    } else {
        (hay.to_ascii_lowercase(), needle.to_ascii_lowercase())
    };
    let needle_ends_sym = n.ends_with(['+', '#']);
    let mut out = vec![];
    for (i, _) in h.match_indices(&n) {
        let before = h[..i].chars().next_back();
        let after = h[i + n.len()..].chars().next();
        // Reject matches inside identifiers like "starknet-react", "starknet.js", "@scope/pkg".
        let ok_before = before.is_none_or(|c| !is_word(c) && !(matches!(c, '.' | '/' | '@' | '_' | '-') && h[..i - c.len_utf8()].chars().next_back().is_some_and(is_word)));
        let ok_after = after.is_none_or(|c| {
            !is_word(c) && (needle_ends_sym || !matches!(c, '+' | '#'))
                // "Node" must not match inside "Node.js"; "Next" not in "Next.js"
                && !(c == '.' && h[i + n.len() + 1..].starts_with(|d: char| d.is_ascii_alphabetic()))
        });
        if ok_before && ok_after {
            out.push((i, i + n.len()));
        }
    }
    out
}

/// Byte spans of every match of any of `term`'s aliases in `text`.
pub fn term_spans(text: &str, term: &Term) -> Vec<(usize, usize)> {
    term.aliases.iter().flat_map(|a| find_all(text, &a.text, a.case_sensitive)).collect()
}

pub fn term_in(text: &str, term: &Term) -> bool {
    term.aliases.iter().any(|a| !find_all(text, &a.text, a.case_sensitive).is_empty())
}

#[derive(Debug, Clone)]
pub struct JdTerm {
    pub term: usize,
    pub weight: f64,
    pub count: usize,
    /// Spelling used in the job description (mirrored on the resume where it differs).
    pub surface: String,
}

pub struct JdAnalysis {
    pub terms: Vec<JdTerm>,
    pub tokens: HashMap<String, f64>,
    pub unknown: Vec<(String, usize)>,
}

const STOP: &[&str] = &[
    "the", "and", "for", "with", "you", "your", "our", "are", "will", "that", "this", "have", "has",
    "from", "about", "who", "what", "work", "team", "teams", "role", "years", "year", "experience",
    "strong", "ability", "including", "such", "using", "into", "across", "within", "able", "also",
    "well", "they", "their", "them", "can", "not", "but", "all", "any", "more", "most", "other",
    "new", "help", "build", "building", "join", "we're", "you'll", "it's", "us", "is", "be", "an",
    "a", "of", "to", "in", "on", "or", "as", "at", "by", "we", "it", "if", "do", "who", "how",
    "plus", "bonus", "nice", "must", "should", "would", "could", "great", "good", "high", "based",
    "etc", "e.g", "i.e", "like", "one", "two", "three", "4+", "5+", "3+", "2+", "1+", "6+", "7+",
    "responsibilities", "requirements", "qualifications", "preferred", "required", "job",
    "company", "benefits", "salary", "location", "remote", "hybrid", "apply", "equal",
    "opportunity", "employer", "please", "every", "make", "making", "want", "need", "looking",
];

fn tokenize(text: &str) -> Vec<String> {
    text.split(|c: char| !(c.is_alphanumeric() || matches!(c, '+' | '#' | '.' | '-' | '/')))
        .map(|t| t.trim_matches(|c: char| matches!(c, '.' | '-' | '/')).to_lowercase())
        .filter(|t| t.len() >= 3 && !STOP.contains(&t.as_str()) && !t.chars().all(|c| c.is_ascii_digit()))
        .collect()
}

impl JdAnalysis {
    /// The analysis of a job description (jd-cleaning): the role, responsibilities, requirements
    /// and nice-to-have text count fully, the company preamble and intro at half weight, and the
    /// benefits, compensation, location and legal text not at all ([`crate::jobs::clean::analysis_parts`]).
    /// A term's weight is [`JdAnalysis::new`]'s (its count, capped at 3) with each count weighted by
    /// its section. The whole text when nothing is recognised or nothing known is left.
    pub fn for_jd(jd: &str, lex: &Lexicon) -> Self {
        if let Some(parts) = crate::jobs::clean::analysis_parts(jd) {
            let joined = parts.iter().map(|(t, _)| t.as_str()).collect::<Vec<_>>().join("\n");
            let mut a = Self::new(&joined, lex);
            if !a.terms.is_empty() {
                let mut weighted: HashMap<usize, f64> = HashMap::new();
                for w in [1.0, 0.5] {
                    let text = parts.iter().filter(|(_, pw)| *pw == w).map(|(t, _)| t.as_str()).collect::<Vec<_>>().join("\n");
                    if text.is_empty() {
                        continue;
                    }
                    for t in Self::new(&text, lex).terms {
                        *weighted.entry(t.term).or_default() += w * t.count as f64;
                    }
                }
                for t in &mut a.terms {
                    t.weight = weighted.get(&t.term).copied().unwrap_or(t.count as f64).min(3.0);
                }
                return a;
            }
        }
        Self::new(jd, lex)
    }

    pub fn new(jd: &str, lex: &Lexicon) -> Self {
        let mut terms = vec![];
        let pre = lex.prefilter();
        let present = pre.map(|p| p.present(jd));
        for (idx, t) in lex.terms.iter().enumerate() {
            let mut count = 0;
            let mut surface: Option<String> = None;
            for (ai, a) in t.aliases.iter().enumerate() {
                // An alias that does not occur at all has no whole-word match either.
                if let (Some(p), Some(seen)) = (pre, &present) {
                    if !seen[p.offsets[idx] + ai] {
                        continue;
                    }
                }
                let hits = find_all(jd, &a.text, a.case_sensitive);
                if surface.is_none() {
                    if let Some(&(s, e)) = hits.first() {
                        surface = Some(jd[s..e].to_string());
                    }
                }
                count += hits.len();
            }
            if count > 0 {
                terms.push(JdTerm {
                    term: idx,
                    weight: (count as f64).min(3.0),
                    count,
                    surface: surface.unwrap_or_else(|| t.canonical.clone()),
                });
            }
        }
        // A term whose aliases are all contained in a longer matched term (e.g. "React" inside
        // "React Native") still counts; the JD said it.

        let mut tf: HashMap<String, f64> = HashMap::new();
        for tok in tokenize(jd) {
            *tf.entry(tok).or_default() += 1.0;
        }
        let tokens = tf.into_iter().map(|(k, v)| (k, 1.0 + v.ln())).collect();

        // Capitalised / tech-looking words the lexicon doesn't know: hints for the user.
        let built_known;
        let known: &HashSet<String> = match pre {
            Some(p) => &p.known,
            None => {
                built_known = lex.terms.iter().flat_map(|t| t.aliases.iter().map(|a| a.text.to_lowercase())).collect();
                &built_known
            }
        };
        let mut unk: HashMap<String, usize> = HashMap::new();
        for raw in jd.split(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | ':' | '(' | ')' | '"' | '/')) {
            let w = raw.trim_matches(|c: char| !c.is_alphanumeric() && c != '+' && c != '#');
            if w.len() < 2 {
                continue;
            }
            let techy = w.chars().skip(1).any(|c| c.is_uppercase())
                || w.contains('.') && w.chars().any(|c| c.is_alphabetic())
                || w.chars().next().is_some_and(|c| c.is_uppercase()) && w.len() > 2;
            let lw = w.to_lowercase();
            if techy && !known.contains(&lw) && !STOP.contains(&lw.as_str()) {
                *unk.entry(w.to_string()).or_default() += 1;
            }
        }
        let mut unknown: Vec<(String, usize)> = unk.into_iter().filter(|(_, n)| *n >= 2).collect();
        unknown.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        unknown.truncate(20);

        JdAnalysis { terms, tokens, unknown }
    }

    pub fn total_weight(&self) -> f64 {
        self.terms.iter().map(|t| t.weight).sum()
    }

    /// Which JD terms appear in `text`.
    pub fn covered(&self, text: &str, lex: &Lexicon) -> HashSet<usize> {
        self.terms
            .iter()
            .filter(|jt| term_in(text, &lex.terms[jt.term]))
            .map(|jt| jt.term)
            .collect()
    }

    pub fn weight_of(&self, set: &HashSet<usize>) -> f64 {
        self.terms.iter().filter(|t| set.contains(&t.term)).map(|t| t.weight).sum()
    }

    /// Relevance of a snippet: weighted JD keyword hits plus light bag-of-words overlap.
    pub fn relevance(&self, text: &str, lex: &Lexicon) -> f64 {
        let kw = self.weight_of(&self.covered(text, lex));
        let toks: HashSet<String> = tokenize(text).into_iter().collect();
        let overlap: f64 = toks.iter().filter_map(|t| self.tokens.get(t)).sum();
        kw + 0.15 * overlap
    }

    pub fn surface_for(&self, term: usize) -> Option<&str> {
        self.terms.iter().find(|t| t.term == term).map(|t| t.surface.as_str())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn word_boundaries() {
        assert_eq!(find_all("Node.js and node", "node", false).len(), 1);
        assert_eq!(find_all("Node.js", "node.js", false).len(), 1);
        assert_eq!(find_all("C# and C++ and C", "C", true).len(), 1);
        assert_eq!(find_all("C# rocks", "C#", true).len(), 1);
        assert_eq!(find_all("we go fast; Go is great", "Go", true).len(), 1);
        assert_eq!(find_all("reactive React", "react", false).len(), 1);
        assert_eq!(find_all("Next.js apps. Next we", "Next", true).len(), 1);
        assert_eq!(find_all("starknet-react and starknet.js", "react", false).len(), 0);
        assert_eq!(find_all("starknet.js", "js", false).len(), 0);
        assert_eq!(find_all("(React) - React", "react", false).len(), 2);
    }
}
