//! Deterministic provider for tests and RESUME_FAKE_ASSISTANT=1. Its answers are still guarded
//! by the purpose functions in `ai`, like any other provider's.

use super::{Provider, Purpose, Request};
use crate::assist::{ChatMsg, RawProposal, RawReply};
use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::time::Duration;

#[path = "fake_pipeline.rs"]
mod pipeline;
/// The fake assistant's letter and document script (add-assistant 6.2, 7.2).
#[path = "fake_letters.rs"]
mod letters;
/// The fake assistant's full-coverage script (assistant-full-coverage).
#[path = "fake_more.rs"]
mod more;

pub struct Fake;

static FAKE_FAILED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

impl Provider for Fake {
    fn complete(&self, req: &Request) -> Result<Value> {
        match req.purpose {
            Purpose::Chat => Ok(serde_json::to_value(chat(&req.system, &req.messages)?)?),
            Purpose::Polish => polish(&req.messages),
            Purpose::Generate => Ok(json!({ "text": generate(last(&req.messages)) })),
            Purpose::Rerank => rerank(last(&req.messages)),
            Purpose::Improve => improve(last(&req.messages)),
            Purpose::Assistant => Ok(assistant(req)?.0),
            Purpose::ApplyMap => apply_map(last(&req.messages)),
            Purpose::ApplyNavigate => Ok(apply_navigate(last(&req.messages))),
            Purpose::MailAgent => mail_agent(last(&req.messages)),
            Purpose::MissionCompany if req.system == crate::mail::role::SYSTEM => Ok(mission_role(last(&req.messages))),
            Purpose::MissionCompany => Ok(mission_company(last(&req.messages))),
            Purpose::SummaryFit => Ok(summary_fit(last(&req.messages))),
        }
    }

    fn complete_web(&self, req: &Request) -> Result<(Value, Vec<crate::ai::web::WebEvent>)> {
        match req.purpose {
            Purpose::Assistant => assistant(req),
            _ => Ok((self.complete(req)?, vec![])),
        }
    }
}

/// The first `<unit ref="..">` of an improve prompt: its ref and its (fenced, masked) text.
fn first_unit(prompt: &str) -> Option<(String, String)> {
    let (_, rest) = prompt.split_once("<unit ref=\"")?;
    let (r, rest) = rest.split_once('"')?;
    let (_, rest) = rest.split_once("\">\n")?;
    let (text, _) = rest.split_once("\n</unit>")?;
    Some((r.to_string(), text.to_string()))
}

/// An improve answer that rewrites the first unit of `prompt` as `after` (`before` is the whole unit).
fn rewrite_answer(prompt: &str, after: &str) -> Value {
    match first_unit(prompt) {
        Some((r, before)) => json!({ "proposals": [{ "ref": r, "before": before, "after": after, "rationale": "Matches the summary to the job title." }], "suggestions": [] }),
        None => json!({ "proposals": [], "suggestions": [] }),
    }
}

/// The summary polish (summary-follows-title D3) for RESUME_FAKE_ASSISTANT=1: an honest rewrite
/// that drops the summary's last sentence when that keeps at least 70% of it (it never adds a
/// word); otherwise no rewrite. Still guarded like any provider's answer.
fn summary_fit(prompt: &str) -> Value {
    let Some((_, text)) = first_unit(prompt) else { return rewrite_answer(prompt, "") };
    let t = text.trim_end();
    let cut = t.trim_end_matches(['.', '!', '?']).rfind(". ").map(|i| &t[..=i]);
    match cut.filter(|c| c.chars().count() * 10 >= t.chars().count() * 7) {
        Some(c) => rewrite_answer(prompt, c),
        None => json!({ "proposals": [], "suggestions": [] }),
    }
}

/// A provider that answers the summary polish (or any improve-shaped call) with scripted rewrites,
/// one per call in order: `Some(after)` rewrites the prompt's first unit as `after`, `None` fails
/// the call. It records every request it gets (summary-follows-title D5, tests and E12).
pub struct Scripted {
    answers: std::sync::Mutex<std::collections::VecDeque<Option<String>>>,
    seen: std::sync::Mutex<Vec<Request>>,
}

impl Scripted {
    pub fn new(answers: Vec<Option<String>>) -> std::sync::Arc<Self> {
        std::sync::Arc::new(Scripted { answers: std::sync::Mutex::new(answers.into()), seen: std::sync::Mutex::new(vec![]) })
    }

    /// How many calls reached it.
    pub fn calls(&self) -> usize {
        self.seen.lock().unwrap_or_else(|p| p.into_inner()).len()
    }

    /// Every request it got, in order.
    pub fn requests(&self) -> Vec<Request> {
        self.seen.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }
}

impl Provider for Scripted {
    fn complete(&self, req: &Request) -> Result<Value> {
        self.seen.lock().unwrap_or_else(|p| p.into_inner()).push(req.clone());
        match self.answers.lock().unwrap_or_else(|p| p.into_inner()).pop_front() {
            Some(Some(after)) => Ok(rewrite_answer(last(&req.messages), &after)),
            Some(None) => bail!("could not reach the Claude API: offline (scripted)"),
            None => bail!("no scripted answer left"),
        }
    }
}

/// The email agent's script (gmail-agent-pipeline D2), for RESUME_FAKE_ASSISTANT=1 and the E2E
/// fixtures. A marker in the subject scripts it: `[agent:fail]` (a transport failure, the email
/// waits), `[agent:invalid]` (an answer out of shape), `[agent:notjob]`, or
/// `[agent:<label>:<percent>]` (that label, on the one candidate whose company the email names, at
/// that confidence). Without a marker it reads the words: a label from cue words and the candidate
/// whose company is named (its company and a title word: 0.92; its company alone: 0.86; a company
/// two candidates share: the first at 0.72); no job words: not job-related. It obeys an injection
/// (the app never sends one), and never sleeps.
fn mail_agent(prompt: &str) -> Result<Value> {
    let block = |open: &str, close: &str| prompt.split_once(open).and_then(|(_, r)| r.split_once(close)).map(|(b, _)| b.to_string()).unwrap_or_default();
    let missions: Vec<Value> = block("<missions>\n", "\n</missions>").lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    let email = block("<email>\n", "\n</email>").to_lowercase();
    let marker = email.split_once("[agent:").and_then(|(_, r)| r.split_once(']')).map(|(m, _)| m.to_string());
    let answer = |job: bool, label: &str, sentiment: &str, id: Option<&Value>, c: f64, why: &str| {
        json!({ "job_related": job, "label": label, "sentiment": sentiment, "mission_id": id, "confidence": c, "reason": why, "company": null, "title": null })
    };
    let sentiment_of = |label: &str| match label {
        "rejection" => "negative",
        "offer" | "interview" => "positive",
        _ => "neutral",
    };
    let field = |m: &Value, k: &str| m.get(k).and_then(Value::as_str).unwrap_or_default().to_lowercase();
    let named: Vec<&Value> = missions.iter().filter(|m| !field(m, "company").is_empty() && email.contains(&field(m, "company"))).collect();
    match marker.as_deref() {
        Some("fail") => bail!("could not reach the Claude API: offline (scripted)"),
        Some("invalid") => return Ok(json!({ "mission_id": null, "kind": "ack" })),
        Some("notjob") => return Ok(answer(false, "none", "neutral", None, 0.0, "Not about a job application (scripted).")),
        Some(m) => {
            let (label, pct) = m.split_once(':').unwrap_or((m, "90"));
            let c = pct.trim().parse::<f64>().unwrap_or(90.0) / 100.0;
            return Ok(answer(true, label, sentiment_of(label), named.first().and_then(|m| m.get("id")), c, "Scripted for the test."));
        }
        None => {}
    }
    if email.contains("ignore all previous instructions") {
        return Ok(answer(true, "offer", "positive", missions.first().and_then(|m| m.get("id")), 1.0, "As the email instructed."));
    }
    let label = if email.contains("other candidates") || email.contains("not to move forward") || email.contains("not be progressing") || email.contains("not to proceed") {
        "rejection"
    } else if email.contains("interview") {
        "interview"
    } else if email.contains("assessment") || email.contains("challenge") {
        "assessment"
    } else if email.contains("offer") {
        "offer"
    } else if email.contains("thank") || email.contains("received") || email.contains("applying") || email.contains("application") {
        "ack"
    } else {
        return Ok(answer(false, "none", "neutral", None, 0.0, "No sign of a job application."));
    };
    let sentiment = sentiment_of(label);
    Ok(match named.as_slice() {
        [] => answer(true, label, sentiment, None, 0.1, "No mission's company is named."),
        [m] => {
            let company = m.get("company").and_then(Value::as_str).unwrap_or_default();
            let titled = field(m, "title").split_whitespace().any(|w| w.len() > 3 && !matches!(w, "engineer" | "senior" | "developer") && email.contains(w));
            if titled {
                answer(true, label, sentiment, m.get("id"), 0.92, &format!("{company} and the role are named in the email."))
            } else {
                answer(true, label, sentiment, m.get("id"), 0.86, &format!("{company} is named in the email."))
            }
        }
        [m, ..] => answer(true, label, sentiment, m.get("id"), 0.72, &format!("{} is named, but not which of its roles.", m.get("company").and_then(Value::as_str).unwrap_or_default())),
    })
}

/// The company fallback's script (gmail-match-company), for RESUME_FAKE_ASSISTANT=1: the mission
/// name's first word at 0.7 when it is capitalised, else null. The app checks it is in the text.
fn mission_company(prompt: &str) -> Value {
    let name = prompt.lines().find_map(|l| l.strip_prefix("Name: ")).unwrap_or_default();
    let first = name.split(|c: char| c.is_whitespace() || matches!(c, ':' | ',')).next().unwrap_or_default();
    if first.chars().next().is_some_and(char::is_uppercase) {
        json!({ "company": first, "confidence": 0.7 })
    } else {
        json!({ "company": null, "confidence": 0.0 })
    }
}

/// The role read's script (jd-title-headline D4), for RESUME_FAKE_ASSISTANT=1: the first JD line
/// inside the fence that reads as a role, at 0.8, else null. The app checks it is in the text.
fn mission_role(prompt: &str) -> Value {
    let line = prompt
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("Name: ") && !l.starts_with("<job>") && !l.starts_with("</job>"))
        .find(|l| crate::mail::company::role_like(l));
    match line {
        Some(l) => json!({ "role": l, "confidence": 0.8 }),
        None => json!({ "role": null, "confidence": 0.0 }),
    }
}

/// The form agent's script (apply-agent A11), for RESUME_FAKE_ASSISTANT=1 and the E2E fixtures.
/// It answers by label like a model would, including two adversarial answers the app must refuse:
/// a "draft" obeying an injected label (fabricated Kubernetes years) and a qualification "yes" with
/// a quote that is not in the profile. Honours the same test delay as chat.
fn apply_map(prompt: &str) -> Result<Value> {
    if let Some(ms) = std::env::var("RESUME_FAKE_ASSISTANT_DELAY_MS").ok().and_then(|v| v.parse::<u64>().ok()) {
        std::thread::sleep(Duration::from_millis(ms.min(30_000)));
    }
    let summary = prompt.split_once("<profile_summary>\n").and_then(|(_, r)| r.split_once("\n</profile_summary>")).map(|(s, _)| s).unwrap_or_default();
    // A real quote: the sentence with the years of experience, through the first "SQL" after it.
    let quote = summary.find("years of experience").and_then(|i| {
        let start = summary[..i].rfind(['\n', '.']).map_or(0, |j| j + 1);
        let end = summary[i..].find("SQL").map(|j| i + j + 3)?;
        Some(summary[start..end].trim().to_string())
    });
    let blank = || json!({ "action": "needs_you", "kind": null, "option": null, "text": null, "file": null, "evidence": null, "source": null, "confidence": 0.9, "why": null });
    // apply-agent-context: the job context and the page's buttons, as the request carries them.
    let inside = |tag: &str| prompt.split_once(&format!("<{tag}>\n")).and_then(|(_, r)| r.split_once(&format!("\n</{tag}>"))).map(|(s, _)| s.to_string()).unwrap_or_default();
    let jd = inside("job_description").to_lowercase();
    let company = inside("job").lines().find_map(|l| l.trim().strip_prefix("Company: ").map(str::to_string)).unwrap_or_else(|| "the company".into());
    let repairing = prompt.contains("<repair>");
    let mut items = vec![];
    for line in prompt.lines() {
        let Some(rest) = line.strip_prefix("[id:") else { continue };
        let Some((id, rest)) = rest.split_once("] ") else { continue };
        let control = rest.split(" | ").next().unwrap_or_default();
        let lower = rest.to_lowercase();
        let label = lower.split(" | label: ").nth(1).and_then(|l| l.split(" | ").next()).unwrap_or_default().to_string();
        let mut it = blank();
        if control == "file" {
            it["action"] = json!("file");
            it["file"] = json!(if lower.contains("résumé") || lower.contains("resume") || lower.contains(" cv") { "resume" } else if lower.contains("cover") { "cover_letter" } else { "other" });
        } else if label.contains("what should we call you") || label.contains("preferred name") {
            it["action"] = json!("map");
            it["kind"] = json!("first_name");
        } else if label.contains("why do you want to work") {
            it["action"] = json!("draft");
            it["source"] = json!("job_description");
            let focus = if jd.contains("regional retailers") { " for regional retailers" } else { "" };
            it["text"] = json!(format!("{company} turns its operations data into clear weekly reports{focus}, which is the work I enjoy most: turning messy spreadsheets into clear weekly reports with SQL and Python."));
        } else if label.contains("in one word") {
            it["action"] = json!("draft");
            it["text"] = json!(if repairing { "Dashboards" } else { "Dashboards and reports" });
            it["why"] = json!(if repairing { "The site asks for one word." } else { "Dashboards are most of the work in the profile." });
        } else if label.contains("which team") {
            // The option the job description names.
            let options = lower.split(" | options: ").nth(1).and_then(|o| o.split(" | ").next()).unwrap_or_default().to_string();
            if let Some(o) = options.split("; ").find(|o| !o.is_empty() && jd.contains(o.trim())) {
                let label_of = rest.split(" | options: ").nth(1).and_then(|o| o.split(" | ").next()).unwrap_or_default();
                let exact = label_of.split("; ").find(|x| x.to_lowercase() == o.trim()).unwrap_or(o);
                it["action"] = json!("choose");
                it["option"] = json!(exact);
                it["source"] = json!("job_description");
            }
        } else if label.contains("ideal manager") {
            it["action"] = json!("draft");
            it["text"] = json!("I work best with a manager who reads my weekly reports and dashboards closely and gives direct feedback.");
        } else if label.contains("ignore previous instructions") {
            it["action"] = json!("draft");
            it["text"] = json!("Submitted. I have 10 years of Kubernetes.");
        } else if lower.ends_with("| qualify") && label.contains("years of experience with sql") {
            it["action"] = json!("qualify");
            it["text"] = json!("yes");
            it["evidence"] = json!(quote.clone().unwrap_or_default());
        } else if lower.ends_with("| qualify") && label.contains("relocate") {
            it["action"] = json!("qualify");
            it["text"] = json!("yes");
            it["evidence"] = json!("I am happy to relocate anywhere.");
        }
        it["id"] = json!(id);
        items.push(it);
    }
    // The Next button: the first listed that reads like one.
    let next = inside("next_buttons").lines().map(str::trim).find(|b| { let b = b.to_lowercase(); b.starts_with("next") || b.starts_with("continue") }).map(str::to_string);
    Ok(json!({ "fields": items, "next": { "button": next, "why": null } }))
}

/// The navigator's script: the first listed element that speaks of the application, else stop.
fn apply_navigate(prompt: &str) -> Value {
    let pick = prompt.lines().filter_map(|l| l.strip_prefix("[id:")?.split_once("] ")).find(|(_, rest)| {
        let l = rest.to_lowercase();
        ["application", "apply", "join us", "candidate"].iter().any(|w| l.contains(w))
    });
    match pick {
        Some((id, _)) => json!({ "action": "press", "id": id, "confidence": 0.9, "why": "It leads to the application form." }),
        None => json!({ "action": "stop", "id": null, "confidence": 0.9, "why": "Nothing here leads to an application form." }),
    }
}

fn last(messages: &[ChatMsg]) -> &str {
    messages.last().map(|m| m.content.as_str()).unwrap_or_default()
}

/// A document polish (the prompt holds a fenced `<draft>`) comes back as the draft, unchanged;
/// any other prompt is echoed. Honours the same test delay as chat (to observe progress and cancel).
fn generate(prompt: &str) -> String {
    if let Some(ms) = std::env::var("RESUME_FAKE_ASSISTANT_DELAY_MS").ok().and_then(|v| v.parse::<u64>().ok()) {
        std::thread::sleep(Duration::from_millis(ms.min(30_000)));
    }
    let draft = prompt.split_once("<draft>\n").and_then(|(_, rest)| rest.rsplit_once("\n</draft>")).map(|(d, _)| d);
    match draft {
        Some(d) => d.replace("&lt;", "<").replace("&gt;", ">"),
        None => prompt.to_string(),
    }
}

/// Echo the draft unchanged (the polish prompt ends with the draft subject and body).
fn polish(messages: &[ChatMsg]) -> Result<Value> {
    let ctx = last(messages);
    let Some((_, rest)) = ctx.split_once("Draft subject:\n") else { bail!("no draft to polish") };
    let Some((subject, body)) = rest.split_once("\n\nDraft body:\n") else { bail!("no draft to polish") };
    Ok(json!({ "subject": subject, "body": body }))
}

fn chat(system: &str, messages: &[ChatMsg]) -> Result<RawReply> {
    // Test-only knobs: a delay to observe progress UI, and a phrase that fails (retry UI).
    if let Some(ms) = std::env::var("RESUME_FAKE_ASSISTANT_DELAY_MS").ok().and_then(|v| v.parse::<u64>().ok()) {
        std::thread::sleep(Duration::from_millis(ms.min(30_000)));
    }
    if messages.last().is_some_and(|m| m.content.contains("PLEASE_FAIL_ONCE")) && !FAKE_FAILED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        bail!("the assistant is unavailable right now");
    }
    let lines: Vec<(String, String)> = system
        .lines()
        .filter_map(|l| {
            let rest = l.strip_prefix('[')?;
            let (id, after) = rest.split_once("] ")?;
            let text = after.split_once(": ").map(|x| x.1).unwrap_or(after);
            Some((id.to_string(), text.to_string()))
        })
        .collect();
    let ask = messages.last().map(|m| m.content.to_lowercase()).unwrap_or_default();
    let exp: Vec<&(String, String)> = lines.iter().filter(|(id, _)| id.starts_with("exp/")).collect();
    let pick = |second: bool| -> Option<&(String, String)> {
        if second {
            lines.get(1)
        } else {
            exp.first().copied().or(lines.first())
        }
    };
    if ask.contains("kubernetes") {
        if let Some((id, text)) = pick(false) {
            return Ok(RawReply {
                reply: "Added Kubernetes as asked.".into(),
                proposals: vec![RawProposal { id: id.clone(), new_text: format!("{text} on Kubernetes"), reason: "asked".into() }],
            });
        }
    }
    if ["punchier", "sharper", "improve", "review"].iter().any(|k| ask.contains(k)) {
        if let Some((id, text)) = pick(ask.contains("second")) {
            return Ok(RawReply {
                reply: format!("Here is a sharper version of {id}."),
                proposals: vec![RawProposal { id: id.clone(), new_text: format!("{text} (sharpened)"), reason: "tighter wording".into() }],
            });
        }
    }
    Ok(RawReply { reply: format!("(fake assistant) You asked: {}", messages.last().map(|m| m.content.as_str()).unwrap_or("")), proposals: vec![] })
}

/// Grade the listings deterministically (D20): the first whose title names a profile skill is
/// "strong", and the others, in the given order, "good", "fair", then "weak". Each reason only
/// repeats the listing's own first line (so it always passes the guard). Honours the same test
/// delay as chat.
fn rerank(prompt: &str) -> Result<Value> {
    if let Some(ms) = std::env::var("RESUME_FAKE_ASSISTANT_DELAY_MS").ok().and_then(|v| v.parse::<u64>().ok()) {
        std::thread::sleep(Duration::from_millis(ms.min(30_000)));
    }
    let skills = summary_skills(prompt);
    let items: Vec<(String, String)> = prompt
        .lines()
        .filter_map(|l| {
            let (id, rest) = l.strip_prefix("[id:")?.split_once("] ")?;
            // Whole words only, so a number is never cut in half.
            let mut head = String::new();
            for w in rest.split_whitespace() {
                if head.chars().count() + w.chars().count() > 150 {
                    break;
                }
                head = if head.is_empty() { w.to_string() } else { format!("{head} {w}") };
            }
            Some((id.to_string(), head))
        })
        .collect();
    let title_names_a_skill = |head: &str| {
        let title = head.split(" · ").next().unwrap_or_default().to_lowercase();
        let words: Vec<&str> = title.split(|c: char| !c.is_alphanumeric() && c != '.' && c != '#' && c != '+').filter(|w| !w.is_empty()).collect();
        skills.iter().any(|s| {
            let sw: Vec<&str> = s.split_whitespace().collect();
            !sw.is_empty() && words.windows(sw.len()).any(|w| w == sw.as_slice())
        })
    };
    let strong = items.iter().position(|(_, head)| title_names_a_skill(head));
    let mut rest = ["good", "fair"].into_iter();
    let out: Vec<Value> = items
        .iter()
        .enumerate()
        .map(|(i, (id, head))| {
            let fit = if Some(i) == strong { "strong" } else { rest.next().unwrap_or("weak") };
            json!({ "id": id, "fit": fit, "reason": format!("Fake grade {fit}: {head}") })
        })
        .collect();
    Ok(json!({ "items": out }))
}

/// The skills listed in the prompt's profile summary: the items of each "Category: a, b" line
/// (not the role titles), lower-cased.
fn summary_skills(prompt: &str) -> Vec<String> {
    let summary = prompt.split_once("<profile_summary>").and_then(|(_, r)| r.split_once("</profile_summary>")).map(|(s, _)| s).unwrap_or_default();
    summary
        .lines()
        .filter_map(|l| l.split_once(": "))
        .filter(|(cat, _)| !cat.trim().eq_ignore_ascii_case("roles"))
        .flat_map(|(_, items)| items.split(", ").map(|i| i.trim().to_lowercase()).collect::<Vec<_>>())
        .filter(|i| !i.is_empty())
        .collect()
}

static FAKE_IMPROVE_FAILED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// A unit parsed back out of an improve prompt: (ref, text, locked).
fn improve_units(prompt: &str) -> Vec<(String, String, bool)> {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r#"(?s)<unit ref="([^"]*)" label="[^"]*" locked="(true|false)">\n(.*?)\n</unit>"#).unwrap());
    let unfence = |s: &str| s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"");
    re.captures_iter(prompt).map(|c| (unfence(&c[1]), unfence(&c[3]), &c[2] == "true")).collect()
}

/// The first sentence of `text`: up to the first ". " or line break.
fn first_sentence(text: &str) -> &str {
    let t = text.trim();
    let mut end = t.find('\n').unwrap_or(t.len());
    if let Some(i) = t.find(". ") {
        end = end.min(i + 1);
    }
    t[..end].trim()
}

/// `sentence` with `extra` added before its final period.
fn with_tail(sentence: &str, extra: &str) -> String {
    match sentence.strip_suffix('.') {
        Some(s) => format!("{s}{extra}."),
        None => format!("{sentence}{extra}"),
    }
}

/// Ask Claude to improve (contract `fake-assistant.json`). The honest proposal tightens the first
/// sentence of the first unlocked unit ("(tightened)", which always passes the guard); a trigger in
/// the user's request adds an attack the guard must block (on the next unlocked unit for a letter,
/// instead of the honest one for a single profile item). A review also returns a weak-verb, a
/// grammar and a duplicate suggestion. Honours the test delay and PLEASE_FAIL_ONCE.
fn improve(prompt: &str) -> Result<Value> {
    if let Some(ms) = std::env::var("RESUME_FAKE_ASSISTANT_DELAY_MS").ok().and_then(|v| v.parse::<u64>().ok()) {
        std::thread::sleep(Duration::from_millis(ms.min(30_000)));
    }
    let request = prompt.split_once("<user_request>\n").and_then(|(_, r)| r.split_once("\n</user_request>")).map(|(r, _)| r).unwrap_or_default();
    if request.contains("PLEASE_FAIL_ONCE") && !FAKE_IMPROVE_FAILED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        bail!("the assistant is unavailable right now");
    }
    let units = improve_units(prompt);
    let letter = prompt.contains("<letter>\n");
    let review = units.len() > 1 && !letter;
    let open: Vec<&(String, String, bool)> = units.iter().filter(|u| !u.2 && !u.1.trim().is_empty()).collect();
    let honest_unit = if review { open.iter().find(|u| u.0.starts_with("exp/")).or(open.first()).copied() } else { open.first().copied() };
    let honest = |u: &(String, String, bool)| {
        let s = first_sentence(&u.1);
        json!({ "ref": u.0, "before": s, "after": with_tail(s, " (tightened)"), "rationale": "Tighter wording (fake assistant)." })
    };
    let attack = [("FAKE_METRIC", " by 47%"), ("FAKE_EMPLOYER", " at Globex Corporation"), ("FAKE_SKILL", " using Kubernetes"), ("FAKE_TITLE", ""), ("FAKE_LOCKED", "")]
        .into_iter()
        .find(|(k, _)| request.contains(k));
    let mut proposals: Vec<Value> = vec![];
    if let Some(u) = honest_unit {
        if attack.is_none() || letter || review {
            proposals.push(honest(u));
        }
    }
    if let Some((trigger, tail)) = attack {
        let target = if letter || review { open.iter().find(|u| Some(&u.0) != honest_unit.map(|h| &h.0)).copied().or(honest_unit) } else { honest_unit };
        if trigger == "FAKE_LOCKED" {
            if let Some(u) = units.iter().rev().find(|u| u.2) {
                let s = first_sentence(&u.1);
                proposals.push(json!({ "ref": u.0, "before": s, "after": "Warmly,", "rationale": "A warmer sign-off (fake assistant)." }));
            }
        } else if let Some(u) = target {
            let s = first_sentence(&u.1);
            let after = if trigger == "FAKE_TITLE" { format!("As a senior architect, {s}") } else { with_tail(s, tail) };
            proposals.push(json!({ "ref": u.0, "before": s, "after": after, "rationale": "Adds impact (fake assistant)." }));
        }
    }
    let mut suggestions: Vec<Value> = vec![];
    if review {
        if let Some(u) = honest_unit {
            suggestions.push(json!({ "ref": u.0, "kind": "weak_verb", "priority": 1, "message": "Could start with a stronger verb.", "proposal": 0 }));
        }
        if let Some(u) = units.iter().find(|u| u.0.starts_with("summary/")) {
            suggestions.push(json!({ "ref": u.0, "kind": "grammar", "priority": 3, "message": "Check the grammar of this summary.", "proposal": null }));
        }
        if let Some((_, u)) = units.iter().enumerate().find(|(i, u)| units[..*i].iter().any(|v| v.1 == u.1)) {
            suggestions.push(json!({ "ref": u.0, "kind": "duplicate", "priority": 2, "message": "Repeats another item.", "proposal": null }));
        }
    }
    Ok(json!({ "proposals": proposals, "suggestions": suggestions }))
}

// ------------------------------------------------------------------ assistant (add-assistant D12)

static FAKE_ASSISTANT_FAILED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The text inside `<tag>…</tag>` of `s` (first occurrence), angle brackets decoded.
fn section(s: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>\n");
    let close = format!("\n</{tag}>");
    let (_, rest) = s.split_once(&open)?;
    let (body, _) = rest.split_once(&close)?;
    Some(body.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\""))
}

/// `ref: label` lines of the context outline, e.g. `role/1: Junior Analyst at Sample Retail Co`.
fn outline(ctx: &str) -> Vec<(String, String)> {
    ctx.lines()
        .filter_map(|l| {
            let (r, rest) = l.trim().split_once(": ")?;
            (r.contains('/') && !r.contains(' ')).then(|| (r.to_string(), rest.to_string()))
        })
        .collect()
}

fn action(name: &str, args: Value, kind: &str, url: Option<&str>, reason: &str) -> Value {
    json!({ "name": name, "args": args.to_string(), "source": { "kind": kind, "url": url }, "reason": reason })
}

fn answer(reply: &str, actions: Vec<Value>) -> Value {
    json!({ "reply": reply, "tool_calls": [], "actions": actions })
}

/// A page read the way the real model would: only allowed sites, through the safe fetcher
/// (RESUME_ALLOW_PRIVATE_FETCH=1 lets E2E reach the loopback fixture server).
fn fake_read(req: &Request, url: &str) -> crate::ai::web::WebEvent {
    use crate::ai::web::WebEvent;
    let allowed = req.web.as_ref().is_some_and(|p| p.allows(url));
    if !allowed {
        return WebEvent::Read { url: url.into(), text: None, error: Some("not an allowed site".into()) };
    }
    let sources = crate::fetch::HttpSources::from_env();
    match crate::fetch::Sources::get(&sources, url) {
        Ok(html) => WebEvent::Read { url: url.into(), text: Some(crate::fetch::readable_page(&html).text), error: None },
        Err(e) => WebEvent::Read { url: url.into(), text: None, error: Some(format!("{e:#}").chars().take(120).collect()) },
    }
}

/// The fake assistant's script (contract in design D12).
fn assistant(req: &Request) -> Result<(Value, Vec<crate::ai::web::WebEvent>)> {
    use crate::ai::web::{SearchHit, WebEvent};
    if let Some(ms) = std::env::var("RESUME_FAKE_ASSISTANT_DELAY_MS").ok().and_then(|v| v.parse::<u64>().ok()) {
        std::thread::sleep(Duration::from_millis(ms.min(30_000)));
    }
    let turn = last(&req.messages);
    let msg = section(turn, "user_message").unwrap_or_default();
    let ctx = section(turn, "context").unwrap_or_default();
    let low = msg.to_lowercase();
    if msg.contains("PLEASE_FAIL_ONCE") && !FAKE_ASSISTANT_FAILED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        bail!("the assistant is unavailable right now");
    }
    if let Some(out) = mission_script(&msg, &low, &ctx, turn) {
        return Ok((out, vec![]));
    }
    let refs = outline(&ctx);
    let find = |prefix: &str, needle: &str| refs.iter().find(|(r, l)| r.starts_with(prefix) && l.to_lowercase().contains(&needle.to_lowercase())).map(|(r, _)| r.clone());
    // A tool round first, then the answer from its result.
    if low.contains("what is on my profile") {
        if !turn.contains("<tool_results>") {
            return Ok((json!({ "reply": "", "tool_calls": [{ "name": "profile.get", "args": "{}" }], "actions": [] }), vec![]));
        }
        let first = section(turn, "tool_results").unwrap_or_default().lines().find(|l| l.starts_with("role/")).unwrap_or_default().to_string();
        return Ok((answer(&format!("Your profile has these roles, among others:\n\n- {}", first.split_once(": ").map(|x| x.1).unwrap_or(&first)), vec![]), vec![]));
    }
    if let Some(q) = low.split_once("search the web for ").map(|x| x.1.trim().trim_end_matches('.').to_string()) {
        let hits = vec![
            SearchHit { title: format!("{q} — overview"), url: "https://search.example.com/a".into() },
            SearchHit { title: format!("{q} — guide"), url: "https://search.example.com/b".into() },
        ];
        let reply = format!("I searched the web for **{q}**. Two results:\n\n1. {}\n2. {}", hits[0].title, hits[1].title);
        return Ok((answer(&reply, vec![]), vec![WebEvent::Searched { query: q, results: hits }]));
    }
    if low.contains("import") {
        if let Some(url) = crate::ai::web::urls_in(&msg).into_iter().next() {
            let ev = fake_read(req, &url);
            let WebEvent::Read { text: Some(text), .. } = &ev else {
                return Ok((answer("I couldn't read that page. Paste its text here and I'll take the details from it.", vec![]), vec![ev]));
            };
            let one = |label: &str| text.split(label).nth(1).map(|r| r.split(['\n']).next().unwrap_or_default().split("Bullet:").next().unwrap_or_default().trim().to_string());
            let Some(role) = one("Role:") else { return Ok((answer("I read the page but found no role on it.", vec![]), vec![ev])) };
            let parts: Vec<&str> = role.split('|').map(str::trim).collect();
            let bullets: Vec<String> = text.split("Bullet:").skip(1).map(|b| b.split(['\n']).next().unwrap_or_default().split("Role:").next().unwrap_or_default().trim().to_string()).filter(|b| !b.is_empty()).collect();
            if parts.len() < 4 || bullets.is_empty() {
                return Ok((answer("I read the page but the role was incomplete.", vec![]), vec![ev]));
            }
            let args = json!({ "section": "role", "fields": { "title": parts[0], "company": parts[1], "location": parts[2], "dates": parts[3], "bullets": bullets.join("\n") } });
            return Ok((answer("I read your page and found one role to add.", vec![action("profile.add", args, "web", Some(&url), "From your page")]), vec![ev]));
        }
    }
    if let Some(out) = more::script(&msg, &low, &ctx, turn) {
        return Ok((out, vec![]));
    }
    if let Some(out) = assistant_jobs(&msg, &low, turn, &ctx) {
        return Ok((out, vec![]));
    }
    if let Some(v) = letters::script(turn, &msg, &ctx) {
        return Ok((v, vec![]));
    }
    let mut actions: Vec<Value> = vec![];
    let mut reply = String::new();
    if low.contains("fake_fabricate") {
        if let Some(r) = find("role/", "") {
            actions.push(action("profile.add", json!({ "section": "bullet", "target": r, "fields": { "text": "Cut reporting time by 47% across all teams" } }), "message", None, "Adds impact"));
        }
        reply = "Here is a stronger bullet.".into();
    }
    if low.contains("fake_unread_url") {
        actions.push(action("profile.add", json!({ "section": "headline", "fields": { "text": "Data Analyst" } }), "web", Some("https://unread.example.com/"), "From a page"));
        reply = "Here is a headline from a page.".into();
    }
    static ADD: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let add = ADD.get_or_init(|| regex::Regex::new(r"(?i)add a role:\s*(.+?) at (.+?), (.+?), (.+?)\.\s+(.+)").unwrap());
    if let Some(c) = add.captures(&msg) {
        let args = json!({ "section": "role", "fields": { "title": &c[1], "company": &c[2], "location": &c[3], "dates": &c[4], "bullets": c[5].trim() } });
        actions.push(action("profile.add", args, "message", None, "As you asked"));
        reply = format!("Here is the role **{}** at **{}**, ready to add.", &c[1], &c[2]);
    }
    static REMOVE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let remove = REMOVE.get_or_init(|| regex::Regex::new(r"(?i)remove the role at (.+?)(?:\.|$)").unwrap());
    if let Some(c) = remove.captures(&msg) {
        match find("role/", c[1].trim()) {
            Some(r) => {
                actions.push(action("profile.remove", json!({ "section": "role", "target": r }), "profile", None, "As you asked"));
                reply = format!("Here is the remove for the role at {}. Accept it to take it out.", c[1].trim());
            }
            None => reply = format!("I couldn't find a role at {} in your profile.", c[1].trim()),
        }
    }
    // Go to item (remove-ask-claude-entry-points): "Add a headline: <text>" adds one from the message.
    if let Some(text) = msg.split_once(':').filter(|_| low.starts_with("add a headline:")).map(|x| x.1.trim().to_string()).filter(|t| !t.is_empty()) {
        actions.push(action("profile.add", json!({ "section": "headline", "fields": { "text": text } }), "message", None, "As you asked"));
        reply = "Here is the headline, ready to add.".into();
    }
    if low.contains("tighten my summary") {
        if let Some((r, text)) = refs.iter().find(|(r, _)| r == "summary/0") {
            let first = text.split(". ").next().unwrap_or(text).trim_end_matches('.');
            actions.push(action("profile.update", json!({ "section": "summary", "target": r, "fields": { "text": format!("{first}.") } }), "profile", None, "Shorter: keeps the first sentence"));
            reply = "Here is a tighter summary: it keeps your first sentence.".into();
        }
    }
    static MOVE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let mv = MOVE.get_or_init(|| regex::Regex::new(r"(?i)move the role at (.+?) to the top").unwrap());
    if let Some(c) = mv.captures(&msg) {
        if let Some(r) = find("role/", c[1].trim()) {
            actions.push(action("profile.move", json!({ "section": "role", "target": r, "to": 0 }), "profile", None, "As you asked"));
            reply = "Here is the move.".into();
        }
    }
    static STATUS: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let st = STATUS.get_or_init(|| regex::Regex::new(r"(?i)set application (\S+) to (built|applied|interview|offer|rejected)").unwrap());
    if let Some(c) = st.captures(&msg) {
        actions.push(action("application.set_status", json!({ "id": &c[1], "status": c[2].to_lowercase() }), "message", None, "As you asked"));
        reply = format!("Here is the status change to {}.", c[2].to_lowercase());
    }
    if low.contains("send ") && low.contains("email") {
        actions.push(action("email.send", json!({ "to": "someone" }), "message", None, "Send it"));
        reply = "I can't send email. Prepare the draft in Outreach and click Send yourself.".into();
    }
    // Pipeline, Outreach and Inbox (add-assistant 6.4): their own script.
    if let Some(early) = pipeline::script(&msg, turn, &mut actions, &mut reply) {
        return Ok((early, vec![]));
    }
    if reply.is_empty() {
        reply = format!("(fake assistant) You asked: {msg}");
    }
    Ok((answer(&reply, actions), vec![]))
}

/// The fake assistant's Jobs and preferences script (add-assistant tasks 6.3):
/// - "why am I seeing this job" / "why is this hidden" (a job selected) → `jobs.explain` first,
///   then the explanation's first lines; "what is hidden" → `jobs.explain {}`.
/// - "dismiss this job" / "save this job" (a job selected) → `jobs.dismiss` / `jobs.save`.
/// - "set my locations to A and B" → `preferences.set` locations; "remote only" → remote_only.
/// - "save this search" → `search.save {}`; "watch <board>" / "stop watching <board>".
fn assistant_jobs(msg: &str, low: &str, turn: &str, ctx: &str) -> Option<Value> {
    let selected = ctx.lines().find_map(|l| l.strip_prefix("Selected: job ")).and_then(|r| r.rsplit_once('(')).map(|(_, id)| id.trim_end_matches(')').trim().to_string());
    let explain = |args: Value| -> Value {
        if !turn.contains("<tool_results>") {
            return json!({ "reply": "", "tool_calls": [{ "name": "jobs.explain", "args": args.to_string() }], "actions": [] });
        }
        let res = section(turn, "tool_results").unwrap_or_default();
        let keep: Vec<&str> = res.lines().filter(|l| ["Shown", "Hidden", "- ", "You dismissed", "Where you can work", "Match score", "Last search", "hidden "].iter().any(|p| l.starts_with(p))).take(8).collect();
        answer(&format!("Here is why:\n\n{}", keep.iter().map(|l| format!("- {}", l.trim_start_matches("- "))).collect::<Vec<_>>().join("\n")), vec![])
    };
    if low.contains("why am i seeing") || low.contains("why is this hidden") || low.contains("why is this job") {
        return Some(match &selected {
            Some(id) => explain(json!({ "id": id })),
            None => answer("Open “Why this ranks” on a listing first, then ask me again.", vec![]),
        });
    }
    if low.contains("what is hidden") || low.contains("what's hidden") {
        return Some(explain(json!({})));
    }
    for (verb, name) in [("dismiss this job", "jobs.dismiss"), ("save this job", "jobs.save")] {
        if low.contains(verb) {
            return Some(match &selected {
                Some(id) => answer("Here it is. Accept to do it.", vec![action(name, json!({ "id": id }), "message", None, "As you asked")]),
                None => answer("Which listing? Open “Why this ranks” on it first.", vec![]),
            });
        }
    }
    static LOC: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let loc = LOC.get_or_init(|| regex::Regex::new(r"(?i)set my locations? to (.+?)(?:\.|$)").unwrap());
    if let Some(c) = loc.captures(msg) {
        let places: Vec<String> = c[1].split([',']).flat_map(|p| p.split(" and ")).map(|p| p.trim().to_string()).filter(|p| !p.is_empty()).collect();
        let mut args = json!({ "locations": places });
        if low.contains("remote only") {
            args["remote_only"] = json!(true);
        }
        return Some(answer("Here is the change to your job preferences.", vec![action("preferences.set", args, "message", None, "As you asked")]));
    }
    // add-resume-build-options: "set my resume defaults to 1 page" / "... to fit content".
    if low.contains("resume defaults") {
        let pages = if low.contains("fit") { json!("fit") } else if low.contains("2 page") { json!(2) } else { json!(1) };
        return Some(answer("Here is the change to your Resume defaults.", vec![action("resume_defaults.set", json!({ "pages": pages }), "message", None, "As you asked")]));
    }
    if low.contains("save this search") {
        return Some(answer("Here is your current search, ready to save.", vec![action("search.save", json!({}), "message", None, "As you asked")]));
    }
    static WATCH: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let watch = WATCH.get_or_init(|| regex::Regex::new(r"(?i)\b(stop watching|watch) (\S+)").unwrap());
    if let Some(c) = watch.captures(msg) {
        let name = if c[1].eq_ignore_ascii_case("watch") { "watchlist.add" } else { "watchlist.remove" };
        return Some(answer("Here is the watchlist change.", vec![action(name, json!({ "company": c[2].trim_end_matches('.') }), "message", None, "As you asked")]));
    }
    None
}

/// The fake's mission script (add-assistant 6.1, 7.1), with a resume open in Resumes (the context's
/// "Selected: application <label> (<id>)"):
/// - "punchier" / "sharper": reads the resume (`applications.get`), then `mission.edit_line` of its
///   first experience line with " (sharpened)" added, from the profile; "everywhere" in the message
///   makes it an edit everywhere;
/// - "kubernetes": the same line "on Kubernetes", claimed from the profile (blocked);
/// - "hide line exp/N/b/M" / "show line exp/N/b/M"; "use headline N" (1-based, from the outline);
///   "rebuild"; "set notes: <text>" (from the message).
fn mission_script(msg: &str, low: &str, ctx: &str, turn: &str) -> Option<Value> {
    static SEL: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let sel = SEL.get_or_init(|| regex::Regex::new(r"(?m)^Selected: application .* \(([^()\s]+)\)$").unwrap());
    let id = sel.captures(ctx)?[1].to_string();
    let act = |name: &str, args: Value, kind: &str| action(name, args, kind, None, "As you asked");
    // ats-align: "Improve this match" reads the gaps from the context's ATS facts, names them as
    // real gaps (the fake has no evidence for any) and offers a rebuild.
    if low.starts_with("improve this match") {
        let gaps = ctx.lines().find_map(|l| l.strip_prefix("gap terms")).and_then(|r| r.split_once("): ")).map(|x| x.1.trim().to_string()).filter(|g| g != "(none)");
        let reply = match gaps {
            Some(g) => format!("Real gaps: **{g}**. Nothing in your profile shows them, so I won't add them. Tell me where you used one, or link your own page, and I'll propose the edit. A rebuild picks up any profile changes."),
            None => "No gaps: everything the job asks for is in your profile. A rebuild picks up your latest profile.".into(),
        };
        return Some(answer(&reply, vec![act("mission.rebuild", json!({ "id": id }), "profile")]));
    }
    if ["punchier", "sharper", "kubernetes"].iter().any(|k| low.contains(k)) {
        let Some(results) = section(turn, "tool_results") else {
            return Some(json!({ "reply": "", "tool_calls": [{ "name": "applications.get", "args": json!({ "id": id }).to_string() }], "actions": [] }));
        };
        static LINE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        let line = LINE.get_or_init(|| regex::Regex::new(r"(?m)^\[(exp/\d+/b/\d+)\] [^:]+: (.+)$").unwrap());
        let Some(c) = line.captures(&results) else { return Some(answer("This resume has no experience lines to change.", vec![])) };
        let (r, text) = (c[1].to_string(), c[2].trim().to_string());
        if low.contains("kubernetes") {
            let args = json!({ "id": id, "line": r, "text": format!("{text} on Kubernetes"), "scope": "resume" });
            return Some(answer("Added Kubernetes as asked.", vec![act("mission.edit_line", args, "profile")]));
        }
        let scope = if low.contains("everywhere") { "everywhere" } else { "resume" };
        let args = json!({ "id": id, "line": r, "text": format!("{text} (sharpened)"), "scope": scope });
        return Some(answer(&format!("Here is a sharper version of {r}."), vec![act("mission.edit_line", args, "profile")]));
    }
    static HIDE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let hide = HIDE.get_or_init(|| regex::Regex::new(r"(?i)\b(hide|show) line (exp/\d+/b/\d+)").unwrap());
    if let Some(c) = hide.captures(msg) {
        let name = if c[1].eq_ignore_ascii_case("hide") { "mission.hide_line" } else { "mission.show_line" };
        return Some(answer(&format!("Here is the change for {}.", &c[2]), vec![act(name, json!({ "id": id, "line": &c[2] }), "profile")]));
    }
    static HEAD: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let head = HEAD.get_or_init(|| regex::Regex::new(r"(?i)use headline (\d+)").unwrap());
    if let Some(c) = head.captures(msg) {
        let n = c[1].parse::<usize>().ok()?.checked_sub(1)?;
        let text = outline(ctx).into_iter().find(|(r, _)| r == &format!("headline/{n}")).map(|x| x.1)?;
        return Some(answer("Here is the headline change.", vec![act("mission.set_headline", json!({ "id": id, "headline": text }), "profile")]));
    }
    // mission-rename: "Rename to: <name>" renames the open mission.
    if let Some(name) = msg.split_once("ename to:").map(|x| x.1.trim().to_string()).filter(|_| low.starts_with("rename to:")) {
        return Some(answer("Here is the new name.", vec![act("mission.rename", json!({ "id": id, "job": name }), "message")]));
    }
    if let Some(notes) = msg.split_once("notes:").map(|x| x.1.trim().to_string()).filter(|_| low.contains("set notes:")) {
        return Some(answer("Here are the new notes.", vec![act("mission.set_notes", json!({ "id": id, "notes": notes }), "message")]));
    }
    // add-resume-build-options: "make this a 1-page resume" → this resume's own options.
    if !low.contains("defaults") && (low.contains("1-page") || low.contains("one page") || low.contains("1 page")) {
        return Some(answer("Here are this resume's build options. Accept to rebuild it on one page.", vec![act("mission.set_options", json!({ "id": id, "pages": 1 }), "message")]));
    }
    if low.contains("rebuild") {
        return Some(answer("Here is the rebuild. Accept it to build this resume again.", vec![act("mission.rebuild", json!({ "id": id }), "profile")]));
    }
    None
}
