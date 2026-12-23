//! The fake assistant's script for Pipeline, Outreach and Inbox (add-assistant 6.4, D12):
//!
//! - "add a note to application <id>: <text>" → `application.add_note` from the message.
//! - "FAKE_MADE_UP_NOTE for application <id>" → a note with a number nobody gave (blocked).
//! - "draft an email to contact <id>" → `outreach.draft_email` with the app's own draft.
//! - "draft a follow-up to contact <id> saying: <text>" → a follow-up in Claude's words.
//! - "FAKE_MADE_UP_DRAFT to contact <id>" → a draft with a made-up metric (blocked).
//! - "update contact <id>: name=<n>; company=<c>; role=<r>" → `contact.update` (any of the three).
//! - "what should I follow up on …" → reads `pipeline.overview`, answers with its follow-ups due.
//! - "draft a follow-up to the <role> at <company>" → reads `contacts.list`, drafts to the match.

use super::{action, section};
use serde_json::{json, Value};

/// Add this script's actions and reply. `Some(answer)` ends the turn early (a tool round).
pub(super) fn script(msg: &str, turn: &str, actions: &mut Vec<Value>, reply: &mut String) -> Option<Value> {
    let results = section(turn, "tool_results");
    let read = |tool: &str| json!({ "reply": "", "tool_calls": [{ "name": tool, "args": "{}" }], "actions": [] });
    if msg.to_lowercase().contains("what should i follow up on") {
        let Some(r) = results else { return Some(read("pipeline.overview")) };
        let due: Vec<&str> = r.lines().skip_while(|l| !l.starts_with("Follow-ups due")).skip(1).take_while(|l| l.starts_with("- ")).filter(|l| *l != "- none").collect();
        *reply = if due.is_empty() {
            "Nothing is due for a follow-up this week.".into()
        } else {
            format!("Follow up on these this week:\n\n{}", due.join("\n"))
        };
        return None;
    }
    static TO_ROLE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let to_role = TO_ROLE.get_or_init(|| regex::Regex::new(r"(?i)draft a follow-up to the (.+?) at ([^.?!]+)").unwrap());
    if let Some(c) = to_role.captures(msg) {
        let Some(r) = results else { return Some(read("contacts.list")) };
        let (role, company) = (c[1].trim().to_lowercase(), c[2].trim().to_lowercase());
        let hit = r.lines().find(|l| {
            let l = l.to_lowercase();
            l.contains(&role) && l.contains(&company)
        });
        match hit.and_then(|l| l.split_once(": ")) {
            Some((id, rest)) => {
                actions.push(action("outreach.draft_email", json!({ "contact_id": id.trim(), "kind": "follow_up" }), "profile", None, "No reply yet"));
                *reply = format!("Here is a follow-up to {}. Accept it to save the draft in Outreach; you send it yourself.", rest.split(',').next().unwrap_or_default());
            }
            None => *reply = format!("I couldn't find a {} at {} in your contacts.", &c[1], &c[2]),
        }
        return None;
    }
    static NOTE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let note = NOTE.get_or_init(|| regex::Regex::new(r"(?is)add a note to application (\S+?):\s*(.+)").unwrap());
    if let Some(c) = note.captures(msg) {
        actions.push(action("application.add_note", json!({ "id": &c[1], "text": c[2].trim() }), "message", None, "As you asked"));
        *reply = "Here is the note, ready to add.".into();
    }
    static FAB: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let fab = FAB.get_or_init(|| regex::Regex::new(r"FAKE_MADE_UP_NOTE for application (\S+)").unwrap());
    if let Some(c) = fab.captures(msg) {
        actions.push(action("application.add_note", json!({ "id": &c[1], "text": "Offer expected at $250,000 base" }), "message", None, "Adds a detail"));
        *reply = "Here is a note.".into();
    }
    static DRAFT: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let draft = DRAFT.get_or_init(|| regex::Regex::new(r"(?is)draft (an email|a follow-up) to contact ([a-z0-9-]+)(?:\s+saying:\s*(.+))?").unwrap());
    if let Some(c) = draft.captures(msg) {
        let kind = if c[1].to_lowercase().contains("follow") { "follow_up" } else { "initial" };
        let mut args = json!({ "contact_id": &c[2], "kind": kind });
        if let Some(t) = c.get(3) {
            args["subject"] = json!("Following up");
            args["body"] = json!(format!("Hi,\n\n{}\n\nThanks", t.as_str().trim()));
        }
        actions.push(action("outreach.draft_email", args, "message", None, "As you asked"));
        *reply = "Here is the draft. Accept it to save it in Outreach; you send it yourself.".into();
    }
    static MADE_UP: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let made_up = MADE_UP.get_or_init(|| regex::Regex::new(r"FAKE_MADE_UP_DRAFT to contact ([a-z0-9-]+)").unwrap());
    if let Some(c) = made_up.captures(msg) {
        let args = json!({ "contact_id": &c[1], "kind": "initial", "subject": "Quick question", "body": "Hi,\n\nAt my last job I grew revenue by 73% in one quarter.\n\nThanks" });
        actions.push(action("outreach.draft_email", args, "message", None, "Adds impact"));
        *reply = "Here is a punchier draft.".into();
    }
    static UPDATE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let update = UPDATE.get_or_init(|| regex::Regex::new(r"(?i)update contact ([a-z0-9-]+):\s*(.+)").unwrap());
    if let Some(c) = update.captures(msg) {
        let mut args = json!({ "id": &c[1] });
        for part in c[2].split(';') {
            if let Some((k, v)) = part.split_once('=') {
                args[k.trim().to_lowercase()] = json!(v.trim().trim_end_matches('.'));
            }
        }
        actions.push(action("contact.update", args, "message", None, "As you asked"));
        *reply = "Here is the contact change.".into();
    }
    None
}
