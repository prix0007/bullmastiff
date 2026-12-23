//! Letter and document actions (add-assistant tasks 6.2), the pure parts: argument checks, the
//! contact tokens a rewrite keeps, and the letter guard. Reading the data, applying with a version
//! check, undoing and the audit live in `api::assistant_api` (`assistant_letters.rs`).
//!
//! - `letter.update_draft {id, body}`: a whole new body for one letter. A letter speaks for the
//!   recommender, so the guard is the letter guard of ask-claude-improve D4: numbers only from
//!   what the recommender witnessed (their evidence and notes) and the letter itself.
//! - `recommender.update {id, fields: {title, org, relationship, notes}}`: never the email or name.
//! - `document.update_draft {id, body}`: a generated document's draft, guarded with the central
//!   document guard; it is never approved.
//! - `letter.create_draft {recommender_id, app_id?, addressee?}`: the deterministic composer.

use crate::ai::improve::{fact_problem, mask_tokens, FactSet, Masker};
use crate::keywords::Lexicon;
use serde_json::Value;
use std::collections::HashSet;

/// Longest letter body (as `Lor`).
pub const LETTER_CHARS: usize = 20_000;
/// Longest recommender notes (as `Lor`).
pub const NOTES_CHARS: usize = 3_000;
/// Longest addressee (as `Lor`).
pub const ADDRESSEE_CHARS: usize = 200;

/// Why a rewrite may not keep or add a contact detail.
pub const CONTACT_ADDED: &str = "adds contact details; edit those by hand";
pub const CONTACT_CHANGED: &str = "changes contact details; edit those by hand";

/// The id in `args[key]`, checked like every other id.
pub fn id_arg(args: &Value, key: &str, what: &str) -> Result<String, String> {
    let id = args[key].as_str().ok_or_else(|| format!("give the {what}'s id"))?;
    if !crate::tracker::valid_id(id) {
        return Err(format!("invalid {what} id"));
    }
    Ok(id.to_string())
}

/// A body argument: line endings normalised, trailing space trimmed, 1 to `max` characters, no
/// NUL.
pub fn body_arg(args: &Value, max: usize) -> Result<String, String> {
    let raw = args["body"].as_str().ok_or("give the new text as body")?;
    let body = raw.replace("\r\n", "\n").trim_end().to_string();
    if body.trim().is_empty() || body.chars().count() > max || body.contains('\0') {
        return Err(format!("the text must be 1 to {max} characters"));
    }
    Ok(body)
}

/// Put back the contact details Claude saw masked (harden-assistant H8). Claude saw `seen` (the
/// tool's view of the letter or document) with numbered tokens: `[email-N]` is the N-th distinct
/// address in `seen`, `[phone-N]` the N-th phone, so a rewrite that moves paragraphs around gets
/// each one back where it now stands. A bare `[email]` / `[phone]` is filled only when `old` has
/// one value of that kind. Any other contact detail (a new address, a number Claude never saw, a
/// value `old` doesn't hold) is refused.
pub fn restore_contacts(m: &Masker, seen: &str, old: &str, new: &str) -> Result<String, String> {
    restore_with(m, &m.numbering(seen), old, new)
}

/// [`restore_contacts`] with the turn's own numbering (`Masker::table` of the masker that masked
/// everything Claude saw in the turn), so a number means one value across every block.
pub fn restore_with(m: &Masker, numbering: &[(&'static str, String)], old: &str, new: &str) -> Result<String, String> {
    let known = m.contacts(old);
    let have: HashSet<String> = known.iter().map(|(_, v)| v.to_lowercase()).collect();
    let mut out = String::with_capacity(new.len());
    let mut last = 0;
    for ((a, b), kind, n) in mask_tokens(new) {
        out.push_str(&new[last..a]);
        last = b;
        let value = match n {
            Some(n) => numbering.iter().filter(|(k, _)| *k == kind).nth(n.wrapping_sub(1)).map(|(_, v)| v.clone()).ok_or(CONTACT_ADDED)?,
            None => {
                let mut distinct: Vec<String> = known.iter().filter(|(t, _)| *t == kind).map(|(_, v)| v.to_lowercase()).collect();
                distinct.sort();
                distinct.dedup();
                match distinct.len() {
                    0 => return Err(CONTACT_ADDED.into()),
                    1 => known.iter().find(|(t, _)| *t == kind).map(|(_, v)| v.clone()).unwrap_or_default(),
                    _ => return Err(CONTACT_CHANGED.into()),
                }
            }
        };
        if !have.contains(&value.to_lowercase()) {
            return Err(CONTACT_ADDED.into());
        }
        out.push_str(&value);
    }
    out.push_str(&new[last..]);
    if m.contacts(&out).iter().any(|(_, v)| !have.contains(&v.to_lowercase())) {
        return Err(CONTACT_ADDED.into());
    }
    Ok(out)
}

/// The letter guard on a whole new body (ask-claude-improve D4 rules on the whole text): no
/// control characters or formatting it didn't have, a sane length, and the central fact guard
/// against the letter's facts (`lor_facts`), the old body counting as a source. Contact details
/// are compared masked (they were checked by [`restore_contacts`]). None means ok.
pub fn letter_problem(old: &str, new: &str, facts: &FactSet, m: &Masker, lex: &Lexicon) -> Option<String> {
    if new.chars().any(|c| c.is_control() && c != '\n' && c != '\t') {
        return Some("adds control characters".into());
    }
    let (ol, nl) = (old.chars().count(), new.chars().count());
    if new.trim().is_empty() || nl > LETTER_CHARS || nl > 2 * ol + 400 {
        return Some("is empty or too long".into());
    }
    if crate::latex::has_markup(new) && !crate::latex::has_markup(old) {
        return Some("adds formatting".into());
    }
    fact_problem(&m.mask(old), &m.mask(new), facts, lex)
}

fn paragraphs(s: &str) -> Vec<String> {
    s.split("\n\n").map(|p| p.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|p| !p.is_empty()).collect()
}

/// "Rewrites 1 paragraph." / "Rewrites 2 paragraphs and removes 1." for a card.
pub fn change_summary(old: &str, new: &str) -> String {
    let (o, n) = (paragraphs(old), paragraphs(new));
    // A rewritten paragraph is both new and gone: only the gone ones beyond those are removed.
    let changed = n.iter().filter(|p| !o.contains(p)).count();
    let gone = o.iter().filter(|p| !n.contains(p)).count();
    let plural = |k: usize| if k == 1 { "" } else { "s" };
    match (changed, gone.saturating_sub(changed)) {
        (0, 0) => "Changes spacing only.".into(),
        (0, r) => format!("Removes {r} paragraph{}.", plural(r)),
        (c, 0) => format!("Rewrites {c} paragraph{}.", plural(c)),
        (c, r) => format!("Rewrites {c} paragraph{} and removes {r}.", plural(c)),
    }
}

/// The recommender fields the assistant may change.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RecFields {
    pub title: String,
    pub org: String,
    pub relationship: String,
    pub notes: String,
}

impl RecFields {
    /// (key, label, value) of each field, in card order.
    pub fn entries(&self) -> [(&'static str, &'static str, &str); 4] {
        [("title", "Title", &self.title), ("org", "Organization", &self.org), ("relationship", "Relationship", &self.relationship), ("notes", "Notes", &self.notes)]
    }
}

/// The recommender after `args.fields` (title, org, relationship, notes), checked like the
/// Letters form. The email, name, known-since and evidence are never changed here.
pub fn rec_patch(cur: &RecFields, args: &Value) -> Result<RecFields, String> {
    let fields = args["fields"].as_object().ok_or("give the fields to change")?;
    let mut out = cur.clone();
    for (k, v) in fields {
        let v = v.as_str().ok_or_else(|| format!("{} must be text", clip(k)))?;
        let one = |max: usize, what: &str| -> Result<String, String> {
            let t = v.trim();
            if t.is_empty() || t.chars().count() > max || t.chars().any(char::is_control) {
                return Err(format!("{what} must be one line of 1 to {max} characters"));
            }
            Ok(t.to_string())
        };
        match k.as_str() {
            "title" => out.title = one(120, "the title")?,
            "org" | "organization" => out.org = one(120, "the organization")?,
            "relationship" => out.relationship = one(200, "the relationship")?,
            "notes" => {
                let t = v.replace("\r\n", "\n").trim().to_string();
                if t.chars().count() > NOTES_CHARS || t.contains('\0') || t.chars().any(|c| c.is_control() && c != '\n') {
                    return Err(format!("notes must be at most {NOTES_CHARS} characters"));
                }
                out.notes = t;
            }
            "email" => return Err("the assistant never changes a recommender's email; edit it by hand in Letters".into()),
            other => return Err(format!("the assistant can't change a recommender's {}", clip(other))),
        }
    }
    if out == *cur {
        return Err("it doesn't change anything".into());
    }
    Ok(out)
}

/// Numbers in `after` that `before` doesn't have (digit runs).
pub fn new_numbers(before: &str, after: &str) -> Vec<String> {
    let nums = |t: &str| t.split(|c: char| !c.is_ascii_digit()).filter(|x| !x.is_empty()).map(str::to_string).collect::<HashSet<String>>();
    let had = nums(before);
    let mut out: Vec<String> = nums(after).into_iter().filter(|n| !had.contains(n)).collect();
    out.sort();
    out
}

fn clip(s: &str) -> String {
    s.chars().take(30).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn m() -> Masker {
        Masker::new(["jordan.sample@example.com"])
    }

    const OLD: &str = "Dear team,\n\nJordan is great.\n\nWrite to me at avery@example.org.\n\nSincerely,\nAvery";

    #[test]
    fn a_kept_token_gets_its_address_back() {
        let new = "Dear team,\n\nJordan is excellent.\n\nWrite to me at [email].\n\nSincerely,\nAvery";
        assert_eq!(restore_contacts(&m(), OLD, OLD, new).unwrap(), new.replace("[email]", "avery@example.org"));
        // The same address twice is fine.
        let twice = format!("{new} [email-1]");
        assert!(restore_contacts(&m(), OLD, OLD, &twice).unwrap().ends_with("avery@example.org"));
    }

    #[test]
    fn new_or_shuffled_contacts_are_refused() {
        assert_eq!(restore_contacts(&m(), OLD, OLD, "Call [phone].").unwrap_err(), CONTACT_ADDED);
        assert_eq!(restore_contacts(&m(), OLD, OLD, "Write to someone@example.net.").unwrap_err(), CONTACT_ADDED);
        let two = "a@example.org and b@example.org";
        assert_eq!(restore_contacts(&m(), two, two, "[email]").unwrap_err(), CONTACT_CHANGED);
        assert_eq!(restore_contacts(&m(), two, two, "[email-2] or [email-1]").unwrap(), "b@example.org or a@example.org");
        // Unchanged real addresses pass.
        assert!(restore_contacts(&m(), OLD, OLD, OLD).is_ok());
    }

    #[test]
    fn the_letter_guard() {
        let lex = Lexicon::load(&std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/lexicon.txt"), &[]).unwrap();
        let facts = FactSet { numbers: "Built 3 dashboards".into(), names: "Jordan Avery".into(), numbers_name: "the recommender's evidence".into(), names_name: "the recommender's evidence or your profile".into(), letter: true, ..Default::default() };
        assert_eq!(letter_problem(OLD, &OLD.replace("great", "excellent"), &facts, &m(), &lex), None);
        assert!(letter_problem(OLD, &OLD.replace("great", "great: revenue grew 47%"), &facts, &m(), &lex).unwrap().contains("adds numbers"));
        assert_eq!(letter_problem(OLD, &OLD.replace("great", "**great**"), &facts, &m(), &lex).as_deref(), Some("adds formatting"));
        assert_eq!(letter_problem(OLD, &OLD.replace("great", "gr\u{7}eat"), &facts, &m(), &lex).as_deref(), Some("adds control characters"));
        assert_eq!(letter_problem(OLD, &"x ".repeat(5000), &facts, &m(), &lex).as_deref(), Some("is empty or too long"));
    }

    #[test]
    fn change_summaries() {
        assert_eq!(change_summary(OLD, &OLD.replace("great", "excellent")), "Rewrites 1 paragraph.");
        assert_eq!(change_summary(OLD, &OLD.replace("\n\nJordan is great.", "")), "Removes 1 paragraph.");
        assert_eq!(change_summary(OLD, &OLD.replace("great.", "great.  ")), "Changes spacing only.");
    }

    #[test]
    fn recommender_patches() {
        let cur = RecFields { title: "Manager".into(), org: "Example Analytics".into(), relationship: "my manager".into(), notes: String::new() };
        let p = rec_patch(&cur, &json!({ "fields": { "title": " Director ", "notes": "Mentored two analysts." } })).unwrap();
        assert_eq!((p.title.as_str(), p.notes.as_str(), p.org.as_str()), ("Director", "Mentored two analysts.", "Example Analytics"));
        assert!(rec_patch(&cur, &json!({ "fields": { "email": "x@example.org" } })).unwrap_err().contains("never changes a recommender's email"));
        assert!(rec_patch(&cur, &json!({ "fields": { "name": "Someone" } })).is_err());
        assert!(rec_patch(&cur, &json!({ "fields": { "title": "a\nb" } })).is_err());
        assert!(rec_patch(&cur, &json!({ "fields": { "title": "x".repeat(121) } })).is_err());
        assert_eq!(rec_patch(&cur, &json!({ "fields": { "title": "Manager" } })).unwrap_err(), "it doesn't change anything");
        assert!(rec_patch(&cur, &json!({})).is_err());
    }

    #[test]
    fn arguments() {
        assert!(id_arg(&json!({ "id": "../x" }), "id", "letter").is_err());
        assert_eq!(id_arg(&json!({ "id": "lor-1-1" }), "id", "letter").unwrap(), "lor-1-1");
        assert_eq!(body_arg(&json!({ "body": "a\r\nb  \n" }), 10).unwrap(), "a\nb");
        assert!(body_arg(&json!({ "body": "  " }), 10).is_err());
        assert!(body_arg(&json!({ "body": "x".repeat(11) }), 10).is_err());
    }
}
