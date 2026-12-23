//! Cover letter: a fixed template over the selected evidence. It names the company and role
//! (from the input), the profile summary that fits best, up to three cited bullets for the JD's
//! must-haves, and the must-haves the profile covers. Gaps never appear in it.

use super::document::GenInput;
use super::select::{list, Evidence, Selection};
use crate::profile::Profile;

/// Bullets the letter cites.
const CITED: usize = 3;

/// "the Senior Frontend Engineer role at Acme", "this role".
pub(crate) fn target(input: &GenInput) -> String {
    match (input.role.as_deref(), input.company.as_deref()) {
        (Some(r), Some(c)) => format!("the {r} role at {c}"),
        (Some(r), None) => format!("the {r} role"),
        (None, Some(c)) => format!("this role at {c}"),
        (None, None) => "this role".into(),
    }
}

/// Up to `n` distinct bullets: the best evidence of each covered must-have in order (with the
/// must-have it shows), then the most JD-relevant bullets.
pub(crate) fn cited(sel: &Selection, n: usize) -> Vec<(Option<&str>, &Evidence)> {
    let mut out: Vec<(Option<&str>, &Evidence)> = vec![];
    for r in &sel.covered {
        if out.len() >= n {
            break;
        }
        if let Some(e) = r.evidence.iter().find(|e| !out.iter().any(|(_, x)| x.id == e.id)) {
            out.push((Some(r.term.as_str()), e));
        }
    }
    for e in &sel.top {
        if out.len() >= n {
            break;
        }
        if !out.iter().any(|(_, x)| x.id == e.id) {
            out.push((None, e));
        }
    }
    out
}

/// The letter's text.
pub fn compose(sel: &Selection, profile: &Profile, input: &GenInput) -> String {
    let target = target(input);
    let mut paras = vec![];
    paras.push(match input.company.as_deref() {
        Some(c) => format!("Dear {c} hiring team,"),
        None => "Dear hiring team,".into(),
    });
    paras.push(format!("I am writing to apply for {target}. {}", sel.summary).trim().to_string());
    let cited = cited(sel, CITED);
    if !cited.is_empty() {
        let asks: Vec<&str> = cited.iter().filter_map(|(t, _)| *t).collect();
        paras.push(if asks.is_empty() {
            "Here is the work in my profile that fits this role best:".into()
        } else {
            format!("The posting asks for {}. Here is where I have done that work:", list(&asks))
        });
        paras.push(cited.iter().map(|(_, e)| format!("- {} ({})", e.text, e.situation())).collect::<Vec<_>>().join("\n"));
    }
    let all: Vec<&str> = sel.covered.iter().map(|r| r.term.as_str()).collect();
    if !all.is_empty() {
        let which = if sel.from_must_haves { "all of which this role asks for" } else { "all of which this posting mentions" };
        paras.push(format!("Across my work I use {}, {which}.", list(&all)));
    }
    paras.push(format!("I would welcome the chance to talk about how this experience fits {target}. Thank you for your time and consideration."));
    paras.push(format!("Sincerely,\n{}\n{}", profile.basics.name, profile.basics.email));
    paras.join("\n\n")
}
