//! The headline from the job's own title (jd-title-headline D3), behind `engine::headline_for`.
//!
//! The role's words are kept as written, in order. Only ranks the profile doesn't support are
//! removed (with their joining words: "Head of", "Director of", ", Vice President", "Tech Lead"),
//! then the punctuation left dangling is tidied. Nothing is ever added: the result's words are a
//! subset of the role's. A rank is supported when any profile headline or experience title says it.
//!
//! A rank is a whole word even when punctuation joins it to other characters ("Staff+",
//! "Staff-Level", "Tech-Lead", "Sr.Staff", "[Staff]"): the compound that holds an unsupported rank
//! is removed whole. Invisible format characters are dropped and fullwidth letters folded before
//! matching, and a word mixing Latin with Cyrillic or Greek letters is never printed.

use crate::profile::Profile;

/// The ranks, as lowercase word sequences. Each group is one rank: "VP" and "Vice President" are
/// the same rank, so either in the profile supports both.
/// Abbreviations are matched with their dots removed ("V.P." is "vp", "Dir." is "dir"). The
/// vice-president grades are separate ranks: one never supports another.
const RANKS: &[&[&[&str]]] = &[
    &[&["staff"]],
    &[&["principal"]],
    &[&["lead"]],
    &[&["head", "of"], &["head"]],
    &[&["manager"], &["mgr"]],
    &[&["director"], &["dir"]],
    &[&["vice", "president"], &["vp"]],
    &[&["assistant", "vice", "president"], &["avp"]],
    &[&["senior", "vice", "president"], &["svp"]],
    &[&["executive", "vice", "president"], &["evp"]],
    &[&["distinguished"]],
    &[&["chief"]],
];

/// Words that make "Lead" a compound rank ("Tech Lead", "Team Lead"): removed with it.
const LEAD_PREFIX: &[&str] = &["tech", "team", "technical"];

/// Connector words that may not start or end a headline once a rank is gone.
const CONNECTORS: &[&str] = &["and", "or", "of", "at", "for", "the", "&"];

/// Separators that always stand alone as tokens, even inside a word ("Principal/Staff").
const SEPARATORS: &[char] = &[',', '/', '|', '&', '(', ')', ';', ':', '–', '—'];

/// Short role nouns, matched whole (a trailing level number allowed: "SDE3").
const NOUNS_EXACT: &[&str] = &["dev", "sde", "swe", "sre", "qa", "vp", "lead", "head", "admin", "intern", "owner", "chief"];
/// Role nouns matched as a word ending ("Softwareentwickler", "Engineers").
const NOUNS_END: &[&str] = &[
    "engineer", "developer", "designer", "analyst", "scientist", "architect", "programmer", "administrator",
    "consultant", "specialist", "technician", "researcher", "writer", "tester", "manager", "director", "president",
    "strategist", "coordinator", "advocate", "artist", "editor", "accountant", "recruiter",
    "marketer", "entwickler", "ingenieur", "associate", "representative", "producer", "partner",
    // French, Spanish, Portuguese and Italian role nouns (E11 language rows).
    "développeur", "développeuse", "developpeur", "desarrollador", "desarrolladora", "desenvolvedor",
    "desenvolvedora", "ingénieur", "ingeniero", "ingeniera", "engenheiro", "engenheira", "programador",
    "programadora", "sviluppatore", "sviluppatrice", "entwicklerin", "ingenieurin",
];

/// Trade terms that start with a rank word but name no rank ("Lead Generation"). When the rank is
/// unsupported, removing it would print a role the job never named, so the profile headline is
/// used instead (`from_role` gives None).
const RANK_TRADES: &[&[&str]] = &[&["lead", "generation"], &["lead", "gen"], &["staff", "augmentation"]];

#[derive(Clone, Debug)]
struct Tok {
    text: String,
    /// A word (has a letter or digit), as opposed to a separator.
    word: bool,
    /// Whitespace came before it in the role.
    space: bool,
}

/// Lowercase, with the Turkish dotted and dotless I read as "i".
fn fold_lower(s: &str) -> String {
    s.chars().map(|c| if matches!(c, '\u{130}' | '\u{131}') { 'i' } else { c }).collect::<String>().to_lowercase().replace('\u{307}', "")
}

impl Tok {
    fn lower(&self) -> String {
        fold_lower(self.text.trim_end_matches('.'))
    }

    /// The word's lowercase letter-and-digit runs ("Staff-Level" is staff, level; "Staff+" is staff).
    fn parts(&self) -> Vec<String> {
        fold_lower(&self.text).split(|c: char| !c.is_alphanumeric()).filter(|p| !p.is_empty()).map(str::to_string).collect()
    }

    /// The word with its dots removed, when it is only letters, digits and dots ("V.P." is "vp").
    fn undotted(&self) -> Option<String> {
        self.text.chars().all(|c| c.is_alphanumeric() || c == '.').then(|| fold_lower(&self.text.replace('.', "")))
    }

    /// Latin letters mixed with Cyrillic or Greek ones in one word (a lookalike rank).
    fn mixed_script(&self) -> bool {
        let latin = self.text.chars().any(|c| c.is_ascii_alphabetic() || ('\u{C0}'..='\u{24F}').contains(&c));
        let other = self.text.chars().any(|c| ('\u{370}'..='\u{3FF}').contains(&c) || ('\u{400}'..='\u{52F}').contains(&c));
        latin && other
    }
}

/// The role with invisible format and control characters dropped and fullwidth forms folded to
/// ASCII, so a hidden or wide rank is matched (and never printed) like a plain one.
fn normalise(s: &str) -> String {
    s.chars()
        .filter(|c| !crate::ai::assist::is_hidden_char(*c) || c.is_whitespace())
        .map(|c| match c {
            '\u{FF01}'..='\u{FF5E}' => char::from_u32(c as u32 - 0xFEE0).unwrap_or(c),
            '\u{3000}' => ' ',
            c => c,
        })
        .collect()
}

fn tokens(s: &str) -> Vec<Tok> {
    let s = normalise(s);
    let mut out = vec![];
    for chunk in s.split_whitespace() {
        let mut space = true;
        let mut cur = String::new();
        let flush = |cur: &mut String, out: &mut Vec<Tok>, space: &mut bool| {
            if !cur.is_empty() {
                let word = cur.chars().any(char::is_alphanumeric);
                out.push(Tok { text: std::mem::take(cur), word, space: *space });
                *space = false;
            }
        };
        for c in chunk.chars() {
            if SEPARATORS.contains(&c) {
                flush(&mut cur, &mut out, &mut space);
                out.push(Tok { text: c.to_string(), word: false, space });
                space = false;
            } else {
                cur.push(c);
            }
        }
        flush(&mut cur, &mut out, &mut space);
    }
    if let Some(first) = out.first_mut() {
        first.space = false;
    }
    out
}

/// Whether a rank's words start at `i` as consecutive whole word tokens.
fn matches_at(toks: &[Tok], i: usize, pat: &[&str]) -> bool {
    pat.iter().enumerate().all(|(k, w)| {
        toks.get(i + k).is_some_and(|t| t.word && (t.lower() == *w || (pat.len() == 1 && t.undotted().as_deref() == Some(*w))))
    })
}

/// A rank found in a role: `len` tokens from `start`, holding these rank groups.
struct Hit {
    start: usize,
    len: usize,
    groups: Vec<usize>,
}

/// The ranks in `toks`, left to right, the longest pattern first ("Assistant Vice President" is
/// one AVP, not a VP). A word whose letter runs hold a rank ("Staff+", "Tech-Lead") is one hit of
/// one token, with every rank group it holds.
fn rank_hits(toks: &[Tok]) -> Vec<Hit> {
    let mut out = vec![];
    let mut i = 0;
    while i < toks.len() {
        let whole = RANKS
            .iter()
            .enumerate()
            .flat_map(|(gi, g)| g.iter().filter(|pat| matches_at(toks, i, pat)).map(move |pat| (gi, pat.len())))
            .max_by_key(|(_, n)| *n);
        if let Some((gi, n)) = whole.filter(|(_, n)| *n > 1) {
            out.push(Hit { start: i, len: n, groups: vec![gi] });
            i += n;
            continue;
        }
        let t = &toks[i];
        let mut groups: Vec<usize> = whole.map(|(gi, _)| vec![gi]).unwrap_or_default();
        if t.word {
            let parts = t.parts();
            for (gi, g) in RANKS.iter().enumerate() {
                let inside = g.iter().any(|pat| parts.windows(pat.len()).any(|w| w.iter().zip(pat.iter()).all(|(a, b)| a == b)));
                if inside && !groups.contains(&gi) {
                    groups.push(gi);
                }
            }
        }
        if !groups.is_empty() {
            out.push(Hit { start: i, len: 1, groups });
        }
        i += 1;
    }
    out
}

/// Which rank groups any profile headline or experience title says.
fn supported(profile: &Profile) -> Vec<bool> {
    let mut sup = vec![false; RANKS.len()];
    let sources = profile.headlines.iter().map(String::as_str).chain(profile.experience.iter().map(|r| r.title.as_str()));
    for s in sources {
        for h in rank_hits(&tokens(s)) {
            h.groups.iter().for_each(|g| sup[*g] = true);
        }
    }
    sup
}

/// A role noun in any language the headline knows ("Engineer", "Entwickler", "Desarrollador" …).
pub fn is_role_noun(word: &str) -> bool {
    let w = word.trim_end_matches('.').to_lowercase();
    w.split('-').filter(|p| !p.is_empty()).any(|p| {
        let bare = p.trim_end_matches(|c: char| c.is_ascii_digit());
        let singular = p.strip_suffix('s').unwrap_or(p);
        NOUNS_EXACT.contains(&bare) || NOUNS_EXACT.contains(&singular) || NOUNS_END.iter().any(|n| p.ends_with(n) || singular.ends_with(n))
    })
}

fn is_connector(t: &Tok) -> bool {
    !t.word || CONNECTORS.contains(&t.lower().as_str())
}

/// The role with unsupported ranks removed, and those ranks as written, or None when nothing or
/// no role noun is left.
pub fn from_role(role: &str, profile: &Profile) -> Option<(String, Vec<String>)> {
    let toks = tokens(role);
    if toks.iter().any(Tok::mixed_script) {
        return None;
    }
    let supported = supported(profile);

    let rank_supported = |w: &str| RANKS.iter().zip(&supported).any(|(g, s)| *s && g.iter().any(|pat| pat.len() == 1 && pat[0] == w));
    let flat: Vec<String> = toks.iter().filter(|t| t.word).flat_map(Tok::parts).collect();
    if RANK_TRADES.iter().any(|pat| flat.windows(pat.len()).any(|w| w.iter().zip(pat.iter()).all(|(a, b)| a == b)) && !rank_supported(pat[0])) {
        return None;
    }

    let mut gone = vec![false; toks.len()];
    let mut removed: Vec<String> = vec![];
    for hit in rank_hits(&toks) {
        if hit.groups.iter().all(|g| supported[*g]) || gone[hit.start] {
            continue;
        }
        let i = hit.start;
        let mut start = i;
        if hit.len == 1 && toks[i].lower() == "lead" && i > 0 && !gone[i - 1] && toks[i - 1].word && LEAD_PREFIX.contains(&toks[i - 1].lower().as_str()) {
            start = i - 1;
        }
        let end = i + hit.len;
        let written: Vec<&str> = toks[start..end].iter().map(|t| t.text.as_str()).collect();
        let written = written.join(" ");
        if !removed.iter().any(|r| r.eq_ignore_ascii_case(&written)) {
            removed.push(written);
        }
        gone[start..end].iter_mut().for_each(|g| *g = true);
        // "Director of Engineering": the joining "of" goes with the rank.
        if toks.get(end).is_some_and(|t| t.word && t.lower() == "of") {
            gone[end] = true;
        }
    }

    let mut kept: Vec<Tok> = toks.into_iter().zip(gone).filter(|(_, g)| !g).map(|(t, _)| t).collect();
    if !removed.is_empty() {
        tidy(&mut kept);
    }
    if kept.is_empty() || !kept.iter().any(|t| t.word && is_role_noun(&t.text)) {
        return None;
    }
    let mut out = String::new();
    for (k, t) in kept.iter().enumerate() {
        let after_open = k > 0 && kept[k - 1].text == "(";
        if t.space && !out.is_empty() && !after_open {
            out.push(' ');
        }
        out.push_str(&t.text);
    }
    let out = out.trim().to_string();
    (!out.is_empty()).then_some((out, removed))
}

/// Drops what removal left dangling: empty parentheses, doubled separators, and connectors or
/// separators at either end (an opening parenthesis may not end it, a closing one not start it).
fn tidy(kept: &mut Vec<Tok>) {
    loop {
        let before = kept.len();
        if let Some(k) = (1..kept.len()).find(|&k| kept[k - 1].text == "(" && kept[k].text == ")") {
            kept.drain(k - 1..=k);
            continue;
        }
        let paren = |t: &Tok| t.text == "(" || t.text == ")";
        if let Some(k) = (1..kept.len()).find(|&k| !kept[k - 1].word && !kept[k].word && !paren(&kept[k - 1]) && !paren(&kept[k])) {
            kept.remove(k);
            continue;
        }
        if kept.first().is_some_and(|t| is_connector(t) && t.text != "(") {
            kept.remove(0);
            if let Some(f) = kept.first_mut() {
                f.space = false;
            }
            continue;
        }
        if kept.last().is_some_and(|t| is_connector(t) && t.text != ")") {
            kept.pop();
            continue;
        }
        if kept.len() == before {
            break;
        }
    }
}

/// The ranks in `role` the profile doesn't support, as written (for the report's note when the
/// role falls back to a profile headline).
pub fn unsupported_ranks(role: &str, profile: &Profile) -> Vec<String> {
    let toks = tokens(role);
    let supported = supported(profile);
    let mut out: Vec<String> = vec![];
    for hit in rank_hits(&toks).into_iter().filter(|h| !h.groups.iter().all(|g| supported[*g])) {
        let w = toks[hit.start..hit.start + hit.len].iter().map(|t| t.text.as_str()).collect::<Vec<_>>().join(" ");
        if !out.iter().any(|r| r.eq_ignore_ascii_case(&w)) {
            out.push(w);
        }
    }
    out
}
