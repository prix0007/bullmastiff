//! The summary opens with the job's title (summary-follows-title D1).
//!
//! When a build's headline comes from the job title, the summary's opening role phrase (from the
//! first sentence's start through its first run of role nouns, within 8 words) becomes that
//! headline. A leading article ("A", "An", "The") is kept, with a/an chosen by the headline's
//! sound. Every word after the opening stays as written: the swap never adds a fact, it only
//! replaces the role words the user wrote with the job's own (rank-free) title.
//!
//! No swap, and the summary as written, when the opening holds no role noun in its first 8 words
//! (or holds facts before the role: "Five years as a data engineer"), or when the opening phrase
//! carries profile markup (`**bold**`, `[label](url)`).

use crate::profile::Profile;

/// The notes a report shows when the summary stays as written (the HUD's copy).
pub const NO_OPENING: &str = "no opening role found";
pub const FORMATTED: &str = "opening has formatting";
pub const OWN_TEXT: &str = "your own text for this resume";
pub const NOT_FROM_JOB: &str = "headline not from the job";

/// The words scanned for the opening role.
const SCAN_WORDS: usize = 8;

/// A swap's result.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Swap {
    /// The summary with its opening swapped (or unchanged).
    pub text: String,
    /// Whether the opening is now the headline.
    pub swapped: bool,
    /// Why it was not swapped ([`NO_OPENING`] or [`FORMATTED`]).
    pub note: Option<String>,
    /// The new opening: the kept article (if any) and the headline. Empty when not swapped.
    pub opening: String,
}

impl Swap {
    fn kept(summary: &str, note: &str) -> Swap {
        Swap { text: summary.to_string(), swapped: false, note: Some(note.to_string()), opening: String::new() }
    }
}

/// Role nouns that are also verbs a summary starts with ("Leads frontend teams"): a role only when
/// they are not the first word.
const VERB_LIKE: &[&str] = &["lead", "leads", "head", "heads", "partner", "partners", "advocate", "advocates", "associate", "associates", "produce", "chief"];

/// Words that, before the role noun, mean the opening is not a plain role phrase (a fact or a
/// sentence comes first: "Five years as a data engineer", "I am a frontend engineer").
const NOT_A_ROLE_PHRASE: &[&str] = &[
    "i", "i'm", "im", "am", "is", "are", "was", "were", "be", "been", "have", "has", "had", "my", "our", "we", "as", "of", "with", "in", "at", "for",
    "on", "by", "to", "from", "over", "who", "that", "which", "since", "years", "year", "months", "a", "an", "the",
];

/// Abbreviations whose dot does not end a sentence.
const ABBREVIATIONS: &[&str] = &["sr", "jr", "mr", "ms", "mrs", "dr", "st", "e.g", "i.e", "etc", "vs", "approx", "inc", "co", "ltd"];

/// A word of the first sentence: its byte span in the summary and its letters for matching.
struct Word {
    start: usize,
    end: usize,
    /// Without the punctuation around it ("engineer," is "engineer").
    core: String,
    /// Punctuation follows its letters ("engineer," or "engineer!"): it ends a noun run.
    trailing: bool,
}

/// The byte index where the first sentence ends (after its `.`, `!` or `?`), or the text's end.
fn first_sentence_end(s: &str) -> usize {
    for (i, c) in s.char_indices() {
        if !matches!(c, '.' | '!' | '?') {
            continue;
        }
        let next = s[i + 1..].chars().next();
        if !next.is_none_or(char::is_whitespace) {
            continue;
        }
        if c == '.' {
            let word_start = s[..i].rfind(char::is_whitespace).map_or(0, |k| k + 1);
            let word = s[word_start..i].trim_start_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
            if ABBREVIATIONS.contains(&word.as_str()) || (word.chars().count() == 1 && word.chars().all(char::is_alphabetic)) {
                continue;
            }
        }
        return i + 1;
    }
    s.len()
}

fn words(s: &str, end: usize) -> Vec<Word> {
    let mut out = vec![];
    let mut start: Option<usize> = None;
    let push = |out: &mut Vec<Word>, a: usize, b: usize| {
        let raw = &s[a..b];
        let core = raw.trim_matches(|c: char| !c.is_alphanumeric());
        let trailing = raw.trim_end_matches(|c: char| !c.is_alphanumeric()).len() < raw.len();
        out.push(Word { start: a, end: b, core: core.to_string(), trailing });
    };
    for (i, c) in s[..end].char_indices() {
        match (c.is_whitespace(), start) {
            (true, Some(a)) => {
                push(&mut out, a, i);
                start = None;
            }
            (false, None) => start = Some(i),
            _ => {}
        }
    }
    if let Some(a) = start {
        push(&mut out, a, end);
    }
    out
}

fn is_article(w: &str) -> bool {
    matches!(w.to_lowercase().as_str(), "a" | "an" | "the")
}

/// Whether word `i` of the opening is a role noun.
fn role_noun(w: &Word, i: usize) -> bool {
    if w.core.is_empty() || !w.core.chars().any(char::is_alphabetic) {
        return false;
    }
    if i == 0 && VERB_LIKE.contains(&w.core.to_lowercase().as_str()) {
        return false;
    }
    crate::core::headline::is_role_noun(&w.core)
}

/// Number words: a count before the role is a fact ("Ten frontend engineers", "Five-year ...").
const NUMBER_WORDS: &[&str] = &[
    "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "fifteen", "twenty", "thirty", "forty", "fifty", "hundred",
    "dozen",
];

/// Units of time: "12-year", "10yrs", or a number followed by "years".
const TIME_UNITS: &[&str] = &["year", "years", "yr", "yrs", "month", "months", "mo", "week", "weeks", "day", "days", "decade", "decades"];

/// Whether `w` (followed by `next`) is a fact rather than a modifier of the role: a number ("5",
/// "10+", "1,000"), a number word, or a count of time ("12-year", "Five-year", "10 years"). An
/// alphanumeric modifier like "Web3", "L2", "3D" or "10x" is not a fact.
fn is_fact(w: &Word, next: Option<&Word>) -> bool {
    let lower = w.core.to_lowercase();
    let numeric = |t: &str| !t.is_empty() && t.chars().any(|c| c.is_ascii_digit()) && t.chars().all(|c| c.is_ascii_digit() || matches!(c, ',' | '.' | '+' | '%'));
    let count = |t: &str| numeric(t) || NUMBER_WORDS.contains(&t);
    if count(&lower) {
        return true;
    }
    // "12-year", "Five-year", "10yrs": a count joined to a unit of time.
    let digits_end = lower.find(|c: char| !c.is_ascii_digit()).unwrap_or(lower.len());
    let (head, unit) = match lower.split_once('-') {
        Some((h, u)) => (h.to_string(), u.to_string()),
        None => (lower[..digits_end].to_string(), lower[digits_end..].to_string()),
    };
    if count(&head) && TIME_UNITS.contains(&unit.as_str()) {
        return true;
    }
    // "10 years ...": a number followed by a unit of time.
    lower.chars().any(|c| c.is_ascii_digit()) && next.is_some_and(|n| TIME_UNITS.contains(&n.core.to_lowercase().as_str()))
}

/// The opening role run in `ws`: (article word count, index of the run's last word), or None.
fn opening_run(ws: &[Word]) -> Option<(usize, usize)> {
    let article = usize::from(ws.first().is_some_and(|w| is_article(&w.core) && !w.trailing));
    let first = (article..ws.len().min(SCAN_WORDS)).find(|&i| role_noun(&ws[i], i))?;
    // Facts or a sentence before the role: not a role phrase.
    let before = &ws[article..first];
    if before.iter().enumerate().any(|(k, w)| NOT_A_ROLE_PHRASE.contains(&w.core.to_lowercase().as_str()) || is_fact(w, before.get(k + 1).or(ws.get(first)))) {
        return None;
    }
    let mut last = first;
    while !ws[last].trailing && last + 1 < ws.len() && role_noun(&ws[last + 1], last + 1) {
        last += 1;
    }
    Some((article, last))
}

/// "an" before a vowel sound: a vowel letter, or an acronym whose first letter's name starts with
/// one ("an SDE", "an ML Engineer"; "a UI Developer", "a QA Engineer").
fn wants_an(headline: &str) -> bool {
    let first = headline.split_whitespace().next().unwrap_or("");
    let word = first.trim_matches(|c: char| !c.is_alphanumeric());
    // Only the letters count: "R&D" and "M.L." are the acronyms "RD" and "ML".
    let letters: String = word.trim_end_matches(|c: char| c.is_ascii_digit()).chars().filter(|c| c.is_alphabetic()).collect();
    let letters = letters.as_str();
    let Some(c0) = letters.chars().next() else { return false };
    let acronym = letters.chars().count() >= 2 && letters.chars().all(|c| c.is_ascii_uppercase());
    if acronym || letters.chars().count() == 1 {
        return "AEFHILMNORSX".contains(c0.to_ascii_uppercase());
    }
    let l = letters.to_lowercase();
    if ["hour", "honest", "honor", "honour", "heir"].iter().any(|p| l.starts_with(p)) {
        return true;
    }
    if ["uni", "use", "usu", "uti", "ure", "eu", "one", "once", "ubi"].iter().any(|p| l.starts_with(p)) {
        return false;
    }
    matches!(l.chars().next(), Some('a' | 'e' | 'i' | 'o' | 'u'))
}

/// `word` with its first letter's case set like `like`'s.
fn case_like(word: &str, like: &str) -> String {
    let (Some(h), Some(l)) = (word.chars().next(), like.chars().next()) else { return word.to_string() };
    let h2: String = if l.is_uppercase() { h.to_uppercase().collect() } else if l.is_lowercase() && h.is_uppercase() && !word.chars().nth(1).is_some_and(char::is_uppercase) { h.to_lowercase().collect() } else { h.to_string() };
    format!("{h2}{}", &word[h.len_utf8()..])
}

fn has_formatting(s: &str) -> bool {
    s.contains("**") || s.contains('[') || s.contains("](") || s.contains('\\') || crate::latex::has_markup(s)
}

/// The summary with its opening role phrase replaced by `headline` (D1).
pub fn swap_opening(summary: &str, headline: &str) -> Swap {
    let headline = headline.trim();
    let end = first_sentence_end(summary);
    let ws = words(summary, end);
    let Some((article, last)) = opening_run(&ws) else {
        // A role hidden by markup ("**Frontend engineer**", "[engineer](url)") is formatting.
        let plain = crate::latex::plain(&summary[..end]);
        let pw = words(&plain, plain.len());
        let note = if has_formatting(&summary[..end]) && opening_run(&pw).is_some() { FORMATTED } else { NO_OPENING };
        return Swap::kept(summary, note);
    };
    if headline.is_empty() {
        return Swap::kept(summary, NO_OPENING);
    }
    // The phrase through the last noun's letters (punctuation after it is kept).
    let noun = &ws[last];
    let core_at = summary[noun.start..noun.end].find(noun.core.as_str()).map_or(noun.end, |k| noun.start + k + noun.core.len());
    if has_formatting(&summary[..core_at]) {
        return Swap::kept(summary, FORMATTED);
    }
    let (prefix, from) = if article == 1 {
        let a = &ws[0];
        let written = &summary[a.start..a.end];
        let lower = written.to_lowercase();
        let new_article = if lower == "the" {
            written.to_string()
        } else {
            case_like(if wants_an(headline) { "an" } else { "a" }, written)
        };
        (format!("{new_article} {headline}"), core_at)
    } else {
        (case_like(headline, &summary[ws[0].start..]), core_at)
    };
    let lead = &summary[..ws[0].start];
    let opening = format!("{lead}{prefix}");
    Swap { text: format!("{opening}{}", &summary[from..]), swapped: true, note: None, opening }
}

/// The rules a cached answer was written under: part of its key, so a mission polished under older
/// rules is asked again once on its next rebuild.
const RULES: &str = "summary-aligns-with-jd";

/// What the cached polish is keyed by: the summary as written, the headline and the job
/// description (16 hex digits of their SHA-256).
pub fn cache_key(summary: &str, headline: &str, jd: &str) -> String {
    use sha2::{Digest, Sha256};
    let d = Sha256::digest(format!("{RULES}\n{summary}\n{headline}\n{jd}").as_bytes());
    d.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// The shortest and longest polish, as a share of the swapped summary's length.
pub const MIN_SHARE: f64 = 0.6;
pub const MAX_SHARE: f64 = 1.4;

fn squash(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// The only words a polish may use that the summary's own text (after the swapped opening) does
/// not: articles, a few prepositions and conjunctions to reorder and merge sentences, "I"/"my" and
/// the auxiliaries "is"/"are"/"has"/"have". None names a fact on its own: whatever follows "at",
/// "by" or "has" must still be the summary's own word. Words that change a claim's size or truth
/// ("over", "not", "never", "led", "team", "senior") are deliberately absent.
pub const FUNCTION_WORDS: &[&str] =
    &["a", "an", "the", "and", "with", "of", "to", "for", "in", "on", "at", "by", "as", "who", "that", "i", "my", "is", "are", "has", "have"];

/// The words of `s`: its maximal letter-and-digit runs, lower-cased ("D3.js" is d3, js;
/// "Frontend-focused" is frontend, focused). No stemming: "built" is not "builds".
fn word_runs(s: &str) -> Vec<String> {
    s.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect()
}

/// The whitespace-separated chunks of `s` holding a digit, without the punctuation around them
/// ("1.5", "4,000", "D3.js", "35"), lower-cased: a number is used only as the summary writes it.
fn number_chunks(s: &str) -> Vec<String> {
    s.split_whitespace()
        .map(|c| c.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase())
        .filter(|c| c.chars().any(char::is_numeric))
        .collect()
}

/// A Latin letter (ASCII, Latin-1, Latin Extended A/B and Additional).
fn latin(c: char) -> bool {
    c.is_ascii_alphabetic() || ('\u{C0}'..='\u{24F}').contains(&c) || ('\u{1E00}'..='\u{1EFF}').contains(&c)
}

/// A word mixing Latin letters with letters of another script (a lookalike "ѕtaff", a fullwidth
/// "Ｓtaff").
fn mixed_script(word: &str) -> bool {
    word.chars().any(latin) && word.chars().any(|c| c.is_alphabetic() && !latin(c))
}

/// The byte index in `answer` just after its first `n` non-whitespace characters.
fn after_non_space(answer: &str, n: usize) -> usize {
    let mut seen = 0;
    for (i, c) in answer.char_indices() {
        if seen == n {
            return i;
        }
        if !c.is_whitespace() {
            seen += 1;
        }
    }
    answer.len()
}

/// Each unsupported rank in `ws` (the longest first: "head of", "vice president"): its start, its
/// word count and its words.
fn rank_spans(ws: &[String], profile: &Profile) -> Vec<(usize, usize, String)> {
    let mut out = vec![];
    let mut i = 0;
    while i < ws.len() {
        let hit = (1..=3usize).rev().filter(|n| i + n <= ws.len()).find_map(|n| {
            let w = ws[i..i + n].join(" ");
            crate::core::headline::unsupported_ranks(&w, profile).iter().any(|r| r.eq_ignore_ascii_case(&w)).then_some((n, w))
        });
        match hit {
            Some((n, w)) => {
                out.push((i, n, w));
                i += n;
            }
            None => i += 1,
        }
    }
    out
}

/// The words around a rank: (the word before, the word after), None at either end.
fn context(ws: &[String], start: usize, n: usize) -> (Option<&str>, Option<&str>) {
    (start.checked_sub(1).map(|k| ws[k].as_str()), ws.get(start + n).map(String::as_str))
}

/// An unsupported rank the answer adds: said more often than the summary says it, next to a role
/// noun ("staff engineer", "lead developer"), or in a place the summary never puts it ("I lead the
/// design system" moved to "team lead").
fn added_rank(answer: &[String], summary: &[String], profile: &Profile) -> Option<String> {
    let (a, s) = (rank_spans(answer, profile), rank_spans(summary, profile));
    let count = |spans: &[(usize, usize, String)], w: &str| spans.iter().filter(|x| x.2 == w).count();
    for (start, n, w) in &a {
        let (before, after) = context(answer, *start, *n);
        let by_role = [before, after].into_iter().flatten().any(crate::core::headline::is_role_noun);
        let same_place = s.iter().any(|(ss, sn, sw)| sw == w && context(summary, *ss, *sn) == (before, after));
        if count(&a, w) > count(&s, w) || by_role || !same_place {
            return Some(w.clone());
        }
    }
    None
}

/// The only words, besides [`FUNCTION_WORDS`], a sentence that lists the profile's skills may use.
pub const SKILL_SENTENCE_WORDS: &[&str] = &["also", "works", "skilled", "uses", "including"];

/// `s` cut into sentences.
fn sentences(s: &str) -> Vec<&str> {
    let (mut out, mut rest) = (vec![], s);
    while !rest.trim().is_empty() {
        let (a, b) = rest.split_at(first_sentence_end(rest));
        out.push(a);
        rest = b;
    }
    out
}

/// The profile lines a summary sentence may be written from, as plain text: every bullet of every
/// role and project that is not hidden for this resume.
pub fn evidence_lines(profile: &Profile) -> Vec<String> {
    let roles = profile.experience.iter().flat_map(|r| r.bullets.iter().filter(|b| !b.hidden).map(|b| b.text.as_str()));
    let projects = profile.projects.iter().flat_map(|p| p.bullets.iter().map(String::as_str));
    roles.chain(projects).map(crate::latex::plain).collect()
}

/// Each number of `s` with the word before and the word after it, lower-cased.
fn numbers_in_place(s: &str) -> Vec<(Option<String>, String, Option<String>)> {
    let ws: Vec<String> = s.split_whitespace().map(|w| w.trim_matches(|c: char| !c.is_alphanumeric() && c != '%' && c != '+').to_lowercase()).filter(|w| !w.is_empty()).collect();
    let at = |i: Option<usize>| i.and_then(|i| ws.get(i)).cloned();
    (0..ws.len()).filter(|&i| ws[i].chars().any(char::is_numeric)).map(|i| (at(i.checked_sub(1)), ws[i].clone(), at(Some(i + 1)))).collect()
}

/// Whether `sentence` only restates one profile line: every word is that line's (or a function
/// word), and every number stands between the same two words as there ("used by 40 finance
/// analysts"), so a figure can't move to another claim. A percentage may also end the sentence
/// ("by about 30%."): it needs no unit after it.
fn restates(sentence: &str, line: &str) -> bool {
    let own = word_runs(line);
    let placed = numbers_in_place(line);
    word_runs(sentence).iter().all(|w| own.contains(w) || FUNCTION_WORDS.contains(&w.as_str())) && numbers_in_place(sentence).iter().all(|n| placed.contains(n) || (n.2.is_none() && n.1.ends_with('%') && placed.iter().any(|p| (&p.0, &p.1) == (&n.0, &n.1))))
}

/// Whether `sentence` only lists skills of the profile's skill groups, as written there ("Also
/// works with GraphQL and Docker.").
fn lists_skills(sentence: &str, profile: &Profile) -> bool {
    let mut items: Vec<String> = profile.skills.iter().flat_map(|g| g.items.iter().map(|i| crate::latex::plain(i).trim().to_string())).filter(|i| !i.is_empty()).collect();
    items.sort_by_key(|i| std::cmp::Reverse(i.len()));
    let mut left = sentence.to_string();
    let mut found = false;
    for item in &items {
        let mut from = 0;
        while let Some(k) = left[from..].find(item.as_str()).map(|k| from + k) {
            let end = k + item.len();
            let edge = |c: Option<char>| !c.is_some_and(|c| c.is_alphanumeric() || matches!(c, '+' | '#'));
            if edge(left[..k].chars().next_back()) && edge(left[end..].chars().next()) {
                left.replace_range(k..end, " , ");
                found = true;
                from = k + 3;
            } else {
                from = end;
            }
        }
    }
    found && word_runs(&left).iter().all(|w| FUNCTION_WORDS.contains(&w.as_str()) || SKILL_SENTENCE_WORDS.contains(&w.as_str()))
}

/// Unique items, in order.
fn unique(items: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for i in items {
        if !out.contains(&i) {
            out.push(i);
        }
    }
    out
}

/// The checks a polish must pass besides the improve fact guard (D3). The polish is printed
/// without review, so it is held to an allow-list, not just a guard:
/// - it starts with the swapped opening (case and whitespace aside), ending at a word boundary
///   ("Engineer" is not "Engineering Manager");
/// - it is 60-140% of the swapped text's length;
/// - it has no hidden characters and no word mixing Latin with another script;
/// - every sentence after the opening comes from ONE place (summary-aligns-with-jd): the summary's
///   own words after its opening (the headline's are not: a job-title skill never reaches the
///   body), one bullet of the profile ([`evidence_lines`]), or the profile's listed skills. Each
///   may add [`FUNCTION_WORDS`]. Two true lines are never spliced into one claim;
/// - every number is written exactly as its source writes it;
/// - every unsupported rank keeps the summary's count and place and stands by no role noun.
///
/// None means ok; else the reason.
pub fn polish_problem(answer: &str, swap: &Swap, profile: &Profile) -> Option<String> {
    let opening_miss = || Some(format!("doesn't start with \"{}\"", swap.opening.trim()));
    if !swap.swapped || !squash(answer).starts_with(&squash(&swap.opening)) {
        return opening_miss();
    }
    let rest_at = after_non_space(answer, swap.opening.chars().filter(|c| !c.is_whitespace()).count());
    let rest = &answer[rest_at..];
    if rest.chars().next().is_some_and(|c| c.is_alphanumeric() || matches!(c, '-' | '\'' | '\u{2019}' | '_')) {
        return opening_miss();
    }
    let (a, s) = (answer.trim().chars().count() as f64, swap.text.trim().chars().count() as f64);
    if a < MIN_SHARE * s {
        return Some(format!("is too short ({:.0}% of the summary)", 100.0 * a / s.max(1.0)));
    }
    if a > MAX_SHARE * s {
        return Some(format!("is too long ({:.0}% of the summary)", 100.0 * a / s.max(1.0)));
    }
    if answer.chars().any(|c| crate::ai::assist::is_hidden_char(c) && !c.is_whitespace()) {
        return Some("has hidden characters".into());
    }
    let mixed = unique(answer.split(|c: char| !c.is_alphanumeric()).filter(|w| mixed_script(w)).map(str::to_string));
    if !mixed.is_empty() {
        return Some(format!("mixes letters from another script ({})", mixed.join(", ")));
    }
    let tail = swap.text.strip_prefix(swap.opening.as_str()).unwrap_or(&swap.text);
    let own = word_runs(tail);
    let own_numbers = number_chunks(tail);
    let evidence = evidence_lines(profile);
    let (mut new, mut numbers) = (vec![], vec![]);
    for s in sentences(rest) {
        let words: Vec<String> = word_runs(s).into_iter().filter(|w| !own.contains(w) && !FUNCTION_WORDS.contains(&w.as_str())).collect();
        let nums: Vec<String> = number_chunks(s).into_iter().filter(|n| !own_numbers.contains(n)).collect();
        if (words.is_empty() && nums.is_empty()) || evidence.iter().any(|l| restates(s, l)) || lists_skills(s, profile) {
            continue;
        }
        new.extend(words);
        numbers.extend(nums);
    }
    let (new, numbers) = (unique(new), unique(numbers));
    if !new.is_empty() {
        return Some(format!("adds words not in your summary: {}", new.join(", ")));
    }
    if !numbers.is_empty() {
        return Some(format!("adds numbers not in your summary: {}", numbers.join(", ")));
    }
    added_rank(&word_runs(answer), &word_runs(&swap.text), profile).map(|r| format!("adds a rank not in your profile ({r})"))
}
