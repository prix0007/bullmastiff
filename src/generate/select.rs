//! Evidence selection: the JD's must-haves matched against the profile. Each must-have the
//! profile can claim gets its best evidence (profile bullets, best first); the ones it cannot
//! claim are gaps. Gaps are reported, never written into a document.

use crate::keywords::{term_in, JdAnalysis, Lexicon, Term};
use crate::latex::plain;
use crate::matching::features::must_haves;
use crate::profile::Profile;
use serde::Serialize;

/// Bullets kept as evidence per requirement.
const EVIDENCE_PER_REQUIREMENT: usize = 2;
/// Most JD-relevant bullets kept overall.
const TOP_BULLETS: usize = 6;
/// Strongest JD keywords standing in for must-haves when a JD states none.
const FALLBACK_TERMS: usize = 6;

/// One profile bullet offered as evidence, with where it comes from.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Evidence {
    /// Catalog id (`exp/<role>/b/<n>` or `proj/<project>/b/<n>`).
    pub id: String,
    /// Plain text, verbatim from the profile.
    pub text: String,
    /// Role title, or "project".
    pub title: String,
    /// Employer, or the project's name.
    pub employer: String,
    /// The role's or project's dates (plain).
    pub dates: String,
}

impl Evidence {
    /// "Senior Data Analyst at Northwind Analytics, April 2024 - Present" or "the Tidepool project, February 2026 - Present".
    pub fn situation(&self) -> String {
        if self.title == "project" {
            format!("the {} project, {}", self.employer, self.dates)
        } else {
            format!("{} at {}, {}", self.title, self.employer, self.dates)
        }
    }
}

/// A must-have the profile can claim, with its evidence (best first; empty when only the skills
/// list names it).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Requirement {
    /// The lexicon's canonical name ("React").
    pub term: String,
    pub evidence: Vec<Evidence>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Selection {
    /// Must-haves the profile can claim, most emphasised in the JD first.
    pub covered: Vec<Requirement>,
    /// Must-haves the profile cannot claim (canonical names).
    pub gaps: Vec<String>,
    /// The profile summary that fits the JD best (plain).
    pub summary: String,
    /// The most JD-relevant bullets overall, best first.
    pub top: Vec<Evidence>,
    /// False when the JD states no must-haves and its strongest keywords stood in for them.
    pub from_must_haves: bool,
}

/// Select evidence for `jd` (with the role title, when known, counted as part of it).
pub fn select(profile: &Profile, lex: &Lexicon, jd: &str, role: Option<&str>) -> Selection {
    let text = format!("{}\n{jd}", role.unwrap_or_default());
    let analysis = JdAnalysis::new(&text, lex);
    let have = profile.full_plain_text();
    let bullets = candidates(profile, &analysis, lex);
    let mut must = must_haves(role.unwrap_or_default(), jd, lex);
    let from_must_haves = !must.is_empty();
    if !from_must_haves {
        // No requirement section: the strongest JD keywords the profile has stand in.
        let mut terms: Vec<_> = analysis.terms.iter().filter(|t| term_in(&have, &lex.terms[t.term])).collect();
        terms.sort_by(|a, b| b.weight.total_cmp(&a.weight).then(a.term.cmp(&b.term)));
        must = terms.into_iter().take(FALLBACK_TERMS).map(|t| t.term).collect();
    }
    // Most emphasised in the JD first, then lexicon order: deterministic.
    let weight = |i: usize| analysis.terms.iter().find(|t| t.term == i).map_or(0.0, |t| t.weight);
    must.sort_by(|a, b| weight(*b).total_cmp(&weight(*a)).then(a.cmp(b)));
    let mut covered = vec![];
    let mut gaps = vec![];
    for i in must {
        let term = &lex.terms[i];
        if term_in(&have, term) {
            covered.push(Requirement { term: term.canonical.clone(), evidence: evidence_for(term, &bullets) });
        } else if !gaps.contains(&term.canonical) {
            gaps.push(term.canonical.clone());
        }
    }
    let summary = profile
        .summaries
        .iter()
        .map(|s| plain(&s.text))
        .enumerate()
        .max_by(|(i, a), (j, b)| analysis.relevance(a, lex).total_cmp(&analysis.relevance(b, lex)).then(j.cmp(i)))
        .map(|(_, s)| s)
        .unwrap_or_default();
    let mut ranked: Vec<&Candidate> = bullets.iter().collect();
    ranked.sort_by(|a, b| b.relevance.total_cmp(&a.relevance).then(a.order.cmp(&b.order)));
    let top = ranked.into_iter().take(TOP_BULLETS).map(|c| c.evidence.clone()).collect();
    Selection { covered, gaps, summary, top, from_must_haves }
}

/// The evidence for one lexicon term (e.g. a skill a question asks about), ranked as in [`select`].
pub fn term_evidence(profile: &Profile, lex: &Lexicon, jd: &str, term: &Term) -> Vec<Evidence> {
    evidence_for(term, &candidates(profile, &JdAnalysis::new(jd, lex), lex))
}

/// "A", "A and B", "A, B and C".
pub fn list(items: &[&str]) -> String {
    match items {
        [] => String::new(),
        [a] => a.to_string(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// A bullet with what ranks it.
struct Candidate {
    evidence: Evidence,
    /// Printed text plus tags, for matching.
    tags: String,
    boost: f64,
    relevance: f64,
    order: usize,
}

/// Every experience and project bullet that is not hidden, with its JD relevance.
fn candidates(profile: &Profile, jd: &JdAnalysis, lex: &Lexicon) -> Vec<Candidate> {
    let mut out = vec![];
    for (i, r) in profile.experience.iter().enumerate() {
        for (j, b) in r.bullets.iter().enumerate().filter(|(_, b)| !b.hidden) {
            let text = plain(&b.text);
            let tags = b.tags.join(", ");
            let relevance = jd.relevance(&format!("{text} {tags}"), lex) + b.boost;
            out.push(Candidate {
                evidence: Evidence { id: format!("exp/{i}/b/{j}"), text, title: r.title.clone(), employer: r.company.clone(), dates: plain(&r.dates) },
                tags,
                boost: b.boost,
                relevance,
                order: out.len(),
            });
        }
    }
    for (i, p) in profile.projects.iter().enumerate() {
        for (j, b) in p.bullets.iter().enumerate() {
            let text = plain(b);
            let tags = p.tags.join(", ");
            let relevance = jd.relevance(&format!("{text} {tags} {}", p.stack), lex);
            out.push(Candidate {
                evidence: Evidence { id: format!("proj/{i}/b/{j}"), text, title: "project".into(), employer: p.name.clone(), dates: plain(&p.dates) },
                tags: format!("{tags}, {}", p.stack),
                boost: 0.0,
                relevance,
                order: out.len(),
            });
        }
    }
    out
}

/// The bullets that show `term`: those that print it first, then those tagged with it; within
/// each, the stronger (boost, JD relevance) first.
fn evidence_for(term: &Term, bullets: &[Candidate]) -> Vec<Evidence> {
    let mut hits: Vec<(u8, &Candidate)> = bullets
        .iter()
        .filter_map(|c| {
            if term_in(&c.evidence.text, term) {
                Some((0, c))
            } else if term_in(&c.tags, term) {
                Some((1, c))
            } else {
                None
            }
        })
        .collect();
    hits.sort_by(|(ka, a), (kb, b)| ka.cmp(kb).then(b.boost.total_cmp(&a.boost)).then(b.relevance.total_cmp(&a.relevance)).then(a.order.cmp(&b.order)));
    hits.into_iter().take(EVIDENCE_PER_REQUIREMENT).map(|(_, c)| c.evidence.clone()).collect()
}
