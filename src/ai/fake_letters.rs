//! The fake assistant's script for letters and documents (add-assistant tasks 6.2 and 7.2; a
//! child of `fake`). Deterministic, for tests and E2E:
//! - `In letter <id|this>, replace "<x>" with "<y>"`: reads the letter (`letters.get`, one tool
//!   round), then proposes `letter.update_draft` with that replacement.
//! - `In document <id|this>, replace "<x>" with "<y>"`: the same through `documents.get` and
//!   `document.update_draft`.
//! - `Improve this letter…` (the Letters "Ask Claude" prompt) with a selected letter: reads it, then
//!   proposes "highly" → "without reservation".
//! - `Set recommender <id> <title|org|relationship|notes|email> to "<v>"`: `recommender.update`.
//! - `Draft a letter from recommender <id>[ for application <app>]`: `letter.create_draft`.
//! - `Improve <label>…` (the Profile "Ask Claude" prompt) with a selected profile item: a
//!   `profile.update` of that item that ends it with "end to end".
//! - `Review my whole profile…`: a short prioritised list, no actions.
//!
//! `this` means the item selected in the context.

use super::{action, answer, outline, section};
use regex::Regex;
use serde_json::{json, Value};
use std::sync::OnceLock;

/// The selected item's kind and id from the context ("Selected: letter Label (lor-1)").
fn selected(ctx: &str) -> Option<(String, String)> {
    let line = ctx.lines().find(|l| l.starts_with("Selected: "))?;
    let rest = line.trim_start_matches("Selected: ");
    let kind = rest.split_whitespace().next()?.to_string();
    let id = rest.rsplit_once('(')?.1.trim_end_matches(')').trim().to_string();
    Some((kind, id))
}

/// The text a `letters.get` or `documents.get` result holds (after its header lines).
fn read_body(turn: &str, tool: &str) -> Option<String> {
    let results = section(turn, "tool_results")?;
    let start = results.find(&format!("<result tool=\"{tool}\""))?;
    let rest = &results[start..];
    let (_, after_tag) = rest.split_once('\n')?;
    let (content, _) = after_tag.split_once("\n</result>")?;
    if content.starts_with("error:") {
        return None;
    }
    Some(content.split_once("\n\n")?.1.to_string())
}

fn read_call(tool: &str, id: &str) -> Value {
    json!({ "reply": "", "tool_calls": [{ "name": tool, "args": json!({ "id": id }).to_string() }], "actions": [] })
}

/// The script's answer, or None when the message isn't one of these.
pub(super) fn script(turn: &str, msg: &str, ctx: &str) -> Option<Value> {
    let low = msg.to_lowercase();
    let sel = selected(ctx);
    let pick = |id: &str, kind: &str| -> Option<String> {
        if id.eq_ignore_ascii_case("this") {
            sel.as_ref().filter(|(k, _)| k == kind).map(|(_, i)| i.clone())
        } else {
            Some(id.to_string())
        }
    };

    static REPLACE: OnceLock<Regex> = OnceLock::new();
    let re = REPLACE.get_or_init(|| Regex::new(r#"(?is)in (letter|document) (\S+?),? replace "(.+?)" with "(.*?)""#).unwrap());
    if let Some(c) = re.captures(msg) {
        let kind = c[1].to_lowercase();
        let (tool, name) = if kind == "letter" { ("letters.get", "letter.update_draft") } else { ("documents.get", "document.update_draft") };
        let Some(id) = pick(&c[2], &kind) else { return Some(answer(&format!("Select a {kind} first."), vec![])) };
        let Some(body) = read_body(turn, tool) else { return Some(read_call(tool, &id)) };
        if !body.contains(&c[3]) {
            return Some(answer(&format!("I couldn't find \"{}\" in the {kind}.", &c[3]), vec![]));
        }
        let new = body.replacen(&c[3], &c[4], 1);
        return Some(answer(&format!("Here is the {kind} with that change."), vec![action(name, json!({ "id": id, "body": new }), "message", None, "As you asked")]));
    }

    if low.starts_with("improve this letter") {
        let Some(id) = pick("this", "letter") else { return Some(answer("Open a letter first, then ask again.", vec![])) };
        let Some(body) = read_body(turn, "letters.get") else { return Some(read_call("letters.get", &id)) };
        if !body.contains(" highly") {
            return Some(answer("This letter already reads well; I have nothing to change.", vec![]));
        }
        let new = body.replacen(" highly", " without reservation", 1);
        return Some(answer(
            "Here is a firmer recommendation. It keeps every fact your recommender witnessed.",
            vec![action("letter.update_draft", json!({ "id": id, "body": new }), "message", None, "A firmer closing recommendation")],
        ));
    }

    static REC: OnceLock<Regex> = OnceLock::new();
    let re = REC.get_or_init(|| Regex::new(r#"(?i)set recommender (\S+?) (title|org|organization|relationship|notes|email|name) to "(.*?)""#).unwrap());
    if let Some(c) = re.captures(msg) {
        let Some(id) = pick(&c[1], "recommender") else { return Some(answer("Select a recommender first.", vec![])) };
        let key = if c[2].eq_ignore_ascii_case("organization") { "org".to_string() } else { c[2].to_lowercase() };
        let mut fields = serde_json::Map::new();
        fields.insert(key, json!(&c[3]));
        return Some(answer("Here is the change to your recommender.", vec![action("recommender.update", json!({ "id": id, "fields": fields }), "message", None, "As you asked")]));
    }

    static DRAFT: OnceLock<Regex> = OnceLock::new();
    let re = DRAFT.get_or_init(|| Regex::new(r"(?i)draft a letter from recommender (\S+?)(?: for application (\S+?))?\.?$").unwrap());
    if let Some(c) = re.captures(msg.trim()) {
        let Some(id) = pick(&c[1], "recommender") else { return Some(answer("Select a recommender first.", vec![])) };
        let mut args = json!({ "recommender_id": id });
        if let Some(app) = c.get(2) {
            args["app_id"] = json!(app.as_str());
        }
        return Some(answer("Here is a new letter draft from what they witnessed.", vec![action("letter.create_draft", args, "profile", None, "From their evidence")]));
    }

    if low.starts_with("review my whole profile") {
        let refs = outline(ctx);
        let mut reply = String::from("Here is what to improve first:\n\n");
        for (i, (r, text)) in refs.iter().filter(|(r, _)| r.starts_with("summary/") || r.contains("/b/")).take(3).enumerate() {
            let short: String = text.chars().take(60).collect();
            reply += &format!("{}. **{r}**: \"{short}…\" could lead with the result.\n", i + 1);
        }
        return Some(answer(reply.trim_end(), vec![]));
    }

    if low.starts_with("improve ") {
        if let Some((kind, r)) = &sel {
            if kind == "profile_item" {
                let refs = outline(ctx);
                let Some((_, text)) = refs.iter().find(|(x, _)| x == r) else { return Some(answer("I couldn't find that item in your profile.", vec![])) };
                let section = if r.starts_with("exp/") {
                    "bullet"
                } else if r.starts_with("proj/") {
                    "project_bullet"
                } else if r.starts_with("summary/") {
                    "summary"
                } else if r.starts_with("headline/") {
                    "headline"
                } else {
                    return Some(answer("I can only suggest a rewrite for a bullet, summary or headline here.", vec![]));
                };
                let base = text.trim_end().trim_end_matches('.');
                let new = format!("{base}, end to end.");
                return Some(answer(
                    "Here is a clearer version. It uses only what your profile already says.",
                    vec![action("profile.update", json!({ "section": section, "target": r, "fields": { "text": new } }), "profile", None, "Clearer scope")],
                ));
            }
        }
    }
    None
}
