//! Claude's rewrite of the swapped summary for the job (summary-follows-title D3,
//! summary-aligns-with-jd).
//!
//! After the deterministic swap (`core::summary_fit`), one call on the background model (a second one when the first answer is refused)
//! ([`Purpose::SummaryFit`](super::Purpose::SummaryFit)) may rewrite the summary toward the job
//! title and description. It sends only the swapped summary, the profile's own facts (the bullets
//! and listed skills that fit this job first) and the first [`JD_CHARS`] masked characters of the
//! job description, through `improve`'s request. The answer
//! is printed without review, so it is used only when it passes `improve`'s fact guard and
//! [`polish_problem`](crate::core::summary_fit::polish_problem)'s allow-list: it starts with the
//! swapped opening at a word boundary, is 60-140% of its length, and after the opening writes
//! each sentence from one place (the summary, one bullet, or the listed skills), numbers as
//! written and no rank in a new count or place. Anything else, a failed call included, leaves the swapped summary.
//!
//! A used answer is cached in the mission's report (`summary_fit`, keyed by
//! [`cache_key`](crate::core::summary_fit::cache_key)); a rebuild with the same summary, title and
//! job description re-checks it without a call.

use super::improve::{self, Guard, JobContext, Preset};
use super::Provider;
use crate::core::summary_fit::{cache_key, polish_problem, Swap};
use crate::engine::{Paths, SummaryFit, TailorOpts};
use crate::keywords::{JdAnalysis, Lexicon};
use crate::profile::Profile;
use anyhow::Result;
use std::sync::Arc;

/// The most job-description characters sent (after masking).
pub const JD_CHARS: usize = 2_000;

/// The most profile bullets offered as evidence, best match for the job first.
const EVIDENCE_LINES: usize = 8;

/// What one polish works on. `profile.summaries[index]` holds the swapped text (`swap.text`).
pub struct FitInput<'a> {
    pub profile: &'a Profile,
    pub index: usize,
    pub swap: &'a Swap,
    pub headline: &'a str,
    pub jd: &'a str,
    pub lex: &'a Lexicon,
}

/// A polish's outcome: the text to print, why it was refused, or no change proposed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Polish {
    Used(String),
    Refused(String),
    /// Claude proposed no change: not a refusal, the swapped summary is printed as it is.
    Unchanged,
}

fn id(f: &FitInput) -> String {
    format!("summary/{}", f.index)
}

/// The improve input for the polish: the swapped summary as the one unit, the title as the target
/// role and the start of the masked JD as the listing. The headline is not a fact source: its
/// words are allowed only in the opening (the unit's own text, which `polish_problem` checks),
/// never in the body (a job title like "Frontend Engineer, Kubernetes & AWS" would otherwise let
/// "Kubernetes" in anywhere). None when the profile's summary is not the swapped text.
pub fn input(f: &FitInput) -> Option<improve::ImproveInput> {
    if !f.swap.swapped || f.profile.summaries.get(f.index).is_none_or(|s| s.text != f.swap.text) {
        return None;
    }
    let title: String = f.headline.chars().take(improve::ROLE_CHARS).collect();
    let custom = format!("Start with exactly: {}", f.swap.opening.trim());
    let job = JobContext { title: title.clone(), company: String::new(), excerpt: String::new() };
    let mut inp = improve::profile_item_input(f.profile, &id(f), Preset::FitTitle, Some(custom), Some(title), Some(job))?;
    // Mask first, then cut: a contact detail cut in half would no longer be recognised.
    let excerpt: String = inp.masker.mask(f.jd).chars().take(JD_CHARS).collect();
    if let Some(j) = inp.job.as_mut() {
        j.excerpt = excerpt;
    }
    inp.evidence = evidence(f);
    // The profile's text holds the swapped summary: its sources keep the summary's own words, not
    // the headline's (the guard still sees the unit itself as `before`).
    let tail = f.swap.text.strip_prefix(f.swap.opening.as_str()).unwrap_or(&f.swap.text);
    for facts in &mut inp.facts {
        facts.names = facts.names.replace(&f.swap.text, tail);
        facts.numbers = facts.numbers.replace(&f.swap.text, tail);
    }
    Some(inp)
}

/// What the rewrite may bring in, chosen on the whole job description: the listed skills the job
/// asks for, and the bullets most relevant to it.
fn evidence(f: &FitInput) -> String {
    let jda = JdAnalysis::for_jd(f.jd, f.lex);
    let fits = |s: &str| !jda.covered(s, f.lex).is_empty();
    let mut out = String::new();
    let skills: Vec<&str> = f.profile.skills.iter().flat_map(|g| g.items.iter().map(String::as_str)).filter(|s| fits(s)).collect();
    if !skills.is_empty() {
        out += &format!("Listed skills this job asks for: {}\n", skills.join(", "));
    }
    let mut lines: Vec<(f64, String)> = crate::core::summary_fit::evidence_lines(f.profile).into_iter().filter(|l| fits(l)).map(|l| (jda.relevance(&l, f.lex), l)).collect();
    lines.sort_by(|a, b| b.0.total_cmp(&a.0));
    if !lines.is_empty() {
        out += "Bullets that fit this job, best first:\n";
    }
    for (_, l) in lines.into_iter().take(EVIDENCE_LINES) {
        out += &format!("- {l}\n");
    }
    out
}

/// Whether `text` may be printed as the polished summary: the improve guard on the swapped unit,
/// then the opening, length and rank checks. None means ok; else the reason.
pub fn check(f: &FitInput, text: &str) -> Option<String> {
    let Some(inp) = input(f) else { return Some("there is no swapped summary to polish".into()) };
    let (unit, facts) = (&inp.units[0], &inp.facts[0]);
    improve::guard(unit, &unit.text, text, facts, f.lex).or_else(|| polish_problem(text, f.swap, f.profile))
}

/// Ask `p` for the rewrite and guard it. A refused answer is asked for once more with the reason;
/// the second answer passes the same checks, and if it is no better (or the call fails) the first
/// refusal stands. An error means the first call failed (no answer to judge).
pub fn polish(p: &dyn Provider, f: &FitInput) -> Result<Polish> {
    let Some(mut inp) = input(f) else { return Ok(Polish::Refused("there is no swapped summary to polish".into())) };
    let first = ask(p, f, &inp)?;
    let Polish::Refused(reason) = &first else { return Ok(first) };
    let note = format!("\nYour last answer was refused: it {reason}. Write it again; every sentence must use only the words of its one place, exactly as written there.");
    inp.custom = Some(inp.custom.unwrap_or_default() + &note);
    Ok(match ask(p, f, &inp) {
        Ok(Polish::Used(text)) => Polish::Used(text),
        _ => first,
    })
}

/// One call and its guard.
fn ask(p: &dyn Provider, f: &FitInput, inp: &improve::ImproveInput) -> Result<Polish> {
    let out = improve::run(p, inp, f.lex)?;
    let Some(prop) = out.proposals.iter().find(|x| x.item_ref == id(f)) else { return Ok(Polish::Unchanged) };
    if let Guard::Blocked { reason } = &prop.guard {
        return Ok(Polish::Refused(reason.clone()));
    }
    let text = prop.after.trim().to_string();
    Ok(match polish_problem(&text, f.swap, f.profile) {
        Some(r) => Polish::Refused(r),
        None => Polish::Used(text),
    })
}

/// What a build takes from the polish: the text to hand the engine, the cache to store in the
/// report and the refusal reason to show.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ForBuild {
    pub text: Option<String>,
    pub cache: Option<SummaryFit>,
    pub refused: Option<String>,
}

/// The polish for a build (the server's build path, before the builder): only with AI on, a
/// job-title headline, no fixed summary, no user override and a swapped summary
/// (`engine::preview_summary`). A cached answer with the same key is re-checked and reused
/// without a call. A failed call, or any error here, gives the swapped summary (nothing set).
pub fn for_build(provider: Option<Arc<dyn Provider>>, paths: Option<&Paths>, jd: &str, opts: &TailorOpts, cached: Option<&SummaryFit>, log: &mut dyn FnMut(String)) -> ForBuild {
    let (Some(p), Some(paths)) = (provider, paths) else { return ForBuild::default() };
    let preview = match crate::engine::preview_summary(paths, jd, opts) {
        Ok(Some(v)) => v,
        Ok(None) => return ForBuild::default(),
        Err(e) => {
            log(format!("Summary: Claude's polish skipped ({e})"));
            return ForBuild::default();
        }
    };
    let key = cache_key(&preview.original, &preview.headline, jd);
    let f = preview.fit_input(jd);
    if let Some(c) = cached.filter(|c| c.key == key) {
        if check(&f, &c.text).is_none() {
            log("Summary: reused Claude's earlier polish toward the job title.".into());
            return ForBuild { text: Some(c.text.clone()), cache: Some(c.clone()), refused: None };
        }
    }
    log("Summary: asking Claude to polish it toward the job title...".into());
    match polish(p.as_ref(), &f) {
        Ok(Polish::Used(text)) => {
            log("Summary: polished by Claude.".into());
            ForBuild { text: Some(text.clone()), cache: Some(SummaryFit { key, text }), refused: None }
        }
        Ok(Polish::Unchanged) => {
            log("Summary: Claude proposed no change; the summary opens with the job title.".into());
            ForBuild::default()
        }
        Ok(Polish::Refused(reason)) => {
            log(format!("Summary: Claude's polish refused ({reason}); the summary opens with the job title as written otherwise."));
            ForBuild { refused: Some(reason), ..Default::default() }
        }
        Err(e) => {
            log(format!("Summary: Claude's polish skipped ({e:#})"));
            ForBuild::default()
        }
    }
}
