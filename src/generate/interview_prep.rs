//! Interview prep: likely questions per claimable must-have, each with STAR-shaped talking
//! points drawn only from profile bullets (the situation is the role or project the bullet comes
//! from; the action and result are the bullet itself), and an honest note about the gaps. The
//! gaps themselves are listed beside the sheet, never in its text.

use super::document::{GenInput, MAX_PREP_ITEMS};
use super::select::{list, Evidence, Selection};
use crate::profile::Profile;

pub fn compose(sel: &Selection, profile: &Profile, input: &GenInput) -> String {
    let _ = (profile, input);
    let mut items = vec![format!("Q: Walk me through your background.\n{}", sel.summary)];
    // Must-haves whose best evidence is the same bullet share one question.
    let mut groups: Vec<(Vec<&str>, &[Evidence])> = vec![];
    let mut skills_only: Vec<&str> = vec![];
    for r in &sel.covered {
        match r.evidence.first() {
            Some(best) => match groups.iter_mut().find(|(_, ev)| ev.first().is_some_and(|e| e.id == best.id)) {
                Some((terms, _)) => terms.push(&r.term),
                None => groups.push((vec![&r.term], &r.evidence)),
            },
            None => skills_only.push(&r.term),
        }
    }
    // One slot is kept for the must-haves that do not get their own question.
    let room = MAX_PREP_ITEMS - 2;
    let mut rest: Vec<&str> = vec![];
    for (i, (terms, ev)) in groups.iter().enumerate() {
        if i >= room {
            rest.extend(terms.iter());
            continue;
        }
        let best = &ev[0];
        let mut item = format!(
            "Q: Tell me about your experience with {}.\nSituation: {}.\nAction and result: {}",
            list(terms),
            best.situation(),
            best.text
        );
        if let Some(also) = ev.get(1) {
            item += &format!("\nAlso relevant: {} ({})", also.text, also.situation());
        }
        items.push(item);
    }
    rest.extend(skills_only);
    if !rest.is_empty() {
        let (them, each) = if rest.len() == 1 { ("it", "") } else { ("them", " for each") };
        items.push(format!(
            "Q: How have you used {}?\nYour profile names {them}, but this sheet has no bullet showing that work. Prepare one concrete, true example{each} from your own work before the interview.",
            list(&rest)
        ));
    }
    let mut body = items.join("\n\n");
    if !sel.gaps.is_empty() {
        body += "\n\nGaps: some must-haves in this posting are not in your profile (they are listed with this sheet). \
If they come up, say so plainly and explain how you would learn them; never claim experience you do not have.";
    }
    body
}
