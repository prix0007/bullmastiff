//! The assistant's remaining server actions and its stage actions (assistant-full-coverage C2).
//!
//! Server actions write through the same store calls as the UI's routes, each with a version check
//! on accept, an audit entry and an undo where the app can take the change back:
//! `mission.create` (a build), `document.generate`, `document.regenerate` (generator jobs),
//! `recommender.add`, `contact.add`, `saved_search.pause`/`resume`, `settings.set`,
//! `outreach.update_draft`, `inbox.mark_seen`, `notifications.read_all`.
//!
//! Stage actions (`jobs.search`, `jobs.refilter`, `jobs.load_more`, `jobs.rerank`,
//! `tutorial.start`, `library.copy`, `inbox.check`, `apply.start`, `missions.filter`) are checked and audited here; on
//! accept the card carries `client`, and the HUD runs it through the stage's own code. They have no
//! undo, so Auto-accept never applies them.
//!
//! Addresses: `recommender.add` and `contact.add` take an address only when it is in the user's
//! own messages (a page or a model can't choose who the app writes to), never as guard text.

use super::{internal, one_line, stale, AsResult};
use crate::ai::assistant::{Card, GuardItem, RawAction, Source, Sources};
use crate::outreach::{EmailStatus, NewContact};
use crate::server::{lock, AppState};
use crate::store::audit::AuditKind;
use crate::tracker::valid_id;
use serde_json::{json, Value};

type Prepared = Result<(Card, Vec<GuardItem>, More), String>;

/// A prepared server or stage action.
#[derive(Clone, Debug)]
pub(super) enum More {
    /// `run`: the run request as JSON (`server::RunReq`); `job`: its name; the source the JD came
    /// from: `Listing` (stored), `Url` (must be in the user's messages), `Pasted` (likewise).
    MissionCreate { run: Value, job: String, from: JdFrom },
    DocGenerate { kind: crate::generate::document::DocKind, app_id: String, job: String, questions: Vec<String> },
    DocRegenerate { id: String, version: u64, title: String },
    RecommenderAdd { name: String, email: String, title: String, org: String, relationship: String, known_since: String, notes: String },
    ContactAdd { app_id: String, name: String, email: String, role: String },
    SavedSearch { id: i64, enable: bool, updated_ms: u64 },
    Settings(Box<SettingsChange>),
    UpdateDraft { id: String, before: (String, String), after: (String, String) },
    MarkSeen { id: String },
    ReadAll,
    /// A stage action: what the HUD runs (`client`) and the audit line.
    Stage { client: Value, audit: &'static str },
}

#[derive(Clone, Debug)]
pub(super) enum JdFrom {
    Listing,
    Url(String),
    Pasted(String),
}

/// `settings.set`: each changed setting with its value before and after.
#[derive(Clone, Debug, Default)]
pub(super) struct SettingsChange {
    rerank: Option<(bool, bool)>,
    use_learned: Option<(bool, bool)>,
    follow_up_days: Option<(u64, u64)>,
    /// (id, name, on before, on after, the user's own switch before: None = it followed the default).
    portal: Option<(String, String, bool, bool, Option<bool>)>,
}

/// What an accept did, for undo and the card.
#[derive(Clone, Debug)]
pub(super) enum MoreApplied {
    /// Nothing to undo (a build, a generation, marking read, a stage action).
    None { done: Option<String> },
    Recommender { id: String },
    Contact { id: String },
    SavedSearch,
    /// A rerank change: the stored preferences before and after it (read and written in one
    /// transaction at accept time, review round 1).
    Settings { prefs: Option<(Option<Value>, Value)> },
    Draft,
}

impl MoreApplied {
    pub(super) fn can_undo(&self) -> bool {
        !matches!(self, MoreApplied::None { .. })
    }
}

pub(super) fn handles(name: &str) -> bool {
    matches!(
        name,
        "mission.create"
            | "document.generate"
            | "document.regenerate"
            | "recommender.add"
            | "contact.add"
            | "saved_search.pause"
            | "saved_search.resume"
            | "settings.set"
            | "outreach.update_draft"
            | "inbox.mark_seen"
            | "notifications.read_all"
            | "jobs.search"
            | "jobs.refilter"
            | "jobs.load_more"
            | "jobs.rerank"
            | "tutorial.start"
            | "library.copy"
            | "inbox.check"
            | "apply.start"
            | "missions.filter"
    )
}

/// Accepts that can't be undone: Auto-accept leaves them (AA3 `no_undo`).
pub(super) fn no_undo(name: &str) -> bool {
    matches!(name, "mission.create" | "document.generate" | "document.regenerate" | "inbox.mark_seen" | "notifications.read_all")
        || crate::ai::assistant::action_def(name).is_some_and(|a| a.kind == crate::ai::assistant::ActionKind::Stage)
}

// ------------------------------------------------------------------ arguments

/// Only these argument keys: an unknown one drops the proposal.
fn only_keys(args: &Value, keys: &[&str]) -> Result<(), String> {
    match args.as_object().and_then(|o| o.keys().find(|k| !keys.contains(&k.as_str()))) {
        Some(k) => Err(format!("{:?} is not something the assistant can set here", k.chars().take(20).collect::<String>())),
        None => Ok(()),
    }
}

/// A one-line text argument: trimmed, 1 to `max` characters (or empty when not `required`).
fn line(args: &Value, key: &str, max: usize, required: bool) -> Result<String, String> {
    let t = match args.get(key).filter(|v| !v.is_null()) {
        None => String::new(),
        Some(v) => v.as_str().ok_or(format!("{key} must be text"))?.trim().to_string(),
    };
    if (required && t.is_empty()) || t.chars().count() > max || t.chars().any(char::is_control) {
        return Err(format!("{key} must be {} to {max} characters on one line", if required { 1 } else { 0 }));
    }
    Ok(t)
}

fn text(args: &Value, key: &str, max: usize) -> Result<String, String> {
    let t = args[key].as_str().map(str::trim).unwrap_or_default();
    if t.is_empty() || t.chars().count() > max || t.chars().any(|c| c.is_control() && c != '\n' && c != '\t') {
        return Err(format!("{key} must be 1 to {max} characters"));
    }
    Ok(t.to_string())
}

fn id_arg(args: &Value, key: &str) -> Result<String, String> {
    args[key].as_str().filter(|i| valid_id(i)).map(str::to_string).ok_or_else(|| format!("give the {key}"))
}

fn num_id(args: &Value) -> Result<i64, String> {
    match &args["id"] {
        Value::Number(n) => n.as_i64().filter(|x| *x > 0),
        Value::String(s) => s.parse::<i64>().ok().filter(|x| *x > 0),
        _ => None,
    }
    .ok_or_else(|| "give the saved search's id (a number)".into())
}

/// An address argument: a literal address, or `[email-N]` (the N-th address of this turn).
fn address(args: &Value, contacts: &[(&'static str, String)]) -> Result<String, String> {
    let raw = args["email"].as_str().map(str::trim).unwrap_or_default();
    let tok = regex::Regex::new(r"^\[email-(\d{1,3})\]$").unwrap();
    let addr = match tok.captures(raw) {
        Some(c) => {
            let n: usize = c[1].parse().map_err(|_| "unknown address token".to_string())?;
            contacts.iter().filter(|(k, _)| *k == crate::ai::improve::EMAIL_MASK).nth(n.saturating_sub(1)).map(|(_, v)| v.clone()).ok_or("unknown address token")?
        }
        None => raw.to_string(),
    };
    let a = addr.trim().to_ascii_lowercase();
    if a.len() < 3 || a.len() > 254 || !a.contains('@') || a.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("give the email address the user wrote".into());
    }
    Ok(a)
}

fn norm(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

// ------------------------------------------------------------------ prepare

pub(super) fn prepare(st: &AppState, raw: &RawAction, contacts: &[(&'static str, String)]) -> Prepared {
    let a = &raw.args;
    match raw.name.as_str() {
        "mission.create" => prepare_mission(st, a),
        "document.generate" => prepare_generate(st, a),
        "document.regenerate" => prepare_regenerate(st, a),
        "recommender.add" => prepare_recommender(a, contacts),
        "contact.add" => prepare_contact(st, a, contacts),
        "saved_search.pause" | "saved_search.resume" => prepare_saved(st, a, raw.name == "saved_search.resume"),
        "settings.set" => prepare_settings(st, a),
        "outreach.update_draft" => prepare_update_draft(st, a),
        "inbox.mark_seen" => prepare_seen(st, a),
        "notifications.read_all" => prepare_read_all(st, a),
        _ => prepare_stage(st, raw),
    }
}

fn card(title: String, summary: &str, before: Option<String>, after: Option<String>) -> Card {
    Card { title, summary: summary.into(), before, after, destructive: false }
}

fn prepare_mission(st: &AppState, a: &Value) -> Prepared {
    only_keys(a, &["job_id", "url", "jd", "job"])?;
    if let Some(jid) = a.get("job_id").filter(|v| !v.is_null()) {
        let jid = jid.as_str().filter(|s| s.len() <= 200 && !s.chars().any(char::is_control)).ok_or("give the listing's id")?.to_string();
        let j = st.store().with(|s| s.jobs().get(&jid)).map_err(|e| format!("{e:#}"))?.ok_or("there's no such listing")?;
        if j.description.trim().len() < 40 {
            return Err("that listing has no job description to build from; open it and paste the description".into());
        }
        let job = one_line(&format!("{} {}", j.company, j.title), 120);
        let run = json!({ "jd": j.description, "job": job, "source_url": j.url, "source_title": j.title, "source_company": j.company });
        let c = card(format!("Make a resume for {job}"), "Builds a new tailored resume from this listing. It shows in Resumes and Activity; a build has no undo.", None, Some(format!("{} at {}\n{}", one_line(&j.title, 120), one_line(&j.company, 80), j.url)));
        return Ok((c, vec![], More::MissionCreate { run, job, from: JdFrom::Listing }));
    }
    if let Some(u) = a.get("url").filter(|v| !v.is_null()) {
        let url = u.as_str().map(str::trim).filter(|s| s.len() <= 2000 && (s.starts_with("https://") || s.starts_with("http://"))).ok_or("give an http(s) link")?.to_string();
        let job = line(a, "job", 120, false)?;
        let mut run = json!({ "url": url });
        if !job.is_empty() {
            run["job"] = json!(job);
        }
        let name = if job.is_empty() { crate::ai::web::host_of(&url).unwrap_or_else(|| "this link".into()) } else { job.clone() };
        let c = card(format!("Make a resume for {name}"), "Reads the job from this link and builds a new tailored resume. It shows in Resumes and Activity; a build has no undo.", None, Some(url.clone()));
        return Ok((c, vec![], More::MissionCreate { run, job: name, from: JdFrom::Url(url) }));
    }
    let jd = text(a, "jd", 20_000)?;
    let job = line(a, "job", 120, true)?;
    let c = card(format!("Make a resume for {job}"), "Builds a new tailored resume from the job description you pasted. It shows in Resumes and Activity; a build has no undo.", None, Some(jd.chars().take(600).collect::<String>() + if jd.chars().count() > 600 { "…" } else { "" }));
    let run = json!({ "jd": jd, "job": job });
    // The job's name may only use names from the user's words.
    let items = vec![GuardItem::field("job", &job)];
    Ok((c, items, More::MissionCreate { run, job, from: JdFrom::Pasted(jd) }))
}

fn prepare_generate(st: &AppState, a: &Value) -> Prepared {
    use crate::generate::document::DocKind;
    only_keys(a, &["kind", "app_id", "questions"])?;
    if st.generate().is_none() {
        return Err("the generators are not on in this app".into());
    }
    let kind = DocKind::from_slug(a["kind"].as_str().unwrap_or_default()).ok_or("kind is cover_letter, answers or interview_prep")?;
    let app_id = id_arg(a, "app_id")?;
    let app = st.application(&app_id).ok_or("there's no such application")?;
    let questions: Vec<String> = match a.get("questions").filter(|v| !v.is_null()) {
        None => vec![],
        Some(v) => v.as_array().ok_or("questions is a list")?.iter().map(|q| q.as_str().map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && s.chars().count() <= 500)).collect::<Option<Vec<_>>>().ok_or("each question is 1 to 500 characters")?,
    };
    if kind == DocKind::Answers && questions.is_empty() {
        return Err("give the questions to answer".into());
    }
    if questions.len() > 10 {
        return Err("at most 10 questions".into());
    }
    let what = kind.label();
    let c = card(
        format!("Write {} for {}", if kind == DocKind::Answers { "application answers".to_string() } else { format!("a {}", what.to_lowercase()) }, one_line(&app.job, 80)),
        "Writes a draft from your profile and this job (Resumes → Documents). You review and approve it there; nothing is sent.",
        None,
        (!questions.is_empty()).then(|| questions.join("\n")),
    );
    // The user's questions are theirs: they must be in the messages.
    let items = if questions.is_empty() { vec![] } else { vec![GuardItem::new("", &questions.join("\n"), None)] };
    Ok((c, items, More::DocGenerate { kind, app_id, job: app.job, questions }))
}

fn prepare_regenerate(st: &AppState, a: &Value) -> Prepared {
    only_keys(a, &["id"])?;
    let id = id_arg(a, "id")?;
    let d = crate::generate_api::document(st, &id).ok_or("there's no such document")?;
    let title = format!("{} for {}", d.kind.label(), one_line(&d.job, 80));
    let approved = d.status == crate::generate::document::DocStatus::Approved;
    let replaces = approved || d.edited_ms.is_some();
    let c = Card {
        title: format!("Regenerate the {title}"),
        summary: if replaces {
            format!("Writes it again from its inputs: the {} text is replaced by a new draft. No undo.", if approved { "approved" } else { "hand-edited" })
        } else {
            "Writes it again from its inputs as a new draft. No undo.".into()
        },
        before: Some(d.body.chars().take(400).collect()),
        after: None,
        destructive: replaces,
    };
    Ok((c, vec![], More::DocRegenerate { id, version: d.updated_ms, title }))
}

fn prepare_recommender(a: &Value, contacts: &[(&'static str, String)]) -> Prepared {
    only_keys(a, &["name", "email", "title", "org", "relationship", "known_since", "notes"])?;
    let name = line(a, "name", 120, true)?;
    let email = address(a, contacts)?;
    let title = line(a, "title", 120, true)?;
    let org = line(a, "org", 120, true)?;
    let relationship = line(a, "relationship", 200, true)?;
    let known = line(a, "known_since", 60, false)?;
    let known_since = if known.is_empty() { "Not given".to_string() } else { known };
    let notes = a["notes"].as_str().map(str::trim).unwrap_or_default().chars().take(3000).collect::<String>();
    if [&name, &title, &org, &relationship].iter().any(|s| s.contains('@')) {
        return Err("an address goes in email only".into());
    }
    let c = card(
        format!("Add recommender: {name}"),
        "Adds them in Letters. You pick their evidence and draft a letter there; nothing is sent.",
        None,
        Some(format!("{name} · {title} at {org}\n{relationship}{}", if known_since == "Not given" { String::new() } else { format!(" · since {known_since}") })),
    );
    let mut items = vec![GuardItem::field("name", &name), GuardItem::field("title", &title), GuardItem::field("org", &org), GuardItem::field("relationship", &relationship)];
    if !notes.is_empty() {
        items.push(GuardItem::new("", &notes, None));
    }
    Ok((c, items, More::RecommenderAdd { name, email, title, org, relationship, known_since, notes }))
}

fn prepare_contact(st: &AppState, a: &Value, contacts: &[(&'static str, String)]) -> Prepared {
    only_keys(a, &["app_id", "name", "email", "role"])?;
    let app_id = id_arg(a, "app_id")?;
    let app = st.application(&app_id).ok_or("there's no such application")?;
    let name = line(a, "name", 120, true)?;
    let email = address(a, contacts)?;
    let role = line(a, "role", 120, false)?;
    if name.contains('@') || role.contains('@') {
        return Err("an address goes in email only".into());
    }
    let o = crate::outreach_api::os(st).map_err(|_| "Outreach is not enabled".to_string())?;
    if lock(&o.store).contacts().iter().any(|c| c.app_id == app_id && c.email.eq_ignore_ascii_case(&email)) {
        return Err("that address is already a contact of this application".into());
    }
    let c = card(
        format!("Add contact: {name}"),
        &format!("Adds them in Outreach for {}. Drafting and sending stay yours.", one_line(&app.job, 80)),
        None,
        Some([name.as_str(), role.as_str()].iter().filter(|s| !s.is_empty()).copied().collect::<Vec<_>>().join(" · ")),
    );
    let mut items = vec![GuardItem::field("name", &name)];
    if !role.is_empty() {
        items.push(GuardItem::field("role", &role));
    }
    Ok((c, items, More::ContactAdd { app_id, name, email, role }))
}

fn prepare_saved(st: &AppState, a: &Value, enable: bool) -> Prepared {
    only_keys(a, &["id"])?;
    let id = num_id(a)?;
    let s = st.store().with(|db| db.scheduler().get(id)).map_err(|e| format!("{e:#}"))?.ok_or("there's no such saved search")?;
    if s.enabled == enable {
        return Err(if enable { "that saved search runs on its own already".into() } else { "that saved search is paused already".into() });
    }
    let q = one_line(&s.query.q, 120);
    let c = card(
        format!("{} saved search: {q}", if enable { "Resume" } else { "Pause" }),
        if enable { "It runs on its own again and notifies you of new matches." } else { "It stops running on its own; it stays saved and you can run it any time." },
        Some(format!("Runs on its own: {}", if s.enabled { "on" } else { "off" })),
        Some(format!("Runs on its own: {}", if enable { "on" } else { "off" })),
    );
    Ok((c, vec![], More::SavedSearch { id, enable, updated_ms: s.updated_ms }))
}

fn current_settings(st: &AppState) -> Result<(bool, bool, u64), String> {
    let (prefs, _) = crate::preferences_api::current(st).map_err(|e| format!("{e:#}"))?;
    let learned = st.store().with(crate::learning::model::use_learned).map_err(|e| format!("{e:#}"))?;
    let days = crate::outreach_api::os(st).map(|o| lock(&o.settings).follow_up_days).unwrap_or(0);
    Ok((prefs.rerank.enabled, learned, days))
}

fn portal_on(st: &AppState, id: &str) -> Result<bool, String> {
    let (prefs, _) = crate::preferences_api::current(st).map_err(|e| format!("{e:#}"))?;
    let profile = st.jobsearch().map(|j| j.profile_text()).unwrap_or_default();
    let o = st.store().with(crate::portals::overrides).map_err(|e| format!("{e:#}"))?;
    Ok(crate::portals::enabled_ids(&o, &prefs, &profile).contains(id))
}

fn prepare_settings(st: &AppState, a: &Value) -> Prepared {
    only_keys(a, &["rerank", "use_learned", "follow_up_days", "portal"])?;
    let (rerank, learned, days) = current_settings(st)?;
    let mut ch = SettingsChange::default();
    let (mut before, mut after) = (vec![], vec![]);
    let onoff = |b: bool| if b { "on" } else { "off" };
    if let Some(v) = a.get("rerank").filter(|v| !v.is_null()) {
        let on = v.as_bool().ok_or("rerank is true or false")?;
        if on != rerank {
            ch.rerank = Some((rerank, on));
            before.push(format!("Claude ranking: {}", onoff(rerank)));
            after.push(format!("Claude ranking: {}", onoff(on)));
        }
    }
    if let Some(v) = a.get("use_learned").filter(|v| !v.is_null()) {
        let on = v.as_bool().ok_or("use_learned is true or false")?;
        if on != learned {
            ch.use_learned = Some((learned, on));
            before.push(format!("Learned ranking: {}", onoff(learned)));
            after.push(format!("Learned ranking: {}", onoff(on)));
        }
    }
    if let Some(v) = a.get("follow_up_days").filter(|v| !v.is_null()) {
        let d = v.as_u64().filter(|d| *d <= 30).ok_or("follow_up_days is 0 to 30")?;
        if crate::outreach_api::os(st).is_err() {
            return Err("Outreach is not enabled".into());
        }
        if d != days {
            ch.follow_up_days = Some((days, d));
            let n = |d: u64| format!("{d} day{}", if d == 1 { "" } else { "s" });
            before.push(format!("Follow-up after {}", n(days)));
            after.push(format!("Follow-up after {}", n(d)));
        }
    }
    if let Some(p) = a.get("portal").filter(|v| !v.is_null()) {
        let pid = p["id"].as_str().filter(|s| s.len() <= 80).ok_or("portal is {id, enabled}")?;
        let on = p["enabled"].as_bool().ok_or("portal is {id, enabled}")?;
        let portal = crate::portals::portal(pid).ok_or("there's no such job portal")?;
        let was = portal_on(st, pid)?;
        if was != on {
            let own = st.store().with(crate::portals::overrides).map_err(|e| format!("{e:#}"))?.get(pid).copied();
            ch.portal = Some((pid.to_string(), portal.name.to_string(), was, on, own));
            before.push(format!("{}: {}", portal.name, onoff(was)));
            after.push(format!("{}: {}", portal.name, onoff(on)));
        }
    }
    if before.is_empty() {
        return Err("nothing about those settings changes".into());
    }
    let c = card("Change settings".into(), "Each setting goes back with Undo. Passwords, accounts and the email limit stay yours to change.", Some(before.join("\n")), Some(after.join("\n")));
    Ok((c, vec![], More::Settings(Box::new(ch))))
}

fn prepare_update_draft(st: &AppState, a: &Value) -> Prepared {
    only_keys(a, &["id", "subject", "body"])?;
    let id = id_arg(a, "id")?;
    let o = crate::outreach_api::os(st).map_err(|_| "Outreach is not enabled".to_string())?;
    let (e, contact) = {
        let store = lock(&o.store);
        let e = store.email(&id).cloned().ok_or("there's no such email")?;
        let c = store.contact(&e.contact_id).cloned().ok_or("that email's contact is gone")?;
        (e, c)
    };
    if e.status == EmailStatus::Sent {
        return Err("that email was sent; a sent email can't be edited".into());
    }
    let subject = match a.get("subject").filter(|v| !v.is_null()) {
        Some(_) => line(a, "subject", super::pipeline::SUBJECT_CHARS, true)?,
        None => e.subject.clone(),
    };
    let body = text(a, "body", super::pipeline::BODY_CHARS)?;
    if subject == e.subject && body == e.body.trim() {
        return Err("the draft already says that".into());
    }
    let job = st.application(&e.app_id).map(|x| format!("{}\n{}", x.job, x.report.source.as_ref().and_then(|s| s.company.clone()).unwrap_or_default())).unwrap_or_default();
    let c = Card {
        title: format!("Rewrite the draft to {}", one_line(&contact.name, 80)),
        summary: "Changes the draft in Outreach. It stays a draft: you review it and click Send yourself.".into(),
        before: Some(format!("Subject: {}\n\n{}", e.subject, e.body)),
        after: Some(format!("Subject: {subject}\n\n{body}")),
        destructive: false,
    };
    // The draft's own text, the contact and the job may supply names and numbers.
    let items = vec![GuardItem::new(&format!("{}\n{}\n{}\n{}\n{}", e.subject, e.body, contact.name, contact.role, job), &format!("{subject}\n{body}"), None)];
    Ok((c, items, More::UpdateDraft { id, before: (e.subject, e.body), after: (subject, body) }))
}

fn prepare_seen(st: &AppState, a: &Value) -> Prepared {
    only_keys(a, &["id"])?;
    let id = id_arg(a, "id")?;
    let o = crate::outreach_api::os(st).map_err(|_| "Outreach is not enabled".to_string())?;
    let (seen, who) = {
        let store = lock(&o.store);
        let r = store.replies().into_iter().find(|r| r.id == id).cloned().ok_or("there's no such reply")?;
        let who = store.contact(&r.contact_id).map(|c| c.name.clone()).unwrap_or_else(|| "a contact".into());
        (r.seen, who)
    };
    if seen {
        return Err("that reply is read already".into());
    }
    Ok((card(format!("Mark the reply from {} as read", one_line(&who, 80)), "It stops showing as New in Inbox.", None, None), vec![], More::MarkSeen { id }))
}

fn prepare_read_all(st: &AppState, a: &Value) -> Prepared {
    only_keys(a, &[])?;
    let n = st.store().with(|db| db.scheduler().unread_count()).map_err(|e| format!("{e:#}"))?;
    Ok((card("Mark all notifications as read".into(), &format!("{n} unread now. The bell's count goes to 0; the notifications stay."), None, None), vec![], More::ReadAll))
}

fn prepare_stage(st: &AppState, raw: &RawAction) -> Prepared {
    let a = &raw.args;
    let stage = |title: String, summary: &str, after: Option<String>, client: Value, audit: &'static str, items: Vec<GuardItem>| -> Prepared { Ok((card(title, summary, None, after), items, More::Stage { client, audit })) };
    match raw.name.as_str() {
        "jobs.search" => {
            only_keys(a, &["q", "location", "remote_only"])?;
            let q = line(a, "q", 200, true)?;
            let location = line(a, "location", 120, false)?;
            let remote = a["remote_only"].as_bool().unwrap_or(false);
            let mut title = format!("Search Jobs: {q}");
            if !location.is_empty() {
                title += &format!(" in {location}");
            }
            if remote {
                title += ", remote only";
            }
            let mut items = vec![GuardItem::field("q", &q)];
            if !location.is_empty() {
                items.push(GuardItem::field("location", &location));
            }
            let client = json!({ "kind": "jobs_run", "op": "search", "q": q, "location": if location.is_empty() { Value::Null } else { json!(location) }, "remote_only": remote });
            stage(title, "Jobs opens and runs this search, as its Search button does.", None, client, "Assistant: searched Jobs", items)
        }
        "jobs.refilter" | "jobs.load_more" | "jobs.rerank" => {
            only_keys(a, &[])?;
            let (op, title, summary, audit) = match raw.name.as_str() {
                "jobs.refilter" => ("refilter", "Apply your filters to the results again", "Jobs applies your saved preferences and filters to the results on screen.", "Assistant: re-filtered Jobs"),
                "jobs.load_more" => ("more", "Load more results", "Jobs loads the next page of the search on screen.", "Assistant: loaded more Jobs results"),
                _ => ("rerank", "Rank the results with Claude", "Jobs asks Claude to rank the results on screen (it counts against Claude ranking's daily limit).", "Assistant: ranked Jobs with Claude"),
            };
            stage(title.into(), summary, None, json!({ "kind": "jobs_run", "op": op }), audit, vec![])
        }
        "tutorial.start" => {
            only_keys(a, &["id"])?;
            let id = a["id"].as_str().unwrap_or_default();
            let title = crate::ai::assistant::catalogue::tutorial(id).ok_or_else(|| format!("there's no tutorial {:?}", id.chars().take(40).collect::<String>()))?;
            stage(format!("Start the tutorial: {title}"), "It runs on demo data in a sandbox: nothing of yours changes.", None, json!({ "kind": "tutorial", "id": id }), "Assistant: started a tutorial", vec![])
        }
        "library.copy" => {
            use crate::store::library::LibraryKind;
            only_keys(a, &["kind", "id"])?;
            let id = id_arg(a, "id")?;
            let k = a["kind"].as_str().unwrap_or_default();
            let kinds: Vec<LibraryKind> = match k {
                "email" | "outreach_email" => vec![LibraryKind::OutreachEmail],
                "letter" | "recommendation_letter" => vec![LibraryKind::RecommendationLetter],
                "document" => vec![LibraryKind::CoverLetter, LibraryKind::Answers, LibraryKind::InterviewPrep],
                other => vec![LibraryKind::from_str(other).ok_or("kind is document, letter or email")?],
            };
            let doc = kinds.into_iter().find_map(|kind| st.store().with(|s| s.library().get(kind, &id)).ok().flatten()).ok_or("there's no such item in Documents")?;
            let text = match &doc.subject {
                Some(s) => format!("Subject: {s}\n\n{}", doc.text),
                None => doc.text.clone(),
            };
            let title = format!("Copy: {}", one_line(&doc.item.title, 100));
            let preview: String = text.chars().take(600).collect();
            stage(title, "The text goes to your clipboard, as Copy in Resumes → Documents does.", Some(preview), json!({ "kind": "copy", "text": text, "label": doc.item.kind.label() }), "Assistant: copied a document", vec![])
        }
        "inbox.check" => {
            only_keys(a, &[])?;
            let o = crate::outreach_api::os(st).map_err(|_| "Outreach is not enabled".to_string())?;
            if !lock(&o.settings).has_secret {
                return Err("Gmail isn't connected; connect it in Settings → Connections first".into());
            }
            stage("Check for new mail".into(), "Inbox checks your Gmail for replies from your contacts now.", None, json!({ "kind": "inbox_check" }), "Assistant: checked the inbox", vec![])
        }
        "missions.filter" => {
            only_keys(a, &["status", "q", "sort", "days"])?;
            let (status, q, sort, days) = missions_filter_args(a)?;
            let labels: Vec<String> = status.iter().map(|s| capitalized(s.as_str())).collect();
            let mut parts = vec![if labels.is_empty() { "every stage but Archived".to_string() } else { labels.join(", ") }];
            if !q.is_empty() {
                parts.push(format!("“{q}”"));
            }
            if let Some(d) = days {
                parts.push(format!("past {d} day{}", if d == 1 { "" } else { "s" }));
            }
            match sort {
                "oldest" => parts.push("oldest first".into()),
                "match" => parts.push("best match first".into()),
                "company" => parts.push("company A–Z".into()),
                _ => {}
            }
            let client = json!({ "kind": "missions_filter", "status": status.iter().map(|s| s.as_str()).collect::<Vec<_>>(), "q": q, "sort": sort, "days": days });
            stage(format!("Show missions: {}", parts.join(" · ")), "Resumes → Missions shows only these missions. Nothing changes; Clear filters brings every mission back.", None, client, "Assistant: filtered Missions", vec![])
        }
        "apply.start" => {
            only_keys(a, &["id"])?;
            let id = id_arg(a, "id")?;
            let app = st.application(&id).ok_or("there's no such application")?;
            if st.apply().is_none() {
                return Err("Auto-apply isn't on in this app".into());
            }
            stage(
                format!("Start auto-apply for {}", one_line(&app.job, 80)),
                "The auto-apply browser opens the application form and fills it from your profile. Nothing is submitted: you review the form, and a CAPTCHA is always yours.",
                None,
                json!({ "kind": "apply_start", "id": id }),
                "Assistant: started auto-apply (nothing submitted)",
                vec![],
            )
        }
        _ => Err("not something the assistant can do".into()),
    }
}

/// `missions.filter`'s arguments: known stages (deduplicated, in the tracker's order), a one-line
/// query, a known sort, and a window of 1-365 days.
type MissionsFilterArgs = (Vec<crate::tracker::Status>, String, &'static str, Option<u64>);

fn missions_filter_args(a: &Value) -> Result<MissionsFilterArgs, String> {
    use crate::tracker::Status;
    let mut want = Vec::new();
    match a.get("status").filter(|v| !v.is_null()) {
        None => {}
        Some(Value::Array(xs)) => {
            for x in xs {
                let s = x.as_str().ok_or("status is a list of stages")?;
                want.push(s.parse::<Status>().map_err(|_| format!("there's no stage {:?}", s.chars().take(20).collect::<String>()))?);
            }
        }
        Some(_) => return Err("status is a list of stages".into()),
    }
    let status: Vec<Status> = Status::ALL.into_iter().filter(|s| want.contains(s)).collect();
    let q = line(a, "q", 100, false)?;
    let sort = match a.get("sort").and_then(Value::as_str).unwrap_or("newest") {
        "newest" => "newest",
        "oldest" => "oldest",
        "match" => "match",
        "company" => "company",
        other => return Err(format!("there's no sort {:?}", other.chars().take(20).collect::<String>())),
    };
    let days = match a.get("days").filter(|v| !v.is_null()) {
        None => None,
        Some(v) => match v.as_u64() {
            Some(0) => None,
            Some(d @ 1..=365) => Some(d),
            _ => return Err("days is a whole number from 1 to 365".into()),
        },
    };
    Ok((status, q, sort, days))
}

fn capitalized(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
}

// ------------------------------------------------------------------ guard

/// The checks only this module knows (after the shared guard): addresses and pasted JDs must be
/// the user's own words; a link must be one the user wrote.
pub(super) fn guard(m: &More, source: &Source, sources: &Sources) -> Option<String> {
    let _ = source;
    // Exactly an address or a link the user wrote (review round 1): never a part of one.
    let addresses = || {
        let re = regex::Regex::new(r"[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+").unwrap();
        re.find_iter(&sources.messages).map(|x| x.as_str().trim_end_matches('.').to_ascii_lowercase()).collect::<Vec<_>>()
    };
    let link = |u: &str| u.trim().trim_end_matches('/').to_ascii_lowercase();
    match m {
        More::RecommenderAdd { email, .. } | More::ContactAdd { email, .. } if !addresses().contains(&email.to_ascii_lowercase()) => Some("its address isn't one you wrote; type it yourself".into()),
        More::MissionCreate { from: JdFrom::Url(u), .. } if !crate::ai::web::urls_in(&sources.messages).iter().any(|x| link(x) == link(u)) => Some("that link isn't one you pasted; paste it yourself".into()),
        More::MissionCreate { from: JdFrom::Pasted(jd), .. } if !norm(&sources.messages).contains(&norm(jd)) => Some("that job description isn't text you pasted; paste it yourself".into()),
        _ => None,
    }
}

// ------------------------------------------------------------------ apply, undo

fn audit(st: &AppState, summary: &str, target: Option<&str>) {
    crate::privacy_api::audit_after(st, AuditKind::ProfileEdit, summary, target);
}

/// Refuse the whole accept before anything is written when a target is gone.
pub(super) fn precheck(st: &AppState, m: &More) -> Result<(), String> {
    match m {
        More::ContactAdd { app_id, .. } | More::DocGenerate { app_id, .. } if st.application(app_id).is_none() => Err("That application is gone. Nothing was changed.".into()),
        _ => Ok(()),
    }
}

pub(super) fn apply(st: &AppState, m: &More, runs: &mut Vec<String>) -> AsResult<MoreApplied> {
    match m {
        More::MissionCreate { run, job, .. } => {
            let req: crate::server::RunReq = serde_json::from_value(run.clone()).map_err(internal)?;
            let id = crate::server::enqueue_run(st, req).map_err(|e| stale(e.1))?;
            runs.push(id);
            audit(st, &format!("Assistant: started a resume for {}", one_line(job, 80)), None);
            Ok(MoreApplied::None { done: Some("Building: it shows in Resumes and Activity.".into()) })
        }
        More::DocGenerate { kind, app_id, job, questions } => {
            crate::generate_api::start_job(st, *kind, app_id, questions.clone()).map_err(stale)?;
            audit(st, &format!("Assistant: started a {} for {}", kind.label().to_lowercase(), one_line(job, 80)), Some(app_id));
            Ok(MoreApplied::None { done: Some(format!("Writing the {}: it shows in Resumes → Documents when it is ready.", kind.label().to_lowercase())) })
        }
        More::DocRegenerate { id, version, title } => {
            crate::generate_api::regenerate_job(st, id, *version).map_err(stale)?;
            audit(st, "Assistant: regenerated a document", Some(id));
            Ok(MoreApplied::None { done: Some(format!("Writing the {title} again: Resumes → Documents shows it when it is ready.")) })
        }
        More::RecommenderAdd { name, email, title, org, relationship, known_since, notes } => {
            let o = crate::outreach_api::os(st).map_err(|e| internal(e.1))?;
            let p = o.cfg.paths.load().map_err(internal)?.0;
            let r = lock(&o.lor)
                .add_recommender(
                    crate::lor::NewRecommender { name: name.clone(), title: title.clone(), org: org.clone(), email: email.clone(), relationship: relationship.clone(), known_since: known_since.clone(), notes: notes.clone(), evidence: vec![] },
                    &p,
                )
                .map_err(|e| stale(e.to_string()))?;
            audit(st, "Assistant: added a recommender", Some(&r.id));
            Ok(MoreApplied::Recommender { id: r.id })
        }
        More::ContactAdd { app_id, name, email, role } => {
            let o = crate::outreach_api::os(st).map_err(|e| internal(e.1))?;
            let c = lock(&o.store).add_contact(app_id, NewContact { name: name.clone(), email: email.clone(), role: role.clone() }).map_err(|e| stale(e.to_string()))?;
            audit(st, "Assistant: added a contact", Some(&c.id));
            Ok(MoreApplied::Contact { id: c.id })
        }
        More::SavedSearch { id, enable, updated_ms, .. } => {
            set_saved(st, *id, *enable, Some(*updated_ms))?;
            audit(st, if *enable { "Assistant: resumed a saved search" } else { "Assistant: paused a saved search" }, Some(&id.to_string()));
            Ok(MoreApplied::SavedSearch)
        }
        More::Settings(ch) => {
            let prefs = apply_settings(st, ch, false)?;
            audit(st, "Assistant: changed settings", None);
            Ok(MoreApplied::Settings { prefs })
        }
        More::UpdateDraft { id, before, after, .. } => {
            swap_draft(st, id, before, after)?;
            audit(st, "Assistant: rewrote a draft (not sent)", Some(id));
            Ok(MoreApplied::Draft)
        }
        More::MarkSeen { id } => {
            let o = crate::outreach_api::os(st).map_err(|e| internal(e.1))?;
            lock(&o.store).mark_seen(id).map_err(internal)?;
            audit(st, "Assistant: marked a reply read", Some(id));
            Ok(MoreApplied::None { done: None })
        }
        More::ReadAll => {
            let now = crate::tracker::now_ms();
            st.store().with(|db| db.scheduler().mark_all_read(now)).map_err(internal)?;
            audit(st, "Assistant: marked the notifications read", None);
            Ok(MoreApplied::None { done: None })
        }
        More::Stage { audit: line, .. } => {
            audit(st, line, None);
            Ok(MoreApplied::None { done: None })
        }
    }
}

pub(super) fn undo(st: &AppState, m: &More, a: &MoreApplied) -> AsResult<()> {
    match (m, a) {
        (More::RecommenderAdd { name, email, .. }, MoreApplied::Recommender { id }) => {
            let o = crate::outreach_api::os(st).map_err(|e| internal(e.1))?;
            lock(&o.lor).take_back_recommender(id, name, email).map_err(|e| stale(format!("Not undone: {e}. Change it in Letters.")))?;
            audit(st, "Assistant: undid adding a recommender", Some(id));
        }
        (More::ContactAdd { name, email, .. }, MoreApplied::Contact { id }) => {
            let o = crate::outreach_api::os(st).map_err(|e| internal(e.1))?;
            lock(&o.store).take_back_contact(id, name, email).map_err(|e| stale(format!("Not undone: {e}. Change it in Outreach.")))?;
            audit(st, "Assistant: undid adding a contact", Some(id));
        }
        (More::SavedSearch { id, enable, .. }, MoreApplied::SavedSearch) => {
            let now = st.store().with(|db| db.scheduler().get(*id)).map_err(internal)?.ok_or_else(|| stale("That saved search is gone."))?;
            if now.enabled != *enable {
                return Err(stale("That saved search changed since. Change it in Settings → Saved searches."));
            }
            set_saved(st, *id, !*enable, None)?;
            audit(st, "Assistant: undid a saved search change", Some(&id.to_string()));
        }
        (More::Settings(ch), MoreApplied::Settings { prefs }) => {
            undo_settings(st, ch, prefs.as_ref())?;
            audit(st, "Assistant: undid a settings change", None);
        }
        (More::UpdateDraft { id, before, after, .. }, MoreApplied::Draft) => {
            swap_draft(st, id, after, before).map_err(|_| stale("You edited the draft since. Edit it in Outreach."))?;
            audit(st, "Assistant: undid a draft rewrite", Some(id));
        }
        _ => return Err(super::err(axum::http::StatusCode::CONFLICT, "nothing_to_undo", "That suggestion can't be undone.")),
    }
    Ok(())
}

/// Turn a saved search on or off, if it is still as the card saw it (`updated_ms`).
fn set_saved(st: &AppState, id: i64, enable: bool, seen: Option<u64>) -> AsResult<()> {
    let now = crate::tracker::now_ms();
    let ok = st
        .store()
        .with(|db| {
            db.transaction(|db| {
                let repo = db.scheduler();
                let Some(s) = repo.get(id)? else { return Ok(false) };
                if seen.is_some_and(|u| u != s.updated_ms) || s.enabled == enable {
                    return Ok(false);
                }
                let next = crate::store::scheduler::NewSavedSearch { query: s.query.clone(), interval_hours: s.interval_hours, min_score: s.min_score, enabled: enable };
                repo.update(id, &next, now.max(s.updated_ms + 1))
            })
        })
        .map_err(internal)?;
    if ok {
        Ok(())
    } else {
        Err(stale("That saved search changed or is gone since. Nothing was changed; ask again."))
    }
}

/// Replace a draft's text with `to`, only while it is still `from` (and unsent).
fn swap_draft(st: &AppState, id: &str, from: &(String, String), to: &(String, String)) -> AsResult<()> {
    let o = crate::outreach_api::os(st).map_err(|e| internal(e.1))?;
    let _no_send = o.sending.try_lock().map_err(|_| stale("That email is being sent right now."))?;
    let mut store = lock(&o.store);
    let e = store.email(id).cloned().ok_or_else(|| stale("The draft is gone."))?;
    if e.status == EmailStatus::Sent || e.subject != from.0 || e.body.trim() != from.1.trim() {
        return Err(stale("That draft changed since. Nothing was changed; ask again."));
    }
    store.update_draft_with(id, &to.0, &to.1, None).map_err(|e| stale(e.to_string()))?;
    Ok(())
}

/// Write `settings.set` (or, `back`, its undo). Every setting is checked first: one changed since
/// refuses the whole change. Every write is in ONE transaction (final-lows): when a later write
/// fails, the earlier ones are rolled back, so nothing is left changed without its Undo. A rerank
/// change saves only `rerank` in the stored preferences; it returns the stored preferences before
/// and after.
fn apply_settings(st: &AppState, ch: &SettingsChange, back: bool) -> AsResult<Option<(Option<Value>, Value)>> {
    apply_settings_with(st, ch, back, None)
}

/// `restore`: an undo's stored preferences (before, as written by the accept): the rerank part is
/// put back to `before` while they are still as written.
fn apply_settings_with(st: &AppState, ch: &SettingsChange, back: bool, restore: Option<&(Option<Value>, Value)>) -> AsResult<Option<(Option<Value>, Value)>> {
    let pick = |p: (bool, bool)| if back { (p.1, p.0) } else { p };
    let (rerank, learned, days) = current_settings(st).map_err(internal)?;
    let moved = ch.rerank.is_some_and(|p| pick(p).0 != rerank)
        || ch.use_learned.is_some_and(|p| pick(p).0 != learned)
        || ch.follow_up_days.is_some_and(|(a, b)| (if back { b } else { a }) != days)
        || match &ch.portal {
            Some((id, _, was, on, _)) => portal_on(st, id).map_err(internal)? != if back { *on } else { *was },
            None => false,
        };
    if moved {
        return Err(stale(if back { "Those settings changed since. Change them in Settings." } else { "Those settings changed since. Nothing was changed; ask again." }));
    }
    let rerank_to = match ch.rerank {
        Some(_) if restore.is_some() => None,
        Some(p) => {
            let (want, on) = pick(p);
            let (prefs, _) = crate::preferences_api::current(st).map_err(internal)?;
            let mut rr = serde_json::to_value(&prefs.rerank).map_err(internal)?;
            rr["enabled"] = json!(on);
            Some((want, prefs.rerank.enabled, rr))
        }
        None => None,
    };
    // The follow-up delay is Outreach's mail settings: its lock is held until the in-memory copy
    // matches what was committed.
    let os = match ch.follow_up_days {
        Some(_) => Some(crate::outreach_api::os(st).map_err(|e| internal(e.1))?),
        None => None,
    };
    let mut mail = os.as_ref().map(|o| lock(&o.settings));
    // Checked again under the lock (review round 1): a delay saved in Outreach since wins.
    if let (Some(m), Some((a, b))) = (&mail, ch.follow_up_days) {
        if m.follow_up_days != if back { b } else { a } {
            return Err(stale(if back { "Those settings changed since. Change them in Settings." } else { "Those settings changed since. Nothing was changed; ask again." }));
        }
    }
    let mail_next = match (&mail, ch.follow_up_days) {
        (Some(m), Some((a, b))) => {
            let mut next = (**m).clone();
            next.follow_up_days = if back { a } else { b };
            Some(next)
        }
        _ => None,
    };
    let out = st
        .store()
        .with(|s| {
            s.transaction(|s| {
                let mut written = None;
                if let Some((before, was_written)) = restore {
                    // First, so a refusal leaves nothing written.
                    if s.preferences().get_raw()?.as_ref() != Some(was_written) {
                        return Ok(Err(()));
                    }
                    match before {
                        Some(b) => s.preferences().set_raw(b)?,
                        None => {
                            s.preferences().clear()?;
                        }
                    }
                }
                if let Some((want, default_on, rr)) = &rerank_to {
                    let before = s.preferences().get_raw()?;
                    // Checked again in the transaction: a save since the check above wins. It is
                    // the first write, so refusing here leaves nothing written.
                    let now_on = before.as_ref().and_then(|b| b["rerank"]["enabled"].as_bool()).unwrap_or(*default_on);
                    if now_on != *want {
                        return Ok(Err(()));
                    }
                    let mut next = before.clone().filter(Value::is_object).unwrap_or_else(|| json!({}));
                    next["rerank"] = rr.clone();
                    s.preferences().set_raw(&next)?;
                    written = Some((before, next));
                }
                if let Some(p) = ch.use_learned {
                    crate::learning::model::set_use_learned(s, pick(p).1)?;
                }
                if let Some(m) = &mail_next {
                    s.settings().set_as(crate::outreach_api::MAIL_SETTINGS_KEY, m)?;
                }
                if let Some((id, _, _, on, own)) = &ch.portal {
                    match (back, own) {
                        // Undo: the user's own switch as it was, or none (the portal follows its default again).
                        (true, Some(b)) => {
                            crate::portals::set_enabled(s, id, *b)?;
                        }
                        (true, None) => {
                            let mut o = crate::portals::overrides(s)?;
                            o.remove(id);
                            s.settings().set_as(crate::portals::ENABLED_KEY, &o)?;
                        }
                        (false, _) => {
                            crate::portals::set_enabled(s, id, *on)?;
                        }
                    }
                }
                Ok(Ok(written))
            })
        })
        .map_err(internal)?
        .map_err(|()| {
            stale(if restore.is_some() { "Your preferences changed since. Change Claude ranking in Settings → Preferences." } else { "Your preferences changed since. Nothing was changed; ask again." })
        })?;
    if let (Some(m), Some(next)) = (mail.as_mut(), mail_next) {
        **m = next;
    }
    Ok(out)
}

fn undo_settings(st: &AppState, ch: &SettingsChange, prefs: Option<&(Option<Value>, Value)>) -> AsResult<()> {
    // The rerank part goes back to the stored preferences from before, in the same transaction as
    // the rest, while they are still as the accept left them.
    apply_settings_with(st, ch, true, prefs.filter(|_| ch.rerank.is_some())).map(|_| ())
}

// ------------------------------------------------------------------ the card

/// Where Go to item leads.
pub(super) fn goto(m: &More, applied: Option<&MoreApplied>) -> Option<Value> {
    Some(match (m, applied) {
        (More::RecommenderAdd { .. }, Some(MoreApplied::Recommender { id })) => json!({ "kind": "recommender", "id": id }),
        (More::RecommenderAdd { .. }, _) => return None,
        (More::ContactAdd { .. }, Some(MoreApplied::Contact { id })) => json!({ "kind": "contact", "id": id }),
        (More::ContactAdd { app_id, .. }, _) => json!({ "kind": "application", "id": app_id }),
        (More::SavedSearch { id, .. }, _) => json!({ "kind": "saved_search", "id": id.to_string() }),
        (More::Settings(ch), _) => match (&ch.portal, ch.follow_up_days, ch.use_learned) {
            (Some(_), _, _) => json!({ "kind": "settings_tab", "id": "sources" }),
            (_, _, Some(_)) => json!({ "kind": "settings_tab", "id": "learning" }),
            (_, Some(_), _) => json!({ "kind": "settings_tab", "id": "connections" }),
            _ => json!({ "kind": "preferences", "id": "preferences" }),
        },
        (More::UpdateDraft { id, .. }, _) => json!({ "kind": "email", "id": id }),
        (More::MarkSeen { id }, _) => json!({ "kind": "inbox", "id": id }),
        (More::DocRegenerate { id, .. }, _) => json!({ "kind": "document", "id": id }),
        (More::DocGenerate { .. }, _) => json!({ "kind": "library", "id": "documents" }),
        (More::MissionCreate { .. }, _) => json!({ "kind": "run", "id": "resumes" }),
        (More::ReadAll, _) | (More::Stage { .. }, _) => return None,
    })
}

/// What Accept writes to, as the panel's unsaved-edit marks name it.
pub(super) fn target(m: &More) -> Option<Value> {
    match m {
        More::UpdateDraft { id, .. } => Some(json!({ "kind": "email", "id": id })),
        _ => None,
    }
}

pub(super) fn client(m: &More) -> Option<&Value> {
    match m {
        More::Stage { client, .. } => Some(client),
        _ => None,
    }
}

pub(super) fn done(a: &MoreApplied) -> Option<&str> {
    match a {
        MoreApplied::None { done } => done.as_deref(),
        _ => None,
    }
}

/// The area a card belongs to (the panel refreshes it after an accept).
pub(super) fn area(name: &str) -> Option<&'static str> {
    match name {
        "contact.add" | "outreach.update_draft" | "inbox.mark_seen" | "inbox.check" => Some("outreach"),
        "recommender.add" => Some("letters"),
        "mission.create" | "apply.start" | "missions.filter" => Some("missions"),
        "document.generate" | "document.regenerate" | "library.copy" => Some("documents"),
        "saved_search.pause" | "saved_search.resume" | "notifications.read_all" | "jobs.search" | "jobs.refilter" | "jobs.load_more" | "jobs.rerank" => Some("jobs"),
        "settings.set" => Some("settings"),
        "tutorial.start" => Some("help"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_action_here_is_registered_and_not_forbidden() {
        for n in ["mission.create", "document.generate", "document.regenerate", "recommender.add", "contact.add", "saved_search.pause", "saved_search.resume", "settings.set", "outreach.update_draft", "inbox.mark_seen", "notifications.read_all", "jobs.search", "jobs.refilter", "jobs.load_more", "jobs.rerank", "tutorial.start", "library.copy", "inbox.check", "apply.start", "missions.filter"] {
            assert!(handles(n), "{n}");
            assert!(area(n).is_some(), "{n}");
            assert!(crate::ai::assistant::action_def(n).is_some(), "{n}");
            assert!(!crate::ai::assistant::is_forbidden(n), "{n}");
        }
    }

    #[test]
    fn an_address_token_is_the_nth_address() {
        let table = vec![(crate::ai::improve::EMAIL_MASK, "jordan@example.com".to_string()), (crate::ai::improve::PHONE_MASK, "+1 555 0100".to_string()), (crate::ai::improve::EMAIL_MASK, "sam.rivera@example.com".to_string())];
        assert_eq!(address(&json!({ "email": "[email-2]" }), &table).unwrap(), "sam.rivera@example.com");
        assert_eq!(address(&json!({ "email": "Sam.Rivera@Example.com" }), &[]).unwrap(), "sam.rivera@example.com");
        assert!(address(&json!({ "email": "[email-9]" }), &table).is_err());
        assert!(address(&json!({ "email": "not an address" }), &[]).is_err());
    }
}
