//! User-gated actions (assistant-full-coverage C3): a send, submit, approval, mark-applied or
//! delete of ONE item. Claude may only PROPOSE one, naming the item by its id; the card's title,
//! confirm text, intent and preview are built by the server from stored data, and the action runs
//! only when the user clicks the card's own confirm button, which calls the UI's endpoint
//! (`api::assistant_gated`). Nothing here, or anywhere in the assistant, sends, submits, approves
//! or deletes.
//!
//! [`screen`] is the first check every proposal passes (the engine's registry check is before it):
//! the name must be a user-gated action and the arguments exactly `{"id": <id>}`, so no text, no
//! recipient, no flag and no list from a model or a page it read can reach a gated payload.

use super::{is_forbidden, is_user_gated};
use serde_json::Value;

/// The button's intent: success for a send, submit, approval or mark-applied; danger for a delete.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Intent {
    Success,
    Danger,
}

impl Intent {
    pub fn as_str(self) -> &'static str {
        match self {
            Intent::Success => "success",
            Intent::Danger => "danger",
        }
    }
}

/// The endpoint kind the HUD's request builder knows (`frontend/src/lib/assistant-gate.ts`).
pub fn gate_kind(name: &str) -> Option<(&'static str, Intent)> {
    Some(match name {
        "outreach.send_email" => ("send_email", Intent::Success),
        "letter.send_for_review" => ("send_letter", Intent::Success),
        "letter.approve" => ("approve_letter", Intent::Success),
        "document.approve" => ("approve_document", Intent::Success),
        "apply.submit" => ("submit_application", Intent::Success),
        "apply.mark_applied" => ("mark_applied", Intent::Success),
        "application.delete" => ("delete_application", Intent::Danger),
        "contact.delete" => ("delete_contact", Intent::Danger),
        "recommender.delete" => ("delete_recommender", Intent::Danger),
        "letter.delete" => ("delete_letter", Intent::Danger),
        "outreach.delete_draft" => ("delete_draft", Intent::Danger),
        "saved_search.delete" => ("delete_saved_search", Intent::Danger),
        // The intent follows the target: danger for rejected, success for offer (set by the card).
        "tracking.confirm_move" => ("confirm_move", Intent::Success),
        // gmail-ack-flow D9: add ONE needs-you email to its suggested mission.
        "tracking.assign" => ("assign_email", Intent::Success),
        _ => return None,
    })
}

/// A proposal that passed [`screen`]: the item's id and, after a web read in the answer, the note.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Screened {
    pub id: String,
    pub web_note: Option<String>,
}

/// The note a gated card carries when the answer searched the web or read a page.
pub fn web_note(hosts: &[String]) -> Option<String> {
    let mut hs: Vec<&str> = hosts.iter().map(|h| h.trim()).filter(|h| !h.is_empty()).collect();
    hs.dedup();
    (!hs.is_empty()).then(|| format!("Claude read {} in this answer: check the preview, it is exactly what will happen.", hs.join(", ")))
}

/// Screen a user-gated proposal: the name must be a user-gated action and the arguments exactly
/// one `id` (an app id, or a saved search's number). `hosts`: the sites read in the answer.
pub fn screen(name: &str, args: &Value, hosts: &[String]) -> Result<Screened, String> {
    if is_forbidden(name) || !is_user_gated(name) {
        return Err("not something the assistant can offer".into());
    }
    let obj = args.as_object().ok_or("the arguments must be a JSON object")?;
    if let Some(k) = obj.keys().find(|k| k.as_str() != "id") {
        return Err(format!("{:?} can't be set: a {name} card names one item by its id and shows it as it is", k.chars().take(20).collect::<String>()));
    }
    let id = match obj.get("id") {
        Some(Value::String(s)) if crate::tracker::valid_id(s) => s.clone(),
        Some(Value::Number(n)) if name == "saved_search.delete" && n.as_u64().is_some_and(|x| x > 0) => n.to_string(),
        Some(Value::String(s)) if name == "saved_search.delete" && s.parse::<u64>().is_ok_and(|x| x > 0) => s.clone(),
        _ => return Err("give one item's id".into()),
    };
    Ok(Screened { id, web_note: web_note(hosts) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_one_id_passes() {
        assert!(screen("contact.delete", &json!({ "id": "c-1" }), &[]).is_ok());
        assert!(screen("contact.delete", &json!({ "id": "c-1", "all": true }), &[]).is_err());
        assert!(screen("contact.delete", &json!({ "ids": ["c-1"] }), &[]).is_err());
        assert!(screen("contacts.delete_all", &json!({}), &[]).is_err());
        assert!(screen("outreach.send_email", &json!({ "id": "e-1", "body": "x" }), &[]).is_err());
        assert!(screen("saved_search.delete", &json!({ "id": 4 }), &[]).is_ok());
        assert!(screen("application.delete", &json!({ "id": "*" }), &[]).is_err());
        let s = screen("outreach.send_email", &json!({ "id": "e-1" }), &["jobs.example.com".into()]).unwrap();
        assert!(s.web_note.unwrap().contains("jobs.example.com"));
    }

    #[test]
    fn every_gated_action_has_an_endpoint_kind() {
        for n in super::super::USER_GATED {
            assert!(gate_kind(n).is_some(), "{n}");
        }
    }
}
