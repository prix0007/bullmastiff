//! The fake assistant's script for the full-coverage actions (assistant-full-coverage, D12):
//!
//! - "send the follow-up to <name>" → reads `outreach.list`, then `outreach.send_email` (user-gated)
//!   of that person's unsent draft (a follow-up first);
//! - "search for <q> [roles|jobs] [in <place>]" → `jobs.search`; "load more results" → `jobs.load_more`;
//! - "start the tutorial <id>" → `tutorial.start`; "check for new mail" → `inbox.check`;
//! - "delete contact <id>" → `contact.delete` (user-gated); "delete this resume" (a resume open) →
//!   `application.delete`; "approve this letter" (a letter open) → `letter.approve`;
//! - "make a resume for this job" (a listing selected) → `mission.create {job_id}`; "make a resume for
//!   this job: <jd>" → `mission.create {jd, job}`; "write a cover letter" (a resume open) →
//!   `document.generate`;
//! - "add a recommender: <name>, <email>, <title> at <org>, <relationship>" → `recommender.add` (the
//!   address as the model sees it: a `[email-N]` token, which the server fills back);
//! - "add a contact: <name>, <email>, <role>" (a resume or application selected) → `contact.add`;
//! - "pause|resume|delete saved search <id>"; "mark all notifications read"; "follow up after N days";
//! - "show my interviews" / "show applied this week" (any stage, optionally "this week|month") →
//!   `missions.filter`.

use super::{action, answer, section};
use serde_json::{json, Value};

fn selected(ctx: &str, kind: &str) -> Option<String> {
    ctx.lines().find_map(|l| l.strip_prefix(&format!("Selected: {kind} "))).and_then(|r| r.rsplit_once('(')).map(|(_, id)| id.trim_end_matches(')').trim().to_string())
}

fn re(pat: &str) -> regex::Regex {
    regex::Regex::new(pat).unwrap()
}

pub(super) fn script(msg: &str, low: &str, ctx: &str, turn: &str) -> Option<Value> {
    let act = |name: &str, args: Value, kind: &str| action(name, args, kind, None, "As you asked");
    let low = low.trim();
    if let Some(c) = re(r"(?i)^send (?:the|my) (?:follow-up|follow up|email|draft) to ([^.?!]+)").captures(msg) {
        let who = c[1].trim().to_lowercase();
        let first = who.split_whitespace().next().unwrap_or_default().to_string();
        let Some(r) = section(turn, "tool_results") else {
            return Some(json!({ "reply": "", "tool_calls": [{ "name": "outreach.list", "args": "{}" }], "actions": [] }));
        };
        let drafts: Vec<&str> = r.lines().filter(|l| (l.contains("draft since") || l.contains("failed since")) && l.to_lowercase().contains(&format!(" to {first}"))).collect();
        let pick = drafts.iter().find(|l| l.contains("follow-up to")).or_else(|| drafts.first());
        return Some(match pick.and_then(|l| l.split_once(": ")) {
            Some((id, _)) => answer("Here is the email, ready to send. Read it on the card: it goes only when you click Send.", vec![act("outreach.send_email", json!({ "id": id.trim() }), "profile")]),
            None => answer(&format!("I found no unsent draft to {}. Draft one first.", c[1].trim()), vec![]),
        });
    }
    if let Some(c) = re(r"(?i)^search for (.+?)(?: roles| jobs)?(?: in ([^.?!]+))?[.?!]*$").captures(msg.trim()) {
        if !c[1].to_lowercase().starts_with("the web") {
            let mut args = json!({ "q": c[1].trim() });
            if let Some(l) = c.get(2) {
                args["location"] = json!(l.as_str().trim());
            }
            return Some(answer("Here is the search. Run it and Jobs searches.", vec![act("jobs.search", args, "message")]));
        }
    }
    if let Some(c) = re(r"(?i)^show (?:my |me my |me )?(generated|applied|interviews?|offers?|rejected|archived)(?: missions)?(?: this (week|month))?[.?!]*$").captures(msg.trim()) {
        let stage = c[1].to_lowercase().trim_end_matches('s').to_string();
        let mut args = json!({ "status": [stage] });
        if let Some(w) = c.get(2) {
            args["days"] = json!(if w.as_str().eq_ignore_ascii_case("week") { 7 } else { 30 });
        }
        return Some(answer("Here it is: Resumes shows only those missions.", vec![act("missions.filter", args, "message")]));
    }
    if low.starts_with("load more results") {
        return Some(answer("Here it is.", vec![act("jobs.load_more", json!({}), "message")]));
    }
    if let Some(c) = re(r"(?i)^start the tutorial ([a-z0-9-]+)").captures(msg) {
        return Some(answer("Here it is.", vec![act("tutorial.start", json!({ "id": &c[1] }), "message")]));
    }
    if low.starts_with("check for new mail") {
        return Some(answer("Here it is: Inbox checks your Gmail.", vec![act("inbox.check", json!({}), "message")]));
    }
    if let Some(c) = re(r"(?i)^delete contact ([a-z0-9-]+)").captures(msg) {
        return Some(answer("Here it is. It is deleted only if you click Delete on the card.", vec![act("contact.delete", json!({ "id": &c[1] }), "message")]));
    }
    if let Some(c) = re(r"(?i)^(pause|resume|delete) saved search (\d+)").captures(msg) {
        let name = format!("saved_search.{}", c[1].to_lowercase());
        return Some(answer("Here it is.", vec![act(&name, json!({ "id": c[2].parse::<i64>().unwrap_or(0) }), "message")]));
    }
    if low.starts_with("mark all notifications read") || low.starts_with("mark all my notifications read") {
        return Some(answer("Here it is.", vec![act("notifications.read_all", json!({}), "message")]));
    }
    if let Some(c) = re(r"(?i)follow up after (\d{1,2}) days?").captures(msg) {
        return Some(answer("Here is the change.", vec![act("settings.set", json!({ "follow_up_days": c[1].parse::<u64>().unwrap_or(5) }), "message")]));
    }
    if let Some(c) = re(r"(?i)^add a recommender: ([^,]+), ([^,\s]+@[^,\s]+|\[email-\d+\]), (.+?) at ([^,]+), ([^.]+)").captures(msg) {
        let args = json!({ "name": c[1].trim(), "email": c[2].trim(), "title": c[3].trim(), "org": c[4].trim(), "relationship": c[5].trim() });
        return Some(answer(&format!("Here is {} as a recommender.", c[1].trim()), vec![act("recommender.add", args, "message")]));
    }
    let app = selected(ctx, "application").or_else(|| selected(ctx, "mission"));
    if let (Some(c), Some(app)) = (re(r"(?i)^add a contact: ([^,]+), ([^,\s]+@[^,\s]+|\[email-\d+\])(?:, ([^.]+))?").captures(msg), app.as_ref()) {
        let args = json!({ "app_id": app, "name": c[1].trim(), "email": c[2].trim(), "role": c.get(3).map(|m| m.as_str().trim()).unwrap_or("") });
        return Some(answer("Here is the contact.", vec![act("contact.add", args, "message")]));
    }
    if low.starts_with("make a resume for this job") {
        if let Some((_, jd)) = msg.split_once(':').filter(|(_, jd)| jd.trim().len() > 20) {
            let jd = jd.trim();
            let job: String = jd.split(['.', '\n']).next().unwrap_or(jd).chars().take(60).collect();
            return Some(answer("Here is the new resume. Accept and it builds.", vec![act("mission.create", json!({ "jd": jd, "job": job.trim() }), "message")]));
        }
        return Some(match selected(ctx, "job") {
            Some(id) => answer("Here is the new resume for this listing. Accept and it builds.", vec![act("mission.create", json!({ "job_id": id }), "profile")]),
            None => answer("Select a listing in Jobs, or paste the job description after \"Make a resume for this job:\".", vec![]),
        });
    }
    if let Some(app) = app {
        if low.starts_with("write a cover letter") {
            return Some(answer("Here it is. Accept and the draft is written in Resumes → Documents.", vec![act("document.generate", json!({ "kind": "cover_letter", "app_id": app }), "profile")]));
        }
        if low.starts_with("delete this resume") {
            return Some(answer("Here it is. It is deleted only if you click Delete on the card.", vec![act("application.delete", json!({ "id": app }), "message")]));
        }
    }
    if low.starts_with("approve this letter") {
        if let Some(id) = selected(ctx, "letter") {
            return Some(answer("Here it is. Approve it only if your recommender approved this exact text.", vec![act("letter.approve", json!({ "id": id }), "message")]));
        }
    }
    None
}
