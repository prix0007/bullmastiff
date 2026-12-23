//! Application answers: each pasted question answered from profile evidence, or marked as one
//! the profile cannot answer (the answer says so; nothing is invented). A question about a skill
//! the profile lacks is not answered and the skill is reported as a gap.

use super::cover_letter::{cited, target};
use super::document::{AnswerItem, GenInput};
use super::select::{list, term_evidence, Evidence, Selection};
use crate::keywords::{term_in, JdAnalysis, Lexicon};
use crate::profile::Profile;

/// The whole answer when the profile has nothing that answers a question.
pub const NOT_IN_PROFILE: &str = "Your profile does not answer this question, so answer it yourself rather than guess.";

const MOTIVATION: &[&str] = &["why", "motivat", "interest", "excite", "attract", "join", "want to work"];
const PROJECT: &[&str] = &["project", "challeng", "hard", "difficult", "proud", "achiev", "accomplish", "complex", "impact", "problem", "improv"];
const ABOUT: &[&str] = &["about yourself", "your background", "introduce yourself", "your experience", "strength", "summar"];
/// Question words that say nothing about the topic.
const FILLER: &[&str] = &[
    "what", "when", "where", "which", "would", "could", "have", "your", "with", "that", "this", "about", "tell", "time", "describe", "please",
    "give", "example", "there", "their", "they", "from", "into", "some", "most", "more", "been", "were", "will", "does", "work", "worked",
    "working", "experience", "role", "team", "company",
];

fn has_any(q: &str, words: &[&str]) -> bool {
    words.iter().any(|w| q.contains(w))
}

fn cite(e: &Evidence) -> String {
    format!("{} ({})", e.text.trim_end_matches('.'), e.situation())
}

fn unanswered(question: &str, note: &str) -> (String, AnswerItem) {
    (NOT_IN_PROFILE.into(), AnswerItem { question: question.into(), answered: false, note: Some(note.into()) })
}

/// The body and one item per question, plus skills asked about that the profile lacks.
pub fn compose(sel: &Selection, profile: &Profile, lex: &Lexicon, input: &GenInput) -> (String, Vec<AnswerItem>, Vec<String>) {
    let have = profile.full_plain_text();
    let mut blocks = vec![];
    let mut items = vec![];
    let mut gaps: Vec<String> = vec![];
    for q in &input.questions {
        let lower = q.to_lowercase();
        let asked: Vec<usize> = JdAnalysis::new(q, lex).terms.iter().map(|t| t.term).collect();
        let missing: Vec<String> = asked.iter().filter(|i| !term_in(&have, &lex.terms[**i])).map(|i| lex.terms[*i].canonical.clone()).collect();
        let (answer, item) = if !missing.is_empty() {
            for m in missing {
                if !gaps.contains(&m) {
                    gaps.push(m);
                }
            }
            unanswered(q, "This asks about something your profile does not show (see the gaps). Answer it yourself, honestly.")
        } else if has_any(&lower, MOTIVATION) && !has_any(&lower, PROJECT) {
            let asks: Vec<&str> = sel.covered.iter().take(3).map(|r| r.term.as_str()).collect();
            let mut a = String::new();
            if !asks.is_empty() {
                let t = target(input);
                let mut t = t.chars();
                let cap: String = t.next().map(|c| c.to_uppercase().collect::<String>() + t.as_str()).unwrap_or_default();
                a += &format!("{cap} asks for {}, which is the work I do. ", list(&asks));
            }
            match cited(sel, 1).first() {
                Some((_, e)) => a += &format!("For example: {}.", cite(e)),
                None => a += &sel.summary,
            }
            let company = input.company.as_deref().unwrap_or("this company");
            let note = format!("Add your own reason for wanting to join {company}: the profile cannot say why you want this job.");
            (a, AnswerItem { question: q.clone(), answered: true, note: Some(note) })
        } else if let Some(i) = asked.first() {
            let term = &lex.terms[*i];
            let ev = term_evidence(profile, lex, &input.jd, term);
            match ev.first() {
                Some(e) => {
                    let mut a = format!("My most relevant work with {}: {}.", term.canonical, cite(e));
                    if let Some(e2) = ev.get(1) {
                        a += &format!(" Also: {}.", cite(e2));
                    }
                    (a, AnswerItem { question: q.clone(), answered: true, note: None })
                }
                None => (
                    format!("My profile lists {} among my skills, but no bullet in it shows that work yet.", term.canonical),
                    AnswerItem { question: q.clone(), answered: true, note: Some("Add a concrete, true example from your own work.".into()) },
                ),
            }
        } else if has_any(&lower, PROJECT) {
            match sel.top.first() {
                Some(e) => {
                    let mut a = format!("A project I would pick: {}.", cite(e));
                    if let Some(e2) = sel.top.iter().skip(1).find(|x| x.employer == e.employer) {
                        a += &format!(" Related work: {}.", cite(e2));
                    }
                    (a, AnswerItem { question: q.clone(), answered: true, note: Some("Add the situation and what you learned in your own words.".into()) })
                }
                None => unanswered(q, "Your profile has no bullets to draw on."),
            }
        } else if has_any(&lower, ABOUT) {
            let mut a = sel.summary.clone();
            if let Some(e) = sel.top.first() {
                a += &format!(" Most relevant here: {}.", cite(e));
            }
            (a, AnswerItem { question: q.clone(), answered: true, note: None })
        } else {
            match best_overlap(&lower, sel) {
                Some(e) => (format!("The most relevant work in my profile: {}.", cite(e)), AnswerItem { question: q.clone(), answered: true, note: None }),
                None => unanswered(q, "Your profile has nothing on this. Answer it yourself."),
            }
        };
        blocks.push(format!("Q: {q}\n{answer}"));
        items.push(item);
    }
    (blocks.join("\n\n"), items, gaps)
}

/// The JD-relevant bullet sharing the most topic words with the question (the better ranked on
/// a tie), if any.
fn best_overlap<'a>(question: &str, sel: &'a Selection) -> Option<&'a Evidence> {
    let words = |s: &str| -> Vec<String> {
        s.to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| w.len() >= 4 && !FILLER.contains(w))
            .map(str::to_string)
            .collect()
    };
    let q = words(question);
    sel.top
        .iter()
        .map(|e| (words(&e.text).iter().filter(|w| q.contains(w)).count(), e))
        .filter(|(n, _)| *n > 0)
        .rev()
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, e)| e)
}
