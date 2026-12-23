//! Evals that drive the loops: extraction quality, skill-evidence confidence, candidate scoring.

use crate::engine::Report;
use crate::fetch::JobPosting;
use crate::keywords::{term_in, JdAnalysis, Lexicon};
use crate::tailor::{Ctx, Selection};
use serde::{Deserialize, Serialize};

/// Minimum extraction quality to accept a job description.
pub const QUALITY_BAR: f64 = 0.6;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Check {
    pub name: String,
    pub pass: bool,
    pub weight: f64,
    pub detail: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Quality {
    pub score: f64,
    pub pass: bool,
    pub checks: Vec<Check>,
}

const SECTION_CUES: &[&str] = &[
    "responsibilit", "requirement", "qualification", "what you'll do", "what you will do", "about the role",
    "about you", "you will", "you'll", "we're looking", "we are looking", "nice to have", "experience with",
    "skills", "the role", "your role", "who you are",
];

/// How much a fetched text looks like a complete job description (0..1).
pub fn extraction_quality(p: &JobPosting, lex: &Lexicon) -> Quality {
    let text = &p.text;
    let lower = text.to_lowercase();
    let len = text.chars().count();
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let short = lines.iter().filter(|l| l.split_whitespace().count() < 4).count();
    let short_ratio = if lines.is_empty() { 1.0 } else { short as f64 / lines.len() as f64 };
    let cues = SECTION_CUES.iter().filter(|c| lower.contains(*c)).count();
    let keywords = JdAnalysis::new(text, lex).terms.len();

    let mut checks = vec![];
    let mut score = 0.0;
    let mut add = |name: &str, weight: f64, credit: f64, detail: String| {
        let credit = credit.clamp(0.0, 1.0);
        score += weight * credit;
        checks.push(Check { name: name.into(), pass: credit >= 0.999, weight, detail });
    };
    add("length", 0.2, if (400..=40_000).contains(&len) { 1.0 } else if len < 400 { len as f64 / 800.0 } else { 0.5 }, format!("{len} chars"));
    add("title", 0.1, if p.title.as_ref().is_some_and(|t| !t.trim().is_empty()) { 1.0 } else { 0.0 }, p.title.clone().unwrap_or_else(|| "missing".into()));
    add("sections", 0.25, cues as f64 / 2.0, format!("{cues} section cues"));
    add("keywords", 0.3, keywords as f64 / 6.0, format!("{keywords} known skills/keywords"));
    add("boilerplate", 0.15, if short_ratio <= 0.6 { 1.0 } else { 0.0 }, format!("{:.0}% short lines", short_ratio * 100.0));
    Quality { score, pass: score >= QUALITY_BAR, checks }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Strong,
    Medium,
    #[default]
    Weak,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SkillEvidence {
    pub term: String,
    pub surface: String,
    pub weight: f64,
    pub level: Level,
    pub confidence: f64,
    /// Where the strongest evidence lives, e.g. "experience bullet with a metric (Frontend Engineer)".
    pub evidence: String,
}

fn has_metric(s: &str) -> bool {
    s.chars().any(|c| c.is_ascii_digit())
}

/// For each JD keyword on the resume, how strongly the resume *demonstrates* it.
/// Returns the items (strongest first) and the JD-weighted mean confidence.
pub fn skill_confidence(ctx: &Ctx, sel: &Selection) -> (Vec<SkillEvidence>, f64) {
    let s = ctx.sections(sel);
    let mut items = vec![];
    for jt in &ctx.jd.terms {
        let term = &ctx.lex.terms[jt.term];
        let mut best: Option<(f64, String)> = None;
        let mut consider = |c: f64, why: String| {
            if best.as_ref().is_none_or(|(b, _)| c > *b) {
                best = Some((c, why));
            }
        };
        for (role, b) in &s.bullets {
            if term_in(b, term) {
                if has_metric(b) {
                    consider(1.0, format!("experience bullet with a metric ({role})"));
                } else {
                    consider(0.85, format!("experience bullet ({role})"));
                }
            }
        }
        for (name, text) in &s.projects {
            if term_in(text, term) {
                consider(0.7, format!("project ({name})"));
            }
        }
        for (role, t) in &s.tech {
            if term_in(t, term) {
                consider(0.55, format!("tech line ({role})"));
            }
        }
        if term_in(&s.summary, term) || term_in(&s.headline, term) {
            consider(0.45, "summary/headline".into());
        }
        if term_in(&s.skills, term) {
            consider(0.35, "skills list only".into());
        }
        if let Some((c, why)) = best {
            let level = if c >= 0.85 { Level::Strong } else if c >= 0.55 { Level::Medium } else { Level::Weak };
            items.push(SkillEvidence {
                term: term.canonical.clone(),
                surface: jt.surface.clone(),
                weight: jt.weight,
                level,
                confidence: c,
                evidence: why,
            });
        }
    }
    items.sort_by(|a, b| b.confidence.partial_cmp(&a.confidence).unwrap().then(b.weight.partial_cmp(&a.weight).unwrap()).then(a.term.cmp(&b.term)));
    let total: f64 = items.iter().map(|i| i.weight).sum();
    let score = if total > 0.0 { items.iter().map(|i| i.weight * i.confidence).sum::<f64>() / total } else { 0.0 };
    (items, score)
}

/// Weight of skill confidence in the score: at most this many points, so it only breaks near-ties.
/// ATS match is the user's target (95%+), so a variant can't trade real match for confidence.
pub const CONFIDENCE_WEIGHT: f64 = 3.0;

/// Score of one built variant. Verified match % dominates; confidence breaks near-ties toward evidenced skills.
pub fn candidate_score(report: &Report, confidence: f64, max_pages: u32) -> f64 {
    let base = report.verified_pct.unwrap_or(report.match_pct);
    let overflow = if report.pages > max_pages { 50.0 } else { 0.0 };
    base + CONFIDENCE_WEIGHT * confidence - overflow - 3.0 * report.lost_in_pdf.len() as f64
}
